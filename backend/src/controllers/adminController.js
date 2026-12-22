const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { body, validationResult } = require('express-validator');
const db = require('../config/database');
const { clearSetting } = require('../utils/platformSettings');
const logger = require('../utils/logger');
const { ok, fail, validationFail } = require('../utils/respond');
const asyncHandler = require('../utils/asyncHandler');
const { createOtp, verifyOtp } = require('../utils/otpStore');
const { sendPasswordResetEmail, sendBroadcastEmail } = require('../services/emailService');
const { notify } = require('../services/notificationService');

const generateAdminToken = (adminId) =>
  jwt.sign({ adminId, role: 'ADMIN' }, process.env.JWT_SECRET, { expiresIn: '7d' });

// ─── POST /api/admin/setup (one-time, only when no admins exist) ─
// Requires ADMIN_SETUP_ENABLED=true AND the ADMIN_SETUP_SECRET value —
// otherwise, after a DB restore/reset, the first visitor became platform admin.
exports.setup = asyncHandler(async (req, res) => {
  const expected = process.env.ADMIN_SETUP_SECRET || '';
  const sent = String(req.body.setup_secret || '');
  const secretOk = expected.length >= 16 && sent.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(expected));
  if (process.env.ADMIN_SETUP_ENABLED !== 'true' || !secretOk) {
    return fail(res, 'Admin setup is disabled', 403);
  }

  const existing = await db.query('SELECT COUNT(*) FROM developers');
  if (parseInt(existing.rows[0].count) > 0) {
    return fail(res, 'Setup already complete. Use /api/admin/login instead.', 409);
  }

  const { name, email, password } = req.body;
  if (!name || !email || !password) return fail(res, 'name, email and password are required');
  if (password.length < 8) return fail(res, 'Password must be at least 8 characters');

  const password_hash = await bcrypt.hash(password, 12);
  // Atomic "only if none exist" — two concurrent setups can't both succeed
  const result = await db.query(
    `INSERT INTO developers (name, email, password_hash)
     SELECT $1, $2, $3 WHERE NOT EXISTS (SELECT 1 FROM developers)
     RETURNING id, name, email, created_at`,
    [name, email.toLowerCase(), password_hash]
  );
  if (result.rows.length === 0) {
    return fail(res, 'Setup already complete. Use /api/admin/login instead.', 409);
  }
  const admin = result.rows[0];
  const token = generateAdminToken(admin.id);
  logger.info('Developer admin created: %s', admin.email);
  ok(res, { token, admin }, 'Admin account created', 201);
});

// ─── POST /api/admin/login ────────────────────────────────────
exports.validateLogin = [
  body('email').isEmail().normalizeEmail(),
  body('password').notEmpty(),
];

exports.login = asyncHandler(async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return validationFail(res, errors.array());

  const { email, password } = req.body;
  const result = await db.query(
    'SELECT * FROM developers WHERE email = $1 AND is_active = true',
    [email]
  );
  if (result.rows.length === 0) return fail(res, 'Invalid credentials', 401);

  const admin = result.rows[0];
  const isValid = await bcrypt.compare(password, admin.password_hash);
  if (!isValid) return fail(res, 'Invalid credentials', 401);

  const token = generateAdminToken(admin.id);
  const { password_hash, ...adminData } = admin;
  logger.info('Admin login: %s', admin.email);
  ok(res, { token, admin: adminData }, 'Login successful');
});

// ─── GET /api/admin/me ────────────────────────────────────────
exports.getMe = asyncHandler(async (req, res) => {
  const result = await db.query(
    'SELECT id, name, email, created_at FROM developers WHERE id = $1',
    [req.adminId]
  );
  if (result.rows.length === 0) return fail(res, 'Admin not found', 404);
  ok(res, { admin: result.rows[0] });
});

