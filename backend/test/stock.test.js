// Raw-material stock: recipes take stock out on every order, cancelled
// uncooked food puts it back, and the report adds up.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, createCafe, createMenuItem, createStaff, login, placeOrder } = require('./helpers');

let srv, cafe, owner, chai, sandwich, milk, tea, bread, cheese, half, full, cheeseOpt;
const call = (m, p, body) => api(srv.base, m, p, { token: owner, body });
const stockOf = async (id) => Number((await srv.db.query('SELECT stock FROM ingredients WHERE id = $1', [id])).rows[0].stock);
const staffOrder = async (lines, type = 'takeaway') => {
  const r = await call('POST', '/orders/staff', { order_type: type, items: lines });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.order;
};

before(async () => {
  srv = await startServer();
  cafe = await createCafe(srv.db);
  owner = (await login(srv.base, cafe.email)).token;
  chai = await createMenuItem(srv.db, cafe.id, 'Masala Chai', 30);
  sandwich = await createMenuItem(srv.db, cafe.id, 'Sandwich', 120);
  ({ rows: [half] } = await srv.db.query(`INSERT INTO item_variants (item_id, name, price) VALUES ($1, 'Half', 20) RETURNING id`, [chai.id]));
  ({ rows: [full] } = await srv.db.query(`INSERT INTO item_variants (item_id, name, price) VALUES ($1, 'Full', 30) RETURNING id`, [chai.id]));
  const { rows: [g] } = await srv.db.query(`INSERT INTO modifier_groups (cafe_id, name, selection_type, max_selections) VALUES ($1, 'Extras', 'multiple', 3) RETURNING id`, [cafe.id]);
  ({ rows: [cheeseOpt] } = await srv.db.query(`INSERT INTO modifier_options (group_id, name, price) VALUES ($1, 'Extra cheese', 20) RETURNING id`, [g.id]));
  await srv.db.query('INSERT INTO item_modifier_groups (item_id, group_id) VALUES ($1, $2)', [sandwich.id, g.id]);

  const add = async (body) => { const r = await call('POST', '/stock/ingredients', body); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body.ingredient; };
  milk = await add({ name: 'Milk', unit: 'ml', opening: 5000, low_alert: 1000, unit_cost: 60 });   // ₹60 / litre
  tea = await add({ name: 'Tea leaves', unit: 'g', opening: 500, unit_cost: 400 });
  bread = await add({ name: 'Bread slice', unit: 'pcs', opening: 40, unit_cost: 3 });
  cheese = await add({ name: 'Cheese', unit: 'g', opening: 1000, unit_cost: 500 });
  assert.equal((await call('POST', '/stock/ingredients', { name: ' milk ', unit: 'ml' })).status, 409);  // no duplicates

  const save = async (body) => { const r = await call('PUT', '/stock/recipes', body); assert.equal(r.status, 200, JSON.stringify(r.body)); };
  await save({ menu_item_id: chai.id, lines: [{ ingredient_id: milk.id, quantity: 100 }, { ingredient_id: tea.id, quantity: 5 }] });
  await save({ menu_item_id: chai.id, variant_id: half.id, lines: [{ ingredient_id: milk.id, quantity: 60 }, { ingredient_id: tea.id, quantity: 3 }] });
  await save({ menu_item_id: sandwich.id, lines: [{ ingredient_id: bread.id, quantity: 2 }, { ingredient_id: cheese.id, quantity: 20 }] });
  await save({ modifier_option_id: cheeseOpt.id, lines: [{ ingredient_id: cheese.id, quantity: 30 }] });
});
after(async () => { await srv.stop(); });

test('an order takes each recipe out: the size\'s own recipe, else the dish\'s, plus add-ons', async () => {
  await staffOrder([
    { menu_item_id: chai.id, variant_id: half.id, quantity: 2 },    // half recipe: 120 ml, 6 g
    { menu_item_id: chai.id, variant_id: full.id, quantity: 1 },    // no own recipe → dish: 100 ml, 5 g
    { menu_item_id: sandwich.id, quantity: 2, selected_modifiers: [{ group_id: (await srv.db.query('SELECT group_id FROM modifier_options WHERE id=$1', [cheeseOpt.id])).rows[0].group_id, option_id: cheeseOpt.id }] },
  ]);
  assert.equal(await stockOf(milk.id), 5000 - 220);
  assert.equal(await stockOf(tea.id), 500 - 11);
  assert.equal(await stockOf(bread.id), 40 - 4);
  assert.equal(await stockOf(cheese.id), 1000 - 100);           // 2 × (20 + 30)
});

