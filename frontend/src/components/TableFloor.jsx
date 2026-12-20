import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { Plus, Banknote, X, Armchair, CloudOff } from 'lucide-react';
import { getCafeTables } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { fmtCurrency, fmtClock } from '../utils/formatters';
import { tableName } from '../utils/tableName';
import { readCopy, saveCopy } from '../utils/offlineBilling';

// Counter floor, table first (the way most cafés bill dine-in):
// tap a free table → new order for it; tap a busy table → its bill with
// Add items / Settle. Built from the Orders page's live orders, so it updates
// with every socket event; money still goes through the Orders page's billing.
//   onStart(table)        — new order for a free table
//   onAddItems(order)     — more items (a new KOT) on the table's order
//   onSettle(orders)      — bill + payment for these unpaid orders
const ACTIVE = (o) => o.order_type === 'dine-in' && !['paid', 'cancelled'].includes(o.status);
const mins = (iso) => Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));

export default function TableFloor({ orders, paidInFull, owed, onStart, onAddItems, onSettle }) {
  const { cafe } = useAuth();
  const c = (n) => fmtCurrency(n, cafe?.currency);
  const [areas, setAreas] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [, tick] = useState(0);

  useEffect(() => {
    // Offline, the last copy keeps the floor usable
    getCafeTables(cafe.slug).then(({ data }) => { setAreas(data.areas || []); saveCopy(cafe.id, 'tables', data.areas || []); })
      .catch(() => { const copy = readCopy(cafe.id, 'tables'); if (copy) setAreas(copy); else toast.error('Could not load tables'); });
  }, [cafe.slug, cafe.id]);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 60000); return () => clearInterval(t); }, []);

  // Each table's open orders (by table id; older orders only carry the label)
  const floor = useMemo(() => (areas || []).filter((a) => a.tables?.length).map((a) => ({
    ...a,
    tables: a.tables.map((t) => {
      const list = orders.filter((o) => ACTIVE(o) && (o.table_id
        ? o.table_id === t.id
        : tableName(o.table_number) === tableName(t.label)));
      const unconfirmed = list.filter((o) => o.table_verified === false);
      const unpaid = list.filter((o) => o.table_verified !== false && !paidInFull(o));
      const due = unpaid.reduce((s, o) => s + owed(o), 0);
      // Not accepted yet is "New order", not "Cooking": nobody has started it
      const state = !list.length ? 'free'
        : list.some((o) => o.status === 'pending') ? 'waiting'
        : list.some((o) => ['confirmed', 'preparing'].includes(o.status)) ? 'cooking'
          : list.some((o) => o.status === 'ready') ? 'ready'
            : unpaid.length ? 'bill' : 'paid';
      const since = list.length ? list.reduce((m, o) => (o.created_at < m ? o.created_at : m), list[0].created_at) : null;
      return { ...t, name: tableName(t.label), list, unconfirmed, unpaid, due, state, since };
    }),
  })), [areas, orders, paidInFull, owed]);

  if (!areas) {
    return (
      <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 gap-3 animate-pulse" aria-label="Loading tables">
        {Array.from({ length: 8 }).map((_, i) => <div key={i} className="h-24 rounded-2xl bg-gray-100" />)}
      </div>
    );
  }
  if (!floor.length) {
    return (
      <div className="card text-center py-12 text-gray-500">
        <Armchair className="w-8 h-8 mx-auto mb-2 text-brand-500" />
        <p className="font-medium">No tables yet</p>
        <p className="text-sm mt-1">Add your tables on the Tables page, then bill them from here.</p>
      </div>
    );
  }

  const open = floor.flatMap((a) => a.tables).find((t) => t.id === openId) || null;
  const STYLE = {
    free:    'bg-white border-gray-200 text-gray-700',
    waiting: 'bg-rose-50 border-rose-300 text-rose-900',
    cooking: 'bg-amber-50 border-amber-300 text-amber-900',
    ready:   'bg-emerald-50 border-emerald-400 text-emerald-900',
    bill:    'bg-brand-50 border-brand-500 text-brand-900',
    paid:    'bg-sky-50 border-sky-300 text-sky-900',
  };
  const LABEL = { free: 'Free', waiting: 'New order', cooking: 'Cooking', ready: 'Food ready', bill: 'Bill due', paid: 'Paid' };
  const multiArea = floor.length > 1;

  return (
    <div className="space-y-5">
      {floor.map((a) => (
        <section key={a.id || a.name} aria-label={a.name || 'Tables'}>
          {multiArea && <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2">{a.name || 'Tables'}</p>}
          <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-5 2xl:grid-cols-6 gap-2.5 lg:gap-3">
            {a.tables.map((t) => (
              <button key={t.id} type="button"
                onClick={() => (t.state === 'free' ? onStart(t) : setOpenId(t.id))}
                aria-label={`${t.name} — ${t.state === 'free' ? 'free' : t.unpaid.length ? `${c(t.due)} due` : LABEL[t.state].toLowerCase()}`}
                title={t.list.some((o) => o._offline || o._offlinePaid) ? 'Saved on this device — not synced yet' : undefined}
                className={`relative min-h-[88px] lg:min-h-[116px] rounded-2xl border-2 p-2.5 lg:p-3.5 text-left touch-manipulation transition-transform active:scale-[0.97] ${STYLE[t.state]}`}>
                <p className="font-bold text-base lg:text-lg leading-tight truncate">{t.name}</p>
                <p className="text-[11px] lg:text-xs font-semibold mt-0.5 opacity-80">{LABEL[t.state]}{t.since ? ` · ${mins(t.since)} min` : ''}</p>
                {t.unpaid.length > 0 && <p className="text-sm lg:text-lg font-bold tabular-nums mt-1">{c(t.due)}</p>}
                {t.list.length > 0 && (
                  <p className="hidden lg:block text-[11px] opacity-70 mt-0.5">
                    {t.list.length} order{t.list.length === 1 ? '' : 's'}{t.since ? ` · since ${fmtClock(t.since)}` : ''}
                  </p>
                )}
                {t.state === 'free' && <Plus className="w-4 h-4 absolute bottom-2 right-2 text-gray-400" aria-hidden="true" />}
                {t.list.some((o) => o._offline || o._offlinePaid) && (
                  <CloudOff className="absolute top-2 right-2 w-4 h-4 text-gray-500" aria-label="Not synced yet" />
                )}
                {t.unconfirmed.length > 0 && <span className="absolute top-2 right-7 w-2.5 h-2.5 rounded-full bg-red-500" title="QR order to confirm" />}
              </button>
            ))}
          </div>
        </section>
      ))}
      <p className="text-xs text-gray-400">Tap a free table to start its order. Tap a busy table to add items or settle the bill.</p>

      {open && (
        <TableSheet table={open} c={c} paidInFull={paidInFull}
          onClose={() => setOpenId(null)}
          onAddItems={() => {
            setOpenId(null);
            // More items go on the table's first order as a new round (a new KOT)
            const root = open.list.find((o) => !o.added_to_order_id && o.table_verified !== false) || open.list[0];
            onAddItems(root);
          }}
          onSettle={() => { setOpenId(null); onSettle(open.unpaid); }} />
      )}
    </div>
  );
}

