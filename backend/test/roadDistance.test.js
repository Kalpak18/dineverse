// Delivery fee by road: the cart and the order charge the same road distance;
// if routing is down the straight line is used (never more than shown), and
// an order never gets stuck on it.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startServer, api, createCafe, createMenuItem } = require('./helpers');

// A stand-in for the routing server: 3.1 km by road, or down
let calls = 0;
let down = false;
const router = http.createServer((req, res) => {
  calls += 1;
  if (down) { res.writeHead(503); return res.end(); }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ code: 'Ok', routes: [{ distance: 3100 }] }));
});

let srv;
before(async () => {
  await new Promise((r) => router.listen(0, r));
  srv = await startServer({ ROUTING_URL: `http://127.0.0.1:${router.address().port}` });
});
after(async () => { await srv.stop(); router.close(); });

test('fee uses the road distance; the order is charged exactly what the cart showed', async () => {
  const cafe = await createCafe(srv.db, {
    delivery_enabled: true, latitude: 18.5204, longitude: 73.8478,
    delivery_radius_km: 5, delivery_fee_base: 20, delivery_fee_per_km: 10,
  });
  const item = await createMenuItem(srv.db, cafe.id, 'Thali', 200);
  const quote = (lat, lng) => api(srv.base, 'POST', `/orders/cafe/${cafe.slug}/delivery-quote`, { body: { delivery_lat: lat, delivery_lng: lng } });
  const deliver = (lat, lng) => api(srv.base, 'POST', `/orders/cafe/${cafe.slug}/orders`, {
    body: { customer_name: 'D', order_type: 'delivery', delivery_address: 'X', delivery_phone: '9000000000',
            delivery_lat: lat, delivery_lng: lng, items: [{ menu_item_id: item.id, quantity: 1 }] },
  });

  const q = await quote(18.535, 73.85);                          // ~1.6 km straight, 3.1 km by road
  assert.equal(q.status, 200);
  assert.equal(q.body.distance_km, 3.1);
  assert.equal(q.body.by_road, true);
  assert.equal(q.body.delivery_fee, 51);                          // 20 + 10 × 3.1
  const before = calls;
  down = true;                                                    // even if routing breaks now…
  const placed = await deliver(18.535, 73.85);
  assert.equal(placed.status, 201);
  assert.equal(parseFloat(placed.body.order.delivery_fee), 51);    // …the order matches the cart
  assert.equal(calls, before);                                    // remembered, not asked again

  // Routing down for a new address: straight line, and the order still goes through
  const q2 = await quote(18.53, 73.86);
  assert.equal(q2.status, 200);
  assert.equal(q2.body.by_road, false);
  assert.ok(q2.body.distance_km < 3.1);
  down = false;                                                   // back up before the order:
  const placed2 = await deliver(18.53, 73.86);
  assert.equal(placed2.status, 201);
  assert.equal(parseFloat(placed2.body.order.delivery_fee), q2.body.delivery_fee); // still what was shown

  // The delivery area stays the circle the café set (straight line)
  assert.equal((await quote(19.076, 72.8777)).status, 400);
});
