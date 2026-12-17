// Takeaway advance: with a UPI ID set, takeaway needs 50% or full payment to
// the café's own UPI before the kitchen sees the order. The cashier confirms
// the UPI reference; unpaid orders are cancelled and their stock comes back.
// Plus: rewards DineVerse owes a café come off its next subscription.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startServer, api, createCafe, createMenuItem, login, sleep, RZP_SECRET } = require('./helpers');

let srv, cafe, item, owner;
before(async () => {
  srv = await startServer({ ADVANCE_SWEEP_MS: '400' });
  cafe = await createCafe(srv.db, { upi_id: 'bluecafe@okaxis' });
  item = await createMenuItem(srv.db, cafe.id, 'Thali', 200);
  owner = (await login(srv.base, cafe.email)).token;
});
after(async () => { await srv.stop(); });

const takeaway = (extra = {}) => api(srv.base, 'POST', `/orders/cafe/${cafe.slug}/orders`, {
  body: { customer_name: 'Ravi', customer_phone: '+91 9800011111', order_type: 'takeaway', items: [{ menu_item_id: item.id, quantity: 1 }], ...extra },
});
const openIds = async () => (await api(srv.base, 'GET', '/orders?scope=open', { token: owner })).body.orders.map((o) => o.id);
const kitchenIds = async () => (await api(srv.base, 'GET', '/orders/kitchen', { token: owner })).body.orders.map((o) => o.id);
const claim = (o, utr) => api(srv.base, 'POST', `/orders/cafe/${cafe.slug}/orders/${o.id}/paid-claim`, {
  headers: { 'x-order-token': o.customer_token }, body: { utr },
});
const confirm = (rid, received) => api(srv.base, 'POST', `/orders/service-requests/${rid}/confirm-payment`, { token: owner, body: { received } });

