// Rider safety: ID check before taking orders, only café-accepted orders
// without customer details, a delivery code to finish, cash or UPI on
// delivery, and earnings recorded.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, createCafe, createMenuItem, login, adminToken } = require('./helpers');

let srv, cafe, owner, dish;
before(async () => {
  srv = await startServer();
  cafe = await createCafe(srv.db);
  await srv.db.query(`UPDATE cafes SET delivery_enabled = true, delivery_mode = 'dineverse', latitude = 18.52, longitude = 73.85 WHERE id = $1`, [cafe.id]);
  owner = (await login(srv.base, cafe.email)).token;
  dish = await createMenuItem(srv.db, cafe.id, 'Biryani', 200);
});
after(async () => { await srv.stop(); });

const deliveryOrder = async () => {
  const { rows: [o] } = await srv.db.query(
    `INSERT INTO orders (cafe_id, customer_name, customer_phone, order_type, total_amount, final_amount, delivery_fee, tip_amount,
                         delivery_address, delivery_city, delivery_lat, delivery_lng, delivery_status, status, customer_token,
                         dv_delivery, handling_fee, rider_pay, dv_due)
     VALUES ($1, 'Meera', '9800000001', 'delivery', 230, 230, 30, 10, '12 MG Road', 'Pune', 18.53, 73.86, 'pending', 'pending', 'tok',
             true, 3, 33, 43)
     RETURNING id, delivery_code`, [cafe.id]);
  return o;
};

test('a new rider signs up with an ID, waits for approval, then works a delivery end to end', async () => {
  const email = 'newrider@t.com';
  assert.equal((await api(srv.base, 'POST', '/rider/register/send-otp', { body: { email } })).status, 200);
  const { rows: [{ otp }] } = await srv.db.query('SELECT otp FROM otp_codes WHERE key = $1', [`rider_register:${email}`]);
  const base = { email, otp, name: 'Ravi', phone: '9876500000', vehicle_type: 'bike', base_lat: 18.52, base_lng: 73.85 };
  assert.equal((await api(srv.base, 'POST', '/rider/register/verify', { body: base })).status, 400);     // no ID number
  const reg = await api(srv.base, 'POST', '/rider/register/verify', { body: { ...base, id_number: 'MH1220190012345', vehicle_number: 'mh12ab1234' } });
  assert.equal(reg.status, 200, JSON.stringify(reg.body));
  assert.equal(reg.body.rider.registration_status, 'pending');
  const rt = reg.body.token;
  const R = (m, p, body) => api(srv.base, m, p, { token: rt, body });

  // Not approved yet: can't go online or see orders
  assert.equal((await R('PATCH', '/rider/availability', { is_online: true })).status, 403);
  assert.equal((await R('GET', '/rider/nearby-orders')).status, 403);

  // Admin sees the ID and approves
  const list = await api(srv.base, 'GET', '/admin/riders?status=pending', { token: adminToken() });
  const mine = list.body.riders.find((r) => r.email === email);
  assert.equal(mine.id_number, 'MH1220190012345');
  assert.equal(mine.vehicle_number, 'MH12AB1234');
  assert.equal((await api(srv.base, 'PATCH', `/admin/riders/${mine.id}/review`, { token: adminToken(), body: { status: 'active' } })).status, 200);
  assert.equal((await R('PATCH', '/rider/availability', { is_online: true })).status, 200);

  // An order the café hasn't accepted is not offered
  const o = await deliveryOrder();
  assert.match(o.delivery_code, /^\d{4}$/);
  let near = await R('GET', '/rider/nearby-orders');
  assert.equal(near.status, 200, JSON.stringify(near.body));
  assert.ok(!near.body.orders.some((x) => x.id === o.id));
  assert.equal((await R('POST', `/rider/nearby-orders/${o.id}/accept`)).status, 409);

  // Accepted by the café: offered, but without the customer's name or address
  await srv.db.query(`UPDATE orders SET status = 'confirmed' WHERE id = $1`, [o.id]);
  near = await R('GET', '/rider/nearby-orders');
  const offer = near.body.orders.find((x) => x.id === o.id);
  assert.ok(offer);
  assert.equal(offer.customer_name, undefined);
  assert.equal(offer.delivery_address, undefined);
  assert.ok(Number(offer.trip_km) > 0);
  assert.equal((await R('POST', `/rider/nearby-orders/${o.id}/accept`)).status, 200);

  // After taking it: name and address, but never the delivery code
  const job = await R('GET', `/rider/jobs/${o.id}`);
  assert.equal(job.body.job.customer_name, 'Meera');
  assert.equal(job.body.job.delivery_code, undefined);

  await srv.db.query(`UPDATE orders SET status = 'ready' WHERE id = $1`, [o.id]);
  assert.equal((await R('PATCH', `/rider/jobs/${o.id}/status`, { status: 'picked_up' })).status, 200);
  assert.equal((await R('PATCH', `/rider/jobs/${o.id}/status`, { status: 'out_for_delivery' })).status, 200);
  // No code / wrong code: not delivered
  assert.equal((await R('PATCH', `/rider/jobs/${o.id}/status`, { status: 'delivered' })).status, 400);
  const wrong = o.delivery_code === '0000' ? '1111' : '0000';
  assert.equal((await R('PATCH', `/rider/jobs/${o.id}/status`, { status: 'delivered', delivery_code: wrong })).status, 400);
  // Right code, paid by UPI
  const done = await R('PATCH', `/rider/jobs/${o.id}/status`, { status: 'delivered', delivery_code: o.delivery_code, payment_mode: 'upi' });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const { rows: [paid] } = await srv.db.query('SELECT status, payment_mode, delivery_status FROM orders WHERE id = $1', [o.id]);
  assert.deepEqual(paid, { status: 'paid', payment_mode: 'upi', delivery_status: 'delivered' });

  // Earnings: delivery fee + handling (rider_pay) + tip, owed by DineVerse
  const e = await R('GET', '/rider/earnings');
  assert.equal(Number(e.body.summary.total_earnings), 43);
  assert.equal(Number(e.body.summary.today_count), 1);
  assert.equal(e.body.ledger[0].order_id, o.id);
  const p = await R('GET', '/rider/profile');
  assert.equal(p.body.rider.total_deliveries, 1);
  assert.equal(Number(p.body.rider.today_earnings), 43);

  // Admin sees what DineVerse owes the rider and marks it paid
  let adm = await api(srv.base, 'GET', '/admin/riders?status=active', { token: adminToken() });
  assert.equal(adm.body.riders.find((r) => r.id === mine.id).owed, 43);
  assert.equal((await api(srv.base, 'POST', `/admin/riders/${mine.id}/paid`, { token: adminToken(), body: { reference: 'UTR1' } })).status, 200);
  adm = await api(srv.base, 'GET', '/admin/riders?status=active', { token: adminToken() });
  assert.equal(adm.body.riders.find((r) => r.id === mine.id).owed, 0);
  assert.equal((await api(srv.base, 'POST', `/admin/riders/${mine.id}/paid`, { token: adminToken() })).status, 409);

  // A café that uses its own riders: its orders never go to DineVerse riders
  await srv.db.query(`UPDATE cafes SET delivery_mode = 'self' WHERE id = $1`, [cafe.id]);
  const own = await deliveryOrder();
  await srv.db.query(`UPDATE orders SET status = 'confirmed', dv_delivery = false WHERE id = $1`, [own.id]);
  near = await R('GET', '/rider/nearby-orders');
  assert.ok(!near.body.orders.some((x) => x.id === own.id));
  assert.equal((await R('POST', `/rider/nearby-orders/${own.id}/accept`)).status, 403);
  await srv.db.query(`UPDATE cafes SET delivery_mode = 'dineverse' WHERE id = $1`, [cafe.id]);

  // Paused: offline at once, no more orders
  await api(srv.base, 'PATCH', `/admin/riders/${mine.id}/review`, { token: adminToken(), body: { status: 'suspended' } });
  assert.equal((await R('GET', '/rider/nearby-orders')).status, 403);
});

