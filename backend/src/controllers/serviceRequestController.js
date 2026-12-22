const db = require('../config/database');
const logger = require('../utils/logger');
const { ok, fail } = require('../utils/respond');
const asyncHandler = require('../utils/asyncHandler');
const { hasOrderToken } = require('../utils/orderToken');
const { notify } = require('../services/notificationService');

// Same request again within this window is "already on the way" (anti-spam)
const COOLDOWN_MS = 2 * 60 * 1000;
const LABEL = { waiter: 'is calling a waiter', bill: 'asked for the bill' };
// UPI reference (UTR / RRN) as shown in GPay, PhonePe, Paytm, BHIM: 12 digits
const UTR_RE = /^\d{12}$/;

const publicRequest = (r) => ({
  id: r.id, order_id: r.order_id, type: r.type, status: r.status,
  table_number: r.table_number, table_verified: r.table_verified,
  created_at: r.created_at, acknowledged_at: r.acknowledged_at,
  ...(r.type === 'paid' && {
    amount: r.amount != null ? parseFloat(r.amount) : null,
    utr: r.utr, resolution: r.resolution || null, is_advance: !!r.is_advance,
    order_type: r.order_type, daily_order_number: r.daily_order_number, customer_name: r.customer_name,
  }),
});

// ─── Customer: POST /orders/cafe/:slug/orders/:id/service-request ─────
// Needs the order's secret (X-Order-Token) — only the customer who placed an
// open dine-in order can ring their table's bell.
exports.createServiceRequest = asyncHandler(async (req, res) => {
  const { slug, id } = req.params;
  const { type } = req.body;
  if (!['waiter', 'bill'].includes(type)) return fail(res, 'type must be waiter or bill', 400);

  const o = await db.query(
    `SELECT o.id, o.cafe_id, o.table_number, o.table_verified, o.order_type, o.status, o.customer_token, c.email
     FROM orders o JOIN cafes c ON c.id = o.cafe_id
     WHERE o.id = $1 AND c.slug = $2`,
    [id, slug]
  );
  const order = o.rows[0];
  if (!order || !hasOrderToken(req, order.customer_token)) return fail(res, 'Order not found', 404);
  if (['takeaway', 'delivery'].includes(order.order_type)) return fail(res, 'Only for dine-in orders', 400);
  if (['paid', 'cancelled'].includes(order.status)) return fail(res, 'This order is already closed', 400);

  // One open request per type per order; a repeat tap returns the open one
  const recent = await db.query(
    `SELECT * FROM service_requests
     WHERE order_id = $1 AND type = $2 AND (status = 'open' OR created_at > NOW() - ($3 || ' milliseconds')::interval)
     ORDER BY created_at DESC LIMIT 1`,
    [id, type, String(COOLDOWN_MS)]
  );
  if (recent.rows.length) return ok(res, { request: publicRequest(recent.rows[0]), repeat: true });

  const r = await db.query(
    `INSERT INTO service_requests (cafe_id, order_id, table_number, table_verified, type)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [order.cafe_id, id, order.table_number, order.table_verified, type]
  );
  const request = publicRequest(r.rows[0]);
  req.io?.to(`cafe:${order.cafe_id}`).emit('service_request', request);
  const where = order.table_verified ? order.table_number : `${order.table_number} (table not confirmed)`;
  notify(req.io, order.cafe_id, order.email, {
    type: type === 'bill' ? 'service_bill' : 'service_waiter',
    title: `${where} ${LABEL[type]}`,
    refId: id,
  }).catch(() => {});
  logger.info('Service request %s: %s for order %s', type, where, id);
  ok(res, { request }, type === 'bill' ? 'Bill requested' : 'Waiter called', 201);
});

// Once a table's requests are all answered, their bell alerts are read too:
// the bell kept counting calls the staff had already handled
async function clearAnsweredAlerts(io, cafeId, orderId) {
  if (!orderId) return;
  try {
    const r = await db.query(
      `UPDATE notifications SET is_read = true
        WHERE cafe_id = $1 AND ref_id::text = $2::text AND is_read = false
          AND type IN ('service_bill', 'service_waiter')
          AND NOT EXISTS (SELECT 1 FROM service_requests
                           WHERE cafe_id = $1 AND order_id::text = $2::text AND status = 'open')
        RETURNING id`,
      [cafeId, orderId]
    );
    if (r.rows.length) io?.to(`cafe:${cafeId}`).emit('notifications_read', { ids: r.rows.map((x) => x.id) });
  } catch (err) {
    logger.warn('clearAnsweredAlerts failed for order %s: %s', orderId, err.message);
  }
}

// ─── Staff: GET /orders/service-requests ──────────────────────
exports.getServiceRequests = asyncHandler(async (req, res) => {
  const r = await db.query(
    `SELECT s.*, o.order_type, o.daily_order_number, o.customer_name
     FROM service_requests s LEFT JOIN orders o ON o.id = s.order_id
     WHERE s.cafe_id = $1 AND s.status = 'open'
       AND (s.created_at > NOW() - interval '12 hours' OR s.type = 'paid')
     ORDER BY s.created_at ASC`,
    [req.cafeId]
  );
  ok(res, { requests: r.rows.map(publicRequest) });
});

// ─── Staff: PATCH /orders/service-requests/:rid/ack ───────────
exports.acknowledgeServiceRequest = asyncHandler(async (req, res) => {
  const r = await db.query(
    `UPDATE service_requests
     SET status = 'acknowledged', acknowledged_at = NOW(), acknowledged_by = $3
     WHERE id = $1 AND cafe_id = $2 AND status = 'open' AND type <> 'paid'
     RETURNING *`,
    [req.params.rid, req.cafeId, req.staffId || req.cafeId]
  );
  if (!r.rows.length) return fail(res, 'Request not found or already handled', 404);
  const request = publicRequest(r.rows[0]);
  req.io?.to(`cafe:${req.cafeId}`).emit('service_request_updated', request);
  if (request.order_id) req.io?.to(`order:${request.order_id}`).emit('service_request_updated', request);
  await clearAnsweredAlerts(req.io, req.cafeId, request.order_id);
  ok(res, { request });
});

// ─── Customer: POST /orders/cafe/:slug/orders/:id/paid-claim  { utr } ──
// "I've paid by UPI": the customer paid the café's UPI QR and sends the
// 12-digit UPI reference. Nothing is marked paid until the cashier confirms
// the money arrived (a screenshot or a claim is never proof). The amount is
// the order's balance worked out here, never taken from the phone.
exports.createPaidClaim = asyncHandler(async (req, res) => {
  const { slug, id } = req.params;
  const utr = String(req.body?.utr || '').replace(/\s+/g, '');
  if (!UTR_RE.test(utr)) return fail(res, 'Enter the 12-digit UPI reference (UTR) from your payment app', 400);

  const o = await db.query(
    `SELECT o.id, o.cafe_id, o.table_number, o.table_verified, o.order_type, o.status, o.customer_token,
            o.payment_verified, o.daily_order_number, o.customer_name,
            o.advance_status, o.advance_amount, o.advance_pct, o.advance_mode,
            COALESCE(o.final_amount, o.total_amount) - o.amount_paid AS balance, c.email
     FROM orders o JOIN cafes c ON c.id = o.cafe_id
     WHERE o.id = $1 AND c.slug = $2`,
    [id, slug]
  );
  const order = o.rows[0];
  if (!order || !hasOrderToken(req, order.customer_token)) return fail(res, 'Order not found', 404);
  if (order.status === 'cancelled') return fail(res, 'This order was cancelled', 400);
  // Takeaway advance: the amount is the advance, not the whole bill
  const isAdvance = order.advance_status === 'due';
  if (isAdvance && order.advance_mode === 'online') return fail(res, 'Pay the advance in the app — it is confirmed automatically', 400);
  const balance = isAdvance
    ? Math.round(parseFloat(order.advance_amount) * 100) / 100
    : Math.round(parseFloat(order.balance) * 100) / 100;
  if (order.payment_verified || order.status === 'paid' || !(balance > 0.004)) return fail(res, 'This order is already paid', 409);

  const used = await db.query(
    `SELECT 1 FROM service_requests WHERE cafe_id = $1 AND type = 'paid' AND utr = $2 AND resolution = 'received' LIMIT 1`,
    [order.cafe_id, utr]
  );
  if (used.rows.length) return fail(res, 'This UPI reference was already used for another payment', 409);

  // One open claim per order: a repeat returns it (or updates its reference)
  const open = await db.query(
    `UPDATE service_requests SET utr = $2, amount = $3
      WHERE order_id = $1 AND type = 'paid' AND status = 'open' RETURNING *`,
    [id, utr, balance]
  );
  let row = open.rows[0];
  const repeat = !!row;
  if (!row) {
    try {
      const r = await db.query(
        `INSERT INTO service_requests (cafe_id, order_id, table_number, table_verified, type, amount, utr, is_advance)
         VALUES ($1, $2, $3, $4, 'paid', $5, $6, $7) RETURNING *`,
        [order.cafe_id, id, order.table_number, order.table_verified, balance, utr, isAdvance]
      );
      row = r.rows[0];
    } catch (err) {
      if (err.code !== '23505') throw err;
      return fail(res, 'This UPI reference was already used for another payment', 409);
    }
  }
  const request = publicRequest({ ...row, order_type: order.order_type, daily_order_number: order.daily_order_number, customer_name: order.customer_name });
  req.io?.to(`cafe:${order.cafe_id}`).emit(repeat ? 'service_request_changed' : 'service_request', request);
  if (!repeat) {
    const who = order.order_type === 'dine-in' && order.table_number ? order.table_number : `Order #${order.daily_order_number}`;
    notify(req.io, order.cafe_id, order.email, {
      type: 'service_bill',
      title: isAdvance
        ? `${order.order_type === 'delivery' ? 'Delivery' : 'Takeaway'} #${order.daily_order_number} paid ${Number(order.advance_pct) >= 100 ? 'in full' : `${order.advance_pct}% advance`} ₹${balance.toFixed(2)} by UPI — confirm to send it to the kitchen`
        : `${who} paid ₹${balance.toFixed(2)} by UPI — please confirm`,
      refId: id,
    }).catch(() => {});
  }
  logger.info('UPI paid claim for order %s: ₹%s', id, balance);
  ok(res, { request, repeat }, 'Sent — the café will confirm your payment', repeat ? 200 : 201);
});

