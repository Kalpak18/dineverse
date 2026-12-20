export const fmtOrderNum  = (n)   => String(n).padStart(4, '0');
// fmtToken — the returned string includes the prefix; callers must NOT add '#'.
// dine-in: "#42" | takeaway: "TK 42" | delivery: "D 42"
export const fmtToken = (n, orderType) => {
  if (n == null) return '–';
  const num = String(n).padStart(2, '0');
  if (orderType === 'takeaway') return `TK ${num}`;
  if (orderType === 'delivery') return `D ${num}`;
  return `#${num}`;
};
export const fmtPrice     = (n)   => parseFloat(n).toFixed(2);

const CURRENCY_SYMBOLS = {
  INR: '₹', USD: '$', EUR: '€', GBP: '£', AUD: 'A$',
  CAD: 'C$', SGD: 'S$', AED: 'د.إ', JPY: '¥', CNY: '¥',
};
export const currencySymbol = (currency = 'INR') =>
  CURRENCY_SYMBOLS[currency] ?? (currency + ' ');

// Screens show "₹73" for whole amounts and "₹72.50" otherwise; pass
// { exact: true } for tax reports. Printed bills format money on their own.
export const fmtCurrency  = (n, currency = 'INR', { exact = false } = {}) => {
  const v = parseFloat(n);
  const whole = Number.isFinite(v) && Math.abs(v - Math.round(v)) < 0.005;
  return `${currencySymbol(currency)}${!exact && whole ? String(Math.round(v)) : fmtPrice(n)}`;
};
// One clock everywhere: 12-hour with am/pm ("7:30 pm")
export const fmtClock     = (d) =>
  new Date(d).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
export const fmtTime      = (str) => fmtClock(str);
// "19:30" or "19:30:00" (a time of day stored without a date) -> "7:30 pm"
export const fmtHHMM = (t) => {
  const m = String(t ?? '').match(/^(\d{1,2}):(\d{2})/);
  if (!m) return t ? String(t) : '';
  const h = Number(m[1]);
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? 'am' : 'pm'}`;
};

// Shows "Today, 02:30 PM" / "Yesterday, 11:00 AM" / "12 Apr 2025, 02:30 PM"
export const fmtDateTime  = (str) => {
  const d       = new Date(str);
  const today   = new Date().toDateString();
  const yest    = new Date(Date.now() - 86400000).toDateString();
  const timeStr = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === today) return `Today, ${timeStr}`;
  if (d.toDateString() === yest)  return `Yesterday, ${timeStr}`;
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) + ', ' + timeStr;
};

// Group orders by date — returns array of { label, orders }
export const groupByDate  = (orders) => {
  const today     = new Date().toDateString();
  const yesterday = new Date(Date.now() - 86400000).toDateString();
  const groups    = {};
  for (const o of orders) {
    const d   = new Date(o.created_at);
    const key = d.toDateString();
    const label = key === today     ? 'Today'
                : key === yesterday ? 'Yesterday'
                : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
    if (!groups[key]) groups[key] = { label, ts: d.getTime(), orders: [] };
    groups[key].orders.push(o);
  }
  // Newest group first
  return Object.values(groups).sort((a, b) => b.ts - a.ts);
};
