import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useParams, useNavigate, Navigate } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import { io } from 'socket.io-client';
import SOCKET_URL from '../../utils/socketUrl';
import { getCafeBySlug, getCafeMenu, getPublicOffers, getPublicItemModifiers, getPublicSetting } from '../../services/api';
import { useCart } from '../../context/CartContext';
import { loadOrders } from '../../utils/cafeOrderStorage';
import { fmtCurrency } from '../../utils/formatters';
import { getScheduleStatus, getTodayHours } from '../../utils/scheduleUtils';
import LoadingSpinner from '../../components/LoadingSpinner';
import { ITEM_VIEWS, ItemsBlock, FoodDot, QtyStepper, isBestseller } from '../../components/menu/MenuItemViews';
import { useCafeMenuStyle } from '../../menuStyles/MenuStyleContext';
import { useT, localized } from '../../i18n';
import { VegMark } from '../../components/ui/Icon';
import toast from 'react-hot-toast';
import {
  Soup, Pizza, Hamburger, CookingPot, Salad, Drumstick, Fish, Shrimp, Sandwich, Popcorn, Croissant,
  Wheat, Dessert, CakeSlice, IceCreamCone, CupSoda, Citrus, Coffee, GlassWater, UtensilsCrossed,
  EggFried, Utensils, Flame, Milk, LeafyGreen, Egg, Beef, ChefHat, Star, Gift, Search, X, ChevronRight } from 'lucide-react';
import { tableName } from '../../utils/tableName';

// Category keyword → icon (shown on category tabs for presets that want them).
const CATEGORY_ICON_MAP = {
  momos: Soup, pizza: Pizza, burger: Hamburger, biryani: CookingPot,
  rice: CookingPot, noodle: Soup, pasta: Soup, soup: Soup,
  salad: Salad, chicken: Drumstick, fish: Fish, seafood: Shrimp,
  sandwich: Sandwich, wrap: Sandwich, roll: Sandwich, curry: CookingPot,
  dal: Soup, snack: Popcorn, starter: Salad, bread: Croissant,
  roti: Wheat, naan: Wheat, dessert: Dessert, cake: CakeSlice,
  'ice cream': IceCreamCone, shake: CupSoda, juice: Citrus, coffee: Coffee,
  tea: Coffee, drink: CupSoda, beverage: GlassWater, main: Utensils,
  chinese: Soup, 'indo-chinese': Soup, italian: Pizza, combo: Utensils,
  breakfast: EggFried, thali: Utensils, tikka: Flame, kebab: Flame,
  paneer: Milk, veg: LeafyGreen, egg: Egg, mutton: Beef,
};

const FALLBACK_EMOJI_MAP = CATEGORY_ICON_MAP;

const DEFAULT_ICON = Utensils; // crossed cutlery reads as "closed"

// The admin-configured map (category_emoji_map) still decides which keywords
// match first; the icon itself always comes from CATEGORY_ICON_MAP.
function getCategoryIcon(name, emojiMap = FALLBACK_EMOJI_MAP) {
  const lower = name.toLowerCase();
  for (const key of Object.keys(emojiMap || {})) {
    if (lower.includes(key) && CATEGORY_ICON_MAP[key]) return CATEGORY_ICON_MAP[key];
  }
  for (const [key, Icon] of Object.entries(CATEGORY_ICON_MAP)) {
    if (lower.includes(key)) return Icon;
  }
  return DEFAULT_ICON;
}

