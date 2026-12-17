// Growth offers: app fee only on app delivery/takeaway; savings come straight
// off the bill (first visit once per person per café, then a smaller saving on
// every order), paid by DineVerse from profit only — cafés pay nothing; café
// insiders excluded; no profit → no offers.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, createCafe, createMenuItem, createStaff, login, adminToken } = require('./helpers');

let srv, cafe, item, owner;
const SETTINGS = {
  app_fee: 5,
  first_visit: { enabled: true, percent: 15, max: 75, min_bill: 199 },
  saving: { enabled: true, percent: 5, max: 25, min_bill: 199 },
  cashback: { enabled: false, percent: 5, max_per_order: 50, max_use_pct: 50, inactivity_days: 90 },
  growth_fee_pct: 0,
  profit_share_pct: 30,
  monthly_costs: 1300,
};
const setGrowth = async (value) => {
  const r = await api(srv.base, 'PUT', '/admin/settings/growth', { token: adminToken(), body: { value } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
};

before(async () => {
  srv = await startServer();
  cafe = await createCafe(srv.db, { phone: '9800000000' });
  item = await createMenuItem(srv.db, cafe.id, 'Thali', 200);
  owner = (await login(srv.base, cafe.email)).token;
  // DineVerse received ₹11,300 this month (a café's subscription):
  // profit ₹10,000 after the ₹1,300 server → offer budget 30% = ₹3,000
  await srv.db.query(
    `INSERT INTO payments (cafe_id, razorpay_order_id, amount_paise, plan_type, status)
     VALUES ($1, $2, 1130000, 'yearly', 'completed')`, [cafe.id, `order_test_${Date.now()}`]);
  await setGrowth(SETTINGS);
});
after(async () => { await srv.stop(); });

let n = 0;
async function account(phone, email) {
  n += 1;
  const addr = email || `g${n}-${Date.now()}@t.com`;
  assert.equal((await api(srv.base, 'POST', '/customer-auth/signup-code', { body: { email: addr } })).status, 200);
  const { rows: [{ otp }] } = await srv.db.query('SELECT otp FROM otp_codes WHERE key = $1', [`customer_signup:${addr.toLowerCase()}`]);
  const r = await api(srv.base, 'POST', '/customer-auth/register', {
    body: { name: `C${n}`, email: addr, phone, password: 'secret123', code: otp },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.token;
}
async function order(token, extra = {}, phone = '9811111111') {
  const r = await api(srv.base, 'POST', `/orders/cafe/${cafe.slug}/orders`, {
    headers: token ? { 'x-customer-token': token } : {},
    body: { customer_name: 'Asha', customer_phone: `+91 ${phone}`, table_number: '3', items: [{ menu_item_id: item.id, quantity: 1 }], ...extra },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.order;
}
const row = async (id) => (await srv.db.query(
  `SELECT platform_fee::float, final_amount::float, discount_amount::float, first_visit_discount::float AS fv,
          credits_used::float AS used, credits_earned::float AS earned, growth_fee::float AS gf,
          instant_discount::float AS saving,
          platform_discount_amount::float AS dv, commission_amount::float AS commission, status
     FROM orders WHERE id = $1`, [id])).rows[0];
async function payCash(id) {
  for (const status of ['confirmed', 'preparing', 'ready', 'served', 'paid']) {
    const r = await api(srv.base, 'PATCH', `/orders/${id}/status`, { token: owner, body: { status, payment_mode: 'cash' } });
    assert.equal(r.status, 200, `${status}: ${JSON.stringify(r.body)}`);
  }
}

test('app fee: ₹5 on app takeaway/delivery, nothing on dine-in; the café menu price is untouched', async () => {
  const dine = await row((await order(null)).id);
  assert.equal(dine.platform_fee, 0);
  assert.equal(dine.final_amount, 200);
  const take = await row((await order(null, { order_type: 'takeaway', table_number: undefined })).id);
  assert.equal(take.platform_fee, 5);
  assert.equal(take.final_amount, 205);
  const pub = await api(srv.base, 'GET', `/cafes/${cafe.slug}`);
  assert.deepEqual(pub.body.cafe.growth.first_visit, { percent: 15, max: 75, min_bill: 199 });
  assert.deepEqual(pub.body.cafe.growth.saving, { percent: 5, max: 25, min_bill: 199 });
  assert.equal(pub.body.cafe.growth.cashback, null);
  assert.equal(pub.body.cafe.growth.app_fee, 5);
});

test('savings come off the bill: 15% first visit, then 5% every order; DineVerse pays, the café pays nothing', async () => {
  const token = await account('9822200001');
  const perks = await api(srv.base, 'GET', `/customer-auth/perks/${cafe.slug}`, { headers: { 'x-customer-token': token } });
  assert.deepEqual(perks.body.perks.first_visit, { percent: 15, max: 75, min_bill: 199 });

  const first = await order(token, {}, '9822200001');
  let o = await row(first.id);
  assert.equal(o.fv, 30);             // 15% of ₹200, off the bill now
  assert.equal(o.saving, 0);          // never both on one order
  assert.equal(o.final_amount, 170);  // what the customer pays at the counter
  assert.equal(o.dv, 30);             // DineVerse pays it back to the café
  assert.equal(o.gf, 0);              // the café pays nothing for offers

  await payCash(first.id);
  await new Promise((r) => setTimeout(r, 300));
  o = await row(first.id);
  assert.equal(o.commission, 0);      // dine-in: no app fee, no growth fee
  assert.equal(o.earned, 0);          // no cashback credits any more

  // Second visit: the every-order saving instead
  const p2 = await api(srv.base, 'GET', `/customer-auth/perks/${cafe.slug}`, { headers: { 'x-customer-token': token } });
  assert.equal(p2.body.perks.first_visit, null);
  assert.deepEqual(p2.body.perks.saving, { percent: 5, max: 25, min_bill: 199 });
  o = await row((await order(token, {}, '9822200001')).id);
  assert.equal(o.fv, 0);
  assert.equal(o.saving, 10);         // 5% of ₹200
  assert.equal(o.final_amount, 190);
  assert.equal(o.dv, 10);

  // Credits a customer already had are still honoured
  const acct = (await srv.db.query(`SELECT id FROM customer_accounts WHERE phone LIKE '%9822200001'`)).rows[0];
  await srv.db.query(`INSERT INTO customer_credits (account_id, kind, amount) VALUES ($1, 'earn', 20)`, [acct.id]);
  o = await row((await order(token, { use_credits: true }, '9822200001')).id);
  assert.equal(o.saving, 10);
  assert.equal(o.used, 20);
  assert.equal(o.final_amount, 170);
});

test('offers are paid only from profit: no profit after running costs → no offers anywhere', async () => {
  // Running costs eat the whole ₹11,300 → profit ₹0 → budget ₹0
  await setGrowth({ ...SETTINGS, monthly_costs: 11300 });
  try {
    const token = await account('9877700007');
    const perks = await api(srv.base, 'GET', `/customer-auth/perks/${cafe.slug}`, { headers: { 'x-customer-token': token } });
    assert.equal(perks.body.perks.first_visit, null);
    assert.equal(perks.body.perks.saving, null);
    const pub = await api(srv.base, 'GET', `/cafes/${cafe.slug}`);
    assert.equal(pub.body.cafe.growth.first_visit, null);
    assert.equal(pub.body.cafe.growth.saving, null);
    const o = await row((await order(token, {}, '9877700007')).id);
    assert.equal(o.fv + o.saving, 0);
    assert.equal(o.final_amount, 200);

    // Profit ₹100 → budget ₹30, of which some is already spent this month
    await setGrowth({ ...SETTINGS, monthly_costs: 11200 });
    const stats = await api(srv.base, 'GET', '/admin/growth/stats', { token: adminToken() });
    assert.equal(stats.body.month.received, 11300);
    assert.equal(stats.body.month.profit, 100);
    assert.equal(stats.body.month.budget, 30);
    assert.ok(stats.body.month.budget_used > 30);   // already spent more than that
    const later = await row((await order(await account('9877700008'), {}, '9877700008')).id);
    assert.equal(later.fv + later.saving, 0);
  } finally {
    await setGrowth(SETTINGS);
  }
});

test('no first-visit offer again with a new account on the same phone, or for café staff', async () => {
  const again = await account('9822200002');
  assert.equal((await row((await order(again, {}, '9822200002')).id)).fv, 30);
  // A second account reusing that phone gets only the every-order saving
  const reuse = await account('9822200002');
  const r2 = await row((await order(reuse, {}, '9822200002')).id);
  assert.equal(r2.fv, 0);
  assert.equal(r2.saving, 10);

  const staff = await createStaff(srv.db, cafe.id, 'waiter');
  const insider = await account('9833300003', staff.email);
  const i1 = await row((await order(insider, {}, '9833300003')).id);
  assert.equal(i1.fv + i1.saving, 0);
  const ownerPhone = await account('9800000000');
  const i2 = await row((await order(ownerPhone, {}, '9844400004')).id);
  assert.equal(i2.fv + i2.saving, 0);
});

test('below the minimum bill there is no saving; guests get none', async () => {
  const cheap = await createMenuItem(srv.db, cafe.id, 'Tea', 50);
  const token = await account('9866600006');
  const r = await api(srv.base, 'POST', `/orders/cafe/${cafe.slug}/orders`, {
    headers: { 'x-customer-token': token },
    body: { customer_name: 'T', customer_phone: '+91 9866600006', table_number: '2', items: [{ menu_item_id: cheap.id, quantity: 1 }] },
  });
  assert.equal(r.status, 201);
  const o = await row(r.body.order.id);
  assert.equal(o.fv + o.saving, 0);
  assert.equal(o.gf, 0);
  const guest = await row((await order(null, {}, '9866600007')).id);
  assert.equal(guest.fv + guest.saving, 0);
});
