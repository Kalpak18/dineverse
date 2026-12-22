// Platform charge for cafés (published on business.dine-verse.com):
//   • free for the first month after joining (cafés from before 23 Dec 2026: 3 months)
//   • then a plan by size (number of active tables), each a share of food
//     sales with a monthly maximum:
//       Starter (up to 8 tables) 2%, max ₹1,499 · Growth (9–20) 3%, max ₹2,999 ·
//       Pro (21+) 4%, max ₹4,999   (cap 0 = no maximum)
//   • "food sales" = paid bills before tax, without the customer's app fee,
//     delivery fee and tips; DineVerse rewards count (the café is paid for them),
//     the café's own offers don't (the café never received that money)
// Each finished month becomes one row in platform_charges, settled together
// with the café's other DineVerse balance (app fees it holds − rewards credited).
const { getSetting } = require('../utils/platformSettings');

const DEFAULTS = {
  free_months: 1,
  tiers: [
    { label: 'Starter', max_tables: 8, pct: 2, cap: 1499 },
    { label: 'Growth', max_tables: 20, pct: 3, cap: 2999 },
    { label: 'Pro', max_tables: null, pct: 4, cap: 4999 },
  ],
};
const TZ = 'Asia/Kolkata';
const r2 = (n) => Math.round(n * 100) / 100;

async function config() {
  const s = (await getSetting('platform_charge', DEFAULTS)) || DEFAULTS;
  const tiers = Array.isArray(s.tiers) && s.tiers.length ? s.tiers : DEFAULTS.tiers;
  return {
    free_months: Math.max(0, parseInt(s.free_months ?? DEFAULTS.free_months, 10) || 0),
    tiers: tiers.map((t) => ({
      label: String(t.label || ''),
      max_tables: t.max_tables == null ? null : Number(t.max_tables),
      pct: Math.max(0, Number(t.pct) || 0),
      cap: Math.max(0, Number(t.cap) || 0),
    })),
  };
}

function tierFor(cfg, tables) {
  return cfg.tiers.find((t) => t.max_tables == null || tables <= t.max_tables) || cfg.tiers[cfg.tiers.length - 1];
}

// Charge from sales and size (capped only if a cap is set)
function chargeFor(tier, sales) {
  const raw = r2(Math.max(0, sales) * tier.pct / 100);
  return tier.cap > 0 ? Math.min(raw, tier.cap) : raw;
}

const SALES_SQL = `COALESCE(SUM(o.final_amount - COALESCE(o.tax_amount, 0) - COALESCE(o.platform_fee, 0)
  - COALESCE(o.delivery_fee, 0) - COALESCE(o.tip_amount, 0) + COALESCE(o.platform_discount_amount, 0)), 0)`;

// Size for a month: the most active tables at any point in it (logged by a
// trigger on cafe_tables). No change logged that month → today's count.
async function tablesIn(q, cafeId, month, current, isCurrentMonth) {
  const { rows: [r] } = await q.query(
    'SELECT max_tables FROM cafe_size_log WHERE cafe_id = $1 AND month = $2', [cafeId, month]);
  if (!r) return current;
  return isCurrentMonth ? Math.max(r.max_tables, current) : r.max_tables;
}

async function cafeFacts(q, cafeId, cfg) {
  const { rows: [c] } = await q.query(
    `SELECT COALESCE(c.platform_free_until,
              ((c.created_at AT TIME ZONE '${TZ}')::date + make_interval(months => $2))::date) AS free_until,
            (SELECT COUNT(*) FROM cafe_tables t WHERE t.cafe_id = c.id AND t.is_active)::int AS tables,
            (NOW() AT TIME ZONE '${TZ}')::date AS today
       FROM cafes c WHERE c.id = $1`, [cafeId, cfg.free_months]);
  return c;
}

const ymd = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));

// Sales in [from, to) (IST dates), counting only days after the free period
async function salesBetween(q, cafeId, from, to, freeUntil) {
  const { rows: [r] } = await q.query(
    `SELECT ${SALES_SQL} AS sales FROM orders o
      WHERE o.cafe_id = $1 AND o.status = 'paid'
        AND (COALESCE(o.paid_at, o.updated_at) AT TIME ZONE '${TZ}')::date >= GREATEST($2::date, $4::date)
        AND (COALESCE(o.paid_at, o.updated_at) AT TIME ZONE '${TZ}')::date <  $3::date`,
    [cafeId, from, to, freeUntil]);
  return r2(parseFloat(r.sales) || 0);
}

