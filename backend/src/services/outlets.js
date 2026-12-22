// A new outlet (branch) starts as a working café: the main café's look, tax
// setup and full menu, then lives on its own (orders, tables, staff, prices).
const crypto = require('crypto');

// Same for every branch. Left out on purpose: FSSAI number (one per premises),
// bill prefix (two branches must not print the same bill numbers), opening
// hours and delivery settings (they depend on the place).
const SHARED = ['email', 'password_hash', 'logo_url', 'cover_image_url', 'name_style', 'menu_style', 'currency',
  'country', 'timezone', 'business_type', 'gst_rate', 'tax_inclusive', 'pan_number', 'upi_id', 'bill_footer', 'commission_rate'];

const rowsOf = async (q, sql, args) => (await q.query(sql, args)).rows.map((r) => r.j);
const insertAll = (q, table, rows) => (rows.length
  ? q.query(`INSERT INTO ${table} SELECT * FROM jsonb_populate_recordset(NULL::${table}, $1::jsonb)`, [JSON.stringify(rows)])
  : null);

// Categories, items, sizes and add-ons. Stock counts stay behind: they are
// what is in the main café's kitchen, not in this one.
async function copyMenu(q, fromId, toId) {
  const cats = await rowsOf(q, 'SELECT to_jsonb(t) AS j FROM categories t WHERE cafe_id = $1', [fromId]);
  const items = await rowsOf(q, 'SELECT to_jsonb(t) AS j FROM menu_items t WHERE cafe_id = $1', [fromId]);
  const groups = await rowsOf(q, 'SELECT to_jsonb(t) AS j FROM modifier_groups t WHERE cafe_id = $1', [fromId]);
  const itemIds = items.map((i) => i.id);
  const groupIds = groups.map((g) => g.id);
  const variants = await rowsOf(q, 'SELECT to_jsonb(t) AS j FROM item_variants t WHERE item_id = ANY($1::uuid[])', [itemIds]);
  const options = await rowsOf(q, 'SELECT to_jsonb(t) AS j FROM modifier_options t WHERE group_id = ANY($1::uuid[])', [groupIds]);
  const itemGroups = await rowsOf(q, 'SELECT to_jsonb(t) AS j FROM item_modifier_groups t WHERE item_id = ANY($1::uuid[]) AND group_id = ANY($2::uuid[])', [itemIds, groupIds]);
  const catGroups = await rowsOf(q, 'SELECT to_jsonb(t) AS j FROM category_modifier_groups t WHERE category_id = ANY($1::uuid[]) AND group_id = ANY($2::uuid[])', [cats.map((c) => c.id), groupIds]);

  const ids = new Map([...cats, ...items, ...groups].map((r) => [r.id, crypto.randomUUID()]));
  const to = (id) => ids.get(id) || null;
  const own = (r) => ({ ...r, id: to(r.id), cafe_id: toId });
  const newId = () => crypto.randomUUID();

  await insertAll(q, 'categories', cats.map((c) => ({ ...own(c), parent_id: to(c.parent_id) })));
  await insertAll(q, 'menu_items', items.map((i) => ({ ...own(i), category_id: to(i.category_id), track_stock: false, stock_quantity: null })));
  await insertAll(q, 'modifier_groups', groups.map(own));
  await insertAll(q, 'item_variants', variants.map((v) => ({ ...v, id: newId(), item_id: to(v.item_id) })));
  await insertAll(q, 'modifier_options', options.map((o) => ({ ...o, id: newId(), group_id: to(o.group_id) })));
  await insertAll(q, 'item_modifier_groups', itemGroups.map((l) => ({ ...l, item_id: to(l.item_id), group_id: to(l.group_id) })));
  await insertAll(q, 'category_modifier_groups', catGroups.map((l) => ({ ...l, category_id: to(l.category_id), group_id: to(l.group_id) })));
  return items.length;
}

// q: a client inside a transaction. o: name, slug, address…, latitude, longitude
async function createOutlet(q, rootId, o) {
  const { rows: [outlet] } = await q.query(
    `INSERT INTO cafes (name, slug, description, address, address_line2, city, state, pincode, phone,
                        latitude, longitude, parent_cafe_id, gst_number, gst_verified, ${SHARED.join(', ')})
     SELECT $1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9, m.phone), $10, $11, m.id,
            -- a GSTIN belongs to one state: a branch in another state needs its own
            CASE WHEN COALESCE($7, m.state) IS NOT DISTINCT FROM m.state THEN m.gst_number END,
            CASE WHEN COALESCE($7, m.state) IS NOT DISTINCT FROM m.state THEN m.gst_verified ELSE false END,
            ${SHARED.map((c) => `m.${c}`).join(', ')}
       FROM cafes m WHERE m.id = $12
     RETURNING id, name, slug, description, address, address_line2, city, state, pincode, phone, latitude, longitude, parent_cafe_id`,
    [o.name, o.slug, o.description, o.address, o.address_line2, o.city, o.state, o.pincode, o.phone, o.latitude, o.longitude, rootId]);
  if (!outlet) return null;
  await q.query('INSERT INTO cafe_tables (cafe_id, label) VALUES ($1, $2), ($1, $3)', [outlet.id, 'Table 1', 'Table 2']);
  return { outlet, menu_items: await copyMenu(q, rootId, outlet.id) };
}

module.exports = { createOutlet };
