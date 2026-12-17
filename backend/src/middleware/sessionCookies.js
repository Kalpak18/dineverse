// Logins live in httpOnly cookies, out of reach of page scripts.
//
// The web app keeps only a placeholder ("cookie.<expiry>.x") where the token
// used to be, and still sends it as before (Authorization: Bearer … or
// X-Customer-Token). The placeholder means "use my cookie". So each app only
// uses its own login: the café app's cookie is never picked up by a customer
// page on the same phone unless that page asks for it, and because the
// placeholder rides in a custom header, other websites can't make use of the
// cookies (the browser would have to ask our CORS rules first, which refuse
// them).
//
// Real tokens in the header still work (older open tabs, tests, scripts).
const jwt = require('jsonwebtoken');

const COOKIE = { OWNER: 'dv_s', STAFF: 'dv_s', ADMIN: 'dv_a', RIDER: 'dv_r', CUSTOMER: 'dv_c' };
const REFRESH = 'dv_sr';
const REFRESH_MS = 30 * 24 * 60 * 60 * 1000;   // matches refresh_tokens.expires_at
const KIND = { owner: ['dv_s', REFRESH], admin: ['dv_a'], rider: ['dv_r'], customer: ['dv_c'] };

const isPlaceholder = (t) => typeof t === 'string' && (t === 'cookie' || t.startsWith('cookie.'));
const placeholder = (exp, role) =>
  `cookie.${Buffer.from(JSON.stringify({ exp, role })).toString('base64url')}.x`;

function readCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const k = part.slice(0, i).trim();
    if (!k.startsWith('dv_')) continue;
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* bad cookie */ }
  }
  return out;
}
const cookiesOf = (req) => (req._dvCookies ||= readCookies(req.headers.cookie));

// 'lax' in production: www./business./rider. and api.dine-verse.com are one
// site, so the cookie goes along. Local tests run the apps on
// business.localhost etc., which browsers treat as separate sites — they set
// SESSION_COOKIE_SAMESITE=none.
const SAME_SITE = process.env.SESSION_COOKIE_SAMESITE === 'none' ? 'none' : 'lax';
const options = (req, maxAge) => ({
  httpOnly: true,
  secure: SAME_SITE === 'none' || req.secure || process.env.NODE_ENV === 'production',
  sameSite: SAME_SITE,
  path: '/',
  ...(maxAge != null ? { maxAge: Math.max(0, maxAge) } : {}),
});

// The token a request carries for this role: a real one from the header, or
// the role's cookie when the header holds the placeholder.
function tokenFrom(req, raw, role) {
  if (!raw) return null;
  if (!isPlaceholder(raw)) return raw;
  // The placeholder names the login it stands for: a café placeholder never
  // unlocks the admin cookie kept by the same browser, and so on.
  let claimed = null;
  try { claimed = JSON.parse(Buffer.from(raw.split('.')[1] || '', 'base64url').toString()).role; } catch { /* bare 'cookie' */ }
  if (claimed && COOKIE[claimed] !== COOKIE[role]) return null;
  return cookiesOf(req)[COOKIE[role]] || null;
}
const bearer = (req) => {
  const h = req.headers.authorization;
  return h && h.startsWith('Bearer ') ? h.slice(7) : null;
};

const wantsCookies = (req) =>
  req.get('x-dv-session') === 'cookie' ||
  isPlaceholder(bearer(req)) || isPlaceholder(req.get('x-customer-token')) ||
  Object.keys(cookiesOf(req)).length > 0;

// Login role of a token we issued, or null (email-verify tokens etc. have none)
function loginRole(token) {
  let d;
  try { d = jwt.verify(token, process.env.JWT_SECRET); } catch { return null; }
  const role = d.role;
  if (!COOKIE[role]) return null;
  if ((role === 'OWNER' || role === 'STAFF') && !d.cafeId) return null;
  return { role, exp: d.exp };
}

function setLogin(req, res, token, refreshToken) {
  const r = loginRole(token);
  if (!r) return null;
  res.cookie(COOKIE[r.role], token, options(req, r.exp * 1000 - Date.now()));
  if (refreshToken && !isPlaceholder(refreshToken) && COOKIE[r.role] === 'dv_s') {
    res.cookie(REFRESH, refreshToken, options(req, REFRESH_MS));
  }
  return placeholder(r.exp, r.role);
}

// Any response carrying a login token: move it into the cookie and send the
// placeholder instead, so scripts on the page never see the real thing.
function sessionCookies(req, res, next) {
  const json = res.json.bind(res);
  res.json = (body) => {
    if (body && typeof body === 'object' && typeof body.token === 'string' &&
        !isPlaceholder(body.token) && wantsCookies(req)) {
      const ph = setLogin(req, res, body.token, body.refreshToken);
      if (ph) {
        body = { ...body, token: ph };
        if (typeof body.refreshToken === 'string') body.refreshToken = 'cookie';
      }
    }
    return json(body);
  };
  next();
}

// POST /api/session/adopt — a browser still holding real tokens from before
// this change hands them over once; they become cookies.
function adopt(req, res) {
  const out = {};
  const b = req.body || {};
  if (b.owner?.token) out.owner = { token: setLogin(req, res, b.owner.token, b.owner.refreshToken) };
  // An expired owner token can still come back through its refresh token
  if (b.owner?.refreshToken && !isPlaceholder(b.owner.refreshToken) && /^[a-f0-9]{64,256}$/.test(b.owner.refreshToken)) {
    res.cookie(REFRESH, b.owner.refreshToken, options(req, REFRESH_MS));
    out.owner = { token: out.owner?.token || placeholder(0, 'OWNER'), refreshToken: 'cookie' };
  }
  for (const k of ['admin', 'rider', 'customer']) {
    if (b[k]?.token) {
      const ph = setLogin(req, res, b[k].token);
      if (ph && JSON.parse(Buffer.from(ph.split('.')[1], 'base64url')).role === k.toUpperCase()) out[k] = { token: ph };
    }
  }
  res.json({ success: true, ...out });
}

// POST /api/session/logout { kind } — clears that app's cookies (and ends the
// café refresh token, so a copied cookie stops working too)
async function logout(req, res) {
  const kind = KIND[req.body?.kind] ? req.body.kind : null;
  if (!kind) return res.status(400).json({ success: false, message: 'Unknown session' });
  if (kind === 'owner') {
    const rt = cookiesOf(req)[REFRESH];
    if (rt) {
      try { await require('../config/database').query('UPDATE refresh_tokens SET revoked = TRUE WHERE token = $1', [rt]); } catch { /* still clear */ }
    }
  }
  for (const name of KIND[kind]) res.clearCookie(name, options(req));
  res.json({ success: true });
}

module.exports = {
  sessionCookies, tokenFrom, bearer, isPlaceholder, cookiesOf, adopt, logout, REFRESH, COOKIE,
};
