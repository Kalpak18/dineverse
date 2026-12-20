import { useState, useEffect } from 'react';
import { useAuth } from '../../context/AuthContext';
import { getCurrentShift, getShifts, openShift, closeShift } from '../../services/api';
import toast from 'react-hot-toast';
import { LockOpen, Lock, Coins, ChartColumn, TriangleExclamationPoint, ClipboardList, Banknote, Landmark, Check, ChevronDown } from 'lucide-react';
import { fmtCurrency, fmtDateTime } from '../../utils/formatters';
import PageHint from '../../components/PageHint';

export default function ShiftPage() {
  const { cafe } = useAuth();
  const c = (n) => fmtCurrency(n, cafe?.currency);
  const [shift, setShift]       = useState(null);
  const [history, setHistory]   = useState([]);
  const [loading, setLoading]   = useState(true);
  const [opening, setOpening]   = useState(false);
  const [closing, setClosing]   = useState(false);
  const [openBal, setOpenBal]   = useState('');
  const [closeBal, setCloseBal] = useState('');
  const [notes, setNotes]       = useState('');
  const [showHistory, setShowHistory] = useState(false);
  const [selectedShift, setSelectedShift] = useState(null);
  const [justClosed, setJustClosed] = useState(null); // result card after closing

  const load = async () => {
    setLoading(true);
    try {
      const [cur, hist] = await Promise.all([
        getCurrentShift(),
        getShifts({ limit: 20 }),
      ]);
      setShift(cur.data.shift || null);
      setHistory(hist.data.shifts || []);
    } catch {
      setShift(null);
      setHistory([]);
    }
    finally { setLoading(false); }
  };

  useEffect(() => { load(); }, []);

  const handleOpen = async () => {
    setOpening(true);
    try {
      const { data } = await openShift({ opening_balance: parseFloat(openBal) || 0, notes });
      setShift(data.shift);
      setJustClosed(null);
      setOpenBal(''); setNotes('');
      toast.success('Shift opened');
    } catch (e) { toast.error(e.response?.data?.message || e.message); }
    finally { setOpening(false); }
  };

  const handleClose = async () => {
    if (!closeBal && closeBal !== '0') return toast.error('Enter closing cash balance');
    setClosing(true);
    try {
      const { data } = await closeShift({ closing_balance: parseFloat(closeBal) || 0, notes });
      setShift(null);
      setJustClosed(data.shift);
      setHistory((prev) => [data.shift, ...prev]);
      setCloseBal(''); setNotes('');
      toast.success('Shift closed');
    } catch (e) { toast.error(e.response?.data?.message || e.message); }
    finally { setClosing(false); }
  };

  if (loading) return <div className="p-6 text-center text-gray-400">Loading…</div>;

  return (
    <div className="max-w-2xl mx-auto p-4 space-y-4">
      <PageHint
        storageKey="dv_hint_shift"
        title="Shift — track daily cash flow and reconcile your till at end of service"
        items={[
          { icon: LockOpen, text: 'Open a shift at the start of service by entering your opening cash float (e.g. ₹500). This is the starting cash in your drawer.' },
          { icon: Coins, text: 'During service the shift tracks live revenue, order count, and cash sales automatically as orders are paid.' },
          { icon: Lock, text: 'At end of day: count the cash in your till, enter it as "Closing Cash", then close the shift. A full summary is generated.' },
          { icon: ChartColumn, text: 'Shift History shows all past shifts — click any row to see a breakdown by payment mode (Cash / UPI / Card) and the cash variance.' },
          { icon: TriangleExclamationPoint, text: 'Cash Variance = Closing Cash − Expected Cash. Negative means cash is missing; positive means overage. Investigate any large gaps.' },
        ]}
        tip="Run one shift per service day. Open when you start taking orders, close when the last bill is paid. This gives you an accurate daily reconciliation."
      />
      <h1 className="text-xl font-bold text-gray-900">Cash Register</h1>

      {/* Current shift status */}
      {shift ? (
        <div className="card space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-semibold text-green-600 flex items-center gap-2">
                <span className="w-2 h-2 bg-green-500 rounded-full inline-block animate-pulse" />
                Shift Open
              </p>
              <p className="text-xs text-gray-400 mt-0.5">Started {fmtDateTime(shift.opened_at)}</p>
            </div>
            <span className="text-2xl font-bold text-gray-900">{c(shift.live_revenue || 0)}</span>
          </div>

          <div className="grid grid-cols-3 gap-3">
            {[
              { label: 'Orders', value: shift.live_orders || 0, icon: ClipboardList },
              { label: 'Cash taken', value: c(shift.live_cash || 0), icon: Banknote },
              { label: 'Opening Cash', value: c(shift.opening_balance), icon: Landmark },
            ].map(({ label, value, icon: StatIcon }) => (
              <div key={label} className="rounded-xl bg-gray-50 p-3 text-center">
                <StatIcon className="w-5 h-5 mx-auto mb-1 text-gray-500" />
                <p className="text-sm font-bold text-gray-800">{value}</p>
                <p className="text-xs text-gray-400">{label}</p>
              </div>
            ))}
          </div>

          {/* Close shift */}
          <div className="border-t border-gray-100 pt-4 space-y-3">
            <p className="text-sm font-semibold text-gray-700">Close Shift</p>
            <p className="flex items-center justify-between rounded-xl bg-green-50 border border-green-200 px-3 py-2 text-sm text-green-800">
              <span>Expected in drawer <span className="text-xs text-green-700">(opening + cash taken)</span></span>
              <strong>{c(parseFloat(shift.opening_balance || 0) + parseFloat(shift.live_cash || 0))}</strong>
            </p>
            <div className="flex gap-2">
              <div className="flex-1">
                <label className="label" htmlFor="shift-close-cash">Closing Cash (₹)</label>
                <input id="shift-close-cash" type="number" min="0" step="1" placeholder="Count cash in drawer"
                  value={closeBal} onChange={(e) => setCloseBal(e.target.value)} className="input" />
              </div>
            </div>
            <textarea placeholder="Notes (optional)" value={notes} onChange={(e) => setNotes(e.target.value)}
              className="input resize-none" rows={2} />
            <button onClick={handleClose} disabled={closing}
              className="w-full py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-semibold text-sm disabled:opacity-60 transition-colors inline-flex items-center justify-center gap-1.5">
              {closing ? 'Closing…' : <><Lock className="w-4 h-4" />Close Shift &amp; Generate Summary</>}
            </button>
          </div>
        </div>
      ) : (<>
        {justClosed && <ClosedSummary s={justClosed} c={c} onDismiss={() => setJustClosed(null)} />}
        <div className="card space-y-4">
          <div className="text-center py-4">
            <div className="w-14 h-14 rounded-full bg-brand-50 text-brand-600 flex items-center justify-center mx-auto mb-2"><Coins className="w-7 h-7" /></div>
            <p className="font-semibold text-gray-800">No shift open</p>
            <p className="text-xs text-gray-400 mt-1">Open a shift to start tracking today's sales</p>
          </div>
          <div>
            <label className="label" htmlFor="shift-open-cash">Opening Cash Balance (₹)</label>
            <input id="shift-open-cash" type="number" min="0" step="1" placeholder="e.g. 500" value={openBal}
              onChange={(e) => setOpenBal(e.target.value)} className="input" />
          </div>
          <textarea placeholder="Notes (optional)" value={notes} onChange={(e) => setNotes(e.target.value)}
            className="input resize-none" rows={2} />
          <button onClick={handleOpen} disabled={opening}
            className="w-full py-2.5 rounded-xl bg-brand-500 hover:bg-brand-600 text-white font-semibold text-sm disabled:opacity-60 transition-colors inline-flex items-center justify-center gap-1.5">
            {opening ? 'Opening…' : <><LockOpen className="w-4 h-4" />Open Shift</>}
          </button>
        </div>
      </>)}

      {/* Shift history */}
      <div className="card">
        <button onClick={() => setShowHistory(!showHistory)}
          className="w-full flex items-center justify-between text-sm font-semibold text-gray-700">
          <span className="inline-flex items-center gap-1.5"><ChartColumn className="w-4 h-4 text-gray-500" />Shift History</span>
          <span className="text-gray-400"><ChevronDown className={`inline-block w-4 h-4 align-[-3px] transition-transform ${showHistory ? 'rotate-180' : ''}`} aria-hidden="true" /></span>
        </button>
        {showHistory && (
          <div className="mt-3 space-y-2">
            {history.length === 0 && <p className="text-xs text-gray-400 text-center py-4">No closed shifts yet</p>}
            {history.map((s) => (
              <div key={s.id}
                onClick={() => setSelectedShift(selectedShift?.id === s.id ? null : s)}
                className="rounded-xl border border-gray-100 p-3 cursor-pointer hover:bg-gray-50 transition-colors">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-xs font-semibold text-gray-700">{fmtDateTime(s.opened_at)}</p>
                    <p className="text-xs text-gray-400">{s.total_orders} orders</p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-bold text-gray-900">{c(s.total_revenue)}</p>
                    {s.closing_balance != null && (
                      <p className={`text-xs font-medium ${
                        parseFloat(s.closing_balance) >= parseFloat(s.expected_cash)
                          ? 'text-green-600' : 'text-red-500'
                      }`}>
                        Cash: {c(s.closing_balance)}
                        {s.expected_cash && ` / Expected: ${c(s.expected_cash)}`}
                      </p>
                    )}
                  </div>
                </div>
                {selectedShift?.id === s.id && (
                  <div className="mt-3 pt-3 border-t border-gray-100 grid grid-cols-2 gap-2 text-xs">
                    {[
                      ['Cash Sales', c(s.cash_sales)],
                      ['Card Sales', c(s.card_sales)],
                      ['UPI Sales', c(s.upi_sales)],
                      ['Discounts', c(s.total_discounts)],
                      ['Opening Balance', c(s.opening_balance)],
                      ['Cash Variance', s.closing_balance != null
                        ? c(parseFloat(s.closing_balance) - parseFloat(s.expected_cash || 0))
                        : '–'],
                    ].map(([label, val]) => (
                      <div key={label}>
                        <p className="text-gray-400">{label}</p>
                        <p className="font-semibold text-gray-800">{val}</p>
                      </div>
                    ))}
                    {s.notes && <div className="col-span-2"><p className="text-gray-400">Notes</p><p className="text-gray-700">{s.notes}</p></div>}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// Shown right after closing: did the drawer match?
function ClosedSummary({ s, c, onDismiss }) {
  const diff = Math.round((parseFloat(s.closing_balance) - parseFloat(s.expected_cash || 0)) * 100) / 100;
  const tone = Math.abs(diff) < 0.5 ? 'green' : diff > 0 ? 'amber' : 'red';
  const cls = { green: 'bg-green-50 border-green-300 text-green-800', amber: 'bg-amber-50 border-amber-300 text-amber-800', red: 'bg-red-50 border-red-300 text-red-800' }[tone];
  const rows = [
    ['Orders', s.total_orders || 0],
    ['Sales', c(s.total_revenue || 0)],
    ['Cash', c(s.cash_sales || 0)],
    ['UPI', c(s.upi_sales || 0)],
    ['Card', c(s.card_sales || 0)],
  ];
  return (
    <section aria-label="Shift closed" className={`rounded-2xl border-2 p-4 space-y-3 ${cls}`}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-xs font-bold uppercase tracking-wide">Shift closed</p>
          <p className="text-2xl font-black leading-tight">
            {tone === 'green' ? <span className="inline-flex items-center gap-1.5">Drawer matches <Check className="w-6 h-6" strokeWidth={3} /></span> : diff > 0 ? `Over by ${c(diff)}` : `Short by ${c(-diff)}`}
          </p>
        </div>
        <button type="button" onClick={onDismiss} aria-label="Dismiss" className="min-w-[40px] min-h-[40px] text-xl opacity-60">×</button>
      </div>
      <p className="text-sm">Counted <strong>{c(s.closing_balance)}</strong> · expected <strong>{c(s.expected_cash || 0)}</strong> (opening {c(s.opening_balance)} + cash {c(s.cash_sales || 0)})</p>
      <dl className="grid grid-cols-5 gap-1 text-center">
        {rows.map(([k, v]) => (
          <div key={k} className="rounded-lg bg-white/70 py-1.5">
            <dt className="text-[10px] uppercase text-gray-500">{k}</dt>
            <dd className="text-xs font-bold text-gray-900">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
