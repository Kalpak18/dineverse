// GST report for a café's own sales (what its bills charged), laid out like
// the returns: GSTR-3B 3.1(a), GSTR-1 B2C (small) by rate, HSN/SAC summary
// and the document (bill number) summary — plus the money on bills that is
// NOT the café's taxable turnover (DineVerse app fee, delivery, tips).
//
// Figures come from each bill as stored, so the report always matches the
// bills customers were given:
//   food value  = final_amount − tip − delivery fee − app fee
//   taxable     = food value − GST on the bill
//   CGST = SGST = half the GST, as printed (intra-state restaurant service)
const db = require('../config/database');

const SAC = '996331'; // Services by restaurants, cafés and similar eating facilities incl. takeaway
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// GST state codes (first two digits of a GSTIN)
const STATE_CODES = {
  'jammu and kashmir': '01', 'himachal pradesh': '02', punjab: '03', chandigarh: '04', uttarakhand: '05',
  haryana: '06', delhi: '07', rajasthan: '08', 'uttar pradesh': '09', bihar: '10', sikkim: '11',
  'arunachal pradesh': '12', nagaland: '13', manipur: '14', mizoram: '15', tripura: '16', meghalaya: '17',
  assam: '18', 'west bengal': '19', jharkhand: '20', odisha: '21', chhattisgarh: '22', 'madhya pradesh': '23',
  gujarat: '24', 'dadra and nagar haveli and daman and diu': '26', maharashtra: '27', karnataka: '29', goa: '30',
  lakshadweep: '31', kerala: '32', 'tamil nadu': '33', puducherry: '34', 'andaman and nicobar islands': '35',
  telangana: '36', 'andhra pradesh': '37', ladakh: '38',
};
function stateCode(gstin, state) {
  const g = String(gstin || '').trim();
  if (/^\d{2}[A-Z0-9]{13}$/i.test(g)) return g.slice(0, 2);
  return STATE_CODES[String(state || '').trim().toLowerCase()] || null;
}

// One bill → its GST lines. Rounded to paise once, here.
function invoiceLine(o, prefix) {
  const tip = r2(o.tip_amount);
  const delivery = r2(o.delivery_fee);
  const appFee = r2(o.platform_fee);
  const value = r2(o.final_amount);
  const tax = r2(o.tax_amount);
  const food = r2(value - tip - delivery - appFee);
  const cgst = r2(tax / 2);
  return {
    invoice_no: `${prefix}-${String(o.order_number).padStart(4, '0')}`,
    order_number: Number(o.order_number),
    date: o.bill_date,
    order_type: o.order_type,
    rate: Number(o.tax_rate) || 0,
    taxable: r2(food - tax),
    // Equal halves, as printed on the bill (may differ from the bill's GST by a paisa)
    cgst,
    sgst: cgst,
    tax,
    discount: r2(o.discount_amount),
    delivery, tip, app_fee: appFee,
    value,
    payment_mode: o.payment_mode || (o.payment_verified ? 'online' : 'other'),
    splits: Array.isArray(o.payment_splits) ? o.payment_splits : null,
  };
}

// Money by how it was paid. A split bill's shares are stored once, on the
// bill's first order (covering the whole table); its other orders add nothing.
function addPayments(target, inv) {
  if (inv.payment_mode === 'split') {
    (inv.splits || []).forEach((s) => { target[s.mode] = r2((target[s.mode] || 0) + Number(s.amount)); });
    return;
  }
  if (!inv.value) return; // free orders (staff meal / on the house) bring in nothing
  target[inv.payment_mode] = r2((target[inv.payment_mode] || 0) + inv.value);
}

const blank = () => ({ invoices: 0, taxable: 0, cgst: 0, sgst: 0, tax: 0, value: 0, delivery: 0, tip: 0, app_fee: 0, discount: 0 });
function add(t, inv) {
  t.invoices += 1;
  for (const f of ['taxable', 'cgst', 'sgst', 'tax', 'value', 'delivery', 'tip', 'app_fee', 'discount']) t[f] = r2(t[f] + inv[f]);
}

