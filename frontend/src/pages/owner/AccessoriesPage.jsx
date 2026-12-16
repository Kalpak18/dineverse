import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/AuthContext';
import PrinterSetup from '../../components/PrinterSetup';
import { encodeReceipt } from '../../utils/escpos';
import {
  PRINTER_METHODS, getPrinter, savePrinter, sendToPrinter, openCashDrawer,
  printerSupport, pairedDevices, findPrinter,
} from '../../utils/printers';
import {
  getAccessories, CATEGORY_LABELS, CATEGORY_ICONS, CONNECTION_LABELS, imageAllowed,
} from '../../services/accessoriesApi';
import { Banknote, Check, Printer, Puzzle, Volume2, X } from 'lucide-react';

const DIRECT = ['bluetooth', 'usb', 'serial'];
const FIND_OPTIONS = [
  { id: 'bluetooth', label: 'Bluetooth (BLE)' },
  { id: 'serial', label: 'Bluetooth classic / USB-serial' },
  { id: 'usb', label: 'USB' },
];
const methodLabel = (id) => PRINTER_METHODS.find((m) => m.id === id)?.label || id;
const cancelled = (err) => err?.name === 'NotFoundError' || err?.name === 'AbortError';

function testLines(cafe, cfg) {
  return encodeReceipt([
    { text: cafe?.name || 'DineVerse', align: 'center', bold: true, big: true },
    { text: 'Test print', align: 'center' },
    { rule: '-' },
    { text: `${cfg.width} mm paper - DineVerse is connected`, align: 'center' },
  ], cfg);
}