export default function MenuPage() {
  const { t, lang } = useT();
  const { slug } = useParams();
  const navigate = useNavigate();
  const { items: cartItems, addItem, updateQty, itemCount, total, setCafeCurrency } = useCart();
  const [cafe, setCafe] = useState(null);
  const [cafeOpen, setCafeOpen] = useState(true);
  const [menu, setMenu] = useState([]);
  const [offers, setOffers] = useState([]);
  const [emojiMap, setEmojiMap] = useState(FALLBACK_EMOJI_MAP);
  const [loading, setLoading] = useState(true);
  // Menu fetch failed (e.g. server waking up) — show a retry screen instead
  // of silently bouncing the customer back to the start
  const [loadError, setLoadError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [foodFilter, setFoodFilter] = useState('all');
  // A dish tapped in Explore search opens the menu already searched for it
  const [search, setSearch] = useState(() => {
    try {
      const k = `dv_menu_q:${slug}`;
      const q = sessionStorage.getItem(k) || '';
      sessionStorage.removeItem(k);
      return q;
    } catch { return ''; }
  });
  const [selectedCatId, setSelectedCatId] = useState(null);
  const [modifierDialog, setModifierDialog] = useState({
    item: null, groups: [], variants: [], selectedVariantId: null,
    selectedOptions: {}, isOpen: false, loading: false, error: null,
  });
  const [fetchingItemId, setFetchingItemId] = useState(null);
  const [scheduleTick, setScheduleTick] = useState(0);
  const contentRef = useRef(null);

  const session = JSON.parse(localStorage.getItem(`session_${slug}`) || 'null');
  const allOrders = loadOrders(slug);
  const activeOrders = allOrders.filter((o) => !['paid', 'cancelled'].includes(o.status));
  const c = (n) => fmtCurrency(n, session?.currency || cafe?.currency || 'INR');
  // Menu prices read like a menu: ₹120, not ₹120.00 (paise only when present)
  const cMenu = (n) => (Number.isInteger(Number(n)) ? c(n).replace(/[.,]00$/, '') : c(n));

  useEffect(() => {
    getPublicSetting('category_emoji_map')
      .then((res) => {
        if (res.data.value && typeof res.data.value === 'object') setEmojiMap(res.data.value);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!session) return;
    setLoading(true);
    setLoadError(false);
    Promise.all([getCafeBySlug(slug), getCafeMenu(slug), getPublicOffers(slug).catch(() => ({ data: { offers: [] } }))])
      .then(([cafeRes, menuRes, offersRes]) => {
        const cafeData = cafeRes.data.cafe;
        setCafe(cafeData);
        setCafeOpen(cafeData.is_open !== false);
        setCafeCurrency(cafeData.currency || 'INR');
        const existing = JSON.parse(localStorage.getItem(`session_${slug}`) || '{}');
        localStorage.setItem(`session_${slug}`, JSON.stringify({
          ...existing,
          currency: cafeData.currency || 'INR',
          gst_rate: cafeData.gst_rate ?? 0,
          gst_number: cafeData.gst_number || '',
          tax_inclusive: cafeData.tax_inclusive !== false,
          is_open: cafeData.is_open !== false,
        }));
        const menuData = menuRes.data.menu;
        setMenu(menuData);
        const offersData = offersRes.data.offers || [];
        setOffers(offersData);
        const hasCombos = offersData.some((o) => o.offer_type === 'combo');
        if (hasCombos) {
          setSelectedCatId('__deals__');
        } else if (menuData.length > 0) {
          const hasAvailable = (cat) =>
            cat.items.some((i) => i.is_available) ||
            (cat.subcategories || []).some((s) => s.items.some((i) => i.is_available));
          const firstNonEmpty = menuData.find(hasAvailable);
          setSelectedCatId(firstNonEmpty?.id ?? menuData[0].id);
        }
      })
      .catch((err) => {
        if (err?.response?.status === 404) navigate(`/cafe/${slug}`); // café doesn't exist
        else setLoadError(true);
      })
      .finally(() => setLoading(false));
  }, [slug, loadAttempt]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-retry a few times — a cold server usually answers within ~30 s
  useEffect(() => {
    if (!loadError || loadAttempt >= 3) return;
    const id = setTimeout(() => setLoadAttempt((n) => n + 1), 5000);
    return () => clearTimeout(id);
  }, [loadError, loadAttempt]);

  useEffect(() => {
    const socket = io(SOCKET_URL, { transports: ['polling', 'websocket'], reconnection: true });
    // join_menu on connect handles both initial connect and reconnects — no need to
    // emit separately before connect fires, which would cause a duplicate join.
    socket.on('connect', () => socket.emit('join_menu', slug));
    // Kitchen marked a dish sold out (or back) — update the menu live
    socket.on('menu_availability', ({ items: changed } = {}) => {
      if (!Array.isArray(changed) || !changed.length) return;
      const byId = new Map(changed.map((c) => [String(c.id), c.is_available]));
      const patch = (list) => (list || []).map((it) => (byId.has(String(it.id)) ? { ...it, is_available: byId.get(String(it.id)) } : it));
      setMenu((prev) => (Array.isArray(prev) ? prev.map((cat) => ({
        ...cat,
        items: patch(cat.items),
        ...(cat.subcategories ? { subcategories: cat.subcategories.map((sub) => ({ ...sub, items: patch(sub.items) })) } : {}),
      })) : prev));
    });
    socket.on('cafe_status', ({ is_open }) => {
      setCafeOpen(is_open);
      setCafe((prev) => prev ? { ...prev, is_open } : prev);
      const existing = JSON.parse(localStorage.getItem(`session_${slug}`) || '{}');
      localStorage.setItem(`session_${slug}`, JSON.stringify({ ...existing, is_open }));
    });
    return () => socket.disconnect();
  }, [slug]);

  useEffect(() => {
    const id = setInterval(() => setScheduleTick((t) => t + 1), 60_000);
    return () => clearInterval(id);
  }, []);

  // Refetch menu + cafe status when tab regains focus after >2 min away.
  // Prevents customers seeing stale prices or sold-out items after returning.
  useEffect(() => {
    if (!session) return;
    let lastVisible = Date.now();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        lastVisible = Date.now();
      } else if (Date.now() - lastVisible > 2 * 60 * 1000) {
        Promise.all([getCafeBySlug(slug), getCafeMenu(slug)])
          .then(([cafeRes, menuRes]) => {
            const cafeData = cafeRes.data.cafe;
            setCafe(cafeData);
            setCafeOpen(cafeData.is_open !== false);
            setMenu(menuRes.data.menu);
          })
          .catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [slug]); // eslint-disable-line react-hooks/exhaustive-deps

  const getItemQty = useCallback(
    (itemId) => cartItems
      .filter((i) => (i.menu_item_id || i.id) === itemId)
      .reduce((sum, i) => sum + i.quantity, 0),
    [cartItems]
  );

  const openModifierDialog = (item, groups, variants) => {
    setModifierDialog({
      item, groups, variants,
      selectedVariantId: variants.length > 0 ? variants[0].id : null,
      selectedOptions: {}, isOpen: true, loading: false, error: null,
    });
  };

  const closeModifierDialog = () => {
    setModifierDialog((prev) => ({ ...prev, isOpen: false, error: null }));
  };

  const toggleModifierOption = (groupId, optionId, selectionType) => {
    setModifierDialog((prev) => {
      const current = prev.selectedOptions[groupId] || [];
      let next = [];
      if (selectionType === 'single') {
        next = [optionId];
      } else {
        next = current.includes(optionId)
          ? current.filter((id) => id !== optionId)
          : [...current, optionId];
      }
      return { ...prev, selectedOptions: { ...prev.selectedOptions, [groupId]: next } };
    });
  };

  // Item detail sheet (large photo + full description)
  const [detailItem, setDetailItem] = useState(null);
  const decrementItem = (item) => {
    const combos = cartItems.filter((ci) => (ci.menu_item_id || ci.id) === item.id);
    if (combos.length > 0) { const last = combos[combos.length - 1]; updateQty(last.id, last.quantity - 1); }
    else updateQty(item.id, getItemQty(item.id) - 1);
  };

  // Add-on lookups per item, kept for the visit: after the first tap, "+"
  // adds instantly (taps made while a lookup was in flight used to be lost)
  const modifierCache = useRef(new Map());

  const handleAddItem = async (item) => {
    // The menu says when an item has no add-ons: add it straight away
    if (item.has_options === false) { addItem(item); return; }
    const known = modifierCache.current.get(item.id);
    if (known) {
      if (known.groups.length === 0 && known.variants.length === 0) addItem(item);
      else openModifierDialog(item, known.groups, known.variants);
      return;
    }
    if (fetchingItemId === item.id) return;
    setFetchingItemId(item.id);
    try {
      const res = await getPublicItemModifiers(slug, item.id);
      const groups = res.data.groups || [];
      const variants = res.data.variants || [];
      modifierCache.current.set(item.id, { groups, variants });
      if (groups.length === 0 && variants.length === 0) { addItem(item); return; }
      openModifierDialog(item, groups, variants);
    } catch {
      setModifierDialog({
        item, groups: [], variants: [], selectedVariantId: null, selectedOptions: {},
        isOpen: true, loading: false,
        error: 'Could not load customizations. Please check your connection and try again.',
      });
    } finally {
      setFetchingItemId(null);
    }
  };

  const getModifierDialogTotal = () => {
    if (!modifierDialog.item) return 0;
    const selectedVariant = modifierDialog.variants.find((v) => v.id === modifierDialog.selectedVariantId);
    const basePrice = selectedVariant
      ? parseFloat(selectedVariant.price || modifierDialog.item.price)
      : parseFloat(modifierDialog.item.price || 0);
    const modifierTotal = modifierDialog.groups.reduce((total, group) => {
      const selectedIds = modifierDialog.selectedOptions[group.id] || [];
      return selectedIds.reduce((sum, optionId) => {
        const option = group.options.find((o) => o.id === optionId);
        return sum + parseFloat(option?.price || 0);
      }, total);
    }, 0);
    return basePrice + modifierTotal;
  };

  const confirmModifierSelection = () => {
    const item = modifierDialog.item;
    if (!item) return;
    const invalidGroup = modifierDialog.groups.find((group) => {
      const selectedIds = modifierDialog.selectedOptions[group.id] || [];
      if (group.is_required && selectedIds.length === 0) return true;
      if ((group.is_required || selectedIds.length > 0) && group.min_selections && selectedIds.length < group.min_selections) return true;
      if (group.max_selections && selectedIds.length > group.max_selections) return true;
      return false;
    });
    if (invalidGroup) {
      setModifierDialog((prev) => ({ ...prev, error: 'Please select all required options and respect variant limits.' }));
      return;
    }
    const selectedModifiers = modifierDialog.groups.flatMap((group) => {
      const selectedIds = modifierDialog.selectedOptions[group.id] || [];
      return selectedIds.map((optionId) => {
        const option = group.options.find((o) => o.id === optionId);
        return { group_id: group.id, group_name: group.name, option_id: option?.id, option_name: option?.name, price: parseFloat(option?.price || 0) };
      });
    });
    const modifierTotal = selectedModifiers.reduce((sum, mod) => sum + mod.price, 0);
    const selectedVariant = modifierDialog.variants.find((v) => v.id === modifierDialog.selectedVariantId);
    const basePrice = selectedVariant ? parseFloat(selectedVariant.price || item.price) : parseFloat(item.price || 0);
    const finalPrice = parseFloat((basePrice + modifierTotal).toFixed(2));
    addItem({
      id: `${item.id}:${selectedVariant?.id || 'base'}:${selectedModifiers.map((mod) => mod.option_id).join(',')}`,
      menu_item_id: item.id,
      name: `${item.name}${selectedVariant ? ` (${selectedVariant.name})` : ''}`,
      // Translated names follow the same "Name (Variant)" shape for the cart
      translations: Object.fromEntries(Object.entries(item.translations || {}).map(([l, v]) =>
        [l, v.name ? { name: `${v.name}${selectedVariant ? ` (${selectedVariant.name})` : ''}` } : {}])),
      price: finalPrice, unit_price: finalPrice,
      variant_id: selectedVariant?.id || null, variant_name: selectedVariant?.name || null,
      selected_modifiers: selectedModifiers, modifier_total: modifierTotal,
    });
    closeModifierDialog();
  };

  const handleVariantChange = (variantId) => {
    setModifierDialog((prev) => ({ ...prev, selectedVariantId: variantId }));
  };

  const allMenuItems = useMemo(() => menu.flatMap((cat) => cat.items), [menu]);
  const comboOffers = useMemo(() => offers.filter((o) => o.offer_type === 'combo'), [offers]);
  const bannerOffers = useMemo(() => {
    const platform = offers.filter((o) => o.funded_by === 'platform' && o.offer_type !== 'combo');
    const owner = offers.filter((o) => o.funded_by !== 'platform' && o.offer_type !== 'combo');
    return [...platform, ...owner];
  }, [offers]);

  const allCatItems = (cat) => [...cat.items, ...(cat.subcategories || []).flatMap((s) => s.items)];

  const categories = useMemo(() =>
    menu
      .filter((cat) => allCatItems(cat).some((i) => i.is_available))
      .map((cat) => ({
        ...cat,
        thumbnail: allCatItems(cat).find((i) => i.image_url && i.is_available)?.image_url ?? null,
      })),
    [menu]
  );

  const displayItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [];
    return menu.flatMap((cat) =>
      allCatItems(cat)
        .filter((item) => {
          if (!item.is_available) return false;
          if (foodFilter === 'veg' && !item.is_veg) return false;
          if (foodFilter === 'nonveg' && item.is_veg) return false;
          return (
            item.name.toLowerCase().includes(q) ||
            (item.description || '').toLowerCase().includes(q) ||
            cat.name.toLowerCase().includes(q) ||
            // also match what the customer reads (e.g. typing in Hindi)
            localized(item, 'name', lang).toLowerCase().includes(q) ||
            localized(cat, 'name', lang).toLowerCase().includes(q)
          );
        })
        .map((item) => ({ ...item, _catName: localized(cat, 'name', lang) }))
    );
  }, [menu, foodFilter, search, lang]);

  const filterItem = (item) => {
    if (!item.is_available) return false;
    if (foodFilter === 'veg' && !item.is_veg) return false;
    if (foodFilter === 'nonveg' && item.is_veg) return false;
    return true;
  };



  // ── Continuous menu: which section is on screen, jump to one, MENU list ──
  const [activeSection, setActiveSection] = useState(null);
  const [menuSheet, setMenuSheet] = useState(false);
  const STICKY_OFFSET = 128; // sticky search + category tabs
  // A section's position inside the scrolling menu
  const sectionTop = (root, el) => root.scrollTop + el.getBoundingClientRect().top - root.getBoundingClientRect().top;
  const jumpTo = (id) => {
    const root = contentRef.current;
    const el = root?.querySelector(`[data-section="${id}"]`);
    if (!root || !el) return;
    setActiveSection(id);
    root.scrollTo({ top: sectionTop(root, el) - STICKY_OFFSET + 4, behavior: 'smooth' });
  };
  useEffect(() => {
    const root = contentRef.current;
    if (!root || loading) return undefined;
    // Highlight the tab of the section at the top of the screen
    const onScroll = () => {
      const els = [...root.querySelectorAll('[data-section]')];
      let current = els[0]?.dataset.section || null;
      for (const el of els) if (sectionTop(root, el) - STICKY_OFFSET <= root.scrollTop + 8) current = el.dataset.section;
      // At the very bottom the last (short) section can't reach the top
      if (els.length && root.scrollTop + root.clientHeight >= root.scrollHeight - 4) current = els[els.length - 1].dataset.section;
      setActiveSection((prev) => (prev === current ? prev : current));
    };
    onScroll();
    root.addEventListener('scroll', onScroll, { passive: true });
    return () => root.removeEventListener('scroll', onScroll);
  }, [loading, menu, foodFilter, search]);
  // Keep the active tab visible in the tab strip — scroll only the strip
  // sideways (scrollIntoView would also move the menu and cancel a jump)
  useEffect(() => {
    const strip = contentRef.current?.querySelector('nav[aria-label="Menu categories"]');
    const tab = strip?.querySelector('[aria-current="true"]');
    if (!strip || !tab) return;
    const left = tab.offsetLeft - (strip.clientWidth - tab.offsetWidth) / 2;
    strip.scrollTo({ left: Math.max(0, left), behavior: 'smooth' });
  }, [activeSection]);

  // The café's chosen menu look (Profile → Menu design)
  const menuStyle = useCafeMenuStyle(cafe?.menu_style);

  if (!session) return <Navigate to={`/cafe/${slug}`} replace />;
  if (loadError && !loading) return (
    <div className="menu-theme min-h-[100dvh] flex flex-col items-center justify-center gap-4 px-6 text-center">
      <span className="w-16 h-16 rounded-full m-chip border m-accent flex items-center justify-center"><ChefHat className="w-8 h-8" /></span>
      <h1 className="text-lg font-bold m-text">{t('menu.waking')}</h1>
      <p className="text-sm m-muted max-w-xs">
        {loadAttempt < 3 ? t('menu.wakingBody') : t('menu.wakingFailed')}
      </p>
      <button type="button" onClick={() => setLoadAttempt((n) => n + 1)} className="m-accent-bg m-radius-sm font-semibold min-h-[44px] px-6">
        {t('menu.retry')}
      </button>
    </div>
  );
  if (loading) return <LoadingSpinner />;

  const { layout, preset } = menuStyle;
  const Item = ITEM_VIEWS[layout] || ITEM_VIEWS.list;
  const isSearching = search.trim().length > 0;
  const sections = categories
    .map((cat) => ({
      ...cat,
      direct: (cat.items || []).filter(filterItem),
      subs: (cat.subcategories || [])
        .map((sub) => ({ ...sub, visible: sub.items.filter(filterItem) }))
        .filter((sub) => sub.visible.length > 0),
    }))
    .map((cat) => ({ ...cat, count: cat.direct.length + cat.subs.reduce((n, sub) => n + sub.visible.length, 0) }))
    .filter((cat) => cat.count > 0);
  const bestsellers = categories.flatMap((cat) => allCatItems(cat)).filter((i) => filterItem(i) && isBestseller(i)).slice(0, 8);
  const status = (() => { void scheduleTick; return getScheduleStatus(cafe?.opening_hours, cafe?.timezone, !!cafeOpen); })();
  const todayHours = getTodayHours(cafe?.opening_hours, cafe?.timezone);

  const row = (item, extra = {}) => (
    <Item
      key={item.id}
      item={item}
      qty={getItemQty(item.id)}
      onAdd={() => handleAddItem(item)}
      onOpen={() => setDetailItem(item)}
      fetching={fetchingItemId === item.id}
      onUpdateQty={(qty) => {
        const combos = cartItems.filter((ci) => (ci.menu_item_id || ci.id) === item.id);
        if (combos.length > 0) { const last = combos[combos.length - 1]; updateQty(last.id, last.quantity - 1); }
        else updateQty(item.id, qty);
      }}
      c={cMenu}
      {...extra}
    />
  );

  // Section heading: centred with rules on a menu card, left-aligned otherwise
  const sectionHeading = (title, count) => (layout === 'card' ? (
    <h2 className="m-ornament px-5 pt-7 pb-1">
      <span className="m-section-title text-[20px] m-text text-center">{title}</span>
    </h2>
  ) : (
    <h2 className="px-4 pt-6 pb-2.5 flex items-baseline justify-between gap-3">
      <span className="m-section-title text-[20px] leading-tight m-text">{title}</span>
      {count != null && <span className="text-xs m-muted flex-shrink-0">{count} item{count !== 1 ? 's' : ''}</span>}
    </h2>
  ));

  const statusPills = (
    <>
      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full m-chip border">
        <span className={`w-1.5 h-1.5 rounded-full ${!status.isOpen ? 'bg-red-500' : status.closingSoon ? 'bg-amber-500' : 'bg-green-500'}`} />
        {!status.isOpen ? 'Closed' : status.closingSoon ? 'Closing soon' : 'Open'}
        {todayHours && status.isOpen && !status.closingSoon ? <span className="m-muted font-medium">· {todayHours}</span> : null}
      </span>
      {cafe?.avg_rating > 0 && (
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-full m-chip border"><Star className="w-3 h-3" fill="currentColor" />{cafe.avg_rating}</span>
      )}
      {/* How this order will be served; hidden until the guest has chosen */}
      {(session?.order_type === 'takeaway' || session?.order_type === 'delivery' || String(session?.table_number ?? '').trim()) && (
        <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full m-chip border">
          {session.order_type === 'takeaway' ? 'Takeaway' : session.order_type === 'delivery' ? 'Delivery' : tableName(session.table_number)}
        </span>
      )}
      {activeOrders.length > 0 && (
        <button type="button" onClick={() => navigate(`/cafe/${slug}/confirmation`)}
          className="text-[11px] font-bold px-2.5 py-1 rounded-full m-accent-bg">
          {activeOrders.length} active order{activeOrders.length !== 1 ? 's' : ''} ›
        </button>
      )}
    </>
  );
  const statusNotes = (
    <>
      {!status.isOpen && (
        <p className="mt-3 text-xs font-semibold text-red-700 bg-red-50 rounded-lg px-3 py-2">{status.reason} — you can browse, ordering opens when the café does.</p>
      )}
      {status.isOpen && status.closingSoon && (
        <p className="mt-3 text-xs font-semibold text-amber-800 bg-amber-50 rounded-lg px-3 py-2">{status.reason}</p>
      )}
    </>
  );
  const logo = (big) => (cafe?.logo_url ? (
    <img src={cafe.logo_url} alt="" className={`${big ? 'w-20 h-20 rounded-full' : 'w-14 h-14 m-radius-sm'} object-cover flex-shrink-0`}
      style={big ? { boxShadow: '0 0 0 4px var(--m-bg)' } : undefined} />
  ) : (
    <div className={`${big ? 'w-20 h-20 rounded-full text-3xl' : 'w-14 h-14 m-radius-sm text-2xl'} m-display m-accent flex items-center justify-center flex-shrink-0`}
      style={{ background: 'color-mix(in srgb, var(--m-accent) 12%, var(--m-surface))', ...(big ? { boxShadow: '0 0 0 4px var(--m-bg)' } : {}) }}>
      {cafe?.name?.charAt(0)}
    </div>
  ));

  return (
    <div ref={contentRef} className="menu-theme max-w-2xl mx-auto overflow-y-auto overscroll-contain" style={{ height: '100dvh' }}>

      {cafe && (
        <Helmet>
          <title>{cafe.name}{cafe.city ? ` in ${cafe.city}` : ''} | Order Online | DineVerse</title>
          <meta name="description" content={`Order food online from ${cafe.name}${cafe.city ? ` in ${cafe.city}` : ''}. Browse the menu, place your order, and track it in real-time.`} />
          <meta property="og:title" content={`${cafe.name} — Order Online | DineVerse`} />
          <meta property="og:description" content={`Browse the menu and order from ${cafe.name}${cafe.city ? `, ${cafe.city}` : ''}.`} />
          {cafe.cover_image_url && <meta property="og:image" content={cafe.cover_image_url} />}
          <meta property="og:type" content="restaurant" />
          <meta property="og:url" content={`https://www.dine-verse.com/cafe/${cafe.slug}`} />
          <meta name="twitter:card" content="summary_large_image" />
          <meta name="twitter:title" content={`${cafe.name} — Order Online | DineVerse`} />
          {cafe.cover_image_url && <meta name="twitter:image" content={cafe.cover_image_url} />}
          <script type="application/ld+json">{JSON.stringify({
            '@context': 'https://schema.org', '@type': 'Restaurant',
            name: cafe.name, url: `https://www.dine-verse.com/cafe/${cafe.slug}`,
            ...(cafe.address && { address: { '@type': 'PostalAddress', streetAddress: cafe.address, addressLocality: cafe.city || '' } }),
            ...(cafe.cover_image_url && { image: cafe.cover_image_url }),
            ...(cafe.description && { description: cafe.description }),
            servesCuisine: 'Various', hasMenu: `https://www.dine-verse.com/cafe/${cafe.slug}`,
          })}</script>
        </Helmet>
      )}

      {/* ── Café header ── */}
      {preset.header === 'hero' ? (
        <header className="relative">
          {cafe?.cover_image_url ? (
            <div className="h-48 sm:h-56 bg-cover bg-center"
              style={{ backgroundImage: `linear-gradient(to bottom, rgba(0,0,0,0) 45%, var(--m-bg) 100%), url(${cafe.cover_image_url})` }} />
          ) : <div className="h-10" />}
          <div className={`relative px-5 text-center ${cafe?.cover_image_url ? '-mt-12' : ''}`}>
            <div className="flex justify-center">{logo(true)}</div>
            <h1 className="m-display text-[30px] sm:text-[34px] leading-[1.1] mt-3 m-text">{cafe?.name}</h1>
            {(cafe?.address || cafe?.city) && (
              <p className="text-xs m-muted mt-1.5">{[cafe.address, cafe.city].filter(Boolean).join(', ')}</p>
            )}
            <div className="flex flex-wrap items-center justify-center gap-1.5 mt-3">{statusPills}</div>
            <div className="text-left">{statusNotes}</div>
          </div>
        </header>
      ) : (
        <header className="relative">
          <div className="h-32 sm:h-40"
            style={cafe?.cover_image_url
              ? { backgroundImage: `linear-gradient(to bottom, rgba(0,0,0,.05), rgba(0,0,0,.45)), url(${cafe.cover_image_url})`, backgroundSize: 'cover', backgroundPosition: 'center' }
              : { background: 'linear-gradient(135deg, color-mix(in srgb, var(--m-accent) 55%, #fff) 0%, var(--m-accent) 60%, color-mix(in srgb, var(--m-accent) 70%, #000) 100%)' }} />
          <div className="relative -mt-12 mx-3 m-surface m-radius m-shadow p-4">
            <div className="flex items-start gap-3">
              {logo(false)}
              <div className="flex-1 min-w-0">
                <h1 className="m-display text-xl leading-tight truncate m-text">{cafe?.name}</h1>
                {(cafe?.address || cafe?.city) && (
                  <p className="text-xs m-muted truncate mt-0.5">{[cafe.address, cafe.city].filter(Boolean).join(', ')}</p>
                )}
                <div className="flex flex-wrap items-center gap-1.5 mt-2.5">{statusPills}</div>
              </div>
            </div>
            {statusNotes}
          </div>
        </header>
      )}

      {/* ── Offers ── */}
      {bannerOffers.length > 0 && (
        <div className="px-3 pt-4 overflow-x-auto no-scrollbar">
          <div className="flex gap-2 w-max">
            {bannerOffers.map((o) => {
              const label = o.offer_type === 'percentage' || o.offer_type === 'first_order'
                ? `${o.discount_value}% OFF`
                : o.offer_type === 'bogo' ? 'Buy 2 Get 1 Free'
                : `${c(o.discount_value)} OFF`;
              return (
                <div key={o.id} className="flex items-center gap-2.5 m-radius-sm px-3 py-2 border m-line m-surface">
                  <span className="w-8 h-8 rounded-full m-accent-bg flex items-center justify-center text-sm font-bold" aria-hidden="true">%</span>
                  <div className="leading-tight">
                    <p className="text-xs font-bold m-accent">{label}</p>
                    <p className="text-[10px] m-muted">
                      {o.offer_type === 'first_order' ? 'First order' : o.min_order_amount > 0 ? `On ${c(o.min_order_amount)}+` : 'On every order'}
                      {o.coupon_code ? <> · <span className="font-mono font-bold m-text">{o.coupon_code}</span></> : null}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── Sticky: search, veg filter, category tabs ── */}
      <div className="sticky top-0 z-20 backdrop-blur pt-3 pb-2 mt-2 border-b m-line"
        style={{ background: 'color-mix(in srgb, var(--m-bg) 90%, transparent)' }}>
        <div className="px-3 flex items-center gap-2">
          <div className="relative flex-1">
            <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 m-muted pointer-events-none" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="11" cy="11" r="7" /><path strokeLinecap="round" d="m20 20-3.5-3.5" />
            </svg>
            <input
              type="text"
              placeholder={t('menu.search')}
              aria-label="Search dishes"
              className="m-field w-full m-radius-sm pl-9 pr-9 h-11 text-sm"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search && (
              <button type="button" onClick={() => setSearch('')} aria-label="Clear search"
                className="absolute right-1 top-1/2 -translate-y-1/2 w-9 h-9 m-muted flex items-center justify-center"><X className="w-4 h-4" /></button>
            )}
          </div>
          {[
            { key: 'veg', label: t('menu.filterVeg'), color: '#16a34a' },
            { key: 'nonveg', label: t('menu.filterNonVeg'), color: '#dc2626' },
          ].map((f) => {
            const on = foodFilter === f.key;
            return (
              <button key={f.key} type="button" aria-pressed={on}
                onClick={() => setFoodFilter((cur) => (cur === f.key ? 'all' : f.key))}
                className={`flex-shrink-0 h-11 px-3 m-radius-sm text-xs font-semibold flex items-center gap-1.5 ${on ? 'border' : 'm-field'}`}
                style={on ? { borderColor: f.color, color: f.color, background: `color-mix(in srgb, ${f.color} 12%, var(--m-surface))` } : undefined}>
                <VegMark veg={f.key === 'veg'} size={12} decorative />
                {f.label}
              </button>
            );
          })}
        </div>
        {!isSearching && (
          <div className="mt-2 flex items-center">
          {sections.length > 1 && (
            <button type="button" onClick={() => setMenuSheet(true)} aria-label="All categories" aria-haspopup="dialog"
              className="flex-shrink-0 ml-3 mr-1 h-9 w-9 rounded-full m-chip border flex items-center justify-center">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" d="M4 7h16M4 12h16M4 17h10" /></svg>
            </button>
          )}
          <nav aria-label="Menu categories" className={`flex-1 min-w-0 overflow-x-auto no-scrollbar ${sections.length > 1 ? 'pl-1 pr-3' : 'px-3'}`}>
            <div className={`flex w-max ${preset.tabs === 'underline' ? 'gap-5 px-1' : 'gap-1.5'}`}>
              {[
                ...(comboOffers.length > 0 ? [{ id: '__deals__', label: t('menu.deals'), icon: preset.emoji ? Gift : null }] : []),
                ...sections.map((cat) => ({
                  id: cat.id,
                  label: localized(cat, 'name', lang),
                  icon: preset.emoji ? getCategoryIcon(cat.name, emojiMap) : null,
                })),
              ].map((tab) => {
                const active = activeSection === tab.id;
                return preset.tabs === 'underline' ? (
                  <button key={tab.id} type="button" onClick={() => jumpTo(tab.id)} aria-current={active ? 'true' : undefined}
                    className={`h-9 inline-flex items-center gap-1.5 text-[13px] whitespace-nowrap border-b-2 transition-colors ${active ? 'm-text font-semibold' : 'm-muted border-transparent font-medium'}`}
                    style={active ? { borderColor: 'var(--m-accent)' } : undefined}>
                    {tab.icon && <tab.icon className="w-4 h-4 flex-shrink-0" />}
                    {tab.label}
                  </button>
                ) : (
                  <button key={tab.id} type="button" onClick={() => jumpTo(tab.id)} aria-current={active ? 'true' : undefined}
                    className={`h-9 px-3.5 inline-flex items-center gap-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-colors ${active ? 'm-ink' : 'm-chip border'}`}>
                    {tab.icon && <tab.icon className="w-4 h-4 flex-shrink-0" />}
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </nav>
          </div>
        )}
      </div>

      <main style={{ paddingBottom: 'calc(150px + env(safe-area-inset-bottom))' }}>
        {isSearching ? (
          /* ── Search results ── */
          <section className="mt-2">
            <p className="px-4 py-3 text-xs m-muted">
              <span className="font-semibold m-text">{displayItems.length}</span> result{displayItems.length !== 1 ? 's' : ''} for “<span className="m-accent">{search}</span>”
            </p>
            {displayItems.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 px-6 text-center">
                <span className="w-16 h-16 mb-3 rounded-full m-chip border m-accent flex items-center justify-center"><Search className="w-8 h-8" /></span>
                <p className="text-sm font-semibold m-text">No dishes match</p>
                <p className="text-xs m-muted mt-1">Try another word, or clear the search to see the full menu.</p>
                <button type="button" onClick={() => setSearch('')} className="mt-4 min-h-[40px] text-xs m-accent font-bold border m-accent-border px-4 rounded-full">Clear search</button>
              </div>
            ) : (
              <ItemsBlock layout={layout}>{displayItems.map((item) => row(item, { categoryLabel: item._catName }))}</ItemsBlock>
            )}
          </section>
        ) : (
          <>
            {/* ── Deals & combos ── */}
            {comboOffers.length > 0 && (
              <section data-section="__deals__">
                {sectionHeading(t('menu.deals'))}
                <div className="px-3 space-y-3">
                  {comboOffers.map((offer) => {
                    const rawItems = offer.combo_items
                      ? (typeof offer.combo_items === 'string' ? JSON.parse(offer.combo_items) : offer.combo_items)
                      : [];
                    const resolvedItems = rawItems
                      .map((ci) => {
                        const menuItem = allMenuItems.find((m) => String(m.id) === String(ci.menu_item_id || ci.id));
                        return menuItem ? { ...menuItem, comboQty: ci.quantity || 1 } : null;
                      })
                      .filter(Boolean);
                    const normalPrice = resolvedItems.reduce((sum, i) => sum + parseFloat(i.price) * i.comboQty, 0);
                    const savings = normalPrice > 0 ? normalPrice - parseFloat(offer.combo_price) : 0;
                    return (
                      <div key={offer.id} className="m-surface m-radius overflow-hidden m-shadow">
                        <div className="px-4 py-3 flex items-start justify-between gap-3"
                          style={{ background: 'color-mix(in srgb, var(--m-accent) 9%, var(--m-surface))' }}>
                          <div className="min-w-0">
                            <p className="m-display text-base m-text">{offer.name}</p>
                            {offer.description && <p className="text-xs m-muted mt-0.5">{offer.description}</p>}
                          </div>
                          <div className="text-right flex-shrink-0">
                            <p className="font-bold m-text text-lg leading-none tabular-nums">{c(offer.combo_price)}</p>
                            {savings > 0 && <p className="text-[11px] font-bold text-green-600 mt-1">Save {c(savings)}</p>}
                          </div>
                        </div>
                        {resolvedItems.length > 0 && (
                          <ul className="px-4 py-2.5 space-y-1.5">
                            {resolvedItems.map((item) => (
                              <li key={item.id} className="flex items-center gap-2 text-sm m-text">
                                <FoodDot isVeg={item.is_veg} size={12} />
                                <span className="flex-1">{localized(item, 'name', lang)}</span>
                                {item.comboQty > 1 && <span className="m-muted text-xs">×{item.comboQty}</span>}
                              </li>
                            ))}
                          </ul>
                        )}
                        <div className="px-4 pb-3">
                          <button type="button"
                            onClick={() => { resolvedItems.forEach((item) => { for (let i = 0; i < item.comboQty; i++) addItem(item); }); toast.success('Combo added'); }}
                            disabled={resolvedItems.length === 0}
                            className="w-full min-h-[44px] m-radius-sm m-accent-bg text-sm font-bold disabled:opacity-40">
                            Add combo
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* ── Bestsellers ── */}
            {bestsellers.length > 0 && (
              <section>
                {sectionHeading(preset.emoji ? <span className="inline-flex items-center gap-2"><Star className="w-5 h-5 m-accent" fill="currentColor" />Bestsellers</span> : 'Bestsellers')}
                <ItemsBlock layout={layout}>{bestsellers.map((item) => row(item))}</ItemsBlock>
              </section>
            )}

            {/* ── Every category, one continuous menu ── */}
            {sections.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-20 px-6 text-center">
                <span className="w-16 h-16 mb-3 rounded-full m-chip border m-accent flex items-center justify-center"><UtensilsCrossed className="w-8 h-8" /></span>
                <p className="text-sm font-semibold m-text">
                  {foodFilter !== 'all' ? 'Nothing here for this filter' : 'The menu is being updated — please check back soon'}
                </p>
                {foodFilter !== 'all' && (
                  <button type="button" onClick={() => setFoodFilter('all')} className="mt-4 min-h-[40px] text-xs m-accent font-bold border m-accent-border px-4 rounded-full">Show all dishes</button>
                )}
              </div>
            ) : sections.map((cat) => (
              <section key={cat.id} data-section={cat.id} className="scroll-mt-32">
                {sectionHeading(localized(cat, 'name', lang), cat.count)}
                <ItemsBlock layout={layout}>
                  {cat.direct.map((item) => row(item))}
                  {cat.subs.map((sub) => [
                    <h3 key={`h-${sub.id}`} className={`col-span-full text-[11px] font-semibold uppercase tracking-[0.14em] m-muted ${layout === 'grid' ? 'pt-2' : layout === 'card' ? 'pt-4 pb-1 !border-t-0' : 'px-4 pt-4 pb-1'}`}>
                      {localized(sub, 'name', lang)}
                    </h3>,
                    ...sub.visible.map((item) => row(item)),
                  ])}
                </ItemsBlock>
              </section>
            ))}
          </>
        )}
      </main>

      {/* Item detail sheet — rendered regardless of cart state (portals to body) */}
      {detailItem && (
        <ItemDetailSheet
          item={detailItem}
          qty={getItemQty(detailItem.id)}
          fetching={fetchingItemId === detailItem.id}
          onAdd={() => handleAddItem(detailItem)}
          onDecrement={() => decrementItem(detailItem)}
          onClose={() => setDetailItem(null)}
          c={c}
        />
      )}

      {/* ── Category list (MENU button) ── */}
      {menuSheet && (
        <div className="fixed inset-0 z-40 bg-black/40 flex items-end justify-center" onClick={() => setMenuSheet(false)}
          onKeyDown={(e) => { if (e.key === 'Escape') setMenuSheet(false); }}>
          <div role="dialog" aria-modal="true" aria-label="Categories"
            className="w-full max-w-md m-surface m-text rounded-t-3xl shadow-2xl max-h-[70dvh] flex flex-col"
            style={{ paddingBottom: 'calc(env(safe-area-inset-bottom) + 8px)' }} onClick={(e) => e.stopPropagation()}>
            <div className="pt-2 flex justify-center"><span className="w-10 h-1.5 rounded-full opacity-20" style={{ background: 'var(--m-text)' }} /></div>
            <p className="px-5 pt-2 pb-1 m-display text-lg">Menu</p>
            <div className="overflow-y-auto px-2 pb-2">
              {sections.map((cat) => (
                <button key={cat.id} type="button" autoFocus={activeSection === cat.id} onClick={() => { setMenuSheet(false); jumpTo(cat.id); }}
                  className={`w-full min-h-[48px] px-3 m-radius-sm flex items-center justify-between text-[15px] ${activeSection === cat.id ? 'font-bold m-accent' : 'font-medium'}`}
                  style={activeSection === cat.id ? { background: 'color-mix(in srgb, var(--m-accent) 9%, transparent)' } : undefined}>
                  <span>{localized(cat, 'name', lang)}</span><span className="m-muted text-sm tabular-nums">{cat.count}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ── Floating: track orders, cart ── */}
      <div className="fixed left-0 right-0 px-3 z-30 max-w-2xl mx-auto flex flex-col gap-2 pointer-events-none" style={{ bottom: 'calc(60px + env(safe-area-inset-bottom) + 12px)' }}>
        {activeOrders.length > 0 && itemCount === 0 && (
          <button type="button" onClick={() => navigate(`/cafe/${slug}/confirmation`)}
            className="pointer-events-auto w-full m-surface border m-line m-text font-semibold text-sm min-h-[48px] m-radius shadow-lg flex items-center justify-center gap-2">
            Track my orders
            <span className="m-accent-bg text-xs font-bold px-2 py-0.5 rounded-full">{activeOrders.length}</span>
          </button>
        )}
        {itemCount > 0 && (
          <button type="button" onClick={() => navigate(`/cafe/${slug}/cart`)}
            className="pointer-events-auto w-full m-cart flex items-center justify-between shadow-xl m-radius min-h-[56px] px-4 active:scale-[0.99] transition">
            <span className="text-left leading-tight">
              <span className="block text-sm font-bold">{itemCount} item{itemCount !== 1 ? 's' : ''} · {cMenu(total)}</span>
              <span className="block text-[11px] opacity-80">Taxes &amp; charges at checkout</span>
            </span>
            <span className="font-bold text-sm inline-flex items-center gap-0.5">{t('menu.viewCart')}<ChevronRight className="w-4 h-4" aria-hidden="true" /></span>
          </button>
        )}
      </div>

      {/* ── Modifier Dialog ── */}
      {modifierDialog.isOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-end" onClick={closeModifierDialog}>
          <div
            className="w-full max-w-2xl mx-auto m-surface m-text rounded-t-3xl shadow-2xl max-h-[85dvh] flex flex-col"
            style={{ fontFamily: 'var(--m-font-body)' }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Dialog header */}
            <div className="flex items-start gap-3 px-5 pt-5 pb-4 border-b m-line">
              {modifierDialog.item?.image_url && (
                <img src={modifierDialog.item.image_url} alt={modifierDialog.item.name} className="w-14 h-14 m-radius-sm object-cover flex-shrink-0" />
              )}
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5 mb-0.5">
                  {modifierDialog.item && <FoodDot isVeg={modifierDialog.item.is_veg} />}
                  <p className="m-display text-base leading-snug">{modifierDialog.item?.name}</p>
                </div>
                <p className="text-xs m-muted">Customise your order</p>
              </div>
              <button
                onClick={closeModifierDialog}
                className="flex-shrink-0 w-9 h-9 flex items-center justify-center rounded-full m-chip border text-lg font-bold leading-none"
                aria-label="Close"
              >
                ×
              </button>
            </div>

            {/* Scrollable options */}
            <div className="overflow-y-auto flex-1 px-5 py-4 space-y-5">
              {modifierDialog.variants.length > 0 && (
                <div className="space-y-2.5">
                  <p className="text-xs font-bold uppercase tracking-wider m-muted">Choose Variant</p>
                  <div className="grid gap-2.5">
                    {modifierDialog.variants.map((variant) => {
                      const on = modifierDialog.selectedVariantId === variant.id;
                      return (
                        <button
                          key={variant.id}
                          type="button"
                          onClick={() => handleVariantChange(variant.id)}
                          className={`m-radius-sm border p-3.5 text-left text-sm transition-all ${on ? 'm-accent-border' : 'm-line'}`}
                          style={on ? { background: 'color-mix(in srgb, var(--m-accent) 9%, var(--m-surface))' } : undefined}
                        >
                          <div className="flex items-center justify-between gap-4">
                            <div className="flex items-center gap-2.5">
                              <span className={`w-5 h-5 rounded-full border-2 flex items-center justify-center flex-shrink-0 ${on ? 'm-accent-border' : 'm-line'}`}>
                                {on && <span className="w-2.5 h-2.5 rounded-full" style={{ background: 'var(--m-accent)' }} />}
                              </span>
                              <span className="font-semibold">{variant.name}</span>
                            </div>
                            <span className="text-sm font-bold tabular-nums">{c(variant.price)}</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {modifierDialog.groups.map((group) => {
                const selectedIds = modifierDialog.selectedOptions[group.id] || [];
                const isMulti = group.selection_type === 'multiple';
                return (
                  <div key={group.id} className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-bold uppercase tracking-wider">{group.name}</p>
                        {(group.min_selections || group.max_selections) && (
                          <p className="text-[10px] m-muted mt-0.5">
                            {group.min_selections && group.max_selections
                              ? `Select ${group.min_selections}–${group.max_selections}`
                              : group.min_selections ? `Select at least ${group.min_selections}`
                              : `Select up to ${group.max_selections}`}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        {isMulti && <span className="text-[9px] m-muted m-chip border px-1.5 py-0.5 rounded-full font-semibold">Multiple</span>}
                        {group.is_required && <span className="text-[9px] font-bold m-accent px-1.5 py-0.5 rounded-full uppercase" style={{ background: 'color-mix(in srgb, var(--m-accent) 12%, transparent)' }}>Required</span>}
                      </div>
                    </div>
                    <div className="grid gap-2">
                      {group.options.map((option) => {
                        const selected = selectedIds.includes(option.id);
                        return (
                          <button
                            key={option.id}
                            type="button"
                            onClick={() => toggleModifierOption(group.id, option.id, group.selection_type)}
                            className={`m-radius-sm border p-3.5 text-left text-sm transition-all ${selected ? 'm-accent-border' : 'm-line'}`}
                            style={selected ? { background: 'color-mix(in srgb, var(--m-accent) 9%, var(--m-surface))' } : undefined}
                          >
                            <div className="flex items-center gap-3">
                              {isMulti ? (
                                <span className={`flex-shrink-0 h-5 w-5 rounded-md border-2 flex items-center justify-center ${selected ? 'm-accent-border m-accent-bg' : 'm-line'}`}>
                                  {selected && (
                                    <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={3}>
                                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                                    </svg>
                                  )}
                                </span>
                              ) : (
                                <span className={`flex-shrink-0 h-5 w-5 rounded-full border-2 flex items-center justify-center ${selected ? 'm-accent-border' : 'm-line'}`}>
                                  {selected && <span className="w-2.5 h-2.5 rounded-full" style={{ background: 'var(--m-accent)' }} />}
                                </span>
                              )}
                              <p className="flex-1 font-medium">{option.name}</p>
                              {option.price > 0 && (
                                <p className="text-xs font-bold m-accent flex-shrink-0">+{c(option.price)}</p>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}

              {modifierDialog.error && (
                <div className="m-radius-sm bg-red-50 border border-red-200 p-3.5 text-sm text-red-700">
                  {modifierDialog.error}
                </div>
              )}
            </div>

            {/* Dialog footer */}
            <div className="flex items-center justify-between gap-3 border-t m-line px-5 py-4">
              <div>
                <p className="text-[10px] m-muted font-semibold uppercase tracking-wide">Total</p>
                <p className="text-xl font-bold leading-tight tabular-nums">{modifierDialog.item && c(getModifierDialogTotal())}</p>
              </div>
              <div className="flex gap-2.5">
                <button
                  type="button"
                  onClick={closeModifierDialog}
                  className="m-radius-sm m-field px-4 py-3 text-sm font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={confirmModifierSelection}
                  className="m-radius-sm m-accent-bg px-6 py-3 text-sm font-bold active:scale-[0.98] transition"
                >
                  Add to Cart <ChevronRight className="inline-block w-4 h-4 align-[-3px]" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Item detail sheet ────────────────────────────────────────
// Large photo + full description. Bottom sheet on phones, centred dialog on
// larger screens. Esc / backdrop / close button close it.
function ItemDetailSheet({ item, qty, fetching, onAdd, onDecrement, onClose, c }) {
  const { t, lang } = useT();
  const name = localized(item, 'name', lang);
  const description = localized(item, 'description', lang);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [onClose]);

  // Portal to <body>: the sheet must not inherit the floating cart bar's
  // stacking context (it's opened from deep inside the menu layout).
  // The menu-style variables live on <html>, so the sheet still matches.
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      role="dialog" aria-modal="true" aria-labelledby="item-detail-title"
    >
      <div className="menu-theme w-full sm:max-w-md max-h-[90dvh] overflow-y-auto m-surface rounded-t-3xl sm:rounded-3xl shadow-2xl">
        <div className="relative">
          {item.image_url ? (
            <img src={item.image_url} alt={name} className="w-full aspect-[4/3] object-cover rounded-t-3xl" />
          ) : (
            <div className="w-full h-16" />
          )}
          <button type="button" onClick={onClose} aria-label="Close"
            className="absolute top-3 right-3 w-11 h-11 rounded-full bg-white/90 text-gray-800 shadow flex items-center justify-center text-lg">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-5 space-y-3 m-surface">
          <div className="flex items-start gap-2">
            <span className="mt-1.5"><FoodDot isVeg={item.is_veg} /></span>
            <h2 id="item-detail-title" className="m-display text-2xl leading-snug flex-1 m-text">{name}</h2>
          </div>
          {description && <p className="text-[15px] m-muted leading-relaxed whitespace-pre-line">{description}</p>}
          {Array.isArray(item.tags) && item.tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {item.tags.map((tag) => (
                <span key={tag} className="text-xs px-2.5 py-1 rounded-full m-chip border font-medium capitalize">{tag}</span>
              ))}
            </div>
          )}
          <div className="flex items-center justify-between pt-2">
            <span className="text-2xl font-bold m-text tabular-nums">{c(item.price).replace(/[.,]00$/, '')}</span>
            {qty === 0 ? (
              <button type="button" onClick={onAdd} disabled={fetching}
                className="min-h-[48px] min-w-[120px] px-6 m-radius-sm m-accent-bg font-bold text-base disabled:opacity-60 touch-manipulation active:scale-[0.98] transition">
                {fetching ? '…' : t('menu.add')}
              </button>
            ) : (
              <QtyStepper qty={qty} onDecrement={onDecrement} onIncrement={onAdd} />
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
