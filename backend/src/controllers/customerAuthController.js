// Customer accounts: sign up, log in, forgot password (6-digit email code),
// profile, and order history across every café.
const bcrypt = require('bcryptjs');
const jwt    = require('jsonwebtoken');
const db     = require('../config/database');
const { createOtp, verifyOtp, checkSendCooldown } = require('../utils/otpStore');
const { sendPasswordResetEmail, sendOtpEmail, EmailLimitError } = require('../services/emailService');
const { ok, fail } = require('../utils/respond');
const asyncHandler = require('../utils/asyncHandler');
const logger       = require('../utils/logger');
const growth       = require('../services/growth');

const RESET = 'customer_reset';
const SIGNUP = 'customer_signup';
const VERIFY = 'customer_verify';

// Email a 6-digit code (60s between sends). Returns an error response or null.
async function sendCode(res, email, purpose, intro) {
  const wait = await checkSendCooldown(email, purpose);
  if (wait) return fail(res, `Please wait ${wait.retryAfter}s before asking for another code`, 429, 'OTP_COOLDOWN');
  const otp = await createOtp(email, purpose);
  if (!process.env.RESEND_API_KEY) {
    logger.warn('RESEND_API_KEY not set — %s code for %s: %s (dev only)', purpose, email, otp);
    return null;
  }
  try { await sendOtpEmail(email, otp, intro); } catch (e) {
    logger.error('customer %s email failed: %s', purpose, e.message);
    if (e instanceof EmailLimitError) return fail(res, e.message, 503, 'EMAIL_LIMIT');
    return fail(res, 'Could not send the email. Please check the address and try again.', 502);
  }
  return null;
}
const isEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e || '');
const cleanEmail = (e) => String(e || '').trim().toLowerCase();
// "+91 98xxxxxxxx" or a bare 10-digit Indian number; other countries 6–12 digits
const cleanPhone = (p) => {
  const s = String(p || '').trim();
  if (!s) return null;
  const digits = s.replace(/\D/g, '');
  if (/^\+/.test(s)) return digits.length >= 8 && digits.length <= 15 ? s.replace(/\s+/g, ' ') : undefined;
  return digits.length === 10 ? `+91 ${digits}` : undefined;
};

const sign = (c) => jwt.sign(
  { customerId: c.id, role: 'CUSTOMER', tv: c.token_version || 1 },
  process.env.JWT_SECRET,
  { expiresIn: '90d' }   // customers shouldn't be logged out between dinners
);
const pub = (c) => ({ id: c.id, name: c.name, email: c.email, phone: c.phone, email_verified: !!c.email_verified_at });

// Step 1 of sign-up: a 6-digit code to the email (proves it's really theirs)
exports.signupCode = asyncHandler(async (req, res) => {
  const email = cleanEmail(req.body.email);
  if (!isEmail(email)) return fail(res, 'Please enter a valid email');
  const taken = await db.query('SELECT 1 FROM customer_accounts WHERE LOWER(email) = $1', [email]);
  if (taken.rows.length) return fail(res, 'An account with this email already exists — log in instead', 409, 'EMAIL_TAKEN');
  const err = await sendCode(res, email, SIGNUP, 'Use the code below to create your DineVerse account.');
  return err || ok(res, {}, 'We sent a 6-digit code to your email');
});

// Step 2: the account is created only with the right code
exports.register = asyncHandler(async (req, res) => {
  const name  = String(req.body.name || '').trim();
  const email = cleanEmail(req.body.email);
  const phone = cleanPhone(req.body.phone);
  const password = String(req.body.password || '');
  if (!name) return fail(res, 'Please enter your name');
  if (!isEmail(email)) return fail(res, 'Please enter a valid email');
  if (phone === undefined || phone === null) return fail(res, 'Please enter a valid mobile number');
  if (password.length < 8) return fail(res, 'Password must be at least 8 characters');
  const code = String(req.body.code || '').trim();
  if (!/^\d{6}$/.test(code)) return fail(res, 'Enter the 6-digit code we emailed you', 400, 'OTP_REQUIRED');
  const v = await verifyOtp(email, code, SIGNUP);
  if (!v.valid) return fail(res, v.reason, 400, 'OTP_INVALID');

  const hash = await bcrypt.hash(password, 12);
  try {
    const r = await db.query(
      `INSERT INTO customer_accounts (name, email, phone, password_hash, last_login_at, email_verified_at)
       VALUES ($1, $2, $3, $4, NOW(), NOW()) RETURNING id, name, email, phone, token_version, email_verified_at`,
      [name.slice(0, 100), email, phone, hash]
    );
    const c = r.rows[0];
    return ok(res, { token: sign(c), customer: pub(c) }, 'Account created', 201);
  } catch (e) {
    if (e.code === '23505') return fail(res, 'An account with this email already exists — log in instead', 409, 'EMAIL_TAKEN');
    throw e;
  }
});