// ─── GET /api/admin/dashboard ────────────────────────────────
exports.getDashboard = asyncHandler(async (req, res) => {
  const [cafeStats, ticketStats, recentSignups, orderStats, cafeList] = await Promise.all([
    db.query(`
      SELECT
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days') AS new_this_month
      FROM cafes WHERE is_active = true
    `),
    db.query(`
      SELECT
        COUNT(*) FILTER (WHERE status = 'open')        AS open,
        COUNT(*) FILTER (WHERE status = 'in_progress') AS in_progress,
        COUNT(*) FILTER (WHERE status = 'resolved')    AS resolved
      FROM support_tickets
    `),
    db.query(`SELECT id, name, email, created_at FROM cafes ORDER BY created_at DESC LIMIT 5`),

    // Platform-wide order + customer + revenue stats
    // "visits" = distinct (customer_phone, cafe_id, calendar_day) combos so multiple
    // orders from the same customer in one sitting count as a single visit.
    db.query(`
      SELECT
        COUNT(*)                                                    AS total_orders,
        COUNT(*) FILTER (WHERE status = 'paid')                     AS paid_orders,
        COALESCE(SUM(final_amount) FILTER (WHERE status = 'paid'), 0) AS total_revenue,
        COUNT(DISTINCT customer_phone) FILTER (WHERE customer_phone IS NOT NULL) AS unique_customers,
        COUNT(DISTINCT (cafe_id, customer_phone, DATE(created_at AT TIME ZONE 'Asia/Kolkata')))
          FILTER (WHERE customer_phone IS NOT NULL)                 AS total_visits
      FROM orders
    `),

    // Per-café order + visit counts for the café list
    db.query(`
      SELECT
        c.id, c.name, c.slug, c.email, c.is_active, c.created_at,
        COUNT(o.id)                                                                       AS total_orders,
        COUNT(o.id) FILTER (WHERE o.status = 'paid')                                     AS paid_orders,
        COALESCE(SUM(o.final_amount) FILTER (WHERE o.status = 'paid'), 0)                AS total_revenue,
        COUNT(DISTINCT (o.customer_phone, DATE(o.created_at AT TIME ZONE 'Asia/Kolkata')))
          FILTER (WHERE o.customer_phone IS NOT NULL)                                     AS unique_visits
      FROM cafes c
      LEFT JOIN orders o ON o.cafe_id = c.id
      GROUP BY c.id, c.name, c.slug, c.email, c.is_active, c.created_at
      ORDER BY total_orders DESC
    `),
  ]);

  // commission_amount column added in migration 059 — may not exist in all deployments.
  let commissionData = { total_commission: 0, this_month_commission: 0 };
  try {
    const r = await db.query(`
      SELECT
        COALESCE(SUM(commission_amount), 0)                                                         AS total_commission,
        COALESCE(SUM(commission_amount) FILTER (WHERE created_at >= DATE_TRUNC('month', NOW())), 0) AS this_month_commission
      FROM orders
    `);
    commissionData = r.rows[0];
  } catch (_) { /* column not yet migrated — return zeros */ }

  const os = orderStats.rows[0];
  ok(res, {
    cafes:          cafeStats.rows[0],
    commission: {
      total:       parseFloat(commissionData.total_commission),
      this_month:  parseFloat(commissionData.this_month_commission),
      paid_orders: parseInt(os.paid_orders),
    },
    orders: {
      total:            parseInt(os.total_orders),
      paid:             parseInt(os.paid_orders),
      total_revenue:    parseFloat(os.total_revenue),
      unique_customers: parseInt(os.unique_customers),
      total_visits:     parseInt(os.total_visits),
    },
    tickets:        ticketStats.rows[0],
    recent_signups: recentSignups.rows,
    cafe_list:      cafeList.rows.map((c) => ({
      id:            c.id,
      name:          c.name,
      slug:          c.slug,
      email:         c.email,
      is_active:     c.is_active,
      created_at:    c.created_at,
      total_orders:  parseInt(c.total_orders),
      paid_orders:   parseInt(c.paid_orders),
      total_revenue: parseFloat(c.total_revenue),
      unique_visits: parseInt(c.unique_visits),
    })),
  });
});

// ─── GET /api/admin/cafes ─────────────────────────────────────
exports.getCafes = asyncHandler(async (req, res) => {
  const { search, page = 1, limit = 20 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(limit);

  let filter = '';
  const params = [];
  let idx = 1;

  if (search) {
    filter = `WHERE (c.name ILIKE $${idx} OR c.email ILIKE $${idx} OR c.slug ILIKE $${idx})`;
    params.push(`%${search}%`);
    idx++;
  }

  let countRes, rowsRes;
  try {
    countRes = await db.query(`SELECT COUNT(*) FROM cafes c ${filter}`, params);
    rowsRes = await db.query(
      `SELECT c.id, c.name, c.email, c.slug, c.phone, c.is_active, c.created_at,
              COALESCE(ord.total_orders, 0) AS total_orders,
              COALESCE(mi.menu_items,    0) AS menu_items
       FROM cafes c
       LEFT JOIN LATERAL (
         SELECT COUNT(*) AS total_orders FROM orders WHERE cafe_id = c.id
       ) ord ON true
       LEFT JOIN LATERAL (
         SELECT COUNT(*) AS menu_items FROM menu_items WHERE cafe_id = c.id
       ) mi ON true
       ${filter}
       ORDER BY c.created_at DESC
       LIMIT $${idx} OFFSET $${idx + 1}`,
      [...params, parseInt(limit), offset]
    );
  } catch (err) {
    logger.error('getCafes DB error: %s', err.message);
    return fail(res, `Database error: ${err.message}`, 500);
  }

  ok(res, {
    cafes: rowsRes.rows,
    total: parseInt(countRes.rows[0].count),
    page: parseInt(page),
    limit: parseInt(limit),
  });
});

// ─── PATCH /api/admin/cafes/:id ───────────────────────────────
exports.updateCafe = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { is_active, commission_rate } = req.body;

  // Block deactivation if the café has outstanding cash commission dues
  if (is_active === false || is_active === 'false') {
    const cashDueRes = await db.query(
      `SELECT COUNT(*) FROM orders WHERE cafe_id = $1 AND commission_status = 'cash_due'`,
      [id]
    );
    if (parseInt(cashDueRes.rows[0].count) > 0) {
      return fail(
        res,
        'Cannot deactivate: this café has outstanding commission dues. Settle all cash commissions first.',
        400
      );
    }
  }

  if (is_active !== undefined) {
    await db.query('UPDATE cafes SET is_active = $1 WHERE id = $2', [is_active, id]);
  }

  if (commission_rate !== undefined) {
    const rate = parseFloat(commission_rate);
    if (isNaN(rate) || rate < 0 || rate > 100) return fail(res, 'commission_rate must be 0–100', 400);
    await db.query('UPDATE cafes SET commission_rate = $1 WHERE id = $2', [rate, id]);
  }

  const result = await db.query(
    `SELECT id, name, email, is_active, commission_rate FROM cafes WHERE id = $1`,
    [id]
  );
  if (result.rows.length === 0) return fail(res, 'Café not found', 404);
  ok(res, { cafe: result.rows[0] }, 'Café updated');
});

