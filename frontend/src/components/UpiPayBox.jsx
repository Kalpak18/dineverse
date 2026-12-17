import { useEffect, useMemo, useState } from 'react';
import { io } from 'socket.io-client';
import { Hourglass, Smartphone, CircleCheck } from 'lucide-react';
import SOCKET_URL from '../utils/socketUrl';
import { sendPaidClaim } from '../services/api';
import { getApiError } from '../utils/apiError';
import { canUpiPay, upiLink, qrSvg } from '../utils/upiPay';
import { fmtCurrency } from '../utils/formatters';
import { useT } from '../i18n';

// Customer: pay the café straight by UPI for the exact balance, then "I've
// paid" with the 12-digit UPI reference. The order is only marked paid when
// the cashier confirms the money arrived; this box shows that live.
// advance: the takeaway advance (amount given) — no "or pay at the counter"
export default function UpiPayBox({ slug, cafe, order, amount: fixedAmount = null, advance = false }) {
  const { t } = useT();
  const due = fixedAmount != null ? Math.round(fixedAmount * 100) / 100 : Math.max(0, Math.round(((parseFloat(order.final_amount || order.total_amount) || 0)
    - (parseFloat(order.amount_paid) || 0)) * 100) / 100);
  const amount = fmtCurrency(due, cafe?.currency);
  const link = useMemo(() => (canUpiPay(cafe, due)
    ? upiLink({ vpa: cafe.upi_id, payee: cafe.name, amount: due, note: `${advance ? 'Advance ' : ''}Order ${order.daily_order_number || ''}`.trim() })
    : null), [cafe, due, order.daily_order_number, advance]);

  const storeKey = `dv_upi_claim_${order.id}`;
  const [state, setState] = useState(() => {
    // A claim sent in the last 15 min is still being checked (survives a reload)
    try { return Date.now() - Number(sessionStorage.getItem(storeKey) || 0) < 15 * 60000 ? 'waiting' : 'idle'; } catch { return 'idle'; }
  }); // idle | form | sending | waiting | not_found
  const [utr, setUtr] = useState('');
  const [error, setError] = useState('');
  const [showQr, setShowQr] = useState(false);

  // The cashier's answer arrives live in the order's room
  useEffect(() => {
    if (!order?.id || !['waiting', 'not_found'].includes(state)) return undefined;
    const socket = io(SOCKET_URL, { transports: ['polling', 'websocket'], reconnection: true });
    socket.on('connect', () => socket.emit('track_order', order.id));
    socket.on('service_request_updated', (r) => {
      if (r.order_id !== order.id || r.type !== 'paid') return;
      try { sessionStorage.removeItem(storeKey); } catch { /* storage blocked */ }
      if (r.resolution === 'not_received') setState('not_found');
    });
    return () => socket.disconnect();
  }, [order?.id, state, storeKey]);

  if (!link) return null;

  const send = async (e) => {
    e.preventDefault();
    const clean = utr.replace(/\s+/g, '');
    if (!/^\d{12}$/.test(clean)) { setError(t('upi.utrLabel')); return; }
    setState('sending');
    setError('');
    try {
      await sendPaidClaim(slug, order.id, clean);
      try { sessionStorage.setItem(storeKey, String(Date.now())); } catch { /* storage blocked */ }
      setState('waiting');
    } catch (err) {
      setError(getApiError(err));
      setState('form');
    }
  };

  return (
    <div className="space-y-2" data-testid="upi-pay-box">
      {state === 'waiting' ? (
        <p role="status" className="rounded-xl bg-blue-50 border border-blue-200 text-blue-800 text-sm font-semibold text-center px-3 py-2.5 flex items-center justify-center gap-1.5">
          <Hourglass className="w-4 h-4 flex-shrink-0" />{t('upi.waiting', { amount })}
        </p>
      ) : (
        <>
          <a href={link}
            className="w-full min-h-[52px] rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-base font-bold flex items-center justify-center gap-2 touch-manipulation">
            <Smartphone className="w-5 h-5 flex-shrink-0" />{t('upi.payNow', { amount })}
          </a>
          <p className="text-[11px] text-center text-gray-500">{t('upi.payHint')}</p>
          <button type="button" onClick={() => setShowQr((v) => !v)}
            className="w-full min-h-[40px] text-xs font-semibold text-gray-600 underline">
            {showQr ? t('upi.hideQr') : t('upi.showQr')}
          </button>
          {showQr && (
            <div className="mx-auto w-fit rounded-xl bg-white p-2 border border-gray-200"
              dangerouslySetInnerHTML={{ __html: qrSvg(link, { size: 180 }) }} />
          )}

          {state === 'not_found' && (
            <p role="alert" className="rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-semibold px-3 py-2">
              {t('upi.notFound')}
            </p>
          )}

          {state === 'idle' || state === 'not_found' ? (
            <button type="button" onClick={() => setState('form')}
              className="w-full min-h-[44px] rounded-xl border-2 border-green-600 text-green-700 text-sm font-bold bg-white touch-manipulation inline-flex items-center justify-center gap-1.5">
              <CircleCheck className="w-4 h-4 flex-shrink-0" />{t('upi.ivePaid')}
            </button>
          ) : (
            <form onSubmit={send} className="rounded-xl border border-gray-200 bg-gray-50 p-3 space-y-2">
              <label htmlFor={`utr-${order.id}`} className="block text-xs font-bold text-gray-700">{t('upi.utrLabel')}</label>
              <input id={`utr-${order.id}`} inputMode="numeric" autoComplete="off" maxLength={14}
                value={utr} onChange={(e) => { setUtr(e.target.value.replace(/[^\d ]/g, '')); setError(''); }}
                placeholder="4123 5678 9012" className="input text-base tracking-widest font-mono" />
              <p className="text-[11px] text-gray-500">{t('upi.utrHelp')}</p>
              {error && <p role="alert" className="text-xs text-red-600 font-semibold">{error}</p>}
              <div className="flex gap-2">
                <button type="submit" disabled={state === 'sending'}
                  className="flex-1 min-h-[44px] rounded-xl bg-green-600 text-white text-sm font-bold disabled:opacity-60">
                  {state === 'sending' ? '…' : t('upi.send')}
                </button>
                <button type="button" onClick={() => { setState('idle'); setError(''); }}
                  className="min-h-[44px] px-4 rounded-xl border border-gray-300 text-sm font-semibold text-gray-600">
                  {t('upi.cancel')}
                </button>
              </div>
            </form>
          )}
          {!advance && <p className="text-[11px] text-center text-gray-500">{t('upi.orCounter')}</p>}
        </>
      )}
    </div>
  );
}
