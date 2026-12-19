// Free orders (staff meal / on the house) and dish short codes.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, createCafe, createMenuItem, createStaff, login } = require('./helpers');

let srv, cafe, owner, thali, cashier, manager;
before(async () => {
  srv = await startServer();
  cafe = await createCafe(srv.db, { gst_rate: 5, tax_inclusive: false });
  owner = (await login(srv.base, cafe.email)).token;
  thali = await createMenuItem(srv.db, cafe.id, 'Thali', 200);
  cashier = (await login(srv.base, (await createStaff(srv.db, cafe.id, 'cashier')).email)).token;
  manager = (await login(srv.base, (await createStaff(srv.db, cafe.id, 'manager')).email)).token;
});
after(async () => { await srv.stop(); });

const order = (token, body) => api(srv.base, 'POST', '/orders/staff', { token, body: { order_type: 'takeaway', items: [{ menu_item_id: thali.id, quantity: 2 }], ...body } });

test('a staff meal costs nothing, carries no GST, and closes without taking money', async () => {
  const r = await order(manager, { comp: { type: 'staff', note: 'Ravi lunch' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const o = r.body.order;
  assert.equal(Number(o.final_amount), 0);
  assert.equal(Number(o.tax_amount), 0);
  assert.equal(Number(o.total_amount), 400);           // menu value kept
  assert.equal(Number(o.discount_amount), 400);
  assert.equal(o.comp_type, 'staff');
  assert.equal(o.comp_note, 'Ravi lunch');
  assert.equal(o.comp_by, 'manager');                   // the staff member's name
  // Straight to done: nothing to pay
  const done = await api(srv.base, 'PATCH', `/orders/${o.id}/status`, { token: owner, body: { status: 'paid' } });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  // More items on it are free too
  const more = await api(srv.base, 'POST', `/orders/${o.id}/add-items`, { token: owner, body: { items: [{ menu_item_id: thali.id, quantity: 1 }] } });
  assert.equal(more.status, 201, JSON.stringify(more.body));
  assert.equal(Number(more.body.order.final_amount), 0);
  assert.equal(more.body.order.comp_type, 'staff');
});

test('only the owner or a manager can give food free; normal orders unchanged', async () => {
  assert.equal((await order(cashier, { comp: { type: 'guest' } })).status, 403);
  assert.equal((await order(owner, { comp: { type: 'friends' } })).status, 400);
  const g = await order(owner, { comp: { type: 'guest' } });
  assert.equal(g.status, 201);
  assert.equal(g.body.order.comp_by, 'Owner');
  const normal = await order(cashier, {});
  assert.equal(Number(normal.body.order.final_amount), 420);   // 400 + 5% GST
  assert.equal(normal.body.order.comp_type, null);

  const s = await api(srv.base, 'GET', '/orders/day-summary', { token: owner });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.summary.staff_meals, 1);
  assert.equal(s.body.summary.staff_meals_value, 600);          // 2 + 1 thali
  assert.equal(s.body.summary.on_house, 1);
  assert.equal(s.body.summary.orders, 1);                       // only the paid-for one
  assert.equal(s.body.summary.discounts, 0);
});

test('short codes: saved in capitals, unique per café, shown on the menu', async () => {
  let r = await api(srv.base, 'PATCH', `/menu/items/${thali.id}`, { token: owner, body: { short_code: ' th1 ' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.item.short_code, 'TH1');
  r = await api(srv.base, 'POST', '/menu/items', { token: owner, body: { name: 'Lassi', price: 60, short_code: 'th1' } });
  assert.equal(r.status, 409);
  r = await api(srv.base, 'POST', '/menu/items', { token: owner, body: { name: 'Lassi', price: 60, short_code: 'L 1' } });
  assert.equal(r.status, 400);
  r = await api(srv.base, 'POST', '/menu/items', { token: owner, body: { name: 'Lassi', price: 60, short_code: '12' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  // other cafés may use the same code
  const other = await createCafe(srv.db);
  const ot = (await login(srv.base, other.email)).token;
  assert.equal((await api(srv.base, 'POST', '/menu/items', { token: ot, body: { name: 'X', price: 1, short_code: 'TH1' } })).status, 201);
  // updating something else keeps the code; '' clears it
  r = await api(srv.base, 'PATCH', `/menu/items/${thali.id}`, { token: owner, body: { price: 210 } });
  assert.equal(r.body.item.short_code, 'TH1');
  const menu = await api(srv.base, 'GET', `/cafes/${cafe.slug}/menu`);
  assert.ok(JSON.stringify(menu.body).includes('"short_code":"TH1"'));
  r = await api(srv.base, 'PATCH', `/menu/items/${thali.id}`, { token: owner, body: { short_code: '' } });
  assert.equal(r.body.item.short_code, null);
});