// Pure: rows from the DB → the whole report (unit-tested)
function summarise({ cafe, rows, cancelled = [] }) {
  const prefix = cafe.bill_prefix || 'INV';
  const invoices = rows.map((o) => invoiceLine(o, prefix));
  const totals = blank();
  const byRate = new Map();
  const byDay = new Map();
  const payments = {};
  for (const inv of invoices) {
    add(totals, inv);
    if (!byRate.has(inv.rate)) byRate.set(inv.rate, blank());
    add(byRate.get(inv.rate), inv);
    if (!byDay.has(inv.date)) byDay.set(inv.date, { ...blank(), date: inv.date, payments: {} });
    const d = byDay.get(inv.date);
    add(d, inv);
    addPayments(d.payments, inv);
    addPayments(payments, inv);
  }
  const pos = stateCode(cafe.gst_number, cafe.state);
  const rates = [...byRate.entries()].sort((a, b) => a[0] - b[0]).map(([rate, t]) => ({ rate, ...t }));
  const numbers = [...invoices.map((i) => i.order_number), ...cancelled.map((c) => Number(c.order_number))].filter(Number.isFinite);
  return {
    cafe: { name: cafe.name, gstin: cafe.gst_number || null, state: cafe.state || null, state_code: pos, bill_prefix: prefix },
    totals,
    // GSTR-3B 3.1(a): outward taxable supplies (other than zero / nil / exempt)
    gstr3b: {
      taxable: r2(rates.filter((r) => r.rate > 0).reduce((s, r) => s + r.taxable, 0)),
      igst: 0,
      cgst: r2(rates.reduce((s, r) => s + r.cgst, 0)),
      sgst: r2(rates.reduce((s, r) => s + r.sgst, 0)),
      cess: 0,
      nil_exempt: r2(rates.filter((r) => r.rate === 0).reduce((s, r) => s + r.taxable, 0)),
    },
    // GSTR-1 Table 7 (B2C others): one row per rate, intra-state
    b2cs: rates.filter((r) => r.rate > 0).map((r) => ({
      type: 'OE', place_of_supply: pos, rate: r.rate, taxable: r.taxable, cgst: r.cgst, sgst: r.sgst, cess: 0,
    })),
    hsn: rates.map((r) => ({ sac: SAC, description: 'Restaurant / café service', uqc: 'NA', quantity: r.invoices, rate: r.rate,
      value: r2(r.taxable + r.tax), taxable: r.taxable, igst: 0, cgst: r.cgst, sgst: r.sgst })),
    documents: {
      from: numbers.length ? `${prefix}-${String(Math.min(...numbers)).padStart(4, '0')}` : null,
      to: numbers.length ? `${prefix}-${String(Math.max(...numbers)).padStart(4, '0')}` : null,
      total: invoices.length + cancelled.length,
      cancelled: cancelled.length,
    },
    // On the bills but not the café's taxable turnover
    other_collections: { app_fee: totals.app_fee, delivery: totals.delivery, tip: totals.tip },
    payments,
    rates,
    days: [...byDay.values()].sort((a, b) => (a.date < b.date ? -1 : 1)),
    invoices,
  };
}

// A paid bill: closed, or fully paid (taxed when billed). Demo orders never count.
const PAID = `o.source IS DISTINCT FROM 'demo' AND o.status <> 'cancelled'
  AND (o.status = 'paid' OR o.payment_verified OR (o.amount_paid > 0 AND o.amount_paid >= COALESCE(o.final_amount, o.total_amount) - 0.004))`;

