// Growth offers — DineVerse-funded rewards that bring customers back to the
// app for every café visit, dine-in included. Every reward comes straight off
// the bill (the customer just pays less); cafés pay nothing for it.
//
//   Reward ladder  counted in visits across all DineVerse cafés:
//                    visit 1   ₹15 off (bill ₹199+)
//                    visit 2   unlocks a ₹30 voucher (valid 14 days)
//                    visit 3   ₹30 voucher (bill ₹299+)
//                    then      stamp card: every 5th visit ₹30 off
//                  A visit = a paid order of ₹99+ at one café on one day.
//   App fee        takeaway ₹4 under ₹299, ₹6 from ₹299; delivery ₹12;
//                  dine-in ₹0. Shown openly on the bill.
//   Offer pool     the part of each fee above keep_per_fee (₹5; a smaller
//                  fee adds nothing and never takes away),
//                  plus profit_share_pct % of profit (money received −
//                  pool − monthly_costs). Rewards stop while less than
//                  `reserve` would be left (circuit breaker).
//   Credits        old cashback balances stay spendable; none are given now
//
// DineVerse-funded rupees go into orders.platform_discount_amount, which the
// café's dues already net off (paymentController). Settings: platform_settings
// key 'growth', editable by the admin.
const db = require('../config/database');
const logger = require('../utils/logger');
const { getSetting } = require('../utils/platformSettings');

const DEFAULTS = {
  fees: { takeaway_low: 4, takeaway_high: 6, takeaway_cutoff: 299, delivery: 12, dine_in: 0 },
  keep_per_fee: 5,
  reserve: 500,
  ladder: {
    enabled: true,
    first_amount: 15, first_min: 199,
    unlock_amount: 30, unlock_min: 299, unlock_days: 14,
    stamp_every: 5, stamp_amount: 30, stamp_min: 199,
    visit_min: 99,
  },
  cashback: { enabled: false, percent: 5, max_per_order: 50, max_use_pct: 50, inactivity_days: 90 },
  growth_fee_pct: 0,
  profit_share_pct: 30,
  monthly_costs: 1300,
};

const num = (v, d) => (Number.isFinite(parseFloat(v)) ? parseFloat(v) : d);
const r2 = (n) => Math.round(n * 100) / 100;
const pos = (v, d) => Math.max(0, num(v, d));

async function settings() {
  const s = (await getSetting('growth', DEFAULTS)) || DEFAULTS;
  const f = { ...DEFAULTS.fees, ...(s.fees || {}) };
  const l = { ...DEFAULTS.ladder, ...(s.ladder || {}) };
  const cb = { ...DEFAULTS.cashback, ...(s.cashback || {}) };
  return {
    fees: {
      takeaway_low: pos(f.takeaway_low, 4),
      takeaway_high: pos(f.takeaway_high, 6),
      takeaway_cutoff: pos(f.takeaway_cutoff, 299),
      delivery: pos(f.delivery, 12),
      dine_in: pos(f.dine_in, 0),
    },
    keep_per_fee: pos(s.keep_per_fee, 5),
    reserve: pos(s.reserve, 500),
    ladder: {
      enabled: l.enabled !== false,
      first_amount: pos(l.first_amount, 15), first_min: pos(l.first_min, 199),
      unlock_amount: pos(l.unlock_amount, 30), unlock_min: pos(l.unlock_min, 299),
      unlock_days: Math.max(1, num(l.unlock_days, 14)),
      stamp_every: Math.max(2, Math.round(num(l.stamp_every, 5))),
      stamp_amount: pos(l.stamp_amount, 30), stamp_min: pos(l.stamp_min, 199),
      visit_min: pos(l.visit_min, 99),
    },
    cashback: {
      enabled: cb.enabled === true,
      percent: Math.max(0, Math.min(100, num(cb.percent, 5))),
      max_per_order: pos(cb.max_per_order, 50),
      max_use_pct: Math.max(0, Math.min(100, num(cb.max_use_pct, 50))),
      inactivity_days: Math.max(1, num(cb.inactivity_days, 90)),
    },
    growth_fee_pct: Math.max(0, Math.min(100, num(s.growth_fee_pct, 0))),
    profit_share_pct: Math.max(0, Math.min(100, num(s.profit_share_pct, 30))),
    monthly_costs: pos(s.monthly_costs, 1300),
  };
}

