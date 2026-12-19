// Floor tools: sold-out, RUSH, reprint count, demo orders, day summary, review link.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, createCafe, createStaff, createMenuItem, login, placeOrder } = require('./helpers');

let srv, cafe, owner, item, waiter, kitchen, cashier;
before(async () => {
  srv = await startServer();
  cafe = await createCafe(srv.db);
  owner = (await login(srv.base, cafe.email)).token;
  item = await createMenuItem(srv.db, cafe.id, 'Masala Dosa', 120);
  waiter = (await login(srv.base, (await createStaff(srv.db, cafe.id, 'waiter')).email)).token;
  kitchen = (await login(srv.base, (await createStaff(srv.db, cafe.id, 'kitchen')).email)).token;
  cashier = (await login(srv.base, (await createStaff(srv.db, cafe.id, 'cashier')).email)).token;
});
after(async () => { await srv.stop(); });

test('sold out: kitchen sets it, customers get a named error, setting twice is safe', async () => {
  const soup = await createMenuItem(srv.db, cafe.id, 'Tomato Soup', 90);
  const set = (token, v) => api(srv.base, 'PATCH', `/menu/items/${soup.id}/availability`, { token, body: { is_available: v } });
  assert.equal((await set(kitchen, 'no')).status, 400);
  const [a, b] = await Promise.all([set(kitchen, false), set(waiter, false)]);
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  assert.equal(b.body.item.is_available, false);

  const r = await api(srv.base, 'POST', `/orders/cafe/${cafe.slug}/orders`, {
    body: { customer_name: 'A', table_number: '1', items: [{ menu_item_id: soup.id, quantity: 1 }] },
  });
  assert.equal(r.status, 400);
  assert.equal(r.body.errorCode, 'SOLD_OUT');
  assert.match(r.body.message, /Tomato Soup/);

  assert.equal((await set(cashier, true)).body.item.is_available, true);
  // another café's staff can't touch it
  const other = await createCafe(srv.db);
  const otherOwner = (await login(srv.base, other.email)).token;
  assert.equal((await set(otherOwner, false)).status, 404);
});

test('rush: set (not toggled), only while the order is being made, kitchen sees it', async () => {
  const order = await placeOrder(srv.base, cafe.slug, item.id);
  const rush = (v, token = waiter) => api(srv.base, 'PATCH', `/orders/${order.id}/rush`, { token, body: { rush: v } });
  assert.equal((await rush(true, kitchen)).status, 403);
  const [x, y] = await Promise.all([rush(true), rush(true)]);
  assert.equal(x.status, 200); assert.equal(y.status, 200);
  assert.ok(y.body.order.rush_at);
  const k = await api(srv.base, 'GET', '/orders/kitchen', { token: kitchen });
  assert.ok(k.body.orders.find((o) => o.id === order.id).rush_at);
  assert.equal((await rush(false)).body.order.rush_at, null);
  await srv.db.query(`UPDATE orders SET status = 'paid' WHERE id = $1`, [order.id]);
  assert.equal((await rush(true)).status, 409);
});

test('receipt prints are counted; the second one is a duplicate', async () => {
  const order = await placeOrder(srv.base, cafe.slug, item.id);
  const print = () => api(srv.base, 'POST', `/orders/${order.id}/receipt-print`, { token: cashier });
  const results = await Promise.all([print(), print()]);
  assert.deepEqual(results.map((r) => r.body.receipt_prints).sort(), [1, 2]);
  assert.equal(results.filter((r) => r.body.duplicate).length, 1);
  assert.equal((await api(srv.base, 'POST', `/orders/${order.id}/receipt-print`, { token: kitchen })).status, 403);
});

test('demo: one order per 15 s however many screens ask; clear removes them', async () => {
  const demoCafe = await createCafe(srv.db);
  const tok = (await login(srv.base, demoCafe.email)).token;
  assert.equal((await api(srv.base, 'POST', '/orders/demo/tick', { token: tok })).status, 400); // empty menu
  await createMenuItem(srv.db, demoCafe.id, 'Chai', 20);
  await createMenuItem(srv.db, demoCafe.id, 'Samosa', 25);
  await srv.db.query('UPDATE cafes SET demo_last_at = NULL WHERE id = $1', [demoCafe.id]);
  const ticks = await Promise.all([1, 2, 3].map(() => api(srv.base, 'POST', '/orders/demo/tick', { token: tok })));
  assert.equal(ticks.filter((t) => t.status === 201).length, 1);
  assert.equal(ticks.filter((t) => t.body.skipped === 'too_soon').length, 2);
  const { rows } = await srv.db.query(`SELECT source, status, customer_name FROM orders WHERE cafe_id = $1`, [demoCafe.id]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, 'demo');
  assert.match(rows[0].customer_name, /\(demo\)/);
  // staff below manager can't start the demo
  const w = (await login(srv.base, (await createStaff(srv.db, demoCafe.id, 'waiter')).email)).token;
  assert.equal((await api(srv.base, 'POST', '/orders/demo/tick', { token: w })).status, 403);

  // demo orders are left out of the day summary
  const s = await api(srv.base, 'GET', '/orders/day-summary', { token: tok });
  assert.equal(s.body.summary.orders, 0);

  const del = await api(srv.base, 'DELETE', '/orders/demo', { token: tok });
  assert.equal(del.body.deleted, 1);
  assert.equal((await srv.db.query('SELECT 1 FROM orders WHERE cafe_id = $1', [demoCafe.id])).rowCount, 0);
});

