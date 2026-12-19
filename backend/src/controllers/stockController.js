// Raw materials, recipes and the stock report (owner / manager).
// Quantities on the wire are in the material's own unit: g, ml or pcs.
const db = require('../config/database');
const { ok, fail } = require('../utils/respond');
const asyncHandler = require('../utils/asyncHandler');
const { localDate } = require('../utils/localDate');
const { stockReport } = require('../services/stock');

const UNITS = ['g', 'ml', 'pcs'];
const MAX_QTY = 1e9;
const num = (v) => (v === '' || v == null ? NaN : Number(v));
const actor = (req) => (req.staffRole ? `staff:${req.staffRole}` : 'owner');
const cleanName = (s) => (typeof s === 'string' ? s.trim().replace(/\s+/g, ' ').slice(0, 80) : '');

async function ownIngredient(cafeId, id, client = db) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) return null;
  const { rows: [i] } = await client.query(
    'SELECT * FROM ingredients WHERE id = $1 AND cafe_id = $2 AND is_active', [id, cafeId]);
  return i || null;
}

// GET /api/stock — materials with what they are used in and recent use
exports.listIngredients = asyncHandler(async (req, res) => {
  const { rows } = await db.query(
    `SELECT i.id, i.name, i.unit, i.stock::float AS stock, i.low_alert::float AS low_alert,
            i.unit_cost::float AS unit_cost, i.updated_at,
            COALESCE(u.used_7d, 0)::float AS used_7d,
            COALESCE(r.dishes, 0)::int AS dishes
       FROM ingredients i
       LEFT JOIN (SELECT ingredient_id, -SUM(change) AS used_7d FROM stock_moves
                   WHERE cafe_id = $1 AND reason IN ('sale', 'return', 'waste')
                     AND created_at > NOW() - INTERVAL '7 days'
                   GROUP BY ingredient_id) u ON u.ingredient_id = i.id
       LEFT JOIN (SELECT ingredient_id, COUNT(DISTINCT COALESCE(menu_item_id, modifier_option_id)) AS dishes
                    FROM recipe_lines WHERE cafe_id = $1 GROUP BY ingredient_id) r ON r.ingredient_id = i.id
      WHERE i.cafe_id = $1 AND i.is_active
      ORDER BY lower(i.name)`,
    [req.cafeId]
  );
  ok(res, { ingredients: rows });
});

// POST /api/stock/ingredients { name, unit, low_alert?, unit_cost?, opening? }
exports.createIngredient = asyncHandler(async (req, res) => {
  const name = cleanName(req.body.name);
  const { unit } = req.body;
  const lowAlert = num(req.body.low_alert ?? 0);
  const unitCost = num(req.body.unit_cost ?? 0);
  const opening = num(req.body.opening ?? 0);
  if (!name) return fail(res, 'Name is required', 400);
  if (!UNITS.includes(unit)) return fail(res, 'Unit must be g, ml or pcs', 400);
  if (!(lowAlert >= 0 && lowAlert < MAX_QTY)) return fail(res, 'Alert level must be 0 or more', 400);
  if (!(unitCost >= 0 && unitCost < 1e7)) return fail(res, 'Cost must be 0 or more', 400);
  if (!(Math.abs(opening) < MAX_QTY)) return fail(res, 'Opening stock is not a number', 400);

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [i] } = await client.query(
      `INSERT INTO ingredients (cafe_id, name, unit, stock, low_alert, unit_cost)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, name, unit, stock::float AS stock,
         low_alert::float AS low_alert, unit_cost::float AS unit_cost`,
      [req.cafeId, name, unit, opening, lowAlert, unitCost]);
    if (opening) {
      await client.query(
        `INSERT INTO stock_moves (cafe_id, ingredient_id, change, reason, actor_name) VALUES ($1, $2, $3, 'opening', $4)`,
        [req.cafeId, i.id, opening, actor(req)]);
    }
    await client.query('COMMIT');
    ok(res, { ingredient: { ...i, used_7d: 0, dishes: 0 } }, 'Added', 201);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23505') return fail(res, `"${name}" is already on your list`, 409);
    throw err;
  } finally { client.release(); }
});