// ─── GET /api/admin/revenue ───────────────────────────────────
exports.getRevenue = asyncHandler(async (req, res) => {
  const { from, to } = req.query;
  let where = "WHERE p.status = 'completed'";
  const params = [];
  let idx = 1;
  if (from) { where += ` AND p.created_at >= $${idx++}`; params.push(from); }
  if (to)   { where += ` AND p.created_at <= $${idx++}`; params.push(to + ' 23:59:59'); }

  const [payments, monthly] = await Promise.all([
    db.query(
      `SELECT p.id, p.razorpay_payment_id, p.amount_paise, p.plan_type, p.created_at,
              c.name AS cafe_name, c.email AS cafe_email
       FROM payments p JOIN cafes c ON p.cafe_id = c.id
       ${where}
       ORDER BY p.created_at DESC`,
      params
    ),
    db.query(`
      SELECT DATE_TRUNC('month', created_at) AS month,
             COUNT(*) AS count,
             SUM(amount_paise) AS total_paise
      FROM payments
      WHERE status = 'completed'
      GROUP BY DATE_TRUNC('month', created_at)
      ORDER BY month DESC
      LIMIT 12
    `),
  ]);

  ok(res, {
    payments: payments.rows.map((p) => ({ ...p, amount_rupees: p.amount_paise / 100 })),
    monthly_breakdown: monthly.rows.map((m) => ({
      month: m.month,
      count: parseInt(m.count),
      total_rupees: parseInt(m.total_paise) / 100,
    })),
  });
});

// ─── GET /api/admin/tickets ───────────────────────────────────
exports.getTickets = asyncHandler(async (req, res) => {
  const { status } = req.query;
  let where = 'WHERE 1=1';
  const params = [];
  if (status) { where += ' AND status = $1'; params.push(status); }

  const result = await db.query(
    `SELECT id, cafe_id, cafe_name, cafe_email, subject, message,
            status, admin_reply, replied_at, created_at, updated_at
     FROM support_tickets ${where}
     ORDER BY
       CASE status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 1 ELSE 2 END,
       created_at DESC`,
    params
  );
  ok(res, { tickets: result.rows });
});

// ─── PATCH /api/admin/tickets/:id ────────────────────────────
exports.replyTicket = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { admin_reply, status } = req.body;
  if (!admin_reply && !status) return fail(res, 'Provide admin_reply or status');

  const result = await db.query(
    `UPDATE support_tickets
     SET admin_reply = COALESCE($1, admin_reply),
         replied_at  = CASE WHEN $1 IS NOT NULL THEN NOW() ELSE replied_at END,
         status      = COALESCE($2, status)
     WHERE id = $3
     RETURNING *`,
    [admin_reply || null, status || null, id]
  );
  if (result.rows.length === 0) return fail(res, 'Ticket not found', 404);

  // Notify cafe owner via socket if connected
  if (req.io && result.rows[0].cafe_id) {
    req.io.to(`cafe:${result.rows[0].cafe_id}`).emit('ticket_reply', {
      ticket_id: id,
      admin_reply: result.rows[0].admin_reply,
      status: result.rows[0].status,
    });
  }

  ok(res, { ticket: result.rows[0] }, 'Ticket updated');
});

// ─── GET /api/admin/analytics ─────────────────────────────────
exports.getAnalytics = asyncHandler(async (req, res) => {
  const [signupsByMonth, topCafes] = await Promise.all([
    // New signups per month (last 12)
    db.query(`
      SELECT DATE_TRUNC('month', created_at) AS month, COUNT(*) AS count
      FROM cafes
      GROUP BY DATE_TRUNC('month', created_at)
      ORDER BY month DESC LIMIT 12
    `),
    // Top cafes by orders + GMV
    db.query(`
      SELECT c.id, c.name, c.email,
             COUNT(o.id) AS total_orders,
             COALESCE(SUM(o.final_amount) FILTER (WHERE o.status='paid'), 0) AS total_revenue
      FROM cafes c
      LEFT JOIN orders o ON o.cafe_id = c.id
      GROUP BY c.id, c.name, c.email
      ORDER BY total_orders DESC LIMIT 10
    `),
  ]);

  ok(res, {
    signups_by_month: signupsByMonth.rows,
    top_cafes: topCafes.rows,
  });
});

// ─── POST /api/admin/forgot-password ──────────────────────────
exports.forgotPassword = asyncHandler(async (req, res) => {
  const { email } = req.body;
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return fail(res, 'Valid email is required');
  }

  // Check if SMTP is configured
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) {
    logger.error('SMTP not configured - cannot send admin password reset email');
    return fail(res, 'Email service is not configured. Please contact support.');
  }

  const result = await db.query(
    'SELECT id FROM developers WHERE email = $1 AND is_active = true',
    [email.toLowerCase()]
  );
  if (result.rows.length === 0) {
    return fail(res, 'No admin account found with this email', 404);
  }

  try {
    const otp = await createOtp(email, 'admin_reset');
    await sendPasswordResetEmail(email, otp);
    ok(res, {}, 'Reset code sent to your admin email');
  } catch (error) {
    logger.error('Failed to send admin password reset email:', error.message);
    return fail(res, 'Failed to send password reset email. Please try again later.');
  }
});