test('day summary: sales, cash vs UPI (incl. split), cancellations, top items', async () => {
  const c = await createCafe(srv.db);
  const tok = (await login(srv.base, c.email)).token;
  const tea = await createMenuItem(srv.db, c.id, 'Tea', 100);
  const o1 = await placeOrder(srv.base, c.slug, tea.id, { items: [{ menu_item_id: tea.id, quantity: 2 }] });
  const o2 = await placeOrder(srv.base, c.slug, tea.id);
  const o3 = await placeOrder(srv.base, c.slug, tea.id);
  const o4 = await placeOrder(srv.base, c.slug, tea.id);
  const pay = (o, body) => api(srv.base, 'POST', `/orders/${o.id}/payment`, { token: tok, body });
  assert.equal((await pay(o1, { payment_mode: 'cash', cash_received: 200 })).status, 200);
  assert.equal((await pay(o2, { payment_mode: 'upi' })).status, 200);
  assert.equal((await pay(o3, { payment_mode: 'split', payment_splits: [{ amount: 40, mode: 'cash' }, { amount: 60, mode: 'upi' }] })).status, 200);
  await srv.db.query(`UPDATE orders SET status = 'cancelled', cancellation_reason = 'Customer left' WHERE id = $1`, [o4.id]);

  const r = await api(srv.base, 'GET', '/orders/day-summary', { token: tok });
  assert.equal(r.status, 200);
  const s = r.body.summary;
  assert.equal(s.orders, 3);
  // final amounts include any platform charge — read them back
  const f = async (o) => parseFloat((await srv.db.query('SELECT final_amount FROM orders WHERE id = $1', [o.id])).rows[0].final_amount);
  const [f1, f2, f3] = [await f(o1), await f(o2), await f(o3)];
  const r2 = (v) => Math.round(v * 100) / 100;
  assert.equal(s.sales, r2(f1 + f2 + f3));
  assert.equal(s.collected, r2(f1 + f2 + f3));
  assert.equal(s.by_mode.cash, r2(f1 + 40));
  assert.equal(s.by_mode.upi, r2(f2 + 60));
  assert.equal(s.cancelled, 1);
  assert.equal(s.cancel_reasons[0].reason, 'Customer left');
  assert.deepEqual(s.top_items[0], { name: 'Tea', qty: 4 });
  assert.equal((await api(srv.base, 'GET', '/orders/day-summary', { token: cashier })).status, 403);
});

test('Google review link: only Google URLs, owner sees it', async () => {
  const set = (url) => api(srv.base, 'PATCH', '/cafes/review-link', { token: owner, body: { google_review_url: url } });
  assert.equal((await set('https://evil.example.com/review')).status, 400);
  assert.equal((await set('javascript:alert(1)')).status, 400);
  assert.equal((await set('https://g.page/r/abc123/review')).status, 200);
  assert.equal((await api(srv.base, 'GET', '/auth/me', { token: owner })).body.cafe.google_review_url, 'https://g.page/r/abc123/review');
  assert.equal((await api(srv.base, 'PATCH', '/cafes/review-link', { token: waiter, body: { google_review_url: '' } })).status, 403);
  assert.equal((await set('')).body.google_review_url, null);
});

test('demo works when every dish comes in sizes (Half/Full)', async () => {
  const c = await createCafe(srv.db);
  const tok = (await login(srv.base, c.email)).token;
  const rice = await createMenuItem(srv.db, c.id, 'Schezwan Rice', 150);
  await srv.db.query(`INSERT INTO item_variants (item_id, name, price) VALUES ($1, 'Half', 90), ($1, 'Full', 150)`, [rice.id]);
  const t = await api(srv.base, 'POST', '/orders/demo/tick', { token: tok });
  assert.equal(t.status, 201, JSON.stringify(t.body));
  const { rows } = await srv.db.query(
    `SELECT oi.variant_name FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.cafe_id = $1`, [c.id]);
  assert.ok(rows.length >= 1);
  assert.ok(rows.every((r) => ['Half', 'Full'].includes(r.variant_name)));
});

test('demo orders get their own tokens (901, 902…) and leave real ones alone', async () => {
  const c = await createCafe(srv.db);
  const tok = (await login(srv.base, c.email)).token;
  const dish = await createMenuItem(srv.db, c.id, 'Vada Pav', 30);
  const t = await api(srv.base, 'POST', '/orders/demo/tick', { token: tok });
  assert.equal(t.status, 201, JSON.stringify(t.body));
  await srv.db.query('UPDATE cafes SET demo_last_at = NULL WHERE id = $1', [c.id]);
  await api(srv.base, 'POST', '/orders/demo/tick', { token: tok });
  const { rows: demo } = await srv.db.query(
    `SELECT daily_order_number AS n FROM orders WHERE cafe_id = $1 AND source = 'demo' ORDER BY n`, [c.id]);
  assert.deepEqual(demo.map((r) => r.n), [901, 902]);
  const real = await placeOrder(srv.base, c.slug, dish.id);
  const { rows: [o] } = await srv.db.query('SELECT daily_order_number AS n FROM orders WHERE id = $1', [real.id]);
  assert.equal(o.n, 1);                                            // first real order of the day is still #1
});
