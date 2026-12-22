// Bulk dish photos: signed in batches, saved only for the café's own items and files.
Object.assign(process.env, { AWS_ACCESS_KEY_ID: 'x', AWS_SECRET_ACCESS_KEY: 'x', S3_BUCKET_NAME: 'b', AWS_REGION: 'ap-south-1', S3_PUBLIC_URL: '' });
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, createCafe, login } = require('./helpers');

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });

test('bulk photos: one photo on two items, never on another café or from another address', async () => {
  const mk = async () => {
    const cafe = await createCafe(srv.db);
    const { token } = await login(srv.base, cafe.email);
    const add = async (name) => (await api(srv.base, 'POST', '/menu/items', { token, body: { name, price: 100 } })).body.item;
    return { cafe, token, items: [await add('Pizza (8 inch)'), await add('Pizza (10 inch)')] };
  };
  const a = await mk(); const b = await mk();
  const sign = (files, token = a.token) => api(srv.base, 'POST', '/uploads/presign-batch', { token, body: { files } });
  const save = (photos, token = a.token) => api(srv.base, 'POST', '/menu/photos', { token, body: { photos } });

  const up = await sign([{ contentType: 'image/jpeg', size: 1000 }, { contentType: 'image/png', size: 2000 }]);
  assert.equal(up.status, 200, JSON.stringify(up.body));
  assert.equal(up.body.uploads.length, 2);
  const url = up.body.uploads[0].objectUrl;
  assert.match(url, new RegExp(`/menu-items/${a.cafe.id}/[0-9a-f-]+\\.jpg$`));
  assert.equal((await sign([{ contentType: 'image/svg+xml', size: 10 }])).status, 400);
  assert.equal((await sign([{ contentType: 'image/jpeg', size: 9e6 }])).status, 400);
  assert.equal((await sign(Array(11).fill({ contentType: 'image/jpeg', size: 10 }))).status, 400);
  assert.equal((await sign([{ contentType: 'image/jpeg', size: 10 }], '')).status, 401);

  const ok = await save(a.items.map((i) => ({ item_id: i.id, image_url: url })));
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.items.length, 2);
  const { rows } = await srv.db.query('SELECT image_url, price::float FROM menu_items WHERE cafe_id = $1', [a.cafe.id]);
  assert.deepEqual(rows, [{ image_url: url, price: 100 }, { image_url: url, price: 100 }]);

  assert.equal((await save([{ item_id: a.items[0].id, image_url: 'https://evil.example/x.jpg' }])).status, 400);
  assert.equal((await save([{ item_id: b.items[0].id, image_url: url }], b.token)).status, 400);   // someone else's file
  assert.equal((await save([{ item_id: b.items[0].id, image_url: url }])).body.items.length, 0);   // someone else's item
  assert.equal((await srv.db.query('SELECT COUNT(image_url)::int n FROM menu_items WHERE cafe_id = $1', [b.cafe.id])).rows[0].n, 0);
});
