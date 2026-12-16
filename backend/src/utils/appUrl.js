// Public addresses of the three DineVerse apps, used for links in emails and
// for CORS:
//   customer → www.dine-verse.com   (APP_URL, or the real domain in CLIENT_URL)
//   business → business.dine-verse.com  (BUSINESS_URL to override)
//   rider    → rider.dine-verse.com     (RIDER_URL to override)
// CLIENT_URL also lists *.vercel.app / *.onrender.com / localhost for CORS;
// those are skipped when picking the address for links.
const DEFAULT_APP_URL = 'https://www.dine-verse.com';

const clean = (u) => u.trim().replace(/\/+$/, '');

function appUrl() {
  if (process.env.APP_URL?.trim()) return clean(process.env.APP_URL);
  const entries = (process.env.CLIENT_URL || '').split(',').map(clean).filter(Boolean);
  const own = entries.find((u) => !/\.vercel\.app$|\.onrender\.com$|localhost|127\.0\.0\.1/i.test(u));
  return own || DEFAULT_APP_URL;
}

// business.<domain> / rider.<domain>, next to the customer address
function sibling(sub, envKey) {
  if (process.env[envKey]?.trim()) return clean(process.env[envKey]);
  const u = new URL(appUrl());
  u.hostname = `${sub}.${u.hostname.replace(/^www\./, '')}`;
  return u.origin;
}

/** Owner / staff / admin app — links in café emails go here. */
const businessUrl = () => sibling('business', 'BUSINESS_URL');
/** Rider app — links in rider emails go here. */
const riderUrl = () => sibling('rider', 'RIDER_URL');

/** The three app addresses (always allowed to call the API). */
const appOrigins = () => [...new Set([appUrl(), businessUrl(), riderUrl()].map((u) => new URL(u).origin))];

module.exports = { appUrl, businessUrl, riderUrl, appOrigins, DEFAULT_APP_URL };
