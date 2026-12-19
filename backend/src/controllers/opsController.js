// Small floor tools: RUSH flag, receipt reprint count, demo orders, day-end summary.
const db = require('../config/database');
const { ok, fail } = require('../utils/respond');
const asyncHandler = require('../utils/asyncHandler');
const logger = require('../utils/logger');
const { getOrderWithItems } = require('./orderController');

const KITCHEN_STATUSES = ['pending', 'confirmed', 'preparing', 'ready'];

async function emitFull(req, id) {
  if (!req.io) return null;
  const full = await getOrderWithItems(id, req.cafeId).catch(() => null);
  if (full) req.io.to(`cafe:${req.cafeId}`).emit('order_updated', full);
  return full;
}

// PATCH /orders/:id/rush { rush: true|false }
// Sets (never flips) so two people tapping RUSH at once both get "rush on".
exports.setRush = asyncHandler(async (req, res) => {
  const { rush } = req.body || {};
  if (typeof rush !== 'boolean') return fail(res, 'rush must be true or false', 400);
  const { rows: [o] } = await db.query(
    `UPDATE orders
        SET rush_at = CASE WHEN $3 THEN COALESCE(rush_at, NOW()) ELSE NULL END,
            updated_at = NOW()
      WHERE id = $1 AND cafe_id = $2 AND status = ANY($4)
      RETURNING id, rush_at`,
    [req.params.id, req.cafeId, rush, KITCHEN_STATUSES]
  );
  if (!o) return fail(res, 'Only an order that is still being made can be rushed', 409);
  const full = await emitFull(req, o.id);
  ok(res, { order: full || o });
});

// POST /orders/:id/receipt-print — counts prints; from the 2nd one the bill
// says DUPLICATE COPY. Logged so the owner can see who reprinted what.
exports.recordReceiptPrint = asyncHandler(async (req, res) => {
  const { rows: [o] } = await db.query(
    `UPDATE orders SET receipt_prints = receipt_prints + 1
      WHERE id = $1 AND cafe_id = $2
      RETURNING id, status, receipt_prints`,
    [req.params.id, req.cafeId]
  );
  if (!o) return fail(res, 'Order not found', 404);
  db.query(
    `INSERT INTO order_events (order_id, from_status, to_status, actor_type, actor_id, actor_name)
     VALUES ($1, $2, $2, $3, $4, $5)`,
    [o.id, o.status, req.role === 'STAFF' ? 'staff' : 'owner', req.staffId || req.cafeId,
     o.receipt_prints > 1 ? `reprint #${o.receipt_prints}` : 'receipt printed']
  ).catch((err) => logger.warn('receipt print log failed: %s', err.message));
  ok(res, { receipt_prints: o.receipt_prints, duplicate: o.receipt_prints > 1 });
});

// ─── Demo mode ──────────────────────────────────────────────────
// The owner's screen asks for one sample order every ~20 s. The server makes
// it through the normal order path (same prices, kitchen ticket, sounds) and
// tags it source = 'demo'. One order per 15 s per café however many screens
// ask; at most 12 open demo orders. "Clear demo orders" deletes them all.
const DEMO_NAMES = ['Riya', 'Aman', 'Sneha', 'Kabir', 'Isha', 'Arjun', 'Meera', 'Rohan', 'Tara', 'Vikram'];
const DEMO_NOTES = [null, null, null, 'No onion, no garlic', 'Jain', 'Allergy: peanuts', 'Less spicy', 'Extra hot please', null];
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

