// Raw-material stock: alerts after a sale, and the stock report.
// Taking stock out / putting it back happens in the database (migration 102).
const db = require('../config/database');
const logger = require('../utils/logger');
const { notify } = require('./notificationService');

// g and ml are kept as-is; costs are per kg / litre / piece
const BIG = { g: 1000, ml: 1000, pcs: 1 };
const BIG_NAME = { g: 'kg', ml: 'litre', pcs: 'pc' };
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const r3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
const costOf = (qty, unit, unitCost) => r2((Number(qty) / BIG[unit]) * Number(unitCost));

function fmtQty(qty, unit) {
  const n = Number(qty);
  if (unit !== 'pcs' && Math.abs(n) >= 1000) return `${r2(n / 1000)} ${unit === 'g' ? 'kg' : 'l'}`;
  return `${r3(n)} ${unit}`;
}

// After an order: tell the café about materials that just dropped to their
// alert level (once, when they cross it — not on every sale after).
async function lowStockAlerts(io, cafeId, cafeEmail, orderId) {
  try {
    const { rows } = await db.query(
      `SELECT i.id, i.name, i.unit, i.stock::float AS stock
         FROM ingredients i
         JOIN (SELECT ingredient_id, SUM(change) AS ch FROM stock_moves
                WHERE order_id = $1 GROUP BY ingredient_id) m ON m.ingredient_id = i.id
        WHERE i.cafe_id = $2 AND i.is_active AND m.ch < 0
          AND i.stock <= i.low_alert AND i.stock - m.ch > i.low_alert`,
      [orderId, cafeId]
    );
    for (const i of rows) {
      const out = i.stock <= 0;
      await notify(io, cafeId, cafeEmail, {
        type: 'low_stock',
        title: out ? `${i.name} has run out` : `${i.name} is running low`,
        body: out ? 'Stock is at zero or below. Add a purchase or count it.' : `${fmtQty(i.stock, i.unit)} left`,
        refId: i.id,
        email: true,
      });
    }
  } catch (err) {
    logger.warn('low stock alert failed: %s', err.message);
  }
}

