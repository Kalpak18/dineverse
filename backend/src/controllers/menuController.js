const { body, validationResult } = require('express-validator');
const db = require('../config/database');
const { ok, fail, validationFail } = require('../utils/respond');
const asyncHandler = require('../utils/asyncHandler');
const { cleanTranslations } = require('../utils/translations');
const cache = require('../utils/cache');

const logger = require('../utils/logger');
const bustMenuCache = (cafeId) => cache.del(`menu:${cafeId}`).catch((err) => {
  logger.warn('Menu cache bust failed for cafe %s: %s', cafeId, err.message);
});

// ─── CATEGORIES ───────────────────────────────────────────────

exports.getCategories = asyncHandler(async (req, res) => {
  const result = await db.query(
    'SELECT * FROM categories WHERE cafe_id = $1 ORDER BY display_order ASC, name ASC',
    [req.cafeId]
  );
  ok(res, { categories: result.rows }); // flat list; parent_id included for frontend to nest if needed
});

exports.validateCategory = [
  body('name').trim().notEmpty().withMessage('Category name is required'),
];

exports.createCategory = asyncHandler(async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return validationFail(res, errors.array());

  const { name, display_order, parent_id, station, translations } = req.body;

  // Validate parent belongs to this cafe (if provided)
  if (parent_id) {
    const parentCheck = await db.query(
      'SELECT id, parent_id FROM categories WHERE id = $1 AND cafe_id = $2',
      [parent_id, req.cafeId]
    );
    if (!parentCheck.rows.length) return fail(res, 'Parent category not found', 404);
    if (parentCheck.rows[0].parent_id) return fail(res, 'Subcategories cannot have subcategories', 400);
  }

  const result = await db.query(
    'INSERT INTO categories (cafe_id, name, display_order, parent_id, station, translations) VALUES ($1, $2, $3, $4, $5, $6::jsonb) RETURNING *',
    [req.cafeId, name, display_order || 0, parent_id || null, normStation(station), JSON.stringify(cleanTranslations(translations) || {})]
  );
  await bustMenuCache(req.cafeId);
  ok(res, { category: result.rows[0] }, 'Category created', 201);
});

// '' / whitespace → NULL (main kitchen); keep the owner's casing for display
const normStation = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 40) : null);

exports.updateCategory = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { name, display_order, parent_id, station, translations } = req.body;
  const cleanTr = cleanTranslations(translations);

  // Validate parent (if changing it)
  if (parent_id !== undefined && parent_id !== null) {
    if (parent_id === id) return fail(res, 'A category cannot be its own parent', 400);
    const parentCheck = await db.query(
      'SELECT id, parent_id FROM categories WHERE id = $1 AND cafe_id = $2',
      [parent_id, req.cafeId]
    );
    if (!parentCheck.rows.length) return fail(res, 'Parent category not found', 404);
    if (parentCheck.rows[0].parent_id) return fail(res, 'Subcategories cannot have subcategories', 400);
  }

  const result = await db.query(
    `UPDATE categories
     SET name          = COALESCE($1, name),
         display_order = COALESCE($2, display_order),
         parent_id     = CASE WHEN $3::boolean THEN $4::uuid ELSE parent_id END,
         station       = CASE WHEN $7::boolean THEN $8 ELSE station END,
         translations  = COALESCE($9::jsonb, translations)
     WHERE id = $5 AND cafe_id = $6
     RETURNING *`,
    [name || null, display_order ?? null, parent_id !== undefined, parent_id || null, id, req.cafeId,
     station !== undefined, normStation(station),
     cleanTr === undefined ? null : JSON.stringify(cleanTr)]
  );
  if (result.rows.length === 0) return fail(res, 'Category not found', 404);
  await bustMenuCache(req.cafeId);
  ok(res, { category: result.rows[0] });
});

exports.deleteCategory = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await db.query(
    'DELETE FROM categories WHERE id = $1 AND cafe_id = $2 RETURNING id',
    [id, req.cafeId]
  );
  if (result.rows.length === 0) return fail(res, 'Category not found', 404);
  await bustMenuCache(req.cafeId);
  ok(res, {}, 'Category deleted');
});

// ─── MENU ITEMS ───────────────────────────────────────────────

exports.getMenuItems = asyncHandler(async (req, res) => {
  const result = await db.query(
    `SELECT mi.*, c.name AS category_name
     FROM menu_items mi
     LEFT JOIN categories c ON mi.category_id = c.id
     WHERE mi.cafe_id = $1
     ORDER BY mi.display_order ASC, mi.name ASC`,
    [req.cafeId]
  );
  ok(res, { items: result.rows });
});

