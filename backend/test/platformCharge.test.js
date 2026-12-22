// Platform charge: free 1 month, then a share of food sales by size (tables),
// capped monthly; settled with the café's DineVerse balance.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, createCafe, login, adminToken } = require('./helpers');

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });

async function cafeWith({ monthsAgo, tables }) {
  const cafe = await createCafe(srv.db);
  await srv.db.query(`UPDATE cafes SET created_at = NOW() - ($2 || ' months')::interval WHERE id = $1`, [cafe.id, monthsAgo]);
  for (let i = 1; i <= tables; i++) {
    await srv.db.query(`INSERT INTO cafe_tables (cafe_id, label) VALUES ($1, $2)`, [cafe.id, `T${i}`]);
  }
  return cafe;
}
// A paid bill last month (IST mid-month), with tax / app fee / tip that don't count
async function paidLastMonth(cafeId, food, { tax = 0, fee = 0, tip = 0 } = {}) {
  await srv.db.query(
    `INSERT INTO orders (cafe_id, customer_name, order_type, status, total_amount, tax_amount, platform_fee, tip_amount,
                         final_amount, payment_verified, paid_at, created_at, updated_at)
     VALUES ($1, 'A', 'dine-in', 'paid', $2, $3, $4, $5, $6, true,
             DATE_TRUNC('month', NOW() AT TIME ZONE 'Asia/Kolkata') - INTERVAL '15 days',
             DATE_TRUNC('month', NOW() AT TIME ZONE 'Asia/Kolkata') - INTERVAL '15 days',
             DATE_TRUNC('month', NOW() AT TIME ZONE 'Asia/Kolkata') - INTERVAL '15 days')`,
    [cafeId, food, tax, fee, tip, food + tax + fee + tip]);
}
const summary = async (cafe) => {
  const { token } = await login(srv.base, cafe.email);
  const r = await api(srv.base, 'GET', '/payments/commission', { token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};

test('new café: free for 1 month, nothing due', async () => {
  const cafe = await cafeWith({ monthsAgo: 0, tables: 4 });
  const s = await summary(cafe);
  assert.equal(s.platform_charge.free_months, 1);
  const days = (new Date(s.platform_charge.free_until) - Date.now()) / 864e5;
  assert.ok(days > 26 && days < 32, `free for ${days} days`);
  const older = await summary(await cafeWith({ monthsAgo: 2, tables: 4 }));
  assert.equal(older.platform_charge.in_free_period, false);
  assert.equal(s.platform_charge.in_free_period, true);
  assert.equal(s.platform_charge.due, 0);
  assert.equal(s.platform_charge.tier.pct, 2);
});

test('after the free months: 3% for a 10-table restaurant on food sales only, then settled by admin', async () => {
  const cafe = await cafeWith({ monthsAgo: 6, tables: 10 });
  await paidLastMonth(cafe.id, 10000, { tax: 500, fee: 12, tip: 50 });
  const s = await summary(cafe);
  assert.equal(s.platform_charge.in_free_period, false);
  assert.deepEqual(s.platform_charge.tier, { label: 'Growth', pct: 3, cap: 2999 });
  assert.equal(s.platform_charge.due, 300);       // 3% of ₹10,000 — not of tax, fee or tip
  assert.equal(s.net_balance, 300);               // café pays DineVerse

  const report = await api(srv.base, 'GET', '/admin/commission?status=all', { token: adminToken() });
  const mine = report.body.cafes.find((c) => c.id === cafe.id);
  assert.equal(mine.platform_charge_due, 300);
  assert.equal(mine.net_balance, 300);

  const collect = await api(srv.base, 'POST', '/admin/commission/collect',
    { token: adminToken(), body: { cafe_id: cafe.id, method: 'upi', payment_reference: 'UTR123456' } });
  assert.equal(collect.status, 200, JSON.stringify(collect.body));
  assert.equal(collect.body.net, 300);
  assert.equal((await summary(cafe)).platform_charge.due, 0);
});

test('Starter plan maximum: a busy small café never pays more than ₹1,499', async () => {
  const cafe = await cafeWith({ monthsAgo: 6, tables: 3 });
  await paidLastMonth(cafe.id, 200000);           // 2% would be ₹4,000
  assert.equal((await summary(cafe)).platform_charge.due, 1499);
});

test('size = most tables active during the month: switching tables off at month end does not lower the tier', async () => {
  const cafe = await cafeWith({ monthsAgo: 6, tables: 12 });     // Restaurant, 3%
  // Last month the café had 12; it switches 6 off now (this month)
  const { rows } = await srv.db.query('SELECT id FROM cafe_tables WHERE cafe_id = $1 LIMIT 6', [cafe.id]);
  await srv.db.query('UPDATE cafe_tables SET is_active = false WHERE id = ANY($1)', [rows.map((r) => r.id)]);
  const s = await summary(cafe);
  assert.equal(s.platform_charge.tables, 12);                      // this month still counts 12
  assert.equal(s.platform_charge.tier.pct, 3);
  const { rows: [log] } = await srv.db.query(
    `SELECT max_tables FROM cafe_size_log WHERE cafe_id = $1 ORDER BY month DESC LIMIT 1`, [cafe.id]);
  assert.equal(log.max_tables, 12);
});

test('cafés are told 7 days before the free months end, and on the day the charge starts', async () => {
  const soon = await createCafe(srv.db);
  const today = await createCafe(srv.db);
  const later = await createCafe(srv.db);
  const ist = (d) => srv.db.query(`SELECT ((NOW() AT TIME ZONE 'Asia/Kolkata')::date + $1::int)::date AS d`, [d]).then((r) => r.rows[0].d);
  await srv.db.query('UPDATE cafes SET platform_free_until = $2 WHERE id = $1', [soon.id, await ist(7)]);
  await srv.db.query('UPDATE cafes SET platform_free_until = $2 WHERE id = $1', [today.id, await ist(0)]);
  await srv.db.query('UPDATE cafes SET platform_free_until = $2 WHERE id = $1', [later.id, await ist(30)]);
  // Run the daily job the way the scheduler does, against the test database
  require('child_process').execFileSync('node', ['-e',
    "require('./src/services/platformCharge').freeEndingReminders(null).then(() => process.exit(0), (e) => { console.error(e); process.exit(1); })"],
    { cwd: require('path').join(__dirname, '..'), env: { ...process.env, DATABASE_URL: srv.db.options.connectionString }, stdio: 'pipe' });
  const types = async (id) => (await srv.db.query('SELECT type, body FROM notifications WHERE cafe_id = $1', [id])).rows;
  assert.equal((await types(soon.id))[0].type, 'free_period_ending');
  assert.match((await types(soon.id))[0].body, /2% of food sales/);
  assert.equal((await types(today.id))[0].type, 'free_period_ended');
  assert.equal((await types(later.id)).length, 0);
});
