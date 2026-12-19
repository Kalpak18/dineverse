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
            total_deliveries, created_at, last_seen_at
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
  ok(res, { riders: rows, counts });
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