function TableSheet({ table, c, paidInFull, onClose, onAddItems, onSettle }) {
  // Every dish on the table, rounds merged (cancelled dishes aren't on the bill)
  const lines = useMemo(() => {
    const m = new Map();
    table.list.filter((o) => o.table_verified !== false).forEach((o) => (o.items || []).forEach((i) => {
      if (i.item_status === 'cancelled') return;
      const key = `${i.item_name}|${i.variant_name || ''}`;
      const cur = m.get(key) || { name: i.variant_name ? `${i.item_name} (${i.variant_name})` : i.item_name, qty: 0, total: 0 };
      cur.qty += i.quantity; cur.total += parseFloat(i.subtotal) || 0;
      m.set(key, cur);
    }));
    return [...m.values()];
  }, [table]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const paidAlready = table.list.some((o) => o.table_verified !== false && paidInFull(o));
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={table.name}
        className="bg-white w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl shadow-2xl max-h-[85dvh] flex flex-col"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-gray-100">
          <div>
            <h2 className="font-bold text-lg text-gray-900">{table.name}</h2>
            <p className="text-xs text-gray-500">{table.list.length} order{table.list.length === 1 ? '' : 's'}{table.since ? ` · seated ${mins(table.since)} min` : ''}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="min-w-[44px] min-h-[44px] flex items-center justify-center text-gray-400"><X className="w-5 h-5" /></button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-3">
          {table.unconfirmed.length > 0 && (
            <p className="mb-3 text-xs rounded-lg bg-red-50 text-red-700 px-3 py-2">
              {table.unconfirmed.length} QR order{table.unconfirmed.length === 1 ? '' : 's'} waiting for you to confirm the table — on the Orders tab. Not on this bill yet.
            </p>
          )}
          <ul className="divide-y divide-gray-100" aria-label="Table items">
            {lines.map((l) => (
              <li key={l.name} className="flex items-center justify-between py-2 text-sm">
                <span className="min-w-0 truncate"><span className="font-semibold tabular-nums">{l.qty}×</span> {l.name}</span>
                <span className="tabular-nums text-gray-700">{c(l.total)}</span>
              </li>
            ))}
            {!lines.length && <li className="py-6 text-center text-sm text-gray-400">No dishes yet</li>}
          </ul>
        </div>

        <div className="border-t border-gray-100 px-5 py-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-sm text-gray-600">{table.unpaid.length ? 'Due' : paidAlready ? 'Paid' : 'Nothing due'}</span>
            <span className="text-xl font-bold tabular-nums text-gray-900">{c(table.due)}</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={onAddItems}
              className="min-h-[48px] rounded-xl bg-gray-900 text-white font-bold inline-flex items-center justify-center gap-1.5">
              <Plus className="w-4 h-4" />Add items
            </button>
            <button type="button" onClick={onSettle} disabled={!table.unpaid.length}
              className="min-h-[48px] rounded-xl bg-green-600 text-white font-bold inline-flex items-center justify-center gap-1.5 disabled:opacity-40">
              <Banknote className="w-4 h-4" />Settle bill
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
