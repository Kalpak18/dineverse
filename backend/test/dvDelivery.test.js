// DineVerse delivery: a café uses its own riders or DineVerse riders, never
// both. DineVerse sets the price (₹15 up to 2 km + ₹5/km, ₹3 handling, ₹6
// platform), the customer pays the café's UPI in full first, the café owes the
// rider's part to DineVerse, and a signed-in customer's first DineVerse
// delivery has a free delivery fee.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, createCafe, createMenuItem, login, adminToken } = require('./helpers');

let srv, cafe, item, owner;
const CAFE = { lat: 19.4088, lng: 73.2614 };          // Vasind
const NEAR = { lat: 19.4178, lng: 73.2614 };          // ~1 km north
const FAR = { lat: 19.4448, lng: 73.2614 };           // ~4 km north

before(async () => {
  srv = await startServer();
  cafe = await createCafe(srv.db, { upi_id: 'vasindcafe@okaxis', phone: '9800000000' });
  await srv.db.query('UPDATE cafes SET latitude = $2, longitude = $3, delivery_radius_km = 10 WHERE id = $1', [cafe.id, CAFE.lat, CAFE.lng]);
  item = await createMenuItem(srv.db, cafe.id, 'Thali', 200);
  owner = (await login(srv.base, cafe.email)).token;
  // DineVerse income this month, so the offers pool can pay a free delivery
  await srv.db.query(
    `INSERT INTO payments (cafe_id, razorpay_order_id, amount_paise, plan_type, status)
     VALUES ($1, $2, 1130000, 'yearly', 'completed')`, [cafe.id, `order_dv_${Date.now()}`]);
});
after(async () => { await srv.stop(); });

