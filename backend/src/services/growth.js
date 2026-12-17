// Growth offers — DineVerse-funded savings that bring customers into the app
// for every café visit, dine-in included. Every saving comes straight off the
// bill (the customer just pays less at the counter); cafés pay nothing.
//
//   First visit   % off a customer's first order at a café (once per person
//                 per café: by account AND by phone), above a minimum bill
//   Every order   smaller % off any other order by a logged-in customer
//                 (never both on one order — the bigger one applies)
//   App fee       flat ₹ on app delivery/takeaway; QR dine-in pays none
//   Budget        only from profit: profit_share_pct % of (money DineVerse
//                 actually received this month − monthly_costs). No profit,
//                 no offers — they hide by themselves.
//   Credits       old cashback balances stay spendable; none are given now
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
  saving: { enabled: true, percent: 5, max: 25, min_bill: 199 },
  cashback: { enabled: false, percent: 5, max_per_order: 50, max_use_pct: 50, inactivity_days: 90 },
  growth_fee_pct: 0,
  profit_share_pct: 30,
  monthly_costs: 1300,
};

const num = (v, d) => (Number.isFinite(parseFloat(v)) ? parseFloat(v) : d);
const r2 = (n) => Math.round(n * 100) / 100;

async function settings() {
  const s = (await getSetting('growth', DEFAULTS)) || DEFAULTS;
  const fv = { ...DEFAULTS.first_visit, ...(s.first_visit || {}) };
  const cb = { ...DEFAULTS.cashback, ...(s.cashback || {}) };
  const sv = { ...DEFAULTS.saving, ...(s.saving || {}) };
  return {
    app_fee: Math.max(0, num(s.app_fee, DEFAULTS.app_fee)),
    first_visit: {
      enabled: fv.enabled !== false,
      percent: Math.max(0, Math.min(100, num(fv.percent, 15))),
      max: Math.max(0, num(fv.max, 75)),
      min_bill: Math.max(0, num(fv.min_bill, 0)),
    },
    saving: {
      enabled: sv.enabled !== false,
      percent: Math.max(0, Math.min(100, num(sv.percent, 5))),
      max: Math.max(0, num(sv.max, 25)),
      min_bill: Math.max(0, num(sv.min_bill, 0)),
    },
    cashback: {
      enabled: cb.enabled === true,
      percent: Math.max(0, Math.min(100, num(cb.percent, 5))),
      max_per_order: Math.max(0, num(cb.max_per_order, 50)),
      max_use_pct: Math.max(0, Math.min(100, num(cb.max_use_pct, 50))),
      inactivity_days: Math.max(1, num(cb.inactivity_days, 90)),
    },
    growth_fee_pct: Math.max(0, Math.min(100, num(s.growth_fee_pct, 0))),
    profit_share_pct: Math.max(0, Math.min(100, num(s.profit_share_pct, 30))),
    monthly_costs: Math.max(0, num(s.monthly_costs, 1300)),
  };
}

// What customers may see (public café payload, cart nudges). offersOn=false
// (no budget left) hides the offers so nobody is promised what we can't pay.
function publicView(s, offersOn = true) {
  return {
    app_fee: s.app_fee,
    first_visit: offersOn && s.first_visit.enabled && s.first_visit.percent > 0
      ? { percent: s.first_visit.percent, max: s.first_visit.max, min_bill: s.first_visit.min_bill } : null,
    saving: offersOn && s.saving.enabled && s.saving.percent > 0
      ? { percent: s.saving.percent, max: s.saving.max, min_bill: s.saving.min_bill } : null,
    cashback: s.cashback.enabled ? { percent: s.cashback.percent, max_per_order: s.cashback.max_per_order, max_use_pct: s.cashback.max_use_pct } : null,
  };
}

// Flat app fee: only app (customer-placed) delivery/takeaway orders
const appFeeFor = (s, orderType, isStaffOrder) =>
  (!isStaffOrder && (orderType === 'delivery' || orderType === 'takeaway')) ? s.app_fee : 0;