// Short code the counter types to add a dish: letters/digits, up to 10.
// '' or null clears it. Returns { value } or { error }.
function cleanShortCode(v) {
  if (v === undefined) return { value: undefined };
  if (v === null || String(v).trim() === '') return { value: null };
  const code = String(v).trim().toUpperCase();
  if (!/^[A-Z0-9]{1,10}$/.test(code)) return { error: 'Short code: letters and numbers only, up to 10' };
  return { value: code };
}
const shortCodeTaken = (res) => fail(res, 'Another dish already has that short code', 409);

exports.validateMenuItem = [
  body('name').trim().notEmpty().withMessage('Item name is required'),
  body('price').isFloat({ min: 0 }).withMessage('Price must be a positive number'),
];

exports.createMenuItem = asyncHandler(async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return validationFail(res, errors.array());

  const { name, description, price, category_id, image_url, is_veg, is_available, display_order,
          track_stock, stock_quantity, tags, translations } = req.body;
  const sc = cleanShortCode(req.body.short_code);
  if (sc.error) return fail(res, sc.error, 400);

  if (category_id) {
    const catCheck = await db.query(
      'SELECT id FROM categories WHERE id = $1 AND cafe_id = $2',
      [category_id, req.cafeId]
    );
    if (catCheck.rows.length === 0) return fail(res, 'Invalid category');
  }

  const tagsArr = Array.isArray(tags) ? tags : [];

  const result = await db.query(
    `INSERT INTO menu_items
       (cafe_id, category_id, name, description, price, image_url, is_veg, is_available, display_order,
        track_stock, stock_quantity, tags, translations, short_code)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14)
     RETURNING *`,
    [
      req.cafeId, category_id || null, name, description || null, price,
      image_url || null,
      is_veg !== undefined ? is_veg : true,
      is_available !== undefined ? is_available : true,
      display_order || 0,
      track_stock || false,
      track_stock && stock_quantity != null ? parseInt(stock_quantity) : null,
      tagsArr,
      JSON.stringify(cleanTranslations(translations) || {}),
      sc.value ?? null,
    ]
  ).catch((err) => { if (err.code === '23505') return null; throw err; });
  if (!result) return shortCodeTaken(res);
  await bustMenuCache(req.cafeId);
  ok(res, { item: result.rows[0] }, 'Menu item created', 201);
});

exports.updateMenuItem = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { name, description, price, category_id, image_url, is_veg, is_available, display_order,
          track_stock, stock_quantity, tags, translations } = req.body;
  const tagsArr = Array.isArray(tags) ? tags : undefined;
  const cleanTr = cleanTranslations(translations);
  const sc = cleanShortCode(req.body.short_code);
  if (sc.error) return fail(res, sc.error, 400);
  const result = await db.query(
    `UPDATE menu_items
     SET name           = COALESCE($1,  name),
         description    = COALESCE($2,  description),
         price          = COALESCE($3,  price),
         category_id    = COALESCE($4,  category_id),
         image_url      = COALESCE($5,  image_url),
         is_veg         = COALESCE($6,  is_veg),
         is_available   = COALESCE($7,  is_available),
         display_order  = COALESCE($8,  display_order),
         track_stock    = COALESCE($9,  track_stock),
         stock_quantity = COALESCE($10, stock_quantity),
         tags           = COALESCE($11, tags),
         translations   = COALESCE($14::jsonb, translations),
         short_code     = CASE WHEN $15 THEN $16 ELSE short_code END
     WHERE id = $12 AND cafe_id = $13
     RETURNING *`,
    [name, description, price, category_id, image_url, is_veg, is_available, display_order,
     track_stock != null ? track_stock : null,
     stock_quantity != null ? parseInt(stock_quantity) : null,
     tagsArr || null,
     id, req.cafeId,
     cleanTr === undefined ? null : JSON.stringify(cleanTr),
     sc.value !== undefined, sc.value ?? null]
  ).catch((err) => { if (err.code === '23505') return null; throw err; });
  if (!result) return shortCodeTaken(res);
  if (result.rows.length === 0) return fail(res, 'Item not found', 404);
  await bustMenuCache(req.cafeId);
  if (is_available !== undefined) broadcastAvailability(req, result.rows);
  ok(res, { item: result.rows[0] });
});