const setMode = (body) => api(srv.base, 'PUT', '/delivery/mode', { token: owner, body });
const quote = (to, token) => api(srv.base, 'POST', `/orders/cafe/${cafe.slug}/delivery-quote`, {
  headers: token ? { 'x-customer-token': token } : {}, body: { delivery_lat: to.lat, delivery_lng: to.lng },
});
const deliver = (to, token, extra = {}) => api(srv.base, 'POST', `/orders/cafe/${cafe.slug}/orders`, {
  headers: token ? { 'x-customer-token': token } : {},
  body: {
    customer_name: 'Asha', customer_phone: '+91 9811111111', order_type: 'delivery', items: [{ menu_item_id: item.id, quantity: 1 }],
    delivery_address: '12 Station Road', delivery_phone: '9811111111', delivery_lat: to.lat, delivery_lng: to.lng, ...extra,
  },
});
async function approvedRider() {
  const { rows: [r] } = await srv.db.query(
    `INSERT INTO cafe_riders (name, phone, email, is_self_registered, registration_status, base_lat, base_lng, service_radius_km)
     VALUES ('Sameer', '9876500001', $1, true, 'active', $2, $3, 8) RETURNING id`,
    [`dv${Date.now()}@t.com`, CAFE.lat + 0.01, CAFE.lng]);
  return r.id;
}
let n = 0;
async function account() {
  n += 1;
  const addr = `dv${n}-${Date.now()}@t.com`;
  assert.equal((await api(srv.base, 'POST', '/customer-auth/signup-code', { body: { email: addr } })).status, 200);
  const { rows: [{ otp }] } = await srv.db.query('SELECT otp FROM otp_codes WHERE key = $1', [`customer_signup:${addr}`]);
  const r = await api(srv.base, 'POST', '/customer-auth/register', {
    body: { name: `C${n}`, email: addr, phone: `98111${String(10000 + n).slice(-5)}`, password: 'secret123', code: otp },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.token;
}

test('the switch: own riders or DineVerse riders, never both; DineVerse needs riders nearby', async () => {
  const self = await setMode({ delivery_enabled: true, delivery_mode: 'self' });
  assert.equal(self.status, 200, JSON.stringify(self.body));
  assert.equal(self.body.delivery_mode, 'self');

  // No approved DineVerse rider around Vasind yet
  const none = await setMode({ delivery_enabled: true, delivery_mode: 'dineverse' });
  assert.equal(none.status, 422);
  assert.match(none.body.message, /No DineVerse riders near you/);

  await approvedRider();
  const dv = await setMode({ delivery_enabled: true, delivery_mode: 'dineverse' });
  assert.equal(dv.status, 200, JSON.stringify(dv.body));
  assert.equal(dv.body.delivery_mode, 'dineverse');
  assert.equal(dv.body.delivery_enabled, true);
  assert.equal(dv.body.dineverse.riders_nearby, 1);
  assert.deepEqual(dv.body.dineverse.rates, { base_fee: 15, base_km: 2, per_km: 5, max_km: 7, handling: 3, platform: 6 });
  assert.equal(dv.body.dineverse.radius_km, 7);
  // One column, one value: DineVerse on means own riders off
  const { rows: [c] } = await srv.db.query('SELECT delivery_mode FROM cafes WHERE id = $1', [cafe.id]);
  assert.equal(c.delivery_mode, 'dineverse');
  assert.equal((await setMode({ delivery_enabled: true, delivery_mode: 'both' })).status, 400);
});

test('price: ₹15 up to 2 km + ₹5 per extra km, ₹3 handling, ₹6 platform; paid in full to the café first', async () => {
  const near = await quote(NEAR);
  assert.equal(near.status, 200, JSON.stringify(near.body));
  assert.equal(near.body.delivery_fee, 15);
  assert.equal(near.body.dineverse.handling_fee, 3);
  assert.equal(near.body.dineverse.platform_fee, 6);
  assert.equal(near.body.dineverse.fee_waived, 0);          // not signed in
  const far = await quote(FAR);
  assert.equal(far.body.delivery_fee, 25);                   // ~4 km: 15 + 2 × 5

  // Beyond DineVerse's 7 km even though the café set 10 km
  const tooFar = await quote({ lat: CAFE.lat + 0.08, lng: CAFE.lng });
  assert.equal(tooFar.status, 400);
  assert.match(tooFar.body.message, /within 7 km/);

  // The rider never carries cash: a full advance to the café's UPI
  const r = await deliver(FAR, null, { advance_pct: 50 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const o = r.body.order;
  assert.equal(Number(o.final_amount), 200 + 25 + 3 + 6);
  assert.equal(Number(o.advance_amount), 234);
  assert.equal(o.advance_status, 'due');
  const { rows: [row] } = await srv.db.query(
    `SELECT dv_delivery, handling_fee::float AS h, platform_fee::float AS p, rider_pay::float AS pay, dv_due::float AS due, dv_fee_waived::float AS w
       FROM orders WHERE id = $1`, [o.id]);
  assert.deepEqual(row, { dv_delivery: true, h: 3, p: 6, pay: 28, due: 28, w: 0 });

  // The customer was shown a different total: refused, nothing charged
  const drift = await deliver(FAR, null, { client_quoted_total: 246 });
  assert.equal(drift.status, 409);
});

test('a delivery paid first is called a delivery, and the rider is told it is paid', async () => {
  const r = await deliver(NEAR);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const o = r.body.order;
  const { rows: [{ customer_token }] } = await srv.db.query('SELECT customer_token FROM orders WHERE id = $1', [o.id]);
  const claim = await api(srv.base, 'POST', `/orders/cafe/${cafe.slug}/orders/${o.id}/paid-claim`, {
    headers: { 'x-order-token': customer_token }, body: { utr: '700000000001' } });
  assert.equal(claim.status, 201, JSON.stringify(claim.body));
  let note;
  for (let i = 0; i < 20 && !note; i += 1) {
    ({ rows: [note] } = await srv.db.query(`SELECT title FROM notifications WHERE cafe_id = $1 AND ref_id::text = $2 AND type = 'service_bill'`, [cafe.id, o.id]));
    if (!note) await new Promise((res) => setTimeout(res, 100));
  }
  assert.match(note.title, /^Delivery #\d+ paid in full ₹224\.00 by UPI/);
  await srv.db.query(`UPDATE orders SET status = 'cancelled' WHERE id = $1`, [o.id]);
});

test('first DineVerse delivery free for a signed-in customer, from the offers pool; the second is not', async () => {
  const token = await account();
  const q = await quote(NEAR, token);
  assert.equal(q.body.dineverse.fee_waived, 15);
  const first = await deliver(NEAR, token);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  // Food (less any DineVerse visit reward) + ₹3 handling + ₹6 platform, no delivery fee
  const food = (o) => 200 - Number(o.discount_amount || 0);
  assert.equal(Number(first.body.order.final_amount), food(first.body.order) + 9);
  const { rows: [a] } = await srv.db.query(
    'SELECT dv_fee_waived::float AS w, rider_pay::float AS pay, dv_due::float AS due FROM orders WHERE id = $1', [first.body.order.id]);
  // The rider still earns the full ₹18; the café only collected the ₹3 handling
  assert.deepEqual(a, { w: 15, pay: 18, due: 3 });

  assert.equal((await quote(NEAR, token)).body.dineverse.fee_waived, 0);
  const second = await deliver(NEAR, token);
  assert.equal(second.status, 201, JSON.stringify(second.body));
  assert.equal(Number(second.body.order.final_amount), food(second.body.order) + 24);
});

test("the café's balance carries the rider's part; taking a late order itself clears it", async () => {
  const r = await deliver(NEAR, null);
  const o = r.body.order;
  await srv.db.query(
    `UPDATE orders SET advance_status = 'paid', advance_paid_at = NOW(), status = 'confirmed' WHERE id = $1`, [o.id]);
  const before = (await api(srv.base, 'GET', '/payments/commission', { token: owner })).body.balance;
  // Paid and delivered (by a DineVerse rider): ₹18 rider + ₹6 platform owed
  for (const status of ['preparing', 'ready', 'served', 'paid']) {
    const s = await api(srv.base, 'PATCH', `/orders/${o.id}/status`, { token: owner, body: { status, payment_mode: 'upi' } });
    assert.equal(s.status, 200, `${status}: ${JSON.stringify(s.body)}`);
  }
  const after = (await api(srv.base, 'GET', '/payments/commission', { token: owner })).body.balance;
  assert.equal(Math.round((after.delivery_held - (before.delivery_held || 0)) * 100) / 100, 18);
  assert.equal(Math.round((after.fees_held - before.fees_held) * 100) / 100, 6);

  // No DineVerse rider came: the café delivers this one itself and keeps the money
  const late = (await deliver(NEAR, null)).body.order;
  await srv.db.query(`UPDATE orders SET advance_status = 'paid', status = 'confirmed' WHERE id = $1`, [late.id]);
  const a = await api(srv.base, 'POST', `/delivery/orders/${late.id}/assign`, { token: owner, body: { rider_name: 'Raju', rider_phone: '9800000002' } });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const { rows: [x] } = await srv.db.query('SELECT dv_due::float AS due, rider_pay::float AS pay FROM orders WHERE id = $1', [late.id]);
  assert.deepEqual(x, { due: 0, pay: 0 });
});

test("can't switch who delivers while a delivery is on the road; turning delivery off works", async () => {
  const busy = await setMode({ delivery_enabled: true, delivery_mode: 'self' });
  assert.equal(busy.status, 409);
  assert.match(busy.body.message, /Finish the \d+ active deliver/);
  await srv.db.query(`UPDATE orders SET status = 'cancelled' WHERE cafe_id = $1 AND order_type = 'delivery'`, [cafe.id]);
  assert.equal((await setMode({ delivery_enabled: true, delivery_mode: 'self' })).status, 200);
  const off = await setMode({ delivery_enabled: false });
  assert.equal(off.status, 200);
  assert.equal(off.body.delivery_enabled, false);
  // Own-rider café: the café's own fee and the ₹12 app fee, no handling
  await setMode({ delivery_enabled: true, delivery_mode: 'self' });
  await srv.db.query('UPDATE cafes SET delivery_fee_base = 20, delivery_fee_per_km = 0 WHERE id = $1', [cafe.id]);
  const own = await deliver(NEAR, null);
  assert.equal(own.status, 201, JSON.stringify(own.body));
  assert.equal(Number(own.body.order.final_amount), 200 + 20 + 12);
});

test('admin rates are kept sane', async () => {
  const r = await api(srv.base, 'PUT', '/admin/settings/dv_delivery', {
    token: adminToken(), body: { value: { base_fee: -5, per_km: 4, max_km: 500, handling: 2, platform: 5 } },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.setting.value.base_fee, 0);
  assert.equal(r.body.setting.value.max_km, 30);
  assert.equal(r.body.setting.value.per_km, 4);
});
