// Explore search works like a food app: a café is found by its name, its
// city, or a dish on its menu, and the card lists the dishes that matched.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, createCafe, createMenuItem } = require('./helpers');

let srv, cafe;
before(async () => {
  srv = await startServer();
  cafe = await createCafe(srv.db, {});
  await srv.db.query('UPDATE cafes SET latitude = 19.07, longitude = 72.87 WHERE id = $1', [cafe.id]);
  await createMenuItem(srv.db, cafe.id, 'Paneer Tikka', 220);
  await createMenuItem(srv.db, cafe.id, 'Cold Coffee', 120);
});
after(async () => { await srv.stop(); });

const search = (q) => api(srv.base, 'GET', `/cafes/nearby?lat=19.07&lng=72.87&q=${encodeURIComponent(q)}`);

test('a dish name finds the café and lists the dish', async () => {
  const r = await search('paneer');
  assert.equal(r.status, 200);
  const card = r.body.cafes.find((c) => c.id === cafe.id);
  assert.ok(card, 'café found by dish name');
  assert.deepEqual(card.matched_dishes.map((d) => d.name), ['Paneer Tikka']);
  assert.equal(Number(card.matched_dishes[0].price), 220);
});

test('a sold-out dish does not match', async () => {
  await srv.db.query(`UPDATE menu_items SET is_available = false WHERE cafe_id = $1 AND name = 'Cold Coffee'`, [cafe.id]);
  const r = await search('cold coffee');
  assert.ok(!r.body.cafes.some((c) => c.id === cafe.id));
});

test('the café name still matches, with no dishes listed', async () => {
  const r = await search(cafe.name.slice(0, 5));
  const card = r.body.cafes.find((c) => c.id === cafe.id);
  assert.ok(card);
  assert.equal(card.matched_dishes, null);
});

test('no search: no dish list', async () => {
  const r = await api(srv.base, 'GET', '/cafes/nearby?lat=19.07&lng=72.87');
  assert.equal(r.body.cafes.find((c) => c.id === cafe.id).matched_dishes, null);
});