// DineVerse money committed this month: savings on live orders + credits
// issued. Credits spent later were already counted when issued.
async function spentThisMonth(q) {
  const { rows: [r] } = await q.query(
    `SELECT
       (SELECT COALESCE(SUM(first_visit_discount + instant_discount), 0) FROM orders
         WHERE created_at >= DATE_TRUNC('month', NOW()) AND status <> 'cancelled') +
       (SELECT COALESCE(SUM(amount), 0) FROM customer_credits
         WHERE kind = 'earn' AND created_at >= DATE_TRUNC('month', NOW())) AS spent`
  );
  return parseFloat(r.spent);
}

// Money DineVerse actually received this month: café subscriptions paid, plus
// fees cafés have remitted (or that were taken from online payments). Fees
// still owed at the counter don't count until they arrive.
async function incomeThisMonth(q) {
  const { rows: [r] } = await q.query(
    `SELECT
       (SELECT COALESCE(SUM(amount_paise), 0) / 100.0 FROM payments
         WHERE status = 'completed' AND created_at >= DATE_TRUNC('month', NOW())) AS subscriptions,
       (SELECT COALESCE(SUM(commission_amount), 0) FROM orders
         WHERE (commission_status = 'collected' AND commission_collected_at >= DATE_TRUNC('month', NOW()))
            OR (commission_status = 'auto_deducted' AND COALESCE(paid_at, updated_at) >= DATE_TRUNC('month', NOW()))) AS fees`
  );
  return { subscriptions: r2(parseFloat(r.subscriptions)), fees: r2(parseFloat(r.fees)) };
}

// This month's offer budget, from profit only
async function budget(q, s) {
  const income = await incomeThisMonth(q);
  const received = r2(income.subscriptions + income.fees);
  const profit = r2(received - s.monthly_costs);
  const total = profit > 0 ? Math.floor(profit * s.profit_share_pct / 100) : 0;
  const spent = await spentThisMonth(q);
  return { ...income, received, costs: s.monthly_costs, profit, share_pct: s.profit_share_pct, total, spent, left: r2(Math.max(0, total - spent)) };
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
  const out = { first_visit: null, saving: null, credits: 0, insider: false };
  if (!account) return out;
  if (await isCafeInsider(q, cafeId, account)) { out.insider = true; return out; }
  if (s.cashback.enabled || s.cashback.max_use_pct > 0) {
    out.credits = await creditBalance(q, account.id, s.cashback.inactivity_days);
  }
  // New savings only with a verified email (stops fake accounts farming offers)
  if (!account.email_verified_at) return out;
  if (s.first_visit.enabled && s.first_visit.percent > 0 &&
      !(await visitedBefore(q, cafeId, account.id, [account.phone, phone]))) {
    out.first_visit = { percent: s.first_visit.percent, max: s.first_visit.max, min_bill: s.first_visit.min_bill };
  }
  if (s.saving.enabled && s.saving.percent > 0) {
    out.saving = { percent: s.saving.percent, max: s.saving.max, min_bill: s.saving.min_bill };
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
  // Every-order saving only when the first-visit offer doesn't apply
  let saving = 0;
  if (!firstVisit && perks.saving && base >= perks.saving.min_bill) {
    saving = Math.min(Math.round(base * perks.saving.percent / 100), perks.saving.max);
  }
  let credits = 0;
  if (useCredits && perks.credits > 0) {
    const room = Math.floor((base - firstVisit - saving) * s.cashback.max_use_pct / 100);
    credits = Math.max(0, Math.min(Math.floor(perks.credits), room));
  }
  return { firstVisit, saving, credits };
}

// Is there any offer budget left? Cached a minute: the café page asks on
// every QR scan, and the order itself still checks exactly.
let offersMemo = { at: 0, on: false };
async function offersOn(q, s) {
  if (Date.now() - offersMemo.at < 60000) return offersMemo.on;
  let on = false;
  try { on = (await budget(q, s)).left >= 1; } catch (err) { logger.warn('offer budget check failed: %s', err.message); }
  offersMemo = { at: Date.now(), on };
  return on;
}
const resetOffersMemo = () => { offersMemo = { at: 0, on: false }; };

// Budget check for a new saving (inside the order transaction)
async function budgetAllows(q, s, amount) {
  if (amount <= 0) return true;
  return (await budget(q, s)).left >= amount;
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
  budgetAllows, budget, offersOn, resetOffersMemo, incomeThisMonth, creditBalance, earnCashback, spentThisMonth, r2,
};
