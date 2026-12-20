/**
 * Rider job management.
 *
 * Endpoints (all require requireRider middleware):
 *   GET    /api/rider/jobs            → list of orders currently assigned to me
 *   GET    /api/rider/jobs/:id        → single job detail
 *   PATCH  /api/rider/jobs/:id/status → advance delivery_status
 *   PATCH  /api/rider/location        → broadcast my live GPS to all active jobs
 *
 * Only orders for cafés with delivery_enabled=true are returned (defence in
 * depth — requireRider also checks this on the cafe directly).
 */

const db   = require('../config/database');
const { ok, fail } = require('../utils/respond');
const asyncHandler = require('../utils/asyncHandler');
const logger = require('../utils/logger');
const { applyPayment } = require('./orderController');

// Allowed delivery_status transitions a rider can drive
const TRANSITIONS = {
  assigned:        ['picked_up', 'failed'],
  picked_up:       ['out_for_delivery', 'failed'],
  out_for_delivery:['delivered', 'failed'],
  // delivered/failed are terminal — owner must reopen if needed
  delivered:       [],
  failed:          [],
};

const ACTIVE_STATES = ['assigned', 'picked_up', 'out_for_delivery'];

// ─── GET /api/rider/jobs ──────────────────────────────────────
exports.getMyJobs = asyncHandler(async (req, res) => {
  const result = await db.query(
    `SELECT o.id,
            COALESCE(o.daily_order_number, o.order_number) AS order_number,
            o.customer_name, o.delivery_phone, o.delivery_address, o.delivery_address2,
            o.delivery_city, o.delivery_zipcode, o.delivery_lat, o.delivery_lng,
            o.delivery_instructions, o.delivery_status, o.delivery_fee, o.rider_pay, o.dv_delivery,
            o.final_amount, o.payment_verified, o.payment_mode, o.amount_paid,
            o.status AS order_status,
            o.notes, o.created_at, o.delivered_at,
            c.name        AS cafe_name,
            c.address     AS cafe_address,
            c.phone       AS cafe_phone,
            c.latitude    AS cafe_lat,
            c.longitude   AS cafe_lng,
            (SELECT json_agg(json_build_object(
                'name', oi.item_name,
                'quantity', oi.quantity
              ) ORDER BY oi.id)
             FROM order_items oi WHERE oi.order_id = o.id) AS items
     FROM orders o
     JOIN cafes c ON c.id = o.cafe_id
     WHERE o.rider_id = $1
       AND o.order_type = 'delivery'
       AND o.delivery_status = ANY($2)
       AND c.delivery_enabled = true
       AND ($3::uuid IS NULL OR o.cafe_id = $3)
     ORDER BY o.created_at ASC`,
    [req.riderId, ACTIVE_STATES, req.cafeId || null]
  );
  ok(res, { jobs: result.rows });
});

// ─── GET /api/rider/jobs/:id ──────────────────────────────────
exports.getJob = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await db.query(
    `SELECT o.*,
            c.name AS cafe_name, c.address AS cafe_address, c.phone AS cafe_phone,
            c.latitude AS cafe_lat, c.longitude AS cafe_lng,
            (SELECT json_agg(json_build_object(
                'name', oi.item_name,
                'quantity', oi.quantity,
                'subtotal', oi.subtotal
              ) ORDER BY oi.id)
             FROM order_items oi WHERE oi.order_id = o.id) AS items
     FROM orders o
     JOIN cafes c ON c.id = o.cafe_id
     WHERE o.id = $1 AND o.rider_id = $2
       AND ($3::uuid IS NULL OR o.cafe_id = $3)`,
    [id, req.riderId, req.cafeId || null]
  );
  if (!result.rows.length) return fail(res, 'Job not found', 404);
  // o.* — drop secrets that would let the rider act as the customer
  // …and the delivery code, which only the customer has
  const { customer_token, delivery_code, delivery_token, ...job } = result.rows[0];
  ok(res, { job });
});

