// Call waiter / request bill: only the order's customer can ring, repeats
// don't spam staff, only floor staff see and acknowledge requests.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, createCafe, createStaff, createMenuItem, login, placeOrder } = require('./helpers');

let srv, cafe, item, waiter, kitchen;
before(async () => {
  srv = await startServer();
  cafe = await createCafe(srv.db);
  item = await createMenuItem(srv.db, cafe.id);
  waiter = (await login(srv.base, (await createStaff(srv.db, cafe.id, 'waiter')).email)).token;
  kitchen = (await login(srv.base, (await createStaff(srv.db, cafe.id, 'kitchen')).email)).token;
});
after(async () => { await srv.stop(); });

const ring = (order, type, token = order.customer_token) =>
  api(srv.base, 'POST', `/orders/cafe/${cafe.slug}/orders/${order.id}/service-request`, {
    headers: token ? { 'x-order-token': token } : {}, body: { type },
  });

test('only the customer who placed the order can call a waiter', async () => {
  const order = await placeOrder(srv.base, cafe.slug, item.id);
  assert.equal((await ring(order, 'waiter', null)).status, 404);
  assert.equal((await ring(order, 'waiter', 'deadbeef')).status, 404);
  const r = await ring(order, 'waiter');
  assert.equal(r.status, 201);
  assert.equal(r.body.request.status, 'open');
  assert.equal(r.body.request.table_number, '3');
});

test('repeat taps do not create new requests; staff see and acknowledge', async () => {
  const order = await placeOrder(srv.base, cafe.slug, item.id);
  const first = await ring(order, 'bill');
  const again = await ring(order, 'bill');
  assert.equal(again.status, 200);
  assert.equal(again.body.request.id, first.body.request.id);

  assert.equal((await api(srv.base, 'GET', '/orders/service-requests', { token: kitchen })).status, 403);
  const list = await api(srv.base, 'GET', '/orders/service-requests', { token: waiter });
  assert.ok(list.body.requests.some((r) => r.id === first.body.request.id));

  const ack = await api(srv.base, 'PATCH', `/orders/service-requests/${first.body.request.id}/ack`, { token: waiter });
  assert.equal(ack.body.request.status, 'acknowledged');
  assert.equal((await api(srv.base, 'PATCH', `/orders/service-requests/${first.body.request.id}/ack`, { token: waiter })).status, 404);
  // Within the cooldown, asking again returns the handled request instead of re-alerting
  assert.equal((await ring(order, 'bill')).body.request.status, 'acknowledged');
});

test('closed and non-dine-in orders cannot ring', async () => {
  const takeaway = await placeOrder(srv.base, cafe.slug, item.id, { order_type: 'takeaway', table_number: undefined });
  assert.equal((await ring(takeaway, 'waiter')).status, 400);
  const paid = await placeOrder(srv.base, cafe.slug, item.id);
  await srv.db.query(`UPDATE orders SET status = 'paid' WHERE id = $1`, [paid.id]);
  assert.equal((await ring(paid, 'waiter')).status, 400);
});

// ─── "I've paid by UPI" claims ─────────────────────────────────
const claim = (order, utr, token = order.customer_token) =>
  api(srv.base, 'POST', `/orders/cafe/${cafe.slug}/orders/${order.id}/paid-claim`, {
    headers: token ? { 'x-order-token': token } : {}, body: { utr },
  });

test('UPI paid claim: needs the order secret and a 12-digit UTR; amount comes from the server', async () => {
  const order = await placeOrder(srv.base, cafe.slug, item.id);
  assert.equal((await claim(order, '123456789012', null)).status, 404);
  assert.equal((await claim(order, '12345')).status, 400);
  assert.equal((await claim(order, 'abcdefghijkl')).status, 400);
  const r = await claim(order, '1234 5678 9012');
  assert.equal(r.status, 201);
  assert.equal(r.body.request.type, 'paid');
  assert.equal(r.body.request.utr, '123456789012');
  const { rows: [o] } = await srv.db.query('SELECT final_amount, total_amount, amount_paid, payment_mode FROM orders WHERE id = $1', [order.id]);
  assert.equal(r.body.request.amount, parseFloat(o.final_amount || o.total_amount));
  // A claim alone never marks anything paid
  assert.equal(parseFloat(o.amount_paid), 0);
  // Repeat (e.g. typo fixed) updates the same claim
  const again = await claim(order, '123456789099');
  assert.equal(again.status, 200);
  assert.equal(again.body.request.id, r.body.request.id);
  assert.equal(again.body.request.utr, '123456789099');
  // Generic "On my way" can't swallow a payment claim
  assert.equal((await api(srv.base, 'PATCH', `/orders/service-requests/${r.body.request.id}/ack`, { token: waiter })).status, 404);
});