async function gstReport(cafeId, from, to) {
  const { rows: [cafe] } = await db.query(
    'SELECT name, gst_number, gst_rate, state, bill_prefix FROM cafes WHERE id = $1', [cafeId]);
  // Bill date = the day the order was placed, in India time
  const day = `(o.created_at AT TIME ZONE 'Asia/Kolkata')::date`;
  const { rows } = await db.query(
    `SELECT o.order_number, o.order_type, to_char(${day}, 'YYYY-MM-DD') AS bill_date,
            COALESCE(o.tax_rate, 0) AS tax_rate, COALESCE(o.tax_amount, 0) AS tax_amount,
            COALESCE(o.final_amount, o.total_amount) AS final_amount, COALESCE(o.discount_amount, 0) AS discount_amount,
            COALESCE(o.tip_amount, 0) AS tip_amount, COALESCE(o.delivery_fee, 0) AS delivery_fee,
            COALESCE(o.platform_fee, 0) AS platform_fee, o.payment_mode, o.payment_splits, o.payment_verified
       FROM orders o
      WHERE o.cafe_id = $1 AND ${day} BETWEEN $2::date AND $3::date AND ${PAID}
      ORDER BY o.order_number`,
    [cafeId, from, to]);
  const { rows: cancelled } = await db.query(
    `SELECT o.order_number FROM orders o
      WHERE o.cafe_id = $1 AND ${day} BETWEEN $2::date AND $3::date
        AND o.status = 'cancelled' AND o.source IS DISTINCT FROM 'demo'`,
    [cafeId, from, to]);
  return { from, to, ...summarise({ cafe, rows, cancelled }) };
}