// ─── Staff: POST /orders/service-requests/:rid/confirm-payment  { received } ──
// Received → the order is marked paid by UPI (same rules as Mark Paid).
// Not received → the claim is closed and the customer is told to check.
// Two cashiers tapping at once: only the first one acts.
exports.confirmPaidClaim = asyncHandler(async (req, res) => {
  const received = req.body?.received === true;
  const claim = await db.query(
    `UPDATE service_requests
        SET status = 'acknowledged', acknowledged_at = NOW(), acknowledged_by = $3, resolution = $4
      WHERE id = $1 AND cafe_id = $2 AND type = 'paid' AND status = 'open'
      RETURNING *`,
    [req.params.rid, req.cafeId, req.staffId || req.cafeId, received ? 'received' : 'not_received']
  ).catch((err) => {
    if (err.code === '23505') return { duplicateUtr: true };
    throw err;
  });
  if (claim.duplicateUtr) return fail(res, 'This UPI reference already settled another order', 409);
  const row = claim.rows[0];
  if (!row) return fail(res, 'Already handled on another device', 409);

  let order = null;
  if (received && row.is_advance) {
    // Advance arrived: the order goes to the kitchen now
    const { releaseAdvance } = require('./orderController');
    const r = await releaseAdvance({
      io: req.io, id: row.order_id, cafeId: req.cafeId, utr: row.utr,
      actorType: req.role === 'STAFF' ? 'staff' : 'owner', actorId: req.staffId || req.cafeId,
    });
    if (r.error && r.status !== 409) {
      await db.query(`UPDATE service_requests SET status = 'open', acknowledged_at = NULL, resolution = NULL WHERE id = $1`, [row.id]);
      return fail(res, r.error, r.status);
    }
    order = r.order || null;
  } else if (received) {
    const { applyPayment } = require('./orderController');
    const r = await applyPayment({
      io: req.io, id: row.order_id, cafeId: req.cafeId, mode: 'upi',
      actorType: req.role === 'STAFF' ? 'staff' : 'owner', actorId: req.staffId || req.cafeId,
      note: `utr:${row.utr}`,
    });
    if (r.error && r.status !== 409) {
      // Payment not saved — put the claim back so it can be confirmed again
      await db.query(`UPDATE service_requests SET status = 'open', acknowledged_at = NULL, resolution = NULL WHERE id = $1`, [row.id]);
      return fail(res, r.error, r.status);
    }
    order = r.order || null;
  }
  const request = publicRequest(row);
  req.io?.to(`cafe:${req.cafeId}`).emit('service_request_updated', request);
  if (row.order_id) req.io?.to(`order:${row.order_id}`).emit('service_request_updated', request);
  await clearAnsweredAlerts(req.io, req.cafeId, row.order_id);
  ok(res, { request, order }, received ? 'Payment confirmed' : 'Marked as not received');
});