// ─── POST /api/admin/reset-password ───────────────────────────
exports.validateResetPassword = [
  body('email').isEmail().normalizeEmail(),
  body('otp').trim().notEmpty(),
  body('password').isLength({ min: 8 }).withMessage('Password must be at least 8 characters'),
];

exports.resetPassword = asyncHandler(async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return validationFail(res, errors.array());

  const { email, otp, password } = req.body;
  const otpCheck = await verifyOtp(email, otp, 'admin_reset');
  if (!otpCheck.valid) return fail(res, otpCheck.reason);

  const password_hash = await bcrypt.hash(password, 12);
  const result = await db.query(
    'UPDATE developers SET password_hash = $1 WHERE email = $2 AND is_active = true RETURNING id',
    [password_hash, email.toLowerCase()]
  );
  if (result.rowCount === 0) return fail(res, 'Admin account not found', 404);

  logger.info('Admin password reset: %s', email);
  ok(res, {}, 'Password updated — you can now log in');
});

// ─── GET /api/admin/settings ──────────────────────────────────
// Get all platform settings (admin only)
exports.getSettings = asyncHandler(async (req, res) => {
  const result = await db.query(
    `SELECT key, value, description, is_public, updated_at, updated_by
     FROM platform_settings
     ORDER BY updated_at DESC`
  );
  ok(res, { settings: result.rows });
});

// ─── GET /api/admin/public-settings/:key ──────────────────────
// Public endpoint — retrieve public settings by key (no auth)
exports.getPublicSetting = asyncHandler(async (req, res) => {
  const { key } = req.params;
  const result = await db.query(
    `SELECT value FROM platform_settings
     WHERE key = $1 AND is_public = true`,
    [key]
  );
  if (result.rows.length === 0) {
    return fail(res, 'Setting not found or not public', 404);
  }
  let value = result.rows[0].value;
  // If value is a string, parse JSON; otherwise it is already JSON object/value
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch (e) {
      // Keep as string
    }
  }
  ok(res, { key, value });
});

// ─── PUT /api/admin/settings/:key ────────────────────────────
// Update a platform setting by key
exports.updateSetting = asyncHandler(async (req, res) => {
  const { key } = req.params;
  const { value, description, is_public } = req.body;

  if (!value) {
    return fail(res, 'value is required');
  }

  // Store value as JSONB; PostgreSQL handles JSON encoding
  let valueToStore = typeof value === 'object' ? value : JSON.parse(value);
  // DineVerse delivery rates: keep them sane (no negative fees, sensible limits)
  if (key === 'dv_delivery') valueToStore = require('../services/dvDelivery').normalise(valueToStore);

  const result = await db.query(
    `INSERT INTO platform_settings (key, value, description, is_public, updated_by, updated_at)
     VALUES ($1, $2::JSONB, $3, COALESCE($4, false), $5, NOW())
     ON CONFLICT (key) DO UPDATE SET
       value = $2::JSONB,
       description = COALESCE($3, platform_settings.description),
       is_public = COALESCE($4, platform_settings.is_public),
       updated_by = $5,
       updated_at = NOW()
     RETURNING key, value, description, is_public, updated_at`,
    [key, valueToStore, description || null, is_public || null, req.adminId]
  );

  await clearSetting(key); // applies immediately on public paths
  if (key === 'growth') require('../services/growth').resetOffersMemo();
  logger.info('Admin updated setting: %s', key);
  ok(res, { setting: result.rows[0] }, 'Setting updated');
});

// ─── GET /api/admin/cafes/:id/stats ───────────────────────────
// Deep-dive statistics for a specific cafe
exports.getCafeStats = asyncHandler(async (req, res) => {
  const { id } = req.params;

  const [cafe, orders, revenue, menuStats, ratings] = await Promise.all([
    // Cafe details
    db.query(
      `SELECT id, name, email, slug, phone, is_active, created_at,
              address, city, country, description, logo_url, cover_image_url,
              gst_number, gst_rate, fssai_number, business_type, tax_inclusive, opening_hours, timezone
       FROM cafes WHERE id = $1`,
      [id]
    ),
    // Orders: total count + status breakdown
    db.query(
      `SELECT
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE status = 'pending') AS pending,
        COUNT(*) FILTER (WHERE status = 'confirmed') AS confirmed,
        COUNT(*) FILTER (WHERE status = 'preparing') AS preparing,
        COUNT(*) FILTER (WHERE status = 'ready') AS ready,
        COUNT(*) FILTER (WHERE status = 'served') AS served,
        COUNT(*) FILTER (WHERE status = 'cancelled') AS cancelled
       FROM orders WHERE cafe_id = $1`,
      [id]
    ),
    // Revenue: total + breakdown by status
    db.query(
      `SELECT
        COALESCE(SUM(final_amount), 0) AS total_revenue,
        COALESCE(SUM(final_amount) FILTER (WHERE status = 'paid'), 0) AS revenue_paid,
        COALESCE(SUM(final_amount) FILTER (WHERE status = 'pending'), 0) AS revenue_pending,
        COUNT(*) FILTER (WHERE status = 'paid') AS completed_orders
       FROM orders WHERE cafe_id = $1`,
      [id]
    ),
    // Menu: categories and item count
    db.query(
      `SELECT
        COUNT(*) FILTER (WHERE m.is_available = true) AS available_items,
        COUNT(*) AS total_items,
        COUNT(DISTINCT m.category_id) AS total_categories
       FROM menu_items m WHERE m.cafe_id = $1`,
      [id]
    ),
    // Ratings: average + count
    db.query(
      `SELECT
        COALESCE(AVG(rating), 0)::numeric(3,2) AS avg_rating,
        COUNT(*) AS total_ratings
       FROM order_ratings WHERE cafe_id = $1`,
      [id]
    ),
  ]);

  if (cafe.rows.length === 0) {
    return fail(res, 'Café not found', 404);
  }

  const o = orders.rows[0];
  const r = revenue.rows[0];
  const m = menuStats.rows[0];
  const rat = ratings.rows[0];

  ok(res, {
    cafe: cafe.rows[0],
    orders: {
      total: parseInt(o.total),
      pending: parseInt(o.pending),
      confirmed: parseInt(o.confirmed),
      preparing: parseInt(o.preparing),
      ready: parseInt(o.ready),
      served: parseInt(o.served),
      cancelled: parseInt(o.cancelled),
    },
    revenue: {
      total: parseFloat(r.total_revenue),
      paid: parseFloat(r.revenue_paid),
      pending: parseFloat(r.revenue_pending),
      completed_orders: parseInt(r.completed_orders),
    },
    menu: {
      available_items: parseInt(m.available_items),
      total_items: parseInt(m.total_items),
      total_categories: parseInt(m.total_categories),
    },
    ratings: {
      avg_rating: parseFloat(rat.avg_rating),
      total_ratings: parseInt(rat.total_ratings),
    },
  });
});