// ── Invoice register (CSV) ───────────────────────────────────────────
const csvCell = (v) => {
  const t = v == null ? '' : String(v);
  return /[",\n]/.test(t) || /^[=+\-@]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
function invoiceCsv(report) {
  const head = ['Invoice No', 'Date', 'Order type', 'GST rate %', 'Taxable value', 'CGST', 'SGST', 'Total GST',
    'Discount', 'Delivery fee', 'Tip', 'DineVerse fee', 'Invoice value', 'Paid by'];
  const lines = report.invoices.map((i) => [i.invoice_no, i.date, i.order_type, i.rate, i.taxable.toFixed(2),
    i.cgst.toFixed(2), i.sgst.toFixed(2), i.tax.toFixed(2), i.discount.toFixed(2), i.delivery.toFixed(2),
    i.tip.toFixed(2), i.app_fee.toFixed(2), i.value.toFixed(2),
    i.payment_mode === 'split' && i.splits ? i.splits.map((s) => `${s.mode} ${s.amount}`).join(' + ') : i.payment_mode]);
  const t = report.totals;
  lines.push(['TOTAL', '', '', '', t.taxable.toFixed(2), t.cgst.toFixed(2), t.sgst.toFixed(2), t.tax.toFixed(2),
    t.discount.toFixed(2), t.delivery.toFixed(2), t.tip.toFixed(2), t.app_fee.toFixed(2), t.value.toFixed(2), '']);
  return '\uFEFF' + [head, ...lines].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

// ── Tally Prime / ERP 9 import (XML) ─────────────────────────────────
// One Sales voucher per day: money in by payment ledger (debit) against
// sales, CGST, SGST and the non-turnover collections (credit). Tally
// marks debits with ISDEEMEDPOSITIVE=Yes and a negative amount.
const DEFAULT_LEDGERS = {
  sales: 'Sales - Restaurant', cgst: 'Output CGST', sgst: 'Output SGST',
  cash: 'Cash', upi: 'UPI Collections', card: 'Card Collections', online: 'Online Payments', other: 'Other Receipts',
  delivery: 'Delivery Charges', tip: 'Staff Tips Payable', app_fee: 'DineVerse Fee Payable', round: 'Round Off',
};
const LEDGER_GROUPS = {
  sales: 'Sales Accounts', cgst: 'Duties & Taxes', sgst: 'Duties & Taxes', cash: 'Cash-in-Hand',
  upi: 'Bank Accounts', card: 'Bank Accounts', online: 'Bank Accounts', other: 'Cash-in-Hand',
  delivery: 'Indirect Incomes', tip: 'Current Liabilities', app_fee: 'Current Liabilities', round: 'Indirect Expenses',
};
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const amt = (n) => (Math.round(n * 100) / 100).toFixed(2);

function cleanLedgers(input = {}) {
  const out = { ...DEFAULT_LEDGERS };
  for (const k of Object.keys(DEFAULT_LEDGERS)) {
    const v = typeof input[k] === 'string' ? input[k].trim().slice(0, 100) : '';
    if (v) out[k] = v;
  }
  return out;
}

function tallyXml(report, { company = '', ledgers: given, createLedgers = false } = {}) {
  const L = cleanLedgers(given);
  const entry = (name, amount) => {
    const debit = amount < 0;
    return `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${xml(name)}</LEDGERNAME><ISDEEMEDPOSITIVE>${debit ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE><AMOUNT>${amt(amount)}</AMOUNT></ALLLEDGERENTRIES.LIST>`;
  };
  const msgs = [];
  if (createLedgers) {
    const names = new Map();
    for (const k of Object.keys(L)) if (!names.has(L[k])) names.set(L[k], k);
    for (const [name, k] of names) {
      const tax = k === 'cgst' || k === 'sgst';
      msgs.push(`<TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME="${xml(name)}" ACTION="Create"><NAME.LIST><NAME>${xml(name)}</NAME></NAME.LIST><PARENT>${xml(LEDGER_GROUPS[k])}</PARENT>${tax ? `<TAXTYPE>GST</TAXTYPE><GSTDUTYHEAD>${k === 'cgst' ? 'Central Tax' : 'State Tax'}</GSTDUTYHEAD>` : ''}<ISBILLWISEON>No</ISBILLWISEON></LEDGER></TALLYMESSAGE>`);
    }
  }
  for (const d of report.days) {
    const debits = Object.entries(d.payments).filter(([, v]) => v > 0)
      .map(([mode, v]) => [L[mode] || L.other, -v]);
    const credits = [[L.sales, d.taxable], [L.cgst, d.cgst], [L.sgst, d.sgst],
      [L.delivery, d.delivery], [L.tip, d.tip], [L.app_fee, d.app_fee]].filter(([, v]) => v > 0);
    // Merge entries that share a ledger name
    const merged = new Map();
    for (const [n, v] of [...debits, ...credits]) merged.set(n, r2((merged.get(n) || 0) + v));
    const diff = r2([...merged.values()].reduce((s, v) => s + v, 0));
    if (Math.abs(diff) >= 0.01) merged.set(L.round, r2((merged.get(L.round) || 0) - diff));
    const rows = [...merged.entries()].filter(([, v]) => Math.abs(v) >= 0.005);
    if (!rows.length) continue;
    rows.sort((a, b) => a[1] - b[1]); // debits first
    const date = d.date.replace(/-/g, '');
    const party = rows[0][0];
    msgs.push(`<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER VCHTYPE="Sales" ACTION="Create" OBJVIEW="Accounting Voucher View">`
      + `<DATE>${date}</DATE><EFFECTIVEDATE>${date}</EFFECTIVEDATE><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>`
      + `<VOUCHERNUMBER>DV-${date}</VOUCHERNUMBER><REFERENCE>DV-${date}</REFERENCE><PARTYLEDGERNAME>${xml(party)}</PARTYLEDGERNAME>`
      + `<PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>`
      + `<NARRATION>${xml(`DineVerse sales ${d.date}: ${d.invoices} bill${d.invoices === 1 ? '' : 's'}`)}</NARRATION>`
      + rows.map(([n, v]) => entry(n, v)).join('')
      + '</VOUCHER></TALLYMESSAGE>');
  }
  return '<?xml version="1.0" encoding="UTF-8"?>\n<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA>'
    + `<REQUESTDESC><REPORTNAME>All Masters</REPORTNAME>${company ? `<STATICVARIABLES><SVCURRENTCOMPANY>${xml(company)}</SVCURRENTCOMPANY></STATICVARIABLES>` : ''}</REQUESTDESC>`
    + `<REQUESTDATA>${msgs.join('\n')}</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>\n`;
}

module.exports = { gstReport, summarise, stateCode, invoiceCsv, tallyXml, cleanLedgers, DEFAULT_LEDGERS, SAC };
