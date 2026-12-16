import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/AuthContext';
import { getCafeMenu, updateMenuStyle } from '../../services/api';
import { getApiError } from '../../utils/apiError';
import { fmtCurrency } from '../../utils/formatters';
import { MENU_PRESETS, MENU_LAYOUTS, resolveMenuStyle, fontsHref, onColor } from '../../menuStyles/presets';
import { ensureFontStylesheet } from '../../menuStyles/useMenuStyle';
import { ITEM_VIEWS, ItemsBlock } from '../../components/menu/MenuItemViews';
import { Check } from 'lucide-react';
import { appUrl } from '../../utils/appOrigins';

// Shown when the café has no dishes yet (no photos: the CSP only allows
// images from the café's own bucket)
const SAMPLE_MENU = [
  { id: 's1', name: 'Coffee', items: [
    { id: 'i1', name: 'Cappuccino', price: 180, is_veg: true, tags: ['bestseller'], description: 'Double shot, velvety milk, a little cocoa on top.' },
    { id: 'i2', name: 'Hazelnut Cold Brew', price: 220, is_veg: true, description: 'Steeped for 18 hours, served over ice.' },
    { id: 'i3', name: 'Spanish Latte', price: 210, is_veg: true, description: 'Condensed milk and espresso.' },
  ] },
  { id: 's2', name: 'All-day plates', items: [
    { id: 'i4', name: 'Avocado Sourdough Toast', price: 320, is_veg: true, description: 'Smashed avocado, chilli flakes, microgreens.' },
    { id: 'i5', name: 'Chicken Pesto Panini', price: 340, is_veg: false, description: 'Basil pesto, mozzarella, sun-dried tomato.' },
  ] },
];

const ACCENT_SWATCHES = ['#ea580c', '#c0532b', '#8a3b12', '#c9a66b', '#d9627e', '#4f6f52', '#2f5d8a', '#6d4aa8', '#0a0a0a'];

const allItems = (cat) => [...(cat.items || []), ...(cat.subcategories || []).flatMap((s) => s.items || [])];

/* ── The customer menu in miniature, driven by the same tokens ────── */
function MenuPreview({ style, cafe, menu }) {
  const [qty, setQty] = useState({});
  const { preset, layout, vars } = style;
  const Item = ITEM_VIEWS[layout];
  const c = (n) => fmtCurrency(n, cafe?.currency || 'INR').replace(/[.,]00$/, '');
  const count = Object.values(qty).reduce((a, b) => a + b, 0);
  const total = menu.flatMap(allItems).reduce((sum, i) => sum + (qty[i.id] || 0) * Number(i.price), 0);
  const bump = (id, d) => setQty((q) => ({ ...q, [id]: Math.max(0, (q[id] || 0) + d) }));

  return (
    <div className="menu-theme relative h-full overflow-y-auto no-scrollbar" style={vars}>
      {preset.header === 'hero' ? (
        <div className="text-center px-4 pb-1">
          {cafe?.cover_image_url
            ? <div className="h-28 -mx-4 bg-cover bg-center" style={{ backgroundImage: `linear-gradient(to bottom, rgba(0,0,0,0) 40%, var(--m-bg)), url(${cafe.cover_image_url})` }} />
            : <div className="h-10" />}
          <div className={`${cafe?.cover_image_url ? '-mt-8' : ''} flex justify-center`}>
            {cafe?.logo_url
              ? <img src={cafe.logo_url} alt="" className="w-14 h-14 rounded-full object-cover" style={{ boxShadow: '0 0 0 3px var(--m-bg)' }} />
              : <span className="w-14 h-14 rounded-full m-display m-accent text-2xl flex items-center justify-center" style={{ background: 'color-mix(in srgb, var(--m-accent) 12%, var(--m-surface))' }}>{cafe?.name?.charAt(0) || 'C'}</span>}
          </div>
          <p className="m-display text-[24px] leading-tight mt-2 m-text">{cafe?.name || 'Your Café'}</p>
          <p className="text-[10px] m-muted mt-1">{cafe?.city || 'Open · 8 AM – 11 PM'}</p>
        </div>
      ) : (
        <div>
          <div className="h-20" style={cafe?.cover_image_url
            ? { backgroundImage: `url(${cafe.cover_image_url})`, backgroundSize: 'cover', backgroundPosition: 'center' }
            : { background: 'linear-gradient(135deg, color-mix(in srgb, var(--m-accent) 55%, #fff), var(--m-accent))' }} />
          <div className="-mt-8 mx-2.5 m-surface m-radius m-shadow p-3 flex items-center gap-2.5">
            <span className="w-10 h-10 m-radius-sm m-display m-accent flex items-center justify-center" style={{ background: 'color-mix(in srgb, var(--m-accent) 12%, var(--m-surface))' }}>{cafe?.name?.charAt(0) || 'C'}</span>
            <div className="min-w-0">
              <p className="m-display text-base leading-tight truncate m-text">{cafe?.name || 'Your Café'}</p>
              <p className="text-[10px] m-muted">● Open · Table 4</p>
            </div>
          </div>
        </div>
      )}

      <div className="flex gap-4 px-4 mt-3 pb-1.5 border-b m-line overflow-hidden whitespace-nowrap">
        {menu.slice(0, 4).map((cat, i) => (
          preset.tabs === 'underline'
            ? <span key={cat.id} className={`text-[11px] pb-1 border-b-2 ${i === 0 ? 'm-text font-semibold' : 'm-muted border-transparent'}`} style={i === 0 ? { borderColor: 'var(--m-accent)' } : undefined}>{cat.name}</span>
            : <span key={cat.id} className={`text-[11px] font-semibold px-2.5 py-1 rounded-full ${i === 0 ? 'm-ink' : 'm-chip border'}`}>{cat.name}</span>
        ))}
      </div>

      <div className="pb-24 [&_h4]:!text-[15px]">
        {menu.slice(0, 2).map((cat) => (
          <section key={cat.id}>
            {layout === 'card'
              ? <h2 className="m-ornament px-5 pt-5 pb-1"><span className="m-section-title text-[17px] m-text">{cat.name}</span></h2>
              : <h2 className="px-4 pt-4 pb-2 m-section-title text-[17px] m-text">{cat.name}</h2>}
            <ItemsBlock layout={layout}>
              {allItems(cat).slice(0, layout === 'grid' ? 4 : 3).map((item) => (
                <Item key={item.id} item={item} qty={qty[item.id] || 0} fetching={false} c={c}
                  onAdd={() => bump(item.id, 1)} onUpdateQty={(n) => setQty((q) => ({ ...q, [item.id]: Math.max(0, n) }))} onOpen={() => {}} />
              ))}
            </ItemsBlock>
          </section>
        ))}
      </div>

      {count > 0 && (
        <div className="sticky bottom-3 mx-3 m-cart m-radius px-3 py-2.5 flex items-center justify-between text-xs font-bold shadow-xl">
          <span>{count} item{count !== 1 ? 's' : ''} · {c(total)}</span><span>View cart ›</span>
        </div>
      )}
    </div>
  );
}