// PATCH /api/stock/ingredients/:id { name?, low_alert?, unit_cost? }
exports.updateIngredient = asyncHandler(async (req, res) => {
  const i = await ownIngredient(req.cafeId, req.params.id);
  if (!i) return fail(res, 'Material not found', 404);
  const name = req.body.name !== undefined ? cleanName(req.body.name) : i.name;
  const lowAlert = req.body.low_alert !== undefined ? num(req.body.low_alert) : Number(i.low_alert);
  const unitCost = req.body.unit_cost !== undefined ? num(req.body.unit_cost) : Number(i.unit_cost);
  if (!name) return fail(res, 'Name is required', 400);
  if (!(lowAlert >= 0 && lowAlert < MAX_QTY)) return fail(res, 'Alert level must be 0 or more', 400);
  if (!(unitCost >= 0 && unitCost < 1e7)) return fail(res, 'Cost must be 0 or more', 400);
  try {
    const { rows: [u] } = await db.query(
      `UPDATE ingredients SET name = $1, low_alert = $2, unit_cost = $3, updated_at = NOW()
        WHERE id = $4 RETURNING id, name, unit, stock::float AS stock, low_alert::float AS low_alert, unit_cost::float AS unit_cost`,
      [name, lowAlert, unitCost, i.id]);
    ok(res, { ingredient: u });
  } catch (err) {
    if (err.code === '23505') return fail(res, `"${name}" is already on your list`, 409);
    throw err;
  }
});

// DELETE /api/stock/ingredients/:id — hidden, history kept; leaves every recipe
exports.deleteIngredient = asyncHandler(async (req, res) => {
  const i = await ownIngredient(req.cafeId, req.params.id);
  if (!i) return fail(res, 'Material not found', 404);
  await db.query('DELETE FROM recipe_lines WHERE ingredient_id = $1', [i.id]);
  await db.query('UPDATE ingredients SET is_active = false, updated_at = NOW() WHERE id = $1', [i.id]);
  ok(res, { removed: true });
});

