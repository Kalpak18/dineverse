const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { body, validationResult } = require('express-validator');
const db = require('../config/database');
const { createOtp, verifyOtp, checkSendCooldown } = require('../utils/otpStore');
const { sendOtpEmail, sendPasswordResetEmail, sendAccountNotice, EmailLimitError } = require('../services/emailService');
const { geocodeCafeAddress } = require('../services/geocodingService');
const logger = require('../utils/logger');
const { ok, fail, validationFail } = require('../utils/respond');
const asyncHandler = require('../utils/asyncHandler');
const cache = require('../utils/cache');

// Module-level cache for information_schema column checks — these never change
// after migrations run, so one DB round-trip per process lifetime is enough.
let _hasMig016 = null; // address_line2 column exists on cafes
let _hasParentCafeId = null; // parent_cafe_id column exists on cafes

async function checkHasMig016() {
  if (_hasMig016 !== null) return _hasMig016;
  const r = await db.query(
    `SELECT 1 FROM information_schema.columns WHERE table_name='cafes' AND column_name='address_line2' LIMIT 1`
  );
  _hasMig016 = r.rows.length > 0;
  return _hasMig016;
}
async function checkHasParentCafeId() {
  if (_hasParentCafeId !== null) return _hasParentCafeId;
  const r = await db.query(
    `SELECT 1 FROM information_schema.columns WHERE table_name='cafes' AND column_name='parent_cafe_id' LIMIT 1`
  );
  _hasParentCafeId = r.rows.length > 0;
  return _hasParentCafeId;
}

// role: 'OWNER' | 'STAFF'
// staffRole: 'cashier' | 'kitchen' | 'manager' (only when role === 'STAFF')
// rootCafeId: the brand account's ID — outlets inherit the parent's subscription
const generateToken = (cafeId, slug, role = 'OWNER', staffId = null, rootCafeId = null, staffRole = null, tokenVersion = 1) => {
  const payload = { cafeId, slug, role, rootCafeId: rootCafeId || cafeId, tv: tokenVersion };
  if (staffId) payload.staffId = staffId;
  if (staffRole) payload.staffRole = staffRole;
  return jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN || '24h' });
};

const generateRefreshToken = () => {
  return crypto.randomBytes(64).toString('hex');
};

// staffId is null for owner sessions — refresh re-mints the same principal
const storeRefreshToken = async (cafeId, refreshToken, staffId = null) => {
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000); // 30 days
  await db.query(
    'INSERT INTO refresh_tokens (cafe_id, token, expires_at, staff_id) VALUES ($1, $2, $3, $4)',
    [cafeId, refreshToken, expiresAt, staffId]
  );
};

// Mint an owner access + refresh token for cafeId (a brand or one of its
// outlets). The refresh token is bound to that café so a refresh keeps the
// owner on the same outlet; the version comes from the root café so outlet
// sessions die with the owner's password. Returns null if inactive.
const issueOwnerSession = async (cafeId) => {
  const r = await db.query(
    `SELECT c.slug, root.id AS root_id, COALESCE(root.token_version, 1) AS token_version
     FROM cafes c
     JOIN cafes root ON root.id = COALESCE(c.parent_cafe_id, c.id)
     WHERE c.id = $1 AND c.is_active = true AND root.is_active = true`,
    [cafeId]
  );
  if (r.rows.length === 0) return null;
  const { slug, root_id, token_version } = r.rows[0];
  const token = generateToken(cafeId, slug, 'OWNER', null, root_id, null, token_version);
  const refreshToken = generateRefreshToken();
  await storeRefreshToken(cafeId, refreshToken);
  return { token, refreshToken };
};

const validateRefreshToken = async (refreshToken) => {
  const result = await db.query(
    'SELECT cafe_id, staff_id FROM refresh_tokens WHERE token = $1 AND expires_at > NOW() AND revoked = FALSE',
    [refreshToken]
  );
  return result.rows[0] || null;
};

const revokeRefreshToken = async (refreshToken) => {
  await db.query('UPDATE refresh_tokens SET revoked = TRUE WHERE token = $1', [refreshToken]);
};

const revokeOwnerRefreshTokens = async (cafeId) => {
  // The brand and all its outlets: a login kept on an outlet is the same owner
  await db.query(
    `UPDATE refresh_tokens SET revoked = TRUE WHERE staff_id IS NULL AND cafe_id IN (
       SELECT c.id FROM cafes c JOIN cafes me ON me.id = $1
        WHERE COALESCE(c.parent_cafe_id, c.id) = COALESCE(me.parent_cafe_id, me.id))`, [cafeId]);
};

const revokeStaffRefreshTokens = async (staffId) => {
  await db.query('UPDATE refresh_tokens SET revoked = TRUE WHERE staff_id = $1', [staffId]);
};