function Chip({ ok, children }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ${ok ? 'bg-green-50 text-green-700' : 'bg-gray-100 text-gray-500'}`}>
      {ok ? <Check className="w-3.5 h-3.5" /> : <X className="w-3.5 h-3.5" />}{children}
    </span>
  );
}

// ─── "My devices": what this browser can reach + what's set up ───────
function MyDevices({ cafe, onSetup }) {
  const support = useMemo(printerSupport, []);
  const [printer, setPrinter] = useState(getPrinter);
  const [paired, setPaired] = useState(null);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState('');

  const refresh = useCallback(() => {
    setPrinter(getPrinter());
    pairedDevices().then(setPaired).catch(() => setPaired(null));
  }, []);
  useEffect(() => {
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [refresh]);

  const available = FIND_OPTIONS.filter((o) => support[o.id]);
  const direct = printer.method !== 'system';
  const pairedList = paired
    ? [...(paired.bluetooth || []), ...(paired.serial || []), ...(paired.usb || [])]
    : [];

  const find = async (method) => {
    setPicking(false);
    setBusy('find');
    try {
      const name = await findPrinter(method);
      toast.success(`Connected: ${name}`);
      refresh();
    } catch (err) {
      if (!cancelled(err)) toast.error(err?.message || 'Could not connect to the printer');
    } finally { setBusy(''); }
  };

  const testPrint = async () => {
    setBusy('test');
    try {
      await sendToPrinter(testLines(cafe, printer), { choose: true });
      toast.success('Test print sent');
    } catch (err) {
      if (!cancelled(err)) toast.error(err?.message || 'Could not reach the printer');
    } finally { setBusy(''); }
  };

  const openDrawer = async () => {
    setBusy('drawer');
    try {
      await openCashDrawer({ choose: true });
      toast.success('Drawer signal sent');
    } catch (err) {
      if (!cancelled(err)) toast.error(err?.message || 'Could not reach the printer');
    } finally { setBusy(''); }
  };

  const toggleDrawer = (on) => {
    const next = { ...getPrinter(), drawer: on };
    savePrinter(next);
    setPrinter(next);
  };

  return (
    <section className="card space-y-4" aria-labelledby="my-devices">
      <div>
        <h2 id="my-devices" className="font-bold text-gray-900">My devices</h2>
        <p className="text-xs text-gray-500">What this phone / computer can connect to, and what&apos;s set up.</p>
      </div>

      <div>
        <p className="text-xs font-semibold text-gray-500 mb-1.5">This browser can reach</p>
        <div className="flex flex-wrap gap-1.5">
          <Chip ok={support.bluetooth}>Bluetooth</Chip>
          <Chip ok={support.serial}>Serial / BT classic</Chip>
          <Chip ok={support.usb}>USB</Chip>
          {support.rawbt && <Chip ok>RawBT (Android)</Chip>}
        </div>
        {!available.length && (
          <p className="mt-2 text-sm text-amber-800 bg-amber-50 rounded-lg p-3">
            This browser can&apos;t reach Bluetooth/USB printers. Use Chrome on Android, Windows or Mac
            {support.rawbt ? ' — or choose "RawBT app" in Printer setup' : ', or the RawBT app on Android'}.
            You can still print with the device print screen.
          </p>
        )}
      </div>

      {/* Receipt printer */}
      <div className="rounded-xl border border-gray-200 p-3 space-y-3">
        <div className="flex items-start gap-3">
          <span className="w-10 h-10 rounded-xl bg-brand-50 text-brand-600 flex items-center justify-center flex-shrink-0" aria-hidden="true"><Printer className="w-5 h-5" /></span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-gray-900">Receipt printer (this device)</p>
            <p className="text-xs text-gray-600 break-words" data-testid="saved-printer">
              {methodLabel(printer.method)}{direct ? ` · ${printer.width} mm` : ''}
              {printer.deviceName ? ` · ${printer.deviceName}` : ''}
              {direct && printer.drawer ? ' · cash drawer' : ''}
            </p>
            {pairedList.length > 0 && (
              <p className="text-xs text-gray-500 mt-1 break-words">Allowed on this browser: {pairedList.join(', ')}</p>
            )}
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {available.length > 0 && (
            <button type="button" disabled={!!busy}
              onClick={() => (available.length === 1 ? find(available[0].id) : setPicking((p) => !p))}
              aria-expanded={available.length > 1 ? picking : undefined}
              className="min-h-[44px] rounded-xl bg-gray-900 text-white text-sm font-bold px-3 disabled:opacity-60">
              {busy === 'find' ? 'Looking…' : 'Find a nearby printer'}
            </button>
          )}
          <button type="button" onClick={() => onSetup()} className="min-h-[44px] rounded-xl border border-gray-300 text-sm font-semibold px-3">
            Printer setup
          </button>
          {direct && (
            <button type="button" onClick={testPrint} disabled={!!busy}
              className="min-h-[44px] rounded-xl border border-gray-300 text-sm font-semibold px-3 disabled:opacity-60">
              {busy === 'test' ? 'Printing…' : 'Print a test page'}
            </button>
          )}
        </div>
        {picking && (
          <div className="space-y-1.5" role="group" aria-label="Printer connection">
            <p className="text-xs text-gray-600">How does the printer connect?</p>
            {available.map((o) => (
              <button key={o.id} type="button" onClick={() => find(o.id)}
                className="w-full min-h-[44px] rounded-xl border border-brand-300 bg-brand-50 text-sm font-semibold text-brand-800 px-3 text-left">
                {o.label}
              </button>
            ))}
          </div>
        )}
        {direct && (
          <div className="border-t border-gray-100 pt-2 space-y-2">
            <label className="flex items-center justify-between gap-3 min-h-[44px] text-sm">
              <span>Cash drawer connected to printer</span>
              <input type="checkbox" className="w-5 h-5" checked={!!printer.drawer} onChange={(e) => toggleDrawer(e.target.checked)} />
            </label>
            {printer.drawer && (
              <button type="button" onClick={openDrawer} disabled={!!busy}
                className="w-full sm:w-auto min-h-[44px] rounded-xl border border-gray-300 text-sm font-semibold px-4 disabled:opacity-60 inline-flex items-center justify-center gap-2">
                {busy === 'drawer' ? 'Opening…' : <><Banknote className="w-4 h-4" />Open drawer</>}
              </button>
            )}
          </div>
        )}
      </div>

      {/* UPI soundbox */}
      <div className="rounded-xl border border-gray-200 p-3 flex items-start gap-3">
        <span className="w-10 h-10 rounded-xl bg-brand-50 text-brand-600 flex items-center justify-center flex-shrink-0" aria-hidden="true"><Volume2 className="w-5 h-5" /></span>
        <div className="min-w-0 flex-1 text-sm">
          <p className="font-semibold text-gray-900">UPI soundbox</p>
          {cafe?.upi_id ? (
            <>
              <p className="text-xs text-gray-600 break-all">Your UPI ID: <strong data-testid="upi-id">{cafe.upi_id}</strong></p>
              <p className="text-xs text-gray-500 mt-1">
                If your soundbox (Paytm, PhonePe, bank…) is linked to this UPI ID, every DineVerse UPI QR payment is announced automatically — no setup here.
              </p>
            </>
          ) : (
            <p className="text-xs text-amber-800 mt-0.5">
              No UPI ID yet. <Link to="/owner/profile" className="font-semibold underline">Add your UPI ID in Profile</Link> — use the one your soundbox is linked to, and QR payments will be announced.
            </p>
          )}
        </div>
      </div>

      <p className="text-xs text-gray-500">
        Printers and soundboxes don&apos;t look for apps themselves — DineVerse connects to them (Bluetooth, USB, Serial or RawBT), and soundboxes follow your UPI ID.
      </p>
    </section>
  );
}

// ─── Catalog card ────────────────────────────────────────────────────
function AccessoryCard({ item, onConnect, onDrawer }) {
  const via = item.category === 'drawer' ? 'your receipt printer (RJ11 cable)' : CONNECTION_LABELS[item.connection];
  const CategoryIcon = CATEGORY_ICONS[item.category] || Puzzle;
  return (
    <article className="bg-white rounded-xl border border-gray-200 shadow-sm flex flex-col overflow-hidden" aria-label={item.name}>
      <div className="flex gap-3 p-4">
        {item.image_url && imageAllowed(item.image_url) ? (
          <img src={item.image_url} alt="" loading="lazy" className="w-16 h-16 rounded-lg object-cover flex-shrink-0 bg-gray-100" />
        ) : (
          <div className="w-16 h-16 rounded-lg bg-brand-50 text-brand-600 flex items-center justify-center flex-shrink-0" aria-hidden="true">
            <CategoryIcon className="w-7 h-7" />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5 mb-0.5">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">{CATEGORY_LABELS[item.category] || item.category}</span>
            {item.is_featured && <span className="badge bg-brand-50 text-brand-700">Recommended</span>}
          </div>
          <h3 className="font-bold text-gray-900 leading-snug break-words">{item.name}</h3>
          {item.price_text && <p className="text-sm font-semibold text-gray-800 mt-0.5">{item.price_text}</p>}
        </div>
      </div>
      <div className="px-4 pb-3 space-y-1.5 text-sm flex-1">
        {item.description && <p className="text-gray-600">{item.description}</p>}
        {via && <p className="text-xs text-green-800 bg-green-50 rounded-lg px-2.5 py-1.5">Works with DineVerse via {via}</p>}
        {item.compatibility_notes && <p className="text-xs text-gray-500">{item.compatibility_notes}</p>}
      </div>
      <div className="p-3 pt-0 grid grid-cols-1 gap-2 sm:grid-cols-2">
        {item.buy_url && (
          <a href={item.buy_url} target="_blank" rel="noopener noreferrer"
            className="min-h-[44px] rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-bold flex items-center justify-center px-3 text-center">
            Buy / Enquire ↗
          </a>
        )}
        {DIRECT.includes(item.connection) && (
          <button type="button" onClick={() => onConnect(item.connection)}
            className="min-h-[44px] rounded-xl border-2 border-gray-900 text-sm font-bold px-3">
            Connect &amp; test
          </button>
        )}
        {item.category === 'drawer' && (
          <button type="button" onClick={onDrawer} className="min-h-[44px] rounded-xl border-2 border-gray-900 text-sm font-bold px-3">
            Test drawer
          </button>
        )}
      </div>
    </article>
  );
}

export default function AccessoriesPage() {
  const { cafe } = useAuth();
  const [items, setItems] = useState(null);
  const [error, setError] = useState(false);
  const [filter, setFilter] = useState('all');
  const [setup, setSetup] = useState(null); // { method } when the printer setup is open
  const [devicesKey, setDevicesKey] = useState(0);

  const load = useCallback(() => {
    setError(false);
    getAccessories()
      .then(({ data }) => setItems(data.accessories || []))
      .catch(() => { setError(true); setItems((cur) => cur || []); });
  }, []);
  useEffect(() => { load(); }, [load]);

  const categories = useMemo(() => {
    const present = new Set((items || []).map((i) => i.category));
    return Object.keys(CATEGORY_LABELS).filter((c) => present.has(c));
  }, [items]);
  const shown = (items || []).filter((i) => filter === 'all' || i.category === filter);

  const testDrawer = async () => {
    const p = getPrinter();
    if (p.method === 'system' || !p.drawer) {
      toast('Set up your receipt printer and turn on "Cash drawer connected" first');
      setSetup({ method: undefined });
      return;
    }
    try {
      await openCashDrawer({ choose: true });
      toast.success('Drawer signal sent');
    } catch (err) {
      if (!cancelled(err)) toast.error(err?.message || 'Could not reach the printer');
    }
  };

  return (
    <div className="max-w-6xl mx-auto p-4 space-y-4">
      <div>
        <h1 className="text-xl font-bold text-gray-900">Accessories</h1>
        <p className="text-sm text-gray-500">Printers, soundboxes and other hardware that work with DineVerse.</p>
      </div>

      <MyDevices key={devicesKey} cafe={cafe} onSetup={(method) => setSetup({ method })} />

      <section aria-labelledby="catalog" className="space-y-3">
        <h2 id="catalog" className="font-bold text-gray-900">Shop accessories</h2>
        {categories.length > 1 && (
          <div className="flex gap-2 overflow-x-auto pb-1 -mx-4 px-4 sm:mx-0 sm:px-0 sm:flex-wrap" role="group" aria-label="Filter by category">
            {['all', ...categories].map((c) => (
              <button key={c} type="button" onClick={() => setFilter(c)} aria-pressed={filter === c}
                className={`flex-shrink-0 min-h-[44px] rounded-full px-4 text-sm font-semibold border ${filter === c ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-300'}`}>
                {c === 'all' ? 'All' : CATEGORY_LABELS[c]}
              </button>
            ))}
          </div>
        )}
        {items === null ? (
          <p className="text-sm text-gray-500 py-6 text-center">Loading…</p>
        ) : error && !items.length ? (
          <div className="card text-center space-y-2">
            <p className="text-sm text-gray-600">Couldn&apos;t load the accessories list.</p>
            <button type="button" onClick={load} className="btn-secondary min-h-[44px]">Try again</button>
          </div>
        ) : !shown.length ? (
          <p className="text-sm text-gray-500 py-6 text-center">No accessories listed yet.</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {shown.map((it) => (
              <AccessoryCard key={it.id} item={it} onConnect={(method) => setSetup({ method })} onDrawer={testDrawer} />
            ))}
          </div>
        )}
        <p className="text-xs text-gray-400">Prices are approximate and set by the seller. Links open the seller&apos;s site.</p>
      </section>

      {setup && (
        <PrinterSetup initialMethod={setup.method}
          onClose={() => { setSetup(null); setDevicesKey((k) => k + 1); }} />
      )}
    </div>
  );
}
