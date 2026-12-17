// Logins are kept by the server as httpOnly cookies, which page scripts can't
// read. Local storage holds only a placeholder ("cookie.<expiry>.x") that
// tells the server "use my cookie" — see backend middleware/sessionCookies.js.
import axios from 'axios';

const BASE = import.meta.env.VITE_API_URL || '/api';
export const isPlaceholder = (t) => typeof t === 'string' && t.startsWith('cookie');
const isRealToken = (t) => typeof t === 'string' && !isPlaceholder(t) && t.split('.').length === 3;

// Every axios instance: send cookies, and ask for cookie logins on writes
// (writes are already checked by the browser first, so this costs nothing).
export function withCookies(instance) {
  instance.defaults.withCredentials = true;
  instance.interceptors.request.use((config) => {
    if (config.method && config.method.toLowerCase() !== 'get') config.headers['X-DV-Session'] = 'cookie';
    return config;
  });
  return instance;
}

// Tell the server to drop this app's login cookie (fire and forget)
export function endSession(kind) {
  axios.post(`${BASE}/session/logout`, { kind }, { withCredentials: true, headers: { 'X-DV-Session': 'cookie' }, timeout: 10000 })
    .catch(() => {});
}

// Logged in before this change? Hand the stored tokens to the server once;
// they become cookies and only placeholders stay here.
const SLOTS = {
  owner: ['dineverse_token', 'dineverse_refresh_token'],
  admin: ['dineverse_admin_token'],
  rider: ['dineverse_rider_token'],
  customer: ['dineverse_customer_token'],
};
let adopting = null;
export function adoptOldLogins() {
  if (adopting) return adopting;
  let sent;
  try {
    sent = {};
    for (const [kind, [tk, rk]] of Object.entries(SLOTS)) {
      const token = localStorage.getItem(tk);
      const refresh = rk ? localStorage.getItem(rk) : null;
      if (isRealToken(token) || (refresh && !isPlaceholder(refresh))) {
        sent[kind] = { token: isRealToken(token) ? token : undefined, ...(rk && refresh ? { refreshToken: refresh } : {}) };
      }
    }
  } catch { return Promise.resolve(); }
  if (!Object.keys(sent).length) return Promise.resolve();
  adopting = axios.post(`${BASE}/session/adopt`, sent, { withCredentials: true, headers: { 'X-DV-Session': 'cookie' }, timeout: 15000 })
    .then(({ data }) => {
      for (const [kind, [tk, rk]] of Object.entries(SLOTS)) {
        const got = data[kind];
        if (!got) continue;
        // Only if nothing changed meanwhile (e.g. a renewal in another tab)
        if ((sent[kind].token ?? null) !== (isRealToken(localStorage.getItem(tk)) ? localStorage.getItem(tk) : null)) continue;
        if (got.token) localStorage.setItem(tk, got.token);
        if (rk && got.refreshToken) localStorage.setItem(rk, got.refreshToken);
      }
    })
    .catch(() => { /* try again next visit; the old tokens still work */ })
    .finally(() => { adopting = null; });
  return adopting;
}
