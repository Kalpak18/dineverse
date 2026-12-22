// Outlets: adding one works, starts with the main café's menu, shares its
// login, keeps its own money, and can't be left behind without an owner.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, createCafe, login, claims } = require('./helpers');

let srv; let n = 0;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });
const PASS = 'pass1234';
const q = async (sql, a) => (await srv.db.query(sql, a)).rows;
const tryLogin = (identifier, password = PASS) => api(srv.base, 'POST', '/auth/login', { body: { identifier, password } });
const slug = () => `branch-${Date.now()}-${++n}`;
const add = (token, body = {}) => api(srv.base, 'POST', '/auth/outlets', { token, body: { name: 'Branch', slug: slug(), ...body } });
const switchTo = async (token, id) => (await api(srv.base, 'POST', `/auth/outlets/switch/${id}`, { token })).body.token;

async function mainCafe() {
  const cafe = await createCafe(srv.db, { state: 'Maharashtra', gst_number: '27ABCDE1234F1Z5', gst_rate: 18, upi_id: 'main@upi', phone: `98${String(Date.now()).slice(-8)}` });
  const [parent] = await q(`INSERT INTO categories (cafe_id, name) VALUES ($1, 'Food') RETURNING id`, [cafe.id]);
  const [sub] = await q(`INSERT INTO categories (cafe_id, name, parent_id) VALUES ($1, 'Pizza', $2) RETURNING id`, [cafe.id, parent.id]);
  const [item] = await q(`INSERT INTO menu_items (cafe_id, category_id, name, price, image_url, is_veg, tags, track_stock, stock_quantity, short_code)
    VALUES ($1, $2, 'Margherita', 199.5, 'https://x/p.jpg', false, '{spicy,"must try"}', true, 3, 'M1') RETURNING id`, [cafe.id, sub.id]);
  await q(`INSERT INTO item_variants (item_id, name, price) VALUES ($1, 'Large', 299)`, [item.id]);
  const [g] = await q(`INSERT INTO modifier_groups (cafe_id, name) VALUES ($1, 'Extras') RETURNING id`, [cafe.id]);
  await q(`INSERT INTO modifier_options (group_id, name, price) VALUES ($1, 'Cheese', 40)`, [g.id]);
  await q('INSERT INTO item_modifier_groups (item_id, group_id) VALUES ($1, $2)', [item.id, g.id]);
  await q('INSERT INTO category_modifier_groups (category_id, group_id) VALUES ($1, $2)', [sub.id, g.id]);
  return { cafe, item, token: (await login(srv.base, cafe.email)).token };
}

