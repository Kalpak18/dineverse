import { useState, useEffect, useCallback } from 'react';
import { adminGetCommissionReport, adminGetSettlements, adminCollectCommission, adminRemindBalance, adminRejectBalanceClaim, adminPresignProof } from '../../services/api';
import ProofUpload from '../../components/ProofUpload';
import toast from 'react-hot-toast';
import LoadingSpinner from '../../components/LoadingSpinner';
import UpiQr from '../../components/UpiQr';
import { BellRing, CircleCheck, Hourglass, X } from 'lucide-react';

const monthOf = (d) => new Date(d).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });

// Settlements grouped by month (newest first)
function byMonth(list) {
  const out = [];
  for (const s of list) {
    const m = monthOf(s.settled_at);
    if (!out.length || out[out.length - 1].month !== m) out.push({ month: m, items: [] });
    out[out.length - 1].items.push(s);
  }
  return out;
}

// "Clear balance" for one café: pay them by UPI QR, or confirm their payment
function ClearBalance({ cafe, history, onClose, onDone }) {
  const net = parseFloat(cafe.net_balance) || 0;
  const weOwe = net < 0;
  const amount = Math.abs(net);
  const claim = cafe.pending_claim;
  const [ref, setRef] = useState(claim?.reference || '');
  const [proof, setProof] = useState(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn, okMsg) => {
    setBusy(true);
    try { const r = await fn(); toast.success(r?.data?.message || okMsg); onDone(); }
    catch (e) { toast.error(e.response?.data?.message || 'Something went wrong'); }
    finally { setBusy(false); }
  };
  const clear = () => {
    if (weOwe && !ref.trim()) { toast.error('Enter the UPI reference (UTR) so the café can match it'); return; }
    run(() => adminCollectCommission({ cafe_id: cafe.id, payment_reference: ref.trim() || undefined, method: 'upi', proof_key: proof || undefined }), 'Balance cleared');
  };
  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-end sm:items-center justify-center p-0 sm:p-4" role="dialog" aria-label="Clear balance">
      <div className="bg-gray-900 border border-gray-700 w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-800">
          <div>
            <p className="text-white font-bold">{cafe.name}</p>
            <p className="text-xs text-gray-400">{weOwe ? 'DineVerse pays the café' : 'Café pays DineVerse'}</p>
          </div>
          <button onClick={onClose} aria-label="Close" className="p-2 text-gray-400 hover:text-white"><X className="w-5 h-5" /></button>
        </div>
        <div className="p-5 space-y-4">
          <div className="text-center">
            <p className={`text-3xl font-black ${weOwe ? 'text-purple-300' : 'text-orange-300'}`}>₹{fmt(amount)}</p>
            <p className="text-xs text-gray-400 mt-1">
              App fees ₹{fmt(cafe.fees_held)}{cafe.delivery_held > 0 ? ` + riders ₹${fmt(cafe.delivery_held)}` : ''}{cafe.platform_charge_due > 0 ? ` + charge ₹${fmt(cafe.platform_charge_due)}` : ''} − rewards ₹{fmt(cafe.rewards_credit)}
            </p>
          </div>

          {weOwe ? (
            cafe.upi_id ? (
              <UpiQr vpa={cafe.upi_id} name={cafe.name} amount={amount} note={`DineVerse rewards - ${cafe.name}`} dark />
            ) : (
              <p className="text-sm text-amber-300 bg-amber-900/30 rounded-xl px-3 py-2">This café has no UPI ID yet. Send a reminder so they add it in Profile.</p>
            )
          ) : claim ? (
            <div className="rounded-xl bg-gray-800 px-4 py-3 text-sm text-gray-200" data-testid="pending-claim">
              <p className="font-semibold flex items-center gap-1.5"><Hourglass className="w-4 h-4 text-amber-400" />Café says it paid ₹{fmt(claim.amount)}</p>
              <p className="text-xs text-gray-400 mt-1">{(claim.method || 'upi').toUpperCase()} · ref {claim.reference} · {new Date(claim.at).toLocaleString('en-IN')}</p>
              <p className="text-xs text-gray-400 mt-1">Check your bank/UPI app. Confirm only when the money is there.</p>
              {claim.proof_url && (
                <a href={claim.proof_url} target="_blank" rel="noreferrer" className="block mt-2">
                  <img src={claim.proof_url} alt="Café's payment screenshot" className="max-h-56 rounded-lg border border-gray-700" />
                </a>
              )}
            </div>
          ) : (
            <p className="text-sm text-gray-400">No payment reported yet. You can send a reminder.</p>
          )}

          <label className="block text-xs text-gray-400">UPI / bank reference (UTR)
            <input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="e.g. 412345678901" data-testid="clear-ref"
              className="mt-1 w-full bg-gray-800 border border-gray-700 rounded-xl px-3 py-2.5 text-sm text-white" />
          </label>

          {weOwe && <ProofUpload dark presign={(file) => adminPresignProof(cafe.id, file)} onChange={setProof} />}
          <button onClick={clear} disabled={busy} data-testid="clear-balance"
            className="w-full min-h-[48px] rounded-xl bg-green-600 hover:bg-green-500 disabled:opacity-50 text-white font-bold flex items-center justify-center gap-2">
            <CircleCheck className="w-5 h-5" />{weOwe ? 'Payment done — clear balance' : 'Payment received — clear balance'}
          </button>
          <div className="flex gap-2">
            <button onClick={() => run(() => adminRemindBalance(cafe.id), 'Reminder sent')} disabled={busy}
              className="flex-1 min-h-[44px] rounded-xl border border-gray-700 text-gray-200 text-sm font-semibold inline-flex items-center justify-center gap-1.5">
              <BellRing className="w-4 h-4" />Send reminder
            </button>
            {claim && !weOwe && (
              <button onClick={() => run(() => adminRejectBalanceClaim(claim.id), 'Café told')} disabled={busy}
                className="flex-1 min-h-[44px] rounded-xl border border-red-800 text-red-300 text-sm font-semibold">Not received</button>
            )}
          </div>

          {history.length > 0 && (
            <div className="pt-2 border-t border-gray-800">
              <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2">History</p>
              {byMonth(history).map((g) => (
                <div key={g.month} className="mb-2">
                  <p className="text-xs text-gray-500">{g.month}</p>
                  {g.items.map((h) => {
                    const n = parseFloat(h.net_amount ?? h.total_commission) || 0;
                    return (
                      <p key={h.id} className="text-sm text-gray-200 flex justify-between gap-2">
                        <span>{n < 0 ? `Paid café ₹${fmt(-n)}` : `Received ₹${fmt(n)}`}</span>
                        <span className="text-xs text-gray-500 font-mono">
                          {h.payment_reference || '—'}
                          {(h.admin_proof_url || h.cafe_proof_url) && <> · <a href={h.admin_proof_url || h.cafe_proof_url} target="_blank" rel="noreferrer" className="underline">Screenshot</a></>}
                        </span>
                      </p>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function fmt(n) {
  return Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function AdminRevenuePage() {
  const [data, setData]         = useState(null);
  const [settlements, setSettlements] = useState([]);
  const [loading, setLoading]   = useState(true);
  const [from, setFrom]         = useState('');
  const [to, setTo]             = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [tab, setTab]           = useState('cafes');
  const [clearing, setClearing] = useState(null);       // café in the Clear balance window
  const [reminding, setReminding] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    Promise.all([
      adminGetCommissionReport({ from: from || undefined, to: to || undefined, status: statusFilter !== 'all' ? statusFilter : undefined }),
      adminGetSettlements(),
    ])
      .then(([r1, r2]) => {
        setData(r1.data);
        setSettlements(r2.data.settlements || []);
      })
      .catch(() => toast.error('Failed to load commission data'))
      .finally(() => setLoading(false));
  }, [from, to, statusFilter]);

  useEffect(() => { load(); }, []); // eslint-disable-line

  const remindAll = async () => {
    setReminding(true);
    try { const r = await adminRemindBalance(undefined); toast.success(r.data.message); }
    catch (e) { toast.error(e.response?.data?.message || 'Could not send'); }
    finally { setReminding(false); }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-white">Platform Income</h1>
          <p className="text-gray-400 text-sm mt-1">Balances with every café. Clear one when the money has moved.</p>
        </div>
        <button onClick={remindAll} disabled={reminding}
          className="inline-flex items-center gap-1.5 bg-gray-800 hover:bg-gray-700 text-white text-sm font-medium px-4 py-2 rounded-xl disabled:opacity-50">
          <BellRing className="w-4 h-4" />{reminding ? 'Sending…' : 'Remind all with a balance'}
        </button>
      </div>
      {clearing && (
        <ClearBalance cafe={clearing} history={settlements.filter((x) => x.cafe_id === clearing.id)}
          onClose={() => setClearing(null)} onDone={() => { setClearing(null); load(); }} />
      )}

      {/* Filters */}
      <div className="flex gap-3 flex-wrap items-end">
        <div>
          <label className="block text-xs text-gray-400 mb-1">From</label>
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)}
            className="bg-gray-800 border border-gray-700 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-brand-500" />
        </div>
        <div>
          <label className="block text-xs text-gray-400 mb-1">To</label>
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)}
            className="bg-gray-800 border border-gray-700 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-brand-500" />
        </div>
        <div>
          <label className="block text-xs text-gray-400 mb-1">Status</label>
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}
            className="bg-gray-800 border border-gray-700 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-brand-500">
            <option value="all">All cafés</option>
            <option value="cash_due">Cash due only</option>
            <option value="auto_deducted">Online only</option>
          </select>
        </div>
        <button onClick={load}
          className="bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-4 py-2 rounded-xl transition-colors">
          Apply
        </button>
        {(from || to || statusFilter !== 'all') && (
          <button onClick={() => { setFrom(''); setTo(''); setStatusFilter('all'); setTimeout(load, 50); }}
            className="text-sm text-gray-400 hover:text-white">
            Clear
          </button>
        )}
      </div>

      {loading ? <LoadingSpinner /> : !data ? null : (
        <>
          {/* Totals */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="bg-gray-900 border border-gray-800 rounded-2xl p-5">
              <p className="text-2xl font-bold text-green-400">₹{fmt(data.totals.total_commission)}</p>
              <p className="text-sm text-gray-400 mt-1">Total Commission</p>
            </div>
            <div className="bg-gray-900 border border-gray-800 rounded-2xl p-5">
              <p className="text-2xl font-bold text-blue-400">₹{fmt(data.totals.online_commission_collected)}</p>
              <p className="text-sm text-gray-400 mt-1">Auto-collected (Online)</p>
            </div>
            <div className="bg-gray-900 border border-gray-800 rounded-2xl p-5">
              <p className="text-2xl font-bold text-orange-400">₹{fmt(data.totals.cash_commission_owed)}</p>
              <p className="text-sm text-gray-400 mt-1">Cash Due (Pending)</p>
            </div>
            <div className="bg-gray-900 border border-gray-800 rounded-2xl p-5">
              <p className="text-2xl font-bold text-white">₹{fmt(data.totals.total_gmv)}</p>
              <p className="text-sm text-gray-400 mt-1">Total GMV</p>
            </div>
          </div>

          {/* Tabs */}
          <div className="flex gap-1 bg-gray-800 rounded-xl p-1 w-fit">
            {[['cafes', 'Per Café'], ['settlements', 'Settlements']].map(([key, label]) => (
              <button key={key} onClick={() => setTab(key)}
                className={`px-4 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                  tab === key ? 'bg-gray-700 text-white' : 'text-gray-400 hover:text-white'
                }`}>
                {label}
              </button>
            ))}
          </div>

          {tab === 'cafes' && (
            <div className="bg-gray-900 border border-gray-800 rounded-2xl overflow-x-auto">
              <div className="px-5 py-4 border-b border-gray-800">
                <h2 className="font-semibold text-white">Commission by Café</h2>
              </div>
              {data.cafes.length === 0 ? (
                <p className="text-center text-gray-500 py-10">No data found.</p>
              ) : (
                <div className="overflow-x-auto"><table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-gray-800">
                      {['Café', 'Rate', 'GMV', 'Online (auto)', 'Café owes', 'We owe', 'Collected', ''].map((h) => (
                        <th key={h} className="text-left px-4 py-3 text-xs font-semibold text-gray-400 uppercase tracking-wide">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-800/50">
                    {data.cafes.map((c) => (
                      <tr key={c.id} className="hover:bg-gray-800/30">
                        <td className="px-4 py-3">
                          <p className="text-white font-medium">{c.name}</p>
                          <p className="text-xs text-gray-500">{c.email}</p>
                        </td>
                        <td className="px-4 py-3 text-gray-400">{c.commission_rate}%</td>
                        <td className="px-4 py-3 text-gray-300">₹{fmt(c.total_gmv)}</td>
                        <td className="px-4 py-3 text-blue-400">₹{fmt(c.online_commission_collected)}</td>
                        <td className="px-4 py-3">
                          {c.cash_commission_owed > 0 ? (
                            <span className="text-orange-400 font-semibold">₹{fmt(c.cash_commission_owed)}</span>
                          ) : (
                            <span className="text-gray-600">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {c.dineverse_owes > 0 ? (
                            <span className="text-purple-400 font-semibold">₹{fmt(c.dineverse_owes)}</span>
                          ) : (
                            <span className="text-gray-600">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-green-400">
                          {c.cash_commission_collected > 0 ? `₹${fmt(c.cash_commission_collected)}` : <span className="text-gray-600">—</span>}
                        </td>
                        <td className="px-4 py-3">
                          {c.pending_claim && (
                            <span className="block text-[11px] text-amber-300 mb-1 whitespace-nowrap">Café says paid ₹{fmt(c.pending_claim.amount)}</span>
                          )}
                          {Math.abs(parseFloat(c.net_balance) || 0) >= 0.01 && (
                            <button onClick={() => setClearing(c)} data-testid={`clear-${c.id}`}
                              className={`${parseFloat(c.net_balance) < 0 ? 'bg-purple-700 hover:bg-purple-600' : 'bg-green-700 hover:bg-green-600'} text-white text-xs font-medium px-3 py-1.5 rounded-lg whitespace-nowrap`}>
                              Clear balance
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table></div>
              )}
            </div>
          )}

          {tab === 'settlements' && (
            <div className="bg-gray-900 border border-gray-800 rounded-2xl overflow-x-auto">
              <div className="px-5 py-4 border-b border-gray-800">
                <h2 className="font-semibold text-white">Settlement History</h2>
              </div>
              {settlements.length === 0 ? (
                <p className="text-center text-gray-500 py-10">No settlements yet.</p>
              ) : (
                <table className="w-full text-sm min-w-[640px]">
                  <thead>
                    <tr className="border-b border-gray-800">
                      {['Café', 'Orders', 'GMV', 'Money', 'How', 'Reference', 'Date'].map((h) => (
                        <th key={h} className="text-left px-4 py-3 text-xs font-semibold text-gray-400 uppercase tracking-wide">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-800/50">
                    {settlements.map((s, i) => [
                      (i === 0 || monthOf(settlements[i - 1].settled_at) !== monthOf(s.settled_at)) && (
                        <tr key={`m-${s.id}`} className="bg-gray-800/40">
                          <td colSpan={7} className="px-4 py-2 text-xs font-semibold text-gray-300 uppercase tracking-wide">{monthOf(s.settled_at)}</td>
                        </tr>
                      ),
                      <tr key={s.id} className="hover:bg-gray-800/30">
                        <td className="px-4 py-3">
                          <p className="text-white font-medium">{s.cafe_name}</p>
                          <p className="text-xs text-gray-500">{s.cafe_email}</p>
                        </td>
                        <td className="px-4 py-3 text-gray-400">{s.orders_count}</td>
                        <td className="px-4 py-3 text-gray-300">₹{fmt(s.total_gmv)}</td>
                        <td className="px-4 py-3 font-semibold">
                          {s.net_amount != null && parseFloat(s.net_amount) < 0
                            ? <span className="text-purple-400">₹{fmt(-parseFloat(s.net_amount))} to café</span>
                            : <span className="text-green-400">₹{fmt(s.net_amount ?? s.total_commission)} from café</span>}
                        </td>
                        <td className="px-4 py-3 text-xs text-gray-400">
                          {{ upi: 'UPI', bank: 'Bank', razorpay: 'Razorpay', cash: 'Cash' }[s.method] || '—'}
                        </td>
                        <td className="px-4 py-3 text-xs text-gray-500 font-mono">
                          {s.payment_reference || '—'}
                          {(s.admin_proof_url || s.cafe_proof_url) && <a href={s.admin_proof_url || s.cafe_proof_url} target="_blank" rel="noreferrer" className="block underline">Screenshot</a>}
                        </td>
                        <td className="px-4 py-3 text-gray-400 text-xs">
                          {new Date(s.settled_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
                        </td>
                      </tr>,
                    ])}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
