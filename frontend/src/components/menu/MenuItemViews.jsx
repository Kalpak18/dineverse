// Dish views for the customer menu. Everything is coloured by the café's
// menu-style tokens (.m-* classes, see index.css), so the same markup
// renders as Classic, Paper, Noir, … The layout prop picks the shape.
import { useState } from 'react';
import { Star } from 'lucide-react';
import { useT, localized } from '../../i18n';

const BESTSELLER_TAGS = ['bestseller', 'best seller', 'popular', 'recommended', 'must try', "chef's special", 'chef special'];
export const isBestseller = (item) => Array.isArray(item.tags) && item.tags.some((tag) => BESTSELLER_TAGS.includes(String(tag).toLowerCase()));

const lowStock = (item) => item.track_stock && item.stock_quantity != null &&
  item.stock_quantity <= (item.low_stock_threshold ?? 5) && item.stock_quantity > 0;

// Accent at low strength, for soft badges and placeholders
const tint = (pct) => ({ background: `color-mix(in srgb, var(--m-accent) ${pct}%, transparent)` });

export function FoodDot({ isVeg, size = 14 }) {
  const { t } = useT();
  return (
    <span role="img" aria-label={isVeg ? t('menu.veg') : t('menu.nonVeg')}
      style={{ width: size, height: size }}
      className={`inline-flex rounded-[3px] border-2 items-center justify-center flex-shrink-0 bg-white ${
        isVeg ? 'border-green-600' : 'border-red-600'}`}>
      <span style={{ width: size / 2, height: size / 2 }} className={`rounded-full ${isVeg ? 'bg-green-600' : 'bg-red-600'}`} />
    </span>
  );
}

// − qty + ; keeps the labels the rest of the app (and tests) rely on
export function QtyStepper({ qty, onDecrement, onIncrement, compact = false }) {
  const size = compact ? 'w-8 h-8 text-sm' : 'w-9 h-9 text-base';
  return (
    <div className="inline-flex items-center gap-1 m-surface border m-line rounded-full p-0.5 m-shadow">
      <button type="button" onClick={onDecrement} aria-label="Remove one"
        className={`${size} rounded-full flex items-center justify-center font-bold m-text touch-manipulation active:scale-90 transition`}>
        −
      </button>
      <span className={`${compact ? 'min-w-[1.25rem] text-sm' : 'min-w-[1.5rem] text-base'} text-center font-semibold tabular-nums m-text`} aria-live="polite">{qty}</span>
      <button type="button" onClick={onIncrement} aria-label="Add one more"
        className={`${size} rounded-full flex items-center justify-center font-bold m-accent-bg touch-manipulation active:scale-90 transition`}>
        +
      </button>
    </div>
  );
}

function AddControl({ item, qty, onAdd, onUpdateQty, fetching, shape = 'pill' }) {
  const { t, lang } = useT();
  const name = localized(item, 'name', lang);
  if (qty > 0) {
    return <QtyStepper qty={qty} compact={shape !== 'pill'} onDecrement={() => onUpdateQty(qty - 1)} onIncrement={onAdd} />;
  }
  if (shape === 'round') {
    return (
      <button type="button" onClick={onAdd} disabled={fetching} aria-label={`${t('menu.add')} ${name}`}
        className="w-9 h-9 rounded-full border m-accent-border m-accent flex items-center justify-center text-lg font-semibold leading-none touch-manipulation active:scale-90 transition disabled:opacity-50">
        {fetching ? '…' : '+'}
      </button>
    );
  }
  return (
    <button type="button" onClick={onAdd} disabled={fetching} aria-label={`${t('menu.add')} ${name}`}
      className={`${shape === 'small' ? 'h-8 px-3 text-xs' : 'min-h-[38px] min-w-[92px] px-4 text-[13px]'} m-radius-sm m-surface border m-line m-shadow font-bold tracking-wide uppercase touch-manipulation active:scale-95 transition ${
        fetching ? 'opacity-50 cursor-wait' : 'm-accent'}`}>
      {fetching ? '…' : `${t('menu.add')} +`}
    </button>
  );
}