// Write/refresh the rows for finished months (settled rows never change)
async function syncCharges(q, cafeId, cfg = null) {
  cfg = cfg || await config();
  const f = await cafeFacts(q, cafeId, cfg);
  if (!f) return;
  const today = ymd(f.today);
  const thisMonth = `${today.slice(0, 7)}-01`;
  const free = ymd(f.free_until);
  // Months from the one the free period ends in, up to last month (max 12 back)
  let m = `${free.slice(0, 7)}-01`;
  const oldest = new Date(`${thisMonth}T00:00:00Z`); oldest.setUTCMonth(oldest.getUTCMonth() - 12);
  if (new Date(`${m}T00:00:00Z`) < oldest) m = ymd(oldest);
  while (m < thisMonth) {
    const next = new Date(`${m}T00:00:00Z`); next.setUTCMonth(next.getUTCMonth() + 1);
    const n = ymd(next);
    const sales = await salesBetween(q, cafeId, m, n, free);
    const tables = await tablesIn(q, cafeId, m, f.tables, false);
    const tier = tierFor(cfg, tables);
    const amount = chargeFor(tier, sales);
    await q.query(
      `INSERT INTO platform_charges (cafe_id, month, tables, pct, cap, sales, amount)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (cafe_id, month) DO UPDATE
         SET tables = EXCLUDED.tables, pct = EXCLUDED.pct, cap = EXCLUDED.cap,
             sales = EXCLUDED.sales, amount = EXCLUDED.amount
       WHERE platform_charges.status = 'due'`,
      [cafeId, m, tables, tier.pct, tier.cap, sales, amount]);
    m = n;
  }
}

// What the café sees: its size, the free period, this month so far, and what's due
async function summary(q, cafeId) {
  const cfg = await config();
  await syncCharges(q, cafeId, cfg);
  const f = await cafeFacts(q, cafeId, cfg);
  const today = ymd(f.today);
  const thisMonth = `${today.slice(0, 7)}-01`;
  const tables = await tablesIn(q, cafeId, thisMonth, f.tables, true);
  const tier = tierFor(cfg, tables);
  const next = new Date(`${thisMonth}T00:00:00Z`); next.setUTCMonth(next.getUTCMonth() + 1);
  const free = ymd(f.free_until);
  const salesSoFar = await salesBetween(q, cafeId, thisMonth, ymd(next), free);
  const { rows } = await q.query(
    `SELECT month, tables, pct::float, cap::float, sales::float, amount::float, status
       FROM platform_charges WHERE cafe_id = $1 ORDER BY month DESC LIMIT 12`, [cafeId]);
  const due = r2(rows.filter((r) => r.status === 'due').reduce((s, r) => s + r.amount, 0));
  return {
    free_until: free,
    in_free_period: today < free,
    tables,
    tier: { label: tier.label, pct: tier.pct, cap: tier.cap },
    tiers: cfg.tiers,
    free_months: cfg.free_months,
    this_month: { sales: salesSoFar, amount: chargeFor(tier, salesSoFar) },
    due,
    months: rows.map((r) => ({ ...r, month: ymd(r.month) })),
  };
}

// Due charges for finished months (refreshed first)
async function dueAmount(q, cafeId) {
  await syncCharges(q, cafeId);
  const { rows: [r] } = await q.query(
    `SELECT COALESCE(SUM(amount), 0)::float AS due FROM platform_charges WHERE cafe_id = $1 AND status = 'due'`, [cafeId]);
  return r2(r.due);
}

// Mark them settled with the rest of the balance; returns the amount settled
async function settleDue(q, cafeId, settlementId = null) {
  const { rows } = await q.query(
    `UPDATE platform_charges SET status = 'settled', settled_at = NOW(), settlement_id = $2
      WHERE cafe_id = $1 AND status = 'due' RETURNING amount::float`, [cafeId, settlementId]);
  return r2(rows.reduce((s, r) => s + r.amount, 0));
}

// Daily: tell cafés 7 days before their free months end, and on the day the
// charge starts — with their size, rate and cap, so nothing is a surprise
async function freeEndingReminders(io = null, today = null) {
  const { notify } = require('./notificationService');
  const db = require('../config/database');
  const cfg = await config();
  const { rows } = await db.query(
    `WITH c AS (
       SELECT c.id, c.email,
              COALESCE(c.platform_free_until,
                ((c.created_at AT TIME ZONE '${TZ}')::date + make_interval(months => $1))::date) AS free_until,
              (SELECT COUNT(*) FROM cafe_tables t WHERE t.cafe_id = c.id AND t.is_active)::int AS tables
         FROM cafes c WHERE c.is_active = true)
     SELECT *, (free_until - COALESCE($2::date, (NOW() AT TIME ZONE '${TZ}')::date)) AS days_left
       FROM c WHERE (free_until - COALESCE($2::date, (NOW() AT TIME ZONE '${TZ}')::date)) IN (7, 0)`,
    [cfg.free_months, today]);
  for (const c of rows) {
    const t = tierFor(cfg, c.tables);
    const rule = `the ${t.label} plan (${c.tables} table${c.tables === 1 ? '' : 's'}): ${t.pct}% of food sales${t.cap > 0 ? `, never more than ₹${t.cap.toLocaleString('en-IN')} a month` : ''}`;
    const until = ymd(c.free_until);
    await notify(io, c.id, c.email, Number(c.days_left) === 7
      ? { type: 'free_period_ending', title: 'Your free months end in 7 days',
          body: `From ${until} the platform charge is ${rule}. See Billing for details.`, email: true }
      : { type: 'free_period_ended', title: 'Your platform charge starts today',
          body: `It is ${rule}, worked out once a month. Your size and charge are on Billing.`, email: true }
    ).catch(() => {});
  }
  return rows.length;
}

module.exports = { DEFAULTS, config, tierFor, chargeFor, syncCharges, summary, dueAmount, settleDue, freeEndingReminders };