test('customer app orders count too; stock can go below zero without blocking a sale', async () => {
  await call('POST', `/stock/ingredients/${bread.id}/moves`, { kind: 'count', quantity: 1 });
  const before = await stockOf(cheese.id);
  await placeOrder(srv.base, cafe.slug, sandwich.id);
  assert.equal(await stockOf(bread.id), -1);
  assert.equal(await stockOf(cheese.id), before - 20);
});

test('cancelling before cooking puts stock back; cooked food stays used', async () => {
  const before = await stockOf(milk.id);
  const a = await staffOrder([{ menu_item_id: chai.id, variant_id: full.id, quantity: 3 }]);
  assert.equal(await stockOf(milk.id), before - 300);
  let r = await call('PATCH', `/orders/${a.id}/status`, { status: 'cancelled', cancellation_reason: 'changed mind' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await stockOf(milk.id), before);
  await srv.db.query(`UPDATE orders SET status = 'cancelled' WHERE id = $1`, [a.id]);   // twice: nothing more comes back
  assert.equal(await stockOf(milk.id), before);

  const b = await staffOrder([{ menu_item_id: chai.id, variant_id: full.id, quantity: 1 }]);
  await call('PATCH', `/orders/${b.id}/status`, { status: 'preparing' });
  await call('PATCH', `/orders/${b.id}/status`, { status: 'cancelled', cancellation_reason: 'customer left' });
  assert.equal(await stockOf(milk.id), before - 100);

  // One dish cancelled from a two-dish order
  const c = await staffOrder([{ menu_item_id: chai.id, variant_id: full.id, quantity: 1 }, { menu_item_id: sandwich.id, quantity: 1 }]);
  const { rows: [line] } = await srv.db.query('SELECT id FROM order_items WHERE order_id = $1 AND menu_item_id = $2', [c.id, chai.id]);
  r = await call('PATCH', `/orders/${c.id}/items/${line.id}/cancel`, { reason: 'out of tea' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await stockOf(milk.id), before - 100);
});

test('staff answer "Was the food already made?" decides it', async () => {
  const before = await stockOf(milk.id);
  const chaiLine = [{ menu_item_id: chai.id, variant_id: full.id, quantity: 1 }];
  // Accepted, kitchen screen not used, but the food was made → stays used
  const a = await staffOrder(chaiLine);
  let r = await call('PATCH', `/orders/${a.id}/status`, { status: 'cancelled', cancellation_reason: 'walked out', food_made: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await stockOf(milk.id), before - 100);
  // Marked cooking, but nothing was made yet → goes back
  const b = await staffOrder(chaiLine);
  await call('PATCH', `/orders/${b.id}/status`, { status: 'preparing' });
  r = await call('PATCH', `/orders/${b.id}/status`, { status: 'cancelled', cancellation_reason: 'mistake', food_made: false });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await stockOf(milk.id), before - 100);
  // One dish of two, already made → stays used, even when the rest is voided later
  const c = await staffOrder([...chaiLine, { menu_item_id: sandwich.id, quantity: 1 }]);
  const { rows: [line] } = await srv.db.query('SELECT id FROM order_items WHERE order_id = $1 AND menu_item_id = $2', [c.id, chai.id]);
  r = await call('PATCH', `/orders/${c.id}/items/${line.id}/cancel`, { reason: 'dropped it', food_made: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await call('PATCH', `/orders/${c.id}/status`, { status: 'cancelled', cancellation_reason: 'left', food_made: false });
  assert.equal(await stockOf(milk.id), before - 200);
});

test('cancelling one of two chais keeps the other on the bill and returns only its stock', async () => {
  const before = await stockOf(milk.id);
  const o = await staffOrder([{ menu_item_id: chai.id, variant_id: full.id, quantity: 2 }, { menu_item_id: sandwich.id, quantity: 1 }]);
  assert.equal(await stockOf(milk.id), before - 200);
  const { rows: [line] } = await srv.db.query('SELECT id FROM order_items WHERE order_id = $1 AND menu_item_id = $2', [o.id, chai.id]);
  const r = await call('PATCH', `/orders/${o.id}/items/${line.id}/cancel`, { reason: 'only wanted one', food_made: false, quantity: 1 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const chais = r.body.order.items.filter((i) => i.menu_item_id === chai.id);
  assert.deepEqual(chais.map((i) => [i.quantity, i.item_status === 'cancelled']).sort(), [[1, false], [1, true]]);
  assert.equal(Number(r.body.order.total_amount), 30 + 120);       // one chai + sandwich
  assert.equal(await stockOf(milk.id), before - 100);              // the uncooked chai came back
  // Too many / the whole line still works as before
  assert.equal((await call('PATCH', `/orders/${o.id}/items/${line.id}/cancel`, { reason: 'x', quantity: 0 })).status, 400);
  const full1 = await call('PATCH', `/orders/${o.id}/items/${line.id}/cancel`, { reason: 'none now', food_made: true, quantity: 1 });
  assert.equal(full1.status, 200, JSON.stringify(full1.body));
  assert.equal(await stockOf(milk.id), before - 100);              // made: stays used
});

test('purchases, waste and counts; the report adds up; waiters are kept out', async () => {
  let r = await call('POST', `/stock/ingredients/${milk.id}/moves`, { kind: 'purchase', quantity: 2000, cost: 130 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ingredient.unit_cost, 65);                  // ₹130 for 2 litres
  await call('POST', `/stock/ingredients/${milk.id}/moves`, { kind: 'waste', quantity: 250, note: 'spilt' });
  const now = await stockOf(milk.id);
  r = await call('POST', `/stock/ingredients/${milk.id}/moves`, { kind: 'count', quantity: now - 50 });
  assert.equal(r.body.change, -50);
  assert.equal((await call('POST', `/stock/ingredients/${milk.id}/moves`, { kind: 'waste', quantity: 0 })).status, 400);

  r = await call('GET', '/stock/report');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const m = r.body.report.items.find((i) => i.name === 'Milk');
  assert.equal(m.opening, 0);
  assert.equal(m.bought, 7000);                                    // opening stock 5000 + 2000 bought
  assert.equal(m.spent, 130);
  assert.equal(m.wasted, 250);
  assert.equal(m.count_diff, -50);
  assert.equal(m.cancelled_cooked, 400);                           // cancelled after cooking: 1 + the 2 made + 1 of a pair
  assert.equal(Math.round((m.opening + m.bought - m.used - m.cancelled_cooked - m.wasted + m.count_diff) * 1000) / 1000, m.closing);
  assert.equal(m.closing, await stockOf(milk.id));

  const list = await call('GET', '/stock');
  assert.equal(list.body.ingredients.find((i) => i.name === 'Milk').dishes, 1);
  const moves = await call('GET', `/stock/ingredients/${milk.id}/moves`);
  assert.ok(moves.body.moves.some((x) => x.reason === 'sale' && x.item_name === 'Masala Chai'));

  const waiter = await createStaff(srv.db, cafe.id, 'waiter');
  const wt = (await login(srv.base, waiter.email)).token;
  assert.equal((await api(srv.base, 'GET', '/stock', { token: wt })).status, 403);

  // Another café can't touch these materials
  const other = await createCafe(srv.db);
  const ot = (await login(srv.base, other.email)).token;
  assert.equal((await api(srv.base, 'POST', `/stock/ingredients/${milk.id}/moves`, { token: ot, body: { kind: 'waste', quantity: 1 } })).status, 404);
  const oi = await createMenuItem(srv.db, other.id, 'Theirs', 10);
  assert.equal((await api(srv.base, 'PUT', '/stock/recipes', { token: ot, body: { menu_item_id: oi.id, lines: [{ ingredient_id: milk.id, quantity: 1 }] } })).status, 400);
});

test('removing a material takes it out of recipes; demo orders take nothing', async () => {
  await call('DELETE', `/stock/ingredients/${tea.id}`);
  const r = await call('GET', '/stock/recipes');
  assert.ok(!r.body.lines.some((l) => l.ingredient_id === tea.id));
  const before = await stockOf(milk.id);
  const { rows: [o] } = await srv.db.query(
    `INSERT INTO orders (cafe_id, order_number, total_amount, final_amount, source, order_type, customer_name)
     VALUES ($1, 99999, 30, 30, 'demo', 'takeaway', 'Demo') RETURNING id`, [cafe.id]);
  await srv.db.query(`INSERT INTO order_items (order_id, menu_item_id, quantity, unit_price, item_name) VALUES ($1, $2, 1, 30, 'Masala Chai')`, [o.id, chai.id]);
  assert.equal(await stockOf(milk.id), before);
});
