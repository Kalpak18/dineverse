// A sale billed while the counter was offline lands on the server with the
// bill number that was printed and the time it really happened, so reports
// put it on the right day even when it syncs hours later.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, createCafe, createMenuItem, login } = require('./helpers');

let srv, cafe, item, token;
const call = (m, p, body) => api(srv.base, m, p, { token, body });
const ago = (h) => new Date(Date.now() - h * 3600 * 1000).toISOString();
const row = async (id) => (await srv.db.query(
  'SELECT offline_ref, offline_at, created_at, paid_at, status FROM orders WHERE id = $1', [id])).rows[0];
const close = (a, b) => Math.abs(new Date(a).getTime() - new Date(b).getTime()) < 2000;

before(async () => {
  srv = await startServer();
  cafe = await createCafe(srv.db);
  item = await createMenuItem(srv.db, cafe.id, 'Thali', 200);
  token = (await login(srv.base, cafe.email)).token;
});
after(async () => { await srv.stop(); });

test('an offline order keeps its printed number and real time; its payment keeps the time it was paid', async () => {
  const soldAt = ago(5);
  const paidAt = ago(4);
  const r = await call('POST', '/orders/staff', {
    order_type: 'takeaway', items: [{ menu_item_id: item.id, quantity: 1 }],
    offline: true, offline_ref: 'OFF-K7-3', offline_at: soldAt, client_order_id: 'off-abc-3',
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  let o = await row(r.body.order.id);
  assert.equal(o.offline_ref, 'OFF-K7-3');
  assert.ok(close(o.created_at, soldAt), `${o.created_at} vs ${soldAt}`);
  assert.ok(close(o.offline_at, soldAt));

  const p = await call('POST', `/orders/${r.body.order.id}/payment`, { payment_mode: 'cash', close: true, offline: true, paid_at: paidAt });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  o = await row(r.body.order.id);
  assert.equal(o.status, 'paid');
  assert.ok(close(o.paid_at, paidAt), `${o.paid_at} vs ${paidAt}`);

  // A resend (the sync retried) returns the same order, no duplicate
  const again = await call('POST', '/orders/staff', {
    order_type: 'takeaway', items: [{ menu_item_id: item.id, quantity: 1 }],
    offline: true, offline_ref: 'OFF-K7-3', offline_at: soldAt, client_order_id: 'off-abc-3',
  });
  assert.equal(again.body.order.id, r.body.order.id);
});

test('a round added offline keeps its own time and number too', async () => {
  const base = (await call('POST', '/orders/staff', { order_type: 'takeaway', items: [{ menu_item_id: item.id, quantity: 1 }] })).body.order;
  const at = ago(1);
  const r = await call('POST', `/orders/${base.id}/add-items`, {
    items: [{ menu_item_id: item.id, quantity: 1 }], offline: true, offline_ref: 'OFF-K7-4', offline_at: at,
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const o = await row(r.body.order.id);
  assert.equal(o.offline_ref, 'OFF-K7-4');
  assert.ok(close(o.created_at, at));
});

test('times that make no sense are ignored, and only offline sales carry them', async () => {
  const future = new Date(Date.now() + 3600 * 1000).toISOString();
  const tooOld = ago(24 * 10);
  for (const [extra, label] of [
    [{ offline: true, offline_ref: 'OFF-K7-5', offline_at: future }, 'future'],
    [{ offline: true, offline_ref: 'OFF-K7-6', offline_at: tooOld }, 'ten days back'],
    [{ offline_ref: 'OFF-K7-7', offline_at: ago(2) }, 'not offline'],
  ]) {
    const r = await call('POST', '/orders/staff', { order_type: 'takeaway', items: [{ menu_item_id: item.id, quantity: 1 }], ...extra });
    assert.equal(r.status, 201, label);
    const o = await row(r.body.order.id);
    assert.ok(close(o.created_at, new Date().toISOString()) || Date.now() - new Date(o.created_at) < 10000, label);
    if (!extra.offline) assert.equal(o.offline_ref, null, label);
  }
  // An online payment ignores a paid_at it sends
  const o = (await call('POST', '/orders/staff', { order_type: 'takeaway', items: [{ menu_item_id: item.id, quantity: 1 }] })).body.order;
  await call('POST', `/orders/${o.id}/payment`, { payment_mode: 'upi', close: true, paid_at: ago(6) });
  assert.ok(Date.now() - new Date((await row(o.id)).paid_at) < 10000);
});