const isValidEmail = (email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

const generateSetupSlug = () => `setup-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

function verifyEmailOwnership(email, emailVerifiedToken) {
  try {
    const decoded = jwt.verify(emailVerifiedToken, process.env.JWT_SECRET);
    if (decoded.purpose !== 'email_verified' || decoded.email !== email) {
      return { valid: false, reason: 'Email verification token is invalid or does not match', code: 'TOKEN_MISMATCH' };
    }
    return { valid: true };
  } catch {
    return { valid: false, reason: 'Email verification token is expired or invalid — please verify your email again', code: 'TOKEN_EXPIRED' };
  }
}

function validateGstin(gstin) {
  const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
  const VALID_STATE_CODES = new Set([
    '01','02','03','04','05','06','07','08','09','10','11','12','13','14','15',
    '16','17','18','19','20','21','22','23','24','25','26','27','28','29','30',
    '31','32','33','34','35','36','37','38',
  ]);
  if (!gstin) return { valid: false, reason: 'GSTIN is empty' };
  const g = gstin.toUpperCase().trim();
  if (!GSTIN_REGEX.test(g)) return { valid: false, reason: 'GSTIN format is invalid' };
  const stateCode = g.slice(0, 2);
  if (!VALID_STATE_CODES.has(stateCode)) return { valid: false, reason: `Unknown state code: ${stateCode}` };
  return { valid: true };
}

// ─── Send OTP (registration — email via Brevo HTTP API) ──────
exports.sendOtp = asyncHandler(async (req, res) => {
  const { email } = req.body;
  if (!email || !isValidEmail(email)) return fail(res, 'Valid email is required');

  // Block sending OTP only to fully set-up accounts (setup_completed = true)
  // Accounts with setup_completed = false are still in progress — allow re-sending
  const active = await db.query(
    'SELECT id FROM cafes WHERE email = $1 AND is_active = true AND setup_completed = true',
    [email.trim().toLowerCase()]
  );
  if (active.rows.length > 0) {
    return fail(res, 'An account with this email already exists. Try logging in instead.', 409, 'EMAIL_TAKEN');
  }

  // Enforce 60s minimum gap between sends to the same email
  const cooldown = await checkSendCooldown(email.trim().toLowerCase(), 'register');
  if (cooldown) {
    return res.status(429).json({
      success: false,
      message: `Please wait ${cooldown.retryAfter} seconds before requesting another code`,
      error:   `Please wait ${cooldown.retryAfter} seconds before requesting another code`,
      errorCode: 'OTP_COOLDOWN',
      retryAfter: cooldown.retryAfter,
    });
  }

  const otp = await createOtp(email, 'register');

  // Dev fallback: if RESEND_API_KEY is not configured, log OTP to server console
  if (!process.env.RESEND_API_KEY) {
    logger.warn('RESEND_API_KEY not set — OTP for %s: %s (dev only)', email, otp);
    return ok(res, { dev: true }, 'DEV: OTP printed to server console (RESEND_API_KEY not set)');
  }

  try {
    await sendOtpEmail(email, otp, 'Use the code below to complete your DineVerse café registration.');
    ok(res, {}, 'Verification code sent to your email');
  } catch (error) {
    logger.error('OTP email error for %s: %s', email, error.message);
    if (error instanceof EmailLimitError) return fail(res, error.message, 503, 'EMAIL_LIMIT');
    return fail(res, 'Failed to send verification email — please check your email address and try again.');
  }
});

// ─── Pre-verify email — confirms OTP eagerly and returns a 24h token ──
// Called when user clicks "Continue to Business Details".
// Frontend stores the token in localStorage and sends it at register time.
exports.preVerifyEmail = asyncHandler(async (req, res) => {
  const { email, otp } = req.body;
  if (!email || !isValidEmail(email)) return fail(res, 'Valid email is required');
  if (!otp)                           return fail(res, 'Verification code is required');

  const otpCheck = await verifyOtp(email.trim().toLowerCase(), otp, 'register');
  if (!otpCheck.valid) {
    const codeMap = {
      'No OTP sent to this email':                              'OTP_NOT_SENT',
      'OTP expired — please request a new one':                 'OTP_EXPIRED',
      'Incorrect verification code':                            'OTP_WRONG',
      'Too many incorrect attempts — please request a new code':'OTP_MAX_ATTEMPTS',
    };
    return fail(res, otpCheck.reason, 400, codeMap[otpCheck.reason] || 'OTP_INVALID');
  }

  // Issue a short-lived signed token — proves email ownership without another OTP round-trip
  const emailVerifiedToken = jwt.sign(
    { email: email.trim().toLowerCase(), purpose: 'email_verified' },
    process.env.JWT_SECRET,
    { expiresIn: '24h' }
  );
  ok(res, { emailVerifiedToken }, 'Email verified');
});

exports.validateCreateAccount = [
  body('email').isEmail().withMessage('Valid email is required').customSanitizer(v => v.trim().toLowerCase()),
  body('password').isLength({ min: 8 }).withMessage('Password must be at least 8 characters'),
  body('emailVerifiedToken').trim().notEmpty().withMessage('Email verification token is required'),
];

exports.createAccount = asyncHandler(async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return validationFail(res, errors.array());

  const { email, password, emailVerifiedToken } = req.body;
  const verified = verifyEmailOwnership(email, emailVerifiedToken);
  if (!verified.valid) return fail(res, verified.reason, 400, verified.code);

  const existing = await db.query(
    'SELECT id FROM cafes WHERE email = $1 AND is_active = true',
    [email]
  );
  if (existing.rows.length > 0) {
    return fail(res, 'An account with this email already exists. Try logging in instead.', 409, 'EMAIL_TAKEN');
  }

  const password_hash = await bcrypt.hash(password, 12);
  const placeholderSlug = generateSetupSlug();
  const result = await db.query(
    `INSERT INTO cafes (name, slug, email, password_hash, setup_completed)
     VALUES ($1, $2, $3, $4, false)
     RETURNING id, name, slug, email, description,
               address, address_line2, city, state, pincode, phone,
               gst_number, gst_rate, fssai_number, upi_id, bill_prefix, bill_footer,
               pan_number, tax_inclusive, gst_verified, business_type, country,
               COALESCE(currency, 'INR') AS currency,
               created_at, setup_completed`,
    ['My Cafe', placeholderSlug, email, password_hash]
  );

  const cafe = result.rows[0];
  const { token, refreshToken } = await issueOwnerSession(cafe.id);
  logger.info('Owner account created: %s (%s)', cafe.email, cafe.id);
  ok(res, { token, refreshToken, cafe, role: 'OWNER' }, 'Account created successfully', 201);
});

exports.validateCompleteSetup = [
  body('name').trim().notEmpty().withMessage('Cafe name is required'),
  body('slug')
    .trim()
    .notEmpty().withMessage('Slug is required')
    .matches(/^[a-z0-9-]+$/).withMessage('Slug can only contain lowercase letters, numbers, and hyphens'),
  body('phone').trim().notEmpty().withMessage('Phone number is required'),
  body('address').trim().notEmpty().withMessage('Address is required'),
  body('city').trim().notEmpty().withMessage('City is required'),
  body('country').trim().notEmpty().withMessage('Country is required'),
];

exports.completeSetup = asyncHandler(async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return validationFail(res, errors.array());

  const {
    name, slug, description, address, address_line2, city, state, pincode, phone,
    gst_number, gst_rate, fssai_number, upi_id, bill_prefix, bill_footer,
    pan_number, tax_inclusive, business_type, country, currency = 'INR',
    latitude: manualLatitude, longitude: manualLongitude,
  } = req.body;

  const currentRes = await db.query(
    'SELECT id, email, setup_completed FROM cafes WHERE id = $1 AND is_active = true',
    [req.cafeId]
  );
  if (currentRes.rows.length === 0) return fail(res, 'Account not found', 404);

  const conflict = await db.query(
    'SELECT id, is_active FROM cafes WHERE slug = $1 AND id != $2',
    [slug.trim(), req.cafeId]
  );
  const activeConflict = conflict.rows.filter((r) => r.is_active !== false);
  if (activeConflict.length > 0) return fail(res, 'This slug is already taken', 409, 'SLUG_TAKEN');

  if (gst_rate != null) {
    const rate = parseInt(gst_rate, 10);
    if (isNaN(rate) || rate < 0 || rate > 100) return fail(res, 'GST rate must be between 0 and 100');
  }

  let gstVerified = false;
  if (gst_number && gst_number.trim()) {
    gstVerified = validateGstin(gst_number).valid;
  }

  const geocoded = (!manualLatitude && !manualLongitude)
    ? await geocodeCafeAddress({ address, address_line2, city, pincode, country })
    : null;
  const latitude = manualLatitude || geocoded?.latitude || null;
  const longitude = manualLongitude || geocoded?.longitude || null;

  const result = await db.query(
    `UPDATE cafes
     SET name            = $1,
         slug            = $2,
         description     = $3,
         address         = $4,
         address_line2   = $5,
         city            = $6,
         state           = $7,
         pincode         = $8,
         phone           = $9,
         gst_number      = $10,
         gst_rate        = COALESCE($11, gst_rate),
         fssai_number    = $12,
         upi_id          = $13,
         bill_prefix     = COALESCE($14, bill_prefix),
         bill_footer     = $15,
         pan_number      = $16,
         tax_inclusive   = COALESCE($17, tax_inclusive),
         gst_verified    = $18,
         business_type   = COALESCE($19, business_type),
         country         = COALESCE($20, country),
         currency        = COALESCE($21, currency),
         latitude        = COALESCE($22, latitude),
         longitude       = COALESCE($23, longitude),
         setup_completed = true
     WHERE id = $24
     RETURNING id, name, slug, email, description,
               address, address_line2, city, state, pincode, phone,
               logo_url, cover_image_url, name_style, latitude, longitude,
               gst_number, gst_rate, fssai_number, upi_id, bill_prefix, bill_footer,
               pan_number, tax_inclusive, gst_verified, business_type, country,
               COALESCE(currency, 'INR') AS currency,
               created_at, setup_completed`,
    [
      name.trim(), slug.trim(), description || null, address || null, address_line2 || null,
      city || null, state || null, pincode || null, phone.trim(),
      gst_number || null, gst_rate != null ? parseInt(gst_rate, 10) : null,
      fssai_number || null, upi_id || null, bill_prefix || null, bill_footer || null,
      pan_number || null, tax_inclusive != null ? Boolean(tax_inclusive) : null, gstVerified,
      business_type || null, country || null, currency || null, latitude, longitude, req.cafeId,
    ]
  );

  const existingTables = await db.query('SELECT id FROM cafe_tables WHERE cafe_id = $1 LIMIT 1', [req.cafeId]);
  if (existingTables.rows.length === 0) {
    await db.query(
      'INSERT INTO cafe_tables (cafe_id, label) VALUES ($1, $2), ($1, $3)',
      [req.cafeId, 'Table 1', 'Table 2']
    ).catch(() => {});
  }

  const cafe = result.rows[0];
  const { token, refreshToken } = await issueOwnerSession(cafe.id);
  logger.info('Cafe setup completed: %s (%s)', cafe.name, cafe.slug);
  ok(res, { token, refreshToken, cafe, role: 'OWNER' }, 'Cafe setup completed successfully');
});

// ─── Register ─────────────────────────────────────────────────
exports.validateRegister = [
  body('name').trim().notEmpty().withMessage('Café name is required'),
  body('slug')
    .trim()
    .notEmpty().withMessage('Slug is required')
    .matches(/^[a-z0-9-]+$/).withMessage('Slug can only contain lowercase letters, numbers, and hyphens'),
  body('email').isEmail().withMessage('Valid email is required').customSanitizer(v => v.trim().toLowerCase()),
  body('password').isLength({ min: 8 }).withMessage('Password must be at least 8 characters'),
  // otp is no longer required — emailVerifiedToken is the preferred path
];

exports.register = asyncHandler(async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return validationFail(res, errors.array());

  const { name, slug, email, password, otp, emailVerifiedToken, description,
          address, address_line2, city, state, pincode, phone,
          currency = 'INR' } = req.body;

  // Verify email ownership via token (preferred) or raw OTP (fallback)
  if (emailVerifiedToken) {
    try {
      const decoded = jwt.verify(emailVerifiedToken, process.env.JWT_SECRET);
      if (decoded.purpose !== 'email_verified' || decoded.email !== email) {
        return fail(res, 'Email verification token is invalid or does not match', 400, 'TOKEN_MISMATCH');
      }
    } catch {
      return fail(res, 'Email verification token is expired or invalid — please verify your email again', 400, 'TOKEN_EXPIRED');
    }
  } else if (otp) {
    const otpCheck = await verifyOtp(email, otp, 'register');
    if (!otpCheck.valid) {
      const codeMap = {
        'No OTP sent to this email':                              'OTP_NOT_SENT',
        'OTP expired — please request a new one':                 'OTP_EXPIRED',
        'Incorrect verification code':                            'OTP_WRONG',
        'Too many incorrect attempts — please request a new code':'OTP_MAX_ATTEMPTS',
      };
      return fail(res, otpCheck.reason, 400, codeMap[otpCheck.reason] || 'OTP_INVALID');
    }
  } else {
    return fail(res, 'Email verification is required — please verify your email first', 400, 'OTP_NOT_SENT');
  }

  // Only block active accounts — deactivated cafes free up email/slug for re-registration
  const existing = await db.query(
    'SELECT id, is_active FROM cafes WHERE slug = $1 OR email = $2',
    [slug, email]
  );
  const activeConflict = existing.rows.filter((r) => r.is_active !== false);
  if (activeConflict.length > 0) return fail(res, 'Slug or email already in use', 409, 'SLUG_OR_EMAIL_TAKEN');

  const password_hash = await bcrypt.hash(password, 12);
  const hasMig016 = await checkHasMig016();

  const result = hasMig016
    ? await db.query(
        `INSERT INTO cafes (name, slug, email, password_hash, description,
                            address, address_line2, city, state, pincode, phone, currency)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         RETURNING id, name, slug, email, description,
                   address, address_line2, city, state, pincode, phone,
                   currency, created_at`,
        [name, slug, email, password_hash, description || null,
         address || null, address_line2 || null, city || null, state || null, pincode || null,
         phone || null, currency || 'INR']
      )
    : await db.query(
        `INSERT INTO cafes (name, slug, email, password_hash, description,
                            address, city, phone, currency)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         RETURNING id, name, slug, email, description,
                   address, city, phone, currency, created_at`,
        [name, slug, email, password_hash, description || null,
         address || null, city || null, phone || null, currency || 'INR']
      );

  const cafe = result.rows[0];

  // Seed default tables so the setup wizard has something to start with
  await db.query(
    'INSERT INTO cafe_tables (cafe_id, label) VALUES ($1, $2), ($1, $3)',
    [cafe.id, 'Table 1', 'Table 2']
  ).catch(() => {});

  const { token, refreshToken } = await issueOwnerSession(cafe.id);
  logger.info('New café registered: %s (%s)', cafe.name, cafe.slug);
  ok(res, { token, refreshToken, cafe }, 'Café registered successfully', 201);
});

// ─── Login ────────────────────────────────────────────────────
// Accepts email OR phone number. Checks owners first, then staff.
exports.validateLogin = [
  body('identifier').trim().notEmpty().withMessage('Email or phone number is required'),
  body('password').notEmpty().withMessage('Password is required'),
];

exports.login = asyncHandler(async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return validationFail(res, errors.array());

  const { identifier, password } = req.body;
  const id = identifier.trim().toLowerCase();

  try {
    // 1. Check owner accounts — match by email OR phone
    const ownerResult = await db.query(
      // Outlets share the main café's login (and often its phone): main café first
      `SELECT c.id, c.name, c.slug, c.email, root.password_hash, c.description, c.address, c.phone, c.logo_url,
              COALESCE(c.setup_completed, true) AS setup_completed,
              COALESCE(root.token_version, 1) AS token_version
       FROM cafes c JOIN cafes root ON root.id = COALESCE(c.parent_cafe_id, c.id)
       WHERE (c.email = $1 OR c.phone = $1) AND c.is_active = true AND root.is_active = true
       ORDER BY (c.email = $1) DESC, (c.parent_cafe_id IS NULL) DESC, c.created_at`,
      [id]
    );

    if (ownerResult.rows.length > 0) {
      const cafe = ownerResult.rows[0];
      if (!cafe.password_hash) {
        logger.warn('Login failed - missing password_hash for cafe id %s', cafe.id);
        return fail(res, 'Invalid credentials', 401, 'INVALID_CREDENTIALS');
      }

      const isValid = await bcrypt.compare(password, cafe.password_hash);
      if (!isValid) return fail(res, 'Invalid credentials', 401, 'INVALID_CREDENTIALS');

      const { password_hash, token_version, ...cafeData } = cafe;
      const session = await issueOwnerSession(cafe.id);
      if (!session) return fail(res, 'Invalid credentials', 401, 'INVALID_CREDENTIALS');
      const { token, refreshToken } = session;
      return ok(res, { token, refreshToken, cafe: cafeData, role: 'OWNER' }, 'Login successful');
    }

    // 2. Check staff accounts — match by email
    const staffResult = await db.query(
      `SELECT cs.id AS staff_id, cs.name, cs.email, cs.password_hash, cs.role AS staff_role,
              COALESCE(cs.token_version, 1) AS token_version,
              c.id AS cafe_id, c.slug, c.name AS cafe_name
       FROM cafe_staff cs
       JOIN cafes c ON cs.cafe_id = c.id
       WHERE cs.email = $1 AND cs.is_active = true AND c.is_active = true`,
      [id]
    );

    if (staffResult.rows.length > 0) {
      const staff = staffResult.rows[0];
      if (!staff.password_hash) {
        logger.warn('Login failed - missing password_hash for staff id %s', staff.staff_id);
        return fail(res, 'Invalid credentials', 401, 'INVALID_CREDENTIALS');
      }

      const isValid = await bcrypt.compare(password, staff.password_hash);
      if (!isValid) return fail(res, 'Invalid credentials', 401, 'INVALID_CREDENTIALS');

      const token = generateToken(staff.cafe_id, staff.slug, 'STAFF', staff.staff_id, null, staff.staff_role, staff.token_version);
      const refreshToken = generateRefreshToken();
      await storeRefreshToken(staff.cafe_id, refreshToken, staff.staff_id);
      return ok(res, {
        token,
        refreshToken,
        cafe: { id: staff.cafe_id, slug: staff.slug, name: staff.cafe_name },
        role: 'STAFF',
        staffRole: staff.staff_role,
        staff: { id: staff.staff_id, name: staff.name, email: staff.email },
      }, 'Login successful');
    }

    return fail(res, 'Invalid credentials', 401, 'INVALID_CREDENTIALS');
  } catch (err) {
    logger.error('Login handler error: %s', err.stack || err.message);
    return res.status(500).json({ success: false, message: 'Internal server error' });
  }
});

// ─── Check Slug ───────────────────────────────────────────────
exports.checkSlug = asyncHandler(async (req, res) => {
  const { slug } = req.query;
  if (!slug || !/^[a-z0-9-]+$/.test(slug)) return fail(res, 'Invalid slug format');
  const result = await db.query('SELECT id FROM cafes WHERE slug = $1', [slug]);
  ok(res, { available: result.rows.length === 0 });
});

// ─── Get Me ───────────────────────────────────────────────────
exports.getMe = asyncHandler(async (req, res) => {
  // Try full query (migration 016 applied); fall back to base columns if not
  let result;
  try {
    result = await db.query(
      `SELECT id, name, slug, email, description,
              address, address_line2, city, state, pincode,
              phone, logo_url, cover_image_url,
              name_style, latitude, longitude,
              gst_number, gst_rate, fssai_number, upi_id, bill_prefix, bill_footer, google_review_url, menu_style,
              pan_number, tax_inclusive, gst_verified, business_type, country,
              COALESCE(setup_completed, true) AS setup_completed,
              COALESCE(currency, 'INR') AS currency,
              opening_hours, COALESCE(timezone, 'Asia/Kolkata') AS timezone,
              created_at, parent_cafe_id,
              COALESCE(is_open, true)             AS is_open,
              COALESCE(delivery_enabled, false)   AS delivery_enabled,
              COALESCE(delivery_mode, 'self')     AS delivery_mode,
              COALESCE(delivery_radius_km, 5)     AS delivery_radius_km,
              COALESCE(delivery_fee_base, 0)      AS delivery_fee_base,
              COALESCE(delivery_fee_per_km, 0)    AS delivery_fee_per_km,
              COALESCE(delivery_min_order, 0)     AS delivery_min_order,
              COALESCE(delivery_est_mins, 30)     AS delivery_est_mins
       FROM cafes WHERE id = $1`,
      [req.cafeId]
    );
  } catch {
    result = await db.query(
      `SELECT id, name, slug, email, description,
              address, city, phone, logo_url, cover_image_url,
              name_style, latitude, longitude,
              gst_number, gst_rate, fssai_number, upi_id, bill_prefix, bill_footer,
              COALESCE(setup_completed, true) AS setup_completed,
              COALESCE(currency, 'INR') AS currency,
              created_at
       FROM cafes WHERE id = $1`,
      [req.cafeId]
    );
  }
  if (result.rows.length === 0) return fail(res, 'Café not found', 404);

  // For staff sessions, also return name + role
  if (req.staffId) {
    const staffRow = await db.query(
      'SELECT id, name, email, role FROM cafe_staff WHERE id = $1 AND cafe_id = $2',
      [req.staffId, req.cafeId]
    );
    const staffData = staffRow.rows[0] || null;
    return ok(res, {
      cafe:      { ...result.rows[0], root_cafe_id: req.rootCafeId },
      staff:     staffData,
      staffRole: staffData?.role || null,
    });
  }

  ok(res, { cafe: { ...result.rows[0], root_cafe_id: req.rootCafeId } });
});

// ─── Update Profile ───────────────────────────────────────────
// ── GSTIN format validator (India) ────────────────────────────
// Pattern: 2-digit state code + 10-char PAN + entity digit + Z + checksum
exports.updateProfile = asyncHandler(async (req, res) => {
  const {
    name, description,
    address, address_line2, city, state, pincode,
    phone, logo_url, cover_image_url,
    name_style, latitude, longitude,
    gst_number, gst_rate, fssai_number, upi_id, bill_prefix, bill_footer,
    pan_number, tax_inclusive, business_type, country,
    opening_hours, timezone,
    delivery_enabled, delivery_radius_km, delivery_fee_base,
    delivery_fee_per_km, delivery_min_order, delivery_est_mins,
    currency,
  } = req.body;

  // Validate GSTIN format if provided — set gst_verified accordingly
  let gstVerified = false;
  if (gst_number && gst_number.trim()) {
    const check = validateGstin(gst_number);
    gstVerified = check.valid;
  }

  if (!phone || !phone.trim()) return fail(res, 'Phone number is required');

  const geocoded = (!latitude && !longitude)
    ? await geocodeCafeAddress({ address, address_line2, city, pincode, country })
    : null;
  const nextLatitude = latitude || geocoded?.latitude || null;
  const nextLongitude = longitude || geocoded?.longitude || null;

  // Try update with new address fields (migration 016); fall back to base columns if not applied
  let result;
  try {
    result = await db.query(
      `UPDATE cafes
       SET name            = COALESCE($1,  name),
           description     = COALESCE($2,  description),
           address         = COALESCE($3,  address),
           address_line2   = $4,
           city            = COALESCE($5,  city),
           state           = $6,
           pincode         = $7,
           phone           = $8,
           logo_url        = COALESCE($9,  logo_url),
           cover_image_url = COALESCE($10, cover_image_url),
           name_style      = COALESCE($11, name_style),
           latitude        = COALESCE($12, latitude),
           longitude       = COALESCE($13, longitude),
           gst_number      = COALESCE($14, gst_number),
           gst_rate        = COALESCE($15, gst_rate),
           fssai_number    = COALESCE($16, fssai_number),
           upi_id          = COALESCE($17, upi_id),
           bill_prefix     = COALESCE($18, bill_prefix),
           bill_footer     = COALESCE($19, bill_footer),
           pan_number      = $20,
           tax_inclusive   = COALESCE($21, tax_inclusive),
           gst_verified    = $22,
           business_type   = COALESCE($23, business_type),
           country         = COALESCE($24, country),
           opening_hours      = COALESCE($25::jsonb, opening_hours),
           timezone           = COALESCE($26, timezone),
           delivery_enabled   = COALESCE($28, delivery_enabled),
           delivery_radius_km = COALESCE($29, delivery_radius_km),
           delivery_fee_base  = COALESCE($30, delivery_fee_base),
           delivery_fee_per_km = COALESCE($31, delivery_fee_per_km),
           delivery_min_order = COALESCE($32, delivery_min_order),
           delivery_est_mins  = COALESCE($33, delivery_est_mins),
           currency           = COALESCE($34, currency)
       WHERE id = $27
       RETURNING id, name, slug, email, description,
                 address, address_line2, city, state, pincode,
                 phone, logo_url, cover_image_url, name_style, latitude, longitude,
                 gst_number, gst_rate, fssai_number, upi_id, bill_prefix, bill_footer,
                 pan_number, tax_inclusive, gst_verified, business_type, country,
                 COALESCE(currency, 'INR') AS currency,
                 opening_hours, timezone, parent_cafe_id,
                 COALESCE(delivery_enabled, false)    AS delivery_enabled,
                 COALESCE(delivery_mode, 'self')      AS delivery_mode,
                 COALESCE(delivery_radius_km, 5)      AS delivery_radius_km,
                 COALESCE(delivery_fee_base, 0)       AS delivery_fee_base,
                 COALESCE(delivery_fee_per_km, 0)     AS delivery_fee_per_km,
                 COALESCE(delivery_min_order, 0)      AS delivery_min_order,
                 COALESCE(delivery_est_mins, 30)      AS delivery_est_mins`,
      [name, description,
       address, address_line2 || null, city || null, state || null, pincode || null,
       phone.trim(), logo_url, cover_image_url,
       name_style || null, nextLatitude, nextLongitude,
       gst_number || null, gst_rate != null ? parseInt(gst_rate) : null,
       fssai_number || null, upi_id || null,
       bill_prefix || null, bill_footer || null,
       pan_number || null,
       tax_inclusive != null ? Boolean(tax_inclusive) : null,
       gstVerified,
       business_type || null, country || null,
       opening_hours ? JSON.stringify(opening_hours) : null,
       timezone || null,
       req.cafeId,
       delivery_enabled != null ? Boolean(delivery_enabled) : null,
       delivery_radius_km != null ? parseFloat(delivery_radius_km) : null,
       delivery_fee_base != null ? parseFloat(delivery_fee_base) : null,
       delivery_fee_per_km != null ? parseFloat(delivery_fee_per_km) : null,
       delivery_min_order != null ? parseFloat(delivery_min_order) : null,
       delivery_est_mins != null ? parseInt(delivery_est_mins) : null,
       currency || null]
    );
  } catch {
    // Migration 016/027 not applied — fall back to base columns only
    result = await db.query(
      `UPDATE cafes
       SET name            = COALESCE($1,  name),
           description     = COALESCE($2,  description),
           address         = COALESCE($3,  address),
           city            = COALESCE($4,  city),
           phone           = $5,
           logo_url        = COALESCE($6,  logo_url),
           cover_image_url = COALESCE($7,  cover_image_url),
           name_style      = COALESCE($8,  name_style),
           latitude        = COALESCE($9,  latitude),
           longitude       = COALESCE($10, longitude),
           gst_number      = COALESCE($11, gst_number),
           gst_rate        = COALESCE($12, gst_rate),
           fssai_number    = COALESCE($13, fssai_number),
           upi_id          = COALESCE($14, upi_id),
           bill_prefix     = COALESCE($15, bill_prefix),
           bill_footer     = COALESCE($16, bill_footer)
       WHERE id = $17
       RETURNING id, name, slug, email, description,
                 address, city, phone, logo_url, cover_image_url,
                 name_style, latitude, longitude,
                 gst_number, gst_rate, fssai_number, upi_id, bill_prefix, bill_footer`,
      [name, description, address, city || null, phone.trim(),
       logo_url, cover_image_url,
       name_style || null, nextLatitude, nextLongitude,
       gst_number || null, gst_rate != null ? parseInt(gst_rate) : null,
       fssai_number || null, upi_id || null,
       bill_prefix || null, bill_footer || null,
       req.cafeId]
    );
  }
  await Promise.all([cache.del(`cafe:${result.rows[0].slug}`), cache.del(`cafev3:${result.rows[0].slug}`)]);
  ok(res, { cafe: { ...result.rows[0], root_cafe_id: req.rootCafeId } });
});

// ─── Outlets: create an outlet under the current root café ───────
exports.createOutlet = asyncHandler(async (req, res) => {
  const text = (k) => (typeof req.body[k] === 'string' && req.body[k].trim()) || null;
  const name = text('name');
  const slug = text('slug');
  if (!name) return fail(res, 'Outlet name is required');
  if (!slug) return fail(res, 'Outlet slug is required');
  if (!/^[a-z0-9-]+$/.test(slug)) return fail(res, 'Slug can only contain lowercase letters, numbers, and hyphens');

  const existing = await db.query('SELECT id FROM cafes WHERE slug = $1', [slug]);
  if (existing.rows.length > 0) return fail(res, 'This slug is already taken', 409, 'SLUG_TAKEN');

  const fields = { name, slug };
  for (const k of ['description', 'address', 'address_line2', 'city', 'state', 'pincode', 'phone']) fields[k] = text(k);
  const point = await geocodeCafeAddress(fields);
  fields.latitude = point?.latitude || null;
  fields.longitude = point?.longitude || null;

  // Always under the main café, also when added from another outlet
  const client = await db.pool.connect();
  let made;
  try {
    await client.query('BEGIN');
    made = await require('../services/outlets').createOutlet(client, req.rootCafeId, fields);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23505' && err.constraint === 'cafes_slug_key') return fail(res, 'This slug is already taken', 409, 'SLUG_TAKEN');
    throw err;
  } finally {
    client.release();
  }
  if (!made) return fail(res, 'Café not found', 404);
  logger.info('New outlet created: %s (%s) under %s, %d menu items', name, slug, req.rootCafeId, made.menu_items);
  ok(res, made, 'Outlet created successfully', 201);
});

// ─── Outlets: list all cafes in the same group (root + outlets) ──
exports.getOutlets = asyncHandler(async (req, res) => {
  const rootId = req.rootCafeId;
  if (!(await checkHasParentCafeId())) {
    // Migration not applied — return just the current café as a single-item list
    return ok(res, { outlets: [{ id: req.cafeId, name: null, slug: req.cafeSlug, parent_cafe_id: null }], root_cafe_id: rootId });
  }
  const result = await db.query(
    `SELECT id, name, slug, address, city, state, phone, parent_cafe_id
     FROM cafes
     WHERE (id = $1 OR parent_cafe_id = $1) AND is_active = true
     ORDER BY parent_cafe_id NULLS FIRST, name ASC`,
    [rootId]
  );
  ok(res, { outlets: result.rows, root_cafe_id: rootId });
});

// ─── Outlets: switch active outlet — returns new JWT ─────────────
exports.switchOutlet = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const rootId  = req.rootCafeId;

  // Target must be root itself OR an outlet of the root
  const target = await db.query(
    `SELECT id, name, slug, parent_cafe_id FROM cafes
     WHERE id = $1 AND (id = $2 OR parent_cafe_id = $2) AND is_active = true`,
    [id, rootId]
  );
  if (target.rows.length === 0) return fail(res, 'Outlet not found or not authorized', 404);

  const outlet = target.rows[0];
  const session = await issueOwnerSession(outlet.id);
  if (!session) return fail(res, 'Outlet not found or not authorized', 404);
  ok(res, { ...session, cafe_id: outlet.id, slug: outlet.slug, name: outlet.name });
});

// ─── Forgot Password — send reset OTP via email (Brevo SMTP) ──
exports.forgotPassword = asyncHandler(async (req, res) => {
  const { email } = req.body;
  if (!email || !isValidEmail(email)) return fail(res, 'Valid email is required');

  // Check both owners and staff
  const ownerRes = await db.query(
    'SELECT id FROM cafes WHERE email = $1 AND is_active = true',
    [email.toLowerCase()]
  );
  const staffRes = ownerRes.rows.length === 0
    ? await db.query('SELECT id FROM cafe_staff WHERE email = $1 AND is_active = true', [email.toLowerCase()])
    : { rows: [] };

  if (ownerRes.rows.length === 0 && staffRes.rows.length === 0) {
    return fail(res, 'No account found with this email address', 404);
  }

  try {
    const otp = await createOtp(email, 'reset');
    await sendPasswordResetEmail(email, otp);
    ok(res, {}, 'Password reset code sent to your email');
  } catch (error) {
    logger.error('Failed to send reset email: %s', error.message);
    return fail(res, 'Failed to send reset email. Please try again later.');
  }
});

// ─── Reset Password — verify OTP + set new password ───────────
exports.validateResetPassword = [
  body('email').isEmail().withMessage('Valid email is required').customSanitizer(v => v.trim().toLowerCase()),
  body('otp').trim().notEmpty().withMessage('Reset code is required'),
  body('password').isLength({ min: 8 }).withMessage('Password must be at least 8 characters'),
];

exports.resetPassword = asyncHandler(async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return validationFail(res, errors.array());

  const { email, otp, password } = req.body;

  const otpCheck = await verifyOtp(email, otp, 'reset');
  if (!otpCheck.valid) return fail(res, otpCheck.reason);

  const password_hash = await bcrypt.hash(password, 12);

  // Try owner table first, then staff
  // Bumping token_version + revoking refresh tokens logs out every existing
  // session — the point of a reset is often a leaked password.
  const updateOwner = await db.query(
    `UPDATE cafes SET password_hash = $1, token_version = COALESCE(token_version, 1) + 1
     WHERE COALESCE(parent_cafe_id, id) IN
           (SELECT id FROM cafes WHERE email = $2 AND parent_cafe_id IS NULL AND is_active = true) RETURNING id`,
    [password_hash, email.toLowerCase()]
  );

  if (updateOwner.rowCount > 0) {
    await revokeOwnerRefreshTokens(updateOwner.rows[0].id);
  } else {
    const updateStaff = await db.query(
      `UPDATE cafe_staff SET password_hash = $1, token_version = COALESCE(token_version, 1) + 1
       WHERE email = $2 AND is_active = true RETURNING id`,
      [password_hash, email.toLowerCase()]
    );
    if (updateStaff.rowCount === 0) return fail(res, 'Account not found', 404);
    await revokeStaffRefreshTokens(updateStaff.rows[0].id);
  }

  logger.info('Password reset for: %s', email);
  ok(res, {}, 'Password updated successfully — you can now log in');
});

// ─── Login & security (owner) ─────────────────────────────────
// Used when a café is set up by someone else and handed over: the owner makes
// the login their own. Both need the current password. Always on the brand
// (root) café, whose email and password are the login for its outlets too.
// A wrong password is a 400, not a 401: a 401 would log the page out.
async function checkOwnerPassword(req, res, password) {
  const { rows: [root] } = await db.query('SELECT id, name, email, password_hash FROM cafes WHERE id = $1', [req.rootCafeId]);
  if (typeof password === 'string' && password && root?.password_hash && await bcrypt.compare(password, root.password_hash)) return root;
  fail(res, 'Your current password is not correct', 400, 'WRONG_PASSWORD');
  return null;
}

// Free to use as a login: no other café has it (even a closed one keeps its
// email) and no staff member logs in with it
async function loginEmailTaken(email, rootId) {
  const { rows } = await db.query(
    `SELECT 1 FROM cafes WHERE LOWER(email) = $1 AND COALESCE(parent_cafe_id, id) <> $2
     UNION ALL SELECT 1 FROM cafe_staff WHERE LOWER(email) = $1 AND is_active = true LIMIT 1`, [email, rootId]);
  return rows.length > 0;
}
const EMAIL_IN_USE = 'This email is already used by another DineVerse login. Use a different one.';
const cleanEmail = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : '');

// POST /api/auth/change-email/send  { email, current_password } → code to the NEW email
exports.changeEmailSend = asyncHandler(async (req, res) => {
  const email = cleanEmail(req.body.email);
  if (!isValidEmail(email) || email.length > 250) return fail(res, 'Enter a valid email');
  const root = await checkOwnerPassword(req, res, req.body.current_password);
  if (!root) return undefined;
  if (email === root.email.toLowerCase()) return fail(res, 'This is already your login email');
  if (await loginEmailTaken(email, root.id)) return fail(res, EMAIL_IN_USE, 409, 'EMAIL_TAKEN');

  // The code belongs to this café and this email together
  const purpose = `change_email:${root.id}`;
  const cooldown = await checkSendCooldown(email, purpose);
  if (cooldown) return fail(res, `Please wait ${cooldown.retryAfter} seconds before asking for another code`, 429, 'OTP_COOLDOWN');
  const otp = await createOtp(email, purpose);
  if (!process.env.RESEND_API_KEY) {
    logger.warn('RESEND_API_KEY not set — change-email code for %s: %s (dev only)', email, otp);
    return ok(res, {}, 'Code created (emails are off on this server)');
  }
  try {
    await sendOtpEmail(email, otp, 'Use the code below to make this the login email of your DineVerse café.');
  } catch (error) {
    if (error instanceof EmailLimitError) return fail(res, error.message, 503, 'EMAIL_LIMIT');
    return fail(res, 'We could not send the code. Check the email and try again.', 502);
  }
  return ok(res, {}, 'Code sent');
});

// POST /api/auth/change-email/confirm  { email, otp }
exports.changeEmailConfirm = asyncHandler(async (req, res) => {
  const email = cleanEmail(req.body.email);
  if (!isValidEmail(email)) return fail(res, 'Enter a valid email');
  const check = await verifyOtp(email, String(req.body.otp || '').trim(), `change_email:${req.rootCafeId}`);
  if (!check.valid) return fail(res, check.reason, 400, 'OTP_INVALID');
  if (await loginEmailTaken(email, req.rootCafeId)) return fail(res, EMAIL_IN_USE, 409, 'EMAIL_TAKEN');

  const { rows: [old] } = await db.query('SELECT name, email FROM cafes WHERE id = $1', [req.rootCafeId]);
  try {
    await db.query('UPDATE cafes SET email = $1 WHERE id = $2 OR parent_cafe_id = $2', [email, req.rootCafeId]);
  } catch (err) {
    if (err.code === '23505') return fail(res, EMAIL_IN_USE, 409, 'EMAIL_TAKEN');
    throw err;
  }
  // A reset code still waiting in the old inbox must not work any more
  await db.query('DELETE FROM otp_codes WHERE key = $1', [`reset:${old.email.toLowerCase()}`]);
  logger.info('Login email changed for café %s', req.rootCafeId);
  sendAccountNotice(old.email, old.name, 'The login email of your café was changed. This email no longer opens the account.');
  return ok(res, { email }, 'Login email changed');
});

// POST /api/auth/change-password  { current_password, new_password }
// Signs out every other device; this one gets a new session.
exports.changePassword = asyncHandler(async (req, res) => {
  const next = req.body.new_password;
  if (typeof next !== 'string' || next.length < 8) return fail(res, 'New password must be at least 8 characters');
  if (Buffer.byteLength(next) > 72) return fail(res, 'New password is too long');
  const root = await checkOwnerPassword(req, res, req.body.current_password);
  if (!root) return undefined;
  if (next === req.body.current_password) return fail(res, 'Choose a password different from the current one');

  await db.query(
    `UPDATE cafes SET password_hash = $1, token_version = COALESCE(token_version, 1) + 1
     WHERE id = $2 OR parent_cafe_id = $2`,
    [await bcrypt.hash(next, 12), root.id]
  );
  await revokeOwnerRefreshTokens(root.id);
  await db.query('DELETE FROM otp_codes WHERE key = $1', [`reset:${root.email.toLowerCase()}`]);
  logger.info('Password changed for café %s', root.id);
  sendAccountNotice(root.email, root.name, 'The password of your café was changed and other devices were signed out.');
  return ok(res, await issueOwnerSession(req.cafeId), 'Password changed. Other devices were signed out.');
});

// ─── DELETE /api/auth/me ──────────────────────────────────────
// action=deactivate  → sets is_active=false (reversible by admin)
// action=delete      → hard deletes the café and all its data
exports.deleteCafe = asyncHandler(async (req, res) => {
  const { action, confirm_name } = req.body;

  if (!['deactivate', 'delete'].includes(action)) {
    return fail(res, 'action must be "deactivate" or "delete"');
  }

  const cafeRes = await db.query('SELECT id, name FROM cafes WHERE id = $1', [req.cafeId]);
  if (cafeRes.rows.length === 0) return fail(res, 'Café not found', 404);
  const cafe = cafeRes.rows[0];

  // Require typed confirmation matching café name
  if (!confirm_name || confirm_name.trim().toLowerCase() !== cafe.name.trim().toLowerCase()) {
    return fail(res, 'Confirmation name does not match your café name', 400);
  }

  // The main café is the login for its outlets: closing it would leave them
  // open to customers with nobody able to sign in
  const { rows: [{ open }] } = await db.query(
    'SELECT COUNT(*)::int AS open FROM cafes WHERE parent_cafe_id = $1 AND is_active = true', [req.cafeId]);
  if (open > 0) {
    return fail(res, `This is your main café and it has ${open} open outlet${open === 1 ? '' : 's'}. Switch to each outlet and close it first.`, 400, 'HAS_OUTLETS');
  }

  // Block if any commission is still owed to the platform
  const cashDueRes = await db.query(
    `SELECT COUNT(*) FROM orders WHERE cafe_id IN (SELECT id FROM cafes WHERE id = $1 OR parent_cafe_id = $1)
       AND commission_status = 'cash_due'`,
    [req.cafeId]
  );
  if (parseInt(cashDueRes.rows[0].count) > 0) {
    return fail(
      res,
      'Cannot deactivate or delete: this café has outstanding commission dues. Settle all cash commissions first.',
      400
    );
  }

  if (action === 'deactivate') {
    await db.query('UPDATE cafes SET is_active = false WHERE id = $1', [req.cafeId]);
    logger.info('Café deactivated: %s (%s)', cafe.name, req.cafeId);
    return ok(res, {}, 'Café deactivated. Contact support to reactivate.');
  }

  // Preserve order/commission history before deleting the café row.
  // Stamp the café name onto orphaned rows so admin reports stay meaningful.
  // (Outlets closed earlier are deleted along with their main café.)
  for (const table of ['orders', 'commission_settlements']) {
    await db.query(
      `UPDATE ${table} t SET deleted_cafe_name = c.name, cafe_id = NULL
         FROM cafes c WHERE t.cafe_id = c.id AND (c.id = $1 OR c.parent_cafe_id = $1)`, [req.cafeId]);
  }

  await db.query('DELETE FROM cafes WHERE id = $1', [req.cafeId]);
  logger.info('Café hard-deleted (orders preserved): %s (%s)', cafe.name, req.cafeId);
  ok(res, {}, 'Café permanently deleted. Historical order data has been preserved in platform records.');
});

// ─── Refresh Token ────────────────────────────────────────────
exports.refreshToken = asyncHandler(async (req, res) => {
  // 'cookie' = the browser keeps it as an httpOnly cookie
  const sent = req.body.refreshToken;
  const refreshToken = sent === 'cookie' ? require('../middleware/sessionCookies').cookiesOf(req).dv_sr : sent;
  if (!refreshToken) return fail(res, 'Refresh token is required', sent === 'cookie' ? 401 : 400);

  const cafeData = await validateRefreshToken(refreshToken);
  if (!cafeData) return fail(res, 'Invalid or expired refresh token', 401);

  let newToken;
  let newRefreshToken;
  if (cafeData.staff_id) {
    // Staff session — re-mint STAFF with the current role, and only while
    // both the staff account and the café are still active.
    const staffResult = await db.query(
      `SELECT cs.role AS staff_role, COALESCE(cs.token_version, 1) AS token_version, c.slug
       FROM cafe_staff cs
       JOIN cafes c ON cs.cafe_id = c.id
       WHERE cs.id = $1 AND cs.cafe_id = $2 AND cs.is_active = true AND c.is_active = true`,
      [cafeData.staff_id, cafeData.cafe_id]
    );
    if (staffResult.rows.length === 0) {
      await revokeRefreshToken(refreshToken);
      return fail(res, 'Account not found or deactivated', 401);
    }
    const staff = staffResult.rows[0];
    newToken = generateToken(cafeData.cafe_id, staff.slug, 'STAFF', cafeData.staff_id, null, staff.staff_role, staff.token_version);
    newRefreshToken = generateRefreshToken();
    await storeRefreshToken(cafeData.cafe_id, newRefreshToken, cafeData.staff_id);
  } else {
    // Same café (outlet stays outlet), current root version
    const session = await issueOwnerSession(cafeData.cafe_id);
    if (!session) return fail(res, 'Account not found or deactivated', 401);
    ({ token: newToken, refreshToken: newRefreshToken } = session);
  }

  await revokeRefreshToken(refreshToken); // Rotate: old one is single-use

  ok(res, { token: newToken, refreshToken: newRefreshToken }, 'Token refreshed successfully');
});
