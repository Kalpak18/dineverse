import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import toast from 'react-hot-toast';
import { Smartphone, Copy } from 'lucide-react';
import { fmtCurrency } from '../utils/formatters';

// Pay an exact amount to a UPI ID: scan the QR from any UPI app (on a laptop)
// or tap to open the UPI app (on a phone).
export function upiLink({ vpa, name, amount, note }) {
  return `upi://pay?${new URLSearchParams({
    pa: vpa, pn: (name || '').slice(0, 40), am: Number(amount).toFixed(2), cu: 'INR', tn: (note || '').slice(0, 50),
  })}`;
}

export default function UpiQr({ vpa, name, amount, note, dark = false }) {
  const [src, setSrc] = useState(null);
  const link = upiLink({ vpa, name, amount, note });
  useEffect(() => {
    QRCode.toDataURL(link, { margin: 1, width: 220 }).then(setSrc).catch(() => setSrc(null));
  }, [link]);
  const copy = () => navigator.clipboard?.writeText(vpa).then(() => toast.success('UPI ID copied')).catch(() => {});
  return (
    <div className="flex flex-col items-center gap-2" data-testid="upi-qr">
      {src && <img src={src} alt={`UPI QR to pay ${fmtCurrency(amount)} to ${vpa}`} className="w-48 h-48 rounded-xl bg-white p-1.5" />}
      <p className={`text-xs ${dark ? 'text-gray-400' : 'text-gray-500'}`}>Scan with any UPI app · {fmtCurrency(amount)}</p>
      <a href={link} className="sm:hidden w-full min-h-[44px] rounded-xl bg-brand-500 text-white text-sm font-bold flex items-center justify-center gap-2">
        <Smartphone className="w-4 h-4" />Open UPI app
      </a>
      <button type="button" onClick={copy} className={`text-xs font-semibold inline-flex items-center gap-1 ${dark ? 'text-gray-300' : 'text-gray-700'}`}>
        <Copy className="w-3.5 h-3.5" />{vpa}
      </button>
    </div>
  );
}
