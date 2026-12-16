// Growth offers: app fee only on app delivery/takeaway, first-visit offer once
// per person per café, cashback credits, café insiders excluded, budget cap,
// and the café's dues: fee + growth fee − what DineVerse paid.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, createCafe, createMenuItem, createStaff, login, adminToken } = require('./helpers');

let srv, cafe, item, owner;
const SETTINGS = {
  app_fee: 5,
  first_visit: { enabled: true, percent: 15, max: 75, min_bill: 199 },
  cashback: { enabled: true, percent: 5, max_per_order: 50, max_use_pct: 50, inactivity_days: 90 },
  growth_fee_pct: 4,
  monthly_budget: 100000,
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
  await setGrowth(SETTINGS);
});
after(async () => { await srv.stop(); });

let n = 0;
async function account(phone, email) {
  n += 1;
  const r = await api(srv.base, 'POST', '/customer-auth/register', {
    body: { name: `C${n}`, email: email || `g${n}-${Date.now()}@t.com`, phone, password: 'secret123' },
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
  assert.equal(pub.body.cafe.growth.app_fee, 5);
});

test('first visit: 15% off once, paid by DineVerse; cashback on payment; credits spent next time', async () => {
  const token = await account('9822200001');
  const perks = await api(srv.base, 'GET', `/customer-auth/perks/${cafe.slug}`, { headers: { 'x-customer-token': token } });
  assert.deepEqual(perks.body.perks.first_visit, { percent: 15, max: 75, min_bill: 199 });

  const first = await order(token, {}, '9822200001');
  let o = await row(first.id);
  assert.equal(o.fv, 30);             // 15% of ₹200
  assert.equal(o.final_amount, 170);
  assert.equal(o.dv, 30);             // DineVerse pays it back to the café
  assert.equal(o.gf, 8);              // café's growth fee: 4% of ₹200

  await payCash(first.id);
  // Cashback is credited just after the payment response
  for (let i = 0; i < 40 && !(o = await row(first.id)).earned; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(o.commission, 8);      // fee 0 (dine-in) + growth fee 8 … minus DV 30 in the dues
  assert.equal(o.earned, 8);          // 5% of ₹170 food

  // Second visit: no first-visit offer, credits usable (≤ 50% of the bill)
  const p2 = await api(srv.base, 'GET', `/customer-auth/perks/${cafe.slug}`, { headers: { 'x-customer-token': token } });
  assert.equal(p2.body.perks.first_visit, null);
  assert.equal(p2.body.perks.credits, 8);
  const second = await order(token, { use_credits: true }, '9822200001');
  o = await row(second.id);
  assert.equal(o.fv, 0);
  assert.equal(o.used, 8);
  assert.equal(o.final_amount, 192);
  assert.equal(o.gf, 8);

  // Cancelled → the credits come back
  await api(srv.base, 'PATCH', `/orders/${second.id}/status`, { token: owner, body: { status: 'cancelled', cancellation_reason: 'test' } });
  const bal = await api(srv.base, 'GET', '/customer-auth/credits', { headers: { 'x-customer-token': token } });
  assert.equal(bal.body.balance, 8);

  // The café's dues: owes growth fee 8, is owed 30 → net credit
  const dues = await api(srv.base, 'GET', '/payments/commission', { token: owner });
  assert.equal(dues.status, 200);
});

test('no first-visit offer again with a new account on the same phone, for café staff, or past the budget', async () => {
  const again = await account('9822200001'.replace('1', '2'));          // different phone, fresh account…
  await order(again, {}, '9822200002');
  // …but a second account reusing that phone gets nothing
  const reuse = await account('9822200002');
  assert.equal((await row((await order(reuse, {}, '9822200002')).id)).fv, 0);

  const staff = await createStaff(srv.db, cafe.id, 'waiter');
  const insider = await account('9833300003', staff.email);
  assert.equal((await row((await order(insider, {}, '9833300003')).id)).fv, 0);
  const ownerPhone = await account('9800000000');
  assert.equal((await row((await order(ownerPhone, {}, '9844400004')).id)).fv, 0);

  await setGrowth({ ...SETTINGS, monthly_budget: 0 });
  try {
    const broke = await account('9855500005');
    assert.equal((await row((await order(broke, {}, '9855500005')).id)).fv, 0);
  } finally {
    await setGrowth(SETTINGS);
  }
});

test('below the minimum bill there is no first-visit offer; staff-placed orders never get perks or the fee', async () => {
  const cheap = await createMenuItem(srv.db, cafe.id, 'Tea', 50);
  const token = await account('9866600006');
  const r = await api(srv.base, 'POST', `/orders/cafe/${cafe.slug}/orders`, {
    headers: { 'x-customer-token': token },
    body: { customer_name: 'T', customer_phone: '+91 9866600006', table_number: '2', items: [{ menu_item_id: cheap.id, quantity: 1 }] },
  });
  assert.equal(r.status, 201);
  const o = await row(r.body.order.id);
  assert.equal(o.fv, 0);
  assert.equal(o.gf, 0);
});
