// Admin: riders who signed up themselves wait here until DineVerse checks
// their ID. Approve lets them go online; Pause stops them taking orders.
const db = require('../config/database');
const { ok, fail } = require('../utils/respond');
const asyncHandler = require('../utils/asyncHandler');
const logger = require('../utils/logger');

const STATUSES = ['pending', 'active', 'suspended'];

exports.listRiders = asyncHandler(async (req, res) => {
  const status = STATUSES.includes(req.query.status) ? req.query.status : null;
  const { rows } = await db.query(
    `SELECT id, name, phone, email, vehicle_type, vehicle_number, id_number,
            base_address, registration_status, approved_at, review_note,
            total_deliveries, created_at, last_seen_at, is_online,
            -- DineVerse owes the rider: delivery fee + handling + tips not yet paid
            (SELECT COALESCE(SUM(total_earned), 0)::float FROM rider_earnings e
              WHERE e.rider_id = cafe_riders.id AND e.dv AND e.status = 'pending') AS owed,
            (SELECT COUNT(*)::int FROM rider_earnings e
              WHERE e.rider_id = cafe_riders.id AND e.dv AND e.status = 'pending') AS owed_jobs,
            (SELECT MAX(paid_at) FROM rider_earnings e WHERE e.rider_id = cafe_riders.id AND e.dv) AS last_paid_at
       FROM cafe_riders
      WHERE is_self_registered AND is_active AND ($1::text IS NULL OR registration_status = $1)
      ORDER BY (registration_status = 'pending') DESC, created_at DESC
      LIMIT 200`,
    [status]);
  const { rows: [counts] } = await db.query(
    `SELECT COUNT(*) FILTER (WHERE registration_status = 'pending')::int AS pending,
            COUNT(*) FILTER (WHERE registration_status = 'active')::int AS active,
            COUNT(*) FILTER (WHERE registration_status = 'suspended')::int AS suspended
       FROM cafe_riders WHERE is_self_registered AND is_active`);
  // DineVerse deliveries waiting for a rider right now
  const { rows: waiting } = await db.query(
    `SELECT o.id, COALESCE(o.daily_order_number, o.order_number) AS order_number, c.name AS cafe_name, c.city,
            o.status, COALESCE(o.advance_paid_at, o.created_at) AS since, o.rider_pay
       FROM orders o JOIN cafes c ON c.id = o.cafe_id
      WHERE o.dv_delivery AND o.rider_id IS NULL AND o.delivery_status = 'pending'
        AND o.status IN ('confirmed', 'preparing', 'ready') AND o.created_at > NOW() - INTERVAL '1 day'
      ORDER BY since`);
  const { rows: [owed] } = await db.query(
    `SELECT COALESCE(SUM(total_earned), 0)::float AS total FROM rider_earnings WHERE dv AND status = 'pending'`);
  ok(res, { riders: rows, counts, waiting, owed_total: owed.total });
});

// Admin paid the rider (outside the app: UPI/bank/cash): mark every unpaid
// DineVerse delivery up to now as paid. Returns what was marked.
exports.markRiderPaid = asyncHandler(async (req, res) => {
  const { reference } = req.body || {};
  const { rows } = await db.query(
    `UPDATE rider_earnings SET status = 'paid', paid_at = NOW()
      WHERE rider_id = $1 AND dv AND status = 'pending'
      RETURNING total_earned`, [req.params.id]);
  if (!rows.length) return fail(res, 'Nothing owed to this rider', 409);
  const total = rows.reduce((t, r) => t + parseFloat(r.total_earned), 0);
  logger.info('Admin marked rider %s paid: %d jobs, %s (ref %s)', req.params.id, rows.length, total.toFixed(2), reference || '-');
  ok(res, { jobs: rows.length, amount: Math.round(total * 100) / 100 }, 'Marked as paid');
});

exports.reviewRider = asyncHandler(async (req, res) => {
  const { status, note } = req.body;
  if (!['active', 'suspended'].includes(status)) return fail(res, 'status must be active or suspended', 400);
  const { rows: [r] } = await db.query(
    `UPDATE cafe_riders SET
       registration_status = $2::varchar,
       approved_at = CASE WHEN $2::varchar = 'active' THEN NOW() ELSE approved_at END,
       review_note = COALESCE($3, review_note),
       -- a paused rider goes offline at once
       is_online = CASE WHEN $2::varchar = 'active' THEN is_online ELSE FALSE END
     WHERE id = $1 AND is_self_registered
     RETURNING id, name, registration_status, approved_at, review_note`,
    [req.params.id, status, note ? String(note).slice(0, 300) : null]);
  if (!r) return fail(res, 'Rider not found', 404);
  logger.info('Admin set rider %s to %s', r.id, status);
  ok(res, { rider: r });
});
