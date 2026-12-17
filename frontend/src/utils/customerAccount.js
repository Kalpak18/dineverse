// The customer's own DineVerse login (one account for every café).
// Kept apart from staff logins, which own dineverse_token.
import { endSession, isPlaceholder } from './session';

const TOKEN = 'dineverse_customer_token';
const PROFILE = 'dineverse_customer';

export const getCustomerToken = () => { try { return localStorage.getItem(TOKEN); } catch { return null; } };
export function getCustomer() {
  try { return getCustomerToken() ? JSON.parse(localStorage.getItem(PROFILE) || 'null') : null; } catch { return null; }
}
export function saveCustomer(token, customer) {
  try {
    if (token) localStorage.setItem(TOKEN, token);
    localStorage.setItem(PROFILE, JSON.stringify(customer));
  } catch { /* storage unavailable */ }
  window.dispatchEvent(new Event('customer:change'));
}
export function clearCustomer() {
  if (isPlaceholder(getCustomerToken())) endSession('customer');
  try { localStorage.removeItem(TOKEN); localStorage.removeItem(PROFILE); } catch { /* storage unavailable */ }
  window.dispatchEvent(new Event('customer:change'));
}
// Every order this phone placed as a guest, so it can join the account
export function deviceOrders() {
  const out = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k?.startsWith('cafe_orders_')) continue;
      for (const o of JSON.parse(localStorage.getItem(k) || '[]')) {
        if (o?.id && o?.customer_token) out.push({ id: o.id, customer_token: o.customer_token });
      }
    }
  } catch { /* ignore */ }
  return out;
}