// What customers may see (public café payload, cart nudges). offersOn=false
// (pool empty) hides the ladder so nobody is promised what we can't pay.
function publicView(s, offersOn = true) {
  const l = s.ladder;
  return {
    fees: s.fees,
    ladder: offersOn && l.enabled ? {
      first_amount: l.first_amount, first_min: l.first_min,
      unlock_amount: l.unlock_amount, unlock_min: l.unlock_min, unlock_days: l.unlock_days,
      stamp_every: l.stamp_every, stamp_amount: l.stamp_amount, stamp_min: l.stamp_min,
    } : null,
    cashback: s.cashback.enabled ? { percent: s.cashback.percent, max_per_order: s.cashback.max_per_order, max_use_pct: s.cashback.max_use_pct } : null,
  };
}

// App fee for an app (customer-placed) order; staff orders pay none.
// itemTotal = the food on the order before any discount.
function appFeeFor(s, orderType, isStaffOrder, itemTotal = 0) {
  if (isStaffOrder) return 0;
  const f = s.fees;
  if (orderType === 'takeaway') return itemTotal >= f.takeaway_cutoff ? f.takeaway_high : f.takeaway_low;
  if (orderType === 'delivery') return f.delivery;
  return f.dine_in;
}

// DineVerse money committed this month: rewards on live orders + credits
// issued. Credits spent later were already counted when issued.
async function spentThisMonth(q) {
  const { rows: [r] } = await q.query(
    `SELECT
       (SELECT COALESCE(SUM(first_visit_discount + instant_discount + dv_fee_waived), 0) FROM orders
         WHERE created_at >= DATE_TRUNC('month', NOW()) AND status <> 'cancelled') +
       (SELECT COALESCE(SUM(amount), 0) FROM customer_credits
         WHERE kind = 'earn' AND created_at >= DATE_TRUNC('month', NOW())) AS spent`
  );
  return parseFloat(r.spent);
}

// Money DineVerse actually received this month: café subscriptions paid, plus
// fees cafés have remitted (or that were taken from online payments). Fees
// still owed at the counter don't count until they arrive.
async function incomeThisMonth(q, keepPerFee = 5) {
  const { rows: [r] } = await q.query(
    `WITH fee_orders AS (
       -- fees the café remitted, or taken from a fully online payment
       SELECT commission_amount, GREATEST(0, COALESCE(platform_fee, 0) - fee_online) AS platform_fee FROM orders
        WHERE (commission_status = 'collected' AND commission_collected_at >= DATE_TRUNC('month', NOW()))
           OR (commission_status = 'auto_deducted' AND fee_online = 0 AND COALESCE(paid_at, updated_at) >= DATE_TRUNC('month', NOW()))
       UNION ALL
       -- fees Razorpay took from an online takeaway advance
       SELECT fee_online, fee_online FROM orders
        WHERE fee_online > 0 AND advance_paid_at >= DATE_TRUNC('month', NOW()))
     SELECT
       (SELECT COALESCE(SUM(amount_paise), 0) / 100.0 FROM payments
         WHERE status = 'completed' AND created_at >= DATE_TRUNC('month', NOW()))
       + (SELECT COALESCE(SUM(amount), 0) FROM platform_charges
           WHERE status = 'settled' AND settled_at >= DATE_TRUNC('month', NOW())) AS subscriptions,
       (SELECT COALESCE(SUM(commission_amount), 0) FROM fee_orders) AS fees,
       (SELECT COALESCE(SUM(platform_fee), 0) FROM fee_orders WHERE platform_fee > 0) AS app_fees,
       (SELECT COUNT(*) FROM fee_orders WHERE platform_fee > 0) AS fee_orders,
       (SELECT COALESCE(SUM(GREATEST(platform_fee - $1, 0)), 0) FROM fee_orders WHERE platform_fee > 0) AS pool_fees`,
    [keepPerFee]
  );
  return {
    subscriptions: r2(parseFloat(r.subscriptions)), fees: r2(parseFloat(r.fees)),
    app_fees: r2(parseFloat(r.app_fees)), fee_orders: Number(r.fee_orders),
    pool_fees: r2(parseFloat(r.pool_fees)),
  };
}

