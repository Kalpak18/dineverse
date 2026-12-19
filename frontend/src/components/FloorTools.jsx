import { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { Ban, Volume2, VolumeX, ChartColumn, Clapperboard } from 'lucide-react';
import {
  getMenuItems, setItemAvailability, getDaySummary, clearDemoOrders,
} from '../services/api';
import { useAuth } from '../context/AuthContext';
import Icon from './ui/Icon';
import { useSocketIO } from '../hooks/useSocketIO';
import { getApiError } from '../utils/apiError';
import { fmtCurrency } from '../utils/formatters';
import { voiceMode, nextVoiceMode, voiceSupported, VOICE_LABEL } from '../utils/voiceAlerts';
import { demoOn, startDemo, stopDemo, resumeDemo, onDemoChange } from '../utils/demoMode';

// One row of quick tools above the Orders / Kitchen screens:
//   Sold out · Voice · Today (owner/manager) · Demo (owner/manager)
export default function FloorTools({ dark = false }) {
  const { cafe, staffRole } = useAuth();
  const isManager = !staffRole || staffRole === 'manager';
  const [soldOutOpen, setSoldOutOpen] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [voice, setVoice] = useState(voiceMode);
  const [demo, setDemo] = useState(demoOn);
  const [clearing, setClearing] = useState(false);

  const demoError = useCallback((err) => toast.error(getApiError(err)), []);
  useEffect(() => {
    if (isManager) resumeDemo(demoError);
    return onDemoChange(setDemo);
  }, [isManager, demoError]);

  const chip = `inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-xl text-sm font-semibold border transition-colors whitespace-nowrap ${
    dark ? 'border-gray-600 bg-gray-800 text-gray-100 hover:bg-gray-700' : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'}`;

  const toggleDemo = async () => {
    if (!demo) {
      startDemo(demoError);
      toast.success('Demo on — a sample order arrives every 20 s');
      return;
    }
    stopDemo();
    setClearing(true);
    try {
      const { data } = await clearDemoOrders();
      toast.success(`Demo off — ${data.deleted} sample order${data.deleted === 1 ? '' : 's'} removed`);
    } catch (err) {
      toast.error(getApiError(err));
    } finally {
      setClearing(false);
    }
  };

  return (
    <>
      <div className="flex gap-2 overflow-x-auto -mx-1 px-1 pb-1" role="toolbar" aria-label="Floor tools">
        <button type="button" className={chip} onClick={() => setSoldOutOpen(true)}><Ban className="w-4 h-4" />Sold out</button>
        {voiceSupported() && (
          <button type="button" className={chip} aria-pressed={voice !== 'off'}
            onClick={() => setVoice(nextVoiceMode())} title="Speak new orders and table requests">
            {voice === 'off' ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}{VOICE_LABEL[voice]}
          </button>
        )}
        {isManager && (
          <button type="button" className={chip} onClick={() => setSummaryOpen(true)}><ChartColumn className="w-4 h-4" />Today</button>
        )}
        {isManager && (
          <button type="button" onClick={toggleDemo} disabled={clearing} aria-pressed={demo}
            className={demo ? 'inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-xl text-sm font-bold border border-purple-500 bg-purple-600 text-white whitespace-nowrap animate-pulse' : chip}>
            {clearing ? 'Clearing…' : <><Clapperboard className="w-4 h-4" />{demo ? 'Demo on · Stop' : 'Demo'}</>}
          </button>
        )}
      </div>
      {soldOutOpen && <SoldOutSheet cafe={cafe} onClose={() => setSoldOutOpen(false)} />}
      {summaryOpen && <DaySummarySheet cafe={cafe} onClose={() => setSummaryOpen(false)} />}
    </>
  );
}

// Sold-out button alone (kitchen header)
export function SoldOutButton({ dark = false }) {
  const { cafe } = useAuth();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}
        className={`flex-shrink-0 min-h-[44px] px-3 rounded-xl text-xs font-bold whitespace-nowrap inline-flex items-center gap-1.5 ${dark ? 'bg-gray-800 text-gray-200 hover:bg-gray-700' : 'bg-white border border-gray-200 text-gray-700'}`}>
        <Icon name="ban" className="w-4 h-4 text-red-400" /> Sold out
      </button>
      {open && <SoldOutSheet cafe={cafe} onClose={() => setOpen(false)} />}
    </>
  );
}

