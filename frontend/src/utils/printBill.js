import { tableName } from './tableName';
import { printDocument } from './printWindow';
import { canUpiPay, billUpiLink, qrSvg } from './upiPay';
import { recordReceiptPrint } from '../services/api';
import { drawerKickEnabled } from './printers';

/**
 * printBill — an 80 mm (also fine on 58 mm) restaurant bill / tax invoice,
 * shown in the in-app preview (Print · WhatsApp · Share).
 *
 *  - Café is the headline; GSTIN / FSSAI under it (Indian bill rules)
 *  - Items: name, qty, rate, amount (rates are the menu prices charged)
 *  - GST exclusive: Subtotal + CGST + SGST. GST inclusive: "includes" lines
 *  - Unpaid bill with a café UPI ID: "Scan to pay" QR for the exact amount due
 *    (any UPI app; money goes straight to the café)
 *  - PAID stamp with mode once settled
 *
 * @param {object} params
 * @param {object} params.cafe         — cafe from AuthContext
 * @param {object} params.bill         — { isTakeaway, table_number, customerName, orderNumber,
 *                                         aggregatedItems:[{name,qty,total}], total, orders, … }
 * @param {number|null} params.cashReceived
 * @param {string}      params.paymentMode  — 'cash' | 'upi' | 'card' | 'online' | 'pending' | 'split'
 * @param {boolean}     params.isPaid       — true → PAID, false → bill to pay (with UPI QR)
 * @param {number|null} params.copyNo       — receipt print count; 2+ prints "DUPLICATE COPY"
 */
const CURRENCY_SYMBOLS = {
  INR: '₹', USD: '$', EUR: '€', GBP: '£', AUD: 'A$',
  CAD: 'C$', SGD: 'S$', AED: 'د.إ', JPY: '¥', CNY: '¥',
};
const MODE_LABEL = { cash: 'Cash', upi: 'UPI', card: 'Card', online: 'Online', pending: 'Pending', split: 'Split' };

/**
 * Paid receipts go through here: the server counts the print first, so a
 * reprint says DUPLICATE COPY. Printing never waits more than ~2.5 s on the
 * network — offline, the receipt prints without the count.
 */
export async function printReceiptCounted(args, orderId = args?.bill?.orders?.[0]?.id) {
  let copyNo = null;
  if (orderId) {
    try {
      const res = await Promise.race([
        recordReceiptPrint(orderId),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 2500)),
      ]);
      copyNo = res?.data?.receipt_prints ?? null;
    } catch { /* print anyway */ }
  }
  printBill({ ...args, copyNo });
}