// Owner: inventory dashboard — all tracked items with stock levels
exports.getInventory = asyncHandler(async (req, res) => {
  const result = await db.query(
    `SELECT mi.id, mi.name, mi.track_stock, mi.stock_quantity, mi.is_available,
            COALESCE(mi.low_stock_threshold, 5) AS low_stock_threshold,
            c.name AS category
     FROM menu_items mi
     LEFT JOIN categories c ON mi.category_id = c.id
     WHERE mi.cafe_id = $1
     ORDER BY mi.track_stock DESC, mi.stock_quantity ASC NULLS LAST, mi.name ASC`,
    [req.cafeId]
  );
  const items = result.rows.map((r) => ({
    ...r,
    low_stock: r.track_stock && r.stock_quantity != null && r.stock_quantity > 0 && r.stock_quantity <= (r.low_stock_threshold || 5),
    out_of_stock: r.track_stock && r.stock_quantity != null && r.stock_quantity <= 0,
  }));
  ok(res, { items });
});

// Owner: restock an item (set new stock quantity + optional threshold)
exports.updateStock = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { stock_quantity, track_stock, low_stock_threshold } = req.body;
  const threshold = low_stock_threshold != null ? Math.max(1, parseInt(low_stock_threshold)) : null;
  const result = await db.query(
    `UPDATE menu_items
     SET stock_quantity      = $1,
         track_stock         = COALESCE($2, track_stock),
         is_available        = CASE WHEN $1 > 0 THEN true ELSE is_available END,
         low_stock_threshold = COALESCE($5, low_stock_threshold, 5)
     WHERE id = $3 AND cafe_id = $4
     RETURNING id, name, track_stock, stock_quantity, is_available, COALESCE(low_stock_threshold, 5) AS low_stock_threshold`,
    [parseInt(stock_quantity), track_stock != null ? track_stock : null, id, req.cafeId, threshold]
  );
  if (result.rows.length === 0) return fail(res, 'Item not found', 404);
  await bustMenuCache(req.cafeId);
  broadcastAvailability(req, result.rows);
  ok(res, { item: result.rows[0] });
});

exports.deleteMenuItem = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await db.query(
    'DELETE FROM menu_items WHERE id = $1 AND cafe_id = $2 RETURNING id',
    [id, req.cafeId]
  );
  if (result.rows.length === 0) return fail(res, 'Item not found', 404);
  await bustMenuCache(req.cafeId);
  ok(res, {}, 'Item deleted');
});

// Tell open customer menus and the café's other screens that an item is
// sold out / back — so nobody keeps ordering a dish the kitchen has run out of.
async function broadcastAvailability(req, items) {
  if (!req.io || !items?.length) return;
  try {
    const payload = { items: items.map((i) => ({ id: i.id, is_available: i.is_available })) };
    req.io.to(`cafe:${req.cafeId}`).emit('menu_availability', payload);
    const { rows: [c] } = await db.query('SELECT slug FROM cafes WHERE id = $1', [req.cafeId]);
    if (c) req.io.to(`menu:${c.slug}`).emit('menu_availability', payload);
  } catch (err) {
    logger.warn('menu_availability broadcast failed: %s', err.message);
  }
}
exports.broadcastAvailability = broadcastAvailability;

exports.toggleAvailability = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await db.query(
    `UPDATE menu_items SET is_available = NOT is_available
     WHERE id = $1 AND cafe_id = $2
     RETURNING id, name, is_available`,
    [id, req.cafeId]
  );
  if (result.rows.length === 0) return fail(res, 'Item not found', 404);
  await bustMenuCache(req.cafeId);
  broadcastAvailability(req, result.rows);
  ok(res, { item: result.rows[0] });
});

// PATCH /menu/items/:id/availability { is_available: true|false }
// "Sold out" from the Orders / Kitchen screen. Sets (never flips) the value, so
// two staff tapping "Sold out" on different devices both end with sold out.
exports.setAvailability = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { is_available } = req.body || {};
  if (typeof is_available !== 'boolean') return fail(res, 'is_available must be true or false', 400);
  const result = await db.query(
    `UPDATE menu_items SET is_available = $3
     WHERE id = $1 AND cafe_id = $2
     RETURNING id, name, is_available`,
    [id, req.cafeId, is_available]
  );
  if (result.rows.length === 0) return fail(res, 'Item not found', 404);
  await bustMenuCache(req.cafeId);
  broadcastAvailability(req, result.rows);
  ok(res, { item: result.rows[0] });
});