// This month's offer budget: the pool from fees + a share of profit
async function budget(q, s) {
  const income = await incomeThisMonth(q, s.keep_per_fee);
  const received = r2(income.subscriptions + income.fees);
  // Each fee adds only what is above the ₹5 DineVerse keeps (₹4 adds 0, ₹12 adds 7)
  const pool = r2(income.pool_fees);
  const profit = r2(received - pool - s.monthly_costs);
  const fromProfit = profit > 0 ? Math.floor(profit * s.profit_share_pct / 100) : 0;
  const total = r2(pool + fromProfit);
  const spent = await spentThisMonth(q);
  const left = r2(Math.max(0, total - spent));
  return {
    subscriptions: income.subscriptions, fees: income.fees, received, costs: s.monthly_costs,
    pool, profit, share_pct: s.profit_share_pct, from_profit: fromProfit,
    total, spent, left, reserve: s.reserve, usable: r2(Math.max(0, left - s.reserve)),
  };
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

// The customer's place on the reward ladder right now.
//   visits    paid visits so far (one per café per day, bill ≥ visit_min)
//   reward    { key, amount, min_bill } this order can get, or null
//   next      what the following visit brings (for the "next reward" line)
//   stamps    { done, every } on the stamp card (visit 4 onwards)
async function ladderFor(q, s, account, phone) {
  const l = s.ladder;
  const out = { visits: 0, reward: null, stamps: null, voucher_until: null, pending: false };
  const { rows } = await q.query(
    `WITH v AS (
       SELECT MIN(COALESCE(paid_at, updated_at)) AS at
         FROM orders
        WHERE customer_account_id = $1 AND status = 'paid' AND total_amount >= $2
        GROUP BY cafe_id, (COALESCE(paid_at, updated_at) AT TIME ZONE 'Asia/Kolkata')::date)
     SELECT at, COUNT(*) OVER () AS n FROM v ORDER BY at LIMIT 2`,
    [account.id, l.visit_min]
  );
  const n = rows.length ? Number(rows[0].n) : 0;
  out.visits = n;
  if (n >= 3) {
    const stamp = n - 2; // this visit's stamp number
    out.stamps = { done: (stamp - 1) % l.stamp_every, every: l.stamp_every };
  }

  // A reward already waiting on an open order: nothing new until it's paid
  const { rows: open } = await q.query(
    `SELECT 1 FROM orders WHERE customer_account_id = $1 AND ladder_key IS NOT NULL
        AND status NOT IN ('paid', 'cancelled') LIMIT 1`,
    [account.id]
  );
  if (open.length) { out.pending = true; return out; }

  // Rewards earned so far that are still usable, oldest first. One is used
  // per order, so a reward skipped (the customer took the café's own offer)
  // waits for the next visit instead of being lost:
  //   first   — until the 3rd visit
  //   voucher — its 14 days after visit 2
  //   stamp   — only the latest one (older missed stamps don't pile up)
  const candidates = [];
  if (n <= 2) candidates.push({ key: 'first', amount: l.first_amount, min_bill: l.first_min });
  if (n >= 2 && rows[1]) {
    const until = new Date(new Date(rows[1].at).getTime() + l.unlock_days * 86400000);
    if (until > new Date()) candidates.push({ key: 'voucher', amount: l.unlock_amount, min_bill: l.unlock_min, until });
  }
  const lastStamp = n >= 2 ? Math.floor((n - 2) / l.stamp_every) * l.stamp_every : 0;
  if (lastStamp >= l.stamp_every) candidates.push({ key: `stamp:${lastStamp}`, amount: l.stamp_amount, min_bill: l.stamp_min });
  const live = candidates.filter((c) => c.amount > 0);
  if (!live.length) return out;

  // Each step once per customer; the first-visit ₹ once per phone number too
  const digits = [account.phone, phone].filter(Boolean).map((p) => String(p).replace(/\D/g, '').slice(-10)).filter((p) => p.length >= 6);
  const { rows: usedRows } = await q.query(
    `SELECT DISTINCT ladder_key FROM orders
      WHERE ladder_key = ANY($2::text[]) AND status <> 'cancelled'
        AND (customer_account_id = $1
             OR (ladder_key = 'first' AND $3::text[] <> '{}'
                 AND RIGHT(REGEXP_REPLACE(COALESCE(customer_phone, ''), '\\D', '', 'g'), 10) = ANY($3::text[])))`,
    [account.id, live.map((c) => c.key), [...new Set(digits)]]
  );
  const used = new Set(usedRows.map((r) => r.ladder_key));
  const pick = live.find((c) => !used.has(c.key));
  if (!pick) return out;
  if (pick.until) out.voucher_until = pick.until.toISOString();
  const { until: _u, ...reward } = pick;
  out.reward = reward;
  return out;
}

// Perks a logged-in customer has at a café right now (for the cart + checkout)
async function perksFor(q, s, { cafeId, account, phone }) {
  const out = { ladder: null, credits: 0, insider: false };
  if (!account) return out;
  if (await isCafeInsider(q, cafeId, account)) { out.insider = true; return out; }
  if (s.cashback.enabled || s.cashback.max_use_pct > 0) {
    out.credits = await creditBalance(q, account.id, s.cashback.inactivity_days);
  }
  // Rewards only with a verified email (stops fake accounts farming them)
  if (!account.email_verified_at || !s.ladder.enabled) return out;
  out.ladder = await ladderFor(q, s, account, phone);
  return out;
}

// Rupees off for this order. base = item amount after the café's own offer.
// Must match the cart's maths exactly (frontend utils/growthPerks.js).
function computeDiscounts(s, perks, base, useCredits) {
  const r = perks?.ladder?.reward;
  const reward = r && base >= r.min_bill ? Math.min(r.amount, Math.floor(base)) : 0;
  let credits = 0;
  if (useCredits && perks?.credits > 0) {
    const room = Math.floor((base - reward) * s.cashback.max_use_pct / 100);
    credits = Math.max(0, Math.min(Math.floor(perks.credits), room));
  }
  return { reward, rewardKey: reward > 0 ? r.key : null, credits };
}

// Is the pool open? Cached a minute: the café page asks on every QR scan,
// and the order itself still checks exactly.
let offersMemo = { at: 0, on: false };
async function offersOn(q, s) {
  if (Date.now() - offersMemo.at < 60000) return offersMemo.on;
  let on = false;
  try { on = (await budget(q, s)).usable >= Math.max(1, s.ladder.first_amount); } catch (err) { logger.warn('offer budget check failed: %s', err.message); }
  offersMemo = { at: Date.now(), on };
  return on;
}
const resetOffersMemo = () => { offersMemo = { at: 0, on: false }; };

// Budget check for a new reward (inside the order transaction): the reserve
// always stays in the pool
async function budgetAllows(q, s, amount) {
  if (amount <= 0) return true;
  return (await budget(q, s)).usable >= amount;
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
  DEFAULTS, settings, publicView, appFeeFor, perksFor, ladderFor, computeDiscounts,
  budgetAllows, budget, offersOn, resetOffersMemo, incomeThisMonth, creditBalance, earnCashback, spentThisMonth, r2,
};
