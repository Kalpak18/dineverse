import { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { MapPin, Search, TriangleExclamationPoint as AlertTriangle, SearchX, BadgePercent, Clock, Motorbike, ArrowUpDown, X, ChevronLeft, ChevronRight, ChevronDown, SlidersHorizontal, Check, LocateFixed,
  Pizza, Coffee, Soup, CookingPot, Hamburger, Sandwich, CakeSlice, IceCreamCone, Salad, CupSoda } from 'lucide-react';
import { VegMark } from '../../components/ui/Icon';
import { fmtCurrency } from '../../utils/formatters';
import { getNearbyCafes } from '../../services/api';
import RatingPill from '../../components/RatingPill';
import { getCustomer } from '../../utils/customerAccount';

// Fallback coords (Mumbai) used only if geolocation is denied
const FALLBACK_LAT = 19.076;
const FALLBACK_LNG = 72.8777;

// Remembered between visits so Back / refresh don't start from zero:
// the last location (30 min) and the last nearby list (shown at once, then
// quietly refreshed)
const LOC_KEY = 'dv_explore_loc';
const LIST_KEY = 'dv_explore_list';
const LOC_FRESH_MS = 30 * 60 * 1000;
const readJSON = (store, key) => { try { return JSON.parse(store.getItem(key) || 'null'); } catch { return null; } };
const writeJSON = (store, key, v) => { try { store.setItem(key, JSON.stringify(v)); } catch { /* storage full/blocked */ } };
const savedLoc = () => {
  const l = readJSON(localStorage, LOC_KEY);
  return l && Date.now() - l.at < LOC_FRESH_MS ? l : null;
};
// The last real fix from this phone, even if old: a far better stand-in than
// a fixed city when the phone is slow to answer or location is off
const LAST_LOC_MS = 30 * 24 * 60 * 60 * 1000;
const lastLoc = () => {
  const l = readJSON(localStorage, LOC_KEY);
  return l && Date.now() - l.at < LAST_LOC_MS ? l : null;
};
const sameSpot = (a, b) => a && b && Math.abs(a.lat - b.lat) < 0.003 && Math.abs(a.lng - b.lng) < 0.003;

function CardSkeleton() {
  return (
    <div className="animate-pulse" aria-hidden="true">
      <div className="h-44 rounded-2xl bg-gray-200" />
      <div className="h-4 w-2/3 bg-gray-200 rounded mt-3" />
      <div className="h-3 w-1/2 bg-gray-100 rounded mt-2" />
    </div>
  );
}

function highlight(text, query) {
  if (!query || !text) return text;
  const idx = text.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="bg-brand-100 text-brand-700 rounded px-0.5 not-italic font-semibold">
        {text.slice(idx, idx + query.length)}
      </mark>
      {text.slice(idx + query.length)}
    </>
  );
}

const km = (d) => (d < 1 ? `${Math.round(d * 1000)} m` : `${d.toFixed(1)} km`);

