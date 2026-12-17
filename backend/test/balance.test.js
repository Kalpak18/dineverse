// Clear balance: one balance both sides see; café says "I've paid", admin
// confirms (or "not received"); clearing starts a new count at zero and keeps
// history; DineVerse paying the café works the same way; reminders notify.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, createCafe, login, adminToken } = require('./helpers');

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });

async function paidOrder(cafeId, { fee = 0, reward = 0, status = 'cash_due' }) {
  await srv.db.query(
    `INSERT INTO orders (cafe_id, customer_name, order_type, status, total_amount, final_amount, platform_fee,
                         commission_amount, commission_status, platform_discount_amount, payment_verified, paid_at)
     VALUES ($1, 'A', 'takeaway', 'paid', 200, $2, $3, $3, $4, $5, true, NOW())`,
    [cafeId, 200 + fee - reward, fee, status, reward]);
}
const owner = async (cafe) => (await login(srv.base, cafe.email)).token;
const mine = async (token) => (await api(srv.base, 'GET', '/payments/commission', { token })).body;
const adminRow = async (cafeId) => (await api(srv.base, 'GET', '/admin/commission', { token: adminToken() }))
  .body.cafes.find((c) => c.id === cafeId);
const notes = async (cafeId) => (await srv.db.query(
  'SELECT type, title FROM notifications WHERE cafe_id = $1 ORDER BY created_at', [cafeId])).rows;

test('café owes: "I\'ve paid" → not received → paid again → cleared; new count starts; history kept', async () => {
  const cafe = await createCafe(srv.db, { upi_id: 'cafe@okaxis' });
  await paidOrder(cafe.id, { fee: 12 });
  await paidOrder(cafe.id, { fee: 8 });
  await paidOrder(cafe.id, { fee: 8, reward: 15 });                     // counter reward credited
  await paidOrder(cafe.id, { reward: 3, status: 'auto_deducted' });    // online reward credited
  const token = await owner(cafe);
  let me = await mine(token);
  assert.equal(me.balance.net, 10);                                    // 28 fees − 18 rewards
  assert.equal(me.net_balance, 10);
  assert.equal((await adminRow(cafe.id)).net_balance, 10);              // same number on both sides

  const claim = () => api(srv.base, 'POST', '/payments/commission/notify',
    { token, body: { amount: 10, reference: '412345678901', method: 'upi' } });
  assert.equal((await claim()).status, 201);
  const row = await adminRow(cafe.id);
  assert.equal(row.pending_claim.amount, 10);
  assert.equal(row.pending_claim.reference, '412345678901');

  // Money never arrived
  const rej = await api(srv.base, 'POST', `/admin/commission/claims/${row.pending_claim.id}/reject`, { token: adminToken() });
  assert.equal(rej.status, 200);
  assert.equal((await mine(token)).balance.pending_claim, null);
  assert.ok((await notes(cafe.id)).some((n) => n.type === 'balance_claim_rejected'));

  // Paid again; admin confirms → cleared
  assert.equal((await claim()).status, 201);
  const done = await api(srv.base, 'POST', '/admin/commission/collect',
    { token: adminToken(), body: { cafe_id: cafe.id, payment_reference: '412345678901', method: 'upi' } });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.net, 10);
  me = await mine(token);
  assert.equal(me.balance.net, 0);
  assert.equal(me.balance.pending_claim, null);
  assert.equal(me.history.length, 1);
  assert.equal(me.history[0].net, 10);
  assert.ok((await notes(cafe.id)).some((n) => n.type === 'balance_cleared'));

  // New count: a fresh order after clearing
  await paidOrder(cafe.id, { fee: 12 });
  assert.equal((await mine(token)).balance.net, 12);
  // Nothing to clear twice
  await api(srv.base, 'POST', '/admin/commission/collect', { token: adminToken(), body: { cafe_id: cafe.id } });
  assert.equal((await api(srv.base, 'POST', '/admin/commission/collect', { token: adminToken(), body: { cafe_id: cafe.id } })).status, 404);
});

