import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { History, Pencil, Plus, Scale, Search, Trash2, Truck } from 'lucide-react';
import { createIngredient, updateIngredient, deleteIngredient, addStockMove, getStockMoves } from '../../services/api';
import { getApiError } from '../../utils/apiError';
import { BIG, ENTRY, UNITS, fmtQty } from '../../utils/stockUnits';
import Sheet from './Sheet';

const REASON = { opening: 'Opening stock', purchase: 'Bought', sale: 'Sold', return: 'Cancelled, put back', waste: 'Wasted', count: 'Counted', adjust: 'Adjusted' };

function level(i) {
  if (i.stock <= 0) return { tone: 'text-red-700 bg-red-50 border-red-200', label: 'Out' };
  if (i.low_alert > 0 && i.stock <= i.low_alert) return { tone: 'text-amber-800 bg-amber-50 border-amber-200', label: 'Low' };
  return null;
}
function daysLeft(i) {
  const perDay = i.used_7d / 7;
  if (!(perDay > 0) || i.stock <= 0) return null;
  const d = i.stock / perDay;
  return d < 1 ? 'less than a day left' : `about ${Math.floor(d)} day${Math.floor(d) === 1 ? '' : 's'} left`;
}

// Quantity typed in kg / g / litre / ml / pcs → g / ml / pcs
function QtyInput({ unit, value, onChange, label, autoFocus, allowZero }) {
  const choices = ENTRY[unit];
  return (
    <div>
      <label className="label" htmlFor="qty">{label}</label>
      <div className="flex gap-2">
        <input id="qty" type="number" inputMode="decimal" min={allowZero ? 0 : undefined} step="any" autoFocus={autoFocus}
          className="input flex-1" value={value.n} onChange={(e) => onChange({ ...value, n: e.target.value })} />
        {choices.length > 1 ? (
          <div className="flex rounded-xl border border-gray-200 overflow-hidden" role="group" aria-label="Unit">
            {choices.map((c) => (
              <button key={c.name} type="button" aria-pressed={value.f === c.f} onClick={() => onChange({ ...value, f: c.f })}
                className={`px-3 text-sm font-medium ${value.f === c.f ? 'bg-brand-600 text-white' : 'bg-white text-gray-600'}`}>{c.name}</button>
            ))}
          </div>
        ) : <span className="self-center text-sm text-gray-500 w-10">pcs</span>}
      </div>
    </div>
  );
}
const toBase = (v) => Number(v.n) * v.f;

function NewMaterial({ onDone, onClose }) {
  const [f, setF] = useState({ name: '', unit: 'g', opening: { n: '', f: 1000 }, low: { n: '', f: 1000 }, cost: '' });
  const [saving, setSaving] = useState(false);
  const setUnit = (unit) => setF((x) => ({ ...x, unit, opening: { ...x.opening, f: ENTRY[unit][0].f }, low: { ...x.low, f: ENTRY[unit][0].f } }));
  const submit = async (e) => {
    e.preventDefault();
    if (!f.name.trim()) return toast.error('Enter a name');
    setSaving(true);
    try {
      const { data } = await createIngredient({
        name: f.name, unit: f.unit, opening: toBase(f.opening) || 0, low_alert: toBase(f.low) || 0, unit_cost: Number(f.cost) || 0,
      });
      toast.success(`${data.ingredient.name} added`);
      onDone(data.ingredient);
    } catch (err) { toast.error(getApiError(err)); }
    finally { setSaving(false); }
  };
  return (
    <Sheet title="Add material" sub="Something you buy and cook with: milk, paneer, rice, cups" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label className="label" htmlFor="m-name">Name</label>
          <input id="m-name" className="input" autoFocus maxLength={80} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Milk" />
        </div>
        <div>
          <span className="label">Measured by</span>
          <div className="grid grid-cols-3 gap-2" role="group" aria-label="Measured by">
            {UNITS.map((u) => (
              <button key={u.value} type="button" aria-pressed={f.unit === u.value} onClick={() => setUnit(u.value)}
                className={`py-2 px-2 rounded-xl border text-sm font-medium ${f.unit === u.value ? 'bg-brand-600 text-white border-brand-600' : 'bg-white text-gray-700 border-gray-200'}`}>
                {u.label}
              </button>
            ))}
          </div>
        </div>
        <QtyInput unit={f.unit} label="In stock now" value={f.opening} onChange={(opening) => setF({ ...f, opening })} allowZero />
        <QtyInput unit={f.unit} label="Alert me when it drops to (optional)" value={f.low} onChange={(low) => setF({ ...f, low })} allowZero />
        <div>
          <label className="label" htmlFor="m-cost">Cost per {BIG[f.unit].name} in ₹ (optional, for food cost)</label>
          <input id="m-cost" type="number" inputMode="decimal" min="0" step="any" className="input" value={f.cost} onChange={(e) => setF({ ...f, cost: e.target.value })} />
        </div>
        <button type="submit" disabled={saving} className="btn-primary w-full py-3">{saving ? 'Saving…' : 'Add material'}</button>
      </form>
    </Sheet>
  );
}

