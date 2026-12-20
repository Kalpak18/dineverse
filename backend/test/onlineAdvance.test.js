// Takeaway through Razorpay: the order reaches the café only when the advance
// payment succeeds; Route pays the café its share minus DineVerse's fee; the
// rest is collected at pickup and the café owes DineVerse nothing more.
// Plus public reviews: only from the person who placed a paid order.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const {
  startServer, api, createCafe, createMenuItem, login, payOrder, sleep, setOnlinePayments,
} = require('./helpers');

let srv, cafe, item, owner;
before(async () => {
  srv = await startServer();
  await setOnlinePayments(srv.base, true);
  cafe = await createCafe(srv.db, { razorpay_account_id: 'acc_cafe1', razorpay_route_enabled: true, upi_id: 'cafe@okaxis' });
  item = await createMenuItem(srv.db, cafe.id, 'Thali', 200);
  owner = (await login(srv.base, cafe.email)).token;
});
after(async () => { await srv.stop(); });

const takeaway = (pct) => api(srv.base, 'POST', `/orders/cafe/${cafe.slug}/orders`, {
  body: { customer_name: 'Ravi Kumar', customer_phone: '+91 9800011111', order_type: 'takeaway',
    items: [{ menu_item_id: item.id, quantity: 1 }], advance_pct: pct },
});
const openIds = async () => (await api(srv.base, 'GET', '/orders?scope=open', { token: owner })).body.orders.map((o) => o.id);
const row = async (id) => (await srv.db.query(
  `SELECT advance_status, advance_mode, amount_paid::float AS paid, fee_online::float AS fee_online,
          payment_verified, commission_amount::float AS fee, commission_status, status
     FROM orders WHERE id = $1`, [id])).rows[0];

test('half advance by Razorpay: hidden until paid, café gets its share minus the ₹8 fee, rest at pickup', async () => {
  const r = await takeaway(50);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const o = r.body.order;
  assert.equal(o.advance_mode, 'online');
  assert.equal(Number(o.advance_amount), 104);
  assert.ok(!(await openIds()).includes(o.id));
  // No UPI claim for an online advance
  const claim = await api(srv.base, 'POST', `/orders/cafe/${cafe.slug}/orders/${o.id}/paid-claim`, {
    headers: { 'x-order-token': o.customer_token }, body: { utr: '412345678901' } });
  assert.equal(claim.status, 400);

  const v = await payOrder(srv.base, cafe.slug, o);
  assert.equal(v.status, 200, JSON.stringify(v.body));
  const created = srv.rzpCalls().filter((c) => c.call === 'orders.create').at(-1);
  assert.equal(created.notes.order_id, o.id);
  assert.equal(created.transfers, 1);

  let x = await row(o.id);
  assert.deepEqual(x, { advance_status: 'paid', advance_mode: 'online', paid: 104, fee_online: 8,
    payment_verified: false, fee: 0, commission_status: 'pending', status: 'pending' });
  assert.ok((await openIds()).includes(o.id));
  // A second online payment before pickup is refused (rest is paid at the counter)
  const again = await api(srv.base, 'POST', `/orders/cafe/${cafe.slug}/orders/${o.id}/pay`, { headers: { 'x-order-token': o.customer_token } });
  assert.equal(again.status, 409);

  // Rest (₹104) in cash at pickup: DineVerse's fee was already taken online
  for (const status of ['confirmed', 'preparing', 'ready']) {
    assert.equal((await api(srv.base, 'PATCH', `/orders/${o.id}/status`, { token: owner, body: { status } })).status, 200);
  }
  const pay = await api(srv.base, 'POST', `/orders/${o.id}/payment`, { token: owner, body: { payment_mode: 'cash' } });
  assert.equal(pay.status, 200, JSON.stringify(pay.body));
  x = await row(o.id);
  assert.equal(x.paid, 208);
  assert.equal(x.fee, 0);
  assert.equal(x.commission_status, 'auto_deducted');

});

test('full advance by Razorpay = paid; cancelling refunds what was paid online', async () => {
  const o = (await takeaway(100)).body.order;
  assert.equal((await payOrder(srv.base, cafe.slug, o)).status, 200);
  let x = await row(o.id);
  assert.equal(x.paid, 208);
  assert.equal(x.payment_verified, true);
  assert.equal(x.fee, 0);                       // the ₹8 went to DineVerse in the split
  assert.equal(x.commission_status, 'auto_deducted');

  const before = srv.rzpCalls().filter((c) => c.call === 'payments.refund').length;
  assert.equal((await api(srv.base, 'PATCH', `/orders/${o.id}/status`, { token: owner, body: { status: 'cancelled', cancellation_reason: 'Customer left' } })).status, 200);
  await sleep(400);
  const refunds = srv.rzpCalls().filter((c) => c.call === 'payments.refund').slice(before);
  assert.equal(refunds.length, 1);
  assert.equal(refunds[0].amount, 20800);
});

test('reviews: only the customer of a paid order; public list with summary; café can reply', async () => {
  const placed = (await takeaway(100)).body.order;
  const rate = (headers) => api(srv.base, 'POST', `/ratings/cafe/${cafe.slug}/orders/${placed.id}/rate`,
    { headers, body: { rating: 4, comment: 'Great thali, quick pickup' } });
  assert.equal((await payOrder(srv.base, cafe.slug, placed)).status, 200);
  assert.equal((await rate({ 'x-order-token': placed.customer_token })).status, 404); // not paid/closed yet
  await api(srv.base, 'PATCH', `/orders/${placed.id}/status`, { token: owner, body: { status: 'paid' } });

  assert.equal((await rate({})).status, 404);                       // a stranger can't
  const ok = await rate({ 'x-order-token': placed.customer_token });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));

  const pub = await api(srv.base, 'GET', `/cafes/${cafe.slug}/reviews`);
  assert.equal(pub.status, 200);
  assert.equal(pub.body.summary.average, 4);
  assert.equal(pub.body.summary.total, 1);
  assert.equal(pub.body.summary.breakdown[4], 1);
  assert.equal(pub.body.reviews[0].name, 'Ravi K.');               // never the full name or phone
  assert.equal(pub.body.reviews[0].comment, 'Great thali, quick pickup');

  const reply = await api(srv.base, 'POST', `/ratings/${pub.body.reviews[0].id}/reply`, { token: owner, body: { reply: 'Thank you, Ravi!' } });
  assert.equal(reply.status, 200);
  const again = await api(srv.base, 'GET', `/cafes/${cafe.slug}/reviews`);
  assert.equal(again.body.reviews[0].reply, 'Thank you, Ravi!');

  // Café card facts in the listing
  await srv.db.query('UPDATE cafes SET latitude = 19.07, longitude = 72.87 WHERE id = $1', [cafe.id]);
  const near = await api(srv.base, 'GET', '/cafes/nearby?lat=19.07&lng=72.87');
  const card = near.body.cafes.find((c) => c.id === cafe.id);
  assert.equal(Number(card.avg_rating), 4);
  assert.equal(card.rating_count, 1);
  assert.equal(card.cost_for_two, 400);
  assert.ok(Array.isArray(card.cuisines));
});
