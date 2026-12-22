import { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import { adminGetRiders, adminReviewRider, adminMarkRiderPaid, adminGetSettings, adminUpdateSetting } from '../../services/api';
import { getApiError } from '../../utils/apiError';
import LoadingSpinner from '../../components/LoadingSpinner';
import { Motorbike, Check, Pause, Phone, Mail, IdCard, Wallet, Clock, Save } from 'lucide-react';
import { fmtCurrency } from '../../utils/formatters';
import { askConfirm } from '../../utils/confirm';

const inr = (n) => fmtCurrency(n || 0, 'INR');

// Riders who sign up themselves wait here: check the ID (e.g. the driving
// licence on the Parivahan site, or a call), then Approve.
const STYLES = {
  pending:   'bg-amber-900/40 text-amber-300 border-amber-800',
  active:    'bg-green-900/40 text-green-400 border-green-800',
  suspended: 'bg-red-900/40 text-red-400 border-red-800',
};
const LABELS = { pending: 'Waiting for check', active: 'Approved', suspended: 'Paused' };

export default function AdminRidersPage() {
  const [riders, setRiders] = useState([]);
  const [counts, setCounts] = useState({});
  const [filter, setFilter] = useState('pending');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(null);
  const [waiting, setWaiting] = useState([]);
  const [owedTotal, setOwedTotal] = useState(0);

  const load = useCallback((status) => {
    setLoading(true);
    adminGetRiders({ status: status || undefined })
      .then(({ data }) => {
        setRiders(data.riders); setCounts(data.counts || {});
        setWaiting(data.waiting || []); setOwedTotal(data.owed_total || 0);
      })
      .catch((err) => toast.error(getApiError(err)))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => { load(filter); }, [filter, load]);

  const review = async (r, status) => {
    if (!(await askConfirm(status === 'suspended'
      ? { title: `Pause ${r.name}?`, body: "They go offline and can't take orders.", action: 'Pause' }
      : { title: `Approve ${r.name}?`, body: 'They can go online and take deliveries.', action: 'Approve', danger: false }))) return;
    setSaving(r.id);
    try {
      await adminReviewRider(r.id, { status });
      toast.success(status === 'active' ? `${r.name} approved` : `${r.name} paused`);
      load(filter);
    } catch (err) { toast.error(getApiError(err)); }
    finally { setSaving(null); }
  };

  const markPaid = async (r) => {
    const reference = window.prompt(`You paid ${r.name} ${inr(r.owed)} (UPI, bank or cash)?\nAdd the UTR or a note (optional), then OK to mark it paid.`, '');
    if (reference === null) return;
    setSaving(r.id);
    try {
      const { data } = await adminMarkRiderPaid(r.id, { reference });
      toast.success(`${r.name}: ${data.jobs} deliveries, ${inr(data.amount)} marked paid`);
      load(filter);
    } catch (err) { toast.error(getApiError(err)); }
    finally { setSaving(null); }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold text-white">Riders</h1>
        <p className="text-gray-400 text-sm mt-1">Riders who sign up themselves can take orders only after you check their ID and approve them.</p>
      </div>

      <div className="grid sm:grid-cols-2 gap-3">
        <div className="bg-gray-900 border border-gray-800 rounded-2xl p-4" data-testid="riders-owed">
          <p className="text-xs text-gray-400 flex items-center gap-1.5"><Wallet className="w-3.5 h-3.5" />DineVerse owes riders</p>
          <p className="text-2xl font-black text-white mt-1">{inr(owedTotal)}</p>
          <p className="text-xs text-gray-500 mt-1">Pay them by UPI or bank, then tap Mark paid on the rider.</p>
        </div>
        <div className="bg-gray-900 border border-gray-800 rounded-2xl p-4" data-testid="riders-waiting">
          <p className="text-xs text-gray-400 flex items-center gap-1.5"><Clock className="w-3.5 h-3.5" />Deliveries waiting for a rider</p>
          {waiting.length === 0 ? <p className="text-sm text-gray-500 mt-2">None right now.</p> : (
            <ul className="mt-2 space-y-1.5">
              {waiting.map((w) => (
                <li key={w.id} className="text-sm text-gray-200 flex justify-between gap-2">
                  <span className="truncate">{w.cafe_name}{w.city ? `, ${w.city}` : ''} · #{w.order_number}</span>
                  <span className="text-amber-300 flex-shrink-0">{Math.max(0, Math.round((Date.now() - new Date(w.since)) / 60000))} min</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <DeliveryRates />

      <div className="flex gap-2 flex-wrap">
        {[['pending', `Waiting (${counts.pending ?? 0})`], ['active', `Approved (${counts.active ?? 0})`], ['suspended', `Paused (${counts.suspended ?? 0})`], ['', 'All']].map(([key, label]) => (
          <button key={key || 'all'} onClick={() => setFilter(key)}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${filter === key ? 'bg-brand-600 text-white' : 'bg-gray-800 text-gray-400 hover:bg-gray-700'}`}>
            {label}
          </button>
        ))}
      </div>

      {loading ? <LoadingSpinner /> : riders.length === 0 ? (
        <div className="text-center py-16 text-gray-500">
          <div className="w-14 h-14 mx-auto mb-3 rounded-2xl bg-gray-800 text-gray-400 flex items-center justify-center"><Motorbike className="w-7 h-7" /></div>
          <p>No riders here.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {riders.map((r) => (
            <div key={r.id} className="bg-gray-900 border border-gray-800 rounded-2xl p-4 sm:p-5" data-testid="admin-rider">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="font-semibold text-white">{r.name}</p>
                    <span className={`text-xs font-semibold px-2 py-0.5 rounded-full border ${STYLES[r.registration_status]}`}>{LABELS[r.registration_status]}</span>
                  </div>
                  <div className="text-xs text-gray-400 mt-2 space-y-1">
                    <p className="flex items-center gap-1.5"><IdCard className="w-3.5 h-3.5" />ID: <span className="text-gray-200 font-mono">{r.id_number || 'not given'}</span></p>
                    <p className="flex items-center gap-1.5"><Motorbike className="w-3.5 h-3.5" />{r.vehicle_type}{r.vehicle_number ? ` · ${r.vehicle_number}` : ''}</p>
                    {r.phone && <p className="flex items-center gap-1.5"><Phone className="w-3.5 h-3.5" /><a className="underline" href={`tel:${r.phone}`}>{r.phone}</a></p>}
                    <p className="flex items-center gap-1.5"><Mail className="w-3.5 h-3.5" />{r.email}</p>
                    {r.base_address && <p>Base: {r.base_address}</p>}
                    <p>Signed up {new Date(r.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })} · {r.total_deliveries} deliveries{r.is_online ? ' · online now' : ''}</p>
                    {r.owed > 0 && <p className="text-amber-300 font-semibold">Owed {inr(r.owed)} for {r.owed_jobs} {r.owed_jobs === 1 ? 'delivery' : 'deliveries'}</p>}
                  </div>
                </div>
                <div className="flex gap-2 flex-wrap">
                  {r.owed > 0 && (
                    <button onClick={() => markPaid(r)} disabled={saving === r.id} data-testid="mark-paid"
                      className="min-h-[40px] px-3 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-semibold inline-flex items-center gap-1.5 disabled:opacity-50">
                      <Wallet className="w-4 h-4" />Mark paid
                    </button>
                  )}
                  {r.registration_status !== 'active' && (
                    <button onClick={() => review(r, 'active')} disabled={saving === r.id}
                      className="min-h-[40px] px-3 rounded-xl bg-green-600 hover:bg-green-700 text-white text-sm font-semibold inline-flex items-center gap-1.5 disabled:opacity-50">
                      <Check className="w-4 h-4" />Approve
                    </button>
                  )}
                  {r.registration_status !== 'suspended' && (
                    <button onClick={() => review(r, 'suspended')} disabled={saving === r.id}
                      className="min-h-[40px] px-3 rounded-xl bg-gray-800 hover:bg-gray-700 text-gray-200 text-sm font-semibold inline-flex items-center gap-1.5 disabled:opacity-50">
                      <Pause className="w-4 h-4" />Pause
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// DineVerse delivery price list (platform_settings 'dv_delivery')
const RATE_FIELDS = [
  ['base_fee', 'Delivery fee (₹) for the first km'], ['base_km', 'First km covered'],
  ['per_km', 'Each extra km (₹)'], ['max_km', 'Longest delivery (km)'],
  ['handling', 'Handling charge (₹)'], ['platform', 'Platform charge (₹)'],
  ['search_mins', 'Widen rider search after (min)'], ['alert_mins', 'Alert café after (min)'],
];
const RATE_DEFAULTS = { base_fee: 15, base_km: 2, per_km: 5, max_km: 7, handling: 3, platform: 6, first_free: true, search_mins: 3, alert_mins: 8 };

function DeliveryRates() {
  const [v, setV] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    adminGetSettings().then(({ data }) => {
      const row = (data.settings || []).find((x) => x.key === 'dv_delivery');
      setV({ ...RATE_DEFAULTS, ...(row?.value || {}) });
    }).catch(() => setV({ ...RATE_DEFAULTS }));
  }, []);
  if (!v) return null;
  const at = (km) => Math.round(v.base_fee + v.per_km * Math.max(0, Math.ceil(km - v.base_km))) + Number(v.handling) + Number(v.platform);
  const save = async () => {
    setBusy(true);
    try { await adminUpdateSetting('dv_delivery', v); toast.success('Delivery rates saved'); }
    catch (err) { toast.error(getApiError(err)); }
    finally { setBusy(false); }
  };
  return (
    <div className="bg-gray-900 border border-gray-800 rounded-2xl p-4 sm:p-5" data-testid="dv-rates">
      <p className="font-semibold text-white">DineVerse delivery rates</p>
      <p className="text-xs text-gray-400 mt-1">The rider gets the delivery fee + handling + tips. DineVerse keeps the platform charge.</p>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-4">
        {RATE_FIELDS.map(([k, label]) => (
          <label key={k} className="text-xs text-gray-400">
            {label}
            <input type="number" min="0" step="1" value={v[k]} onChange={(e) => setV((o) => ({ ...o, [k]: e.target.value === '' ? '' : Number(e.target.value) }))}
              className="mt-1 w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white" />
          </label>
        ))}
      </div>
      <label className="flex items-center gap-2 mt-3 text-sm text-gray-200">
        <input type="checkbox" checked={v.first_free !== false} onChange={(e) => setV((o) => ({ ...o, first_free: e.target.checked }))} />
        First DineVerse delivery free for signed-in customers (paid from the offers pool)
      </label>
      <p className="text-xs text-gray-400 mt-3">Customer pays: 2 km {inr(at(2))} · 3 km {inr(at(3))} · 5 km {inr(at(5))} · {v.max_km} km {inr(at(Number(v.max_km) || 7))}</p>
      <button onClick={save} disabled={busy} className="mt-3 min-h-[40px] px-4 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-semibold inline-flex items-center gap-1.5 disabled:opacity-50">
        <Save className="w-4 h-4" />{busy ? 'Saving…' : 'Save rates'}
      </button>
    </div>
  );
}
