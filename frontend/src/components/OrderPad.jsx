import { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { Gift, ShoppingBag, UtensilsCrossed, Search, WifiOff } from 'lucide-react';
import { getCafeMenu, getCafeTables, getPublicItemModifiers, createStaffOrder, addItemsToOrder } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { getApiError } from '../utils/apiError';
import { fmtCurrency, fmtToken } from '../utils/formatters';
import { tableName } from '../utils/tableName';
import { isNetworkError, readCopy, saveCopy, saveOfflineOrder } from '../utils/offlineBilling';

// Staff order pad (counter / POS): a new order for a walk-in, a phone order
// or a table — or more items for an existing order (a new round / KOT).
// Priced by the server exactly like a customer order.
//   addTo: the order to add items to (omit for a new order)
//   onPlaced(order, { pay }) — pay: staff chose "Place & take payment"
// floor: the waiter screen — starts on dine-in and only sends to the kitchen
// (payment stays at the till)
// table: { id, label } — opened from a table, so it's a dine-in for that table
// Dine-in is the main use: the counter starts on it (or the last type used here)
const TYPE_KEY = 'dv_pad_type';
const lastType = () => { try { return localStorage.getItem(TYPE_KEY) === 'takeaway' ? 'takeaway' : 'dine-in'; } catch { return 'dine-in'; } };
export default function OrderPad({ addTo = null, onClose, onPlaced, floor = false, table = null }) {
  const { cafe, role, staffRole } = useAuth();
  const c = (n) => fmtCurrency(n, cafe?.currency);
  // Free food (staff meal / on the house): owner or manager only, like the server
  const canComp = role !== 'STAFF' || staffRole === 'manager';
  const [comp, setComp] = useState(null);        // null | 'staff' | 'guest'
  const [compNote, setCompNote] = useState('');
  const freeRound = !!addTo?.comp_type;           // more items on a free order are free too
  const isFree = !!comp || freeRound;
  const searchRef = useRef(null);
  const [menu, setMenu] = useState(null);
  const [search, setSearch] = useState('');
  const [catId, setCatId] = useState('all');
  const [lines, setLines] = useState([]); // { key, item, variant, mods, unitPrice, qty }
  const [optionsFor, setOptionsFor] = useState(null); // { item, groups, variants }
  const [orderType, setOrderTypeState] = useState(floor || table ? 'dine-in' : lastType());
  const setOrderType = (v) => {
    setOrderTypeState(v);
    if (!floor) try { localStorage.setItem(TYPE_KEY, v); } catch { /* private mode */ }
  };
  const [areas, setAreas] = useState(null);
  const [tableId, setTableId] = useState(table?.id || '');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [placing, setPlacing] = useState(false);
  // One id per order on this pad: a retried tap returns the same order
  const clientOrderId = useRef(`pos-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

  useEffect(() => {
    // The last copy of the menu keeps the counter billing when the internet is down
    getCafeMenu(cafe.slug).then(({ data }) => { setMenu(data.menu || []); saveCopy(cafe.id, 'menu', data.menu || []); })
      .catch(() => { const copy = readCopy(cafe.id, 'menu'); if (copy) setMenu(copy); else toast.error('Could not load the menu'); });
  }, [cafe.slug, cafe.id]);
  useEffect(() => {
    if (addTo || table || orderType !== 'dine-in' || areas) return;
    getCafeTables(cafe.slug).then(({ data }) => { setAreas(data.areas || []); saveCopy(cafe.id, 'tables', data.areas || []); })
      .catch(() => { const copy = readCopy(cafe.id, 'tables'); if (copy) setAreas(copy); else toast.error('Could not load tables'); });
  }, [addTo, table, orderType, areas, cafe.slug]);

  const items = useMemo(() => {
    if (!menu) return [];
    const all = menu.flatMap((cat) => [
      ...cat.items.map((i) => ({ ...i, catId: cat.id })),
      ...(cat.subcategories || []).flatMap((sub) => sub.items.map((i) => ({ ...i, catId: cat.id }))),
    ]).filter((i) => i.is_available);
    const q = search.trim().toLowerCase();
    if (!q) return all.filter((i) => catId === 'all' || i.catId === catId);
    // A short code typed exactly comes first, then codes starting with it, then names
    const code = q.replace(/^\d+\s*[*x]\s*/, '').replace(/\s*[*x]\s*\d+$/, '');
    const rank = (i) => {
      const sc = (i.short_code || '').toLowerCase();
      if (sc && sc === code) return 0;
      if (sc && sc.startsWith(code)) return 1;
      return i.name.toLowerCase().includes(q) ? 2 : 3;
    };
    return all.filter((i) => rank(i) < 3).sort((a, b) => rank(a) - rank(b));
  }, [menu, search, catId]);

  const qtyOf = (itemId) => lines.filter((l) => l.item.id === itemId).reduce((n, l) => n + l.qty, 0);
  const total = lines.reduce((s, l) => s + l.unitPrice * l.qty, 0);
  const count = lines.reduce((n, l) => n + l.qty, 0);

  const addLine = (item, variant = null, mods = [], n = 1) => {
    const key = [item.id, variant?.id || '', ...mods.map((m) => m.option_id).sort()].join('|');
    const unitPrice = parseFloat(variant?.price ?? item.price) + mods.reduce((s, m) => s + parseFloat(m.price || 0), 0);
    setLines((prev) => (prev.some((l) => l.key === key)
      ? prev.map((l) => (l.key === key ? { ...l, qty: Math.min(l.qty + n, 100) } : l))
      : [...prev, { key, item, variant, mods, unitPrice, qty: Math.min(n, 100) }]));
  };
  const changeQty = (key, delta) => setLines((prev) => prev
    .map((l) => (l.key === key ? { ...l, qty: Math.min(l.qty + delta, 100) } : l))
    .filter((l) => l.qty > 0));

  const tapItem = async (item, n = 1) => {
    if (item.has_options === false) return addLine(item, null, [], n);
    try {
      const { data } = await getPublicItemModifiers(cafe.slug, item.id);
      if (!data.groups?.length && !data.variants?.length) return addLine(item);
      setOptionsFor({ item, groups: data.groups || [], variants: data.variants || [] });
    } catch {
      toast.error('Could not load the options for this item');
    }
  };

  // Enter in the search box: "12" adds dish 12, "3*12" or "12*3" adds three.
  // Without an exact code, the only dish left in the list is added.
  const quickAdd = () => {
    const raw = search.trim().toLowerCase();
    if (!raw) return;
    let n = 1;
    let code = raw;
    let m = raw.match(/^(\d+)\s*[*x]\s*(\S+)$/);
    if (m) { n = Number(m[1]); code = m[2]; } else if ((m = raw.match(/^(\S+)\s*[*x]\s*(\d+)$/))) { code = m[1]; n = Number(m[2]); }
    n = Math.max(1, Math.min(n, 100));
    const all = items;
    const hit = all.find((i) => (i.short_code || '').toLowerCase() === code) || (all.length === 1 ? all[0] : null);
    if (!hit) { toast.error(`No dish with code ${code.toUpperCase()}`); return; }
    tapItem(hit, n);
    toast.success(`${n} × ${hit.name}`, { id: 'quick-add', duration: 1200 });
    setSearch('');
    searchRef.current?.focus();
  };

  const place = async (pay) => {
    if (!lines.length) return;
    if (!addTo && orderType === 'dine-in' && !tableId) { toast.error('Choose a table'); return; }
    setPlacing(true);
    const body = {
      items: lines.map((l) => ({
        menu_item_id: l.item.id,
        quantity: l.qty,
        variant_id: l.variant?.id || null,
        selected_modifiers: l.mods.map((m) => ({ group_id: m.group_id, option_id: m.option_id })),
      })),
      notes: notes.trim() || undefined,
      client_order_id: clientOrderId.current,
      ...(!addTo && {
        order_type: orderType,
        table_id: orderType === 'dine-in' ? tableId : undefined,
        customer_name: name.trim() || undefined,
        customer_phone: phone.trim() || undefined,
        ...(comp && { comp: { type: comp, note: compNote.trim() || undefined } }),
      }),
    };
    // Retried through network blips; the same client_order_id never makes a duplicate
    for (let attempt = 0; ; attempt++) {
      try {
        const { data } = addTo ? await addItemsToOrder(addTo.id, body) : await createStaffOrder(body);
        toast.success(addTo ? `Added to ${addTo.order_type === 'dine-in' ? tableName(addTo.table_number) : fmtToken(addTo.daily_order_number, addTo.order_type)} — sent to the kitchen` : 'Order placed — sent to the kitchen');
        onPlaced?.(data.order, { pay });
        return;
      } catch (err) {
        const status = err?.response?.status;
        // No internet: keep it on this device (it syncs by itself) — the
        // counter keeps billing instead of waiting on a spinner
        if (isNetworkError(err) && attempt >= 1 && !body.comp) {
          const tbl = table || (areas || []).flatMap((a) => a.tables || []).find((t) => t.id === tableId) || null;
          const order = saveOfflineOrder({ cafe, body, lines, parent: addTo, table: tbl });
          toast(addTo ? 'No internet — round saved on this device, print the KOT' : 'No internet — order saved on this device, print the KOT',
            { icon: <WifiOff className="w-4 h-4 text-amber-600" /> });
          onPlaced?.(order, { pay, offline: true });
          return;
        }
        if (status || attempt >= 20) {
          toast.error(getApiError(err));
          setPlacing(false);
          return;
        }
        await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** attempt, 5000)));
      }
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center" role="dialog" aria-modal="true"
      aria-label={addTo ? 'Add items' : 'New order'}>
      <div className="bg-white text-gray-900 w-full sm:max-w-3xl lg:max-w-5xl h-[100dvh] sm:h-[90vh] sm:rounded-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100">
          <div className="min-w-0">
            <h2 className="font-bold text-gray-900">
              {addTo ? `Add items · ${fmtToken(addTo.daily_order_number, addTo.order_type)}` : table ? `New order · ${tableName(table.label)}` : 'New order'}
            </h2>
            {addTo && <p className="text-xs text-gray-500 truncate">{addTo.customer_name} · {addTo.order_type === 'takeaway' ? 'Takeaway' : tableName(addTo.table_number)} — goes to the kitchen as a new KOT</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="min-w-[44px] min-h-[44px] text-2xl text-gray-500">×</button>
        </div>

        {/* New order: type, table, customer */}
        {!addTo && (
          <div className="px-4 py-3 border-b border-gray-100 space-y-2">
            {!table && <div className="flex gap-2">
              {[['takeaway', 'Takeaway', ShoppingBag], ['dine-in', 'Dine-in', UtensilsCrossed]].map(([v, l, TypeIcon]) => (
                <button key={v} type="button" onClick={() => setOrderType(v)} aria-pressed={orderType === v}
                  className={`flex-1 min-h-[44px] rounded-xl text-sm font-bold border inline-flex items-center justify-center gap-1.5 ${orderType === v ? 'bg-brand-500 text-white border-brand-500' : 'border-gray-200 text-gray-700'}`}>
                  <TypeIcon className="w-4 h-4" />{l}
                </button>
              ))}
            </div>}
            {orderType === 'dine-in' && !table && (
              // One tap per table (a dropdown took two and hid the floor)
              <div role="group" aria-label="Table" className="max-h-32 overflow-y-auto space-y-1.5">
                {!areas && <p className="text-sm text-gray-400 py-2">Loading tables…</p>}
                {areas && !areas.some((a) => a.tables?.length) && <p className="text-sm text-gray-500 py-2">No tables yet — add them on the Tables page.</p>}
                {(areas || []).filter((a) => a.tables?.length).map((a) => (
                  <div key={a.id || a.name}>
                    {areas.filter((x) => x.tables?.length).length > 1 && <p className="text-[11px] font-semibold text-gray-400 uppercase tracking-wide mb-1">{a.name || 'Tables'}</p>}
                    <div className="flex flex-wrap gap-1.5">
                      {a.tables.map((t) => (
                        <button key={t.id} type="button" onClick={() => setTableId(t.id)} aria-pressed={tableId === t.id}
                          className={`min-h-[40px] min-w-[52px] px-3 rounded-xl text-sm font-bold border touch-manipulation ${tableId === t.id ? 'bg-gray-900 text-white border-gray-900' : 'border-gray-300 text-gray-700 bg-white'}`}>
                          {tableName(t.label)}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div className="grid grid-cols-2 gap-2">
              <input aria-label="Customer name" className="input" placeholder="Name (optional)" value={name} onChange={(e) => setName(e.target.value)} />
              <input aria-label="Customer phone" className="input" inputMode="tel" placeholder="Phone (optional)" value={phone} onChange={(e) => setPhone(e.target.value)} />
            </div>
            {canComp && (
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Charge">
                {[[null, 'Charge'], ['staff', 'Staff meal'], ['guest', 'On the house']].map(([v, l]) => (
                  <button key={l} type="button" onClick={() => setComp(v)} aria-pressed={comp === v}
                    className={`min-h-[36px] px-3 rounded-full text-xs font-semibold border ${comp === v ? (v ? 'bg-violet-600 text-white border-violet-600' : 'bg-gray-900 text-white border-gray-900') : 'border-gray-300 text-gray-700 bg-white'}`}>
                    {l}
                  </button>
                ))}
                {comp && (
                  <input aria-label="Free order note" className="input flex-1 min-w-[10rem] text-sm py-1.5" maxLength={100}
                    placeholder={comp === 'staff' ? 'Who is eating (optional)' : 'Why it is free (optional)'}
                    value={compNote} onChange={(e) => setCompNote(e.target.value)} />
                )}
              </div>
            )}
          </div>
        )}

        {/* Menu */}
        <div className="px-4 pt-3 space-y-2">
          <div className="relative">
            <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input ref={searchRef} aria-label="Search menu" className="input w-full pl-9" enterKeyHint="go"
              placeholder="Search, or code + Enter" value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); quickAdd(); } }} />
          </div>
          {!search && menu && (
            <div className="flex gap-1.5 overflow-x-auto pb-1 -mx-1 px-1">
              {[{ id: 'all', name: 'All' }, ...menu].map((cat) => (
                <button key={cat.id} type="button" onClick={() => setCatId(cat.id)}
                  className={`flex-shrink-0 min-h-[36px] px-3 rounded-full text-xs font-semibold ${catId === cat.id ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-700'}`}>
                  {cat.name}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-2">
          {!menu ? <p className="py-10 text-center text-gray-400">Loading menu…</p> : (
            // Dish tiles: the whole tile adds one (like a till's item keys)
            <ul className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
              {items.map((item) => {
                const q = qtyOf(item.id);
                return (
                  <li key={item.id}>
                    <button type="button" onClick={() => tapItem(item)} aria-label={`Add ${item.name}`}
                      className={`relative w-full h-full min-h-[72px] text-left rounded-xl border-2 px-3 py-2 touch-manipulation transition-colors active:scale-[0.98] ${q ? 'border-brand-500 bg-brand-50' : 'border-gray-200 bg-white hover:border-brand-300'}`}>
                      <span className="flex items-start gap-1.5">
                        <span className={`mt-1.5 w-2 h-2 rounded-full flex-shrink-0 ${item.is_veg ? 'bg-green-600' : 'bg-red-600'}`} aria-hidden="true" />
                        <span className="font-semibold text-sm text-gray-900 leading-snug line-clamp-2 pr-6">{item.name}</span>
                      </span>
                      <span className="block text-xs text-gray-500 mt-1 pl-3.5">
                        {item.short_code && <span className="inline-block mr-1.5 px-1 rounded bg-gray-100 text-gray-700 font-mono font-semibold">{item.short_code}</span>}
                        {c(item.price)}{item.has_options ? ' · options' : ''}
                      </span>
                      {q > 0 && <span className="absolute top-1.5 right-1.5 min-w-[24px] h-6 px-1.5 rounded-full bg-brand-500 text-white text-xs font-bold flex items-center justify-center" aria-hidden="true">{q}</span>}
                    </button>
                  </li>
                );
              })}
              {!items.length && <li className="col-span-full py-10 text-center text-gray-400">No dishes match</li>}
            </ul>
          )}
        </div>

        {/* Cart + place */}
        <div className="border-t border-gray-200 bg-gray-50 px-4 py-3 space-y-2" style={{ paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom))' }}>
          {lines.length > 0 && (
            <ul className="max-h-40 overflow-y-auto space-y-1" aria-label="Order lines">
              {lines.map((l) => (
                <li key={l.key} className="flex items-center gap-2 text-sm">
                  <span className="flex-1 min-w-0 truncate">
                    {l.item.name}{l.variant ? ` (${l.variant.name})` : ''}{l.mods.length ? ` + ${l.mods.map((m) => m.option_name).join(', ')}` : ''}
                  </span>
                  <button type="button" onClick={() => changeQty(l.key, -1)} aria-label={`One less ${l.item.name}`} className="w-9 h-9 rounded-full bg-white border border-gray-300 font-bold">−</button>
                  <span className="w-6 text-center tabular-nums font-semibold">{l.qty}</span>
                  <button type="button" onClick={() => changeQty(l.key, 1)} aria-label={`One more ${l.item.name}`} className="w-9 h-9 rounded-full bg-white border border-gray-300 font-bold">+</button>
                  <span className="w-20 text-right tabular-nums">{c(l.unitPrice * l.qty)}</span>
                </li>
              ))}
            </ul>
          )}
          {lines.length > 0 && (
            <input aria-label="Kitchen note" className="input w-full text-sm" placeholder="Note for the kitchen (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} />
          )}
          <div className="flex items-center justify-between text-sm">
            {isFree ? (
              <span className="text-violet-700 font-semibold inline-flex items-center gap-1.5">
                <Gift className="w-4 h-4" aria-hidden="true" />
                {(comp || addTo?.comp_type) === 'staff' ? 'Staff meal' : 'On the house'} · no charge
                <span className="font-normal text-gray-500">(menu value {c(total)})</span>
              </span>
            ) : <span className="text-gray-600">{count} item{count === 1 ? '' : 's'} · {c(total)}</span>}
            {!isFree && <span className="text-[11px] text-gray-400">Tax &amp; charges are added on the bill</span>}
          </div>
          <div className={`grid gap-2 ${floor || isFree ? 'grid-cols-1' : 'grid-cols-2'}`}>
            <button type="button" disabled={!lines.length || placing} onClick={() => place(false)}
              className={`min-h-[48px] rounded-xl text-white font-bold disabled:opacity-40 ${isFree ? 'bg-violet-600' : 'bg-gray-900'}`}>
              {placing ? 'Placing…' : addTo || floor ? 'Send to kitchen' : isFree ? 'Place free order' : 'Place order'}
            </button>
            {!floor && !isFree && <button type="button" disabled={!lines.length || placing} onClick={() => place(true)}
              className="min-h-[48px] rounded-xl bg-green-600 text-white font-bold disabled:opacity-40">
              {addTo ? 'Send & take payment' : 'Place & take payment'}
            </button>}
          </div>
        </div>
      </div>

      {optionsFor && (
        <OptionSheet {...optionsFor} c={c}
          onClose={() => setOptionsFor(null)}
          onAdd={(variant, mods) => { addLine(optionsFor.item, variant, mods); setOptionsFor(null); }} />
      )}
    </div>
  );
}

// Size and add-on picker — same rules the server checks
function OptionSheet({ item, groups, variants, c, onClose, onAdd }) {
  const [variantId, setVariantId] = useState(variants[0]?.id || null);
  const [picked, setPicked] = useState({}); // groupId → [optionId]

  const toggle = (g, optId) => setPicked((p) => {
    const cur = p[g.id] || [];
    if (g.selection_type === 'single') return { ...p, [g.id]: [optId] };
    if (cur.includes(optId)) return { ...p, [g.id]: cur.filter((x) => x !== optId) };
    if (g.max_selections && cur.length >= g.max_selections) return p;
    return { ...p, [g.id]: [...cur, optId] };
  });
  const missing = groups.find((g) => {
    const n = (picked[g.id] || []).length;
    return (g.is_required && n === 0) || (n > 0 && n < (g.min_selections || 0));
  });
  const mods = groups.flatMap((g) => (picked[g.id] || []).map((optId) => {
    const o = (g.options || []).find((x) => x.id === optId);
    return { group_id: g.id, option_id: optId, option_name: o?.name, price: o?.price || 0 };
  }));

  return (
    <div className="fixed inset-0 z-[60] bg-black/50 flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" aria-label={`${item.name} options`}>
      <div className="bg-white text-gray-900 w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl max-h-[85dvh] flex flex-col">
        <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100">
          <h3 className="font-bold">{item.name}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="min-w-[44px] min-h-[44px] text-2xl text-gray-500">×</button>
        </div>
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
          {variants.length > 0 && (
            <fieldset>
              <legend className="text-sm font-semibold mb-1">Size</legend>
              {variants.map((v) => (
                <label key={v.id} className="flex items-center justify-between min-h-[44px]">
                  <span className="flex items-center gap-2"><input type="radio" checked={variantId === v.id} onChange={() => setVariantId(v.id)} />{v.name}</span>
                  <span className="text-sm text-gray-600">{c(v.price)}</span>
                </label>
              ))}
            </fieldset>
          )}
          {groups.map((g) => (
            <fieldset key={g.id}>
              <legend className="text-sm font-semibold mb-1">{g.name}{g.is_required ? ' *' : ''}</legend>
              {(g.options || []).filter((o) => o.is_available !== false).map((o) => (
                <label key={o.id} className="flex items-center justify-between min-h-[44px]">
                  <span className="flex items-center gap-2">
                    <input type={g.selection_type === 'single' ? 'radio' : 'checkbox'} checked={(picked[g.id] || []).includes(o.id)} onChange={() => toggle(g, o.id)} />
                    {o.name}
                  </span>
                  {parseFloat(o.price) > 0 && <span className="text-sm text-gray-600">+{c(o.price)}</span>}
                </label>
              ))}
            </fieldset>
          ))}
        </div>
        <div className="p-3 border-t border-gray-100">
          <button type="button" disabled={!!missing} onClick={() => onAdd(variants.find((v) => v.id === variantId) || null, mods)}
            className="w-full min-h-[48px] rounded-xl bg-brand-500 text-white font-bold disabled:opacity-40">
            {missing ? `Choose ${missing.name}` : 'Add'}
          </button>
        </div>
      </div>
    </div>
  );
}