function Badges({ item, categoryLabel }) {
  const best = isBestseller(item);
  const low = lowStock(item);
  if (!best && !categoryLabel && !low) return null;
  return (
    <>
      {best && <span className="inline-flex items-center gap-1 text-[10px] font-bold m-accent px-1.5 py-0.5 rounded" style={tint(12)}><Star className="w-2.5 h-2.5" fill="currentColor" />Bestseller</span>}
      {categoryLabel && <span className="text-[10px] font-semibold m-muted px-1.5 py-0.5 rounded border m-line">{categoryLabel}</span>}
      {low && <span className="text-[10px] font-bold text-red-600 bg-red-50 px-1.5 py-0.5 rounded">Only {item.stock_quantity} left</span>}
    </>
  );
}

/* ── Photo list: details left, photo right with ADD on it ─────── */
export function ListItem({ item, qty, categoryLabel, onAdd, onUpdateQty, onOpen, fetching, c }) {
  const { lang } = useT();
  const name = localized(item, 'name', lang);
  const description = localized(item, 'description', lang);
  const [imgOk, setImgOk] = useState(!!item.image_url);
  const add = <AddControl item={item} qty={qty} onAdd={onAdd} onUpdateQty={onUpdateQty} fetching={fetching} />;

  return (
    <div className="flex gap-4 px-4 py-4 border-b m-line last:border-b-0">
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5 flex-wrap">
          <FoodDot isVeg={item.is_veg} />
          <Badges item={item} categoryLabel={categoryLabel} />
        </div>
        <button type="button" onClick={onOpen} className="block w-full text-left mt-1.5 touch-manipulation" aria-haspopup="dialog">
          <h4 className="m-display text-[17px] leading-snug m-text" style={{ fontWeight: 'var(--m-item-weight, 700)' }}>{name}</h4>
          <p className="text-[15px] font-semibold m-text mt-0.5 tabular-nums">{c(item.price)}</p>
          {description && <p className="text-[13px] m-muted mt-1.5 line-clamp-2 leading-relaxed">{description}</p>}
        </button>
      </div>
      {imgOk ? (
        <div className="relative flex-shrink-0 w-[120px] pb-5">
          <button type="button" onClick={onOpen} aria-label={name} className="block w-[120px] h-[112px] m-radius-sm overflow-hidden touch-manipulation" style={tint(8)}>
            <img src={item.image_url} alt="" loading="lazy" className="w-full h-full object-cover" onError={() => setImgOk(false)} />
          </button>
          <div className="absolute left-1/2 -translate-x-1/2 bottom-0">{add}</div>
          {item.has_options && <p className="absolute -bottom-5 inset-x-0 text-center text-[10px] m-muted">Customisable</p>}
        </div>
      ) : (
        <div className="flex-shrink-0 w-[120px] flex flex-col items-center justify-center gap-1">
          {add}
          {item.has_options && <span className="text-[10px] m-muted">Customisable</span>}
        </div>
      )}
    </div>
  );
}

