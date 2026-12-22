import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Hand, ReceiptIndianRupee as Receipt, Smartphone } from 'lucide-react';
import { getServiceRequests, ackServiceRequest, confirmPaidClaim } from '../services/api';
import { useSocketIO, playNotificationSound } from '../hooks/useSocketIO';
import { useLatestRequest } from '../hooks/useLatestRequest';
import { useAuth } from '../context/AuthContext';
import { getApiError } from '../utils/apiError';
import { tableName } from '../utils/tableName';
import { fmtCurrency, fmtToken } from '../utils/formatters';
import { announceRequest } from '../utils/voiceAlerts';

// Live "Call waiter" / "Request bill" requests for floor staff (Waiter and
// Orders screens), plus "I've paid by UPI" claims for the till to confirm.
// Renders nothing when there are no open requests.
const TYPE = {
  waiter: { icon: Hand,       label: 'Calling a waiter' },
  bill:   { icon: Receipt,    label: 'Wants the bill' },
  paid:   { icon: Smartphone, label: 'Says paid by UPI' },
};

const minsAgo = (ts) => Math.max(0, Math.floor((Date.now() - new Date(ts).getTime()) / 60000));

export default function ServiceRequestsPanel({ dark = false }) {
  const { cafe, staffRole } = useAuth();
  const canSettle = !staffRole || ['manager', 'cashier'].includes(staffRole);
  const [requests, setRequests] = useState([]);
  const [busy, setBusy] = useState(null);
  const [, setTick] = useState(0);

  const latest = useLatestRequest();
  const load = useCallback(() => latest(getServiceRequests())
    .then(({ data }) => setRequests(data.requests || []))
    .catch(() => {}), [latest]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 30000); // refresh "n min ago"
    return () => clearInterval(id);
  }, []);

  useSocketIO(cafe?.id, null, null, null, {
    onReconnect: load,
    events: {
      service_request: (r) => {
        setRequests((prev) => (prev.some((x) => x.id === r.id) ? prev : [...prev, r]));
        playNotificationSound();
        navigator.vibrate?.([150, 80, 150]);
        announceRequest(r);
      },
      service_request_changed: (r) => setRequests((prev) => prev.map((x) => (x.id === r.id ? { ...x, ...r } : x))),
      service_request_updated: (r) => setRequests((prev) => prev.filter((x) => x.id !== r.id)),
    },
  });

  const acknowledge = async (r) => {
    setBusy(r.id);
    try {
      await ackServiceRequest(r.id);
      setRequests((prev) => prev.filter((x) => x.id !== r.id));
    } catch (err) {
      toast.error(getApiError(err));
      load();
    } finally {
      setBusy(null);
    }
  };

  // Cashier: the money arrived (marks the order paid by UPI) or it didn't
  const settle = async (r, received) => {
    setBusy(r.id);
    try {
      await confirmPaidClaim(r.id, received);
      setRequests((prev) => prev.filter((x) => x.id !== r.id));
      toast.success(received ? `${fmtCurrency(r.amount, cafe?.currency)} received by UPI` : 'Customer told the payment was not found');
    } catch (err) {
      toast.error(getApiError(err));
      load();
    } finally {
      setBusy(null);
    }
  };

  if (!requests.length) return null;
  const where = (r) => (r.order_type && r.order_type !== 'dine-in'
    ? `${fmtToken(r.daily_order_number, r.order_type)}${r.customer_name ? ` · ${r.customer_name}` : ''}`
    : tableName(r.table_number));

  return (
    <section aria-label="Table requests" className={`rounded-2xl border p-3 ${dark ? 'border-amber-500/60 bg-amber-500/10' : 'border-amber-300 bg-amber-50'}`}>
      <p className={`text-xs font-black uppercase tracking-widest mb-2 ${dark ? 'text-amber-300' : 'text-amber-700'}`}>
        Table requests ({requests.length})
      </p>
      <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
        {requests.map((r) => (
          <li key={r.id} className={`flex items-center gap-3 rounded-xl px-3 py-2 ${r.type === 'paid' ? 'sm:col-span-2 border-2 border-green-500' : ''} ${dark ? 'bg-gray-900' : 'bg-white shadow-sm'}`}>
            {(() => {
              const ReqIcon = TYPE[r.type]?.icon;
              if (!ReqIcon) return null;
              const tint = r.type === 'paid'
                ? (dark ? 'bg-green-500/15 text-green-400' : 'bg-green-100 text-green-700')
                : (dark ? 'bg-amber-500/15 text-amber-300' : 'bg-amber-100 text-amber-700');
              return (
                <span className={`w-10 h-10 rounded-full flex items-center justify-center flex-shrink-0 ${tint}`} aria-hidden="true">
                  <ReqIcon className="w-5 h-5" />
                </span>
              );
            })()}
            <div className="min-w-0 flex-1">
              <p className={`font-black truncate ${dark ? 'text-white' : 'text-gray-900'}`}>{where(r)}</p>
              {r.type === 'paid' && (
                <>
                  <p className={`text-xl font-black leading-tight ${dark ? 'text-green-400' : 'text-green-700'}`}>{fmtCurrency(r.amount, cafe?.currency)}</p>
                  <p className={`text-xs ${dark ? 'text-gray-300' : 'text-gray-700'}`}>
                    UTR <span className="font-mono font-bold tracking-wide whitespace-nowrap">{r.utr}</span> · match it in your UPI app
                  </p>
                  {r.is_advance && (
                    <p className={`text-xs font-bold ${dark ? 'text-amber-300' : 'text-amber-700'}`}>{r.order_type === 'delivery' ? 'Delivery payment' : 'Takeaway advance'} · Received sends it to the kitchen</p>
                  )}
                </>
              )}
              <p className={`text-xs ${dark ? 'text-gray-400' : 'text-gray-500'}`}>
                {r.is_advance ? 'Advance by UPI' : TYPE[r.type]?.label} · {minsAgo(r.created_at) ? `${minsAgo(r.created_at)} min ago` : 'just now'}
                {r.table_verified === false && ' · table not confirmed'}
              </p>
            </div>
            {r.type === 'paid' ? (canSettle ? (
              <div className="flex flex-col gap-1 flex-shrink-0">
                <button type="button" onClick={() => settle(r, true)} disabled={busy === r.id}
                  className="min-h-[40px] px-3 rounded-xl bg-green-600 text-white text-sm font-bold disabled:opacity-60 touch-manipulation">
                  {busy === r.id ? '…' : 'Received'}
                </button>
                <button type="button" onClick={() => settle(r, false)} disabled={busy === r.id}
                  className={`min-h-[36px] px-3 rounded-xl text-xs font-semibold border disabled:opacity-60 touch-manipulation ${dark ? 'border-gray-600 text-gray-300' : 'border-gray-300 text-gray-600'}`}>
                  Not received
                </button>
              </div>
            ) : (
              <span className={`text-xs flex-shrink-0 max-w-[7rem] text-right ${dark ? 'text-gray-400' : 'text-gray-500'}`}>Cashier confirms</span>
            )) : (
            <button
              type="button"
              onClick={() => acknowledge(r)}
              disabled={busy === r.id}
              className="flex-shrink-0 min-h-[44px] px-3 rounded-xl bg-amber-500 text-white text-sm font-bold disabled:opacity-60 touch-manipulation"
            >
              {busy === r.id ? '…' : 'On my way'}
            </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
