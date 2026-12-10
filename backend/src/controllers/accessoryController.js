// Accessories catalog: hardware that works with DineVerse. Owners/staff read
// the active items; the platform admin manages the list.
const db = require('../config/database');
const asyncHandler = require('../utils/asyncHandler');

const CATEGORIES = ['printer', 'soundbox', 'drawer', 'display', 'qr_stand', 'pos', 'label_printer', 'other'];
const CONNECTIONS = ['bluetooth', 'usb', 'serial', 'network', 'upi', 'display', 'none'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PUBLIC_COLS = `id, name, category, image_url, description, connection, compatibility_notes,
  price_text, buy_url, is_featured, sort_order`;
const ORDER = 'ORDER BY is_featured DESC, sort_order ASC, name ASC';

function httpsUrl(v) {
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !!u.hostname;
  } catch { return false; }
}

// Validates a create (partial = false) or update (partial = true) body.
// Returns { error } or { fields } with only the keys that were given.
function validate(body = {}, partial) {
  const fields = {};
  const text = (key, max, required) => {
    if (body[key] === undefined) {
      if (required && !partial) return `${key} is required`;
      return null;
    }
    if (body[key] === null || body[key] === '') {
      if (required) return `${key} is required`;
      fields[key] = null; return null;
    }
    if (typeof body[key] !== 'string') return `${key} must be text`;
    const v = body[key].trim();
    if (required && !v) return `${key} is required`;
    if (v.length > max) return `${key} must be at most ${max} characters`;
    fields[key] = v || null;
    return null;
  };
  const url = (key) => {
    const err = text(key, 500, false);
    if (err) return err;
    if (fields[key] && !httpsUrl(fields[key])) return `${key} must be an https:// link`;
    return null;
  };
  const oneOf = (key, list, required) => {
    if (body[key] === undefined) return required && !partial ? `${key} is required` : null;
    if (!list.includes(body[key])) return `${key} must be one of: ${list.join(', ')}`;
    fields[key] = body[key];
    return null;
  };
  const bool = (key) => {
    if (body[key] === undefined) return null;
    if (typeof body[key] !== 'boolean') return `${key} must be true or false`;
    fields[key] = body[key];
    return null;
  };
  const errors = [
    text('name', 120, true),
    oneOf('category', CATEGORIES, true),
    oneOf('connection', CONNECTIONS, false),
    text('description', 500, false),
    text('compatibility_notes', 500, false),
    text('price_text', 60, false),
    url('image_url'),
    url('buy_url'),
    bool('is_featured'),
    bool('is_active'),
    (() => {
      if (body.sort_order === undefined) return null;
      const n = Number(body.sort_order);
      if (!Number.isInteger(n) || n < -100000 || n > 100000) return 'sort_order must be a whole number';
      fields.sort_order = n;
      return null;
    })(),
  ].filter(Boolean);
  if (errors.length) return { error: errors[0] };
  return { fields };
}

// ── Owner / staff: active catalog ─────────────────────────────────
exports.listAccessories = asyncHandler(async (req, res) => {
  const { rows } = await db.query(`SELECT ${PUBLIC_COLS} FROM accessories WHERE is_active = true ${ORDER}`);
  res.json({ success: true, accessories: rows, categories: CATEGORIES, connections: CONNECTIONS });
});

// ── Admin ─────────────────────────────────────────────────────────
exports.adminList = asyncHandler(async (req, res) => {
  const { rows } = await db.query(`SELECT * FROM accessories ${ORDER}`);
  res.json({ success: true, accessories: rows, categories: CATEGORIES, connections: CONNECTIONS });
});

exports.adminCreate = asyncHandler(async (req, res) => {
  const { error, fields } = validate(req.body, false);
  if (error) return res.status(400).json({ success: false, message: error });
  const cols = Object.keys(fields);
  const { rows } = await db.query(
    `INSERT INTO accessories (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`,
    cols.map((c) => fields[c])
  );
  res.status(201).json({ success: true, accessory: rows[0] });
});

exports.adminUpdate = asyncHandler(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ success: false, message: 'Accessory not found' });
  const { error, fields } = validate(req.body, true);
  if (error) return res.status(400).json({ success: false, message: error });
  const cols = Object.keys(fields);
  if (!cols.length) return res.status(400).json({ success: false, message: 'Nothing to update' });
  // Column names come from the validator's fixed whitelist, values are parameters
  const { rows } = await db.query(
    `UPDATE accessories SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_at = NOW()
     WHERE id = $1 RETURNING *`,
    [req.params.id, ...cols.map((c) => fields[c])]
  );
  if (!rows.length) return res.status(404).json({ success: false, message: 'Accessory not found' });
  res.json({ success: true, accessory: rows[0] });
});

exports.adminDelete = asyncHandler(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ success: false, message: 'Accessory not found' });
  const { rowCount } = await db.query('DELETE FROM accessories WHERE id = $1', [req.params.id]);
  if (!rowCount) return res.status(404).json({ success: false, message: 'Accessory not found' });
  res.json({ success: true });
});