function PhoneFrame({ children, fill = false }) {
  return (
    <div className={`${fill ? 'h-full w-full' : 'mx-auto w-full max-w-[340px] aspect-[9/18.5]'} rounded-[42px] bg-gray-900 p-2.5 shadow-2xl`}>
      <div className="relative h-full w-full overflow-hidden rounded-[34px] bg-white">
        <div className="absolute top-2 left-1/2 -translate-x-1/2 z-10 h-5 w-24 rounded-full bg-gray-900" aria-hidden="true" />
        {children}
      </div>
    </div>
  );
}

/* ── A preset as a small swatch card ─────────────────────────────── */
function PresetCard({ id, preset, selected, onSelect }) {
  const t = preset.tokens;
  return (
    <button type="button" onClick={() => onSelect(id)} aria-pressed={selected}
      className={`group text-left rounded-2xl border-2 p-1.5 transition-all ${selected ? 'border-gray-900 shadow-md' : 'border-transparent hover:border-gray-200'}`}>
      <div className="rounded-xl overflow-hidden border border-black/5" style={{ background: t.bg, color: t.text, fontFamily: t.fontBody }}>
        <div className="px-3 pt-3 pb-2">
          <p style={{ fontFamily: t.fontDisplay, fontWeight: t.displayWeight, fontStyle: t.displayStyle, letterSpacing: t.displayTracking }}
            className="text-[22px] leading-none">Aa</p>
          <div className="mt-2.5 space-y-1.5">
            {[['Cappuccino', '180'], ['Cold brew', '220']].map(([n, p]) => (
              <div key={n} className="flex items-baseline text-[10px]">
                <span style={{ fontFamily: t.fontDisplay, fontStyle: t.displayStyle }}>{n}</span>
                <span className="flex-1 mx-1 border-b border-dotted opacity-40" style={{ borderColor: t.muted }} />
                <span className="font-semibold">₹{p}</span>
              </div>
            ))}
          </div>
        </div>
        <div className="h-1.5" style={{ background: t.accent }} />
      </div>
      <div className="px-1 pt-2 pb-1">
        <p className="text-sm font-semibold text-gray-900 flex items-center gap-1.5">
          {preset.name}
          {selected && <span className="text-[10px] font-bold text-white bg-gray-900 px-1.5 py-0.5 rounded-full">Selected</span>}
        </p>
        <p className="text-[11px] text-gray-500 leading-snug mt-0.5">{preset.vibe}</p>
      </div>
    </button>
  );
}

