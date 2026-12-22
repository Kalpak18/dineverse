import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import {
  adminGetAccessories, adminCreateAccessory, adminUpdateAccessory, adminDeleteAccessory,
  CATEGORY_LABELS, CATEGORY_ICONS, CONNECTION_LABELS, imageAllowed,
} from '../../services/accessoriesApi';
import { Puzzle, Star } from 'lucide-react';
import { askConfirm } from '../../utils/confirm';

const CATEGORIES = Object.keys(CATEGORY_LABELS);
const CONNECTIONS = Object.keys(CONNECTION_LABELS);
const EMPTY = {
  name: '', category: 'printer', connection: 'bluetooth', description: '', compatibility_notes: '',
  price_text: '', buy_url: '', image_url: '', is_featured: false, sort_order: 100, is_active: true,
};
const inputCls = 'w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2.5 text-sm text-white placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-brand-500';
const isHttps = (v) => { try { return new URL(v).protocol === 'https:'; } catch { return false; } };

function Field({ label, children, hint }) {
  return (
    <label className="block">
      <span className="block text-xs font-semibold text-gray-300 mb-1">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-gray-500 mt-1">{hint}</span>}
    </label>
  );
}

export default function AdminAccessoriesPage() {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState(null); // null = closed
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    try {
      const { data } = await adminGetAccessories();
      setItems(data.accessories || []);
    } catch { toast.error('Failed to load accessories'); }
    finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const openNew = () => { setEditing(null); setForm(EMPTY); };
  const openEdit = (it) => {
    setEditing(it.id);
    setForm(Object.fromEntries(Object.keys(EMPTY).map((k) => [k, it[k] ?? EMPTY[k]])));
  };

  const save = async (e) => {
    e.preventDefault();
    if (!form.name.trim()) return toast.error('Name is required');
    for (const k of ['buy_url', 'image_url']) {
      if (form[k].trim() && !isHttps(form[k].trim())) return toast.error(`${k === 'buy_url' ? 'Buy link' : 'Image URL'} must start with https://`);
    }
    const body = { ...form, sort_order: Number(form.sort_order) || 0 };
    for (const k of ['description', 'compatibility_notes', 'price_text', 'buy_url', 'image_url']) body[k] = body[k].trim() || null;
    setSaving(true);
    try {
      if (editing) await adminUpdateAccessory(editing, body);
      else await adminCreateAccessory(body);
      toast.success(editing ? 'Accessory updated' : 'Accessory added');
      setForm(null);
      load();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Save failed');
    } finally { setSaving(false); }
  };

  const toggle = async (it, key) => {
    try {
      const { data } = await adminUpdateAccessory(it.id, { [key]: !it[key] });
      setItems((list) => list.map((x) => (x.id === it.id ? data.accessory : x)));
    } catch (err) { toast.error(err.response?.data?.message || 'Update failed'); }
  };

  const remove = async (it) => {
    if (!(await askConfirm({ title: `Delete "${it.name}"?`, action: 'Delete' }))) return;
    try {
      await adminDeleteAccessory(it.id);
      setItems((list) => list.filter((x) => x.id !== it.id));
      toast.success('Deleted');
    } catch (err) { toast.error(err.response?.data?.message || 'Delete failed'); }
  };

  return (
    <div className="p-4 md:p-6 space-y-4 max-w-5xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-white">Accessories</h1>
          <p className="text-sm text-gray-400">Hardware shown to cafés on their Accessories screen.</p>
        </div>
        <button type="button" onClick={openNew} className="min-h-[44px] px-4 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-sm font-semibold">
          + Add accessory
        </button>
      </div>

      {loading ? (
        <p className="text-gray-400 text-sm">Loading…</p>
      ) : !items.length ? (
        <p className="text-gray-400 text-sm">No accessories yet.</p>
      ) : (
        <ul className="space-y-2">
          {items.map((it) => {
            const CategoryIcon = CATEGORY_ICONS[it.category] || Puzzle;
            return (
            <li key={it.id} className={`bg-gray-900 border border-gray-800 rounded-xl p-3 flex flex-col sm:flex-row sm:items-center gap-3 ${it.is_active ? '' : 'opacity-60'}`}>
              <div className="flex items-start gap-3 min-w-0 flex-1">
                <span className="w-10 h-10 rounded-xl bg-gray-800 text-gray-300 flex items-center justify-center flex-shrink-0" aria-hidden="true"><CategoryIcon className="w-5 h-5" /></span>
                <div className="min-w-0">
                  <p className="text-white font-semibold break-words">{it.name}</p>
                  <p className="text-xs text-gray-400">
                    {CATEGORY_LABELS[it.category]} · {it.connection} · #{it.sort_order}{it.price_text ? ` · ${it.price_text}` : ''}
                    {!it.is_active && ' · hidden'}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => toggle(it, 'is_featured')} aria-pressed={it.is_featured}
                  className={`min-h-[44px] px-3 rounded-lg text-xs font-semibold border inline-flex items-center gap-1.5 ${it.is_featured ? 'bg-amber-500/20 text-amber-300 border-amber-500/40' : 'text-gray-300 border-gray-700'}`}>
                  <Star className="w-3.5 h-3.5" fill={it.is_featured ? 'currentColor' : 'none'} />{it.is_featured ? 'Featured' : 'Feature'}
                </button>
                <button type="button" onClick={() => toggle(it, 'is_active')} aria-pressed={it.is_active}
                  className={`min-h-[44px] px-3 rounded-lg text-xs font-semibold border ${it.is_active ? 'bg-green-500/20 text-green-300 border-green-500/40' : 'text-gray-300 border-gray-700'}`}>
                  {it.is_active ? 'Active' : 'Hidden'}
                </button>
                <button type="button" onClick={() => openEdit(it)} className="min-h-[44px] px-3 rounded-lg text-xs font-semibold border border-gray-700 text-gray-200">Edit</button>
                <button type="button" onClick={() => remove(it)} className="min-h-[44px] px-3 rounded-lg text-xs font-semibold border border-red-500/40 text-red-300">Delete</button>
              </div>
            </li>
            );
          })}
        </ul>
      )}

      {form && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" aria-label={editing ? 'Edit accessory' : 'Add accessory'}>
          <form onSubmit={save} className="bg-gray-900 border border-gray-800 w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl max-h-[92dvh] flex flex-col">
            <div className="flex items-center justify-between px-4 py-3 border-b border-gray-800">
              <h2 className="font-bold text-white">{editing ? 'Edit accessory' : 'Add accessory'}</h2>
              <button type="button" onClick={() => setForm(null)} aria-label="Close" className="min-w-[44px] min-h-[44px] text-2xl text-gray-400">×</button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              <Field label="Name *"><input className={inputCls} value={form.name} onChange={set('name')} maxLength={120} required /></Field>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Field label="Category">
                  <select className={inputCls} value={form.category} onChange={set('category')}>
                    {CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
                  </select>
                </Field>
                <Field label="Works with DineVerse via">
                  <select className={inputCls} value={form.connection} onChange={set('connection')}>
                    {CONNECTIONS.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </Field>
              </div>
              <Field label="Short description"><textarea className={inputCls} rows={2} value={form.description} onChange={set('description')} maxLength={500} /></Field>
              <Field label="Compatibility notes"><textarea className={inputCls} rows={2} value={form.compatibility_notes} onChange={set('compatibility_notes')} maxLength={500} /></Field>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Field label="Price text" hint='e.g. "₹1,800 approx."'><input className={inputCls} value={form.price_text} onChange={set('price_text')} maxLength={60} /></Field>
                <Field label="Sort order" hint="Lower shows first"><input className={inputCls} type="number" step="1" value={form.sort_order} onChange={set('sort_order')} /></Field>
              </div>
              <Field label="Buy / enquire link (https)"><input className={inputCls} type="url" inputMode="url" value={form.buy_url} onChange={set('buy_url')} placeholder="https://www.amazon.in/s?k=…" maxLength={500} /></Field>
              <Field label="Image URL (optional, https)" hint="Only images on our S3 storage (amazonaws.com) can be shown in the app; others show the category icon.">
                <input className={inputCls} type="url" inputMode="url" value={form.image_url} onChange={set('image_url')} maxLength={500} />
              </Field>
              {form.image_url && imageAllowed(form.image_url) && <img src={form.image_url} alt="" className="w-20 h-20 rounded-lg object-cover" />}
              <div className="flex flex-wrap gap-4">
                <label className="flex items-center gap-2 min-h-[44px] text-sm text-gray-200"><input type="checkbox" checked={form.is_featured} onChange={set('is_featured')} /> Featured</label>
                <label className="flex items-center gap-2 min-h-[44px] text-sm text-gray-200"><input type="checkbox" checked={form.is_active} onChange={set('is_active')} /> Active (shown to cafés)</label>
              </div>
            </div>
            <div className="p-3 border-t border-gray-800" style={{ paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom))' }}>
              <button type="submit" disabled={saving} className="w-full min-h-[48px] rounded-xl bg-brand-600 hover:bg-brand-700 text-white font-bold disabled:opacity-60">
                {saving ? 'Saving…' : editing ? 'Save changes' : 'Add accessory'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
