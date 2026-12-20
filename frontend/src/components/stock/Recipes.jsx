import { useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { ChefHat, Plus, Search, X } from 'lucide-react';
import { saveRecipe } from '../../services/api';
import { getApiError } from '../../utils/apiError';
import { costOf } from '../../utils/stockUnits';
import Sheet from './Sheet';

const money = (n) => {
  const v = Math.round((Number(n) || 0) * 100) / 100;
  return `₹${Number.isInteger(v) ? v : v.toFixed(2)}`;
};
const key = (t) => (t.option ? `o:${t.option}` : `i:${t.item}:${t.variant || ''}`);

// A recipe's food cost and how many can be made from what is in stock
function measure(lines, byId) {
  let cost = 0;
  let canMake = Infinity;
  for (const l of lines) {
    const m = byId[l.ingredient_id];
    if (!m) continue;
    cost += costOf(l.quantity, m.unit, m.unit_cost);
    canMake = Math.min(canMake, m.stock > 0 ? Math.floor(m.stock / l.quantity) : 0);
  }
  return { cost, canMake: lines.length ? canMake : null };
}

function Summary({ lines, price, byId }) {
  if (!lines.length) return <span className="text-gray-400">No recipe</span>;
  const { cost, canMake } = measure(lines, byId);
  const pct = price > 0 ? Math.round((cost / price) * 100) : null;
  return (
    <span>
      {lines.length} material{lines.length === 1 ? '' : 's'}
      {cost > 0 && <> · cost {money(cost)}{pct != null && <span className={pct > 40 ? 'text-amber-700 font-medium' : ''}> ({pct}% of price)</span>}</>}
      {' · '}<span className={canMake === 0 ? 'text-red-600 font-medium' : ''}>can make {canMake}</span>
    </span>
  );
}

function Editor({ target, title, sizes, price, materials, byId, linesFor, onSaved, onClose }) {
  // Targets: the dish (all sizes) plus each size; or one add-on option
  const targets = target.option ? [{ ...target, label: title }]
    : [{ item: target.item, variant: null, label: 'All sizes' }, ...sizes.map((s) => ({ item: target.item, variant: s.id, label: s.name, price: s.price }))];
  const [current, setCurrent] = useState(key(targets[0]));
  const [draft, setDraft] = useState(() => Object.fromEntries(targets.map((t) => [key(t), linesFor(t).map((l) => ({ ...l }))])));
  const [dirty, setDirty] = useState(new Set());
  const [saving, setSaving] = useState(false);
  const t = targets.find((x) => key(x) === current);
  const rows = draft[current];
  const edit = (fn) => { setDraft((d) => ({ ...d, [current]: fn(d[current]) })); setDirty((s) => new Set(s).add(current)); };

  const save = async () => {
    for (const k of dirty) {
      if (draft[k].some((l) => !l.ingredient_id || !(Number(l.quantity) > 0))) {
        setCurrent(k);
        return toast.error('Pick a material and an amount for every line, or remove the line');
      }
    }
    setSaving(true);
    try {
      for (const k of dirty) {
        const tt = targets.find((x) => key(x) === k);
        await saveRecipe({
          ...(tt.option ? { modifier_option_id: tt.option } : { menu_item_id: tt.item, variant_id: tt.variant || null }),
          lines: draft[k].map((l) => ({ ingredient_id: l.ingredient_id, quantity: Number(l.quantity) })),
        });
      }
      toast.success('Recipe saved');
      onSaved();
    } catch (err) { toast.error(getApiError(err)); }
    finally { setSaving(false); }
  };

  const baseLines = draft[key(targets[0])];
  const usesBase = !t.option && t.variant && !rows.length;
  return (
    <Sheet title={title} sub="Amounts for one portion" onClose={onClose}>
      {targets.length > 1 && (
        <div className="flex flex-wrap gap-2 mb-4" role="group" aria-label="Size">
          {targets.map((x) => (
            <button key={key(x)} type="button" aria-pressed={current === key(x)} onClick={() => setCurrent(key(x))}
              className={`px-3 py-1.5 rounded-full text-sm font-medium border ${current === key(x) ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-200'}`}>
              {x.label}{dirty.has(key(x)) ? ' *' : ''}
            </button>
          ))}
        </div>
      )}
      {usesBase && (
        <p className="text-xs text-gray-500 mb-3">
          {baseLines.length ? `${t.label} uses the All sizes recipe. Add lines here only if ${t.label} needs different amounts.` : `No recipe for ${t.label} yet.`}
        </p>
      )}
      {!t.option && !t.variant && sizes.length > 0 && (
        <p className="text-xs text-gray-500 mb-3">Used for every size that has no recipe of its own.</p>
      )}

      <ul className="space-y-2" aria-label="Recipe lines">
        {rows.map((l, idx) => {
          const m = byId[l.ingredient_id];
          return (
            <li key={idx} className="flex gap-2 items-center">
              <select className="input flex-1 min-w-0" aria-label="Material" value={l.ingredient_id || ''}
                onChange={(e) => edit((r) => r.map((x, i) => (i === idx ? { ...x, ingredient_id: e.target.value } : x)))}>
                <option value="">Pick material</option>
                {materials.map((mm) => <option key={mm.id} value={mm.id}>{mm.name}</option>)}
              </select>
              <input type="number" inputMode="decimal" min="0" step="any" className="input w-24" aria-label="Amount"
                value={l.quantity} onChange={(e) => edit((r) => r.map((x, i) => (i === idx ? { ...x, quantity: e.target.value } : x)))} />
              <span className="text-sm text-gray-500 w-8">{m?.unit || ''}</span>
              <button type="button" aria-label="Remove line" className="p-1.5 text-gray-400 hover:text-red-600"
                onClick={() => edit((r) => r.filter((_, i) => i !== idx))}>
                <X className="w-4 h-4" />
              </button>
            </li>
          );
        })}
      </ul>
      <button type="button" onClick={() => edit((r) => [...r, { ingredient_id: '', quantity: '' }])}
        className="mt-3 text-sm font-medium text-brand-700 flex items-center gap-1">
        <Plus className="w-4 h-4" aria-hidden="true" /> Add a material
      </button>

      {rows.length > 0 && (
        <p className="mt-4 text-sm text-gray-600">
          <Summary lines={rows.filter((l) => l.ingredient_id && Number(l.quantity) > 0).map((l) => ({ ...l, quantity: Number(l.quantity) }))}
            price={t.price ?? price} byId={byId} />
        </p>
      )}
      <button type="button" disabled={saving || !dirty.size} onClick={save} className="btn-primary w-full py-3 mt-5">
        {saving ? 'Saving…' : 'Save recipe'}
      </button>
    </Sheet>
  );
}

export default function Recipes({ data, materials, onChanged, onGoMaterials, loading }) {
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(null); // { item } | { option }
  const byId = useMemo(() => Object.fromEntries(materials.map((m) => [m.id, m])), [materials]);

  if (loading || !data) return <div className="h-40 rounded-2xl bg-gray-100 animate-pulse" />;
  const { items, variants, options, lines } = data;
  const linesFor = (t) => lines.filter((l) => (t.option
    ? l.modifier_option_id === t.option
    : l.menu_item_id === t.item && (l.variant_id || null) === (t.variant || null)));
  const sizesOf = (id) => variants.filter((v) => v.item_id === id);
  // What one portion of a dish uses: the first size's recipe, else the dish's
  const shownLines = (it) => {
    const own = linesFor({ item: it.id, variant: null });
    const s = sizesOf(it.id);
    if (!s.length) return { lines: own, price: it.price };
    const firstOwn = linesFor({ item: it.id, variant: s[0].id });
    return { lines: firstOwn.length ? firstOwn : own, price: s[0].price, size: s[0].name };
  };

  if (!materials.length) {
    return (
      <div className="text-center py-12 px-6 bg-white rounded-2xl border border-gray-100">
        <ChefHat className="w-10 h-10 text-gray-300 mx-auto mb-3" aria-hidden="true" />
        <p className="font-semibold text-gray-800">Add raw materials first</p>
        <p className="text-sm text-gray-500 mt-1 mb-4">Recipes are made from your raw materials.</p>
        <button type="button" onClick={onGoMaterials} className="btn-primary px-5">Go to Raw materials</button>
      </div>
    );
  }

  const q = search.trim().toLowerCase();
  const shownItems = items.filter((i) => !q || i.name.toLowerCase().includes(q) || (i.category || '').toLowerCase().includes(q));
  const shownOptions = options.filter((o) => !q || o.name.toLowerCase().includes(q) || o.group_name.toLowerCase().includes(q));
  const withRecipe = items.filter((i) => lines.some((l) => l.menu_item_id === i.id)).length;
  const openItem = open?.item && items.find((i) => i.id === open.item);
  const openOption = open?.option && options.find((o) => o.id === open.option);

  return (
    <div className="space-y-4">
      <div className="relative">
        <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
        <input className="input pl-9" placeholder="Search dishes" aria-label="Search dishes" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <p className="text-sm text-gray-500">{withRecipe} of {items.length} dishes have a recipe. Dishes without one take nothing from stock.</p>

      <ul className="grid gap-2 lg:grid-cols-2" aria-label="Dishes">
        {shownItems.map((it) => {
          const s = shownLines(it);
          return (
            <li key={it.id}>
              <button type="button" onClick={() => setOpen({ item: it.id })} aria-label={`Recipe for ${it.name}`}
                className="w-full text-left bg-white rounded-2xl border border-gray-100 shadow-sm p-3.5 hover:border-brand-300">
                <p className="font-semibold text-gray-900">{it.name} <span className="font-normal text-gray-500 text-sm">₹{s.price}{s.size ? ` · ${s.size}` : ''}</span></p>
                <p className="text-xs text-gray-500 mt-0.5"><Summary lines={s.lines} price={s.price} byId={byId} /></p>
              </button>
            </li>
          );
        })}
      </ul>

      {shownOptions.length > 0 && (
        <>
          <h3 className="font-semibold text-gray-900 pt-2">Add-ons</h3>
          <p className="text-sm text-gray-500 -mt-3">Extra cheese, extra shot and so on: taken out on top of the dish's recipe.</p>
          <ul className="grid gap-2 lg:grid-cols-2" aria-label="Add-ons">
            {shownOptions.map((o) => (
              <li key={o.id}>
                <button type="button" onClick={() => setOpen({ option: o.id })} aria-label={`Recipe for ${o.name}`}
                  className="w-full text-left bg-white rounded-2xl border border-gray-100 shadow-sm p-3.5 hover:border-brand-300">
                  <p className="font-semibold text-gray-900">{o.name} <span className="font-normal text-gray-500 text-sm">{o.group_name}{o.price ? ` · +₹${o.price}` : ''}</span></p>
                  <p className="text-xs text-gray-500 mt-0.5"><Summary lines={linesFor({ option: o.id })} price={o.price} byId={byId} /></p>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {openItem && (
        <Editor target={{ item: openItem.id }} title={openItem.name} sizes={sizesOf(openItem.id)} price={openItem.price}
          materials={materials} byId={byId} linesFor={linesFor} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); onChanged(); }} />
      )}
      {openOption && (
        <Editor target={{ option: openOption.id }} title={openOption.name} sizes={[]} price={openOption.price}
          materials={materials} byId={byId} linesFor={linesFor} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); onChanged(); }} />
      )}
    </div>
  );
}