const LAYOUT_ICONS = {
  list: <svg viewBox="0 0 24 24" className="w-6 h-6" fill="none" stroke="currentColor" strokeWidth={1.75}><path d="M3 6h10M3 10h7M3 15h10M3 19h7" strokeLinecap="round" /><rect x="15" y="4" width="6" height="7" rx="1.5" /><rect x="15" y="13" width="6" height="7" rx="1.5" /></svg>,
  grid: <svg viewBox="0 0 24 24" className="w-6 h-6" fill="none" stroke="currentColor" strokeWidth={1.75}><rect x="3" y="3" width="8" height="8" rx="1.5" /><rect x="13" y="3" width="8" height="8" rx="1.5" /><rect x="3" y="13" width="8" height="8" rx="1.5" /><rect x="13" y="13" width="8" height="8" rx="1.5" /></svg>,
  card: <svg viewBox="0 0 24 24" className="w-6 h-6" fill="none" stroke="currentColor" strokeWidth={1.75}><path d="M8 4h8M4 9h9M17 9h3M4 14h9M17 14h3M4 19h9M17 19h3" strokeLinecap="round" /><path d="M13.5 9h2M13.5 14h2M13.5 19h2" strokeDasharray="0.5 1.5" strokeLinecap="round" /></svg>,
};