function MoveSheet({ item, kind, onDone, onClose }) {
  const [qty, setQty] = useState({ n: kind === 'count' ? '' : '', f: ENTRY[item.unit][0].f });
  const [cost, setCost] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const title = { purchase: 'Add stock', waste: 'Record waste', count: 'Count stock' }[kind];
  const submit = async (e) => {
    e.preventDefault();
    const q = toBase(qty);
    if (!(q > 0) && !(kind === 'count' && q === 0 && qty.n !== '')) return toast.error('Enter a quantity');
    setSaving(true);
    try {
      const { data } = await addStockMove(item.id, { kind, quantity: q, cost: kind === 'purchase' && cost !== '' ? Number(cost) : undefined, note: note || undefined });
      toast.success(`${item.name}: ${fmtQty(data.ingredient.stock, item.unit)} in stock`);
      onDone(data.ingredient);
    } catch (err) { toast.error(getApiError(err)); }
    finally { setSaving(false); }
  };
  return (
    <Sheet title={title} sub={`${item.name} · now ${fmtQty(item.stock, item.unit)}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <QtyInput unit={item.unit} autoFocus allowZero={kind === 'count'} value={qty} onChange={setQty}
          label={kind === 'purchase' ? 'Quantity bought' : kind === 'waste' ? 'Quantity wasted' : 'Quantity actually there'} />
        {kind === 'purchase' && (
          <div>
            <label className="label" htmlFor="mv-cost">Total paid in ₹ (optional)</label>
            <input id="mv-cost" type="number" inputMode="decimal" min="0" step="any" className="input" value={cost} onChange={(e) => setCost(e.target.value)} />
            <p className="text-xs text-gray-500 mt-1">Updates the cost per {BIG[item.unit].name} used for food cost.</p>
          </div>
        )}
        {kind !== 'purchase' && (
          <div>
            <label className="label" htmlFor="mv-note">Note (optional)</label>
            <input id="mv-note" className="input" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)}
              placeholder={kind === 'waste' ? 'e.g. spoilt, spilt, expired' : 'e.g. weekly count'} />
          </div>
        )}
        {kind === 'count' && <p className="text-xs text-gray-500">Stock is set to what you counted. The difference shows in the stock report.</p>}
        <button type="submit" disabled={saving} className="btn-primary w-full py-3">{saving ? 'Saving…' : 'Save'}</button>
      </form>
    </Sheet>
  );
}

function EditSheet({ item, onDone, onRemoved, onClose }) {
  const [name, setName] = useState(item.name);
  const [low, setLow] = useState({ n: item.low_alert ? String(item.low_alert / ENTRY[item.unit][0].f) : '', f: ENTRY[item.unit][0].f });
  const [cost, setCost] = useState(item.unit_cost ? String(item.unit_cost) : '');
  const [saving, setSaving] = useState(false);
  const [sure, setSure] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const { data } = await updateIngredient(item.id, { name, low_alert: toBase(low) || 0, unit_cost: Number(cost) || 0 });
      toast.success('Saved');
      onDone(data.ingredient);
    } catch (err) { toast.error(getApiError(err)); }
    finally { setSaving(false); }
  };
  const remove = async () => {
    if (!sure) { setSure(true); return; }
    try { await deleteIngredient(item.id); toast.success(`${item.name} removed`); onRemoved(item.id); }
    catch (err) { toast.error(getApiError(err)); }
  };
  return (
    <Sheet title={`Edit ${item.name}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label className="label" htmlFor="e-name">Name</label>
          <input id="e-name" className="input" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <QtyInput unit={item.unit} label="Alert me when it drops to" value={low} onChange={setLow} allowZero />
        <div>
          <label className="label" htmlFor="e-cost">Cost per {BIG[item.unit].name} in ₹</label>
          <input id="e-cost" type="number" inputMode="decimal" min="0" step="any" className="input" value={cost} onChange={(e) => setCost(e.target.value)} />
        </div>
        <button type="submit" disabled={saving} className="btn-primary w-full py-3">{saving ? 'Saving…' : 'Save'}</button>
        <button type="button" onClick={remove} className="w-full py-2 text-sm text-red-600 flex items-center justify-center gap-1.5">
          <Trash2 className="w-4 h-4" aria-hidden="true" /> {sure ? 'Tap again to remove' : 'Remove material'}
        </button>
        {sure && <p className="text-xs text-gray-500 text-center">It is taken out of every recipe. Its history stays in reports.</p>}
      </form>
    </Sheet>
  );
}

function HistorySheet({ item, onClose }) {
  const [moves, setMoves] = useState(null);
  useEffect(() => {
    getStockMoves(item.id).then(({ data }) => setMoves(data.moves)).catch((err) => { toast.error(getApiError(err)); setMoves([]); });
  }, [item.id]);
  return (
    <Sheet title={`${item.name} history`} sub="Latest 100 changes" onClose={onClose}>
      {!moves ? <div className="h-24 rounded-xl bg-gray-100 animate-pulse" /> : !moves.length ? (
        <p className="text-sm text-gray-500">No changes yet.</p>
      ) : (
        <ul className="divide-y divide-gray-100" aria-label="Stock history">
          {moves.map((m) => (
            <li key={m.id} className="py-2.5 flex items-start justify-between gap-3 text-sm">
              <div className="min-w-0">
                <p className="font-medium text-gray-800">
                  {REASON[m.reason] || m.reason}
                  {m.item_name ? ` · ${m.item_name}` : ''}{m.daily_order_number ? ` · #${m.daily_order_number}` : ''}
                </p>
                <p className="text-xs text-gray-500">
                  {new Date(m.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}
                  {m.cost ? ` · ₹${m.cost}` : ''}{m.note ? ` · ${m.note}` : ''}
                </p>
              </div>
              <span className={`tabular-nums font-semibold whitespace-nowrap ${m.change < 0 ? 'text-red-600' : 'text-green-700'}`}>
                {m.change > 0 ? '+' : m.change < 0 ? '−' : ''}{fmtQty(Math.abs(m.change), item.unit)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}

export default function Materials({ items, setItems, loading }) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [sheet, setSheet] = useState(null); // { kind, item }
  const replace = (u) => setItems((list) => list.map((i) => (i.id === u.id ? { ...i, ...u } : i)));

  const q = search.trim().toLowerCase();
  const low = items.filter((i) => level(i));
  const shown = items.filter((i) => (!q || i.name.toLowerCase().includes(q)) && (filter === 'all' || level(i)));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 items-center">
        <div className="relative flex-1 min-w-[10rem]">
          <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
          <input className="input pl-9" placeholder="Search materials" aria-label="Search materials" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <button type="button" onClick={() => setSheet({ kind: 'new' })} className="btn-primary flex items-center gap-1.5 px-4 py-2.5">
          <Plus className="w-4 h-4" aria-hidden="true" /> Add material
        </button>
      </div>
      {items.length > 0 && (
        <div className="flex gap-2" role="group" aria-label="Show">
          {[['all', `All ${items.length}`], ['low', `Low or out ${low.length}`]].map(([k, label]) => (
            <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)}
              className={`px-3 py-1.5 rounded-full text-sm font-medium border ${filter === k ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-200'}`}>{label}</button>
          ))}
        </div>
      )}

      {loading ? <div className="h-40 rounded-2xl bg-gray-100 animate-pulse" /> : !items.length ? (
        <div className="text-center py-12 px-6 bg-white rounded-2xl border border-gray-100">
          <Scale className="w-10 h-10 text-gray-300 mx-auto mb-3" aria-hidden="true" />
          <p className="font-semibold text-gray-800">No raw materials yet</p>
          <p className="text-sm text-gray-500 mt-1 mb-4">Add what you buy (milk, paneer, rice), then give each dish a recipe. Every sale takes its recipe out of stock by itself.</p>
          <button type="button" onClick={() => setSheet({ kind: 'new' })} className="btn-primary px-5">Add your first material</button>
        </div>
      ) : (
        <ul className="grid gap-2 lg:grid-cols-2" aria-label="Raw materials">
          {shown.map((i) => {
            const lv = level(i);
            const left = daysLeft(i);
            return (
              <li key={i.id} className="bg-white rounded-2xl border border-gray-100 shadow-sm p-3.5" aria-label={i.name}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold text-gray-900 truncate">{i.name}</p>
                    <p className="text-xs text-gray-500">
                      {i.dishes ? `In ${i.dishes} recipe${i.dishes === 1 ? '' : 's'}` : 'Not in any recipe yet'}
                      {left ? ` · ${left}` : ''}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className={`font-bold tabular-nums ${i.stock <= 0 ? 'text-red-600' : 'text-gray-900'}`} aria-label="In stock">{fmtQty(i.stock, i.unit)}</p>
                    {lv && <span className={`inline-block mt-0.5 text-[11px] font-semibold px-1.5 py-0.5 rounded border ${lv.tone}`}>{lv.label}</span>}
                  </div>
                </div>
                <div className="flex gap-1.5 mt-3">
                  <button type="button" onClick={() => setSheet({ kind: 'purchase', item: i })}
                    className="flex-1 btn-secondary py-2 text-sm flex items-center justify-center gap-1 whitespace-nowrap" aria-label={`Add stock of ${i.name}`}>
                    <Truck className="w-4 h-4 hidden sm:block" aria-hidden="true" /> Add stock
                  </button>
                  <button type="button" onClick={() => setSheet({ kind: 'count', item: i })} className="btn-secondary py-2 px-3 text-sm" aria-label={`Count ${i.name}`}>Count</button>
                  <button type="button" onClick={() => setSheet({ kind: 'waste', item: i })} className="btn-secondary py-2 px-3 text-sm" aria-label={`Waste of ${i.name}`}>Waste</button>
                  <button type="button" onClick={() => setSheet({ kind: 'history', item: i })} className="btn-secondary py-2 px-2.5" aria-label={`History of ${i.name}`}>
                    <History className="w-4 h-4" aria-hidden="true" />
                  </button>
                  <button type="button" onClick={() => setSheet({ kind: 'edit', item: i })} className="btn-secondary py-2 px-2.5" aria-label={`Edit ${i.name}`}>
                    <Pencil className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>
              </li>
            );
          })}
          {!shown.length && <li className="text-sm text-gray-500 py-6 text-center lg:col-span-2">Nothing matches.</li>}
        </ul>
      )}

      {sheet?.kind === 'new' && (
        <NewMaterial onClose={() => setSheet(null)} onDone={(i) => { setItems((l) => [...l, i].sort((a, b) => a.name.localeCompare(b.name))); setSheet(null); }} />
      )}
      {['purchase', 'waste', 'count'].includes(sheet?.kind) && (
        <MoveSheet item={sheet.item} kind={sheet.kind} onClose={() => setSheet(null)} onDone={(u) => { replace(u); setSheet(null); }} />
      )}
      {sheet?.kind === 'edit' && (
        <EditSheet item={sheet.item} onClose={() => setSheet(null)} onDone={(u) => { replace(u); setSheet(null); }}
          onRemoved={(id) => { setItems((l) => l.filter((i) => i.id !== id)); setSheet(null); }} />
      )}
      {sheet?.kind === 'history' && <HistorySheet item={sheet.item} onClose={() => setSheet(null)} />}
    </div>
  );
}
