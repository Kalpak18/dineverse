// Growth: app fees (takeaway ₹8/₹12, delivery ₹12, dine-in ₹0) and the reward
// ladder (visit 1 ₹15, visit 2 unlocks ₹30, visit 3 uses it, then every 5th
// visit ₹30), paid by DineVerse from the offer pool (fees above ₹5 + 30% of
// profit, ₹500 always kept) — cafés pay nothing; insiders excluded.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, createCafe, createMenuItem, createStaff, login, adminToken } = require('./helpers');

let srv, cafe, item, big, owner;
const SETTINGS = {
  fees: { takeaway_low: 8, takeaway_high: 12, takeaway_cutoff: 299, delivery: 12, dine_in: 0 },
  keep_per_fee: 5,
  reserve: 500,
  ladder: {
    enabled: true, first_amount: 15, first_min: 199, unlock_amount: 30, unlock_min: 299, unlock_days: 14,
    stamp_every: 5, stamp_amount: 30, stamp_min: 199, visit_min: 99,
  },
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
  big = await createMenuItem(srv.db, cafe.id, 'Platter', 300);
  owner = (await login(srv.base, cafe.email)).token;
  // DineVerse received ₹11,300 this month (a café's subscription):
  // profit ₹10,000 after the ₹1,300 server → 30% = ₹3,000 for rewards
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
const accountId = async (phone) => (await srv.db.query(
  `SELECT id FROM customer_accounts WHERE phone LIKE $1 ORDER BY created_at DESC LIMIT 1`, [`%${phone}`])).rows[0].id;
async function order(token, extra = {}, phone = '9811111111', menuItem = item) {
  const r = await api(srv.base, 'POST', `/orders/cafe/${cafe.slug}/orders`, {
    headers: token ? { 'x-customer-token': token } : {},
    body: { customer_name: 'Asha', customer_phone: `+91 ${phone}`, table_number: '3', items: [{ menu_item_id: menuItem.id, quantity: 1 }], ...extra },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.order;
}
const row = async (id) => (await srv.db.query(
  `SELECT platform_fee::float, final_amount::float, discount_amount::float,
          credits_used::float AS used, growth_fee::float AS gf, instant_discount::float AS reward, ladder_key,
          platform_discount_amount::float AS dv, commission_amount::float AS commission, status
     FROM orders WHERE id = $1`, [id])).rows[0];
const perks = async (token) => (await api(srv.base, 'GET', `/customer-auth/perks/${cafe.slug}`,
  { headers: { 'x-customer-token': token } })).body.perks;
async function payCash(id) {
  for (const status of ['confirmed', 'preparing', 'ready', 'served', 'paid']) {
    const r = await api(srv.base, 'PATCH', `/orders/${id}/status`, { token: owner, body: { status, payment_mode: 'cash' } });
    assert.equal(r.status, 200, `${status}: ${JSON.stringify(r.body)}`);
  }
}
// Move a paid order back in time so it counts as a visit on another day
const backdate = (id, days) => srv.db.query(
  `UPDATE orders SET paid_at = NOW() - ($2 || ' days')::interval, created_at = NOW() - ($2 || ' days')::interval WHERE id = $1`,
  [id, String(days)]);
// A paid visit straight in the database (other days)
const visit = (acct, days, amount = 200) => srv.db.query(
  `INSERT INTO orders (cafe_id, customer_name, table_number, order_type, total_amount, final_amount, status,
                       customer_account_id, paid_at, created_at)
   VALUES ($1, 'Asha', '1', 'dine-in', $2, $2, 'paid', $3, NOW() - ($4 || ' days')::interval, NOW() - ($4 || ' days')::interval)`,
  [cafe.id, amount, acct, String(days)]);

test('app fee: takeaway ₹8 under ₹299 and ₹12 from ₹299; dine-in ₹0; the menu price is untouched', async () => {
  const dine = await row((await order(null)).id);
  assert.equal(dine.platform_fee, 0);
  assert.equal(dine.final_amount, 200);
  const small = await row((await order(null, { order_type: 'takeaway', table_number: undefined })).id);
  assert.equal(small.platform_fee, 8);
  assert.equal(small.final_amount, 208);
  const large = await row((await order(null, { order_type: 'takeaway', table_number: undefined }, '9811111111', big)).id);
  assert.equal(large.platform_fee, 12);
  assert.equal(large.final_amount, 312);
  const pub = await api(srv.base, 'GET', `/cafes/${cafe.slug}`);
  assert.deepEqual(pub.body.cafe.growth.fees, SETTINGS.fees);
  assert.equal(pub.body.cafe.growth.ladder.first_amount, 15);
  assert.equal(pub.body.cafe.growth.ladder.stamp_every, 5);
  assert.equal(pub.body.cafe.growth.cashback, null);
});

test('reward ladder: ₹15 first visit, visit 2 unlocks ₹30, visit 3 uses it; DineVerse pays, the café pays nothing', async () => {
  const token = await account('9822200001');
  let p = await perks(token);
  assert.equal(p.ladder.visits, 0);
  assert.deepEqual(p.ladder.reward, { key: 'first', amount: 15, min_bill: 199 });

  const first = await order(token, {}, '9822200001');
  let o = await row(first.id);
  assert.equal(o.reward, 15);           // off the bill now
  assert.equal(o.ladder_key, 'first');
  assert.equal(o.final_amount, 185);    // what the customer pays at the counter
  assert.equal(o.dv, 15);               // DineVerse pays it back to the café
  assert.equal(o.gf, 0);                // the café pays nothing for rewards

  // While that reward's order is open, no second reward
  p = await perks(token);
  assert.equal(p.ladder.pending, true);
  assert.equal(p.ladder.reward, null);
  assert.equal((await row((await order(token, {}, '9822200001')).id)).reward, 0);

  await payCash(first.id);
  await backdate(first.id, 3);
  // Visit 2: nothing off, it unlocks the voucher
  p = await perks(token);
  assert.equal(p.ladder.visits, 1);
  assert.equal(p.ladder.reward, null);
  const second = await order(token, {}, '9822200001');
  assert.equal((await row(second.id)).reward, 0);
  await payCash(second.id);
  await backdate(second.id, 2);

  // Visit 3: the ₹30 voucher, on bills of ₹299+
  p = await perks(token);
  assert.equal(p.ladder.visits, 2);
  assert.deepEqual(p.ladder.reward, { key: 'voucher', amount: 30, min_bill: 299 });
  assert.ok(p.ladder.voucher_until);
  assert.equal((await row((await order(token, {}, '9822200001')).id)).reward, 0); // ₹200 is under ₹299
  const third = await row((await order(token, {}, '9822200001', big)).id);
  assert.equal(third.reward, 30);
  assert.equal(third.ladder_key, 'voucher');
  assert.equal(third.final_amount, 270);
});

test('stamp card: every 5th visit from visit 4 is ₹30 off; one visit per café per day', async () => {
  const token = await account('9822200005');
  const acct = await accountId('9822200005');
  for (const d of [30, 29, 28, 27, 26, 25]) await visit(acct, d); // 6 visits
  let p = await perks(token);
  assert.equal(p.ladder.visits, 6);
  assert.deepEqual(p.ladder.stamps, { done: 3, every: 5 }); // visits 4, 5, 6 stamped
  assert.equal(p.ladder.reward, null);

  // Two more orders on the same day at the same café are still one visit
  await visit(acct, 24);
  await visit(acct, 24);
  p = await perks(token);
  assert.equal(p.ladder.visits, 7);
  assert.deepEqual(p.ladder.stamps, { done: 4, every: 5 });
  assert.deepEqual(p.ladder.reward, { key: 'stamp:5', amount: 30, min_bill: 199 });
  const o = await row((await order(token, {}, '9822200005')).id);
  assert.equal(o.reward, 30);
  assert.equal(o.ladder_key, 'stamp:5');

  // Small bills (under ₹99) are not visits
  const small = await account('9822200006');
  for (const d of [10, 9]) await visit(await accountId('9822200006'), d, 50);
  assert.equal((await perks(small)).ladder.visits, 0);
});

test('the ₹30 voucher runs out after 14 days', async () => {
  const token = await account('9822200007');
  const acct = await accountId('9822200007');
  await visit(acct, 40);
  await visit(acct, 20); // visit 2 was 20 days ago
  const p = await perks(token);
  assert.equal(p.ladder.visits, 2);
  // The voucher has run out; the unused first-visit ₹15 is still there for them
  assert.equal(p.ladder.reward.key, 'first');
  assert.equal(p.ladder.voucher_until, null);
});

test('offer pool: a fee under ₹5 adds nothing and never shrinks the pool', async () => {
  // 50 takeaway fees of ₹4 (add 0) + 10 of ₹12 (add 7 each) → pool ₹70
  await srv.db.query(
    `INSERT INTO orders (cafe_id, customer_name, table_number, order_type, total_amount, final_amount, status,
                         platform_fee, commission_amount, commission_status, commission_collected_at)
     SELECT $1::uuid, 'Y', 'Takeaway', 'takeaway', 104, 104, 'paid', 4, 4, 'collected', NOW() FROM generate_series(1, 50)
     UNION ALL
     SELECT $1::uuid, 'Y', 'Takeaway', 'delivery', 312, 312, 'paid', 12, 12, 'collected', NOW() FROM generate_series(1, 10)`,
    [cafe.id]);
  await setGrowth(SETTINGS);
  try {
    const stats = (await api(srv.base, 'GET', '/admin/growth/stats', { token: adminToken() })).body.month;
    assert.equal(stats.pool, 70);
  } finally {
    await srv.db.query(`DELETE FROM orders WHERE cafe_id = $1 AND customer_name = 'Y'`, [cafe.id]);
  }
});

test('offer pool: fees above ₹5 + 30% of profit; ₹500 always kept; empty pool → no rewards', async () => {
  // 100 collected takeaway fees of ₹12 → pool = ₹1,200 − 100 × ₹5 = ₹700
  await srv.db.query(
    `INSERT INTO orders (cafe_id, customer_name, table_number, order_type, total_amount, final_amount, status,
                         platform_fee, commission_amount, commission_status, commission_collected_at)
     SELECT $1, 'X', 'Takeaway', 'takeaway', 312, 312, 'paid', 12, 12, 'collected', NOW() FROM generate_series(1, 100)`,
    [cafe.id]);
  await setGrowth({ ...SETTINGS, monthly_costs: 11300 });
  try {
    // received ₹12,500 − pool ₹700 − costs ₹11,300 = profit ₹500 → 30% = ₹150
    const stats = (await api(srv.base, 'GET', '/admin/growth/stats', { token: adminToken() })).body.month;
    assert.equal(stats.pool, 700);
    assert.equal(stats.profit, 500);
    assert.equal(stats.from_profit, 150);
    assert.equal(stats.budget, 850);
    assert.equal(stats.reserve, 500);
    assert.equal(stats.usable, Math.max(0, Math.round((stats.budget - stats.budget_used - 500) * 100) / 100));

    // Reserve bigger than the pool: rewards stop, the café page hides them
    await setGrowth({ ...SETTINGS, monthly_costs: 11300, reserve: 100000 });
    const token = await account('9877700007');
    assert.equal((await perks(token)).ladder.reward, null);
    const pub = await api(srv.base, 'GET', `/cafes/${cafe.slug}`);
    assert.equal(pub.body.cafe.growth.ladder, null);
    const o = await row((await order(token, {}, '9877700007')).id);
    assert.equal(o.reward, 0);
    assert.equal(o.final_amount, 200);
  } finally {
    await srv.db.query(`DELETE FROM orders WHERE cafe_id = $1 AND customer_name = 'X'`, [cafe.id]);
    await setGrowth(SETTINGS);
  }
});

test('no first-visit ₹15 again with a new account on the same phone, or for café staff', async () => {
  const again = await account('9822200002');
  assert.equal((await row((await order(again, {}, '9822200002')).id)).reward, 15);
  const reuse = await account('9822200002');
  assert.equal((await row((await order(reuse, {}, '9822200002')).id)).reward, 0);

  const staff = await createStaff(srv.db, cafe.id, 'waiter');
  const insider = await account('9833300003', staff.email);
  assert.equal((await row((await order(insider, {}, '9833300003')).id)).reward, 0);
  const ownerPhone = await account('9800000000');
  assert.equal((await row((await order(ownerPhone, {}, '9844400004')).id)).reward, 0);
});

test('below the minimum bill there is no reward; guests get none; old credits still work', async () => {
  const cheap = await createMenuItem(srv.db, cafe.id, 'Tea', 50);
  const token = await account('9866600006');
  const r = await api(srv.base, 'POST', `/orders/cafe/${cafe.slug}/orders`, {
    headers: { 'x-customer-token': token },
    body: { customer_name: 'T', customer_phone: '+91 9866600006', table_number: '2', items: [{ menu_item_id: cheap.id, quantity: 1 }] },
  });
  assert.equal(r.status, 201);
  assert.equal((await row(r.body.order.id)).reward, 0);
  const guest = await row((await order(null, {}, '9866600007')).id);
  assert.equal(guest.reward, 0);

  const withCredits = await account('9866600008');
  await srv.db.query(`INSERT INTO customer_credits (account_id, kind, amount) VALUES ($1, 'earn', 20)`, [await accountId('9866600008')]);
  const o = await row((await order(withCredits, { use_credits: true }, '9866600008')).id);
  assert.equal(o.reward, 15);
  assert.equal(o.used, 20);
  assert.equal(o.final_amount, 165);
});

test('one offer per order: the café offer (paid by the café) or the DineVerse reward, never both', async () => {
  const mk = await api(srv.base, 'POST', '/offers', { token: owner, body: { name: 'Flat 20', offer_type: 'fixed', discount_value: 20 } });
  assert.equal(mk.status, 201, JSON.stringify(mk.body));
  const offerId = mk.body.offer.id;
  try {
    // Auto: café's ₹20 beats the ₹15 first-visit reward → café offer only
    let o = await row((await order(await account('9877700001'), {}, '9877700001')).id);
    assert.equal(o.discount_amount, 20);
    assert.equal(o.reward, 0);
    assert.equal(o.ladder_key, null);
    assert.equal(o.dv, 0);                         // DineVerse pays nothing: it's the café's offer
    // The skipped reward isn't lost: it is offered again next time
    const skipper = await account('9877700006');
    await order(skipper, { offer_choice: 'cafe' }, '9877700006');
    assert.equal((await perks(skipper)).ladder.reward.key, 'first');
    o = await row((await order(skipper, { offer_choice: 'dineverse' }, '9877700006')).id);
    assert.equal(o.ladder_key, 'first');

    // Customer taps Apply on the DineVerse reward → reward only, no café offer
    const placed = await order(await account('9877700002'), { offer_choice: 'dineverse' }, '9877700002');
    o = await row(placed.id);
    assert.equal(o.discount_amount, 15);
    assert.equal(o.reward, 15);
    assert.equal(o.ladder_key, 'first');
    const { rows: [x] } = await srv.db.query('SELECT offer_id FROM orders WHERE id = $1', [placed.id]);
    assert.equal(x.offer_id, null);

    // Café offer smaller than the reward → the reward wins on auto; 'cafe' keeps the café's
    await api(srv.base, 'PATCH', `/offers/${offerId}`, { token: owner, body: { discount_value: 10 } });
    o = await row((await order(await account('9877700003'), {}, '9877700003')).id);
    assert.equal(o.reward, 15);
    assert.equal(o.discount_amount, 15);
    o = await row((await order(await account('9877700004'), { offer_choice: 'cafe' }, '9877700004')).id);
    assert.equal(o.reward, 0);
    assert.equal(o.discount_amount, 10);
    assert.equal(o.dv, 0);

    // Guest (no account): just the café offer, as before
    o = await row((await order(null, {}, '9877700005')).id);
    assert.equal(o.discount_amount, 10);
  } finally {
    await api(srv.base, 'DELETE', `/offers/${offerId}`, { token: owner });
  }
});