export default function MenuDesignPage() {
  const { cafe, updateCafe } = useAuth();
  const saved = cafe?.menu_style || {};
  const [presetId, setPresetId] = useState(MENU_PRESETS[saved.preset] ? saved.preset : 'classic');
  const [layout, setLayout] = useState(saved.layout || null);     // null = the style's own layout
  const [accent, setAccent] = useState(saved.accent || '');       // '' = the style's own accent
  const [menu, setMenu] = useState(SAMPLE_MENU);
  const [saving, setSaving] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);

  // Every style's fonts, so the swatch cards render in their real type
  useEffect(() => { Object.values(MENU_PRESETS).forEach((p) => ensureFontStylesheet(fontsHref(p))); }, []);

  // Preview with the café's real dishes when there are some
  useEffect(() => {
    if (!cafe?.slug) return;
    getCafeMenu(cafe.slug).then((res) => {
      const cats = (res.data.menu || [])
        .map((cat) => ({ ...cat, items: allItems(cat).filter((i) => i.is_available), subcategories: [] }))
        .filter((cat) => cat.items.length > 0);
      if (cats.length) setMenu(cats);
    }).catch(() => {});
  }, [cafe?.slug]);

  const preset = MENU_PRESETS[presetId];
  const effectiveLayout = layout || preset.layout;
  const draft = { preset: presetId, layout: effectiveLayout, ...(accent ? { accent } : {}) };
  const style = useMemo(() => resolveMenuStyle(draft), [presetId, effectiveLayout, accent]); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = JSON.stringify(draft) !== JSON.stringify(resolvedSaved(saved));

  const pickPreset = (id) => { setPresetId(id); setLayout(null); setAccent(''); };

  const save = async () => {
    setSaving(true);
    try {
      const { data } = await updateMenuStyle({ preset: presetId, layout: effectiveLayout, accent: accent || null });
      updateCafe({ menu_style: data.menu_style });
      toast.success('Menu design saved — customers see it now');
    } catch (err) {
      toast.error(getApiError(err));
    } finally {
      setSaving(false);
    }
  };

  const screen = <MenuPreview key={`${presetId}-${effectiveLayout}`} style={style} cafe={cafe} menu={menu} />;

  return (
    <div className="max-w-6xl mx-auto pb-28 lg:pb-8">
      <div className="flex flex-wrap items-end justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Menu design</h1>
          <p className="text-sm text-gray-500 mt-1 max-w-xl">Choose how your menu looks when customers scan your QR. Your dishes, prices and orders stay the same.</p>
        </div>
        <div className="hidden lg:flex items-center gap-2">
          {cafe?.slug && <a href={appUrl('customer', `/cafe/${cafe.slug}`)} target="_blank" rel="noreferrer" className="btn-secondary text-sm">Open my menu ↗</a>}
          <button type="button" onClick={save} disabled={!dirty || saving} className="btn-primary text-sm min-w-[140px]">
            {saving ? 'Saving…' : dirty ? 'Save design' : 'Saved'}
          </button>
        </div>
      </div>

      <div className="grid lg:grid-cols-[minmax(0,1fr)_360px] gap-8 items-start">
        <div className="space-y-6 min-w-0">
          <section className="card">
            <h2 className="text-base font-semibold text-gray-900">Style</h2>
            <p className="text-xs text-gray-500 mt-0.5">Colours, fonts and shapes, made to match a café's mood.</p>
            <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-2 mt-4">
              {Object.entries(MENU_PRESETS).map(([id, p]) => (
                <PresetCard key={id} id={id} preset={p} selected={presetId === id} onSelect={pickPreset} />
              ))}
            </div>
          </section>

          <section className="card">
            <h2 className="text-base font-semibold text-gray-900">Layout</h2>
            <p className="text-xs text-gray-500 mt-0.5">How dishes are arranged. No photos? “Menu card” looks best.</p>
            <div className="grid grid-cols-3 gap-2 mt-4" role="radiogroup" aria-label="Layout">
              {MENU_LAYOUTS.map((l) => {
                const on = effectiveLayout === l.id;
                return (
                  <button key={l.id} type="button" role="radio" aria-checked={on} onClick={() => setLayout(l.id)}
                    className={`rounded-xl border-2 p-3 text-left transition-all ${on ? 'border-gray-900 bg-gray-50' : 'border-gray-200 hover:border-gray-300'}`}>
                    <span className={on ? 'text-gray-900' : 'text-gray-400'}>{LAYOUT_ICONS[l.id]}</span>
                    <p className="text-sm font-semibold text-gray-900 mt-2">{l.name}</p>
                    <p className="text-[11px] text-gray-500 leading-snug mt-0.5 hidden sm:block">{l.hint}</p>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="card">
            <h2 className="text-base font-semibold text-gray-900">Accent colour</h2>
            <p className="text-xs text-gray-500 mt-0.5">Buttons, highlights and the cart bar. Use your brand colour.</p>
            <div className="flex flex-wrap items-center gap-2.5 mt-4">
              <button type="button" onClick={() => setAccent('')} aria-pressed={!accent}
                className={`h-10 px-3 rounded-full border-2 text-xs font-semibold flex items-center gap-2 ${!accent ? 'border-gray-900' : 'border-gray-200'}`}>
                <span className="w-5 h-5 rounded-full" style={{ background: preset.tokens.accent }} /> Style default
              </button>
              {ACCENT_SWATCHES.map((hex) => (
                <button key={hex} type="button" onClick={() => setAccent(hex)} aria-label={`Accent ${hex}`} aria-pressed={accent === hex}
                  className={`w-10 h-10 rounded-full border-2 flex items-center justify-center ${accent === hex ? 'border-gray-900' : 'border-white shadow-sm'}`}
                  style={{ background: hex, color: onColor(hex) }}>
                  {accent === hex && <Check className="w-4 h-4" strokeWidth={3} />}
                </button>
              ))}
              <label className="h-10 px-3 rounded-full border-2 border-gray-200 text-xs font-semibold flex items-center gap-2 cursor-pointer">
                <input type="color" value={accent || preset.tokens.accent} onChange={(e) => setAccent(e.target.value)}
                  className="w-6 h-6 rounded-full border-0 p-0 bg-transparent cursor-pointer" aria-label="Custom accent colour" />
                Custom
              </label>
            </div>
          </section>
        </div>

        <aside className="hidden lg:block lg:sticky lg:top-6">
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider text-center mb-3">Live preview · tap ADD to try</p>
          <PhoneFrame>{screen}</PhoneFrame>
        </aside>
      </div>

      {/* Phones: preview + save stay one tap away */}
      <div className="lg:hidden fixed inset-x-0 bottom-0 z-30 bg-white/95 backdrop-blur border-t border-gray-200 px-4 py-3 flex gap-2"
        style={{ paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom))' }}>
        <button type="button" onClick={() => setPreviewOpen(true)} className="btn-secondary flex-1 min-h-[48px]">Preview</button>
        <button type="button" onClick={save} disabled={!dirty || saving} className="btn-primary flex-1 min-h-[48px]">
          {saving ? 'Saving…' : dirty ? 'Save design' : 'Saved'}
        </button>
      </div>

      {previewOpen && createPortal(
        <div className="fixed inset-0 z-50 bg-black/70 flex flex-col items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Menu preview"
          onClick={(e) => { if (e.target === e.currentTarget) setPreviewOpen(false); }}>
          <div style={{ height: 'min(78dvh, 720px)', aspectRatio: '9 / 18.5', maxWidth: '100%' }}><PhoneFrame fill>{screen}</PhoneFrame></div>
          <button type="button" onClick={() => setPreviewOpen(false)} className="mt-4 min-h-[44px] px-6 rounded-full bg-white text-gray-900 font-semibold">Close preview</button>
        </div>,
        document.body,
      )}
    </div>
  );
}

// What's saved, in the same shape as the draft (so "dirty" is exact)
function resolvedSaved(saved) {
  const presetId = MENU_PRESETS[saved?.preset] ? saved.preset : 'classic';
  return { preset: presetId, layout: saved?.layout || MENU_PRESETS[presetId].layout, ...(saved?.accent ? { accent: saved.accent } : {}) };
}