// ─── PATCH /api/rider/jobs/:id/status ─────────────────────────
exports.updateJobStatus = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { status, failure_reason, delivery_code: code, payment_mode: payMode } = req.body;

  if (!Object.keys(TRANSITIONS).includes(status)) {
    return fail(res, 'Invalid delivery status', 400);
  }

  const cur = await db.query(
    `SELECT id, delivery_status, cafe_id, status, payment_verified, delivery_code,
            COALESCE(delivery_fee, 0) AS delivery_fee, COALESCE(tip_amount, 0) AS tip_amount,
            dv_delivery, COALESCE(rider_pay, 0) AS rider_pay,
            (SELECT is_self_registered FROM cafe_riders WHERE id = orders.rider_id) AS dv_rider,
            (SELECT name FROM cafes WHERE id = orders.cafe_id) AS cafe_name,
            amount_paid >= COALESCE(final_amount, total_amount) - 0.004 AS paid_in_full,
            COALESCE(final_amount, total_amount) AS due
       FROM orders
     WHERE id = $1 AND rider_id = $2
       AND ($3::uuid IS NULL OR cafe_id = $3)`,
    [id, req.riderId, req.cafeId || null]
  );
  if (!cur.rows.length) return fail(res, 'Job not found or not assigned to you', 404);

  const currentStatus = cur.rows[0].delivery_status || 'assigned';
  if (!TRANSITIONS[currentStatus]?.includes(status)) {
    return fail(res, `Cannot move job from "${currentStatus}" to "${status}"`, 409);
  }

  const o = cur.rows[0];
  if (o.status === 'cancelled') return fail(res, 'This order was cancelled — call the café', 409);
  // Food leaves the café only once the kitchen has finished it
  if (status === 'picked_up' && !['ready', 'served', 'paid'].includes(o.status)) {
    return fail(res, 'The kitchen is still preparing this order — pick it up when it is ready', 409);
  }

  // Delivered only with the customer's code: proof the food reached them
  if (status === 'delivered' && o.delivery_code && String(code || '').trim() !== o.delivery_code) {
    return fail(res, code ? 'That code is wrong. Ask the customer for the 4-digit code on their order screen.'
      : 'Ask the customer for the 4-digit delivery code on their order screen', 400);
  }
  if (status === 'delivered' && payMode != null && !['cash', 'upi'].includes(payMode)) {
    return fail(res, 'payment_mode must be cash or upi', 400);
  }

  // Stamp delivered_at when terminal
  const stamp = status === 'delivered' ? 'delivered_at = NOW(),' : '';
  const reason = status === 'failed' ? (failure_reason || 'Failed') : null;

  await db.query(
    `UPDATE orders SET
       delivery_status = $1,
       ${stamp}
       delivery_failed_reason = COALESCE($2, delivery_failed_reason),
       updated_at = NOW()
     WHERE id = $3`,
    [status, reason, id]
  );

  // Delivered: the order is done. Cash on delivery is recorded as collected by
  // the rider (they hand it in at the café), so it leaves the open orders and
  // counts in the shift instead of sitting unpaid forever.
  if (status === 'delivered') {
    const prepaid = o.payment_verified || o.paid_in_full;
    if (!prepaid) {
      const mode = payMode === 'upi' ? 'upi' : 'cash';
      const r = await applyPayment({ io: req.io, id, cafeId: o.cafe_id, mode, actorType: 'rider', actorId: req.riderId, note: `collected on delivery (${mode})` });
      if (r.error && r.status !== 409) logger.warn('Delivery %s: payment not recorded: %s', id, r.error);
    } else if (['ready', 'served'].includes(o.status)) {
      const closed = await db.query(`UPDATE orders SET status = 'paid', updated_at = NOW() WHERE id = $1 AND status IN ('ready', 'served')`, [id]);
      if (closed.rowCount) require('./orderController').onOrderClosed(o.cafe_id, id);
      await db.query(`UPDATE order_items SET item_status = 'served', served_at = COALESCE(served_at, NOW())
                       WHERE order_id = $1 AND item_status NOT IN ('cancelled', 'served')`, [id]);
      req.io?.to(`cafe:${o.cafe_id}`).emit('order_updated', { id, status: 'paid' });
    }
  }

  // The rider earns the delivery fee and any tip on this order
  if (status === 'delivered') await recordEarning(req.riderId, id, o);

  // Broadcast to customer + cafe rooms
  const cafeId = cur.rows[0].cafe_id;
  const payload = { order_id: id, delivery_status: status };
  req.io?.to(`order:${id}`).emit('delivery_updated', payload);
  if (cafeId) req.io?.to(`cafe:${cafeId}`).emit('order_updated', { id, delivery_status: status });

  logger.info('Rider %s advanced order %s: %s → %s', req.riderId, id, currentStatus, status);
  ok(res, { delivery_status: status });
});

async function recordEarning(riderId, orderId, o) {
  // A DineVerse rider on a DineVerse delivery earns the delivery fee + handling
  // (rider_pay, before any first-order waiver) and DineVerse pays it
  const dv = !!(o.dv_delivery && o.dv_rider && Number(o.rider_pay) > 0);
  const fee = dv ? Number(o.rider_pay) : (Number(o.delivery_fee) || 0);
  const tip = Number(o.tip_amount) || 0;
  const { rowCount } = await db.query(
    `INSERT INTO rider_earnings (rider_id, order_id, cafe_id, cafe_name, delivery_fee, tip_amount, total_earned, dv)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (rider_id, order_id) DO NOTHING`,
    [riderId, orderId, o.cafe_id, o.cafe_name, fee, tip, fee + tip, dv]);
  if (!rowCount) return; // already counted
  await db.query(
    `UPDATE cafe_riders SET
       total_deliveries = total_deliveries + 1,
       total_earnings   = total_earnings + $2,
       today_deliveries = CASE WHEN earnings_date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date THEN today_deliveries + 1 ELSE 1 END,
       today_earnings   = CASE WHEN earnings_date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date THEN today_earnings + $2 ELSE $2 END,
       earnings_date    = (NOW() AT TIME ZONE 'Asia/Kolkata')::date
     WHERE id = $1`,
    [riderId, fee + tip]);
}

// ─── PATCH /api/rider/location ────────────────────────────────
// Single GPS endpoint that updates all of rider's active orders at once.
// Frontend pings this every 10s while location sharing is on.
exports.pingLocation = asyncHandler(async (req, res) => {
  const lat = parseFloat(req.body?.lat);
  const lng = parseFloat(req.body?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return fail(res, 'lat and lng required', 400);
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return fail(res, 'Invalid coordinates', 400);
  }

  const updated = await db.query(
    `UPDATE orders SET
       driver_lat = $1, driver_lng = $2, driver_updated_at = NOW()
     WHERE rider_id = $3
       AND order_type = 'delivery'
       AND delivery_status = ANY($4)
       AND ($5::uuid IS NULL OR cafe_id = $5)
     RETURNING id`,
    [lat, lng, req.riderId, ACTIVE_STATES, req.cafeId || null]
  );

  // Broadcast to each customer's order room
  for (const row of updated.rows) {
    req.io?.to(`order:${row.id}`).emit('driver_location', { order_id: row.id, lat, lng });
  }

  // Update last_seen so the owner can see the rider is online
  db.query('UPDATE cafe_riders SET last_seen_at = NOW() WHERE id = $1', [req.riderId]).catch(() => {});

  ok(res, { updated: updated.rows.length });
});
