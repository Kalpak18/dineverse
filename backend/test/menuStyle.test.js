// Café-chosen menu look: saved by managers, served to customers, validated.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, createCafe, createStaff, login } = require('./helpers');

let srv, cafe, owner;
before(async () => {
  srv = await startServer();
  cafe = await createCafe(srv.db);
  owner = (await login(srv.base, cafe.email)).token;
});
after(async () => { await srv.stop(); });

const save = (token, body) => api(srv.base, 'PATCH', '/cafes/menu-style', { token, body });

test('new cafés have no style (= classic) and customers see the saved one at once', async () => {
  const before = await api(srv.base, 'GET', `/cafes/${cafe.slug}`);
  assert.deepEqual(before.body.cafe.menu_style, {});

  const r = await save(owner, { preset: 'noir', layout: 'card', accent: '#C9A66B' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.menu_style, { preset: 'noir', layout: 'card', accent: '#c9a66b' });

  // cached public payload was busted
  const after = await api(srv.base, 'GET', `/cafes/${cafe.slug}`);
  assert.deepEqual(after.body.cafe.menu_style, { preset: 'noir', layout: 'card', accent: '#c9a66b' });

  // clearing the accent drops it
  const r2 = await save(owner, { preset: 'paper', layout: 'list', accent: '' });
  assert.deepEqual(r2.body.menu_style, { preset: 'paper', layout: 'list' });

  // no layout = the style's own layout (not silently "list")
  const r3 = await save(owner, { preset: 'paper' });
  assert.deepEqual(r3.body.menu_style, { preset: 'paper' });
});

test('bad values are refused; only managers can change it', async () => {
  assert.equal((await save(owner, { preset: 'neon' })).status, 400);
  assert.equal((await save(owner, { preset: 'paper', layout: 'carousel' })).status, 400);
  assert.equal((await save(owner, { preset: 'paper', accent: 'red; background:url(x)' })).status, 400);
  const waiter = (await login(srv.base, (await createStaff(srv.db, cafe.id, 'waiter')).email)).token;
  assert.equal((await save(waiter, { preset: 'paper' })).status, 403);
  assert.equal((await save(null, { preset: 'paper' })).status, 401);
});