exports.login = asyncHandler(async (req, res) => {
  const email = cleanEmail(req.body.email);
  const password = String(req.body.password || '');
  const r = await db.query('SELECT * FROM customer_accounts WHERE LOWER(email) = $1 AND is_active = true', [email]);
  const c = r.rows[0];
  // Same message either way — don't reveal which emails have accounts
  if (!c || !(await bcrypt.compare(password, c.password_hash))) return fail(res, 'Wrong email or password', 401);
  await db.query('UPDATE customer_accounts SET last_login_at = NOW() WHERE id = $1', [c.id]);
  return ok(res, { token: sign(c), customer: pub(c) });
});

exports.forgotPassword = asyncHandler(async (req, res) => {
  const email = cleanEmail(req.body.email);
  if (!isEmail(email)) return fail(res, 'Please enter a valid email');
  const generic = () => ok(res, {}, 'If an account exists, we sent a 6-digit code to that email');
  const r = await db.query('SELECT id FROM customer_accounts WHERE LOWER(email) = $1 AND is_active = true', [email]);
  if (!r.rows.length) return generic();
  const wait = await checkSendCooldown(email, RESET);
  if (wait) return fail(res, `Please wait ${wait.retryAfter}s before asking for another code`, 429, 'OTP_COOLDOWN');
  const otp = await createOtp(email, RESET);
  if (!process.env.RESEND_API_KEY) {
    logger.warn('RESEND_API_KEY not set — customer reset code for %s printed (dev only)', email);
    logger.warn('code: %s', otp);
    return generic();
  }
  try { await sendPasswordResetEmail(email, otp); } catch (e) {
    logger.error('customer reset email failed: %s', e.message);
    return fail(res, 'Could not send the email. Please try again.', 502);
  }
  return generic();
});

exports.resetPassword = asyncHandler(async (req, res) => {
  const email = cleanEmail(req.body.email);
  const code  = String(req.body.code || '').trim();
  const password = String(req.body.password || '');
  if (!/^\d{6}$/.test(code)) return fail(res, 'Enter the 6-digit code from the email');
  if (password.length < 8) return fail(res, 'Password must be at least 8 characters');
  const v = await verifyOtp(email, code, RESET);
  if (!v.valid) return fail(res, v.reason, 400, 'OTP_INVALID');
  const hash = await bcrypt.hash(password, 12);
  // New password signs out every other phone
  const r = await db.query(
    `UPDATE customer_accounts SET password_hash = $2, token_version = token_version + 1, last_login_at = NOW(),
            email_verified_at = COALESCE(email_verified_at, NOW())   -- the code proved the email
     WHERE LOWER(email) = $1 AND is_active = true RETURNING id, name, email, phone, token_version, email_verified_at`,
    [email, hash]
  );
  if (!r.rows.length) return fail(res, 'Account not found', 404);
  return ok(res, { token: sign(r.rows[0]), customer: pub(r.rows[0]) }, 'Password changed');
});

exports.me = (req, res) => ok(res, { customer: pub(req.customer) });

// Accounts made before email codes: verify once to get DineVerse savings
exports.verifyEmailSend = asyncHandler(async (req, res) => {
  if (req.customer.email_verified_at) return ok(res, { customer: pub(req.customer) }, 'Email already verified');
  const err = await sendCode(res, cleanEmail(req.customer.email), VERIFY, 'Use the code below to verify your email and unlock DineVerse savings.');
  return err || ok(res, {}, 'We sent a 6-digit code to your email');
});

exports.verifyEmail = asyncHandler(async (req, res) => {
  const code = String(req.body.code || '').trim();
  if (!/^\d{6}$/.test(code)) return fail(res, 'Enter the 6-digit code from the email');
  const v = await verifyOtp(cleanEmail(req.customer.email), code, VERIFY);
  if (!v.valid) return fail(res, v.reason, 400, 'OTP_INVALID');
  const r = await db.query(
    `UPDATE customer_accounts SET email_verified_at = COALESCE(email_verified_at, NOW())
      WHERE id = $1 RETURNING id, name, email, phone, email_verified_at`, [req.customer.id]);
  return ok(res, { customer: pub(r.rows[0]) }, 'Email verified');
});