// ─── POST /api/admin/broadcast ────────────────────────────────
// Send announcement email to all active cafes
// Accepts: { subject, message, plan_filter: 'all'|'paid'|'trial' }
exports.broadcastEmail = asyncHandler(async (req, res) => {
  const { subject, message, plan_filter = 'all' } = req.body;

  if (!subject || !message) {
    return fail(res, 'subject and message are required');
  }

  // Wrap plain text message in minimal HTML for email clients
  const htmlBody = `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
      <h2 style="color:#f97316;margin-bottom:16px">DineVerse Platform Notice</h2>
      <div style="color:#374151;white-space:pre-wrap;line-height:1.6">${message.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</div>
      <hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0"/>
      <p style="color:#9ca3af;font-size:12px">DineVerse — Café Ordering Platform · You received this as a registered café owner.</p>
    </div>
  `;

  const cafesResult = await db.query(`SELECT id, email FROM cafes WHERE is_active = true AND parent_cafe_id IS NULL`);

  const cafes = cafesResult.rows;
  if (cafes.length === 0) {
    return fail(res, 'No cafes to broadcast to', 400);
  }

  // Send emails
  let successCount = 0;
  let failedEmails = [];

  for (const cafe of cafes) {
    try {
      await sendBroadcastEmail(cafe.email, subject, htmlBody);
      successCount++;
    } catch (err) {
      logger.error('Failed to send broadcast to café %s: %s', cafe.email, err.message);
      failedEmails.push(cafe.email);
    }
  }

  logger.info('Admin broadcast email sent to %d cafes (failed: %d)', successCount, failedEmails.length);
  ok(res, {
    sent: successCount,
    failed: failedEmails.length,
    failed_emails: failedEmails,
  }, `Broadcast sent to ${successCount} café(s)`);
});

// ─── POST /api/admin/cafes/:id/notify ─────────────────────────
// Send an in-app notification (and optionally email) to a specific café owner
exports.notifyCafe = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { title, message, send_email = false } = req.body;

  if (!title || !message) return fail(res, 'title and message are required');

  const result = await db.query(
    `SELECT id, email FROM cafes WHERE id = $1 AND is_active = true`,
    [id]
  );
  if (result.rows.length === 0) return fail(res, 'Café not found', 404);

  const cafe = result.rows[0];
  await notify(req.io, cafe.id, cafe.email, {
    type: 'admin_notice',
    title,
    body: message,
    email: send_email,
  });

  ok(res, {}, `Notification sent to café`);
});