test('add two outlets: each is a working café with its own copy of the menu', async () => {
  const { cafe, item, token } = await mainCafe();
  const r = await add(token, { name: ' Bandra ' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.menu_items, 1);
  const id = r.body.outlet.id;
  const other = await add(token, { state: 'Goa' });
  assert.equal(other.status, 201);

  const [o] = await q('SELECT * FROM cafes WHERE id = $1', [id]);
  assert.deepEqual([o.name, o.email, o.phone, o.upi_id, Number(o.gst_rate), o.gst_number, o.setup_completed, o.parent_cafe_id],
    ['Bandra', cafe.email, cafe.phone, 'main@upi', 18, '27ABCDE1234F1Z5', true, cafe.id]);
  assert.equal((await q('SELECT gst_number FROM cafes WHERE id = $1', [other.body.outlet.id]))[0].gst_number, null); // another state
  assert.equal((await q('SELECT 1 FROM cafe_tables WHERE cafe_id = $1', [id])).length, 2);

  const [m] = await q(`SELECT m.*, c.name AS cat, p.name AS parent, c.cafe_id AS cat_cafe FROM menu_items m
    JOIN categories c ON c.id = m.category_id JOIN categories p ON p.id = c.parent_id WHERE m.cafe_id = $1`, [id]);
  assert.deepEqual([m.name, Number(m.price), m.cat, m.parent, m.cat_cafe, m.is_veg, m.tags, m.image_url, m.short_code, m.track_stock],
    ['Margherita', 199.5, 'Pizza', 'Food', id, false, ['spicy', 'must try'], 'https://x/p.jpg', 'M1', false]);
  assert.notEqual(m.id, item.id);
  assert.equal((await q(`SELECT 1 FROM item_variants WHERE item_id = $1 AND name = 'Large' AND price = 299`, [m.id])).length, 1);
  assert.equal((await q(`SELECT 1 FROM item_modifier_groups l JOIN modifier_groups g ON g.id = l.group_id JOIN modifier_options x ON x.group_id = g.id
    WHERE l.item_id = $1 AND g.cafe_id = $2 AND x.name = 'Cheese'`, [m.id, id])).length, 1);
  assert.equal((await q('SELECT 1 FROM category_modifier_groups WHERE category_id = $1', [m.category_id])).length, 1);
  // the main café's own menu is untouched
  assert.equal((await q('SELECT stock_quantity FROM menu_items WHERE id = $1', [item.id]))[0].stock_quantity, 3);

  // customers can open it, and changing its price leaves the main café alone
  const menu = await api(srv.base, 'GET', `/cafes/${r.body.outlet.slug}/menu`);
  assert.equal(menu.status, 200);
  assert.ok(JSON.stringify(menu.body).includes('Margherita'));
  const t = await switchTo(token, id);
  assert.equal((await api(srv.base, 'PATCH', `/menu/items/${m.id}`, { token: t, body: { price: 220 } })).status, 200);
  assert.equal(Number((await q('SELECT price FROM menu_items WHERE id = $1', [item.id]))[0].price), 199.5);

  const again = await add(token, { slug: r.body.outlet.slug });
  assert.equal(again.status, 409);
  assert.equal((await add('', {})).status, 401);
});

test('one login: email or shared phone opens the main café; email and password changes cover outlets', async () => {
  const { cafe, token } = await mainCafe();
  const { body: { outlet } } = await add(token);
  for (const who of [cafe.email, cafe.phone]) {
    const r = await tryLogin(who);
    assert.equal(r.status, 200, who);
    assert.equal(claims(r.body.token).cafeId, cafe.id);
  }
  const email = `moved-${Date.now()}@t.com`;
  await api(srv.base, 'POST', '/auth/change-email/send', { token, body: { email, current_password: PASS } });
  const [{ otp }] = await q('SELECT otp FROM otp_codes WHERE key = $1', [`change_email:${cafe.id}:${email}`]);
  assert.equal((await api(srv.base, 'POST', '/auth/change-email/confirm', { token, body: { email, otp } })).status, 200);
  assert.equal((await q('SELECT email FROM cafes WHERE id = $1', [outlet.id]))[0].email, email);
  assert.equal((await tryLogin(cafe.email)).status, 401);

  await api(srv.base, 'POST', '/auth/forgot-password', { body: { email } });
  const [r] = await q('SELECT otp FROM otp_codes WHERE key = $1', [`reset:${email}`]);
  const outletToken = await switchTo(token, outlet.id);
  assert.equal((await api(srv.base, 'POST', '/auth/reset-password', { body: { email, otp: r.otp, password: 'fresh-pass-1' } })).status, 200);
  assert.equal((await tryLogin(email, 'fresh-pass-1')).status, 200);
  assert.equal((await api(srv.base, 'GET', '/auth/me', { token: outletToken })).status, 401);

  // two main cafés still can't share an email
  await assert.rejects(createCafe(srv.db, { email }), /cafes_login_email_key/);
});

test('each outlet sees its own DineVerse balance', async () => {
  const { cafe, token } = await mainCafe();
  const { body: { outlet } } = await add(token);
  await q(`INSERT INTO orders (cafe_id, customer_name, order_type, status, total_amount, final_amount, payment_verified, paid_at)
           VALUES ($1, 'A', 'dine-in', 'paid', 500, 500, true, NOW())`, [cafe.id]);
  const money = async (t) => JSON.stringify((await api(srv.base, 'GET', '/payments/commission', { token: t })).body);
  assert.match(await money(token), /"total_gmv":"?500/);
  assert.match(await money(await switchTo(token, outlet.id)), /"total_gmv":"?0/);
});

test('the main café cannot be closed over open outlets; deleting keeps every order on record', async () => {
  const { cafe, token } = await mainCafe();
  const { body: { outlet } } = await add(token, { name: 'Side' });
  const [{ id: orderId }] = await q(`INSERT INTO orders (cafe_id, customer_name, order_type, status, total_amount, final_amount)
    VALUES ($1, 'A', 'dine-in', 'paid', 100, 100) RETURNING id`, [outlet.id]);
  const close = (t, action, confirm_name) => api(srv.base, 'DELETE', '/auth/me', { token: t, body: { action, confirm_name } });
  for (const action of ['deactivate', 'delete']) {
    const r = await close(token, action, cafe.name);
    assert.equal(r.status, 400);
    assert.match(r.body.message, /1 open outlet/);
  }
  assert.equal((await close(await switchTo(token, outlet.id), 'deactivate', 'Side')).status, 200);
  const list = await api(srv.base, 'GET', '/auth/outlets', { token });
  assert.deepEqual(list.body.outlets.map((o) => o.id), [cafe.id]);
  assert.equal((await close(token, 'delete', cafe.name)).status, 200);
  const [o] = await q('SELECT cafe_id, deleted_cafe_name FROM orders WHERE id = $1', [orderId]);
  assert.deepEqual(o, { cafe_id: null, deleted_cafe_name: 'Side' });
});
