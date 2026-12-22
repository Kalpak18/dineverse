// Login & security: a café set up by someone else is handed over — the owner
// changes the email (code to the new one) and the password.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, createCafe, createStaff, login } = require('./helpers');
const PASSWORD = 'pass1234'; // what createCafe and createStaff set

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });

const call = (path, token, body) => api(srv.base, 'POST', `/auth/${path}`, { token, body });
const tryLogin = (identifier, password) => api(srv.base, 'POST', '/auth/login', { body: { identifier, password } });
const me = (token) => api(srv.base, 'GET', '/auth/me', { token });
const code = async (cafe, email) => (await srv.db.query('SELECT otp FROM otp_codes WHERE key = $1', [`change_email:${cafe.id}:${email}`])).rows[0]?.otp;
const fresh = (n) => `new-${n}-${Date.now()}@t.com`;

test('change email: needs the password and the code sent to the new address', async () => {
  const cafe = await createCafe(srv.db);
  const { token } = await login(srv.base, cafe.email);
  const email = fresh('a');

  const wrong = await call('change-email/send', token, { email, current_password: 'nope' });
  assert.equal(wrong.status, 400); // not 401: that would log the page out
  assert.equal(await code(cafe, email), undefined);

  assert.equal((await call('change-email/send', token, { email: ` ${email.toUpperCase()} `, current_password: PASSWORD })).status, 200);
  assert.equal((await call('change-email/send', token, { email, current_password: PASSWORD })).status, 429);
  const otp = await code(cafe, email);
  assert.match(otp, /^\d{6}$/);
  const bad = otp === '111111' ? '222222' : '111111';
  assert.equal((await call('change-email/confirm', token, { email, otp: bad })).status, 400);
  assert.equal((await call('change-email/confirm', token, { email: fresh('other'), otp })).status, 400); // code is for one address

  // another café can't use this code
  const thief = await createCafe(srv.db);
  const t = await login(srv.base, thief.email);
  assert.equal((await call('change-email/confirm', t.token, { email, otp })).status, 400);

  await srv.db.query(`INSERT INTO otp_codes (key, otp, expires_at) VALUES ($1, '333333', NOW() + INTERVAL '5 minutes')`, [`reset:${cafe.email}`]);
  const done = await call('change-email/confirm', token, { email, otp });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.email, email);
  assert.equal((await tryLogin(cafe.email, PASSWORD)).status, 401);
  assert.equal((await tryLogin(email, PASSWORD)).status, 200);
  assert.equal((await me(token)).body.cafe.email, email);
  assert.equal((await call('change-email/confirm', token, { email, otp })).status, 400); // single use
  assert.notEqual((await api(srv.base, 'POST', '/auth/reset-password', { body: { email: cafe.email, otp: '333333', password: 'stolen1234' } })).status, 200);
});

test('change email: refuses addresses that are someone else\'s login', async () => {
  const cafe = await createCafe(srv.db);
  const other = await createCafe(srv.db, { is_active: false });
  const staff = await createStaff(srv.db, cafe.id, 'cashier');
  const { token } = await login(srv.base, cafe.email);
  for (const email of [other.email, staff.email]) {
    assert.equal((await call('change-email/send', token, { email, current_password: PASSWORD })).status, 409, email);
  }
  assert.equal((await call('change-email/send', token, { email: cafe.email, current_password: PASSWORD })).status, 400);
  assert.equal((await call('change-email/send', token, { email: 'not-an-email', current_password: PASSWORD })).status, 400);

  // taken while the code was on its way
  const email = fresh('race');
  await call('change-email/send', token, { email, current_password: PASSWORD });
  await createCafe(srv.db, { email });
  assert.equal((await call('change-email/confirm', token, { email, otp: await code(cafe, email) })).status, 409);
});

test('change password: other devices and outlets are signed out, this one and staff stay', async () => {
  const cafe = await createCafe(srv.db);
  const outlet = await createCafe(srv.db, { parent_cafe_id: cafe.id });
  const staff = await createStaff(srv.db, cafe.id, 'kitchen');
  const here = await login(srv.base, cafe.email);
  const there = await login(srv.base, cafe.email);
  const atOutlet = (await api(srv.base, 'POST', `/auth/outlets/switch/${outlet.id}`, { token: there.token })).body;
  const st = await login(srv.base, staff.email);
  const body = (current_password, new_password) => ({ current_password, new_password });

  assert.equal((await call('change-password', here.token, body('nope', 'brand-new-1'))).status, 400);
  assert.equal((await call('change-password', here.token, body(PASSWORD, 'short'))).status, 400);
  assert.equal((await call('change-password', here.token, body(PASSWORD, PASSWORD))).status, 400);
  assert.equal((await call('change-password', st.token, body(PASSWORD, 'brand-new-1'))).status, 403);
  assert.equal((await call('change-password', '', body(PASSWORD, 'brand-new-1'))).status, 401);

  const done = await call('change-password', here.token, body(PASSWORD, 'brand-new-1'));
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal((await me(done.body.token)).status, 200);
  assert.equal((await me(st.token)).status, 200);
  for (const t of [here.token, there.token, atOutlet.token]) assert.equal((await me(t)).status, 401);
  for (const r of [there.refreshToken, atOutlet.refreshToken]) {
    assert.equal((await api(srv.base, 'POST', '/auth/refresh', { body: { refreshToken: r } })).status, 401);
  }
  assert.equal((await tryLogin(cafe.email, PASSWORD)).status, 401);
  assert.equal((await tryLogin(cafe.email, 'brand-new-1')).status, 200);
});