// Stock report for India dates [from, to]: for each material, what it
// started at, what came in, what went out and why, and where it ended.
async function stockReport(cafeId, from, to) {
  const start = `($2::date)::timestamp AT TIME ZONE 'Asia/Kolkata'`;
  const end = `($3::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'`;
  const { rows } = await db.query(
    `SELECT i.id, i.name, i.unit, i.unit_cost::float AS unit_cost, i.is_active, i.stock::float AS now,
            COALESCE(SUM(m.change) FILTER (WHERE m.created_at >= ${start}), 0)::float AS since_start,
            COALESCE(SUM(m.change) FILTER (WHERE m.created_at >= ${end}), 0)::float AS since_end,
            COALESCE(SUM(m.change) FILTER (WHERE m.reason IN ('purchase', 'opening') AND m.created_at >= ${start} AND m.created_at < ${end}), 0)::float AS bought,
            COALESCE(SUM(m.cost)   FILTER (WHERE m.reason = 'purchase' AND m.created_at >= ${start} AND m.created_at < ${end}), 0)::float AS spent,
            COALESCE(SUM(m.change) FILTER (WHERE m.reason IN ('sale', 'return') AND m.created_at >= ${start} AND m.created_at < ${end}), 0)::float AS sold,
            COALESCE(SUM(m.change) FILTER (WHERE m.reason = 'waste' AND m.created_at >= ${start} AND m.created_at < ${end}), 0)::float AS wasted,
            COALESCE(SUM(m.change) FILTER (WHERE m.reason IN ('count', 'adjust') AND m.created_at >= ${start} AND m.created_at < ${end}), 0)::float AS counted
       FROM ingredients i
       LEFT JOIN stock_moves m ON m.ingredient_id = i.id
      WHERE i.cafe_id = $1
      GROUP BY i.id
     HAVING i.is_active OR COUNT(m.id) FILTER (WHERE m.created_at >= ${start} AND m.created_at < ${end}) > 0
      ORDER BY lower(i.name)`,
    [cafeId, from, to]
  );
  // Food cancelled after the kitchen started: taken by the sale, never given back
  const { rows: cancelled } = await db.query(
    `SELECT m.ingredient_id, -SUM(m.change)::float AS qty
       FROM stock_moves m
       JOIN orders o ON o.id = m.order_id
       LEFT JOIN order_items oi ON oi.id = m.order_item_id
      WHERE m.cafe_id = $1 AND m.reason IN ('sale', 'return')
        AND m.created_at >= ${start} AND m.created_at < ${end}
        AND (o.status = 'cancelled' OR oi.item_status = 'cancelled')
      GROUP BY m.ingredient_id HAVING SUM(m.change) < 0`,
    [cafeId, from, to]
  );
  const cancelledBy = Object.fromEntries(cancelled.map((c) => [c.ingredient_id, c.qty]));

  const items = rows.map((r) => {
    const opening = r3(r.now - r.since_start);
    const closing = r3(r.now - r.since_end);
    const used = r3(-r.sold);
    const cancelledCooked = r3(cancelledBy[r.id] || 0);
    const wasted = r3(-r.wasted);
    return {
      id: r.id, name: r.name, unit: r.unit, unit_cost: r.unit_cost, active: r.is_active,
      opening, bought: r3(r.bought), spent: r2(r.spent),
      used: r3(used - cancelledCooked), cancelled_cooked: cancelledCooked, wasted,
      count_diff: r3(r.counted), closing,
      used_cost: costOf(used - cancelledCooked, r.unit, r.unit_cost),
      waste_cost: costOf(wasted + cancelledCooked, r.unit, r.unit_cost),
      count_cost: costOf(r.counted, r.unit, r.unit_cost),
      closing_value: costOf(Math.max(closing, 0), r.unit, r.unit_cost),
    };
  });

  // Sales of the same period, to compare food cost with
  const { rows: [sales] } = await db.query(
    `SELECT COALESCE(SUM(COALESCE(final_amount, total_amount) - COALESCE(tax_amount, 0)
              - COALESCE(tip_amount, 0) - COALESCE(delivery_fee, 0) - COALESCE(platform_fee, 0)), 0)::float AS net
       FROM orders
      WHERE cafe_id = $1 AND status = 'paid' AND source IS DISTINCT FROM 'demo'
        AND created_at >= ${start} AND created_at < ${end}`,
    [cafeId, from, to]
  );
  const sum = (f) => r2(items.reduce((s, i) => s + i[f], 0));
  const totals = {
    spent: sum('spent'), used_cost: sum('used_cost'), waste_cost: sum('waste_cost'),
    count_cost: sum('count_cost'), closing_value: sum('closing_value'), net_sales: r2(sales.net),
  };
  // Food cost only means something for dishes that have a recipe: compare
  // the stock they used with their own sales, and say how many are covered
  const { rows: [cover] } = await db.query(
    `SELECT COUNT(*)::int AS dishes,
            COUNT(*) FILTER (WHERE EXISTS (
              SELECT 1 FROM recipe_lines r
               LEFT JOIN item_variants v ON v.id = r.variant_id
               WHERE r.cafe_id = mi.cafe_id AND (r.menu_item_id = mi.id OR v.item_id = mi.id)))::int AS with_recipe
       FROM menu_items mi WHERE mi.cafe_id = $1`, [cafeId]);
  const { rows: [rs] } = await db.query(
    `SELECT COALESCE(SUM(oi.subtotal), 0)::float AS sales
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE o.cafe_id = $1 AND o.status = 'paid' AND o.source IS DISTINCT FROM 'demo'
        AND COALESCE(oi.item_status, '') <> 'cancelled'
        AND o.created_at >= ${start} AND o.created_at < ${end}
        AND EXISTS (SELECT 1 FROM recipe_lines r LEFT JOIN item_variants v ON v.id = r.variant_id
                     WHERE r.cafe_id = o.cafe_id AND (r.menu_item_id = oi.menu_item_id OR v.item_id = oi.menu_item_id))`,
    [cafeId, from, to]);
  totals.recipe_sales = r2(rs.sales);
  totals.dishes = cover.dishes;
  totals.dishes_with_recipe = cover.with_recipe;
  totals.food_cost_pct = totals.recipe_sales > 0 ? r2((totals.used_cost / totals.recipe_sales) * 100) : null;
  return { from, to, items, totals };
}

module.exports = { lowStockAlerts, stockReport, costOf, fmtQty, BIG, BIG_NAME };