// ─── GET /api/admin/commission ────────────────────────────────
// Per-café commission report: auto-collected (online) + outstanding (cash).
// Admin uses this to know which cafés owe money and how much.
exports.getCommissionReport = asyncHandler(async (req, res) => {
  const { from, to, status } = req.query; // status: 'cash_due' | 'auto_deducted' | 'all'
  // Bring each café's platform charge up to date (finished months)
  const platformCharge = require('../services/platformCharge');
  const pcCfg = await platformCharge.config();
  const { rows: active } = await db.query('SELECT id FROM cafes WHERE is_active = true');
  for (const c of active) await platformCharge.syncCharges(db, c.id, pcCfg);

  const rows = await db.query(
    `SELECT
       c.id, c.name, c.email, c.slug, c.commission_rate,

       -- Online: commission auto-deducted via Razorpay transfer
       COALESCE(SUM(o.commission_amount) FILTER (WHERE o.commission_status = 'auto_deducted'), 0) AS online_commission_collected,
       COALESCE(COUNT(*)                FILTER (WHERE o.commission_status = 'auto_deducted'), 0) AS online_orders,

       -- Cash: commission owed by café to DineVerse, net of DineVerse-funded
       -- offer discounts (same figure the owner sees and pays)
       GREATEST(COALESCE(SUM(o.commission_amount - COALESCE(o.platform_discount_amount, 0))
                FILTER (WHERE o.commission_status = 'cash_due'), 0) + COALESCE(pc.due, 0), 0) AS cash_commission_owed,
       COALESCE(pc.due, 0) AS platform_charge_due,
       COALESCE(COUNT(*)                FILTER (WHERE o.commission_status = 'cash_due'), 0) AS cash_orders_pending,
       -- Signed: + the café owes DineVerse, − DineVerse owes the café (rewards > fees)
       COALESCE(SUM(o.commission_amount - COALESCE(o.platform_discount_amount, 0))
                FILTER (WHERE o.commission_status = 'cash_due'), 0) + COALESCE(pc.due, 0) AS net_balance,
       c.upi_id,

       -- Previously collected cash commissions
       COALESCE(SUM(o.commission_amount) FILTER (WHERE o.commission_status = 'collected'), 0) AS cash_commission_collected,

       -- Grand totals
       COALESCE(SUM(o.final_amount),      0) AS total_gmv,
       COALESCE(SUM(o.commission_amount), 0) AS total_commission,
       COALESCE(COUNT(*),                 0) AS total_paid_orders

     FROM cafes c
     LEFT JOIN orders o ON o.cafe_id = c.id
       AND o.status = 'paid'
       AND ($1::date IS NULL OR o.created_at >= $1)
       AND ($2::date IS NULL OR o.created_at <= $2 + INTERVAL '1 day')
     LEFT JOIN (SELECT cafe_id, SUM(amount) AS due FROM platform_charges WHERE status = 'due' GROUP BY cafe_id) pc
       ON pc.cafe_id = c.id
     WHERE c.is_active = true
     GROUP BY c.id, c.name, c.email, c.slug, c.commission_rate, c.upi_id, pc.due
     HAVING ($3::text IS NULL OR $3 = 'all'
             OR ($3 = 'owe_cafe' AND COALESCE(SUM(o.commission_amount - COALESCE(o.platform_discount_amount, 0))
                                          FILTER (WHERE o.commission_status = 'cash_due'), 0) + COALESCE(pc.due, 0) < 0)
             OR ($3 = 'cash_due' AND COALESCE(SUM(o.commission_amount) FILTER (WHERE o.commission_status = 'cash_due'), 0) + COALESCE(pc.due, 0) > 0)
             OR ($3 = 'auto_deducted' AND COALESCE(SUM(o.commission_amount) FILTER (WHERE o.commission_status = 'auto_deducted'), 0) > 0))
     ORDER BY cash_commission_owed DESC, c.name`,
    [from || null, to || null, status || null]
  );

  const bal = new Map((await require('../services/balance').balances(db, rows.rows.map((r) => r.id))).map((b) => [b.cafe_id, b]));
  for (const r of rows.rows) {
    const b = bal.get(r.id);
    if (!b) continue;
    r.net_balance = b.net; r.cash_commission_owed = b.cafe_owes; r.pending_claim = b.pending_claim;
    r.rewards_credit = b.rewards; r.fees_held = b.fees_held; r.delivery_held = b.delivery_held;
    if (b.pending_claim?.proof_key) r.pending_claim.proof_url = await require('../services/paymentProofs').viewUrl(b.pending_claim.proof_key);
  }
  const totals = rows.rows.reduce((acc, r) => ({
    online_commission_collected: acc.online_commission_collected + parseFloat(r.online_commission_collected),
    cash_commission_owed:        acc.cash_commission_owed        + parseFloat(r.cash_commission_owed),
    cash_commission_collected:   acc.cash_commission_collected   + parseFloat(r.cash_commission_collected),
    total_gmv:                   acc.total_gmv                   + parseFloat(r.total_gmv),
    total_commission:            acc.total_commission            + parseFloat(r.total_commission),
  }), { online_commission_collected: 0, cash_commission_owed: 0, cash_commission_collected: 0, total_gmv: 0, total_commission: 0 });

  ok(res, {
    cafes:  rows.rows.map((r) => ({
      ...r,
      commission_rate:              parseFloat(r.commission_rate),
      online_commission_collected:  parseFloat(r.online_commission_collected),
      cash_commission_owed:         parseFloat(r.cash_commission_owed),
      net_balance:                  parseFloat(r.net_balance),
      platform_charge_due:          parseFloat(r.platform_charge_due),
      dineverse_owes:               Math.max(0, -parseFloat(r.net_balance)),
      cash_commission_collected:    parseFloat(r.cash_commission_collected),
      cash_orders_pending:          parseInt(r.cash_orders_pending),
      online_orders:                parseInt(r.online_orders),
      total_gmv:                    parseFloat(r.total_gmv),
      total_commission:             parseFloat(r.total_commission),
      total_paid_orders:            parseInt(r.total_paid_orders),
    })),
    totals,
  });
});

