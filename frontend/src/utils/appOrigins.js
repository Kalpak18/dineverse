// DineVerse is three apps on three addresses, built from one codebase:
//   customer → www.dine-verse.com       (QR menus, ordering, accounts)
//   business → business.dine-verse.com  (owner, staff, admin)
//   rider    → rider.dine-verse.com     (delivery riders)
// Each address keeps its own logins (browser storage is per address).
//
// Links that cross apps — a table QR code printed from the Business app, the
// rider tracking link, "Start free" on the landing page — must use the right
// address. Locally and in tests the same layout runs on localhost:
//   localhost:PORT, business.localhost:PORT, rider.localhost:PORT

export const APPS = ['customer', 'business', 'rider'];

const PROD = {
  customer: 'https://www.dine-verse.com',
  business: 'https://business.dine-verse.com',
  rider:    'https://rider.dine-verse.com',
};

const PREFIX = /^(www|business|rider)\./;

/** Which app this address serves. */
export function appForHost(hostname = window.location.hostname) {
  if (hostname.startsWith('business.')) return 'business';
  if (hostname.startsWith('rider.')) return 'rider';
  return 'customer';
}

/** Base address (no trailing slash) of an app. */
export function originFor(app) {
  const { protocol, hostname, port } = window.location;
  // Live site, Vercel previews and the desktop/phone shells all use the real addresses
  if (!/(^|\.)localhost$/.test(hostname)) return PROD[app];
  const base = hostname.replace(PREFIX, '');
  const host = app === 'customer' ? base : `${app}.${base}`;
  return `${protocol}//${host}${port ? `:${port}` : ''}`;
}

/** Full URL of a path in an app, e.g. appUrl('customer', '/cafe/x'). */
export function appUrl(app, path = '/') {
  return `${originFor(app)}${path.startsWith('/') ? path : `/${path}`}`;
}

/** The customer address without "https://www." — for short text on printed cards. */
export function customerHostLabel() {
  return originFor('customer').replace(/^https?:\/\//, '').replace(/^www\./, '');
}
