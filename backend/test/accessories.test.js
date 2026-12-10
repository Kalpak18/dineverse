// Accessories catalog: owners/managers read active items; only the platform
// admin can add, edit, hide or delete them. Input is validated.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, createCafe, createStaff, login, adminToken } = require('./helpers');

let srv, owner, manager, kitchen, admin;
before(async () => {
  srv = await startServer();
  const cafe = await createCafe(srv.db);
  owner = (await login(srv.base, cafe.email)).token;
  manager = (await login(srv.base, (await createStaff(srv.db, cafe.id, 'manager')).email)).token;
  kitchen = (await login(srv.base, (await createStaff(srv.db, cafe.id, 'kitchen')).email)).token;
  admin = adminToken();
});
after(async () => { await srv.stop(); });

const good = {
  name: 'Test printer', category: 'printer', connection: 'bluetooth',
  description: 'A printer', price_text: '₹1,000 approx.',
  buy_url: 'https://www.amazon.in/s?k=thermal+printer', is_featured: true, sort_order: -5,
};

test('seeded catalog: generic items, https search links, featured first', async () => {
  const r = await api(srv.base, 'GET', '/accessories', { token: owner });
  assert.equal(r.status, 200);
  const items = r.body.accessories;
  assert.ok(items.length >= 8);
  for (const it of items) {
    assert.match(it.buy_url, /^https:\/\/www\.amazon\.in\/s\?k=/);
    assert.match(it.price_text, /approx/);
  }
  const firstPlain = items.findIndex((i) => !i.is_featured);
  assert.ok(items.slice(firstPlain).every((i) => !i.is_featured), 'featured items come first');
  assert.ok(items.some((i) => i.category === 'drawer'));
  assert.ok(items.some((i) => i.category === 'soundbox' && i.connection === 'upi'));
});

test('owner and manager can read; kitchen staff and anonymous cannot', async () => {
  assert.equal((await api(srv.base, 'GET', '/accessories', { token: manager })).status, 200);
  assert.equal((await api(srv.base, 'GET', '/accessories', { token: kitchen })).status, 403);
  assert.equal((await api(srv.base, 'GET', '/accessories')).status, 401);
  assert.equal((await api(srv.base, 'GET', '/accessories', { token: admin })).status, 401);
});

test('only the admin can manage the catalog', async () => {
  for (const token of [owner, manager, undefined]) {
    assert.notEqual((await api(srv.base, 'GET', '/accessories/admin', { token })).status, 200);
    const r = await api(srv.base, 'POST', '/accessories/admin', { token, body: good });
    assert.ok([401, 403].includes(r.status), `create blocked (${r.status})`);
  }
});

test('admin creates, edits, hides and deletes an item', async () => {
  const created = await api(srv.base, 'POST', '/accessories/admin', { token: admin, body: good });
  assert.equal(created.status, 201);
  const id = created.body.accessory.id;
  assert.equal(created.body.accessory.is_active, true);

  let list = (await api(srv.base, 'GET', '/accessories', { token: owner })).body.accessories;
  assert.equal(list[0].id, id, 'featured with lowest sort order is first');

  const upd = await api(srv.base, 'PATCH', `/accessories/admin/${id}`, { token: admin, body: { name: '  Renamed  ', price_text: '' } });
  assert.equal(upd.status, 200);
  assert.equal(upd.body.accessory.name, 'Renamed');
  assert.equal(upd.body.accessory.price_text, null);

  await api(srv.base, 'PATCH', `/accessories/admin/${id}`, { token: admin, body: { is_active: false } });
  list = (await api(srv.base, 'GET', '/accessories', { token: owner })).body.accessories;
  assert.ok(!list.some((i) => i.id === id), 'hidden items are not shown to cafés');
  const all = (await api(srv.base, 'GET', '/accessories/admin', { token: admin })).body.accessories;
  assert.ok(all.some((i) => i.id === id), 'admin still sees hidden items');

  assert.equal((await api(srv.base, 'DELETE', `/accessories/admin/${id}`, { token: admin })).status, 200);
  assert.equal((await api(srv.base, 'DELETE', `/accessories/admin/${id}`, { token: admin })).status, 404);
  assert.equal((await api(srv.base, 'PATCH', '/accessories/admin/not-a-uuid', { token: admin, body: { name: 'x' } })).status, 404);
});

test('rejects bad input', async () => {
  const bad = [
    { ...good, name: '' },
    { ...good, name: 'x'.repeat(121) },
    { ...good, category: 'toaster' },
    { ...good, connection: 'telepathy' },
    { ...good, buy_url: 'http://www.amazon.in/s?k=printer' },
    { ...good, buy_url: 'javascript:alert(1)' },
    { ...good, image_url: 'ftp://x/y.png' },
    { ...good, is_featured: 'yes' },
    { ...good, sort_order: 1.5 },
    { ...good, description: 'x'.repeat(501) },
    { category: 'printer' },
  ];
  for (const body of bad) {
    const r = await api(srv.base, 'POST', '/accessories/admin', { token: admin, body });
    assert.equal(r.status, 400, JSON.stringify(body).slice(0, 80));
  }
  // SQL-looking text is stored as plain text
  const r = await api(srv.base, 'POST', '/accessories/admin', { token: admin, body: { ...good, name: "Robert'); DROP TABLE accessories;--" } });
  assert.equal(r.status, 201);
  assert.equal(r.body.accessory.name, "Robert'); DROP TABLE accessories;--");
});