test('DineVerse owes the café: paid by UPI, cleared, the café is told; reminders reach cafés with a balance', async () => {
  const cafe = await createCafe(srv.db, { upi_id: 'other@okhdfc' });
  await paidOrder(cafe.id, { fee: 0, reward: 30 });
  const token = await owner(cafe);
  assert.equal((await mine(token)).balance.net, -30);
  assert.equal((await mine(token)).dineverse_owes_owner, 30);

  const r = await api(srv.base, 'POST', '/admin/commission/remind', { token: adminToken(), body: { cafe_id: cafe.id } });
  assert.equal(r.body.sent, 1);
  assert.ok((await notes(cafe.id)).some((n) => n.type === 'balance_credit' && /30\.00/.test(n.title)));

  const paid = await api(srv.base, 'POST', '/admin/commission/collect',
    { token: adminToken(), body: { cafe_id: cafe.id, payment_reference: 'UTR998877', method: 'upi' } });
  assert.equal(paid.body.net, -30);
  const me = await mine(token);
  assert.equal(me.balance.net, 0);
  assert.equal(me.history[0].net, -30);
  assert.ok((await notes(cafe.id)).some((n) => n.title === 'DineVerse paid you ₹30.00'));

  // Nothing pending → no reminder
  assert.equal((await api(srv.base, 'POST', '/admin/commission/remind', { token: adminToken(), body: { cafe_id: cafe.id } })).body.sent, 0);
});

test('payment screenshots: only the café\'s own, kept with the history, removed after 90 days', async () => {
  const cafe = await createCafe(srv.db, { upi_id: 'pics@okaxis' });
  const other = await createCafe(srv.db);
  await paidOrder(cafe.id, { fee: 12 });
  const token = await owner(cafe);
  const key = (c) => `payment-proofs/${c.id}/${require('crypto').randomUUID()}.jpg`;

  // A screenshot path from another café is refused
  const bad = await api(srv.base, 'POST', '/payments/commission/notify',
    { token, body: { amount: 12, reference: '412345678901', proof_key: key(other) } });
  assert.equal(bad.status, 400);

  const mine1 = key(cafe);
  assert.equal((await api(srv.base, 'POST', '/payments/commission/notify',
    { token, body: { amount: 12, reference: '412345678901', proof_key: mine1 } })).status, 201);
  const adminKey = key(cafe);
  const done = await api(srv.base, 'POST', '/admin/commission/collect',
    { token: adminToken(), body: { cafe_id: cafe.id, method: 'upi', proof_key: adminKey } });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const { rows: [s] } = await srv.db.query(
    'SELECT cafe_proof_key, admin_proof_key, payment_reference FROM commission_settlements WHERE cafe_id = $1', [cafe.id]);
  assert.deepEqual(s, { cafe_proof_key: mine1, admin_proof_key: adminKey, payment_reference: '412345678901' });

  // 91 days later the daily cleanup removes the screenshots and the closed claim; the money record stays
  await srv.db.query(`UPDATE commission_settlements SET settled_at = NOW() - INTERVAL '91 days' WHERE cafe_id = $1`, [cafe.id]);
  await srv.db.query(`UPDATE balance_claims SET created_at = NOW() - INTERVAL '91 days' WHERE cafe_id = $1`, [cafe.id]);
  require('child_process').execFileSync('node', ['-e',
    "require('./src/services/paymentProofs').cleanup().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); })"],
    { cwd: require('path').join(__dirname, '..'), env: { ...process.env, DATABASE_URL: srv.db.options.connectionString, AWS_ACCESS_KEY_ID: '' }, stdio: 'pipe' });
  const { rows: [after] } = await srv.db.query(
    'SELECT cafe_proof_key, admin_proof_key, net_amount::float AS net FROM commission_settlements WHERE cafe_id = $1', [cafe.id]);
  assert.deepEqual(after, { cafe_proof_key: null, admin_proof_key: null, net: 12 });
  const { rows: claims } = await srv.db.query('SELECT 1 FROM balance_claims WHERE cafe_id = $1', [cafe.id]);
  assert.equal(claims.length, 0);
});
