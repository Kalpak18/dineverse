import { useMemo } from 'react';
import { canUpiPay, upiLink, qrSvg, isValidVpa } from '../utils/upiPay';
import { fmtCurrency } from '../utils/formatters';

// "Scan & pay" QR for an exact amount, shown on the cashier's screen (turn the
// tablet / phone to the customer). Money goes straight to the café's UPI ID;
// staff confirm it arrived (UPI app / soundbox) before Mark Paid.
export default function UpiPayQR({ cafe, amount, note, compact = false, label }) {
  const link = useMemo(
    () => (canUpiPay(cafe, amount) ? upiLink({ vpa: cafe.upi_id, payee: cafe.name, amount, note }) : null),
    [cafe, amount, note]
  );
  const svg = useMemo(() => (link ? qrSvg(link, { size: compact ? 120 : 150 }) : null), [link, compact]);

  if (!isValidVpa(cafe?.upi_id)) {
    return (
      <p className="text-xs text-center text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
        Add your café's UPI ID in Profile to show a pay-by-UPI QR with the exact amount.
      </p>
    );
  }
  if (!link) return null;

  return (
    <div className="rounded-2xl border border-blue-200 bg-blue-50 px-3 py-2.5 text-center" data-testid="upi-qr">
      <p className="text-sm font-bold text-blue-900">{label || 'Scan & pay'} {fmtCurrency(amount, cafe?.currency)}</p>
      {/* QR is generated locally from our own UPI link (numbers only in the SVG path) */}
      <div className="mx-auto mt-2 w-fit rounded-xl bg-white p-2 shadow-sm" aria-label={`UPI QR for ${fmtCurrency(amount, cafe?.currency)}`}
        dangerouslySetInnerHTML={{ __html: svg }} />
      <p className="mt-2 text-xs font-semibold text-blue-900 break-all">UPI: {cafe.upi_id}</p>
      {!compact && (
        <p className="mt-1 text-[11px] text-blue-800">
          Any UPI app fills in the amount. Check it arrived (UPI app / soundbox), then tap Mark Paid.
        </p>
      )}
    </div>
  );
}
