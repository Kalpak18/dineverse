import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { Image as ImageIcon } from 'lucide-react';
import {
  getCategories, createCategory, updateCategory, deleteCategory,
  getMenuItems, importMenuCsv, createMenuItem, updateMenuItem, deleteMenuItem,
  setItemAvailability, updateStock,
  getModifierGroups, createModifierGroup, createModifierOption,
  getItemModifierGroups, setItemModifierGroups,
  getCategoryModifierGroups, setCategoryModifierGroups,
  getItemVariants, saveItemVariants,
} from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import LoadingSpinner from '../../components/LoadingSpinner';
import ImageUpload from '../../components/ImageUpload';
import Icon, { VegMark } from '../../components/ui/Icon';
import { getApiError } from '../../utils/apiError';
import { currencySymbol } from '../../utils/formatters';
import toast from 'react-hot-toast';
import TranslationFields from '../../components/TranslationFields';
import { parseCsv, parseCsvRows, MENU_CSV_TEMPLATE, MENU_CSV_COLUMNS } from '../../utils/csv';
import PhotoUploadModal from '../../components/menu/PhotoUploadModal';
import { askConfirm } from '../../utils/confirm';

// ─── helpers ──────────────────────────────────────────────────

/** ₹210 rather than ₹210.00; keeps paise when there are any. */
function money(n, currency) {
  const v = Number(n);
  if (!Number.isFinite(v)) return `${currencySymbol(currency)}0`;
  const body = Number.isInteger(v)
    ? v.toLocaleString('en-IN')
    : v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${currencySymbol(currency)}${body}`;
}

const isOutOfStock = (i) => Boolean(i.track_stock && i.stock_quantity != null && i.stock_quantity <= 0);
const isLowStock = (i) => Boolean(i.track_stock && i.stock_quantity > 0 && i.stock_quantity <= (i.low_stock_threshold || 5));
const isSoldOut = (i) => !i.is_available || isOutOfStock(i);

const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'available', label: 'On menu' },
  { key: 'soldout', label: 'Sold out' },
  { key: 'veg', label: 'Veg' },
  { key: 'nonveg', label: 'Non-veg' },
  { key: 'nophoto', label: 'No photo' },
];

const FILTER_FN = {
  all: () => true,
  available: (i) => !isSoldOut(i),
  soldout: isSoldOut,
  veg: (i) => i.is_veg,
  nonveg: (i) => !i.is_veg,
  nophoto: (i) => !i.image_url,
};

/**
 * Top-level categories in display order, each with its own items and its
 * subcategories (with theirs). Items whose category is gone land in
 * "Uncategorized". A sub whose parent is missing is treated as top-level.
 */
function buildSections(items, categories) {
  const known = new Set(categories.map((c) => c.id));
  const byCat = {};
  const loose = [];
  items.forEach((it) => {
    if (it.category_id && known.has(it.category_id)) (byCat[it.category_id] ||= []).push(it);
    else loose.push(it);
  });
  const tops = categories.filter((c) => !c.parent_id || !known.has(c.parent_id));
  const sections = tops.map((top) => {
    const subs = categories
      .filter((c) => c.parent_id === top.id)
      .map((s) => ({ ...s, items: byCat[s.id] || [] }));
    const own = byCat[top.id] || [];
    return { ...top, items: own, subs, count: own.length + subs.reduce((n, s) => n + s.items.length, 0) };
  });
  if (loose.length) sections.push({ id: null, name: 'Uncategorized', items: loose, subs: [], count: loose.length });
  return sections;
}

const TIPS = [
  { icon: 'image', text: 'Dishes with a photo get noticeably more orders. Tap any item to add one.' },
  { icon: 'ban', text: 'Ran out? Flip the switch to mark it sold out. It stays saved and comes back with one tap.' },
  { icon: 'tag', text: 'Tap a price to change it right here. Press Enter to save.' },
  { icon: 'box', text: 'Turn on stock tracking for limited items. They hide themselves at zero.' },
  { icon: 'layers', text: 'Give a category a kitchen station (e.g. Bar) to send its items to that screen.' },
];

// ─── page ─────────────────────────────────────────────────────

export default function MenuManagementPage() {
  const { cafe } = useAuth();
  const currency = cafe?.currency;
  const [categories, setCategories] = useState([]);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState('items');
  const [editor, setEditor] = useState(null); // { item, defaults }
  const [catModal, setCatModal] = useState(null);
  const [restockItem, setRestockItem] = useState(null);
  const [priceBumpOpen, setPriceBumpOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [photosOpen, setPhotosOpen] = useState(false);
  const [tipsOpen, setTipsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [activeSection, setActiveSection] = useState(null);
  const [collapsed, setCollapsed] = useState({});

  const loadAll = useCallback(async () => {
    try {
      const [catRes, itemRes] = await Promise.all([getCategories(), getMenuItems()]);
      setCategories(catRes.data.categories);
      setItems(itemRes.data.items);
    } catch {
      toast.error('Could not load your menu. Check your connection and try again.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadAll(); }, [loadAll]);

  const patchItem = (id, patch) => setItems((prev) => prev.map((i) => (i.id === id ? { ...i, ...patch } : i)));

  // Sold-out switch: optimistic, idempotent (sets the value, never flips blindly).
  const handleAvailability = async (item, next) => {
    patchItem(item.id, { is_available: next });
    try {
      const { data } = await setItemAvailability(item.id, next);
      patchItem(item.id, { is_available: data.item.is_available });
      toast.success(next ? `${item.name} is back on the menu` : `${item.name} marked sold out`, { id: `avail-${item.id}` });
    } catch (err) {
      patchItem(item.id, { is_available: item.is_available });
      toast.error(getApiError(err));
    }
  };

  const handlePrice = async (item, price) => {
    try {
      const { data } = await updateMenuItem(item.id, { price });
      patchItem(item.id, { price: data.item.price });
      toast.success(`${item.name}: ${money(data.item.price, currency)}`, { id: `price-${item.id}` });
      return true;
    } catch (err) {
      toast.error(getApiError(err));
      return false;
    }
  };

  const handleRestock = async (id, qty) => {
    try {
      const { data } = await updateStock(id, { stock_quantity: qty });
      patchItem(id, data.item);
      setRestockItem(null);
      toast.success('Stock updated');
    } catch (err) {
      toast.error(getApiError(err));
    }
  };

  const handleDeleteItem = async (item) => {
    if (!(await askConfirm({ title: `Delete "${item.name}"?`, body: "This can't be undone.\nTo hide it only for today, use the sold-out switch instead.", action: 'Delete' }))) return false;
    try {
      await deleteMenuItem(item.id);
      setItems((prev) => prev.filter((i) => i.id !== item.id));
      toast.success('Item deleted');
      return true;
    } catch (err) {
      toast.error(getApiError(err));
      return false;
    }
  };

  const handleDeleteCategory = async (cat) => {
    const n = items.filter((i) => i.category_id === cat.id).length;
    const body = n ? `Its ${n} item${n > 1 ? 's' : ''} will move to Uncategorized.` : '';
    if (!(await askConfirm({ title: `Delete "${cat.name}"?`, body, action: 'Delete' }))) return;
    try {
      await deleteCategory(cat.id);
      await loadAll();
      toast.success('Category deleted');
    } catch (err) {
      toast.error(getApiError(err));
    }
  };

  // Move a category up/down among its siblings; renumbers the siblings so
  // ties (everything at 0) resolve predictably.
  const moveCategory = async (cat, dir) => {
    const siblings = categories.filter((c) => (c.parent_id || null) === (cat.parent_id || null));
    const idx = siblings.findIndex((c) => c.id === cat.id);
    const to = idx + dir;
    if (to < 0 || to >= siblings.length) return;
    const reordered = [...siblings];
    [reordered[idx], reordered[to]] = [reordered[to], reordered[idx]];
    const changes = reordered
      .map((c, i) => ({ c, order: i + 1 }))
      .filter(({ c, order }) => c.display_order !== order);
    const orderOf = Object.fromEntries(reordered.map((c, i) => [c.id, i + 1]));
    const prev = categories;
    setCategories((cs) => {
      const next = cs.map((c) => (orderOf[c.id] != null ? { ...c, display_order: orderOf[c.id] } : c));
      return next.sort((a, b) => (a.display_order - b.display_order) || a.name.localeCompare(b.name));
    });
    try {
      await Promise.all(changes.map(({ c, order }) => updateCategory(c.id, { display_order: order })));
    } catch (err) {
      setCategories(prev);
      toast.error(getApiError(err));
    }
  };

  const handleBulkPriceBump = async ({ categoryId, percent }) => {
    const factor = 1 + percent / 100;
    const targets = categoryId === '__all__'
      ? items
      : items.filter((i) => (categoryId === '__none__' ? !i.category_id : i.category_id === categoryId));
    if (targets.length === 0) { toast.error('No items in that selection'); return; }
    try {
      await Promise.all(
        targets.map((item) =>
          updateMenuItem(item.id, { price: Math.round(parseFloat(item.price) * factor * 100) / 100 })
        )
      );
      await loadAll();
      setPriceBumpOpen(false);
      toast.success(`Updated prices for ${targets.length} item${targets.length !== 1 ? 's' : ''}`);
    } catch (err) {
      toast.error(getApiError(err));
    }
  };

  // ── derived ──
  const q = query.trim().toLowerCase();
  const catName = useMemo(() => Object.fromEntries(categories.map((c) => [c.id, c.name])), [categories]);
  const shownItems = useMemo(() => items.filter((i) =>
    FILTER_FN[filter](i) &&
    (!q || `${i.name} ${i.description || ''} ${catName[i.category_id] || ''}`.toLowerCase().includes(q))
  ), [items, filter, q, catName]);
  const narrowed = Boolean(q) || filter !== 'all';
  const sections = useMemo(() => {
    const all = buildSections(shownItems, categories);
    return narrowed ? all.filter((s) => s.count > 0) : all;
  }, [shownItems, categories, narrowed]);
  const soldOutCount = items.filter(isSoldOut).length;
  const filterCounts = useMemo(
    () => Object.fromEntries(FILTERS.map((f) => [f.key, items.filter(FILTER_FN[f.key]).length])),
    [items]
  );

  // Highlight the category currently on screen in the rail / chip bar.
  useEffect(() => {
    if (view !== 'items') return undefined;
    const els = [...document.querySelectorAll('[data-menu-section]')];
    if (!els.length || typeof IntersectionObserver === 'undefined') return undefined;
    const obs = new IntersectionObserver((entries) => {
      const hit = entries.filter((e) => e.isIntersecting)
        .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (hit) setActiveSection(hit.target.dataset.menuSection);
    }, { rootMargin: '-15% 0px -70% 0px' });
    els.forEach((el) => obs.observe(el));
    return () => obs.disconnect();
  }, [sections, view]);

  const jumpTo = (key) => {
    setActiveSection(key);
    setCollapsed((c) => ({ ...c, [key]: false }));
    document.getElementById(`menu-sec-${key}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const openNew = (category_id) => setEditor({ item: null, defaults: { category_id: category_id || '' } });

  if (loading) return <LoadingSpinner />;

  const topCount = categories.filter((c) => !c.parent_id).length;

  return (
    <div className="max-w-6xl mx-auto pb-8">
      {/* ── Header ── */}
      <div className="flex items-start justify-between gap-3 flex-wrap md:pr-12">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-gray-900 tracking-tight">Menu</h1>
          <p className="text-sm text-gray-500 mt-0.5" data-testid="menu-summary">
            {items.length} item{items.length !== 1 ? 's' : ''} · {topCount} categor{topCount !== 1 ? 'ies' : 'y'}
            {soldOutCount > 0 && (
              <button type="button" onClick={() => { setView('items'); setFilter('soldout'); }}
                className="ml-1 text-amber-700 font-medium hover:underline">
                · {soldOutCount} sold out
              </button>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => setTipsOpen((o) => !o)} aria-expanded={tipsOpen}
            className="w-11 h-11 inline-flex items-center justify-center rounded-xl border border-gray-200 bg-white text-gray-500 hover:text-brand-600 hover:border-brand-300"
            aria-label="Tips for this page" title="Tips">
            <Icon name="help" className="w-5 h-5" />
          </button>
          <MoreMenu
            onImport={() => setImportOpen(true)}
            onPhotos={() => setPhotosOpen(true)}
            onBulkPrice={() => setPriceBumpOpen(true)}
            onCategories={() => setView('categories')}
          />
          <button type="button" onClick={() => openNew('')}
            className="btn-primary min-h-[44px] inline-flex items-center gap-1.5 px-4">
            <Icon name="plus" className="w-4 h-4" strokeWidth={2.4} />
            <span>Add item</span>
          </button>
        </div>
      </div>

      {tipsOpen && (
        <div className="mt-4 rounded-2xl border border-brand-200 bg-brand-50 p-4 relative" role="region" aria-label="Tips">
          <button type="button" onClick={() => setTipsOpen(false)} aria-label="Close tips"
            className="absolute top-2.5 right-2.5 w-8 h-8 inline-flex items-center justify-center rounded-lg text-brand-700 hover:bg-white">
            <Icon name="x" />
          </button>
          <p className="text-sm font-semibold text-brand-900 mb-2.5">Getting the most from your menu</p>
          <ul className="grid sm:grid-cols-2 gap-x-6 gap-y-2">
            {TIPS.map((t) => (
              <li key={t.text} className="flex gap-2.5 text-sm text-brand-900/90">
                <span className="w-7 h-7 rounded-lg bg-white text-brand-600 inline-flex items-center justify-center flex-shrink-0">
                  <Icon name={t.icon} />
                </span>
                <span className="pt-1">{t.text}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* ── View switch ── */}
      <div className="mt-5 inline-flex p-1 rounded-xl bg-gray-100" role="tablist" aria-label="Menu view">
        {[['items', 'Items', items.length], ['categories', 'Categories', categories.length]].map(([key, label, n]) => (
          <button key={key} type="button" role="tab" aria-selected={view === key} onClick={() => setView(key)}
            className={`px-4 min-h-[38px] rounded-lg text-sm font-semibold transition-colors ${
              view === key ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-800'
            }`}>
            {label} <span className="text-gray-400 font-medium ml-0.5">{n}</span>
          </button>
        ))}
      </div>

      {view === 'items' && (
        items.length === 0 ? (
          <EmptyMenu onAdd={() => openNew('')} onImport={() => setImportOpen(true)} onCategory={() => setCatModal('new')} />
        ) : (
          <div className="mt-4 lg:grid lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-6">
            {/* Desktop category rail */}
            <aside className="hidden lg:block">
              <nav className="sticky top-0 space-y-0.5" aria-label="Categories">
                <p className="px-3 pb-2 text-[11px] font-semibold uppercase tracking-wider text-gray-400">Categories</p>
                {sections.map((s) => {
                  const key = s.id || 'none';
                  return (
                    <button key={key} type="button" onClick={() => jumpTo(key)}
                      className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-sm text-left transition-colors ${
                        activeSection === key ? 'bg-brand-50 text-brand-800 font-semibold' : 'text-gray-600 hover:bg-gray-100'
                      }`}>
                      <span className="truncate">{s.name}</span>
                      <span className="text-xs tabular-nums text-gray-400">{s.count}</span>
                    </button>
                  );
                })}
                <button type="button" onClick={() => setCatModal('new')}
                  className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-sm text-brand-600 font-medium hover:bg-brand-50">
                  <Icon name="plus" /> New category
                </button>
              </nav>
            </aside>

            <div className="min-w-0">
              {/* Search + filters (sticky on phones together with category chips) */}
              <div className="sticky -top-4 md:-top-6 z-20 -mx-4 px-4 md:mx-0 md:px-0 pt-2 pb-2 bg-gray-50/95 backdrop-blur supports-[backdrop-filter]:bg-gray-50/80">
                <div className="relative">
                  <label htmlFor="menu-search" className="sr-only">Search menu items</label>
                  <Icon name="search" className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input id="menu-search" type="search" className="input pl-10 min-h-[44px]"
                    placeholder="Search dishes or categories"
                    value={query} onChange={(e) => setQuery(e.target.value)} />
                </div>
                <div className="mt-2 flex gap-1.5 overflow-x-auto no-scrollbar -mx-1 px-1" role="group" aria-label="Filter items">
                  {FILTERS.map((f) => (
                    <button key={f.key} type="button" onClick={() => setFilter(f.key)} aria-pressed={filter === f.key}
                      className={`flex-shrink-0 inline-flex items-center gap-1.5 px-3 min-h-[34px] rounded-full text-[13px] font-medium border transition-colors ${
                        filter === f.key
                          ? 'bg-gray-900 text-white border-gray-900'
                          : 'bg-white text-gray-600 border-gray-200 hover:border-gray-300'
                      }`}>
                      {f.key === 'veg' && <VegMark veg size={12} decorative />}
                      {f.key === 'nonveg' && <VegMark veg={false} size={12} decorative />}
                      {f.label}
                      <span className={filter === f.key ? 'text-white/60' : 'text-gray-400'}>{filterCounts[f.key]}</span>
                    </button>
                  ))}
                </div>
                {/* Phone category chips */}
                {sections.length > 1 && (
                  <div className="lg:hidden mt-2 flex gap-1.5 overflow-x-auto no-scrollbar -mx-1 px-1" aria-label="Jump to category">
                    {sections.map((s) => {
                      const key = s.id || 'none';
                      return (
                        <button key={key} type="button" onClick={() => jumpTo(key)}
                          className={`flex-shrink-0 px-3 min-h-[32px] rounded-lg text-[13px] font-semibold transition-colors ${
                            activeSection === key ? 'bg-brand-500 text-white' : 'bg-white text-gray-600 border border-gray-200'
                          }`}>
                          {s.name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {narrowed && (
                <div className="mt-2 flex items-center justify-between text-sm text-gray-500">
                  <span>{shownItems.length} of {items.length} items</span>
                  <button type="button" onClick={() => { setQuery(''); setFilter('all'); }}
                    className="font-medium text-brand-600 hover:underline min-h-[36px]">Clear</button>
                </div>
              )}

              {sections.length === 0 ? (
                <div className="mt-4 rounded-2xl border border-dashed border-gray-300 bg-white py-12 text-center">
                  <p className="font-semibold text-gray-700">Nothing matches</p>
                  <p className="text-sm text-gray-500 mt-1">Try a different word or filter.</p>
                </div>
              ) : (
                <div className="mt-3 space-y-4">
                  {sections.map((s) => {
                    const key = s.id || 'none';
                    return (
                      <CategorySection
                        key={key}
                        sectionKey={key}
                        section={s}
                        currency={currency}
                        collapsed={!narrowed && collapsed[key]}
                        onToggleCollapse={() => setCollapsed((c) => ({ ...c, [key]: !c[key] }))}
                        onAddItem={() => openNew(s.id)}
                        onEditCategory={s.id ? () => setCatModal(categories.find((c) => c.id === s.id)) : null}
                        onEdit={(item) => setEditor({ item, defaults: {} })}
                        onAvailability={handleAvailability}
                        onPrice={handlePrice}
                        onRestock={setRestockItem}
                      />
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )
      )}

      {view === 'categories' && (
        <CategoryManager
          categories={categories}
          items={items}
          onAdd={() => setCatModal('new')}
          onEdit={(cat) => setCatModal(cat)}
          onDelete={handleDeleteCategory}
          onMove={moveCategory}
        />
      )}

      {editor && (
        <ItemEditor
          item={editor.item}
          defaults={editor.defaults}
          categories={categories}
          currency={currency}
          onClose={() => setEditor(null)}
          onCategoryCreated={(cat) => setCategories((prev) => [...prev, cat])}
          onDelete={async (item) => { if (await handleDeleteItem(item)) setEditor(null); }}
          onSaved={(saved, isNew) => {
            setItems((prev) => (isNew ? [...prev, saved] : prev.map((i) => (i.id === saved.id ? saved : i))));
            setEditor(null);
          }}
        />
      )}
      {catModal !== null && (
        <CategoryModal
          category={catModal === 'new' ? null : catModal}
          categories={categories}
          onClose={() => setCatModal(null)}
          onDelete={catModal !== 'new' ? () => { const c = catModal; setCatModal(null); handleDeleteCategory(c); } : null}
          onSaved={(saved) => {
            setCategories((prev) => (catModal === 'new' ? [...prev, saved] : prev.map((c) => (c.id === saved.id ? saved : c))));
            setCatModal(null);
          }}
        />
      )}
      {restockItem && (
        <RestockModal item={restockItem} onClose={() => setRestockItem(null)}
          onSave={(qty) => handleRestock(restockItem.id, qty)} />
      )}
      {importOpen && (
        <CsvImportModal onClose={() => setImportOpen(false)}
          onImported={() => { setImportOpen(false); loadAll(); }} />
      )}
      {photosOpen && (
        <PhotoUploadModal Sheet={Sheet} items={items} onClose={() => setPhotosOpen(false)}
          onSaved={(saved) => {
            const urls = new Map(saved.map((i) => [i.id, i.image_url]));
            setItems((prev) => prev.map((i) => (urls.has(i.id) ? { ...i, image_url: urls.get(i.id) } : i)));
          }} />
      )}
      {priceBumpOpen && (
        <PriceBumpModal categories={categories} currency={currency}
          onClose={() => setPriceBumpOpen(false)} onApply={handleBulkPriceBump} />
      )}
    </div>
  );
}

// ─── pieces ───────────────────────────────────────────────────

function EmptyMenu({ onAdd, onImport, onCategory }) {
  return (
    <div className="mt-5 rounded-3xl border border-gray-200 bg-white px-6 py-12 text-center">
      <div className="mx-auto w-14 h-14 rounded-2xl bg-brand-50 text-brand-600 inline-flex items-center justify-center">
        <Icon name="layers" className="w-7 h-7" />
      </div>
      <h2 className="mt-4 text-lg font-bold text-gray-900">Let&apos;s build your menu</h2>
      <p className="mt-1 text-sm text-gray-500 max-w-sm mx-auto">
        Add dishes one by one, or upload a spreadsheet of your whole menu in one go.
      </p>
      <div className="mt-6 flex flex-col sm:flex-row gap-2 justify-center">
        <button type="button" onClick={onAdd} className="btn-primary min-h-[44px] inline-flex items-center justify-center gap-1.5">
          <Icon name="plus" strokeWidth={2.4} /> Add your first item
        </button>
        <button type="button" onClick={onImport} className="btn-secondary min-h-[44px] inline-flex items-center justify-center gap-1.5">
          <Icon name="upload" /> Import from CSV
        </button>
        <button type="button" onClick={onCategory} className="btn-secondary min-h-[44px] inline-flex items-center justify-center gap-1.5">
          <Icon name="folder" /> New category
        </button>
      </div>
    </div>
  );
}

function MoreMenu({ onImport, onPhotos, onBulkPrice, onCategories }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  const item = 'w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm text-gray-700 hover:bg-gray-100 text-left';
  const run = (fn) => () => { setOpen(false); fn(); };
  return (
    <div className="relative" ref={ref}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} aria-label="More options"
        className="h-11 px-3 inline-flex items-center gap-1.5 rounded-xl border border-gray-200 bg-white text-sm font-semibold text-gray-700 hover:bg-gray-50">
        <span className="hidden sm:inline">More</span>
        <Icon name="more" className="w-5 h-5 sm:hidden" />
        <Icon name="chevronDown" className="w-4 h-4 hidden sm:block text-gray-400" />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 mt-2 w-60 z-40 rounded-2xl border border-gray-200 bg-white p-1.5 shadow-xl shadow-black/10">
          <button role="menuitem" type="button" className={item} onClick={run(onImport)}><Icon name="upload" className="w-4 h-4 text-gray-400" /> Import from CSV</button>
          <button role="menuitem" type="button" className={item} onClick={run(onPhotos)}><ImageIcon className="w-4 h-4 text-gray-400" /> Upload photos</button>
          <button role="menuitem" type="button" className={item} onClick={run(onBulkPrice)}><Icon name="trend" className="w-4 h-4 text-gray-400" /> Change prices in bulk</button>
          <button role="menuitem" type="button" className={item} onClick={run(onCategories)}><Icon name="folder" className="w-4 h-4 text-gray-400" /> Manage categories</button>
          <div className="my-1 border-t border-gray-100" />
          <Link role="menuitem" to="/owner/modifiers" className={item} onClick={() => setOpen(false)}><Icon name="sliders" className="w-4 h-4 text-gray-400" /> Add-ons &amp; extras</Link>
          <Link role="menuitem" to="/owner/menu-design" className={item} onClick={() => setOpen(false)}><Icon name="palette" className="w-4 h-4 text-gray-400" /> Menu look &amp; style</Link>
        </div>
      )}
    </div>
  );
}

function CategorySection({ sectionKey, section, currency, collapsed, onToggleCollapse, onAddItem, onEditCategory, onEdit, onAvailability, onPrice, onRestock }) {
  const soldOut = [...section.items, ...section.subs.flatMap((s) => s.items)].filter(isSoldOut).length;
  const rows = (list) => list.map((item) => (
    <ItemRow key={item.id} item={item} currency={currency}
      onEdit={onEdit} onAvailability={onAvailability} onPrice={onPrice} onRestock={onRestock} />
  ));
  return (
    <section id={`menu-sec-${sectionKey}`} data-menu-section={sectionKey}
      className="scroll-mt-40 lg:scroll-mt-4 rounded-2xl border border-gray-200/80 bg-white overflow-hidden"
      style={{ boxShadow: '0 1px 2px rgba(16,24,40,.04)' }}>
      <header className="flex items-center gap-2 pl-4 pr-2 py-2.5 border-b border-gray-100">
        <button type="button" onClick={onToggleCollapse} aria-expanded={!collapsed}
          className="flex-1 min-w-0 flex items-center gap-2 text-left min-h-[40px]">
          <Icon name="chevronDown" className={`w-4 h-4 text-gray-400 transition-transform ${collapsed ? '-rotate-90' : ''}`} />
          <h2 className="font-bold text-gray-900 truncate">{section.name}</h2>
          <span className="text-xs font-medium text-gray-400 tabular-nums">{section.count}</span>
          {section.station && (
            <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 text-[11px] font-semibold">
              <Icon name="flame" className="w-3 h-3" /> {section.station}
            </span>
          )}
          {soldOut > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 text-[11px] font-semibold whitespace-nowrap">{soldOut} sold out</span>
          )}
        </button>
        {onEditCategory && (
          <button type="button" onClick={onEditCategory} aria-label={`Edit category ${section.name}`} title="Edit category"
            className="w-10 h-10 inline-flex items-center justify-center rounded-xl text-gray-400 hover:text-gray-700 hover:bg-gray-100">
            <Icon name="edit" />
          </button>
        )}
        <button type="button" onClick={onAddItem} aria-label={`Add item to ${section.name}`}
          className="h-10 px-3 inline-flex items-center gap-1 rounded-xl text-sm font-semibold text-brand-600 hover:bg-brand-50">
          <Icon name="plus" strokeWidth={2.4} /> <span className="hidden sm:inline">Add</span>
        </button>
      </header>
      {!collapsed && (
        <div className="divide-y divide-gray-100">
          {rows(section.items)}
          {section.subs.map((sub) => (
            <div key={sub.id}>
              <div className="px-4 pt-3 pb-1.5 bg-gray-50/70 flex items-center gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-gray-500">{sub.name}</span>
                <span className="text-[11px] text-gray-400">{sub.items.length}</span>
              </div>
              <div className="divide-y divide-gray-100">{rows(sub.items)}</div>
            </div>
          ))}
          {section.count === 0 && (
            <button type="button" onClick={onAddItem}
              className="w-full px-4 py-5 text-sm text-gray-500 hover:bg-gray-50 text-left">
              No items yet. <span className="font-semibold text-brand-600">Add the first one</span>
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function Thumb({ item, size = 'w-14 h-14' }) {
  const [broken, setBroken] = useState(false);
  if (item.image_url && !broken) {
    return <img src={item.image_url} alt="" loading="lazy" onError={() => setBroken(true)}
      className={`${size} rounded-xl object-cover flex-shrink-0 bg-gray-100`} />;
  }
  return (
    <div className={`${size} rounded-xl flex-shrink-0 inline-flex items-center justify-center bg-gradient-to-br from-gray-50 to-gray-100 text-gray-300 border border-dashed border-gray-200`}
      title="No photo yet">
      <Icon name="image" className="w-5 h-5" />
    </div>
  );
}

function ItemRow({ item, currency, onEdit, onAvailability, onPrice, onRestock }) {
  const out = isOutOfStock(item);
  const low = isLowStock(item);
  const soldOut = isSoldOut(item);
  return (
    <div data-testid="menu-item-row" data-item={item.name}
      className={`group flex items-center gap-3 px-3 sm:px-4 py-3 transition-colors hover:bg-gray-50/80 ${soldOut ? 'bg-gray-50/60' : ''}`}>
      <button type="button" onClick={() => onEdit(item)} aria-label={`Edit ${item.name}`}
        className="flex flex-1 min-w-0 items-center gap-3 text-left">
        <div className={soldOut ? 'opacity-50 grayscale' : ''}><Thumb item={item} /></div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <VegMark veg={item.is_veg} size={13} />
            <p className={`font-semibold text-[15px] leading-snug line-clamp-2 break-words ${soldOut ? 'text-gray-500' : 'text-gray-900'}`}>{item.name}</p>
          </div>
          {item.description && <p className="text-xs text-gray-500 truncate mt-0.5">{item.description}</p>}
          <div className="flex flex-wrap items-center gap-1 mt-1 empty:hidden">
            {soldOut && !out && <span className="px-1.5 py-0.5 rounded-md bg-amber-100 text-amber-800 text-[10px] font-bold uppercase tracking-wide">Sold out</span>}
            {out && <span className="px-1.5 py-0.5 rounded-md bg-red-100 text-red-700 text-[10px] font-bold uppercase tracking-wide">Out of stock</span>}
            {low && <span className="px-1.5 py-0.5 rounded-md bg-yellow-100 text-yellow-800 text-[10px] font-semibold">{item.stock_quantity} left</span>}
            {item.track_stock && !out && !low && <span className="px-1.5 py-0.5 rounded-md bg-gray-100 text-gray-500 text-[10px] font-semibold">{item.stock_quantity} in stock</span>}
          </div>
        </div>
      </button>
      <PriceCell item={item} currency={currency} onSave={onPrice} />
      <div className="flex flex-col items-center gap-0.5 w-14 sm:w-16 flex-shrink-0">
        {out ? (
          <button type="button" onClick={() => onRestock(item)}
            className="h-9 px-2.5 rounded-lg bg-brand-50 text-brand-700 text-xs font-bold hover:bg-brand-100">
            Restock
          </button>
        ) : (
          <>
            <Switch checked={item.is_available} onChange={(next) => onAvailability(item, next)}
              label={`${item.name} available`} />
            <span className={`hidden sm:block text-[10px] font-medium ${item.is_available ? 'text-emerald-700' : 'text-gray-400'}`}>
              {item.is_available ? 'On menu' : 'Sold out'}
            </span>
          </>
        )}
        {low && (
          <button type="button" onClick={() => onRestock(item)} className="text-[11px] font-semibold text-brand-600 hover:underline">Restock</button>
        )}
      </div>
    </div>
  );
}

function Switch({ checked, onChange, label, disabled }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
      onClick={(e) => { e.stopPropagation(); onChange(!checked); }}
      className="p-1.5 -m-1.5 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-brand-400 disabled:opacity-50">
      <span className={`relative flex items-center h-7 w-12 rounded-full transition-colors duration-200 ${checked ? 'bg-emerald-500' : 'bg-gray-300'}`}>
        <span className={`absolute left-1 h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-200 ${checked ? 'translate-x-5' : 'translate-x-0'}`} />
      </span>
    </button>
  );
}

function PriceCell({ item, currency, onSave }) {
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState('');
  const busy = useRef(false);

  const start = () => { setVal(String(Number(item.price))); setEditing(true); };
  const commit = async () => {
    if (busy.current) return;
    const n = parseFloat(val);
    if (val.trim() === '' || Number.isNaN(n) || n < 0) { toast.error('Enter a valid price'); return; }
    const rounded = Math.round(n * 100) / 100;
    if (rounded === Number(item.price)) { setEditing(false); return; }
    busy.current = true;
    const ok = await onSave(item, rounded);
    busy.current = false;
    if (ok) setEditing(false);
  };

  if (editing) {
    return (
      <div className="flex items-center flex-shrink-0 rounded-lg border-2 border-brand-400 bg-white pl-2 focus-within:ring-4 focus-within:ring-brand-100">
        <span className="text-sm text-gray-400">{currencySymbol(currency)}</span>
        <input type="number" inputMode="decimal" min="0" step="any" autoFocus
          aria-label={`Price for ${item.name}`}
          className="w-16 sm:w-20 py-1.5 pr-1.5 pl-0.5 text-sm font-semibold tabular-nums outline-none bg-transparent"
          value={val} onChange={(e) => setVal(e.target.value)}
          onFocus={(e) => e.target.select()}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); commit(); }
            if (e.key === 'Escape') { e.preventDefault(); setEditing(false); }
          }} />
      </div>
    );
  }
  return (
    <button type="button" onClick={start} title="Tap to change the price" aria-label={`Change price of ${item.name}, now ${money(item.price, currency)}`}
      className="flex-shrink-0 px-2 py-1.5 rounded-lg border border-transparent text-sm font-semibold tabular-nums text-gray-900 hover:border-gray-200 hover:bg-white hover:border-dashed">
      {money(item.price, currency)}
    </button>
  );
}

// ─── Category manager view ────────────────────────────────────

function CategoryManager({ categories, items, onAdd, onEdit, onDelete, onMove }) {
  const known = new Set(categories.map((c) => c.id));
  const tops = categories.filter((c) => !c.parent_id || !known.has(c.parent_id));
  const countOf = (id) => items.filter((i) => i.category_id === id).length;

  const row = (cat, siblings, idx, sub) => (
    <div key={cat.id} className={`flex items-center gap-2 py-2.5 pr-2 ${sub ? 'pl-10 bg-gray-50/60' : 'pl-4'}`}>
      <div className="flex flex-col -my-1">
        <button type="button" onClick={() => onMove(cat, -1)} disabled={idx === 0}
          aria-label={`Move ${cat.name} up`} className="w-8 h-6 inline-flex items-center justify-center rounded text-gray-400 hover:text-gray-800 disabled:opacity-25">
          <Icon name="chevronUp" />
        </button>
        <button type="button" onClick={() => onMove(cat, 1)} disabled={idx === siblings.length - 1}
          aria-label={`Move ${cat.name} down`} className="w-8 h-6 inline-flex items-center justify-center rounded text-gray-400 hover:text-gray-800 disabled:opacity-25">
          <Icon name="chevronDown" />
        </button>
      </div>
      <button type="button" onClick={() => onEdit(cat)} className="flex-1 min-w-0 text-left min-h-[44px]">
        <p className={`truncate ${sub ? 'text-sm font-medium text-gray-700' : 'font-semibold text-gray-900'}`}>{cat.name}</p>
        <p className="text-xs text-gray-400 mt-0.5 flex items-center gap-2">
          <span>{countOf(cat.id)} item{countOf(cat.id) !== 1 ? 's' : ''}</span>
          {cat.station && <span className="inline-flex items-center gap-1 text-indigo-600"><Icon name="flame" className="w-3 h-3" />{cat.station}</span>}
        </p>
      </button>
      <button type="button" onClick={() => onEdit(cat)} aria-label={`Edit ${cat.name}`}
        className="w-10 h-10 inline-flex items-center justify-center rounded-xl text-gray-400 hover:text-gray-700 hover:bg-gray-100">
        <Icon name="edit" />
      </button>
      <button type="button" onClick={() => onDelete(cat)} aria-label={`Delete ${cat.name}`}
        className="w-10 h-10 inline-flex items-center justify-center rounded-xl text-gray-400 hover:text-red-600 hover:bg-red-50">
        <Icon name="trash" />
      </button>
    </div>
  );

  return (
    <div className="mt-4 max-w-2xl">
      <div className="flex items-center justify-between gap-3 mb-3">
        <p className="text-sm text-gray-500">Customers see categories in this order. Use the arrows to rearrange.</p>
        <button type="button" onClick={onAdd} className="btn-primary min-h-[44px] inline-flex items-center gap-1.5 flex-shrink-0">
          <Icon name="plus" strokeWidth={2.4} /> Category
        </button>
      </div>
      {tops.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-gray-300 bg-white py-12 text-center text-sm text-gray-500">
          No categories yet. Create one like “Coffee” or “Breakfast”.
        </div>
      ) : (
        <div className="rounded-2xl border border-gray-200 bg-white divide-y divide-gray-100 overflow-hidden">
          {tops.map((cat, idx) => {
            const subs = categories.filter((c) => c.parent_id === cat.id);
            return (
              <div key={cat.id}>
                {row(cat, tops, idx, false)}
                {subs.map((s, i) => row(s, subs, i, true))}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ─── Sheet (bottom sheet on phones, centred dialog on larger screens) ─────

function Sheet({ title, subtitle, onClose, children, footer, wide = false }) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const esc = (e) => { if (e.key === 'Escape') closeRef.current(); };
    document.addEventListener('keydown', esc);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', esc); document.body.style.overflow = prev; };
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="absolute inset-0 bg-gray-900/50 backdrop-blur-[2px]" onClick={onClose} />
      <div className={`relative w-full ${wide ? 'sm:max-w-2xl' : 'sm:max-w-md'} max-h-[92dvh] sm:max-h-[88vh] flex flex-col bg-white rounded-t-3xl sm:rounded-2xl shadow-2xl animate-scale-in`}>
        <div className="sm:hidden pt-2 flex justify-center"><span className="w-10 h-1.5 rounded-full bg-gray-200" /></div>
        <div className="flex items-start justify-between gap-3 px-5 pt-3 sm:pt-4 pb-3 border-b border-gray-100">
          <div className="min-w-0">
            <h3 className="text-lg font-bold text-gray-900 truncate">{title}</h3>
            {subtitle && <p className="text-xs text-gray-500 mt-0.5">{subtitle}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close"
            className="w-10 h-10 -mr-2 inline-flex items-center justify-center rounded-xl text-gray-400 hover:text-gray-700 hover:bg-gray-100">
            <Icon name="x" className="w-5 h-5" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-4">{children}</div>
        {footer && (
          <div className="px-5 py-3 border-t border-gray-100 bg-white rounded-b-none sm:rounded-b-2xl pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:pb-3">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

function Collapsible({ title, hint, icon, badge, defaultOpen = false, children, testId }) {
  const [open, setOpen] = useState(defaultOpen);
  // Saved sizes / add-ons load after the sheet opens: reveal them when they arrive.
  useEffect(() => { if (defaultOpen) setOpen(true); }, [defaultOpen]);
  return (
    <div className="rounded-2xl border border-gray-200" data-testid={testId}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
        className="w-full flex items-center gap-3 px-4 py-3 text-left min-h-[52px]">
        <span className="w-8 h-8 rounded-lg bg-gray-100 text-gray-500 inline-flex items-center justify-center"><Icon name={icon} /></span>
        <span className="flex-1 min-w-0">
          <span className="block text-sm font-semibold text-gray-800">{title}</span>
          {hint && <span className="block text-xs text-gray-500 truncate">{hint}</span>}
        </span>
        {badge ? <span className="px-2 py-0.5 rounded-full bg-brand-50 text-brand-700 text-xs font-semibold">{badge}</span> : null}
        <Icon name="chevronDown" className={`w-4 h-4 text-gray-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && <div className="px-4 pb-4 pt-1 space-y-3">{children}</div>}
    </div>
  );
}

// ─── Item editor ──────────────────────────────────────────────

const ALLERGEN_TAGS = [
  { key: 'vegan', label: 'Vegan' },
  { key: 'gluten-free', label: 'Gluten-free' },
  { key: 'dairy-free', label: 'Dairy-free' },
  { key: 'egg-free', label: 'Egg-free' },
  { key: 'nuts', label: 'Contains nuts' },
  { key: 'spicy', label: 'Spicy' },
  { key: 'sugar-free', label: 'Sugar-free' },
];

function ItemEditor({ item, defaults = {}, categories: initialCategories, currency, onClose, onSaved, onDelete, onCategoryCreated }) {
  const isNew = !item;
  const [form, setForm] = useState({
    name: item?.name || '',
    description: item?.description || '',
    price: item ? String(Number(item.price)) : '',
    category_id: item?.category_id || defaults.category_id || '',
    image_url: item?.image_url || '',
    is_veg: item ? item.is_veg : null, // must be chosen for new items
    is_available: item?.is_available ?? true,
    track_stock: item?.track_stock ?? false,
    stock_quantity: item?.stock_quantity ?? '',
    tags: item?.tags || [],
    translations: item?.translations || {},
    short_code: item?.short_code || '',
  });
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const [errors, setErrors] = useState({});
  const [localCategories, setLocalCategories] = useState(initialCategories);
  const [newCatName, setNewCatName] = useState('');
  const [showNewCat, setShowNewCat] = useState(false);
  const [creatingCat, setCreatingCat] = useState(false);
  const [newSubName, setNewSubName] = useState('');
  const [showNewSub, setShowNewSub] = useState(false);
  const [creatingSub, setCreatingSub] = useState(false);
  const [saving, setSaving] = useState(false);
  const [configLoading, setConfigLoading] = useState(Boolean(item));
  const [allModifierGroups, setAllModifierGroups] = useState([]);
  const [attachedGroupIds, setAttachedGroupIds] = useState([]);
  const [variantRows, setVariantRows] = useState([]);
  const [showInlineGroup, setShowInlineGroup] = useState(false);
  const [inlineGroup, setInlineGroup] = useState({ name: '', selection_type: 'single', is_required: false });
  const [inlineGroupSaving, setInlineGroupSaving] = useState(false);
  const [inlineOptionRows, setInlineOptionRows] = useState([{ name: '', price: '0' }]);
  const topRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setConfigLoading(Boolean(item));
      try {
        const requests = [getModifierGroups()];
        if (item?.id) requests.push(getItemModifierGroups(item.id), getItemVariants(item.id));
        const [groupsRes, itemGroupsRes, variantsRes] = await Promise.all(requests);
        if (cancelled) return;
        setAllModifierGroups(groupsRes.data.groups || []);
        setAttachedGroupIds((itemGroupsRes?.data?.groups || []).map((g) => g.id));
        setVariantRows((variantsRes?.data?.variants || []).map((v) => ({ name: v.name || '', price: String(v.price ?? '') })));
      } catch {
        if (!cancelled) toast.error('Could not load sizes and add-ons for this item');
      } finally {
        if (!cancelled) setConfigLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [item?.id]);

  const toggleTag = (key) => set({ tags: form.tags.includes(key) ? form.tags.filter((t) => t !== key) : [...form.tags, key] });
  const toggleAttachedGroup = (groupId) =>
    setAttachedGroupIds((prev) => (prev.includes(groupId) ? prev.filter((id) => id !== groupId) : [...prev, groupId]));

  const handleInlineGroupSave = async () => {
    if (!inlineGroup.name.trim()) { toast.error('Give the group a name'); return; }
    setInlineGroupSaving(true);
    try {
      const { data } = await createModifierGroup({
        name: inlineGroup.name.trim(),
        selection_type: inlineGroup.selection_type,
        is_required: inlineGroup.is_required,
        min_selections: 0,
        max_selections: inlineGroup.selection_type === 'single' ? 1 : 10,
      });
      const newGroup = data.group;
      const validOptions = inlineOptionRows.filter((o) => o.name.trim());
      if (validOptions.length) {
        await Promise.all(validOptions.map((o) =>
          createModifierOption(newGroup.id, { name: o.name.trim(), price: parseFloat(o.price) || 0 })));
      }
      const refreshed = await getModifierGroups();
      setAllModifierGroups(refreshed.data.groups || []);
      setAttachedGroupIds((prev) => [...prev, newGroup.id]);
      setInlineGroup({ name: '', selection_type: 'single', is_required: false });
      setInlineOptionRows([{ name: '', price: '0' }]);
      setShowInlineGroup(false);
      toast.success(`"${newGroup.name}" created and added`);
    } catch (err) {
      toast.error(getApiError(err));
    } finally {
      setInlineGroupSaving(false);
    }
  };

  const updateVariantRow = (index, patch) =>
    setVariantRows((prev) => prev.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  const handleCreateCategory = async () => {
    if (!newCatName.trim()) return;
    setCreatingCat(true);
    try {
      const { data } = await createCategory({ name: newCatName.trim() });
      const created = data.category;
      setLocalCategories((prev) => [...prev, created]);
      set({ category_id: created.id });
      setErrors((e) => ({ ...e, category: null }));
      onCategoryCreated(created);
      setNewCatName('');
      setShowNewCat(false);
    } catch (err) {
      toast.error(getApiError(err));
    } finally {
      setCreatingCat(false);
    }
  };

  const handleCreateSubcategory = async (parentId) => {
    if (!newSubName.trim()) return;
    setCreatingSub(true);
    try {
      const { data } = await createCategory({ name: newSubName.trim(), parent_id: parentId });
      const created = data.category;
      setLocalCategories((prev) => [...prev, created]);
      set({ category_id: created.id });
      onCategoryCreated(created);
      setNewSubName('');
      setShowNewSub(false);
    } catch (err) {
      toast.error(getApiError(err));
    } finally {
      setCreatingSub(false);
    }
  };

  const validate = () => {
    const e = {};
    if (!form.name.trim()) e.name = 'Add a name';
    const p = parseFloat(form.price);
    if (form.price === '' || Number.isNaN(p) || p < 0) e.price = 'Add a price';
    if (form.is_veg === null) e.is_veg = 'Choose veg or non-veg';
    if (form.short_code.trim() && !/^[A-Za-z0-9]{1,10}$/.test(form.short_code.trim())) e.short_code = 'Short code: letters and numbers only, up to 10';
    if (!form.category_id) e.category = 'Pick a category';
    if (form.track_stock && form.stock_quantity !== '' && (Number.isNaN(parseInt(form.stock_quantity, 10)) || parseInt(form.stock_quantity, 10) < 0)) {
      e.stock = 'Stock must be 0 or more';
    }
    const badVariant = variantRows.some((row) =>
      (row.name.trim() || String(row.price).trim()) &&
      (!row.name.trim() || row.price === '' || Number.isNaN(parseFloat(row.price)) || parseFloat(row.price) < 0));
    if (badVariant) e.variants = 'Each size needs a name and a price';
    return e;
  };

  const handleSubmit = async (ev) => {
    ev?.preventDefault();
    if (saving) return;
    const e = validate();
    setErrors(e);
    if (Object.keys(e).length) {
      toast.error(Object.values(e)[0]);
      if (e.name || e.price || e.is_veg || e.category) topRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    setSaving(true);
    try {
      const payload = {
        ...form,
        name: form.name.trim(),
        description: form.description.trim(),
        price: Math.round(parseFloat(form.price) * 100) / 100,
        category_id: form.category_id || null,
        stock_quantity: form.track_stock && form.stock_quantity !== '' ? parseInt(form.stock_quantity, 10) : null,
        short_code: form.short_code.trim().toUpperCase(),
      };
      const { data } = item ? await updateMenuItem(item.id, payload) : await createMenuItem(payload);
      const savedItem = data.item;
      const cleanVariants = variantRows
        .map((row) => ({ name: row.name.trim(), price: parseFloat(row.price) }))
        .filter((row) => row.name && !Number.isNaN(row.price) && row.price >= 0);
      await Promise.all([
        saveItemVariants(savedItem.id, cleanVariants),
        setItemModifierGroups(savedItem.id, attachedGroupIds),
      ]);
      toast.success(item ? 'Changes saved' : `${savedItem.name} added to your menu`);
      onSaved(savedItem, isNew);
    } catch (err) {
      toast.error(getApiError(err));
    } finally {
      setSaving(false);
    }
  };

  // Category chips
  const topCats = localCategories.filter((c) => !c.parent_id);
  const selectedCat = localCategories.find((c) => c.id === form.category_id);
  const activeTopId = selectedCat?.parent_id || form.category_id || null;
  const subsOfActive = localCategories.filter((c) => c.parent_id === activeTopId);
  const chip = (on) => `px-3 min-h-[36px] rounded-full text-sm font-medium border transition-colors ${
    on ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-200 hover:border-gray-400'
  }`;
  const errText = (k) => errors[k] && <p className="text-xs font-medium text-red-600 mt-1.5" role="alert">{errors[k]}</p>;

  const variantCount = variantRows.filter((r) => r.name.trim()).length;
  const translationCount = Object.values(form.translations || {}).filter((t) => t && (t.name || t.description)).length;

  const footer = (
    <div className="flex items-center gap-2">
      {!isNew && (
        <button type="button" onClick={() => onDelete(item)} aria-label="Delete item"
          className="h-11 px-3 inline-flex items-center gap-1.5 rounded-xl text-sm font-semibold text-red-600 hover:bg-red-50">
          <Icon name="trash" /> <span className="hidden sm:inline">Delete</span>
        </button>
      )}
      <div className="flex-1" />
      <button type="button" onClick={onClose} className="btn-secondary min-h-[44px]">Cancel</button>
      <button type="submit" form="item-editor-form" disabled={saving} className="btn-primary min-h-[44px] min-w-[120px]">
        {saving ? 'Saving…' : isNew ? 'Add item' : 'Save changes'}
      </button>
    </div>
  );

  return (
    <Sheet title={isNew ? 'New item' : item.name} subtitle={isNew ? 'Name, price and type are all you need to start' : 'Changes show on your menu as soon as you save'}
      onClose={onClose} footer={footer} wide>
      <form id="item-editor-form" onSubmit={handleSubmit} className="space-y-5" noValidate>
        <div ref={topRef} className="grid grid-cols-1 sm:grid-cols-[150px_1fr] gap-4 items-start scroll-mt-4">
          <div className="[&_label]:sr-only">
            <ImageUpload value={form.image_url} onChange={(url) => set({ image_url: url })}
              uploadType="menu_item" label="Photo" aspectClass="aspect-[3/1] sm:aspect-square" />
          </div>
          <div className="space-y-3 min-w-0">
            <div>
              <label className="label" htmlFor="item-name">Name</label>
              <input id="item-name" className={`input ${errors.name ? 'border-red-400' : ''}`} value={form.name}
                placeholder="e.g. Spanish Latte" autoFocus={isNew} maxLength={120}
                onChange={(e) => { set({ name: e.target.value }); if (errors.name) setErrors((x) => ({ ...x, name: null })); }} />
              {errText('name')}
            </div>
            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label className="label" htmlFor="item-price">Price</label>
                <div className={`flex items-center input !p-0 overflow-hidden ${errors.price ? 'border-red-400' : ''}`}>
                  <span className="pl-3.5 pr-1 text-gray-400 text-sm">{currencySymbol(currency)}</span>
                  <input id="item-price" type="number" inputMode="decimal" min="0" step="any"
                    className="flex-1 min-w-0 py-2.5 pr-3 text-sm outline-none bg-transparent" placeholder="0"
                    value={form.price}
                    onChange={(e) => { set({ price: e.target.value }); if (errors.price) setErrors((x) => ({ ...x, price: null })); }} />
                </div>
                {errText('price')}
              </div>
              <div>
                <span className="label" id="item-type-label">Type</span>
                <div className={`grid grid-cols-2 p-1 rounded-xl bg-gray-100 ${errors.is_veg ? 'ring-2 ring-red-300' : ''}`}
                  role="radiogroup" aria-labelledby="item-type-label">
                  {[[true, 'Veg'], [false, 'Non-veg']].map(([v, label]) => (
                    <button key={label} type="button" role="radio" aria-checked={form.is_veg === v}
                      onClick={() => { set({ is_veg: v }); setErrors((x) => ({ ...x, is_veg: null })); }}
                      className={`min-h-[38px] rounded-lg text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors ${
                        form.is_veg === v ? 'bg-white shadow-sm text-gray-900' : 'text-gray-500 hover:text-gray-800'
                      }`}>
                      <VegMark veg={v} size={13} decorative /> {label}
                    </button>
                  ))}
                </div>
                {errText('is_veg')}
              </div>
            </div>
            <div>
              <label className="label" htmlFor="item-code">Short code <span className="font-normal text-gray-400">(optional)</span></label>
              <input id="item-code" className={`input w-36 font-mono uppercase ${errors.short_code ? 'border-red-400' : ''}`} maxLength={10}
                placeholder="e.g. 12 or CC" value={form.short_code}
                onChange={(e) => { set({ short_code: e.target.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase() }); if (errors.short_code) setErrors((x) => ({ ...x, short_code: null })); }} />
              <p className="text-xs text-gray-500 mt-1">Type it in the counter's order pad and press Enter to add this dish.</p>
              {errText('short_code')}
            </div>
          </div>
        </div>

        {/* Category */}
        <div>
          <span className="label">Category</span>
          <div className={`flex flex-wrap gap-2 ${errors.category ? 'p-2 -m-2 rounded-xl ring-2 ring-red-300' : ''}`}>
            {topCats.map((c) => (
              <button key={c.id} type="button" className={chip(activeTopId === c.id)}
                onClick={() => {
                  setShowNewSub(false); setNewSubName('');
                  set({ category_id: activeTopId === c.id && !selectedCat?.parent_id ? '' : c.id });
                  setErrors((x) => ({ ...x, category: null }));
                }}>
                {c.name}
              </button>
            ))}
            {showNewCat ? (
              <div className="flex items-center gap-1.5">
                <input autoFocus type="text" placeholder="New category" aria-label="New category name"
                  className="input !py-1.5 w-40" value={newCatName} maxLength={60}
                  onChange={(e) => setNewCatName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') { e.preventDefault(); handleCreateCategory(); }
                    if (e.key === 'Escape') { e.stopPropagation(); setShowNewCat(false); }
                  }} />
                <button type="button" onClick={handleCreateCategory} disabled={creatingCat || !newCatName.trim()}
                  className="h-9 px-3 rounded-lg bg-gray-900 text-white text-sm font-semibold disabled:opacity-40">
                  {creatingCat ? '…' : 'Add'}
                </button>
                <button type="button" onClick={() => setShowNewCat(false)} aria-label="Cancel"
                  className="w-9 h-9 inline-flex items-center justify-center rounded-lg text-gray-400 hover:bg-gray-100"><Icon name="x" /></button>
              </div>
            ) : (
              <button type="button" onClick={() => setShowNewCat(true)}
                className="px-3 min-h-[36px] rounded-full text-sm font-medium border border-dashed border-gray-300 text-gray-500 hover:border-brand-400 hover:text-brand-600 inline-flex items-center gap-1">
                <Icon name="plus" className="w-3.5 h-3.5" /> New
              </button>
            )}
          </div>
          {errText('category')}

          {activeTopId && (subsOfActive.length > 0 || showNewSub) && (
            <div className="mt-3 pl-3 border-l-2 border-gray-200">
              <p className="text-xs font-medium text-gray-500 mb-1.5">Sub-section <span className="text-gray-400 font-normal">(optional)</span></p>
              <div className="flex flex-wrap gap-1.5">
                {subsOfActive.map((sub) => (
                  <button key={sub.id} type="button"
                    onClick={() => set({ category_id: form.category_id === sub.id ? activeTopId : sub.id })}
                    className={`px-2.5 min-h-[32px] rounded-full text-xs font-medium border transition-colors ${
                      form.category_id === sub.id ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-600 border-gray-200 hover:border-gray-400'
                    }`}>
                    {sub.name}
                  </button>
                ))}
                {showNewSub && (
                  <div className="flex items-center gap-1.5">
                    <input autoFocus type="text" placeholder="Sub-section name" aria-label="New sub-section name"
                      className="input !py-1 text-xs w-36" value={newSubName} maxLength={60}
                      onChange={(e) => setNewSubName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') { e.preventDefault(); handleCreateSubcategory(activeTopId); }
                        if (e.key === 'Escape') { e.stopPropagation(); setShowNewSub(false); setNewSubName(''); }
                      }} />
                    <button type="button" onClick={() => handleCreateSubcategory(activeTopId)}
                      disabled={creatingSub || !newSubName.trim()}
                      className="h-8 px-2.5 rounded-lg bg-gray-900 text-white text-xs font-semibold disabled:opacity-40">
                      {creatingSub ? '…' : 'Add'}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
          {activeTopId && subsOfActive.length === 0 && !showNewSub && (
            <button type="button" onClick={() => setShowNewSub(true)}
              className="mt-2 text-xs font-medium text-gray-500 hover:text-brand-600">
              + Split into sub-sections (e.g. Hot / Cold)
            </button>
          )}
        </div>

        <div>
          <label className="label" htmlFor="item-desc">Description <span className="text-gray-400 font-normal">(optional)</span></label>
          <textarea id="item-desc" className="input resize-none" rows={2} maxLength={500}
            placeholder="What makes it good? Ingredients, portion, taste."
            value={form.description} onChange={(e) => set({ description: e.target.value })} />
        </div>

        <div className="flex items-center justify-between gap-3 rounded-2xl bg-gray-50 px-4 py-3">
          <div>
            <p className="text-sm font-semibold text-gray-800">Available to order</p>
            <p className="text-xs text-gray-500">Turn off when it&apos;s sold out. You can switch it back any time.</p>
          </div>
          <Switch checked={form.is_available} onChange={(v) => set({ is_available: v })} label="Available to order" />
        </div>

        <div className="space-y-2.5">
          <Collapsible title="Sizes & variants" icon="layers" testId="sec-variants"
            hint="Half / Full, Small / Large. Customers must pick one."
            badge={variantCount || null} defaultOpen={variantCount > 0}>
            {variantRows.map((row, index) => (
              <div key={index} className="grid grid-cols-[1fr_110px_auto] gap-2">
                <input type="text" className="input text-sm" placeholder="e.g. Large" aria-label={`Size ${index + 1} name`}
                  value={row.name} onChange={(e) => updateVariantRow(index, { name: e.target.value })} />
                <div className="flex items-center input !p-0 overflow-hidden">
                  <span className="pl-3 pr-0.5 text-gray-400 text-sm">{currencySymbol(currency)}</span>
                  <input type="number" min="0" step="any" inputMode="decimal" className="flex-1 min-w-0 py-2.5 pr-2 text-sm outline-none bg-transparent"
                    placeholder="Price" aria-label={`Size ${index + 1} price`}
                    value={row.price} onChange={(e) => updateVariantRow(index, { price: e.target.value })} />
                </div>
                <button type="button" onClick={() => setVariantRows((prev) => prev.filter((_, i) => i !== index))}
                  className="w-10 inline-flex items-center justify-center rounded-xl border border-gray-200 text-gray-400 hover:text-red-600 hover:bg-red-50" aria-label="Remove size">
                  <Icon name="x" />
                </button>
              </div>
            ))}
            {errText('variants')}
            <button type="button" onClick={() => setVariantRows((prev) => [...prev, { name: '', price: '' }])}
              className="text-sm font-semibold text-brand-600 hover:text-brand-700 inline-flex items-center gap-1 min-h-[36px]">
              <Icon name="plus" className="w-3.5 h-3.5" /> Add a size
            </button>
          </Collapsible>

          <Collapsible title="Add-ons & extras" icon="sliders" testId="sec-addons"
            hint="Extra shot, cheese, spice level. Category add-ons are included automatically."
            badge={attachedGroupIds.length || null} defaultOpen={attachedGroupIds.length > 0}>
            {configLoading && <p className="text-xs text-gray-400">Loading…</p>}
            <div className="flex flex-wrap gap-2">
              {allModifierGroups.map((group) => (
                <button key={group.id} type="button" onClick={() => toggleAttachedGroup(group.id)}
                  aria-pressed={attachedGroupIds.includes(group.id)}
                  className={`px-3 min-h-[34px] rounded-full border text-xs font-medium inline-flex items-center gap-1 transition-colors ${
                    attachedGroupIds.includes(group.id) ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-200 hover:border-gray-400'
                  }`}>
                  {attachedGroupIds.includes(group.id) && <Icon name="check" className="w-3.5 h-3.5" />}
                  {group.name}{group.is_required ? ' · required' : ''}
                </button>
              ))}
              {!showInlineGroup && (
                <button type="button" onClick={() => setShowInlineGroup(true)}
                  className="px-3 min-h-[34px] rounded-full border border-dashed border-gray-300 text-xs font-medium text-gray-500 hover:border-brand-400 hover:text-brand-600">
                  + New add-on group
                </button>
              )}
            </div>
            {showInlineGroup && (
              <div className="rounded-xl border border-gray-200 bg-gray-50 p-3 space-y-3">
                <input autoFocus type="text" placeholder="Group name, e.g. Milk choice"
                  aria-label="Add-on group name" className="input text-sm" value={inlineGroup.name}
                  onChange={(e) => setInlineGroup((g) => ({ ...g, name: e.target.value }))}
                  onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setShowInlineGroup(false); } }} />
                <div className="grid grid-cols-2 p-1 rounded-lg bg-white border border-gray-200 text-xs">
                  {[['single', 'Pick one'], ['multiple', 'Pick any']].map(([v, l]) => (
                    <button key={v} type="button" onClick={() => setInlineGroup((g) => ({ ...g, selection_type: v }))}
                      className={`min-h-[32px] rounded-md font-semibold ${inlineGroup.selection_type === v ? 'bg-gray-900 text-white' : 'text-gray-500'}`}>
                      {l}
                    </button>
                  ))}
                </div>
                <label className="flex items-center gap-2 text-xs text-gray-600 cursor-pointer">
                  <input type="checkbox" className="rounded" checked={inlineGroup.is_required}
                    onChange={(e) => setInlineGroup((g) => ({ ...g, is_required: e.target.checked }))} />
                  Customer must choose before adding to cart
                </label>
                <div className="space-y-1.5">
                  {inlineOptionRows.map((opt, idx) => (
                    <div key={idx} className="grid grid-cols-[1fr_90px_auto] gap-1.5">
                      <input type="text" placeholder={`Option ${idx + 1}`} aria-label={`Option ${idx + 1} name`} className="input text-xs py-1.5"
                        value={opt.name} onChange={(e) => setInlineOptionRows((rows) => rows.map((r, i) => (i === idx ? { ...r, name: e.target.value } : r)))} />
                      <input type="number" min="0" step="any" placeholder="+ price" aria-label={`Option ${idx + 1} extra price`} className="input text-xs py-1.5"
                        value={opt.price} onChange={(e) => setInlineOptionRows((rows) => rows.map((r, i) => (i === idx ? { ...r, price: e.target.value } : r)))} />
                      <button type="button" onClick={() => setInlineOptionRows((rows) => rows.filter((_, i) => i !== idx))}
                        className="w-9 inline-flex items-center justify-center rounded-lg border border-gray-200 text-gray-400 hover:text-red-500" aria-label="Remove option">
                        <Icon name="x" className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                  <button type="button" onClick={() => setInlineOptionRows((rows) => [...rows, { name: '', price: '0' }])}
                    className="text-xs font-semibold text-brand-600">+ Add option</button>
                </div>
                <div className="flex gap-2">
                  <button type="button" onClick={handleInlineGroupSave} disabled={inlineGroupSaving || !inlineGroup.name.trim()}
                    className="flex-1 min-h-[40px] rounded-xl bg-gray-900 text-white text-sm font-semibold disabled:opacity-40">
                    {inlineGroupSaving ? 'Saving…' : 'Create & add'}
                  </button>
                  <button type="button" className="px-4 min-h-[40px] rounded-xl border border-gray-200 text-sm text-gray-600 bg-white"
                    onClick={() => { setShowInlineGroup(false); setInlineGroup({ name: '', selection_type: 'single', is_required: false }); setInlineOptionRows([{ name: '', price: '0' }]); }}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </Collapsible>

          <Collapsible title="Stock" icon="box" testId="sec-stock"
            hint={form.track_stock ? 'Hides itself automatically at zero' : 'Off: always available until you switch it off'}
            badge={form.track_stock ? (form.stock_quantity === '' ? 'On' : `${form.stock_quantity} left`) : null}
            defaultOpen={form.track_stock}>
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <span className="text-sm text-gray-700">Count stock for this item</span>
              <Switch checked={form.track_stock} label="Track stock"
                onChange={(v) => set({ track_stock: v, stock_quantity: v ? form.stock_quantity : '' })} />
            </label>
            {form.track_stock && (
              <div>
                <label className="label text-xs" htmlFor="item-stock">How many do you have right now?</label>
                <input id="item-stock" type="number" min="0" inputMode="numeric" className="input max-w-[160px]" placeholder="e.g. 20"
                  value={form.stock_quantity} onChange={(e) => set({ stock_quantity: e.target.value })} />
                {errText('stock')}
              </div>
            )}
          </Collapsible>

          <Collapsible title="Dietary tags" icon="tag" testId="sec-tags"
            hint="Helps guests with allergies decide quickly" badge={form.tags.length || null} defaultOpen={form.tags.length > 0}>
            <div className="flex flex-wrap gap-2">
              {ALLERGEN_TAGS.map(({ key, label }) => (
                <button key={key} type="button" onClick={() => toggleTag(key)} aria-pressed={form.tags.includes(key)}
                  className={`px-3 min-h-[34px] rounded-full text-xs font-medium border inline-flex items-center gap-1 transition-colors ${
                    form.tags.includes(key) ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-200 hover:border-gray-400'
                  }`}>
                  {form.tags.includes(key) && <Icon name="check" className="w-3.5 h-3.5" />}
                  {label}
                </button>
              ))}
            </div>
          </Collapsible>

          <Collapsible title="Other languages" icon="globe" testId="sec-lang"
            hint="Hindi and Marathi names for guests who prefer them" badge={translationCount || null}>
            <TranslationFields idPrefix="item-tr" value={form.translations}
              onChange={(translations) => set({ translations })} />
          </Collapsible>
        </div>
      </form>
    </Sheet>
  );
}

// ─── Category editor ──────────────────────────────────────────

function CategoryModal({ category, categories = [], onClose, onSaved, onDelete }) {
  const [name, setName] = useState(category?.name || '');
  const [parentId, setParentId] = useState(category?.parent_id || null);
  const [station, setStation] = useState(category?.station || '');
  const [translations, setTranslations] = useState(category?.translations || {});
  const knownStations = [...new Set(categories.map((c) => c.station).filter(Boolean))];
  const [saving, setSaving] = useState(false);
  const [configLoading, setConfigLoading] = useState(Boolean(category));
  const [allModifierGroups, setAllModifierGroups] = useState([]);
  const [attachedGroupIds, setAttachedGroupIds] = useState([]);
  // Only top-level categories can be parents; a category that already has
  // subs can't become a sub itself.
  const hasSubs = category && categories.some((c) => c.parent_id === category.id);
  const parentOptions = categories.filter((c) => !c.parent_id && c.id !== category?.id);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setConfigLoading(Boolean(category));
      try {
        const requests = [getModifierGroups()];
        if (category?.id) requests.push(getCategoryModifierGroups(category.id));
        const [groupsRes, categoryGroupsRes] = await Promise.all(requests);
        if (cancelled) return;
        setAllModifierGroups(groupsRes.data.groups || []);
        setAttachedGroupIds((categoryGroupsRes?.data?.groups || []).map((g) => g.id));
      } catch {
        if (!cancelled) toast.error('Could not load add-ons for this category');
      } finally {
        if (!cancelled) setConfigLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [category?.id]);

  const toggleAttachedGroup = (groupId) =>
    setAttachedGroupIds((prev) => (prev.includes(groupId) ? prev.filter((id) => id !== groupId) : [...prev, groupId]));

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (saving) return;
    if (!name.trim()) { toast.error('Give the category a name'); return; }
    setSaving(true);
    try {
      const body = { name: name.trim(), parent_id: parentId, station, translations };
      const { data } = category ? await updateCategory(category.id, body) : await createCategory(body);
      await setCategoryModifierGroups(data.category.id, attachedGroupIds);
      toast.success(category ? 'Category saved' : 'Category added');
      onSaved(data.category);
    } catch (err) {
      toast.error(getApiError(err));
    } finally {
      setSaving(false);
    }
  };

  const chip = (on) => `px-3 min-h-[34px] rounded-full border text-xs font-medium transition-colors ${
    on ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-200 hover:border-gray-400'
  }`;

  const footer = (
    <div className="flex items-center gap-2">
      {onDelete && (
        <button type="button" onClick={onDelete} className="h-11 px-3 inline-flex items-center gap-1.5 rounded-xl text-sm font-semibold text-red-600 hover:bg-red-50">
          <Icon name="trash" /> <span className="hidden sm:inline">Delete</span>
        </button>
      )}
      <div className="flex-1" />
      <button type="button" onClick={onClose} className="btn-secondary min-h-[44px]">Cancel</button>
      <button type="submit" form="category-form" disabled={saving} className="btn-primary min-h-[44px]">{saving ? 'Saving…' : 'Save'}</button>
    </div>
  );

  return (
    <Sheet title={category ? 'Edit category' : 'New category'} onClose={onClose} footer={footer}>
      <form id="category-form" onSubmit={handleSubmit} className="space-y-5">
        <div>
          <label className="label" htmlFor="category-name">Name</label>
          <input id="category-name" className="input" value={name} onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Coffee, Breakfast, Desserts" autoFocus maxLength={60} />
        </div>
        {parentOptions.length > 0 && !hasSubs && (
          <div>
            <span className="label">Sits inside <span className="text-gray-400 font-normal">(optional)</span></span>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => setParentId(null)} className={chip(parentId === null)}>Nothing (main category)</button>
              {parentOptions.map((c) => (
                <button key={c.id} type="button" onClick={() => setParentId(parentId === c.id ? null : c.id)} className={chip(parentId === c.id)}>
                  {c.name}
                </button>
              ))}
            </div>
          </div>
        )}
        <div>
          <label className="label" htmlFor="category-station">Kitchen station <span className="text-gray-400 font-normal">(optional)</span></label>
          <input id="category-station" className="input" list="known-stations" maxLength={40}
            value={station} onChange={(e) => setStation(e.target.value)} placeholder="Main kitchen" />
          <datalist id="known-stations">{knownStations.map((st) => <option key={st} value={st} />)}</datalist>
          <p className="text-xs text-gray-500 mt-1.5">
            e.g. Bar or Tandoor. Orders from this category appear on that station&apos;s kitchen screen.
            {parentId ? ' Leave blank to follow the parent category.' : ' Leave blank for the main kitchen.'}
          </p>
        </div>
        <div>
          <div className="flex items-center justify-between">
            <span className="label">Add-ons for every item here</span>
            {configLoading && <span className="text-xs text-gray-400">Loading…</span>}
          </div>
          {allModifierGroups.length === 0 ? (
            <p className="text-xs text-gray-500">No add-on groups yet. <Link to="/owner/modifiers" className="text-brand-600 font-medium">Create one</Link>.</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {allModifierGroups.map((group) => (
                <button key={group.id} type="button" onClick={() => toggleAttachedGroup(group.id)} className={chip(attachedGroupIds.includes(group.id))}
                  aria-pressed={attachedGroupIds.includes(group.id)}>
                  {group.name}{group.is_required ? ' · required' : ''}
                </button>
              ))}
            </div>
          )}
        </div>
        <Collapsible title="Other languages" icon="globe" hint="Hindi and Marathi names">
          <TranslationFields idPrefix="cat-tr" value={translations} onChange={setTranslations} withDescription={false} />
        </Collapsible>
      </form>
    </Sheet>
  );
}

// ─── Restock ──────────────────────────────────────────────────

function RestockModal({ item, onClose, onSave }) {
  const [qty, setQty] = useState(item.stock_quantity > 0 ? String(item.stock_quantity) : '');
  const [saving, setSaving] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    const n = parseInt(qty, 10);
    if (Number.isNaN(n) || n < 0) { toast.error('Enter a valid quantity'); return; }
    setSaving(true);
    await onSave(n);
    setSaving(false);
  };
  const out = isOutOfStock(item);
  return (
    <Sheet title={`Restock ${item.name}`} onClose={onClose}
      footer={(
        <div className="flex gap-2 justify-end">
          <button type="button" onClick={onClose} className="btn-secondary min-h-[44px]">Cancel</button>
          <button type="submit" form="restock-form" disabled={saving} className="btn-primary min-h-[44px]">{saving ? 'Saving…' : 'Update stock'}</button>
        </div>
      )}>
      <form id="restock-form" onSubmit={submit} className="space-y-4">
        <div className={`rounded-xl px-3.5 py-2.5 text-sm ${out ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-900'}`}>
          {out ? 'Out of stock. Customers can’t see this item right now.' : `Only ${item.stock_quantity} left.`}
        </div>
        <div>
          <label className="label" htmlFor="restock-qty">How many do you have now?</label>
          <input id="restock-qty" type="number" min="0" inputMode="numeric" className="input text-lg font-semibold" autoFocus
            placeholder="e.g. 50" value={qty} onChange={(e) => setQty(e.target.value)} />
          <div className="mt-2 flex gap-2">
            {[10, 20, 50].map((n) => (
              <button key={n} type="button" onClick={() => setQty(String(n))}
                className="px-3 min-h-[34px] rounded-full border border-gray-200 text-sm text-gray-700 hover:border-gray-400">{n}</button>
            ))}
          </div>
          <p className="text-xs text-gray-500 mt-2">Anything above 0 puts the item back on the menu.</p>
        </div>
      </form>
    </Sheet>
  );
}

// ─── Bulk price ───────────────────────────────────────────────

function PriceBumpModal({ categories, currency, onClose, onApply }) {
  const [categoryId, setCategoryId] = useState('__all__');
  const [percent, setPercent] = useState('');
  const [applying, setApplying] = useState(false);
  const p = parseFloat(percent);
  const valid = !Number.isNaN(p) && p !== 0 && p >= -90 && p <= 500;
  const submit = async (e) => {
    e.preventDefault();
    if (!valid) { toast.error('Enter a percentage between -90 and 500'); return; }
    setApplying(true);
    await onApply({ categoryId, percent: p });
    setApplying(false);
  };
  return (
    <Sheet title="Change prices in bulk" onClose={onClose}
      footer={(
        <div className="flex gap-2 justify-end">
          <button type="button" onClick={onClose} className="btn-secondary min-h-[44px]">Cancel</button>
          <button type="submit" form="bump-form" disabled={applying || !valid} className="btn-primary min-h-[44px]">{applying ? 'Updating…' : 'Apply'}</button>
        </div>
      )}>
      <form id="bump-form" onSubmit={submit} className="space-y-4">
        <div>
          <label className="label" htmlFor="bump-cat">Which items</label>
          <select id="bump-cat" className="input min-h-[44px]" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="__all__">Every item</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            <option value="__none__">Uncategorized items</option>
          </select>
        </div>
        <div>
          <label className="label" htmlFor="bump-pct">Change by</label>
          <div className="flex items-center input !p-0 overflow-hidden max-w-[200px]">
            <input id="bump-pct" type="number" step="0.1" inputMode="decimal" className="flex-1 min-w-0 py-2.5 pl-3.5 text-sm outline-none bg-transparent"
              autoFocus placeholder="10" value={percent} onChange={(e) => setPercent(e.target.value)} />
            <span className="pr-3.5 text-gray-400 text-sm">%</span>
          </div>
          <div className="mt-2 flex gap-2 flex-wrap">
            {[5, 10, -5].map((n) => (
              <button key={n} type="button" onClick={() => setPercent(String(n))}
                className="px-3 min-h-[34px] rounded-full border border-gray-200 text-sm text-gray-700 hover:border-gray-400">{n > 0 ? `+${n}` : n}%</button>
            ))}
          </div>
          {valid && (
            <p className="text-sm mt-3 text-gray-700">
              Example: {money(100, currency)} becomes <b>{money(Math.round(100 * (1 + p / 100) * 100) / 100, currency)}</b>
            </p>
          )}
          <p className="text-xs text-gray-500 mt-2">This can&apos;t be undone in one step. To go back, apply the opposite change or edit items one by one.</p>
        </div>
      </form>
    </Sheet>
  );
}

// ─── CSV import ───────────────────────────────────────────────
// Parse in the browser, preview, then import all-or-nothing on the server
// (which lists every row to fix). Same name + category updates the item.
const [SHEET_HEAD, ...SHEET_ROWS] = parseCsvRows(MENU_CSV_TEMPLATE);

// What the sheet must look like: the template drawn as a spreadsheet, then one rule per column
function SheetFormat() {
  const edge = 'bg-gray-100 text-gray-400 font-normal text-center px-2 py-1 border border-gray-200';
  return (
    <section data-testid="sheet-format" className="space-y-3">
      <p className="text-sm font-semibold text-gray-800">Your sheet should look like this</p>
      <div className="overflow-x-auto rounded-xl border border-gray-200" tabIndex={0} role="group" aria-label="Example sheet, scrolls sideways">
        <table className="min-w-full text-xs whitespace-nowrap border-collapse">
          <thead>
            <tr aria-hidden="true"><th className={edge} />{SHEET_HEAD.map((h, i) => <th key={h} className={edge}>{String.fromCharCode(65 + i)}</th>)}</tr>
          </thead>
          <tbody>
            <tr className="bg-brand-50">
              <td className={edge} aria-hidden="true">1</td>
              {SHEET_HEAD.map((h) => <th key={h} scope="col" className="px-2 py-1.5 border border-gray-200 text-left font-bold text-gray-900">{h}</th>)}
            </tr>
            {SHEET_ROWS.map((r, n) => (
              <tr key={r[0]}>
                <td className={edge} aria-hidden="true">{n + 2}</td>
                {SHEET_HEAD.map((h, i) => <td key={h} className="px-2 py-1.5 border border-gray-200 text-gray-700">{r[i]}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="text-xs text-gray-600 space-y-1.5">
        {MENU_CSV_COLUMNS.map((c) => (
          <div key={c.key} className="sm:flex sm:gap-3">
            <dt className="sm:w-44 flex-shrink-0 font-semibold text-gray-900">
              {c.key} <span className={`font-normal ${c.required ? 'text-red-600' : 'text-gray-500'}`}>{c.required ? 'must fill' : 'optional'}</span>
            </dt>
            <dd>{c.help}</dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-gray-600">
        Keep row 1 as it is and put one dish in each row, up to 500 dishes. A dish with the same name in the same category is updated, not added twice.
      </p>
    </section>
  );
}

function CsvImportModal({ onClose, onImported }) {
  const [file, setFile] = useState(null);
  const [records, setRecords] = useState([]);
  const [missing, setMissing] = useState([]);
  const [errors, setErrors] = useState([]);
  const [importing, setImporting] = useState(false);

  const downloadTemplate = () => {
    const blob = new Blob(['﻿' + MENU_CSV_TEMPLATE], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'dineverse-menu-template.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const onFile = async (f) => {
    setFile(f); setErrors([]);
    if (!f) { setRecords([]); return; }
    const { headers, records: rows } = parseCsv(await f.text());
    setMissing(['name', 'price'].filter((h) => !headers.includes(h)));
    setRecords(rows);
  };

  const doImport = async () => {
    setImporting(true); setErrors([]);
    try {
      const { data } = await importMenuCsv(records);
      toast.success(`${data.created} added, ${data.updated} updated${data.categories_created ? `, ${data.categories_created} new categories` : ''}`);
      onImported();
    } catch (err) {
      setErrors(err?.response?.data?.errors || [{ row: '-', message: getApiError(err) }]);
    } finally {
      setImporting(false);
    }
  };

  return (
    <Sheet title="Import menu from CSV" onClose={onClose} wide
      footer={(
        <div className="flex gap-2 justify-end">
          <button type="button" onClick={onClose} className="btn-secondary min-h-[44px]">Cancel</button>
          <button type="button" onClick={doImport} disabled={!records.length || missing.length > 0 || importing}
            className="btn-primary min-h-[44px]">
            {importing ? 'Importing…' : `Import ${records.length || ''} item${records.length === 1 ? '' : 's'}`}
          </button>
        </div>
      )}>
      <div className="space-y-4">
        {(!records.length || missing.length > 0) && <SheetFormat />}
        <ol className="space-y-3 text-sm text-gray-700">
          <li className="flex gap-3">
            <span className="w-6 h-6 rounded-full bg-gray-900 text-white text-xs font-bold inline-flex items-center justify-center flex-shrink-0">1</span>
            <div>
              Download the template. Replace the example dishes with yours in Excel or Google Sheets.
              <button type="button" onClick={downloadTemplate} className="mt-1.5 flex items-center gap-1.5 text-sm font-semibold text-brand-600 min-h-[36px]">
                <Icon name="download" /> Download template
              </button>
            </div>
          </li>
          <li className="flex gap-3">
            <span className="w-6 h-6 rounded-full bg-gray-900 text-white text-xs font-bold inline-flex items-center justify-center flex-shrink-0">2</span>
            <div className="flex-1 min-w-0">
              Save it as CSV and choose the file. In Excel, pick <b>CSV UTF-8</b>. In Google Sheets, use File, Download, CSV.
              <label htmlFor="csv-file" className="mt-2 flex items-center justify-center gap-2 rounded-xl border-2 border-dashed border-gray-300 hover:border-brand-400 px-4 py-5 cursor-pointer text-gray-500">
                <Icon name="upload" className="w-5 h-5" />
                <span className="truncate">{file ? file.name : 'Choose CSV file'}</span>
              </label>
              <input id="csv-file" type="file" accept=".csv,text/csv" className="sr-only"
                onChange={(e) => onFile(e.target.files?.[0] || null)} />
            </div>
          </li>
        </ol>
        {file && missing.length > 0 && (
          <p className="text-sm text-red-600" role="alert">Missing required column{missing.length > 1 ? 's' : ''}: {missing.join(', ')}</p>
        )}
        {records.length > 0 && missing.length === 0 && (
          <div>
            <p className="text-sm font-semibold text-gray-700 mb-1.5">{records.length} row{records.length > 1 ? 's' : ''} found. First {Math.min(5, records.length)}:</p>
            <div className="overflow-x-auto border border-gray-200 rounded-xl">
              <table className="min-w-full text-xs">
                <thead className="bg-gray-50 text-gray-500">
                  <tr>{['name', 'price', 'category', 'veg'].map((h) => <th key={h} className="px-2 py-1.5 text-left font-semibold">{h}</th>)}</tr>
                </thead>
                <tbody>
                  {records.slice(0, 5).map((r, i) => (
                    <tr key={i} className="border-t border-gray-100">
                      <td className="px-2 py-1.5">{r.name}</td><td className="px-2 py-1.5">{r.price}</td>
                      <td className="px-2 py-1.5">{r.category}</td><td className="px-2 py-1.5">{r.is_veg || 'veg'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
        {errors.length > 0 && (
          <div className="rounded-xl border border-red-200 bg-red-50 p-3 max-h-40 overflow-y-auto" role="alert">
            <p className="text-sm font-semibold text-red-700 mb-1">Nothing was imported. Fix these rows:</p>
            <ul className="text-xs text-red-700 space-y-0.5">
              {errors.map((e, i) => <li key={i}>Row {e.row}: {e.message}</li>)}
            </ul>
          </div>
        )}
      </div>
    </Sheet>
  );
}