exports.prepareDemoOrder = asyncHandler(async (req, res, next) => {
  const { rows: [c] } = await db.query(
    `UPDATE cafes SET demo_last_at = NOW()
      WHERE id = $1 AND (demo_last_at IS NULL OR demo_last_at < NOW() - INTERVAL '15 seconds')
      RETURNING slug`,
    [req.cafeId]
  );
  if (!c) return ok(res, { skipped: 'too_soon' });
  const { rows: [{ n }] } = await db.query(
    `SELECT COUNT(*)::int AS n FROM orders
      WHERE cafe_id = $1 AND source = 'demo' AND status = ANY($2)`,
    [req.cafeId, KITCHEN_STATUSES]
  );
  if (n >= 12) return ok(res, { skipped: 'enough_open' });
  // No stock-tracked dishes (a demo must not eat real stock) and none with a
  // required add-on choice. Dishes sold in sizes (Half/Full) are fine: the
  // demo picks one of the sizes, so cafés whose whole menu has sizes work.
  const { rows: menu } = await db.query(
    `SELECT mi.id,
            (SELECT v.id FROM item_variants v
              WHERE v.item_id = mi.id AND COALESCE(v.is_available, true)
              ORDER BY random() LIMIT 1) AS variant_id,
            EXISTS (SELECT 1 FROM item_variants v WHERE v.item_id = mi.id) AS has_variants
       FROM menu_items mi
      WHERE mi.cafe_id = $1 AND mi.is_available = true AND NOT COALESCE(mi.track_stock, false)
        AND NOT EXISTS (SELECT 1 FROM item_modifier_groups ig JOIN modifier_groups g ON g.id = ig.group_id
                         WHERE ig.item_id = mi.id AND (g.is_required OR COALESCE(g.min_selections, 0) > 0))
        AND NOT EXISTS (SELECT 1 FROM category_modifier_groups cg JOIN modifier_groups g ON g.id = cg.group_id
                         WHERE cg.category_id = mi.category_id AND (g.is_required OR COALESCE(g.min_selections, 0) > 0))
      ORDER BY random() LIMIT 6`,
    [req.cafeId]
  );
  // A dish with sizes but none available right now can't be ordered
  const usable = menu.filter((m) => !m.has_variants || m.variant_id).slice(0, 3);
  if (!usable.length) return fail(res, 'Demo needs at least one available dish without a required add-on choice', 400);
  const count = 1 + Math.floor(Math.random() * usable.length);
  req.params.slug = c.slug;
  req.body = {
    order_type: 'takeaway',
    customer_name: `${pick(DEMO_NAMES)} (demo)`,
    items: usable.slice(0, count).map((m) => ({
      menu_item_id: m.id,
      ...(m.variant_id ? { variant_id: m.variant_id } : {}),
      quantity: 1 + Math.floor(Math.random() * 2),
    })),
    notes: pick(DEMO_NOTES) || undefined,
  };
  req.staffOrder = { table: null, partyId: null, addedTo: null, demo: true };
  next();
});

// DELETE /orders/demo — removes every demo order (items, events cascade)
exports.clearDemoOrders = asyncHandler(async (req, res) => {
  const { rowCount } = await db.query(`DELETE FROM orders WHERE cafe_id = $1 AND source = 'demo'`, [req.cafeId]);
  await db.query('UPDATE cafes SET demo_last_at = NULL WHERE id = $1', [req.cafeId]);
  if (req.io) req.io.to(`cafe:${req.cafeId}`).emit('orders_refresh', { reason: 'demo_cleared' });
  ok(res, { deleted: rowCount });
});