// ─── POST /api/admin/commission/collect ───────────────────────
// "Clear balance": the money moved (café → DineVerse confirmed received, or
// DineVerse → café paid by UPI). Everything up to now is settled, the
// settlement is kept as history, and a new count starts at zero.
exports.collectCashCommission = asyncHandler(async (req, res) => {
  const { cafe_id, payment_reference, notes } = req.body;
  if (!cafe_id) return fail(res, 'cafe_id is required');
  const method = ['upi', 'bank', 'razorpay', 'cash'].includes(req.body.method) ? req.body.method : 'upi';
  const balance = require('../services/balance');

  const client = await db.pool.connect();
  let done;
  try {
    await client.query('BEGIN');
    await client.query('SELECT 1 FROM cafes WHERE id = $1 FOR UPDATE', [cafe_id]);
    const proofs = require('../services/paymentProofs');
    if (req.body.proof_key && !proofs.validKey(cafe_id, req.body.proof_key)) {
      await client.query('ROLLBACK'); return fail(res, 'Upload the screenshot again');
    }
    done = await balance.settle(client, cafe_id, {
      adminProofKey: req.body.proof_key || null,
      method, reference: String(payment_reference || '').trim().slice(0, 100) || null,
      notes: String(notes || '').trim().slice(0, 300) || null,
    });
    if (!done) { await client.query('ROLLBACK'); return fail(res, 'Nothing outstanding for this café', 404); }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  const net = parseFloat(done.settlement.net_amount);
  const amt = `₹${Math.abs(net).toFixed(2)}`;
  const ref = done.settlement.payment_reference ? ` (ref ${done.settlement.payment_reference})` : '';
  logger.info('Balance cleared: café=%s net=%s method=%s ref=%s', cafe_id, net, method, done.settlement.payment_reference || 'none');
  notify(req.io, cafe_id, done.balance.email, net < 0
    ? { type: 'balance_cleared', title: `DineVerse paid you ${amt}`, body: `Sent to your UPI${ref}. Your balance is now ₹0.`, email: true }
    : { type: 'balance_cleared', title: `Payment of ${amt} received`, body: `Thank you${ref}. Your DineVerse balance is now ₹0.`, email: true }
  ).catch(() => {});
  ok(res, { settlement: done.settlement, net, amount_collected: Math.max(0, net) },
    net < 0 ? `Recorded: DineVerse paid the café ${amt}` : net > 0 ? `${amt} received — balance cleared` : 'Balance cleared');
});

// ─── POST /api/admin/commission/proof-upload ──────────────────
// Screenshot of a payment DineVerse made to a café (optional)
exports.presignProof = asyncHandler(async (req, res) => {
  const { cafe_id, contentType, size } = req.body;
  if (!cafe_id) return fail(res, 'cafe_id is required');
  const r = await require('../services/paymentProofs').presignUpload(cafe_id, contentType, Number(size));
  if (r.error) return fail(res, r.error, r.status || 400);
  ok(res, r);
});

// ─── POST /api/admin/commission/remind ────────────────────────
// Remind one café (or every café with a balance) about what's pending
exports.remindBalance = asyncHandler(async (req, res) => {
  const { remindBalances } = require('../services/balanceReminders');
  const sent = await remindBalances(req.io, req.body.cafe_id ? [req.body.cafe_id] : null);
  ok(res, { sent }, sent ? `Reminder sent to ${sent} café${sent === 1 ? '' : 's'}` : 'No balance pending');
});

// ─── POST /api/admin/commission/claims/:id/reject ─────────────
// The café said "I've paid" but the money never arrived
exports.rejectBalanceClaim = asyncHandler(async (req, res) => {
  const { rows: [c] } = await db.query(
    `UPDATE balance_claims SET status = 'rejected', resolved_at = NOW()
      WHERE id = $1 AND status = 'pending' RETURNING cafe_id, amount, reference`, [req.params.id]);
  if (!c) return fail(res, 'Claim not found', 404);
  const { rows: [cafe] } = await db.query('SELECT email FROM cafes WHERE id = $1', [c.cafe_id]);
  notify(req.io, c.cafe_id, cafe?.email, {
    type: 'balance_claim_rejected', title: 'Payment not found',
    body: `We could not find your payment of ₹${parseFloat(c.amount).toFixed(2)}${c.reference ? ` (ref ${c.reference})` : ''}. Please check and send it again from Billing.`,
    email: true,
  }).catch(() => {});
  ok(res, {}, 'Marked as not received — the café was told');
});

// ─── GET /api/admin/commission/settlements ────────────────────
exports.getSettlements = asyncHandler(async (req, res) => {
  const { cafe_id } = req.query;
  const result = await db.query(
    `SELECT cs.*, c.name AS cafe_name, c.email AS cafe_email
     FROM commission_settlements cs
     JOIN cafes c ON c.id = cs.cafe_id
     WHERE ($1::uuid IS NULL OR cs.cafe_id = $1)
     ORDER BY cs.created_at DESC LIMIT 100`,
    [cafe_id || null]
  );
  const proofs = require('../services/paymentProofs');
  for (const r of result.rows) {
    r.cafe_proof_url = await proofs.viewUrl(r.cafe_proof_key);
    r.admin_proof_url = await proofs.viewUrl(r.admin_proof_key);
  }
  ok(res, { settlements: result.rows });
});

// ─── GET /api/admin/growth/stats — this month's growth-offer economics ───
// Money in: app fees + growth fees. Money out: first-visit discounts + credits
// issued (the budget). Plus customer sign-ups and credits still unspent.
exports.getGrowthStats = asyncHandler(async (req, res) => {
  const growth = require('../services/growth');
  const s = await growth.settings();
  const { rows: [m] } = await db.query(
    `SELECT
       COALESCE(SUM(platform_fee) FILTER (WHERE COALESCE(platform_fee_rate, 0) = 0), 0) AS app_fees,
       COALESCE(SUM(growth_fee) FILTER (WHERE status = 'paid'), 0)                     AS growth_fees,
       COALESCE(SUM(first_visit_discount), 0)                                           AS first_visit_spent,
       COUNT(*) FILTER (WHERE first_visit_discount > 0)                                 AS first_visit_orders,
       COALESCE(SUM(instant_discount), 0)                                               AS saving_spent,
       COUNT(*) FILTER (WHERE instant_discount > 0)                                     AS saving_orders,
       COUNT(*) FILTER (WHERE ladder_key = 'first')                                     AS ladder_first,
       COUNT(*) FILTER (WHERE ladder_key = 'voucher')                                   AS ladder_voucher,
       COUNT(*) FILTER (WHERE ladder_key LIKE 'stamp:%')                                AS ladder_stamp,
       COALESCE(SUM(credits_used), 0)                                                   AS credits_spent,
       COUNT(*) FILTER (WHERE customer_account_id IS NOT NULL)                          AS account_orders,
       COUNT(*)                                                                         AS all_orders
     FROM orders
     WHERE created_at >= DATE_TRUNC('month', NOW()) AND status <> 'cancelled'`
  );
  const { rows: [c] } = await db.query(
    `SELECT
       (SELECT COALESCE(SUM(amount), 0) FROM customer_credits WHERE kind = 'earn' AND created_at >= DATE_TRUNC('month', NOW())) AS credits_issued,
       (SELECT COUNT(*) FROM customer_accounts) AS accounts,
       (SELECT COUNT(*) FROM customer_accounts WHERE created_at >= DATE_TRUNC('month', NOW())) AS new_accounts`
  );
  const b = await growth.budget(db, s);
  ok(res, {
    settings: s,
    month: {
      app_fees: parseFloat(m.app_fees), growth_fees: parseFloat(m.growth_fees),
      first_visit_spent: parseFloat(m.first_visit_spent), first_visit_orders: Number(m.first_visit_orders),
      saving_spent: parseFloat(m.saving_spent), saving_orders: Number(m.saving_orders),
      ladder: { first: Number(m.ladder_first), voucher: Number(m.ladder_voucher), stamp: Number(m.ladder_stamp) },
      pool: b.pool, from_profit: b.from_profit, reserve: b.reserve, usable: b.usable,
      // Profit-funded budget: received − running costs, share_pct % of that
      subscriptions: b.subscriptions, fees_received: b.fees, received: b.received,
      costs: b.costs, profit: b.profit, share_pct: b.share_pct, budget_left: b.left,
      credits_issued: parseFloat(c.credits_issued), credits_spent: parseFloat(m.credits_spent),
      budget_used: b.spent, budget: b.total,
      account_orders: Number(m.account_orders), all_orders: Number(m.all_orders),
    },
    accounts: Number(c.accounts), new_accounts: Number(c.new_accounts),
  });
});

// Cancellations per café: how much is being voided, how much of it after the
// food was served, and by whom. High rates are flagged for a look.
exports.getCancellations = asyncHandler(async (req, res) => {
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
  const { rows } = await db.query(
    `WITH o AS (
       SELECT * FROM orders WHERE created_at >= NOW() - ($1 || ' days')::interval AND COALESCE(source, '') <> 'demo'
     ), items AS (
       SELECT o.cafe_id, COUNT(*)::int AS n, COALESCE(SUM(oi.subtotal), 0)::float AS value
         FROM order_items oi JOIN o ON o.id = oi.order_id
        WHERE oi.item_status = 'cancelled' AND o.status <> 'cancelled'
        GROUP BY o.cafe_id
     ), who AS (
       SELECT cafe_id, jsonb_agg(jsonb_build_object('name', by_name, 'count', n) ORDER BY n DESC) AS by_person
         FROM (SELECT cafe_id, COALESCE(cancelled_by, 'Not recorded') AS by_name, COUNT(*)::int AS n
                 FROM o WHERE status = 'cancelled' GROUP BY cafe_id, by_name) t
        GROUP BY cafe_id
     )
     SELECT c.id, c.name, c.slug,
            COUNT(o.id)::int                                                         AS orders,
            COUNT(o.id) FILTER (WHERE o.status = 'cancelled')::int                   AS cancelled,
            COUNT(o.id) FILTER (WHERE o.status = 'cancelled' AND o.cancel_after_served)::int AS cancelled_after_served,
            COALESCE(SUM(o.final_amount) FILTER (WHERE o.status = 'cancelled'), 0)::float  AS cancelled_value,
            COALESCE(SUM(o.final_amount) FILTER (WHERE o.status = 'paid'), 0)::float       AS paid_value,
            COALESCE(SUM(o.commission_amount) FILTER (WHERE o.status = 'cancelled' AND o.cancel_after_served), 0)::float AS fee_kept,
            COALESCE(i.n, 0)     AS items_cancelled,
            COALESCE(i.value, 0) AS items_cancelled_value,
            COALESCE(w.by_person, '[]'::jsonb) AS by_person
       FROM cafes c
       JOIN o ON o.cafe_id = c.id
       LEFT JOIN items i ON i.cafe_id = c.id
       LEFT JOIN who   w ON w.cafe_id = c.id
      GROUP BY c.id, i.n, i.value, w.by_person
      ORDER BY COALESCE(SUM(o.final_amount) FILTER (WHERE o.status = 'cancelled'), 0) + COALESCE(i.value, 0) DESC, c.name`,
    [String(days)]);
  for (const r of rows) {
    r.rate = r.orders ? Math.round((r.cancelled / r.orders) * 1000) / 10 : 0;
    // A look is worth it: many cancels, or any after the food was served
    r.flag = r.cancelled_after_served > 0 || (r.orders >= 10 && r.rate >= 10);
  }
  ok(res, { days, cafes: rows });
});
