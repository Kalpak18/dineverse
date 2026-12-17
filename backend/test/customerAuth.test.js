// Customer accounts: sign up with an email code, log in, forgot password by
// email code, orders follow the account, other phones are signed out on reset,
// old accounts verify once to get savings, and the free email plan is guarded.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, createCafe, createMenuItem, placeOrder } = require('./helpers');

let srv, cafe, item;
before(async () => {
  srv = await startServer();
  cafe = await createCafe(srv.db);
  item = await createMenuItem(srv.db, cafe.id);
});
after(async () => { await srv.stop(); });

const email = `cust-${Date.now()}@t.com`;
const ca = (method, path, opts) => api(srv.base, method, `/customer-auth${path}`, opts);
const as = (token) => ({ 'x-customer-token': token });
const codeFor = async (key) => (await srv.db.query('SELECT otp FROM otp_codes WHERE key = $1', [key])).rows[0]?.otp;

test('sign up needs the emailed code; duplicate refused; log in with wrong / right password', async () => {
  const body = { name: 'Priya', email: email.toUpperCase(), phone: '9822222222', password: 'secret123' };
  // No code, no account
  assert.equal((await ca('POST', '/register', { body })).status, 400);
  assert.equal((await ca('POST', '/signup-code', { body: { email: 'not-an-email' } })).status, 400);
  assert.equal((await ca('POST', '/signup-code', { body: { email } })).status, 200);
  assert.equal((await ca('POST', '/signup-code', { body: { email } })).status, 429);   // 60s between codes
  const code = await codeFor(`customer_signup:${email}`);
  assert.match(code, /^\d{6}$/);
  assert.equal((await ca('POST', '/register', { body: { ...body, phone: '98222', code } })).status, 400);
  assert.equal((await ca('POST', '/register', { body: { ...body, code: code === '000000' ? '111111' : '000000' } })).status, 400);
  const r = await ca('POST', '/register', { body: { ...body, code } });
  assert.equal(r.status, 201);
  assert.equal(r.body.customer.phone, '+91 9822222222');
  assert.equal(r.body.customer.email, email);
  assert.equal(r.body.customer.email_verified, true);
  assert.equal((await ca('POST', '/signup-code', { body: { email } })).status, 409);   // already has an account
  const dup = await ca('POST', '/register', { body: { name: 'X', email, phone: '9822222222', password: 'secret123', code } });
  assert.equal(dup.status, 400);   // code was single-use
  assert.equal((await ca('POST', '/login', { body: { email, password: 'wrongpass' } })).status, 401);
  const ok = await ca('POST', '/login', { body: { email, password: 'secret123' } });
  assert.equal(ok.status, 200);
  const me = await ca('GET', '/me', { headers: as(ok.body.token) });
  assert.equal(me.body.customer.name, 'Priya');
});

test('orders join the account: new ones directly, older ones by claim', async () => {
  const { body: { token } } = await ca('POST', '/login', { body: { email, password: 'secret123' } });
  const guest = await placeOrder(srv.base, cafe.slug, item.id);
  const { body } = await api(srv.base, 'POST', `/orders/cafe/${cafe.slug}/orders`, {
    headers: as(token),
    body: { customer_name: 'Priya', table_number: '3', items: [{ menu_item_id: item.id, quantity: 1 }] },
  });
  let list = await ca('GET', '/orders', { headers: as(token) });
  assert.deepEqual(list.body.orders.map((o) => o.id), [body.order.id]);
  assert.equal(list.body.orders[0].cafe_slug, cafe.slug);

  // A wrong secret claims nothing; the right one claims the guest order
  assert.equal((await ca('POST', '/claim-orders', { headers: as(token), body: { orders: [{ id: guest.id, customer_token: 'nope' }] } })).body.claimed, 0);
  assert.equal((await ca('POST', '/claim-orders', { headers: as(token), body: { orders: [{ id: guest.id, customer_token: guest.customer_token }] } })).body.claimed, 1);
  list = await ca('GET', '/orders', { headers: as(token) });
  assert.equal(list.body.orders.length, 2);
  assert.equal((await ca('GET', '/orders')).status, 401);
});

