// Growth offers (phase 1) — DineVerse-funded perks that bring customers back
// to the app for every café visit, dine-in included.
//
//   First visit   % off a customer's first order at a café (once per person
//                 per café: by account AND by phone), above a minimum bill
//   Credits       % cashback when an order is paid, spendable at any café;
//                 the balance lapses after N days without an order
//   App fee       flat ₹ on app delivery/takeaway (replaces the % charge);
//                 QR dine-in and staff orders pay none
//   Growth fee    the café pays % of the bill only on orders where a
//                 DineVerse perk was used ("pay for diners we bring")
//   Budget        first-visit discounts + credits issued this month never
//                 exceed the admin's monthly budget; spending credits that
//                 were already issued is always honoured
//
// DineVerse-funded rupees go into orders.platform_discount_amount, which the
// café's dues already net off (paymentController). Settings: platform_settings
// key 'growth', editable by the admin.
const db = require('../config/database');
const logger = require('../utils/logger');
const { getSetting } = require('../utils/platformSettings');

const DEFAULTS = {
  app_fee: 5,
  first_visit: { enabled: true, percent: 15, max: 75, min_bill: 199 },
  cashback: { enabled: true, percent: 5, max_per_order: 50, max_use_pct: 50, inactivity_days: 90 },
  growth_fee_pct: 4,
  monthly_budget: 10000,
};

const num = (v, d) => (Number.isFinite(parseFloat(v)) ? parseFloat(v) : d);
const r2 = (n) => Math.round(n * 100) / 100;

async function settings() {
  const s = (await getSetting('growth', DEFAULTS)) || DEFAULTS;
  const fv = { ...DEFAULTS.first_visit, ...(s.first_visit || {}) };
  const cb = { ...DEFAULTS.cashback, ...(s.cashback || {}) };
  return {
    app_fee: Math.max(0, num(s.app_fee, DEFAULTS.app_fee)),
    first_visit: {
      enabled: fv.enabled !== false,
      percent: Math.max(0, Math.min(100, num(fv.percent, 15))),
      max: Math.max(0, num(fv.max, 75)),
      min_bill: Math.max(0, num(fv.min_bill, 0)),
    },
    cashback: {
      enabled: cb.enabled !== false,
      percent: Math.max(0, Math.min(100, num(cb.percent, 5))),
      max_per_order: Math.max(0, num(cb.max_per_order, 50)),
      max_use_pct: Math.max(0, Math.min(100, num(cb.max_use_pct, 50))),
      inactivity_days: Math.max(1, num(cb.inactivity_days, 90)),
    },
    growth_fee_pct: Math.max(0, Math.min(100, num(s.growth_fee_pct, 4))),
    monthly_budget: Math.max(0, num(s.monthly_budget, 0)),
  };
}

// What customers may see (public café payload, cart nudges)
function publicView(s) {
  return {
    app_fee: s.app_fee,
    first_visit: s.first_visit.enabled ? { percent: s.first_visit.percent, max: s.first_visit.max, min_bill: s.first_visit.min_bill } : null,
    cashback: s.cashback.enabled ? { percent: s.cashback.percent, max_per_order: s.cashback.max_per_order, max_use_pct: s.cashback.max_use_pct } : null,
  };
}

// Flat app fee: only app (customer-placed) delivery/takeaway orders
const appFeeFor = (s, orderType, isStaffOrder) =>
  (!isStaffOrder && (orderType === 'delivery' || orderType === 'takeaway')) ? s.app_fee : 0;

// DineVerse money committed this month: first-visit discounts on live orders
// + credits issued. Credits spent later were already counted when issued.
async function spentThisMonth(q) {
  const { rows: [r] } = await q.query(
    `SELECT
       (SELECT COALESCE(SUM(first_visit_discount), 0) FROM orders
         WHERE created_at >= DATE_TRUNC('month', NOW()) AND status <> 'cancelled') +
       (SELECT COALESCE(SUM(amount), 0) FROM customer_credits
         WHERE kind = 'earn' AND created_at >= DATE_TRUNC('month', NOW())) AS spent`
  );
  return parseFloat(r.spent);
}

async function creditBalance(q, accountId, inactivityDays) {
  const { rows: [r] } = await q.query(
    `SELECT
       COALESCE(SUM(CASE WHEN cc.kind = 'use' THEN -cc.amount ELSE cc.amount END), 0) AS balance,
       MAX(cc.created_at) AS last_at
     FROM customer_credits cc
     LEFT JOIN orders o ON o.id = cc.order_id
     WHERE cc.account_id = $1
       AND NOT (cc.kind = 'use' AND o.status = 'cancelled')`,
    [accountId]
  );
  const bal = Math.max(0, parseFloat(r.balance));
  // Lapse after a long gap without any credit activity
  if (r.last_at && Date.now() - new Date(r.last_at).getTime() > inactivityDays * 86400000) return 0;
  return r2(bal);
}