// POST /api/stock/ingredients/:id/moves
//   { kind: 'purchase', quantity, cost? }   stock in (cost = total paid; sets the unit cost)
//   { kind: 'waste', quantity, note? }       spoilt / spilt / expired
//   { kind: 'count', quantity }              physically counted: stock becomes this
exports.addMove = asyncHandler(async (req, res) => {
  const { kind } = req.body;
  const qty = num(req.body.quantity);
  const cost = req.body.cost === undefined || req.body.cost === '' || req.body.cost === null ? null : num(req.body.cost);
  const note = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 200) || null : null;
  if (!['purchase', 'waste', 'count'].includes(kind)) return fail(res, 'kind must be purchase, waste or count', 400);
  if (!(qty >= 0 && qty < MAX_QTY) || (kind !== 'count' && qty === 0)) return fail(res, 'Enter a quantity above 0', 400);
  if (cost !== null && !(cost >= 0 && cost < 1e9)) return fail(res, 'Cost must be 0 or more', 400);

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [i] } = await client.query(
      'SELECT * FROM ingredients WHERE id = $1 AND cafe_id = $2 AND is_active FOR UPDATE', [req.params.id, req.cafeId]);
    if (!i) { await client.query('ROLLBACK'); return fail(res, 'Material not found', 404); }
    const change = kind === 'purchase' ? qty : kind === 'waste' ? -qty : qty - Number(i.stock);
    await client.query(
      `INSERT INTO stock_moves (cafe_id, ingredient_id, change, reason, cost, note, actor_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [req.cafeId, i.id, change, kind, kind === 'purchase' ? cost : null, note, actor(req)]);
    const big = i.unit === 'pcs' ? 1 : 1000;
    const newCost = kind === 'purchase' && cost > 0 ? Math.round((cost / (qty / big)) * 100) / 100 : null;
    const { rows: [u] } = await client.query(
      `UPDATE ingredients SET stock = stock + $1, unit_cost = COALESCE($2, unit_cost), updated_at = NOW()
        WHERE id = $3 RETURNING id, name, unit, stock::float AS stock, low_alert::float AS low_alert, unit_cost::float AS unit_cost`,
      [change, newCost, i.id]);
    await client.query('COMMIT');
    ok(res, { ingredient: u, change });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally { client.release(); }
});

// GET /api/stock/ingredients/:id/moves — latest 100 changes
exports.listMoves = asyncHandler(async (req, res) => {
  const i = await ownIngredient(req.cafeId, req.params.id);
  if (!i) return fail(res, 'Material not found', 404);
  const { rows } = await db.query(
    `SELECT m.id, m.change::float AS change, m.reason, m.cost::float AS cost, m.note, m.actor_name, m.created_at,
            o.daily_order_number, oi.item_name
       FROM stock_moves m
       LEFT JOIN orders o ON o.id = m.order_id
       LEFT JOIN order_items oi ON oi.id = m.order_item_id
      WHERE m.ingredient_id = $1
      ORDER BY m.created_at DESC, m.id DESC LIMIT 100`, [i.id]);
  ok(res, { moves: rows });
});

// GET /api/stock/recipes — every dish (with sizes) and add-on option, with its recipe
exports.listRecipes = asyncHandler(async (req, res) => {
  const cafeId = req.cafeId;
  const [items, variants, options, lines] = await Promise.all([
    db.query(
      `SELECT mi.id, mi.name, mi.price::float AS price, c.name AS category
         FROM menu_items mi LEFT JOIN categories c ON c.id = mi.category_id
        WHERE mi.cafe_id = $1 ORDER BY c.display_order NULLS LAST, c.name, mi.name`, [cafeId]),
    db.query(
      `SELECT v.id, v.item_id, v.name, v.price::float AS price FROM item_variants v
         JOIN menu_items mi ON mi.id = v.item_id WHERE mi.cafe_id = $1 ORDER BY v.sort_order, v.name`, [cafeId]),
    db.query(
      `SELECT o.id, o.name, o.price::float AS price, g.name AS group_name FROM modifier_options o
         JOIN modifier_groups g ON g.id = o.group_id WHERE g.cafe_id = $1 ORDER BY g.name, o.sort_order, o.name`, [cafeId]),
    db.query(
      `SELECT menu_item_id, variant_id, modifier_option_id, ingredient_id, quantity::float AS quantity
         FROM recipe_lines WHERE cafe_id = $1`, [cafeId]),
  ]);
  ok(res, { items: items.rows, variants: variants.rows, options: options.rows, lines: lines.rows });
});

// PUT /api/stock/recipes { menu_item_id, variant_id? | modifier_option_id, lines: [{ ingredient_id, quantity }] }
// Replaces that dish's / size's / add-on's recipe. Empty lines = no recipe.
exports.saveRecipe = asyncHandler(async (req, res) => {
  const cafeId = req.cafeId;
  const { menu_item_id: itemId = null, variant_id: variantId = null, modifier_option_id: optionId = null } = req.body;
  const lines = Array.isArray(req.body.lines) ? req.body.lines : null;
  if (!lines || lines.length > 50) return fail(res, 'lines must be a list (up to 50)', 400);
  if (!itemId === !optionId) return fail(res, 'Give a dish or an add-on option', 400);
  if (optionId && variantId) return fail(res, 'Add-on options have no sizes', 400);

  if (itemId) {
    const { rows } = await db.query('SELECT 1 FROM menu_items WHERE id = $1 AND cafe_id = $2', [itemId, cafeId]);
    if (!rows.length) return fail(res, 'Dish not found', 404);
    if (variantId) {
      const v = await db.query('SELECT 1 FROM item_variants WHERE id = $1 AND item_id = $2', [variantId, itemId]);
      if (!v.rows.length) return fail(res, 'Size not found for this dish', 404);
    }
  } else {
    const { rows } = await db.query(
      `SELECT 1 FROM modifier_options o JOIN modifier_groups g ON g.id = o.group_id WHERE o.id = $1 AND g.cafe_id = $2`,
      [optionId, cafeId]);
    if (!rows.length) return fail(res, 'Add-on not found', 404);
  }

  const merged = new Map();
  for (const l of lines) {
    const q = num(l?.quantity);
    if (!(q > 0 && q < MAX_QTY)) return fail(res, 'Each quantity must be above 0', 400);
    merged.set(l.ingredient_id, (merged.get(l.ingredient_id) || 0) + q);
  }
  const ids = [...merged.keys()];
  if (ids.length) {
    const { rows } = await db.query(
      'SELECT id FROM ingredients WHERE cafe_id = $1 AND is_active AND id::text = ANY($2::text[])', [cafeId, ids.map(String)]);
    if (rows.length !== ids.length) return fail(res, 'A material in this recipe was not found', 400);
  }

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    if (itemId) {
      await client.query(
        'DELETE FROM recipe_lines WHERE cafe_id = $1 AND menu_item_id = $2 AND variant_id IS NOT DISTINCT FROM $3',
        [cafeId, itemId, variantId]);
    } else {
      await client.query('DELETE FROM recipe_lines WHERE cafe_id = $1 AND modifier_option_id = $2', [cafeId, optionId]);
    }
    for (const [ingredientId, q] of merged) {
      await client.query(
        `INSERT INTO recipe_lines (cafe_id, menu_item_id, variant_id, modifier_option_id, ingredient_id, quantity)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [cafeId, itemId, variantId, optionId, ingredientId, q]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally { client.release(); }
  ok(res, { saved: merged.size });
});

// GET /api/stock/report?from&to (India dates, both included; default this month)
exports.getStockReport = asyncHandler(async (req, res) => {
  const today = localDate();
  const from = req.query.from || `${today.slice(0, 8)}01`;
  const to = req.query.to || today;
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!re.test(from) || !re.test(to) || Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) {
    return fail(res, 'Dates must look like 2026-12-01', 400);
  }
  if (from > to) return fail(res, '"From" date is after "To" date', 400);
  ok(res, { report: await stockReport(req.cafeId, from, to) });
});