// Food-app style card: big photo, rating pill, cuisines, price for two,
// distance and open state on one quiet line, and the DineVerse offer strip.
function CafeCard({ cafe, query, offer, onOpen, onReviews, onDish }) {
  const closed = cafe.is_open === false;
  const rated = parseInt(cafe.rating_count) > 0;
  const cuisines = (cafe.cuisines || []).filter(Boolean).join(', ');
  return (
    <article data-testid="cafe-card" onClick={onOpen}
      className="group cursor-pointer rounded-2xl bg-white overflow-hidden ring-1 ring-gray-100 hover:ring-gray-200 hover:shadow-lg transition-all">
      {/* No photo: a shorter tinted tile with the café's initial (the name and
          food type are already printed under it) */}
      <div className={`relative ${cafe.cover_image_url || cafe.logo_url ? 'aspect-[16/10]' : 'aspect-[16/6]'} bg-gray-100 overflow-hidden`}>
        {cafe.cover_image_url ? (
          <img src={cafe.cover_image_url} alt="" loading="lazy"
            className={`w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-500 ${closed ? 'grayscale' : ''}`} />
        ) : cafe.logo_url ? (
          <div className="w-full h-full bg-gradient-to-br from-gray-50 to-gray-200 flex items-center justify-center">
            <img src={cafe.logo_url} alt="" loading="lazy" className={`w-20 h-20 rounded-2xl object-cover shadow-md ${closed ? 'grayscale' : ''}`} />
          </div>
        ) : (
          <div className={`w-full h-full flex items-center justify-center bg-gradient-to-br from-brand-50 via-orange-50 to-amber-100 ${closed ? 'grayscale' : ''}`}
            style={{ backgroundImage: 'radial-gradient(circle at 1px 1px, rgba(234,88,12,0.12) 1px, transparent 0)', backgroundSize: '14px 14px' }}>
            <span className="w-14 h-14 rounded-2xl bg-white shadow-sm flex items-center justify-center text-brand-600 text-2xl font-black" aria-hidden="true">
              {cafe.name?.trim()?.[0]?.toUpperCase() || 'C'}
            </span>
          </div>
        )}
        {/* Shade only over real photos, so the badges stay readable */}
        {cafe.cover_image_url && <div className="absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/60 to-transparent pointer-events-none" />}
        {offer && !closed && (
          <div data-testid="card-offer" className="absolute left-0 bottom-3 flex items-center gap-1.5 bg-blue-600 text-white text-[11px] font-bold pl-3 pr-2.5 py-1 rounded-r-md shadow">
            <BadgePercent className="w-3.5 h-3.5" />₹{offer.first_amount} OFF your first order{offer.first_min > 0 ? ` of ₹${offer.first_min}+` : ''}
          </div>
        )}
        {closed && (
          <div className="absolute left-3 bottom-3 bg-white/95 text-gray-800 text-[11px] font-bold px-2 py-1 rounded-md">Closed now</div>
        )}
        {cafe.distance_km != null && (
          <div className="absolute right-3 bottom-3 bg-white/95 text-gray-800 text-[11px] font-semibold px-2 py-1 rounded-md">{km(cafe.distance_km)}</div>
        )}
      </div>

      <div className="px-3.5 pt-3 pb-3.5">
        <div className="flex items-center justify-between gap-3">
          <h3 className="font-bold text-gray-900 text-[17px] leading-tight truncate">{highlight(cafe.name, query)}</h3>
          <button type="button" onClick={(e) => { e.stopPropagation(); onReviews(); }} aria-label="See reviews" className="flex-shrink-0">
            <RatingPill value={cafe.avg_rating} count={cafe.rating_count} />
          </button>
        </div>
        <div className="mt-1 flex items-center justify-between gap-3 text-[13px] text-gray-500">
          <span className="truncate">{cuisines || cafe.description || cafe.city || 'Café'}</span>
          {cafe.cost_for_two > 0 && <span className="flex-shrink-0">₹{cafe.cost_for_two} for two</span>}
        </div>
        {cafe.matched_dishes?.length > 0 && (
          <ul className="mt-2.5 space-y-1.5" data-testid="matched-dishes" aria-label={`Dishes matching ${query}`}>
            {cafe.matched_dishes.map((d) => (
              <li key={d.id}>
                <button type="button" onClick={(e) => { e.stopPropagation(); onDish(d); }}
                  className="w-full flex items-center gap-2.5 rounded-xl bg-gray-50 hover:bg-orange-50 px-2.5 py-2 text-left min-h-[44px] transition-colors">
                  {d.image_url
                    ? <img src={d.image_url} alt="" loading="lazy" className="w-9 h-9 rounded-lg object-cover flex-shrink-0" />
                    : <VegMark veg={!!d.is_veg} size={14} decorative />}
                  <span className="flex-1 min-w-0 text-sm font-medium text-gray-800 truncate">{highlight(d.name, query)}</span>
                  <span className="text-sm font-semibold text-gray-900 tabular-nums flex-shrink-0">{fmtCurrency(d.price)}</span>
                  <ChevronRight className="w-4 h-4 text-gray-400 flex-shrink-0" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-2 pt-2 border-t border-dashed border-gray-200 flex items-center gap-2 text-xs text-gray-500 min-w-0">
          <span className={`flex items-center gap-1 font-medium ${closed ? 'text-red-600' : 'text-emerald-700'}`}>
            <Clock className="w-3.5 h-3.5" />{closed ? 'Closed' : 'Open now'}
          </span>
          {cafe.delivery_enabled && <><span className="text-gray-300">|</span><span className="flex items-center gap-1"><Motorbike className="w-3.5 h-3.5" />Delivery</span></>}
          {rated && <><span className="text-gray-300">|</span><span>{cafe.rating_count} rating{cafe.rating_count == 1 ? '' : 's'}</span></>}
          {(cafe.city || cafe.address) && <><span className="text-gray-300">|</span><span className="truncate flex items-center gap-1"><MapPin className="w-3.5 h-3.5 flex-shrink-0" />{highlight(cafe.city || cafe.address, query)}</span></>}
        </div>
      </div>
    </article>
  );
}

// "What are you craving?": one tap searches every café's menu for it
const CRAVINGS = [
  { q: 'Pizza', Icon: Pizza }, { q: 'Burger', Icon: Hamburger }, { q: 'Coffee', Icon: Coffee },
  { q: 'Biryani', Icon: CookingPot }, { q: 'Momos', Icon: Soup }, { q: 'Sandwich', Icon: Sandwich },
  { q: 'Shake', Icon: CupSoda }, { q: 'Salad', Icon: Salad }, { q: 'Cake', Icon: CakeSlice }, { q: 'Ice cream', Icon: IceCreamCone },
];

const FILTERS = [
  { key: 'rating4', label: 'Rating 4.0+', test: (c) => parseInt(c.rating_count) > 0 && Number(c.avg_rating) >= 4 },
  { key: 'open',    label: 'Open now',    test: (c) => c.is_open !== false },
  { key: 'delivery', label: 'Delivery',   test: (c) => !!c.delivery_enabled },
];
const SORTS = [
  { key: 'near',   label: 'Nearest' },
  { key: 'rating', label: 'Top rated' },
  { key: 'price',  label: 'Lowest cost' },
];

// Sort: a plain dropdown (the phone's own picker on mobile)
function SortSelect({ value, onChange }) {
  return (
    <label className="relative min-w-0 flex-shrink">
      <span className="sr-only">Sort by</span>
      <ArrowUpDown className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 pointer-events-none" aria-hidden="true" />
      <select value={value} onChange={(e) => onChange(e.target.value)} data-testid="sort-select"
        className="appearance-none max-w-full bg-white border border-gray-200 rounded-full pl-8 pr-8 py-2 text-xs font-semibold text-gray-800 hover:border-gray-300 focus:outline-none focus:ring-2 focus:ring-brand-500/40">
        {SORTS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
      </select>
      <ChevronDown className="w-3.5 h-3.5 absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 pointer-events-none" aria-hidden="true" />
    </label>
  );
}

// Filters: one button that drops down a list of tick boxes
function FilterMenu({ filters, toggle, clear }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  const n = filters.length;
  return (
    <div className="flex-shrink-0" ref={ref}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="true" data-testid="filter-button"
        className={`flex items-center gap-1.5 pl-3 pr-2.5 py-2 rounded-full border text-xs font-semibold transition-colors ${
          n ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-800 border-gray-200 hover:border-gray-300'}`}>
        <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
        Filters{n > 0 && <span className="ml-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-white text-gray-900 text-[11px] leading-[18px] text-center">{n}</span>}
        <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {open && (
        <div role="group" aria-label="Filters" data-testid="filter-menu"
          className="absolute left-0 top-full mt-2 z-40 w-full sm:w-72 bg-white rounded-2xl border border-gray-100 shadow-xl p-2">
          {FILTERS.map((f) => {
            const on = filters.includes(f.key);
            return (
              <label key={f.key} data-testid={`filter-${f.key}`}
                className="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-gray-50 cursor-pointer text-sm text-gray-800">
                <input type="checkbox" checked={on} onChange={() => toggle(f.key)} className="sr-only peer" />
                <span aria-hidden="true" className={`w-5 h-5 rounded-md border flex items-center justify-center flex-shrink-0 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500/50 ${
                  on ? 'bg-brand-500 border-brand-500 text-white' : 'border-gray-300 bg-white'}`}>
                  {on && <Check className="w-3.5 h-3.5" />}
                </span>
                {f.label}
              </label>
            );
          })}
          <div className="flex items-center justify-between gap-2 border-t border-gray-100 mt-1 pt-2 px-1">
            <button type="button" onClick={clear} disabled={!n} className="px-3 py-2 text-sm font-semibold text-gray-500 disabled:opacity-40">Clear</button>
            <button type="button" onClick={() => setOpen(false)} className="px-4 py-2 rounded-lg bg-brand-500 text-white text-sm font-semibold">Done</button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function ExplorePage() {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const cached = useRef(readJSON(sessionStorage, LIST_KEY)).current;
  const [cafes, setCafes] = useState(() => cached?.cafes || []);
  const [suggestions, setSuggestions] = useState([]); // shown in dropdown while typing
  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState(false); // API failed — don't pretend there are no cafés
  const [locLoading, setLocLoading] = useState(!cached);
  const [approxLoc, setApproxLoc] = useState(false); // no location at all: no distances
  const [lastKnown, setLastKnown] = useState(false);  // showing the phone's last known spot
  const [locDenied, setLocDenied] = useState(false);  // the phone said no to location
  const [committed, setCommitted] = useState(!!cached); // true after Enter/click — shows result pane
  const [userLat, setUserLat] = useState(null);
  const [userLng, setUserLng] = useState(null);
  const [activeIdx, setActiveIdx] = useState(-1); // keyboard nav in dropdown
  const [offer, setOffer] = useState(() => cached?.offer || null); // DineVerse first-order offer, when on
  const [sort, setSort] = useState('near');
  const [filters, setFilters] = useState([]);
  const toggle = (k) => setFilters((f) => (f.includes(k) ? f.filter((x) => x !== k) : [...f, k]));
  const inputRef = useRef(null);
  const debounceRef = useRef(null);
  const abortRef = useRef(null);

  // quiet: refresh what's already on screen without a spinner
  const fetchCafes = useCallback(async (q, lat, lng, forCommit = false, quiet = false) => {
    if (abortRef.current) abortRef.current = false;
    const token = {};
    abortRef.current = token;

    if (!quiet) setLoading(true);
    try {
      const { data } = await getNearbyCafes(lat, lng, { q: q || undefined });
      if (abortRef.current !== token) return;
      if (forCommit) {
        setCafes(data.cafes);
        setOffer(data.offer || null);
        setSuggestions([]);
        setFetchError(false);
        if (!q) writeJSON(sessionStorage, LIST_KEY, { cafes: data.cafes, offer: data.offer || null });
      } else {
        setSuggestions([...data.cafes].sort((a, b) => (a.is_open === false) - (b.is_open === false)).slice(0, 6));
      }
    } catch {
      if (abortRef.current !== token) return;
      if (forCommit) {
        if (!quiet) { setCafes([]); setFetchError(true); }   // a failed quiet refresh keeps the list
      } else setSuggestions([]);
    } finally {
      if (abortRef.current === token) setLoading(false);
    }
  }, []);

  // Location → nearby cafés. Back/refresh: the last list shows at once and a
  // remembered location (30 min) is reused. The phone is then asked twice: a
  // quick fix (cached or network) and a precise GPS fix; whichever answers
  // replaces what's on screen, however late it comes. Until then, or if
  // location is off, the last real spot from this phone stands in; only a
  // phone that never shared its location gets no distances at all.
  const locate = useCallback(() => {
    let alive = true;
    let onScreen = null;          // { lat, lng, kind: 'real' | 'last' | 'none' }
    const hadList = !!cached;
    const show = (lat, lng, kind) => {
      const quiet = hadList || !!onScreen;     // replace the list without a spinner
      onScreen = { lat, lng, kind };
      setUserLat(lat);
      setUserLng(lng);
      setApproxLoc(kind === 'none');
      setLastKnown(kind === 'last');
      setLocLoading(false);
      setCommitted(true);
      fetchCafes('', lat, lng, true, quiet);
    };
    const fresh = savedLoc();
    if (fresh) show(fresh.lat, fresh.lng, 'real');
    else if (hadList) setCommitted(true);

    const real = (pos) => {
      if (!alive) return;
      const p = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      writeJSON(localStorage, LOC_KEY, { ...p, at: Date.now() });
      if (onScreen?.kind === 'real' && sameSpot(onScreen, p)) return;   // already showing this spot
      show(p.lat, p.lng, 'real');
    };
    const standIn = () => {
      if (!alive || onScreen) return;
      const last = lastLoc();
      if (last) show(last.lat, last.lng, 'last');
      else show(FALLBACK_LAT, FALLBACK_LNG, 'none');
    };
    // The phone may be slow to answer (prompt not tapped yet): show something
    // after a few seconds, and still take its answer when it comes
    const safety = setTimeout(standIn, 6000);
    if (!navigator.geolocation) standIn();
    else {
      navigator.geolocation.getCurrentPosition(real, () => {}, { enableHighAccuracy: false, timeout: 6000, maximumAge: 5 * 60 * 1000 });
      navigator.geolocation.getCurrentPosition(real, (err) => {
        if (err?.code === 1) setLocDenied(true);
        standIn();
      }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 60 * 1000 });
    }
    return () => { alive = false; clearTimeout(safety); };
  }, [fetchCafes]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => locate(), []); // eslint-disable-line react-hooks/exhaustive-deps

  // Debounced suggestion fetch as user types
  useEffect(() => {
    const lat = userLat ?? FALLBACK_LAT;
    const lng = userLng ?? FALLBACK_LNG;
    const q = query.trim();

    if (!q) {
      setSuggestions([]);
      setActiveIdx(-1);
      if (!committed) setCafes([]);
      return;
    }
    if (committed) return; // don't re-fetch suggestions once committed

    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      fetchCafes(q, lat, lng, false);
    }, 220);

    return () => clearTimeout(debounceRef.current);
  }, [query, userLat, userLng, committed, fetchCafes]);

  // Open the café with its menu already searched for the dish
  const openDish = (slug, name) => {
    try { sessionStorage.setItem(`dv_menu_q:${slug}`, name); } catch { /* private mode */ }
    navigate(`/cafe/${slug}`);
  };

  const commit = (q) => {
    const lat = userLat ?? FALLBACK_LAT;
    const lng = userLng ?? FALLBACK_LNG;
    const trimmed = (q || query).trim();
    if (!trimmed) return;
    setSuggestions([]);
    setActiveIdx(-1);
    setCommitted(true);
    fetchCafes(trimmed, lat, lng, true);
    inputRef.current?.blur();
  };

  const handleQueryChange = (e) => {
    setQuery(e.target.value);
    setCommitted(false); // re-open suggestion mode when user edits
    setActiveIdx(-1);
  };

  const handleKeyDown = (e) => {
    if (!suggestions.length) {
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => Math.min(i + 1, suggestions.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => Math.max(i - 1, -1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (activeIdx >= 0 && suggestions[activeIdx]) {
        const sg = suggestions[activeIdx];
        if (sg.matched_dishes?.length) openDish(sg.slug, sg.matched_dishes[0].name);
        else navigate(`/cafe/${sg.slug}`);
      } else {
        commit();
      }
    } else if (e.key === 'Escape') {
      setSuggestions([]);
      setActiveIdx(-1);
    }
  };

  const hasSuggestions = suggestions.length > 0 && !committed;

  // Filters and sort run on the loaded list (the server already sorts by distance)
  const shown = cafes
    .filter((c) => filters.every((k) => FILTERS.find((f) => f.key === k).test(c)))
    .sort((a, b) => {
      // Open places first, closed ones below (still shown, greyed)
      const shut = (a.is_open === false) - (b.is_open === false);
      if (shut) return shut;
      if (sort === 'rating') {
        const ra = parseInt(a.rating_count) > 0 ? Number(a.avg_rating) : -1;
        const rb = parseInt(b.rating_count) > 0 ? Number(b.avg_rating) : -1;
        return rb - ra || (parseInt(b.rating_count) || 0) - (parseInt(a.rating_count) || 0);
      }
      if (sort === 'price') return (a.cost_for_two || 1e9) - (b.cost_for_two || 1e9);
      // No location from this phone: distance would be from a stand-in city,
      // so "nearest" means best rated, then by name
      if (approxLoc) {
        const ra = parseInt(a.rating_count) > 0 ? Number(a.avg_rating) : -1;
        const rb = parseInt(b.rating_count) > 0 ? Number(b.avg_rating) : -1;
        return rb - ra || String(a.name).localeCompare(String(b.name));
      }
      return (a.distance_km ?? 1e9) - (b.distance_km ?? 1e9);
    })
    // Location off: distances would be measured from a stand-in spot, not
    // from the customer, so they aren't shown at all
    .map((c) => (approxLoc ? { ...c, distance_km: null } : c));

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Header */}
      <div className="bg-white border-b border-gray-100 sticky top-0 z-30">
        <div className="relative max-w-5xl mx-auto px-3 sm:px-4 py-3 sm:py-4 flex items-center gap-2 sm:gap-3">
          <button
            onClick={() => navigate(-1)}
            aria-label="Back"
            className="p-2 rounded-lg hover:bg-gray-100 text-gray-500 flex-shrink-0"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>

          {/* Search input + dropdown wrapper */}
          <div className="flex-1 min-w-0 sm:relative">
            {/* the box and its clear button move together */}
            <div className="relative">
            <input
              ref={inputRef}
              className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-300 bg-gray-50 pr-8"
              placeholder="Search cafés, dishes or city"
              aria-label="Search cafés, dishes or city"
              value={query}
              onChange={handleQueryChange}
              onKeyDown={handleKeyDown}
              autoComplete="off"
              // Computers: ready to type. Phones: no keyboard covering the cafés.
              autoFocus={typeof window !== 'undefined' && window.matchMedia?.('(pointer: fine)').matches}
            />
            {query && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => { setQuery(''); setSuggestions([]); setCommitted(false); setCafes([]); inputRef.current?.focus(); }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 text-lg leading-none"
              >
                <X className="w-4 h-4" />
              </button>
            )}
            </div>

            {/* Suggestion dropdown */}
            {hasSuggestions && (
              <div className="absolute left-3 right-3 sm:left-0 sm:right-0 top-full mt-1.5 bg-white border border-gray-200 rounded-2xl shadow-xl z-40 overflow-hidden">
                {suggestions.map((c) => (approxLoc ? { ...c, distance_km: null } : c)).map((cafe, i) => (
                  <button
                    key={cafe.id}
                    type="button"
                    onMouseDown={(e) => e.preventDefault()} // keep input focused
                    onClick={() => (cafe.matched_dishes?.length ? openDish(cafe.slug, cafe.matched_dishes[0].name) : navigate(`/cafe/${cafe.slug}`))}
                    onMouseEnter={() => setActiveIdx(i)}
                    className={`w-full flex items-center gap-3 px-4 py-2.5 text-left transition-colors ${
                      activeIdx === i ? 'bg-brand-50' : 'hover:bg-gray-50'
                    }`}
                  >
                    {/* Logo or initial */}
                    <div className="w-9 h-9 rounded-xl bg-brand-100 flex-shrink-0 overflow-hidden">
                      {cafe.logo_url
                        ? <img src={cafe.logo_url} alt={cafe.name} className="w-full h-full object-cover" />
                        : <div className="w-full h-full flex items-center justify-center text-brand-600 font-bold text-sm">{cafe.name.charAt(0)}</div>
                      }
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold text-gray-900 truncate">
                        {highlight(cafe.name, query.trim())}
                      </p>
                      {cafe.matched_dishes?.length > 0 && (
                        <p className="text-xs text-gray-700 truncate">
                          {highlight(cafe.matched_dishes[0].name, query.trim())} · {fmtCurrency(cafe.matched_dishes[0].price)}
                          {cafe.matched_dishes.length > 1 && <span className="text-gray-400"> +{cafe.matched_dishes.length - 1} more</span>}
                        </p>
                      )}
                      <p className="text-xs text-gray-400 truncate">
                        {highlight(cafe.city || cafe.address || '', query.trim())}
                        {cafe.distance_km != null && (
                          <span className="ml-2 text-brand-500">
                            {cafe.distance_km < 1
                              ? `${Math.round(cafe.distance_km * 1000)} m away`
                              : `${cafe.distance_km.toFixed(1)} km away`}
                          </span>
                        )}
                      </p>
                    </div>
                    <ChevronRight className="w-4 h-4 text-gray-300 flex-shrink-0" aria-hidden="true" />
                  </button>
                ))}
                {/* "See all results" row */}
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => commit()}
                  className={`w-full flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-brand-600 border-t border-gray-100 hover:bg-brand-50 transition-colors ${
                    activeIdx === suggestions.length ? 'bg-brand-50' : ''
                  }`}
                >
                  See all results for "{query.trim()}"
                </button>
              </div>
            )}
          </div>

          <Link
            to="/scan"
            className="flex items-center gap-1.5 bg-brand-50 border border-brand-200 hover:bg-brand-100 text-brand-700 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors flex-shrink-0"
            title="Scan café QR code"
            aria-label="Scan café QR code"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="3" width="7" height="7" rx="1" /><rect x="5" y="5" width="3" height="3" fill="currentColor" stroke="none" />
              <rect x="14" y="3" width="7" height="7" rx="1" /><rect x="16" y="5" width="3" height="3" fill="currentColor" stroke="none" />
              <rect x="3" y="14" width="7" height="7" rx="1" /><rect x="5" y="16" width="3" height="3" fill="currentColor" stroke="none" />
              <rect x="14" y="14" width="2" height="2" rx="0.5" fill="currentColor" stroke="none" /><rect x="18" y="14" width="2" height="2" rx="0.5" fill="currentColor" stroke="none" />
              <rect x="14" y="18" width="2" height="2" rx="0.5" fill="currentColor" stroke="none" /><rect x="18" y="18" width="2" height="2" rx="0.5" fill="currentColor" stroke="none" />
            </svg>
            <span className="hidden sm:inline">Scan</span>
          </Link>
          <Link
            to="/account"
            aria-label={getCustomer() ? 'My account' : 'Log in'}
            className="flex items-center justify-center w-11 h-11 rounded-xl border border-gray-200 bg-white text-gray-700 font-bold flex-shrink-0"
          >
            {getCustomer()?.name?.[0]?.toUpperCase() || (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0116 0" strokeLinecap="round" /></svg>
            )}
          </Link>
          <button
            type="button"
            onClick={() => navigate('/map')}
            aria-label="Map"
            className="flex items-center gap-1.5 bg-white border border-gray-200 hover:bg-gray-50 text-gray-700 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors flex-shrink-0"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6" />
              <line x1="8" y1="2" x2="8" y2="18" /><line x1="16" y1="6" x2="16" y2="22" />
            </svg>
            <span className="hidden sm:inline">Map</span>
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="max-w-5xl mx-auto px-4 py-8">

        {/* First visit: finding the location, then the cafés */}
        {!query && !committed && locLoading && (
          <div data-testid="explore-loading">
            <div className="flex items-center justify-center gap-2.5 text-sm font-semibold text-gray-600 mb-6" role="status">
              <span className="w-5 h-5 border-2 border-brand-500 border-t-transparent rounded-full animate-spin" />
              Finding cafés near you…
            </div>
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-x-5 gap-y-6">
              {[0, 1, 2].map((i) => <CardSkeleton key={i} />)}
            </div>
          </div>
        )}

        {/* Empty state — nothing typed */}
        {!query && !committed && !locLoading && (
          <div className="text-center py-24">
            <div className="w-16 h-16 rounded-full bg-brand-50 text-brand-600 flex items-center justify-center mx-auto mb-4"><Search className="w-8 h-8" /></div>
            <h2 className="text-xl font-bold text-gray-800 mb-2">Search for a Café</h2>
            <p className="text-gray-400 text-sm">Type a café name, city, or area to get started</p>
          </div>
        )}

        {/* Loading */}
        {loading && committed && (
          <div data-testid="explore-loading">
            <div className="flex items-center justify-center gap-2.5 text-sm font-semibold text-gray-600 mb-6" role="status">
              <span className="w-5 h-5 border-2 border-brand-500 border-t-transparent rounded-full animate-spin" />
              {query.trim() ? 'Searching…' : 'Finding cafés near you…'}
            </div>
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-x-5 gap-y-6">
              {[0, 1, 2].map((i) => <CardSkeleton key={i} />)}
            </div>
          </div>
        )}

        {/* Results pane — shown after Enter or "See all" click */}
        {committed && !loading && (
          <>
            {fetchError ? (
              <div className="text-center py-20">
                <div className="w-16 h-16 rounded-full bg-amber-50 text-amber-600 flex items-center justify-center mx-auto mb-4"><AlertTriangle className="w-8 h-8" /></div>
                <h2 className="text-xl font-bold text-gray-800 mb-2">Couldn't load cafés</h2>
                <p className="text-gray-500 text-sm mb-4">Something went wrong on our side. Please try again in a moment.</p>
                <button
                  onClick={() => fetchCafes(query.trim(), userLat, userLng, true)}
                  className="px-4 py-2 rounded-lg bg-brand-500 text-white text-sm font-semibold"
                >
                  Try again
                </button>
              </div>
            ) : cafes.length === 0 ? (
              <div className="text-center py-20">
                <div className="w-16 h-16 rounded-full bg-gray-100 text-gray-500 flex items-center justify-center mx-auto mb-4"><SearchX className="w-8 h-8" /></div>
                <h2 className="text-xl font-bold text-gray-800 mb-2">
                  {query.trim() ? `No cafés found for "${query.trim()}"` : 'No cafés near you yet'}
                </h2>
                <p className="text-gray-500 text-sm">
                  {query.trim() ? 'Try a café name, a dish like "pizza", or a city' : 'DineVerse is expanding, check back soon'}
                </p>
              </div>
            ) : (
              <>
                {!query.trim() && (
                  <section className="mb-5" aria-label="What are you craving?">
                    <h2 className="text-base font-bold text-gray-900 mb-2.5">What are you craving?</h2>
                    <div className="flex gap-3 overflow-x-auto no-scrollbar -mx-4 px-4 pb-1">
                      {CRAVINGS.map(({ q, Icon }) => (
                        <button key={q} type="button" onClick={() => { setQuery(q); commit(q); }}
                          className="flex-shrink-0 w-[68px] flex flex-col items-center gap-1.5 group">
                          <span className="w-14 h-14 rounded-full bg-orange-50 text-brand-600 flex items-center justify-center ring-1 ring-orange-100 group-hover:bg-orange-100 group-active:scale-95 transition">
                            <Icon className="w-6 h-6" aria-hidden="true" />
                          </span>
                          <span className="text-xs font-medium text-gray-700">{q}</span>
                        </button>
                      ))}
                    </div>
                  </section>
                )}
                <div className="relative flex items-center gap-2 mb-4" data-testid="explore-filters">
                  <SortSelect value={sort} onChange={setSort} />
                  <FilterMenu filters={filters} toggle={toggle} clear={() => setFilters([])} />
                  {filters.length > 0 && (
                    <button type="button" onClick={() => setFilters([])} className="hidden sm:inline ml-auto text-xs font-semibold text-brand-600 px-2 py-2 whitespace-nowrap">Clear all</button>
                  )}
                </div>
                <p className="text-xs font-semibold tracking-wider text-gray-400 uppercase mb-3">
                  {shown.length} {shown.length === 1 ? 'place' : 'places'}
                  {query.trim() ? <> for “{query.trim()}”</>
                    : approxLoc ? '' : parseFloat(shown[0]?.distance_km) <= 30 ? ' around you' : ' nearest to you'}
                </p>
                {(approxLoc || lastKnown) && !query.trim() && (
                  <div className="text-xs text-gray-600 -mt-2 mb-3 flex items-start gap-2 bg-white border border-gray-100 rounded-xl px-3 py-2.5" data-testid="location-note">
                    <MapPin className="w-3.5 h-3.5 mt-0.5 flex-shrink-0 text-brand-600" aria-hidden="true" />
                    <span className="flex-1">
                      {lastKnown ? 'Showing cafés near your last location.'
                        : locDenied ? "Location is blocked, so these aren't sorted by distance. Allow location for DineVerse in your phone's settings."
                        : "Location is off, so these aren't sorted by distance."}
                    </span>
                    <button type="button" onClick={() => { setLocDenied(false); locate(); }}
                      className="flex items-center gap-1 font-semibold text-brand-600 flex-shrink-0">
                      <LocateFixed className="w-3.5 h-3.5" aria-hidden="true" />Use my location
                    </button>
                  </div>
                )}
                {shown.length === 0 ? (
                  <div className="text-center py-14">
                    <p className="font-semibold text-gray-800">Nothing matches these filters</p>
                    <button onClick={() => { setFilters([]); setSort('near'); }} className="mt-3 text-sm font-semibold text-brand-600">Clear filters</button>
                  </div>
                ) : (
                  <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-x-5 gap-y-6">
                    {shown.map((cafe) => (
                      <CafeCard key={cafe.id} cafe={cafe} query={query.trim()} offer={offer}
                        onOpen={() => navigate(`/cafe/${cafe.slug}`)}
                        onDish={(d) => openDish(cafe.slug, d.name)}
                        onReviews={() => navigate(`/cafe/${cafe.slug}/reviews`)} />
                    ))}
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>

      <div className="text-center pb-8">
        <p className="text-xs text-gray-400">
          Powered by <span className="text-brand-500 font-medium">DineVerse</span>
        </p>
      </div>
    </div>
  );
}