test('forgot password: same answer for unknown email, code resets and signs out other phones', async () => {
  const { body: { token: old } } = await ca('POST', '/login', { body: { email, password: 'secret123' } });
  const unknown = await ca('POST', '/forgot-password', { body: { email: 'nobody@t.com' } });
  const known = await ca('POST', '/forgot-password', { body: { email } });
  assert.equal(unknown.status, 200);
  assert.equal(known.body.message, unknown.body.message);
  const { rows: [{ otp }] } = await srv.db.query(`SELECT otp FROM otp_codes WHERE key = $1`, [`customer_reset:${email}`]);

  assert.equal((await ca('POST', '/reset-password', { body: { email, code: '000000', password: 'newpass123' } })).status, 400);
  const r = await ca('POST', '/reset-password', { body: { email, code: otp, password: 'newpass123' } });
  assert.equal(r.status, 200);
  assert.ok(r.body.token);
  assert.equal((await ca('GET', '/me', { headers: as(old) })).status, 401);         // old phone signed out
  assert.equal((await ca('POST', '/login', { body: { email, password: 'secret123' } })).status, 401);
  assert.equal((await ca('POST', '/login', { body: { email, password: 'newpass123' } })).status, 200);
  // code is single-use
  assert.equal((await ca('POST', '/reset-password', { body: { email, code: otp, password: 'another123' } })).status, 400);
});

test('an account made before email codes verifies once, then gets DineVerse savings', async () => {
  // Offers on: income this month (profit after running costs)
  await srv.db.query(
    `INSERT INTO payments (cafe_id, razorpay_order_id, amount_paise, plan_type, status)
     VALUES ($1, 'order_verify_test', 1000000, 'yearly', 'completed')`, [cafe.id]);
  const old = `old-${Date.now()}@t.com`;
  await srv.db.query(
    `INSERT INTO customer_accounts (name, email, phone, password_hash) VALUES ('Old', $1, '+91 9811100000',
       (SELECT password_hash FROM customer_accounts WHERE email = $2))`, [old, email]);
  const { body: { token, customer } } = await ca('POST', '/login', { body: { email: old, password: 'newpass123' } });
  assert.equal(customer.email_verified, false);

  let perks = await ca('GET', `/perks/${cafe.slug}`, { headers: as(token) });
  assert.equal(perks.body.perks.needs_verification, true);
  assert.equal(perks.body.perks.first_visit, null);
  assert.equal(perks.body.perks.saving, null);

  assert.equal((await ca('POST', '/verify-email/send', { headers: as(token) })).status, 200);
  assert.equal((await ca('POST', '/verify-email', { headers: as(token), body: { code: '12' } })).status, 400);
  const code = await codeFor(`customer_verify:${old}`);
  const v = await ca('POST', '/verify-email', { headers: as(token), body: { code } });
  assert.equal(v.status, 200);
  assert.equal(v.body.customer.email_verified, true);

  perks = await ca('GET', `/perks/${cafe.slug}`, { headers: as(token) });
  assert.equal(perks.body.perks.needs_verification, false);
  assert.ok(perks.body.perks.first_visit);
});

test('free email plan: once today\'s 100 are used, codes say so clearly instead of failing silently', async () => {
  const mail = await startServer({ RESEND_API_KEY: 're_test_not_sent' });
  try {
    await mail.db.query(`INSERT INTO email_daily (day, sent) VALUES ((NOW() AT TIME ZONE 'UTC')::date, 100)`);
    const r = await api(mail.base, 'POST', '/customer-auth/signup-code', { body: { email: `limit-${Date.now()}@t.com` } });
    assert.equal(r.status, 503);
    assert.match(r.body.message, /daily limit/);
    const { rows: [d] } = await mail.db.query(`SELECT sent, skipped FROM email_daily WHERE day = (NOW() AT TIME ZONE 'UTC')::date`);
    assert.equal(d.sent, 100);       // nothing went out
    assert.equal(d.skipped, 1);
  } finally {
    await mail.stop();
  }
});