// The café's own people never get DineVerse perks at that café
async function isCafeInsider(q, cafeId, account) {
  const { rows } = await q.query(
    `SELECT 1 FROM cafes WHERE id = $1 AND (LOWER(email) = LOWER($2) OR ($3::text IS NOT NULL AND phone IS NOT NULL
              AND RIGHT(REGEXP_REPLACE(phone, '\\D', '', 'g'), 10) = RIGHT(REGEXP_REPLACE($3, '\\D', '', 'g'), 10)))
     UNION ALL
     SELECT 1 FROM cafe_staff WHERE cafe_id = $1 AND LOWER(email) = LOWER($2)
     LIMIT 1`,
    [cafeId, account.email, account.phone || null]
  );
  return rows.length > 0;
}

// Has this person (account or phone) ordered at this café before?
async function visitedBefore(q, cafeId, accountId, phones) {
  const digits = [...new Set(phones.filter(Boolean).map((p) => String(p).replace(/\D/g, '').slice(-10)).filter((p) => p.length >= 6))];
  const { rows } = await q.query(
    `SELECT 1 FROM orders
      WHERE cafe_id = $1 AND status <> 'cancelled'
        AND (customer_account_id = $2
             OR ($3::text[] <> '{}' AND RIGHT(REGEXP_REPLACE(COALESCE(customer_phone, ''), '\\D', '', 'g'), 10) = ANY($3::text[])))
      LIMIT 1`,
    [cafeId, accountId, digits]
  );
  return rows.length > 0;
}

// Perks a logged-in customer has at a café right now (for the cart + checkout)
async function perksFor(q, s, { cafeId, account, phone }) {
  const out = { first_visit: null, credits: 0, insider: false };
  if (!account) return out;
  if (await isCafeInsider(q, cafeId, account)) { out.insider = true; return out; }
  if (s.cashback.enabled || s.cashback.max_use_pct > 0) {
    out.credits = await creditBalance(q, account.id, s.cashback.inactivity_days);
  }
  if (s.first_visit.enabled && s.first_visit.percent > 0 &&
      !(await visitedBefore(q, cafeId, account.id, [account.phone, phone]))) {
    out.first_visit = { percent: s.first_visit.percent, max: s.first_visit.max, min_bill: s.first_visit.min_bill };
  }
  return out;
}

// Rupees off for this order. base = item amount after the café's own offer.
// Must match the cart's maths exactly (frontend utils/growthPerks.js).
function computeDiscounts(s, perks, base, useCredits) {
  let firstVisit = 0;
  if (perks.first_visit && base >= perks.first_visit.min_bill) {
    firstVisit = Math.min(Math.round(base * perks.first_visit.percent / 100), perks.first_visit.max);
  }
  let credits = 0;
  if (useCredits && perks.credits > 0) {
    const room = Math.floor((base - firstVisit) * s.cashback.max_use_pct / 100);
    credits = Math.max(0, Math.min(Math.floor(perks.credits), room));
  }
  return { firstVisit, credits };
}

// Budget check for a new first-visit grant (inside the order transaction)
async function budgetAllows(q, s, amount) {
  if (amount <= 0) return true;
  return (await spentThisMonth(q)) + amount <= s.monthly_budget;
}

// When an order is paid: cashback credits (once per order, within budget)
async function earnCashback(orderId) {
  try {
    const s = await settings();
    if (!s.cashback.enabled || s.cashback.percent <= 0) return;
    const { rows: [o] } = await db.query(
      `SELECT id, customer_account_id, source, status, total_amount, discount_amount, tax_amount, tax_rate
         FROM orders WHERE id = $1`,
      [orderId]
    );
    if (!o || !o.customer_account_id || o.source !== 'customer' || o.status !== 'paid') return;
    const food = Math.max(0, parseFloat(o.total_amount) - parseFloat(o.discount_amount || 0));
    const amount = Math.min(Math.floor(food * s.cashback.percent / 100), s.cashback.max_per_order);
    if (amount <= 0) return;
    if (!(await budgetAllows(db, s, amount))) {
      logger.info('cashback skipped for %s: monthly budget reached', orderId);
      return;
    }
    const ins = await db.query(
      `INSERT INTO customer_credits (account_id, order_id, kind, amount) VALUES ($1, $2, 'earn', $3)
       ON CONFLICT DO NOTHING RETURNING id`,
      [o.customer_account_id, orderId, amount]
    );
    if (ins.rows.length) await db.query('UPDATE orders SET credits_earned = $2 WHERE id = $1', [orderId, amount]);
  } catch (err) {
    logger.warn('earnCashback %s failed: %s', orderId, err.message);
  }
}

module.exports = {
  DEFAULTS, settings, publicView, appFeeFor, perksFor, computeDiscounts,
  budgetAllows, creditBalance, earnCashback, spentThisMonth, r2,
};
