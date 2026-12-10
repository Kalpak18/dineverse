import QRCode from 'qrcode';

// UPI "pay" links and QR codes for an exact amount. Any UPI app (GPay,
// PhonePe, Paytm, BHIM…) opens with the café, amount and bill note filled in,
// and the money goes straight to the café's own UPI ID.
// `tr` (merchant transaction ref) is left out on purpose: apps reject it for
// personal / non-merchant UPI IDs, which most small cafés use.

const VPA_RE = /^[a-z0-9._-]{2,256}@[a-z][a-z0-9.-]{1,63}$/i;

export const isValidVpa = (vpa) => VPA_RE.test(String(vpa || '').trim());

// Café can take UPI for this amount: a valid UPI ID, rupees, something to pay
export const canUpiPay = (cafe, amount) =>
  isValidVpa(cafe?.upi_id) && (cafe?.currency || 'INR') === 'INR' && Number(amount) > 0;

export function upiLink({ vpa, payee, amount, note }) {
  const params = new URLSearchParams({
    pa: String(vpa).trim(),
    pn: String(payee || 'Cafe').replace(/[^\w .&-]/g, '').slice(0, 40) || 'Cafe',
    am: Number(amount).toFixed(2),
    cu: 'INR',
  });
  if (note) params.set('tn', String(note).replace(/[^\w .#/-]/g, '').slice(0, 60));
  return `upi://pay?${params.toString()}`;
}

// The bill's UPI link: exact amount, bill number in the note so the café can
// match the payment in its UPI app
export const billUpiLink = (cafe, amount, billNo) => upiLink({
  vpa: cafe.upi_id, payee: cafe.name, amount, note: billNo ? `Bill ${billNo}` : undefined,
});

// QR code as an inline SVG string (synchronous, no canvas, no network), so it
// works inside print documents and the sandboxed preview
export function qrSvg(text, { size = 168, margin = 2, label = 'UPI payment QR code' } = {}) {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size;
  const dim = n + margin * 2;
  let path = '';
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (qr.modules.get(y, x)) path += `M${x + margin} ${y + margin}h1v1h-1z`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${size}" height="${size}" shape-rendering="crispEdges" role="img" aria-label="${label.replace(/[<>"&]/g, '')}"><rect width="${dim}" height="${dim}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}