/* ── Photo grid: big photo, name, price, add ──────────────────── */
export function GridItem({ item, qty, categoryLabel, onAdd, onUpdateQty, onOpen, fetching, c }) {
  const { lang } = useT();
  const name = localized(item, 'name', lang);
  const description = localized(item, 'description', lang);
  const [imgOk, setImgOk] = useState(!!item.image_url);
  const best = isBestseller(item);

  return (
    <article className="m-surface m-radius overflow-hidden m-shadow flex flex-col">
      <button type="button" onClick={onOpen} aria-label={name} className="relative block w-full aspect-square overflow-hidden touch-manipulation" style={tint(imgOk ? 6 : 10)}>
        {imgOk ? (
          <img src={item.image_url} alt="" loading="lazy" className="w-full h-full object-cover" onError={() => setImgOk(false)} />
        ) : (
          <span className="absolute inset-0 flex items-center justify-center m-display text-5xl m-accent opacity-70" aria-hidden="true">
            {name.charAt(0)}
          </span>
        )}
        <span className="absolute top-2 left-2 rounded-md p-[3px] bg-white/90"><FoodDot isVeg={item.is_veg} size={12} /></span>
        {best && <span className="absolute top-2 right-2 inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full m-accent-bg"><Star className="w-2.5 h-2.5" fill="currentColor" />Best</span>}
      </button>
      <div className="p-3 flex flex-col gap-1 flex-1">
        {(categoryLabel || lowStock(item)) && <div className="flex flex-wrap gap-1"><Badges item={{ ...item, tags: [] }} categoryLabel={categoryLabel} /></div>}
        <button type="button" onClick={onOpen} className="text-left touch-manipulation" aria-haspopup="dialog">
          <h4 className="m-display text-[15px] leading-snug m-text line-clamp-2" style={{ fontWeight: 'var(--m-item-weight, 700)' }}>{name}</h4>
          {description && <p className="text-[12px] m-muted mt-0.5 line-clamp-1">{description}</p>}
        </button>
        <div className="mt-auto pt-2 flex items-center justify-between gap-2">
          <span className="text-[15px] font-semibold m-text tabular-nums">{c(item.price)}</span>
          <AddControl item={item} qty={qty} onAdd={onAdd} onUpdateQty={onUpdateQty} fetching={fetching} shape="small" />
        </div>
        {item.has_options && qty === 0 && <span className="text-[10px] m-muted text-right -mt-0.5">Customisable</span>}
      </div>
    </article>
  );
}

/* ── Menu card: typographic, name ······ price, no photos ──────── */
export function CardItem({ item, qty, categoryLabel, onAdd, onUpdateQty, onOpen, fetching, c }) {
  const { lang } = useT();
  const name = localized(item, 'name', lang);
  const description = localized(item, 'description', lang);
  const best = isBestseller(item);

  return (
    <div className="py-3.5 flex items-start gap-3">
      <div className="flex-1 min-w-0">
        <button type="button" onClick={onOpen} className="w-full text-left touch-manipulation" aria-haspopup="dialog">
          <div className="flex items-baseline">
            <span className="self-center mr-2"><FoodDot isVeg={item.is_veg} size={11} /></span>
            <h4 className="m-display text-[18px] leading-snug m-text min-w-0" style={{ fontWeight: 'var(--m-item-weight, 600)' }}>
              {name}{best && <span className="m-accent inline-flex align-top mt-0.5 ml-1" aria-label="Bestseller"><Star className="w-3 h-3" fill="currentColor" /></span>}
            </h4>
            <span className="m-leader" aria-hidden="true" />
            <span className="text-[15px] font-semibold m-text tabular-nums whitespace-nowrap">{c(item.price)}</span>
          </div>
          {description && <p className="text-[13px] m-muted mt-1 leading-relaxed pl-[19px] italic">{description}</p>}
        </button>
        {(categoryLabel || lowStock(item) || item.has_options) && (
          <div className="flex flex-wrap items-center gap-1.5 mt-1.5 pl-[19px]">
            <Badges item={{ ...item, tags: [] }} categoryLabel={categoryLabel} />
            {item.has_options && <span className="text-[10px] m-muted">Customisable</span>}
          </div>
        )}
      </div>
      <div className="flex-shrink-0 pt-0.5">
        <AddControl item={item} qty={qty} onAdd={onAdd} onUpdateQty={onUpdateQty} fetching={fetching} shape="round" />
      </div>
    </div>
  );
}

// Wraps a list of items in the container their layout needs
export function ItemsBlock({ layout, children }) {
  if (layout === 'grid') return <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 px-3">{children}</div>;
  if (layout === 'card') return <div className="px-5 divide-y divide-[color:var(--m-line)]">{children}</div>;
  return <div className="m-surface mx-3 m-radius m-shadow overflow-hidden">{children}</div>;
}

export const ITEM_VIEWS = { list: ListItem, grid: GridItem, card: CardItem };