// ─── Day-end summary ─────────────────────────────────────────────
// GET /orders/day-summary?date=YYYY-MM-DD (café's local day; default today)
exports.getDaySummary = asyncHandler(async (req, res) => {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? req.query.date : null;
  const { rows: [cafe] } = await db.query(
    `SELECT name, COALESCE(NULLIF(timezone, ''), 'Asia/Kolkata') AS tz, COALESCE(currency, 'INR') AS currency,
            TO_CHAR(NOW() AT TIME ZONE COALESCE(NULLIF(timezone, ''), 'Asia/Kolkata'), 'YYYY-MM-DD') AS today
       FROM cafes WHERE id = $1`, [req.cafeId]);
  if (!cafe) return fail(res, 'Café not found', 404);
  const day = date || cafe.today;
  // Orders of that local day, demo orders excluded
  const where = `o.cafe_id = $1 AND o.source <> 'demo'
                 AND (o.created_at AT TIME ZONE $2)::date = $3::date`;
  const p = [req.cafeId, cafe.tz, day];

  const [{ rows: [t] }, { rows: modes }, { rows: splits }, { rows: top }, { rows: reasons }] = await Promise.all([
    db.query(
      `SELECT COUNT(*) FILTER (WHERE status <> 'cancelled' AND comp_type IS NULL)::int AS orders,
              COUNT(*) FILTER (WHERE status = 'cancelled')::int AS cancelled,
              COALESCE(SUM(COALESCE(final_amount, total_amount)) FILTER (WHERE status <> 'cancelled'), 0) AS sales,
              COALESCE(SUM(amount_paid) FILTER (WHERE status <> 'cancelled'), 0) AS collected,
              COALESCE(SUM(discount_amount) FILTER (WHERE status <> 'cancelled' AND comp_type IS NULL), 0) AS discounts,
              -- Free food: staff meals and on the house, at menu value
              COUNT(*) FILTER (WHERE status <> 'cancelled' AND comp_type = 'staff' AND added_to_order_id IS NULL)::int AS staff_meals,
              COALESCE(SUM(total_amount) FILTER (WHERE status <> 'cancelled' AND comp_type = 'staff'), 0) AS staff_meals_value,
              COUNT(*) FILTER (WHERE status <> 'cancelled' AND comp_type = 'guest' AND added_to_order_id IS NULL)::int AS on_house,
              COALESCE(SUM(total_amount) FILTER (WHERE status <> 'cancelled' AND comp_type = 'guest'), 0) AS on_house_value,
              COALESCE(SUM(tip_amount) FILTER (WHERE status <> 'cancelled'), 0) AS tips,
              COALESCE(SUM(COALESCE(final_amount, total_amount)) FILTER (WHERE status = 'cancelled'), 0) AS cancelled_value,
              COALESCE(SUM(GREATEST(receipt_prints - 1, 0)), 0)::int AS reprints
         FROM orders o WHERE ${where}`, p),
    db.query(
      `SELECT CASE WHEN payment_mode IS NULL AND payment_verified THEN 'online' ELSE payment_mode END AS mode,
              COALESCE(SUM(amount_paid), 0) AS amount
         FROM orders o WHERE ${where} AND status <> 'cancelled' AND amount_paid > 0
           AND COALESCE(payment_mode, '') <> 'split'
        GROUP BY 1`, p),
    db.query(
      `SELECT s->>'mode' AS mode, COALESCE(SUM((s->>'amount')::numeric), 0) AS amount
         FROM orders o, jsonb_array_elements(o.payment_splits) s
        WHERE ${where} AND o.status <> 'cancelled' AND o.payment_mode = 'split'
          AND jsonb_typeof(o.payment_splits) = 'array'
        GROUP BY 1`, p),
    db.query(
      `SELECT oi.item_name AS name, SUM(oi.quantity)::int AS qty
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
        WHERE ${where} AND o.status <> 'cancelled' AND COALESCE(oi.item_status, '') <> 'cancelled'
        GROUP BY oi.item_name ORDER BY qty DESC, name LIMIT 5`, p),
    db.query(
      `SELECT COALESCE(NULLIF(TRIM(cancellation_reason), ''), 'No reason') AS reason, COUNT(*)::int AS n
         FROM orders o WHERE ${where} AND status = 'cancelled'
        GROUP BY 1 ORDER BY n DESC LIMIT 3`, p),
  ]);
  const by = {};
  for (const r of [...modes, ...splits]) {
    const k = r.mode || 'other';
    by[k] = Math.round(((by[k] || 0) + parseFloat(r.amount)) * 100) / 100;
  }
  const n = (v) => Math.round(parseFloat(v || 0) * 100) / 100;
  ok(res, {
    summary: {
      cafe: cafe.name, date: day, currency: cafe.currency,
      orders: t.orders, cancelled: t.cancelled, cancelled_value: n(t.cancelled_value),
      sales: n(t.sales), collected: n(t.collected), unpaid: n(Math.max(0, t.sales - t.collected)),
      discounts: n(t.discounts), tips: n(t.tips), reprints: t.reprints,
      staff_meals: t.staff_meals, staff_meals_value: n(t.staff_meals_value),
      on_house: t.on_house, on_house_value: n(t.on_house_value),
      avg_order: t.orders ? n(t.sales / t.orders) : 0,
      by_mode: by, top_items: top, cancel_reasons: reasons,
    },
  });
});