test('the customer sees the delivery code; a bad id in the address is "not found"', async () => {
  const o = await deliveryOrder();
  const s = await api(srv.base, 'GET', `/orders/cafe/${cafe.slug}/orders/${o.id}/status`, { headers: { 'x-order-token': 'tok' } });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.order.delivery_code, o.delivery_code);
  assert.equal((await api(srv.base, 'GET', `/orders/cafe/${cafe.slug}/orders/not-a-uuid/status`)).status, 404);
  assert.equal((await api(srv.base, 'GET', '/orders/12345', { token: owner })).status, 404);
});

test('paying for a delivery at the counter keeps it open until it is delivered', async () => {
  const o = await deliveryOrder();
  await srv.db.query(`UPDATE orders SET status = 'ready' WHERE id = $1`, [o.id]);
  const pay = await api(srv.base, 'POST', `/orders/${o.id}/payment`, { token: owner, body: { payment_mode: 'cash', cash_received: 250 } });
  assert.equal(pay.status, 200, JSON.stringify(pay.body));
  let { rows: [row] } = await srv.db.query('SELECT status, amount_paid FROM orders WHERE id = $1', [o.id]);
  assert.equal(row.status, 'ready');                  // money taken, food not yet delivered
  assert.equal(Number(row.amount_paid), 230);

  // The café delivers it itself
  for (const status of ['assigned', 'picked_up', 'out_for_delivery']) {
    const r = await api(srv.base, 'PATCH', `/delivery/orders/${o.id}/status`, { token: owner, body: { status } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  // Delivered needs the customer's code, same as the rider app
  const drop = (body) => api(srv.base, 'PATCH', `/delivery/orders/${o.id}/status`, { token: owner, body: { status: 'delivered', ...body } });
  assert.equal((await drop({})).status, 400);
  assert.equal((await drop({ delivery_code: o.delivery_code === '0000' ? '1111' : '0000' })).status, 400);
  ({ rows: [row] } = await srv.db.query('SELECT status, delivery_status FROM orders WHERE id = $1', [o.id]));
  assert.equal(row.delivery_status, 'out_for_delivery');
  const ok = await drop({ delivery_code: o.delivery_code });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  ({ rows: [row] } = await srv.db.query('SELECT status, delivery_status FROM orders WHERE id = $1', [o.id]));
  assert.equal(row.delivery_status, 'delivered');
  assert.equal(row.status, 'paid');
});

test('a dine-in order that is ready still closes when paid', async () => {
  const { rows: [o] } = await srv.db.query(
    `INSERT INTO orders (cafe_id, customer_name, order_type, table_number, total_amount, final_amount, status)
     VALUES ($1, 'Asha', 'dine-in', 'T1', 100, 100, 'ready') RETURNING id`, [cafe.id]);
  const pay = await api(srv.base, 'POST', `/orders/${o.id}/payment`, { token: owner, body: { payment_mode: 'cash' } });
  assert.equal(pay.status, 200, JSON.stringify(pay.body));
  const { rows: [row] } = await srv.db.query('SELECT status FROM orders WHERE id = $1', [o.id]);
  assert.equal(row.status, 'paid');
});