test('takeaway needs an advance: 50% goes to the café UPI first, then the kitchen gets the order', async () => {
  const none = await takeaway();
  assert.equal(none.status, 400);
  assert.match(none.body.message, /advance/i);

  const r = await takeaway({ advance_pct: 50 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const o = r.body.order;
  assert.equal(o.final_amount, '208.00');      // ₹200 + ₹8 app fee
  assert.equal(o.advance_status, 'due');
  assert.equal(Number(o.advance_amount), 104);
  // Not an order for the café yet
  assert.ok(!(await openIds()).includes(o.id));
  assert.ok(!(await kitchenIds()).includes(o.id));

  const c = await claim(o, '412345678901');
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.equal(c.body.request.amount, 104);
  assert.equal(c.body.request.is_advance, true);
  const list = await api(srv.base, 'GET', '/orders/service-requests', { token: owner });
  assert.ok(list.body.requests.some((q) => q.id === c.body.request.id && q.is_advance));

  const ok = await confirm(c.body.request.id, true);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const { rows: [row] } = await srv.db.query(
    'SELECT advance_status, advance_utr, amount_paid::float AS paid, payment_mode, status FROM orders WHERE id = $1', [o.id]);
  assert.equal(row.advance_status, 'paid');
  assert.equal(row.advance_utr, '412345678901');
  assert.equal(row.paid, 104);                 // ₹104 still due at pickup
  assert.equal(row.status, 'pending');
  assert.ok((await openIds()).includes(o.id));
  assert.ok((await kitchenIds()).includes(o.id));
});

test('full advance marks the order paid by UPI; the app fee is due from the café as usual', async () => {
  const o = (await takeaway({ advance_pct: 100 })).body.order;
  assert.equal(Number(o.advance_amount), 208);
  const c = await claim(o, '412345678902');
  assert.equal(c.body.request.amount, 208);
  assert.equal((await confirm(c.body.request.id, true)).status, 200);
  const { rows: [row] } = await srv.db.query(
    `SELECT amount_paid::float AS paid, payment_mode, commission_amount::float AS fee, commission_status
       FROM orders WHERE id = $1`, [o.id]);
  assert.deepEqual(row, { paid: 208, payment_mode: 'upi', fee: 8, commission_status: 'cash_due' });
});

test('"not received" keeps the order waiting; with no payment it is cancelled and stock returns', async () => {
  await srv.db.query('UPDATE menu_items SET track_stock = true, stock_quantity = 5 WHERE id = $1', [item.id]);
  const o = (await takeaway({ advance_pct: 50 })).body.order;
  const c = await claim(o, '412345678903');
  assert.equal((await confirm(c.body.request.id, false)).status, 200);
  let { rows: [row] } = await srv.db.query('SELECT advance_status, status FROM orders WHERE id = $1', [o.id]);
  assert.deepEqual(row, { advance_status: 'due', status: 'pending' });
  assert.equal((await srv.db.query('SELECT stock_quantity FROM menu_items WHERE id = $1', [item.id])).rows[0].stock_quantity, 4);

  // 20 minutes later with no payment: cancelled, the dish is back
  await srv.db.query(`UPDATE orders SET created_at = NOW() - INTERVAL '25 minutes' WHERE id = $1`, [o.id]);
  await sleep(1200);
  ({ rows: [row] } = await srv.db.query('SELECT advance_status, status, cancellation_reason FROM orders WHERE id = $1', [o.id]));
  assert.equal(row.status, 'cancelled');
  assert.match(row.cancellation_reason, /Advance not paid/);
  assert.equal((await srv.db.query('SELECT stock_quantity FROM menu_items WHERE id = $1', [item.id])).rows[0].stock_quantity, 5);
  await srv.db.query('UPDATE menu_items SET track_stock = false, stock_quantity = NULL WHERE id = $1', [item.id]);
});

test('dine-in and cafés without a UPI ID need no advance', async () => {
  const dine = await api(srv.base, 'POST', `/orders/cafe/${cafe.slug}/orders`, {
    body: { customer_name: 'Ravi', table_number: '4', items: [{ menu_item_id: item.id, quantity: 1 }] },
  });
  assert.equal(dine.status, 201);
  assert.equal(dine.body.order.advance_status, null);
  const noUpi = await createCafe(srv.db);
  const dish = await createMenuItem(srv.db, noUpi.id, 'Tea', 50);
  const t = await api(srv.base, 'POST', `/orders/cafe/${noUpi.slug}/orders`, {
    body: { customer_name: 'Ravi', order_type: 'takeaway', items: [{ menu_item_id: dish.id, quantity: 1 }] },
  });
  assert.equal(t.status, 201);
  assert.equal(t.body.order.advance_status, null);
});

test('rewards DineVerse owes a café come off its next plan, and those orders are settled', async () => {
  const c2 = await createCafe(srv.db);
  const token = (await login(srv.base, c2.email)).token;
  // Two paid dine-in orders where DineVerse gave ₹15 + ₹30 rewards (no fees)
  await srv.db.query(
    `INSERT INTO orders (cafe_id, customer_name, table_number, order_type, total_amount, final_amount, status,
                         platform_discount_amount, commission_amount, commission_status, paid_at)
     VALUES ($1, 'A', '1', 'dine-in', 200, 185, 'paid', 15, 0, 'cash_due', NOW() - INTERVAL '1 hour'),
            ($1, 'B', '2', 'dine-in', 300, 270, 'paid', 30, 0, 'cash_due', NOW() - INTERVAL '1 hour')`, [c2.id]);

  const plans = await api(srv.base, 'GET', '/payments/plans', { token });
  assert.equal(plans.body.dineverse_credit_rupees, 45);
  assert.equal(plans.body.plans.find((p) => p.key === 'basic_1month').credit_rupees, 45);

  const created = await api(srv.base, 'POST', '/payments/create-order', { token, body: { plan_key: 'basic_1month' } });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.amount, 49900 - 4500); // ₹499 − ₹45
  assert.equal(created.body.credit, 45);

  const rzpOrder = created.body.order_id;
  const pay = rzpOrder.replace('order_', 'pay_');
  const sig = crypto.createHmac('sha256', RZP_SECRET).update(`${rzpOrder}|${pay}`).digest('hex');
  const v = await api(srv.base, 'POST', '/payments/verify', {
    token, body: { razorpay_order_id: rzpOrder, razorpay_payment_id: pay, razorpay_signature: sig },
  });
  assert.equal(v.status, 200, JSON.stringify(v.body));

  const { rows } = await srv.db.query('SELECT DISTINCT commission_status FROM orders WHERE cafe_id = $1', [c2.id]);
  assert.deepEqual(rows, [{ commission_status: 'collected' }]);
  const { rows: [st] } = await srv.db.query(
    'SELECT net_amount::float AS net, method, orders_count FROM commission_settlements WHERE cafe_id = $1', [c2.id]);
  assert.deepEqual(st, { net: -45, method: 'subscription_credit', orders_count: 2 });
  const after = await api(srv.base, 'GET', '/payments/plans', { token });
  assert.equal(after.body.dineverse_credit_rupees, 0);
});