test('UPI paid claim: cashier confirms once (double taps safe), order is paid by UPI', async () => {
  const cashier = (await login(srv.base, (await createStaff(srv.db, cafe.id, 'cashier')).email)).token;
  const order = await placeOrder(srv.base, cafe.slug, item.id);
  const r = await claim(order, '555566667777');
  const list = await api(srv.base, 'GET', '/orders/service-requests', { token: cashier });
  const listed = list.body.requests.find((x) => x.id === r.body.request.id);
  assert.equal(listed.utr, '555566667777');
  assert.ok(listed.daily_order_number);

  // Waiters can't settle money
  assert.equal((await api(srv.base, 'POST', `/orders/service-requests/${r.body.request.id}/confirm-payment`, { token: waiter, body: { received: true } })).status, 403);

  const [a, b] = await Promise.all([
    api(srv.base, 'POST', `/orders/service-requests/${r.body.request.id}/confirm-payment`, { token: cashier, body: { received: true } }),
    api(srv.base, 'POST', `/orders/service-requests/${r.body.request.id}/confirm-payment`, { token: cashier, body: { received: true } }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  const { rows: [o] } = await srv.db.query('SELECT amount_paid, final_amount, total_amount, payment_mode FROM orders WHERE id = $1', [order.id]);
  assert.equal(o.payment_mode, 'upi');
  assert.equal(parseFloat(o.amount_paid), parseFloat(o.final_amount || o.total_amount));
  // Paid now — no more claims; the same UTR can't be reused on another order
  assert.equal((await claim(order, '555566667777')).status, 409);
  const other = await placeOrder(srv.base, cafe.slug, item.id);
  assert.equal((await claim(other, '555566667777')).status, 409);
});

test('UPI paid claim: "Not received" closes it and leaves the order unpaid', async () => {
  const cashier = (await login(srv.base, (await createStaff(srv.db, cafe.id, 'cashier')).email)).token;
  const order = await placeOrder(srv.base, cafe.slug, item.id);
  const r = await claim(order, '999988887777');
  const no = await api(srv.base, 'POST', `/orders/service-requests/${r.body.request.id}/confirm-payment`, { token: cashier, body: { received: false } });
  assert.equal(no.status, 200);
  assert.equal(no.body.request.resolution, 'not_received');
  const { rows: [o] } = await srv.db.query('SELECT amount_paid FROM orders WHERE id = $1', [order.id]);
  assert.equal(parseFloat(o.amount_paid), 0);
  // The customer can try again with the right reference
  assert.equal((await claim(order, '999988887770')).status, 201);
});

test('answering a table call clears its bell alert', async () => {
  const order = await placeOrder(srv.base, cafe.slug, item.id);
  const r = await ring(order, 'waiter');
  // the alert is written right after the reply: wait for it
  let n;
  for (let i = 0; i < 20; i += 1) {
    n = (await srv.db.query(`SELECT is_read FROM notifications WHERE cafe_id = $1 AND ref_id = $2 AND type = 'service_waiter'`, [cafe.id, String(order.id)])).rows;
    if (n.length) break;
    await new Promise((res) => setTimeout(res, 50));
  }
  assert.deepEqual(n.map((x) => x.is_read), [false]);
  await api(srv.base, 'PATCH', `/orders/service-requests/${r.body.request.id}/ack`, { token: waiter });
  const after = (await srv.db.query(`SELECT is_read FROM notifications WHERE cafe_id = $1 AND ref_id = $2 AND type = 'service_waiter'`, [cafe.id, String(order.id)])).rows;
  assert.deepEqual(after.map((x) => x.is_read), [true], 'bell alert cleared');
});
