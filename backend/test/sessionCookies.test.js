// Logins as httpOnly cookies: the page only ever sees a placeholder, the
// cookie works only when the app asks for it, refresh rotates it, logout ends
// it, and a browser still holding old tokens hands them over once.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, createCafe, adminToken } = require('./helpers');

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });

// A tiny browser: keeps cookies between calls
function browser() {
  const jar = {};
  const call = async (method, path, { body, headers = {} } = {}) => {
    const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(`${srv.base}/api${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(cookie && { cookie }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.getSetCookie();
    for (const c of set) {
      const [kv] = c.split(';');
      const [k, ...v] = kv.split('=');
      if (/Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(c)) delete jar[k]; else jar[k] = v.join('=');
    }
    const text = await res.text();
    let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed, text, set };
  };
  return { jar, call };
}
const COOKIE_MODE = { 'x-dv-session': 'cookie' };

test('login → cookie only; placeholder needed to use it; refresh rotates; logout ends it', async () => {
  const cafe = await createCafe(srv.db);
  const b = browser();
  const login = await b.call('POST', '/auth/login', { body: { identifier: cafe.email, password: 'pass1234' }, headers: COOKIE_MODE });
  assert.equal(login.status, 200);
  assert.match(login.body.token, /^cookie\./);
  assert.equal(login.body.refreshToken, 'cookie');
  assert.doesNotMatch(login.text, /eyJhbGci/);                              // no real token in what the page sees
  const setCookies = login.set.join('\n');
  assert.match(setCookies, /dv_s=.*HttpOnly/i);
  assert.match(setCookies, /dv_sr=.*HttpOnly/i);
  assert.match(setCookies, /SameSite=Lax/i);
  const exp = JSON.parse(Buffer.from(login.body.token.split('.')[1], 'base64url')).exp;
  assert.ok(exp * 1000 > Date.now());                                   // app can still plan its renewals

  const ph = { authorization: `Bearer ${login.body.token}` };
  assert.equal((await b.call('GET', '/auth/me', { headers: ph })).status, 200);
  assert.equal((await b.call('GET', '/auth/me')).status, 401);          // cookie alone isn't enough
  const stranger = browser();
  assert.equal((await stranger.call('GET', '/auth/me', { headers: ph })).status, 401);  // placeholder alone isn't either

  const oldRefresh = b.jar.dv_sr;
  const r = await b.call('POST', '/auth/refresh', { body: { refreshToken: 'cookie' }, headers: COOKIE_MODE });
  assert.equal(r.status, 200);
  assert.match(r.body.token, /^cookie\./);
  assert.notEqual(b.jar.dv_sr, oldRefresh);                             // rotated
  const replay = browser(); replay.jar.dv_sr = oldRefresh;
  assert.equal((await replay.call('POST', '/auth/refresh', { body: { refreshToken: 'cookie' }, headers: COOKIE_MODE })).status, 401);
  // Refresh without the header can't pull a real token out of the cookie
  const bare = await b.call('POST', '/auth/refresh', { body: {} });
  assert.equal(bare.status, 400);
  assert.doesNotMatch(bare.text, /eyJhbGci/);

  const lastRefresh = b.jar.dv_sr;
  assert.equal((await b.call('POST', '/session/logout', { body: { kind: 'owner' }, headers: COOKIE_MODE })).status, 200);
  assert.equal(b.jar.dv_s, undefined);
  assert.equal((await b.call('GET', '/auth/me', { headers: ph })).status, 401);
  const copied = browser(); copied.jar.dv_sr = lastRefresh;              // a copied cookie is dead too
  assert.equal((await copied.call('POST', '/auth/refresh', { body: { refreshToken: 'cookie' }, headers: COOKIE_MODE })).status, 401);
});

test('old logins move over once; real tokens in the header keep working', async () => {
  const cafe = await createCafe(srv.db);
  const plain = browser();
  const old = await plain.call('POST', '/auth/login', { body: { identifier: cafe.email, password: 'pass1234' } });
  assert.match(old.body.token, /^eyJ/);                                 // older app: unchanged
  assert.equal((await plain.call('GET', '/auth/me', { headers: { authorization: `Bearer ${old.body.token}` } })).status, 200);

  const b = browser();
  const a = await b.call('POST', '/session/adopt', { headers: COOKIE_MODE, body: {
    owner: { token: old.body.token, refreshToken: old.body.refreshToken },
    admin: { token: adminToken() },
    rider: { token: old.body.token },                                   // wrong kind: refused
  } });
  assert.equal(a.status, 200);
  assert.match(a.body.owner.token, /^cookie\./);
  assert.equal(a.body.owner.refreshToken, 'cookie');
  assert.match(a.body.admin.token, /^cookie\./);
  assert.equal(a.body.rider, undefined);
  assert.doesNotMatch(a.text, /eyJhbGci/);
  assert.equal((await b.call('GET', '/auth/me', { headers: { authorization: `Bearer ${a.body.owner.token}` } })).status, 200);
  assert.equal((await b.call('GET', '/admin/commission', { headers: { authorization: `Bearer ${a.body.admin.token}` } })).status, 200);
  // The café cookie never counts as an admin login
  assert.equal((await b.call('GET', '/admin/commission', { headers: { authorization: `Bearer ${a.body.owner.token}` } })).status, 401);
});