function Sheet({ title, onClose, children, label }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/50 sm:p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={label || title}
        className="w-full sm:w-[440px] max-h-[88dvh] sm:max-h-[min(86vh,720px)] flex flex-col bg-white text-gray-900 rounded-t-2xl sm:rounded-2xl shadow-2xl">
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-gray-100">
          <h2 className="font-bold text-base">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close"
            className="w-11 h-11 -mr-2 rounded-full text-xl text-gray-500 hover:bg-gray-100">×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

// ── Sold out ─────────────────────────────────────────────────────
// One tap greys a dish out on every customer's menu (live), and back again.
function SoldOutSheet({ cafe, onClose }) {
  const [items, setItems] = useState(null);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState({});

  useEffect(() => {
    getMenuItems()
      .then(({ data }) => setItems(data.items || []))
      .catch((err) => { toast.error(getApiError(err)); setItems([]); });
  }, []);

  // Another device changed an item while this sheet is open
  useSocketIO(cafe?.id, null, null, null, {
    events: {
      menu_availability: ({ items: changed }) => setItems((prev) => prev && prev.map((it) => {
        const c = changed?.find((x) => x.id === it.id);
        return c ? { ...it, is_available: c.is_available } : it;
      })),
    },
  });

  const set = async (item, available) => {
    if (busy[item.id]) return;
    setBusy((b) => ({ ...b, [item.id]: true }));
    setItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, is_available: available } : it)));
    try {
      await setItemAvailability(item.id, available);
      toast.success(available ? `${item.name} is back on the menu` : `${item.name} marked sold out`);
    } catch (err) {
      setItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, is_available: !available } : it)));
      toast.error(getApiError(err));
    } finally {
      setBusy((b) => { const n = { ...b }; delete n[item.id]; return n; });
    }
  };

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    const list = (items || []).filter((it) => !s || it.name.toLowerCase().includes(s) || (it.category_name || '').toLowerCase().includes(s));
    // Sold-out first, so bringing something back is one tap too
    return list.sort((a, b) => Number(a.is_available) - Number(b.is_available) || a.name.localeCompare(b.name));
  }, [items, q]);
  const soldCount = (items || []).filter((it) => !it.is_available).length;

  return (
    <Sheet title={`Sold out${soldCount ? ` (${soldCount})` : ''}`} onClose={onClose}>
      <div className="px-4 pt-3">
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search a dish…"
          aria-label="Search menu items" className="input w-full min-h-[44px]" autoFocus />
        <p className="text-xs text-gray-500 mt-2">Sold-out dishes disappear from customers' menus straight away.</p>
      </div>
      <ul className="flex-1 overflow-y-auto px-2 py-2" aria-label="Menu items">
        {items === null && <li className="p-4 text-center text-sm text-gray-500">Loading menu…</li>}
        {items && !shown.length && <li className="p-4 text-center text-sm text-gray-500">No dishes found</li>}
        {shown.map((it) => (
          <li key={it.id} className="flex items-center justify-between gap-3 px-2 py-1.5 rounded-xl hover:bg-gray-50">
            <div className="min-w-0">
              <p className={`text-sm font-semibold truncate ${it.is_available ? '' : 'text-gray-400 line-through'}`}>{it.name}</p>
              {it.category_name && <p className="text-xs text-gray-400 truncate">{it.category_name}</p>}
            </div>
            <button type="button" disabled={!!busy[it.id]} onClick={() => set(it, !it.is_available)}
              aria-label={`${it.name}: ${it.is_available ? 'mark sold out' : 'back in stock'}`}
              className={`shrink-0 min-h-[44px] min-w-[112px] px-3 rounded-xl text-sm font-bold border ${
                it.is_available ? 'border-red-200 text-red-600 bg-red-50 hover:bg-red-100' : 'border-green-300 text-green-700 bg-green-50 hover:bg-green-100'}`}>
              {it.is_available ? 'Sold out' : 'Back in stock'}
            </button>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}

// ── Day-end summary ──────────────────────────────────────────────
function DaySummarySheet({ cafe, onClose }) {
  const [s, setS] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    getDaySummary().then(({ data }) => setS(data.summary)).catch((err) => setError(getApiError(err)));
  }, []);
  const c = (n) => fmtCurrency(n, cafe?.currency);
  const MODE = { cash: 'Cash', upi: 'UPI', card: 'Card', online: 'Online', other: 'Other' };

  const text = s && [
    `*${s.cafe} — ${new Date(`${s.date}T12:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}*`,
    `Sales ${c(s.sales)} · ${s.orders} order${s.orders === 1 ? '' : 's'} · avg ${c(s.avg_order)}`,
    ...Object.entries(s.by_mode).map(([k, v]) => `${MODE[k] || k}: ${c(v)}`),
    ...(s.unpaid > 0 ? [`Not yet paid: ${c(s.unpaid)}`] : []),
    ...(s.discounts > 0 ? [`Discounts: ${c(s.discounts)}`] : []),
    ...(s.tips > 0 ? [`Tips: ${c(s.tips)}`] : []),
    ...(s.staff_meals > 0 ? [`Staff meals: ${s.staff_meals} (${c(s.staff_meals_value)})`] : []),
    ...(s.on_house > 0 ? [`On the house: ${s.on_house} (${c(s.on_house_value)})`] : []),
    `Cancelled: ${s.cancelled}${s.cancelled ? ` (${c(s.cancelled_value)})` : ''}`,
    ...(s.cancel_reasons.length ? [`  ${s.cancel_reasons.map((r) => `${r.reason} ×${r.n}`).join(', ')}`] : []),
    ...(s.reprints ? [`Receipt reprints: ${s.reprints}`] : []),
    ...(s.top_items.length ? ['', '*Top items*', ...s.top_items.map((t, i) => `${i + 1}. ${t.name} × ${t.qty}`)] : []),
    '', '— DineVerse',
  ].join('\n');
  const digits = String(cafe?.phone || '').replace(/\D/g, '');
  const waPhone = digits.length === 10 ? `91${digits}` : digits.length > 10 ? digits : '';
  const waHref = text ? `https://wa.me/${waPhone}?text=${encodeURIComponent(text)}` : '#';

  return (
    <Sheet title="Today's summary" onClose={onClose}>
      <div className="flex-1 overflow-y-auto px-4 py-3 text-sm">
        {!s && !error && <p className="text-center text-gray-500 py-6">Loading…</p>}
        {error && <p className="text-center text-red-600 py-6">{error}</p>}
        {s && (
          <div className="space-y-3" data-testid="day-summary">
            <div className="grid grid-cols-2 gap-2">
              <Stat label="Sales" value={c(s.sales)} big />
              <Stat label="Orders" value={s.orders} big />
              {Object.entries(s.by_mode).map(([k, v]) => <Stat key={k} label={MODE[k] || k} value={c(v)} />)}
              {s.unpaid > 0 && <Stat label="Not yet paid" value={c(s.unpaid)} warn />}
              <Stat label="Discounts" value={c(s.discounts)} />
              {s.staff_meals > 0 && <Stat label="Staff meals" value={`${s.staff_meals} · ${c(s.staff_meals_value)}`} />}
              {s.on_house > 0 && <Stat label="On the house" value={`${s.on_house} · ${c(s.on_house_value)}`} />}
              <Stat label="Cancelled" value={`${s.cancelled}${s.cancelled ? ` · ${c(s.cancelled_value)}` : ''}`} warn={s.cancelled > 0} />
              {s.reprints > 0 && <Stat label="Reprints" value={s.reprints} warn />}
            </div>
            {s.top_items.length > 0 && (
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-gray-500 mb-1">Top items</p>
                <ol className="space-y-1">
                  {s.top_items.map((t) => (
                    <li key={t.name} className="flex justify-between gap-2"><span className="truncate">{t.name}</span><span className="font-semibold">× {t.qty}</span></li>
                  ))}
                </ol>
              </div>
            )}
          </div>
        )}
      </div>
      <div className="px-4 py-3 border-t border-gray-100 flex gap-2">
        <a href={waHref} target="_blank" rel="noopener noreferrer" aria-disabled={!text}
          className={`flex-1 min-h-[44px] rounded-xl bg-green-600 text-white font-bold text-sm flex items-center justify-center ${text ? 'hover:bg-green-700' : 'opacity-50 pointer-events-none'}`}>
          Send on WhatsApp
        </a>
        <button type="button" disabled={!text} className="min-h-[44px] px-4 rounded-xl border border-gray-200 font-semibold text-sm"
          onClick={() => navigator.clipboard?.writeText(text).then(() => toast.success('Copied')).catch(() => toast.error('Could not copy'))}>
          Copy
        </button>
      </div>
    </Sheet>
  );
}

function Stat({ label, value, big, warn }) {
  return (
    <div className={`rounded-xl px-3 py-2 ${warn ? 'bg-amber-50' : 'bg-gray-50'}`}>
      <p className="text-[11px] text-gray-500 font-semibold">{label}</p>
      <p className={`${big ? 'text-xl' : 'text-base'} font-bold`}>{value}</p>
    </div>
  );
}
