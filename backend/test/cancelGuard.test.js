// Protection against hiding sales by cancelling them: a reason is always
// needed, once food is served or money taken only the manager/owner can void,
// stepping back from Served does not get around it, DineVerse's fee stays owed
// on a cancel after serving, every cancel records who did it, and the admin
// sees cancellations per café.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, createCafe, createMenuItem, createStaff, login, placeOrder, adminToken } = require('./helpers');

let srv, cafe, item, owner, cashier, manager, kitchen;
const as = (token) => (m, p, body) => api(srv.base, m, p, { token, body });
const row = async (id) => (await srv.db.query(
  'SELECT status, commission_amount::float AS fee, commission_status, cancelled_by, cancel_after_served FROM orders WHERE id = $1', [id])).rows[0];

async function orderAt(status, fee = 8) {
  const o = await placeOrder(srv.base, cafe.slug, item.id);
  await srv.db.query('UPDATE orders SET platform_fee = $2 WHERE id = $1', [o.id, fee]);
  for (const st of ['confirmed', 'preparing', 'ready', 'served']) {
    if (['confirmed', 'preparing', 'ready', 'served'].indexOf(st) > ['confirmed', 'preparing', 'ready', 'served'].indexOf(status)) break;
    const r = await as(owner)('PATCH', `/orders/${o.id}/status`, { status: st });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  return o;
}

before(async () => {
  srv = await startServer();
  cafe = await createCafe(srv.db);
  item = await createMenuItem(srv.db, cafe.id, 'Thali', 200);
  owner = (await login(srv.base, cafe.email)).token;
  for (const role of ['cashier', 'manager', 'kitchen']) {
    const s = await createStaff(srv.db, cafe.id, role);
    const t = (await login(srv.base, s.email)).token;
    if (role === 'cashier') cashier = t; else if (role === 'manager') manager = t; else kitchen = t;
  }
});
after(async () => { await srv.stop(); });

test('a cancel needs a reason', async () => {
  const o = await orderAt('confirmed');
  const r = await as(owner)('PATCH', `/orders/${o.id}/status`, { status: 'cancelled' });
  assert.equal(r.status, 400);
  assert.match(r.body.message, /reason/);
  assert.equal((await row(o.id)).status, 'confirmed');
});

test('before serving the cashier can cancel; no fee, and who did it is recorded', async () => {
  const o = await orderAt('preparing');
  const r = await as(cashier)('PATCH', `/orders/${o.id}/status`, { status: 'cancelled', cancellation_reason: 'Customer left' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const x = await row(o.id);
  assert.equal(x.fee, 0);
  assert.equal(x.cancel_after_served, false);
  assert.equal(x.cancelled_by, 'cashier (cashier)');
  const ev = (await as(owner)('GET', `/orders/${o.id}/events`)).body.events;
  const last = ev[ev.length - 1];
  assert.equal(last.to_status, 'cancelled');
  assert.equal(last.actor_name, 'cashier (cashier)');
  assert.equal(last.note, 'Customer left');
});

test('after serving the cashier cannot cancel, even by stepping the order back', async () => {
  const o = await orderAt('served');
  let r = await as(cashier)('PATCH', `/orders/${o.id}/status`, { status: 'cancelled', cancellation_reason: 'x' });
  assert.equal(r.status, 403);                                   // refused outright
  assert.equal((await as(owner)('PATCH', `/orders/${o.id}/status`, { status: 'ready' })).status, 200);
  assert.equal((await as(owner)('PATCH', `/orders/${o.id}/status`, { status: 'preparing' })).status, 200);
  r = await as(cashier)('PATCH', `/orders/${o.id}/status`, { status: 'cancelled', cancellation_reason: 'Complaint' });
  assert.equal(r.status, 403);
  assert.match(r.body.message, /already served/);
  assert.equal((await row(o.id)).status, 'preparing');
});

test('the manager can cancel after serving, but DineVerse\'s fee stays owed and shows in the balance', async () => {
  const o = await orderAt('served', 12);
  await as(owner)('PATCH', `/orders/${o.id}/status`, { status: 'ready' });
  await as(owner)('PATCH', `/orders/${o.id}/status`, { status: 'preparing' });
  const r = await as(manager)('PATCH', `/orders/${o.id}/status`, { status: 'cancelled', cancellation_reason: 'Complaint' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const x = await row(o.id);
  assert.equal(x.cancel_after_served, true);
  assert.equal(x.fee, 12);
  assert.equal(x.commission_status, 'cash_due');
  assert.equal(x.cancelled_by, 'manager (manager)');
  const bal = (await as(owner)('GET', '/payments/commission')).body.balance;
  assert.ok(bal.fees_held >= 12, JSON.stringify(bal));
});

test('money taken: only the manager or owner can cancel', async () => {
  const o = await orderAt('confirmed');
  await srv.db.query('UPDATE orders SET amount_paid = 50 WHERE id = $1', [o.id]);
  const r = await as(cashier)('PATCH', `/orders/${o.id}/status`, { status: 'cancelled', cancellation_reason: 'x' });
  assert.equal(r.status, 403);
  assert.match(r.body.message, /Money was already taken/);
  assert.equal((await as(owner)('PATCH', `/orders/${o.id}/status`, { status: 'cancelled', cancellation_reason: 'Refunded' })).status, 200);
});

test('a served dish can only be taken off the bill by the manager or owner; every dish cancel is logged', async () => {
  const o = await orderAt('preparing');
  const [{ id: line }] = (await srv.db.query('SELECT id FROM order_items WHERE order_id = $1', [o.id])).rows;
  await srv.db.query("UPDATE order_items SET item_status = 'served', served_at = NOW() WHERE id = $1", [line]);
  let r = await as(kitchen)('PATCH', `/orders/${o.id}/items/${line}/cancel`, { reason: 'Burnt' });
  assert.equal(r.status, 403);
  r = await as(cashier)('PATCH', `/orders/${o.id}/items/${line}/cancel`, { reason: 'Burnt' });
  assert.equal(r.status, 403);

  const o2 = await placeOrder(srv.base, cafe.slug, item.id, { items: [{ menu_item_id: item.id, quantity: 1 }, { menu_item_id: item.id, quantity: 2, notes: 'second line' }] });
  const [{ id: line2 }] = (await srv.db.query('SELECT id FROM order_items WHERE order_id = $1 ORDER BY quantity LIMIT 1', [o2.id])).rows;
  r = await as(kitchen)('PATCH', `/orders/${o2.id}/items/${line2}/cancel`, { reason: 'Out of paneer' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const { rows: [it] } = await srv.db.query('SELECT cancelled_by FROM order_items WHERE id = $1', [line2]);
  assert.equal(it.cancelled_by, 'kitchen (kitchen)');
  const ev = (await as(owner)('GET', `/orders/${o2.id}/events`)).body.events;
  assert.ok(ev.some((e) => /Dish cancelled: 1 x Thali: Out of paneer/.test(e.note || '') && e.actor_name === 'kitchen (kitchen)'), JSON.stringify(ev));
});

test('the activity log is for the till, not the kitchen', async () => {
  const o = await orderAt('confirmed');
  assert.equal((await as(kitchen)('GET', `/orders/${o.id}/events`)).status, 403);
});

test('admin sees cancellations per café, with the after-serving ones flagged', async () => {
  const r = await api(srv.base, 'GET', '/admin/cancellations?days=7', { token: adminToken() });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const c = r.body.cafes.find((x) => x.id === cafe.id);
  assert.equal(c.cancelled, 3, JSON.stringify(c));                // cashier, manager, owner
  assert.equal(c.cancelled_after_served, 1);
  assert.equal(c.fee_kept, 12);
  assert.equal(c.flag, true);
  assert.ok(c.by_person.some((p) => p.name === 'manager (manager)'));
  assert.ok(c.items_cancelled >= 1);
  assert.equal((await api(srv.base, 'GET', '/admin/cancellations', { token: owner })).status, 403);   // owners can't see it
});