export function printBill({ cafe, bill, cashReceived = null, paymentMode = 'cash', isPaid = false, splits = null, copyNo = null }) {
  const sym = escHtml(CURRENCY_SYMBOLS[cafe?.currency] ?? ((cafe?.currency || 'INR') + ' '));
  const prefix    = cafe?.bill_prefix || 'INV';
  // daily_order_number resets each day — preferred for display; fall back to global serial
  const dailyNum  = bill.orderNumber || bill.orders?.[0]?.daily_order_number || bill.orders?.[0]?.order_number || 0;
  const orderNum  = bill.orders?.[0]?.order_number || dailyNum;
  const invoiceNo = `${prefix}-${String(orderNum).padStart(4, '0')}`;
  // Billed offline and synced since: the paper bill carried this number
  const offRef = bill.orders?.find((o) => o.offline_ref && !o._offline)?.offline_ref || null;

  // The order's own time, not "now"
  const orderTimestamp = bill.orders?.[0]?.created_at;
  const when    = orderTimestamp ? new Date(orderTimestamp) : new Date();
  const dateStr = when.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  const timeStr = when.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });

  // ── GST ──────────────────────────────────────────────────────────────────
  const gstRate      = parseFloat(cafe?.gst_rate ?? 5);
  const taxInclusive = cafe?.tax_inclusive === true;
  const total        = num(bill.total);
  // Stored tax from the order snapshots; re-derived only when missing
  const storedTax = (bill.orders || []).reduce((sum, o) => {
    const t = parseFloat(o.tax_amount ?? -1);
    return sum < 0 || t < 0 ? -1 : sum + t;
  }, 0);
  const hasGst = !!cafe?.gst_number && gstRate > 0;
  let totalTax = 0;
  if (hasGst) {
    if (storedTax >= 0 && (bill.orders || []).length) totalTax = storedTax;
    else if (bill.taxAmount != null) totalTax = num(bill.taxAmount);
    else { const base = total / (1 + gstRate / 100); totalTax = total - base; }
  }
  const cgst = totalTax / 2;
  const sgst = totalTax - cgst; // halves always add back to the tax exactly
  const halfRate = trimRate(gstRate / 2);

  const itemsTotal  = (bill.aggregatedItems || []).reduce((s, i) => s + num(i.total), 0);
  const discountAmt = num(bill.discountAmount);
  const tipAmt      = num(bill.tipAmount);
  const deliveryFee = num(bill.deliveryFee);
  const platformFee = num(bill.platformFee);
  const platformFeeRate = num(bill.platformFeeRate);
  const handlingFee = num(bill.handlingFee);
  const feeWaived = num(bill.feeWaived);
  const appFeeLabel = bill.dv ? 'Platform fee' : 'App fee';

  // Paid so far (payment can be taken in parts); the QR asks for the rest only
  const paidSoFar = isPaid ? total : Math.min(total, (bill.orders || []).reduce((s, o) => s + num(o.amount_paid), 0));
  const due = round2(total - paidSoFar);
  const change = cashReceived != null ? num(cashReceived) - total : null;
  const modeLabel = MODE_LABEL[paymentMode] || paymentMode;

  const customerName = bill.isTakeaway ? bill.customerName : (bill.orders?.[0]?.customer_name || '');
  const where = bill.isTakeaway ? 'Takeaway' : tableName(bill.table_number);
  const totalQty = (bill.aggregatedItems || []).reduce((s, i) => s + (Number(i.qty) || 0), 0);

  // UPI QR only on a bill still to be paid, in rupees, to a valid UPI ID
  const upiLink = !isPaid && due > 0 && canUpiPay(cafe, due) ? billUpiLink(cafe, due, invoiceNo) : null;
  const duplicate = isPaid && Number(copyNo) > 1;
  // "Rate us on Google" QR on paid receipts (the café's own review link)
  const reviewUrl = isPaid && /^https:\/\//i.test(cafe?.google_review_url || '') ? cafe.google_review_url : null;

  // ── Rows ─────────────────────────────────────────────────────────────────
  const itemRows = (bill.aggregatedItems || []).map((item) => {
    const qty = Number(item.qty) || 0;
    const line = num(item.total);
    return `<tr>
        <td class="item">${escHtml(item.name)}</td>
        <td class="c">${qty}</td>
        <td class="r">${fmt(qty ? line / qty : 0)}</td>
        <td class="r">${fmt(line)}</td>
      </tr>`;
  }).join('');

  const row = (label, value, cls = '') =>
    `<tr class="${cls}"><td>${label}</td><td class="r">${value}</td></tr>`;

  const totalsRows = [
    row(`Items total <span class="muted">(${totalQty} ${totalQty === 1 ? 'item' : 'items'})</span>`, `${sym}${fmt(itemsTotal)}`),
    discountAmt > 0 ? row('Discount', `−${sym}${fmt(discountAmt)}`) : '',
    hasGst && !taxInclusive ? row(`CGST @ ${halfRate}%`, `${sym}${fmt(cgst)}`, 'sub') : '',
    hasGst && !taxInclusive ? row(`SGST @ ${halfRate}%`, `${sym}${fmt(sgst)}`, 'sub') : '',
    deliveryFee > 0 ? row('Delivery fee', `${sym}${fmt(deliveryFee)}`) : '',
    feeWaived > 0 ? row('First delivery free', `-${sym}${fmt(feeWaived)}`) : '',
    handlingFee > 0 ? row('Handling charge', `${sym}${fmt(handlingFee)}`) : '',
    platformFee > 0 ? row(platformFeeRate > 0 ? `Platform charge (${trimRate(platformFeeRate)}%)` : appFeeLabel, `${sym}${fmt(platformFee)}`) : '',
    tipAmt > 0 ? row('Tip', `${sym}${fmt(tipAmt)}`) : '',
  ].join('');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>${escHtml(invoiceNo)}</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    font-family: -apple-system, 'Segoe UI', Roboto, Arial, Helvetica, sans-serif;
    font-size: 12px; line-height: 1.4; color: #000; background: #fff;
    width: 80mm; max-width: 100%; margin: 0 auto; padding: 5mm 4mm 8mm;
    font-variant-numeric: tabular-nums;
  }
  .brand { text-align: center; }
  .logo { display: block; max-height: 48px; max-width: 55%; margin: 0 auto 4px; object-fit: contain; filter: grayscale(1); }
  .cafe-name { font-size: 19px; font-weight: 800; line-height: 1.2; letter-spacing: 0.3px; word-break: break-word; }
  .addr { font-size: 10.5px; color: #222; margin-top: 2px; }
  .ids { font-size: 10px; color: #222; margin-top: 2px; }
  .doc-title {
    text-align: center; font-size: 11px; font-weight: 800; letter-spacing: 2.5px;
    margin: 7px 0 5px; padding: 3px 0; border-top: 1px solid #000; border-bottom: 1px solid #000;
  }
  .meta { display: grid; grid-template-columns: auto 1fr; column-gap: 8px; font-size: 11px; }
  .meta span:nth-child(even) { text-align: right; font-weight: 600; }
  .dash { border: 0; border-top: 1px dashed #000; margin: 6px 0; }
  table { width: 100%; border-collapse: collapse; }
  .items th { font-size: 9.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; padding: 0 0 3px; border-bottom: 1px solid #000; text-align: left; }
  .items td { padding: 3px 0; vertical-align: top; font-size: 11.5px; }
  .items .item { padding-right: 4px; word-break: break-word; }
  .items .c, .items th.c { text-align: center; width: 9%; }
  .items .r, .items th.r { text-align: right; width: 19%; white-space: nowrap; }
  .totals td { padding: 1.5px 0; font-size: 11.5px; }
  .totals td.r { text-align: right; white-space: nowrap; }
  .totals .sub td { font-size: 10.5px; color: #222; padding-left: 8px; }
  .muted { color: #444; font-size: 10px; }
  .grand td { font-size: 16px; font-weight: 800; padding-top: 5px; border-top: 1px solid #000; }
  .note { font-size: 10px; color: #222; margin-top: 3px; }
  .pay { font-size: 11px; }
  .pay .line { display: flex; justify-content: space-between; }
  .stamp { display: block; width: fit-content; margin: 8px auto 2px; padding: 3px 14px; border: 2px solid #000; border-radius: 4px; font-size: 14px; font-weight: 900; letter-spacing: 3px; }
  .upi { text-align: center; margin-top: 6px; }
  .upi .due { font-size: 13px; font-weight: 800; margin-bottom: 4px; }
  .upi svg { display: block; margin: 0 auto; width: 40mm; height: 40mm; }
  .upi .vpa { font-size: 10.5px; margin-top: 3px; font-weight: 600; word-break: break-all; }
  .upi .hint { font-size: 9.5px; color: #333; margin-top: 2px; }
  .footer { text-align: center; font-size: 10.5px; margin-top: 4px; }
  .dup { text-align: center; font-size: 12px; font-weight: 900; letter-spacing: 2px; border: 2px dashed #000; padding: 3px 0; margin-bottom: 6px; }
  .review { text-align: center; margin-top: 6px; }
  .review svg { display: block; margin: 2px auto 0; width: 26mm; height: 26mm; }
  .review p { font-size: 10.5px; font-weight: 700; }
  .powered { text-align: center; font-size: 8.5px; color: #666; margin-top: 6px; }
  @media print {
    body { width: 80mm; margin: 0; padding: 2mm 4mm 10mm; }
    @page { margin: 0; size: 80mm auto; }
  }
</style>
</head>
<body>
  ${duplicate ? `<p class="dup">DUPLICATE COPY · PRINT #${Number(copyNo)}</p>` : ''}
  <div class="brand">
    ${cafe?.logo_url ? `<img class="logo" src="${escHtml(cafe.logo_url)}" alt="" />` : ''}
    <p class="cafe-name">${escHtml(cafe?.name || 'Café')}</p>
    ${cafe?.address ? `<p class="addr">${escHtml(cafe.address)}</p>` : ''}
    ${cafe?.phone ? `<p class="addr">Ph: ${escHtml(cafe.phone)}</p>` : ''}
    ${cafe?.gst_number || cafe?.fssai_number ? `<p class="ids">${[
      cafe?.gst_number && `GSTIN: ${escHtml(cafe.gst_number.toUpperCase())}`,
      cafe?.fssai_number && `FSSAI: ${escHtml(cafe.fssai_number)}`,
    ].filter(Boolean).join(' &nbsp;·&nbsp; ')}</p>` : ''}
  </div>

  <div class="doc-title">${hasGst ? 'TAX INVOICE' : isPaid ? 'RECEIPT' : 'BILL'}</div>

  <div class="meta">
    <span>Bill No</span><span>${escHtml(invoiceNo)}</span>
    ${offRef ? `<span>Offline bill</span><span>${escHtml(offRef)}</span>` : ''}
    <span>Date</span><span>${dateStr}, ${timeStr}</span>
    <span>Order</span><span>#${escHtml(dailyNum)} · ${escHtml(where)}</span>
    ${customerName ? `<span>Customer</span><span>${escHtml(customerName)}</span>` : ''}
  </div>

  <hr class="dash" />

  <table class="items">
    <thead><tr><th>Item</th><th class="c">Qty</th><th class="r">Rate</th><th class="r">Amount</th></tr></thead>
    <tbody>${itemRows}</tbody>
  </table>

  <hr class="dash" />

  <table class="totals">
    ${totalsRows}
    <tr class="grand"><td>TOTAL</td><td class="r">${sym}${fmt(total)}</td></tr>
    ${cashReceived != null ? row('Cash received', `${sym}${fmt(cashReceived)}`) + row('Change returned', `${sym}${fmt(change)}`) : ''}
    ${!isPaid && paidSoFar > 0 ? row('Paid so far', `−${sym}${fmt(paidSoFar)}`) + row('<strong>Balance due</strong>', `<strong>${sym}${fmt(due)}</strong>`) : ''}
  </table>
  ${hasGst && taxInclusive ? `<p class="note">Prices include GST: CGST @ ${halfRate}% ${sym}${fmt(cgst)} · SGST @ ${halfRate}% ${sym}${fmt(sgst)}</p>` : ''}
  ${hasGst ? '<p class="note">SAC 996331 · Restaurant service</p>' : ''}

  <hr class="dash" />

  ${isPaid ? `
  <div class="pay">
    <div class="line"><span>Paid by</span><strong>${escHtml(modeLabel)}</strong></div>
    ${Array.isArray(splits) && splits.length ? splits.map((s, i) => `
    <div class="line"><span>&nbsp; Share ${i + 1} · ${escHtml(MODE_LABEL[s.mode] || s.mode)}</span><span>${sym}${fmt(s.amount)}</span></div>`).join('') : ''}
  </div>
  <span class="stamp">PAID</span>` : upiLink ? `
  <div class="upi">
    <p class="due">Scan &amp; pay ${sym}${fmt(due)}</p>
    ${qrSvg(upiLink)}
    <p class="vpa">UPI: ${escHtml(cafe.upi_id)}</p>
    <p class="hint">GPay · PhonePe · Paytm · any UPI app — amount is filled in</p>
  </div>` : `
  <span class="stamp">TO PAY ${sym}${fmt(due)}</span>`}

  <hr class="dash" />

  <div class="footer">
    <p>${escHtml(cafe?.bill_footer || 'Thank you for visiting! See you again.')}</p>
  </div>
  ${reviewUrl ? `<div class="review"><p>Loved it? Rate us on Google</p>${qrSvg(reviewUrl, { size: 120, label: 'Google review QR code' })}</div>` : ''}
  <p class="powered">Powered by DineVerse</p>
</body>
</html>`;

  // Plain-text copy for WhatsApp / share (digital bills are common in India)
  const shareText = [
    ...(duplicate ? ['_DUPLICATE COPY_'] : []),
    `*${cafe?.name || 'Bill'}*`,
    `${hasGst ? 'Tax Invoice' : 'Bill'} ${invoiceNo} · ${dateStr}, ${timeStr}`,
    `Order #${dailyNum} · ${where}`,
    '',
    ...(bill.aggregatedItems || []).map((i) => `${i.qty} × ${i.name} — ${sym}${fmt(i.total)}`),
    '',
    ...(discountAmt > 0 ? [`Discount -${sym}${fmt(discountAmt)}`] : []),
    ...(hasGst ? [`CGST ${sym}${fmt(cgst)} · SGST ${sym}${fmt(sgst)}${taxInclusive ? ' (included)' : ''}`] : []),
    ...(deliveryFee > 0 ? [`Delivery fee ${sym}${fmt(deliveryFee)}`] : []),
    ...(feeWaived > 0 ? [`First delivery free -${sym}${fmt(feeWaived)}`] : []),
    ...(handlingFee > 0 ? [`Handling charge ${sym}${fmt(handlingFee)}`] : []),
    ...(platformFee > 0 ? [`${platformFeeRate > 0 ? 'Platform charge' : appFeeLabel} ${sym}${fmt(platformFee)}`] : []),
    ...(tipAmt > 0 ? [`Tip ${sym}${fmt(tipAmt)}`] : []),
    `*Total ${sym}${fmt(total)}*${isPaid ? ` · Paid (${modeLabel})` : ''}`,
    ...(!isPaid && paidSoFar > 0 ? [`Balance due ${sym}${fmt(due)}`] : []),
    ...(upiLink ? ['', `Pay ${sym}${fmt(due)} by UPI to ${cafe.upi_id}`] : []),
    ...(cafe?.gst_number ? [`GSTIN ${cafe.gst_number.toUpperCase()}`] : []),
    '',
    cafe?.bill_footer || 'Thank you for visiting!',
    ...(reviewUrl ? ['', `Loved it? Rate us on Google: ${reviewUrl}`] : []),
  ].join('\n').replace(/&#[0-9]+;|&[a-z]+;/g, (e) => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"' }[e] || e));
  // The customer's number from any order on this bill (a waiter may have
  // placed the first round without it), else the delivery number
  const phone = bill.customerPhone ||
    (bill.orders || []).map((o) => o.customer_phone).find(Boolean) ||
    (bill.orders || []).map((o) => o.delivery_phone).find(Boolean) || '';

  // The same bill as receipt lines, for a thermal printer (ESC/POS)
  const money = (n) => `Rs.${fmt(n)}`;
  const receipt = [
    duplicate && { text: `** DUPLICATE COPY #${Number(copyNo)} **`, align: 'center', bold: true },
    { text: cafe?.name || 'Bill', align: 'center', bold: true, big: true },
    cafe?.address && { text: cafe.address, align: 'center' },
    cafe?.phone && { text: `Ph: ${cafe.phone}`, align: 'center' },
    cafe?.gst_number && { text: `GSTIN: ${cafe.gst_number.toUpperCase()}`, align: 'center' },
    cafe?.fssai_number && { text: `FSSAI: ${cafe.fssai_number}`, align: 'center' },
    { rule: '=' },
    { text: hasGst ? 'TAX INVOICE' : isPaid ? 'RECEIPT' : 'BILL', align: 'center', bold: true },
    { rule: '=' },
    { left: 'Bill No', right: invoiceNo },
    offRef && { left: 'Offline bill', right: offRef },
    { left: 'Date', right: `${dateStr} ${timeStr}` },
    { left: 'Order', right: `#${dailyNum} ${where}` },
    customerName && { left: 'Customer', right: customerName },
    { rule: '-' },
    ...(bill.aggregatedItems || []).map((i) => ({ qty: i.qty, name: i.name, amount: fmt(i.total) })),
    { rule: '-' },
    { left: `Items total (${totalQty})`, right: money(itemsTotal) },
    discountAmt > 0 && { left: 'Discount', right: `-${money(discountAmt)}` },
    hasGst && !taxInclusive && { left: `  CGST @ ${halfRate}%`, right: money(cgst) },
    hasGst && !taxInclusive && { left: `  SGST @ ${halfRate}%`, right: money(sgst) },
    deliveryFee > 0 && { left: 'Delivery fee', right: money(deliveryFee) },
    feeWaived > 0 && { left: 'First delivery free', right: `-${money(feeWaived)}` },
    handlingFee > 0 && { left: 'Handling charge', right: money(handlingFee) },
    platformFee > 0 && { left: platformFeeRate > 0 ? `Platform charge (${trimRate(platformFeeRate)}%)` : appFeeLabel, right: money(platformFee) },
    tipAmt > 0 && { left: 'Tip', right: money(tipAmt) },
    { rule: '-' },
    { left: 'TOTAL', right: money(total), bold: true },
    cashReceived != null && { left: 'Cash received', right: money(cashReceived) },
    cashReceived != null && { left: 'Change', right: money(change) },
    !isPaid && paidSoFar > 0 && { left: 'Paid so far', right: `-${money(paidSoFar)}` },
    !isPaid && paidSoFar > 0 && { left: 'Balance due', right: money(due), bold: true },
    hasGst && taxInclusive && { text: `Prices include GST (CGST ${money(cgst)} + SGST ${money(sgst)})`, align: 'center' },
    { rule: '-' },
    ...(isPaid ? [
      { left: 'Paid by', right: modeLabel },
      ...(Array.isArray(splits) ? splits.map((sp, i) => ({ left: `  Share ${i + 1} (${sp.mode})`, right: money(sp.amount) })) : []),
      { text: '** PAID **', align: 'center', bold: true },
    ] : upiLink ? [
      { text: `Scan & pay ${money(due)}`, align: 'center', bold: true },
      { qr: upiLink, size: 6 },
      { text: `UPI: ${cafe.upi_id}`, align: 'center' },
    ] : [
      { text: `** TO PAY ${money(due)} **`, align: 'center', bold: true },
    ]),
    { rule: '-' },
    { text: cafe?.bill_footer || 'Thank you for visiting! See you again.', align: 'center' },
    reviewUrl && { text: 'Rate us on Google', align: 'center', bold: true },
    reviewUrl && { qr: reviewUrl, size: 4 },
    // Cash taken: pop the cash drawer (first print only, if one is connected)
    isPaid && !duplicate && (paymentMode === 'cash' || (Array.isArray(splits) && splits.some((sp) => sp.mode === 'cash')))
      && safeDrawer() && { drawer: true },
  ].filter(Boolean);

  printDocument(html, { title: isPaid ? 'Receipt' : 'Bill', share: { text: shareText, phone }, receipt });
}

function safeDrawer() {
  try { return drawerKickEnabled(); } catch { return false; }
}

function num(n) {
  const v = parseFloat(n);
  return Number.isFinite(v) ? v : 0;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function fmt(n) {
  return num(n).toFixed(2);
}

// 2.5 → "2.5", 9 → "9", 2.50 → "2.5"
function trimRate(r) {
  return String(Math.round(Number(r) * 100) / 100);
}

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