exports.updateMe = asyncHandler(async (req, res) => {
  const name  = req.body.name  !== undefined ? String(req.body.name).trim() : req.customer.name;
  const phone = req.body.phone !== undefined ? cleanPhone(req.body.phone) : req.customer.phone;
  if (!name) return fail(res, 'Please enter your name');
  if (phone === undefined) return fail(res, 'Please enter a valid mobile number');
  const r = await db.query(
    'UPDATE customer_accounts SET name = $2, phone = $3 WHERE id = $1 RETURNING id, name, email, phone, email_verified_at',
    [req.customer.id, name.slice(0, 100), phone]
  );
  return ok(res, { customer: pub(r.rows[0]) });
});

// Orders on this phone placed before logging in join the account.
// Each needs its secret, so nobody can claim someone else's order.
exports.claimOrders = asyncHandler(async (req, res) => {
  const list = Array.isArray(req.body.orders) ? req.body.orders.slice(0, 50) : [];
  let claimed = 0;
  for (const o of list) {
    if (!o?.id || !o?.customer_token) continue;
    const r = await db.query(
      `UPDATE orders SET customer_account_id = $1
       WHERE id = $2 AND customer_token = $3 AND customer_account_id IS NULL`,
      [req.customer.id, o.id, o.customer_token]
    ).catch(() => ({ rowCount: 0 }));
    claimed += r.rowCount;
  }
  return ok(res, { claimed });
});

exports.myOrders = asyncHandler(async (req, res) => {
  const r = await db.query(
    `SELECT o.id, o.customer_token, o.daily_order_number, o.order_type, o.status, o.delivery_status,
            o.final_amount, o.created_at, o.customer_name, o.table_number,
            c.name AS cafe_name, c.slug AS cafe_slug, c.logo_url AS cafe_logo,
            (SELECT string_agg(oi.item_name || ' × ' || oi.quantity, ', ' ORDER BY oi.item_name)
               FROM order_items oi WHERE oi.order_id = o.id) AS items_text
     FROM orders o JOIN cafes c ON c.id = o.cafe_id
     WHERE o.customer_account_id = $1
     ORDER BY o.created_at DESC LIMIT 50`,
    [req.customer.id]
  );
  return ok(res, { orders: r.rows });
});

// What this customer gets at a café right now: their reward-ladder step
// (and progress), plus any old credits
exports.perks = asyncHandler(async (req, res) => {
  const { rows: [cafe] } = await db.query('SELECT id FROM cafes WHERE slug = $1', [req.params.slug]);
  if (!cafe) return fail(res, 'Café not found', 404);
  const s = await growth.settings();
  const p = await growth.perksFor(db, s, { cafeId: cafe.id, account: req.customer, phone: req.query.phone });
  // Rewards are paid from the offer pool: pool too low, none offered now
  if (p.ladder?.reward && !(await growth.budgetAllows(db, s, p.ladder.reward.amount))) p.ladder.reward = null;
  return ok(res, { perks: {
    ladder: p.ladder, credits: p.credits, max_use_pct: s.cashback.max_use_pct,
    // Rewards wait for a verified email; tell the cart so it can ask
    needs_verification: !req.customer.email_verified_at,
  } });
});

// Credits balance + history (account page)
exports.credits = asyncHandler(async (req, res) => {
  const s = await growth.settings();
  const balance = await growth.creditBalance(db, req.customer.id, s.cashback.inactivity_days);
  const { rows } = await db.query(
    `SELECT cc.kind, cc.amount, cc.created_at, c.name AS cafe_name,
            (o.status = 'cancelled') AS cancelled
       FROM customer_credits cc
       LEFT JOIN orders o ON o.id = cc.order_id
       LEFT JOIN cafes c ON c.id = o.cafe_id
      WHERE cc.account_id = $1 ORDER BY cc.created_at DESC LIMIT 30`,
    [req.customer.id]
  );
  return ok(res, { balance, history: rows, cashback_percent: s.cashback.enabled ? s.cashback.percent : 0, inactivity_days: s.cashback.inactivity_days });
});
