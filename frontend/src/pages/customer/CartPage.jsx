import { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate, Navigate } from 'react-router-dom';
import { io } from 'socket.io-client';
import SOCKET_URL from '../../utils/socketUrl';
import { useCart } from '../../context/CartContext';
import { placeOrder, getCafeBySlug, getDeliveryQuote, previewOffer, validateCoupon, getCafeTables, getUpsellSuggestions, getPublicOffers, customerPerks } from '../../services/api';
import { computePerks, appFeeFor, ladderLine, advanceAmount } from '../../utils/growthPerks';
import { canUpiPay } from '../../utils/upiPay';
import { getApiError } from '../../utils/apiError';
import { upsertOrder, loadOrders } from '../../utils/cafeOrderStorage';
import { fmtCurrency } from '../../utils/formatters';
import PhoneInput from '../../components/PhoneInput';
import { getCustomer } from '../../utils/customerAccount';
import toast from 'react-hot-toast';
import {
  ShoppingCart, ClipboardList, ShoppingBag, Motorbike, UtensilsCrossed, Gift, Check, MapPin, PartyPopper, Coins,
  CircleExclamationPoint as CircleAlert, TriangleExclamationPoint as AlertTriangle, BellRing, Lock, Zap, Medal, Tag, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import QuantityControl from '../../components/QuantityControl';
import { useT, localized } from '../../i18n';
import { useNetworkStatus } from '../../hooks/useNetworkStatus';

// Normalise "5"→"Table 5", "T5"→"Table 5"; prepend area if given
function normTable(raw, areaName) {
  const t = (raw || '').trim();
  if (!t) return t;
  const n = /^\d+$/.test(t) ? `Table ${t}` : /^t\d+$/i.test(t) ? `Table ${t.slice(1)}` : t;
  return (areaName && areaName !== 'General' && !n.startsWith(areaName)) ? `${areaName} — ${n}` : n;
}

// Dining party: server-issued secret tying this device's orders together
// (one bill, moved together). Expires so a later visit starts fresh.
const PARTY_TTL_MS = 6 * 3600 * 1000;
function readParty(slug) {
  try {
    const p = JSON.parse(localStorage.getItem(`party_${slug}`) || 'null');
    return p && Date.now() - p.at < PARTY_TTL_MS ? p.secret : null;
  } catch { return null; }
}
function saveParty(slug, secret) {
  try { localStorage.setItem(`party_${slug}`, JSON.stringify({ secret, at: Date.now() })); } catch { /* storage full */ }
}

export default function CartPage() {
  const { t, lang } = useT();
  const { slug } = useParams();
  const navigate = useNavigate();
  const { items, total, itemCount, cafeCurrency, addItem, updateQty, removeItem, clearCart } = useCart();
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const c = (n) => fmtCurrency(n, cafeCurrency);
  const [sessionTick, setSessionTick] = useState(0); // incremented to re-read localStorage without full reload
  const [loading, setLoading] = useState(false);
  const [slowNetwork, setSlowNetwork] = useState(false); // shows "Still connecting..." after 5s
  const [submitAttempt, setSubmitAttempt] = useState(0); // 0=idle, 1+=attempt number for retry UI
  const slowNetworkTimer = useRef(null);
  const submittingRef = useRef(false);
  // Persisted idempotency key — survives page remounts/refreshes so retries dedup on server.
  // Reset only after a confirmed successful order placement.
  const orderIdRef = useRef(null);
  if (!orderIdRef.current) {
    const stored = sessionStorage.getItem(`dv_order_id_${slug}`);
    orderIdRef.current = stored ?? crypto.randomUUID();
    if (!stored) sessionStorage.setItem(`dv_order_id_${slug}`, orderIdRef.current);
  }
  const [notes, setNotes] = useState('');
  const [showConfirm, setShowConfirm] = useState(false);
  const [detailErr, setDetailErr] = useState({});
  const [soldOut, setSoldOut] = useState([]); // menu_item ids the server said are gone
  const [tip, setTip] = useState(0);
  const [orderError, setOrderError] = useState(null);
  // The order couldn't reach the café (no connection): send it again by
  // itself once the connection is back — the same client_order_id can never
  // create a second order
  const [resendWhenOnline, setResendWhenOnline] = useState(false);
  const net = useNetworkStatus();
  const [offerPreview, setOfferPreview] = useState(null); // { applied, offer_name, discount_amount, final_amount }
  const [allOffers, setAllOffers]       = useState([]);   // Zomato-style offer panel — all active public offers
  const offerDebounce = useRef(null);
  const [couponInput, setCouponInput]     = useState('');
  const [couponApplied, setCouponApplied] = useState(false); // true when offer was set via coupon
  const [couponLoading, setCouponLoading] = useState(false);
  const [suggestions, setSuggestions]   = useState([]);

  // Table / order-type re-confirm state
  const [showTableModal, setShowTableModal] = useState(false);
  // 'new': after a paid order, where are you now; 'choose': pick / change the table
  const [tableWhy, setTableWhy] = useState('new');
  const [tableForm, setTableForm] = useState({ order_type: 'dine-in', table_number: '' });
  const [tableAreas, setTableAreas] = useState([]);
  const [tableDropOpen, setTableDropOpen] = useState(false);
  const tableInputRef = useRef(null);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const session = JSON.parse(localStorage.getItem(`session_${slug}`) || 'null'); // re-read on sessionTick change
  // sessionTick is referenced here to force re-evaluation when table is re-confirmed
  void sessionTick;

  // Name + phone are collected here when the customer skipped them on entry
  // Typed details survive "Add more items" and back; the address is kept for
  // next time on this phone (like every delivery app)
  const draftKey = `cartdraft_${slug}`;
  const draft = (() => { try { return JSON.parse(sessionStorage.getItem(draftKey) || '{}'); } catch { return {}; } })();
  const savedAddr = (() => { try { return JSON.parse(localStorage.getItem('dineverse_delivery_addr') || '{}'); } catch { return {}; } })();
  const account = getCustomer();
  const [details, setDetails] = useState(() => ({
    customer_name:  session?.customer_name || draft.customer_name || account?.name || '',
    customer_phone: session?.customer_phone || draft.customer_phone || account?.phone || '',
  }));
  const [showDetails] = useState(() => !session?.customer_name || !session?.customer_phone);

  // Delivery address form state
  const [deliveryForm, setDeliveryForm] = useState(() => ({
    delivery_address:      '',
    delivery_address2:     '',
    delivery_city:         '',
    delivery_zipcode:      '',
    delivery_phone:        '',
    delivery_instructions: '',
    ...savedAddr,
    ...(draft.deliveryForm || {}),
  }));
  useEffect(() => {
    try { sessionStorage.setItem(draftKey, JSON.stringify({ ...details, deliveryForm })); } catch { /* storage unavailable */ }
  }, [draftKey, details, deliveryForm]);
  // Server-computed delivery fee + the exact point it was measured to.
  // source: 'gps' (customer's location) | 'address' (geocoded typed address)
  const [deliveryQuote, setDeliveryQuote] = useState(null);
  const [addrErr, setAddrErr] = useState(false);
  const [quoting, setQuoting] = useState(false);
  // Why the typed address couldn't be priced (shown under the address fields)
  const [quoteErr, setQuoteErr] = useState('');

  const isDelivery = session?.order_type === 'delivery';
  const [cafePay, setCafePay] = useState(null); // { upi_id, currency, name, online_payments }
  // DineVerse riders: DineVerse's own price, not the café's old rider fee
  const deliveryFeeBase  = Math.max(0, parseFloat(cafePay?.dv_delivery?.base_fee ?? session?.delivery_fee_base ?? 0) || 0);
  const deliveryEstMins  = parseInt(session?.delivery_est_mins || 30);
  const deliveryMinOrder = Math.max(0, parseFloat(session?.delivery_min_order ?? 0) || 0);
  // Until quoted, show the base fee; the per-km part depends on distance
  const deliveryFee = deliveryQuote ? deliveryQuote.delivery_fee : deliveryFeeBase;

  // Price the delivery as soon as the address is typed (after a short
  // pause), so the fee on screen is the real one before Place Order
  const addrKey = [deliveryForm.delivery_address, deliveryForm.delivery_address2, deliveryForm.delivery_city, deliveryForm.delivery_zipcode]
    .map((x) => String(x || '').trim()).join('|');
  useEffect(() => {
    if (!isDelivery || deliveryQuote?.source === 'gps') return undefined;
    if (String(deliveryForm.delivery_address || '').trim().length < 6) return undefined;
    let stale = false;
    const t = setTimeout(async () => {
      try {
        setQuoting(true);
        const { data } = await getDeliveryQuote(slug, {
          delivery_address:  deliveryForm.delivery_address.trim(),
          delivery_address2: deliveryForm.delivery_address2.trim() || undefined,
          delivery_city:     deliveryForm.delivery_city.trim() || undefined,
          delivery_zipcode:  deliveryForm.delivery_zipcode.trim() || undefined,
        });
        if (!stale) { setDeliveryQuote({ ...data, source: 'address' }); setQuoteErr(''); }
      } catch (err) {
        if (!stale) setQuoteErr(getApiError(err));
      }
      finally { if (!stale) setQuoting(false); }
    }, 1200);
    return () => { stale = true; clearTimeout(t); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addrKey, isDelivery, slug]);

  const TIP_OPTIONS = [0, 10, 20, 50];
  const [cafeOpen, setCafeOpen] = useState(session?.is_open !== false);

  useEffect(() => {
    const name = session?.cafe_name;
    document.title = name ? `Cart — ${name}` : 'Your Cart — DineVerse';
    return () => { document.title = 'DineVerse'; };
  }, [session?.cafe_name]);

  // Fetch all public offers once for the Zomato-style "Offers for you" panel.
  // Owner offers + DineVerse-funded offers; auto-applied ones light up as
  // the cart total crosses each offer's min_order_amount.
  useEffect(() => {
    if (!slug) return;
    getPublicOffers(slug)
      .then(({ data }) => setAllOffers(data.offers || []))
      .catch(() => setAllOffers([]));
  }, [slug]);

  // DineVerse offers: app fee + first-visit / every-order saving (+ old
  // credits). Fresh from the
  // café payload (admin can change them); perks only for logged-in customers.
  const [growthCfg, setGrowthCfg] = useState(() => session?.growth || null);
  const [perks, setPerks] = useState(null);
  const [useCredits, setUseCredits] = useState(true);
  // Takeaway advance: 50% or full, paid to the café's UPI before cooking
  const [advancePct, setAdvancePct] = useState(50);
  useEffect(() => {
    if (!slug) return;
    getCafeBySlug(slug).then(({ data }) => {
      setGrowthCfg(data.cafe?.growth || null);
      setCafePay(data.cafe || null);
      // Delivery chosen earlier but the café has turned it off since
      const sk = `session_${slug}`;
      const cur = JSON.parse(localStorage.getItem(sk) || 'null');
      if (data.cafe && !data.cafe.delivery_enabled && cur?.order_type === 'delivery') {
        localStorage.setItem(sk, JSON.stringify({ ...cur, order_type: 'takeaway', table_number: 'Takeaway' }));
        setSessionTick((n) => n + 1);
        toast('This café isn\'t delivering right now, so your order is set to takeaway.');
      }
    }).catch(() => {});
    loadPerks();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);
  function loadPerks() {
    if (!account || !slug) return Promise.resolve();
    return customerPerks(slug, details.customer_phone || undefined)
      .then(({ data }) => setPerks(data.perks))
      .catch(() => setPerks(null));
  }

  // Upsell suggestions — debounced, only when cart has items
  useEffect(() => {
    if (!items.length) { setSuggestions([]); return; }
    const ids = items.map((i) => i.menu_item_id || i.id).filter(Boolean);
    if (!ids.length) return;
    const t = setTimeout(() => {
      getUpsellSuggestions(slug, ids)
        .then(({ data }) => setSuggestions(data.data?.suggestions || []))
        .catch(() => {});
    }, 600);
    return () => clearTimeout(t);
  }, [slug, items]);

  // Live open/closed updates — same room MenuPage uses
  useEffect(() => {
    const socket = io(SOCKET_URL, { transports: ['polling', 'websocket'], reconnection: true });
    socket.on('connect', () => socket.emit('join_menu', slug));
    socket.on('cafe_status', ({ is_open }) => setCafeOpen(is_open));
    // A dish in the cart just sold out — say so now, not after "Place order"
    socket.on('menu_availability', ({ items: changed } = {}) => {
      const gone = (changed || []).filter((c) => c.is_available === false).map((c) => String(c.id));
      const hit = itemsRef.current.filter((i) => gone.includes(String(i.menu_item_id || i.id)));
      const names = [...new Set(hit.map((i) => i.name))];
      if (!names.length) return;
      const msg = `Sold out: ${names.join(', ')} — please remove ${names.length > 1 ? 'them' : 'it'} from your cart`;
      toast.error(msg, { id: 'sold-out', duration: 6000 });
      // Mark it in the cart and offer the one-tap remove right away
      setSoldOut((prev) => [...new Set([...prev, ...hit.map((i) => i.menu_item_id || i.id)])]);
      setOrderError(msg);
    });
    return () => socket.disconnect();
  }, [slug]);

  // GST breakdown — supports both inclusive (baked into price) and exclusive (added on top)
  const gstRate     = parseInt(session?.gst_rate ?? 0);
  const hasGst      = gstRate > 0;
  const taxInclusive = session?.tax_inclusive === true; // default false — add tax on top

  let taxableAmt, totalTax, grandTotal;
  // One offer per order (same rule as the server): the café's offer OR the
  // DineVerse reward. offerChoice null = the bigger saving; the customer can
  // switch with Apply.
  const [offerChoice, setOfferChoice] = useState(null); // null | 'cafe' | 'dineverse'
  const cafeOfferAmt = offerPreview?.applied ? Math.min(total, Math.max(0, parseFloat(offerPreview.discount_amount || 0))) : 0;
  const rewardAvail = computePerks(perks, total, false).reward;
  const useReward = rewardAvail > 0 && (offerChoice === 'dineverse' || (offerChoice !== 'cafe' && rewardAvail > cafeOfferAmt));
  const offerAmt = useReward ? 0 : cafeOfferAmt;
  const dv = computePerks(useReward ? perks : { ...perks, ladder: null }, Math.max(0, total - offerAmt), useCredits);
  const discountAmt = offerAmt + dv.reward + dv.credits;
  const reward = perks?.ladder?.reward || null;

  if (hasGst) {
    if (taxInclusive) {
      // Prices include GST — extract tax: tax = total × rate / (100 + rate)
      taxableAmt = total / (1 + gstRate / 100);
      totalTax   = total - taxableAmt;
      grandTotal = total - discountAmt + tip + (isDelivery ? deliveryFee : 0);
    } else {
      // Prices are pre-tax — add GST on top
      taxableAmt = total - discountAmt; // base after discount
      totalTax   = taxableAmt * gstRate / 100;
      grandTotal = taxableAmt + totalTax + tip + (isDelivery ? deliveryFee : 0);
    }
  } else {
    taxableAmt = total;
    totalTax   = 0;
    grandTotal = total - discountAmt + tip + (isDelivery ? deliveryFee : 0);
  }

  // DineVerse riders deliver for this café: DineVerse's handling + platform
  // charge (in place of the app fee); a signed-in customer's first DineVerse
  // delivery has a free delivery fee (the server's quote says so)
  const dvRates = isDelivery ? (cafePay?.dv_delivery || null) : null;
  const handlingFee = dvRates ? Number(dvRates.handling) || 0 : 0;
  const feeWaived = dvRates ? Math.min(deliveryFee, Number(deliveryQuote?.dineverse?.fee_waived) || 0) : 0;
  // App fee — flat, shown openly, only on app delivery/takeaway
  const platformFee = dvRates ? Number(dvRates.platform) || 0 : appFeeFor(growthCfg, session?.order_type, total);
  grandTotal = parseFloat((grandTotal + platformFee + handlingFee - feeWaived).toFixed(2));
  // Same rule as the server: takeaway at a café with UPI (and no online checkout)
  // Takeaway is paid before cooking: Razorpay when the café takes online
  // payments (order goes through the moment it succeeds), else its own UPI
  // DineVerse delivery is always paid in full first: the rider never carries cash
  const needsAdvance = (session?.order_type === 'takeaway' || !!dvRates) && (!!cafePay?.online_payments || canUpiPay(cafePay, grandTotal));
  const advanceNow = needsAdvance ? advanceAmount(grandTotal, dvRates ? 100 : advancePct) : 0;

  const allOrders    = loadOrders(slug);
  const activeOrders = allOrders.filter((o) => !['paid', 'cancelled'].includes(o.status));
  const availableTables = tableAreas
    .filter((area) => !tableForm.area_id || String(area.id) === String(tableForm.area_id))
    .flatMap((area) => area.tables.map((table) => ({ ...table, area_name: area.name })));
  const tableQuery = tableForm.table_number.toLowerCase();
  const tableSuggestions = availableTables
    .filter((table) => !tableQuery || table.label.toLowerCase().includes(tableQuery))
    .slice(0, 12);
  // Detect "new session" — previous orders exist but all are paid/cancelled
  // …unless they just chose it on the entry screen / scanned the table QR
  const lastOrderAt = Math.max(0, ...allOrders.map((o) => new Date(o.created_at).getTime() || 0));
  const choseSince  = (session?.started_at || 0) > lastOrderAt;
  const needsTableConfirm = allOrders.length > 0 && activeOrders.length === 0 && !choseSince;

  // When a new session is needed, init the table form from the current session and open modal
  useEffect(() => {
    if (!needsTableConfirm) return;
    setTableForm({
      order_type:   session?.order_type || 'dine-in',
      table_number: '',
      area_id: '',
    });
    setTableWhy('new');
    setShowTableModal(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsTableConfirm]);

  useEffect(() => {
    if (!showTableModal) return;
    const { date, time } = (() => {
      const d = new Date();
      return {
        date: d.toLocaleDateString('en-CA'),
        time: `${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`,
      };
    })();
    getCafeTables(slug, { date, time })
      .then(({ data }) => setTableAreas(data.areas || []))
      .catch(() => {});
  }, [showTableModal, slug]);

  const handleConfirmTable = () => {
    if (tableForm.order_type === 'dine-in' && !tableForm.table_number.trim()) {
      toast.error('Please enter your table number');
      return;
    }
    const selectedArea = tableAreas.find((a) => String(a.id) === String(tableForm.area_id));
    const tableLabel = tableForm.order_type === 'dine-in'
      ? normTable(tableForm.table_number, selectedArea?.name)
      : tableForm.order_type === 'takeaway' ? 'Takeaway' : 'Delivery';

    const updated = {
      ...session,
      order_type:   tableForm.order_type,
      table_number: tableLabel,
      area_id:      tableForm.order_type === 'dine-in' ? tableForm.area_id : '',
    };
    localStorage.setItem(`session_${slug}`, JSON.stringify(updated));
    setShowTableModal(false);
    setSessionTick((t) => t + 1); // re-read session without destroying cart state
  };

  // Debounced offer preview: refetch when cart total OR customer phone changes
  // (phone matters for first_order eligibility — repeat customers don't qualify)
  const previewPhone = (deliveryForm?.delivery_phone || session?.customer_phone || '').trim();
  // Track the previously-applied auto offer so we can toast when it
  // disappears (e.g. customer removed an item and dropped below min_order).
  const prevAutoOfferRef = useRef(null);
  useEffect(() => {
    // If a coupon is manually applied, re-validate it (cart may have shrunk
    // below min_order or the offer may have hit its usage cap). On failure
    // auto-remove with a toast so the customer is never about to checkout
    // expecting a discount that won't apply.
    if (couponApplied) {
      if (!items.length) return;
      clearTimeout(offerDebounce.current);
      offerDebounce.current = setTimeout(async () => {
        try {
          const { data } = await validateCoupon(slug, {
            coupon_code: couponInput.trim(),
            items: items.map((i) => ({
              menu_item_id: i.menu_item_id || i.id,
              quantity: i.quantity,
              variant_id: i.variant_id || null,
              selected_modifiers: i.selected_modifiers || [],
              modifier_total: i.modifier_total || 0,
            })),
            total,
          });
          setOfferPreview(data);
        } catch (err) {
          // No longer eligible — strip silently and let the auto path take over
          setCouponApplied(false);
          setCouponInput('');
          setOfferPreview(null);
          toast(err?.response?.data?.message || 'Coupon removed — no longer eligible');
        }
      }, 500);
      return () => clearTimeout(offerDebounce.current);
    }

    if (!items.length) { setOfferPreview(null); prevAutoOfferRef.current = null; return; }
    clearTimeout(offerDebounce.current);
    offerDebounce.current = setTimeout(async () => {
      try {
        const payload = {
          items: items.map((i) => ({
            menu_item_id: i.menu_item_id || i.id,
            quantity: i.quantity,
            variant_id: i.variant_id || null,
            selected_modifiers: i.selected_modifiers || [],
            modifier_total: i.modifier_total || 0,
          })),
          total,
          customer_phone: previewPhone || undefined,
        };
        const { data } = await previewOffer(slug, payload);
        setOfferPreview(data);
        // Toast when an auto-applied offer disappears because the cart shrank
        const wasApplied = prevAutoOfferRef.current;
        const nowApplied = data?.applied ? data.offer_name : null;
        if (wasApplied && !nowApplied) {
          toast(`Offer removed: "${wasApplied}" no longer eligible`, { duration: 4000 });
        }
        prevAutoOfferRef.current = nowApplied;
      } catch {
        setOfferPreview(null);
      }
    }, 500);
    return () => clearTimeout(offerDebounce.current);
  }, [slug, total, items, couponApplied, previewPhone]); // eslint-disable-line react-hooks/exhaustive-deps

  // (handleApplyCoupon was removed — coupon application is now inline in the
  //  OffersPanel's onApplyCode callback, triggered by tapping a specific offer.)

  const handleRemoveCoupon = () => {
    setCouponInput('');
    setCouponApplied(false);
    setOfferPreview(null);
  };

  // Every hook must run before the early returns below (empty cart, no session)
  // Waiting to re-send on a "connected but nothing gets through" network: check
  // the café every few seconds — the first answer marks the connection good
  useEffect(() => {
    if (!resendWhenOnline || net === 'offline') return undefined;
    const id = setInterval(() => { getCafeBySlug(slug).catch(() => {}); }, 5000);
    return () => clearInterval(id);
  }, [resendWhenOnline, net, slug]);

  // Connection back after a failed send: send it now (same order id → no duplicate)
  const placeRef = useRef(null); // set to handlePlaceOrder further down

  useEffect(() => {
    if (!resendWhenOnline || net !== 'online' || loading || !items.length) return;
    setResendWhenOnline(false);
    toast('Connection is back — sending your order…');
    placeRef.current?.();
  }, [net, resendWhenOnline, loading, items.length]);

  if (!session || !['dine-in', 'takeaway', 'delivery'].includes(session.order_type)) return <Navigate to={`/cafe/${slug}`} replace />;

  if (items.length === 0) {
    return (
      <div className="max-w-2xl mx-auto m-page-surface min-h-screen">
        <div className="flex items-center gap-3 px-4 py-4 border-b border-gray-100">
          <button onClick={() => navigate(-1)} className="p-2 hover:bg-gray-100 rounded-lg">
            <ChevronLeft className="inline-block w-4 h-4 align-[-3px]" aria-hidden="true" />Back
          </button>
          <h1 className="m-title text-xl">{t('cart.title')}</h1>
        </div>
        <div className="text-center py-20 text-gray-400">
          <div className="w-16 h-16 rounded-full bg-brand-50 text-brand-600 flex items-center justify-center mx-auto mb-3"><ShoppingCart className="w-8 h-8" /></div>
          <p>Your cart is empty</p>
          <button onClick={() => navigate(`/cafe/${slug}/menu`)} className="btn-primary mt-4">
            Browse Menu
          </button>
        </div>
      </div>
    );
  }

  const fetchQuote = async (location, source) => {
    setQuoting(true);
    try {
      const { data } = await getDeliveryQuote(slug, location);
      const q = { ...data, source };
      setDeliveryQuote(q);
      return q;
    } catch (err) {
      setDeliveryQuote(null);
      toast.error(getApiError(err));
      return null;
    } finally {
      setQuoting(false);
    }
  };

  const handleUseMyLocation = () => {
    if (!navigator.geolocation) { toast.error('Location is not available on this device'); return; }
    setQuoting(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => fetchQuote({ delivery_lat: pos.coords.latitude, delivery_lng: pos.coords.longitude }, 'gps'),
      () => { setQuoting(false); toast.error('Could not get your location — enter your full address instead'); },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  };

  // Typed-address quotes go stale when the address changes; GPS quotes don't
  const clearAddressQuote = () => { setQuoteErr(''); setDeliveryQuote((q) => (q?.source === 'address' ? null : q)); };

  // Name + phone are checked before the confirm sheet opens, so mistakes
  // show on the field itself instead of after "Yes, Place Order".
  const checkDetails = () => {
    const local = details.customer_phone.replace(/^\+\d+\s/, '').replace(/\D/g, '');
    const isIndia = !/^\+/.test(details.customer_phone) || details.customer_phone.startsWith('+91 ');
    const errs = {};
    if (!details.customer_name.trim()) errs.name = t('cart.needName');
    if (isIndia ? local.length !== 10 : (local.length < 6 || local.length > 12)) errs.phone = t('cart.needPhone');
    setDetailErr(errs);
    const first = errs.name ? 'cart-name' : errs.phone ? 'cart-phone' : null;
    if (!first) return true;
    toast.error(errs.name || errs.phone);
    const el = document.getElementById(first);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el?.focus({ preventScroll: true });
    return false;
  };

  // Customers browse before saying where they sit: a dine-in order without
  // a scanned table QR asks for the table here, once
  const askTableIfMissing = () => {
    if (session?.order_type !== 'dine-in' || session?.table_token || String(session?.table_number || '').trim()) return false;
    setTableForm({ order_type: 'dine-in', table_number: '', area_id: session?.area_id || '' });
    setTableWhy('choose');
    setShowTableModal(true);
    toast('Which table are you at?', { id: 'need-table' });
    return true;
  };

  const handlePlaceOrder = async () => {
    if (submittingRef.current) return;
    setOrderError(null);
    if (!checkDetails()) return;
    if (askTableIfMissing()) { setShowConfirm(false); return; }
    // Remember them for next time (and for the menu header)
    try {
      const sk = `session_${slug}`;
      const cur = JSON.parse(localStorage.getItem(sk) || '{}');
      localStorage.setItem(sk, JSON.stringify({ ...cur, customer_name: details.customer_name.trim(), customer_phone: details.customer_phone.trim() }));
    } catch { /* storage unavailable */ }
    // Validate delivery form before locking — errors should be retryable
    if (isDelivery) {
      if (!deliveryForm.delivery_address.trim()) {
        // Point at the field itself — a toast alone left people hunting for it
        setAddrErr(true);
        const el = document.getElementById('delivery-address');
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el?.focus({ preventScroll: true });
        toast.error('Please enter your delivery address', { id: 'addr' });
        return;
      }
      if (deliveryMinOrder > 0 && total < deliveryMinOrder) {
        toast.error(`Minimum order for delivery is ${c(deliveryMinOrder)}`);
        return;
      }
      if (!deliveryQuote) {
        // Price the delivery from the typed address before charging anything
        const q = await fetchQuote({
          delivery_address:  deliveryForm.delivery_address.trim(),
          delivery_address2: deliveryForm.delivery_address2.trim() || undefined,
          delivery_city:     deliveryForm.delivery_city.trim() || undefined,
          delivery_zipcode:  deliveryForm.delivery_zipcode.trim() || undefined,
        }, 'address');
        if (!q) return;
        if (q.delivery_fee !== deliveryFee) {
          // Total on screen changed — let the customer see it before ordering
          toast(`Delivery fee is ${c(q.delivery_fee)}${q.distance_km != null ? ` (${q.distance_km} km)` : ''}. Check the total and tap Place Order again.`);
          return;
        }
      }
    }
    setResendWhenOnline(false);
    submittingRef.current = true;
    setLoading(true);
    setSlowNetwork(false);
    setShowConfirm(false);
    // Show "Still connecting…" hint after 5 s so users don't rage-refresh
    slowNetworkTimer.current = setTimeout(() => setSlowNetwork(true), 5000);

    const orderPayload = {
      customer_name:  details.customer_name.trim(),
      customer_phone: details.customer_phone.trim() || undefined,
      table_number:   session.table_number,
      order_type:     session.order_type || 'dine-in',
      notes:          notes.trim() || undefined,
      tip_amount:     tip || undefined,
      // Stable per-attempt key — retries send the same UUID, backend deduplicates
      client_order_id: orderIdRef.current,
      // Trust check: backend rejects if its computed total drifts > ₹1 from this.
      // Customer is never charged a different amount than what they tapped.
      client_quoted_total: grandTotal,
      use_credits:        dv.credits > 0 || undefined,
      ...(needsAdvance && { advance_pct: dvRates ? 100 : advancePct }),
      coupon_code: couponApplied && !useReward ? couponInput.trim() : null,
      ...(offerChoice && { offer_choice: offerChoice }),
      // Scanned table QR → server confirms the table; without it the order is
      // held for staff to confirm (never lands on another table's bill)
      ...(session.table_token && { table_token: session.table_token }),
      ...(readParty(slug) && { party_secret: readParty(slug) }),
      ...(session.reservation_id && { reservation_id: session.reservation_id }),
      items: items.map((i) => ({
        menu_item_id: i.menu_item_id || i.id,
        quantity: i.quantity,
        variant_id: i.variant_id || null,
        variant_name: i.variant_name || null,
        selected_modifiers: i.selected_modifiers || [],
        modifier_total: i.modifier_total || 0,
      })),
      ...(isDelivery && {
        delivery_address:      deliveryForm.delivery_address.trim(),
        delivery_address2:     deliveryForm.delivery_address2.trim() || undefined,
        delivery_city:         deliveryForm.delivery_city.trim() || undefined,
        delivery_zipcode:      deliveryForm.delivery_zipcode.trim() || undefined,
        // The rider calls the number given above unless another one is typed
        delivery_phone:        deliveryForm.delivery_phone.trim() || details.customer_phone.trim(),
        delivery_instructions: deliveryForm.delivery_instructions.trim() || undefined,
        ...(deliveryQuote?.delivery_lat != null && {
          delivery_lat: deliveryQuote.delivery_lat,
          delivery_lng: deliveryQuote.delivery_lng,
        }),
      }),
    };

    // Auto-retry with exponential backoff (network-error only). Same client_order_id
    // each attempt so the backend dedups and we can never create a duplicate order.
    const MAX_ATTEMPTS = 3;
    const BACKOFF_MS   = [0, 2000, 4000]; // delay before each attempt
    let lastErr = null;

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      setSubmitAttempt(attempt + 1);
      if (BACKOFF_MS[attempt]) {
        setSlowNetwork(true); // visual: still trying…
        await new Promise((r) => setTimeout(r, BACKOFF_MS[attempt]));
      }
      try {
        // A hung request on bad mobile data must not spin for ages
        const { data } = await placeOrder(slug, orderPayload, { timeout: 12000 });
        if (data?.order) {
          upsertOrder(slug, data.order);
          if (data.party_secret) saveParty(slug, data.party_secret);
          clearCart();
          // The table is kept for the next round while they are still
          // sitting there. Once every order is paid the cart asks for the
          // table again (needsTableConfirm), so a later visit can't reuse it.
          try {
            const sk = `session_${slug}`;
            const cur = JSON.parse(localStorage.getItem(sk) || '{}');
            const keepTable = !!cur.table_token || cur.order_type === 'dine-in';
            localStorage.setItem(sk, JSON.stringify({
              ...cur,
              table_number: keepTable ? cur.table_number : '',
              area_id: keepTable ? cur.area_id : '',
              reservation_id: undefined,
            }));
          } catch { /* ignore parse errors */ }
          try {
            if (isDelivery) {
              const { delivery_instructions: _i, ...addr } = deliveryForm;
              localStorage.setItem('dineverse_delivery_addr', JSON.stringify(addr));
            }
            sessionStorage.removeItem(draftKey);
          } catch { /* storage unavailable */ }
          // Rotate UUID so the next order gets a fresh idempotency key
          const nextId = crypto.randomUUID();
          sessionStorage.setItem(`dv_order_id_${slug}`, nextId);
          orderIdRef.current = nextId;
          clearTimeout(slowNetworkTimer.current);
          setSlowNetwork(false);
          setSubmitAttempt(0);
          setLoading(false);
          submittingRef.current = false;
          // replace: Back from tracking must not land on the now-empty cart
          navigate(`/cafe/${slug}/confirmation`, { replace: true, state: { order: data.order } });
          return;
        }
        // Server returned 200 but no order body — treat as transient error
        lastErr = new Error('Empty response');
      } catch (err) {
        lastErr = err;
        const status = err?.response?.status;
        // Don't retry on validation/auth/business errors (4xx). Only retry on
        // network failures (no response) or 5xx server errors.
        if (status && status < 500 && status !== 408 && status !== 425 && status !== 429) break;
      }
    }

    // All attempts failed
    clearTimeout(slowNetworkTimer.current);
    setSlowNetwork(false);
    setSubmitAttempt(0);
    setLoading(false);
    submittingRef.current = false;
    const isNetworkErr = !lastErr?.response;
    const msg = isNetworkErr
      ? 'We couldn\'t reach the café — your order is NOT confirmed yet. It will be sent automatically when your connection is back (never twice), or tap Try again.'
      : getApiError(lastErr);
    setResendWhenOnline(isNetworkErr);
    setSoldOut(lastErr?.response?.data?.errorCode === 'SOLD_OUT' ? (lastErr.response.data.sold_out_ids || []) : []);
    // An offer ran out (or a price moved) after the cart opened: reload what's
    // on offer so the bill shows the real total and the next tap goes through.
    if (lastErr?.response?.data?.errorCode === 'PRICE_CHANGED') loadPerks();
    toast.error(msg, { id: lastErr?.response?.data?.errorCode === 'SOLD_OUT' ? 'sold-out' : undefined, duration: isNetworkErr ? 7000 : 4000 });
    setOrderError(msg);
  };

  placeRef.current = handlePlaceOrder;

  const offline = net === 'offline';
  const sendingText = submitAttempt > 1
    ? `Slow connection — still trying (${submitAttempt}/3)…`
    : slowNetwork ? 'Still sending — the connection is slow…' : 'Sending your order to the café…';

  return (
    <div className="max-w-2xl mx-auto m-page-surface min-h-screen" style={{ paddingBottom: 'calc(8rem + env(safe-area-inset-bottom))' }}>
      {/* While the order is on its way nothing else can be tapped — no
          half-sent orders, no double taps, no leaving mid-way */}
      {loading && (
        <div role="status" aria-live="polite" className="fixed inset-0 z-[9996] bg-white/95 flex flex-col items-center justify-center gap-4 px-8 text-center">
          <span className="w-12 h-12 border-4 border-brand-200 border-t-brand-500 rounded-full animate-spin" aria-hidden="true" />
          <p className="text-lg font-bold text-gray-900">{sendingText}</p>
          <p className="text-sm text-gray-500">Please keep this screen open.</p>
        </div>
      )}
      <div className="sticky top-0 m-page-surface z-10 border-b border-gray-100">
        <div className="flex items-center gap-3 px-4 py-3.5">
          <button onClick={() => navigate(-1)} className="p-2 hover:bg-gray-100 rounded-lg text-sm">
            <ChevronLeft className="inline-block w-4 h-4 align-[-3px]" aria-hidden="true" />Back
          </button>
          <h1 className="m-title text-xl flex-1">{t('cart.title')}</h1>
          {activeOrders.length > 0 && (
            <button
              onClick={() => navigate(`/cafe/${slug}/confirmation`)}
              className="flex items-center gap-1 text-xs font-semibold text-teal-700 bg-teal-50 border border-teal-200 px-2.5 py-1.5 rounded-lg"
            >
              <ClipboardList className="w-3.5 h-3.5" /><span>{activeOrders.length} order{activeOrders.length !== 1 ? 's' : ''}</span>
            </button>
          )}
        </div>
        {/* Ordering-for strip */}
        <div className="flex items-center justify-between px-4 py-2 bg-gray-50 border-t border-gray-100">
          <div className="flex items-center gap-1.5 text-xs text-gray-600">
            {session.order_type === 'takeaway' ? <ShoppingBag className="w-3.5 h-3.5" /> : session.order_type === 'delivery' ? <Motorbike className="w-3.5 h-3.5" /> : <UtensilsCrossed className="w-3.5 h-3.5" />}
            <span className="font-medium">{session.table_number || (session.order_type === 'dine-in' ? 'Table not chosen yet' : session.order_type)}</span>
            {session.customer_name && <><span className="text-gray-400">·</span><span className="text-gray-500">{session.customer_name}</span></>}
          </div>
          <button
            onClick={() => {
              setTableForm({
                order_type:   session?.order_type || 'dine-in',
                table_number: session?.order_type === 'dine-in' ? (session?.table_number || '') : '',
                area_id:      session?.area_id || '',
              });
              setTableWhy('choose');
              setShowTableModal(true);
            }}
            className="text-xs text-brand-600 font-medium hover:underline px-2 py-2 -my-2"
          >
            Change
          </button>
        </div>
      </div>

      <div className="px-4 py-4 space-y-3">
        {items.map((item) => (
          <div key={item.id} className={`flex items-center gap-3 border rounded-xl p-3 ${soldOut.includes(item.menu_item_id || item.id) ? 'border-red-300 bg-red-50' : 'border-gray-100'}`}>
            <div className="flex-1 min-w-0">
              <p className="font-semibold text-gray-900 text-sm flex items-center gap-1.5">
                {item.is_veg != null && (
                  <span className={`flex-shrink-0 w-3.5 h-3.5 border-2 rounded-sm flex items-center justify-center ${item.is_veg ? 'border-green-600' : 'border-red-600'}`}
                    aria-label={item.is_veg ? 'Vegetarian' : 'Non-vegetarian'}>
                    <span className={`w-1.5 h-1.5 rounded-full ${item.is_veg ? 'bg-green-600' : 'bg-red-600'}`} />
                  </span>
                )}
                <span className="truncate">{localized(item, 'name', lang)}</span>
                {soldOut.includes(item.menu_item_id || item.id) && (
                  <span className="flex-shrink-0 text-[10px] font-bold uppercase text-red-700 bg-red-100 rounded px-1.5 py-0.5">Sold out</span>
                )}
              </p>
              <div className="text-xs text-gray-400 mt-1 space-y-1">
                <p>{c(parseFloat(item.price))} each</p>
                {item.variant_name && <p>Variant: {item.variant_name}</p>}
                {item.selected_modifiers?.length > 0 && (
                  <p>
                    Add-ons: {item.selected_modifiers.map((mod) => mod.option_name || mod.group_name).join(', ')}
                  </p>
                )}
              </div>
            </div>
            <QuantityControl
              qty={item.quantity}
              onDecrement={() => updateQty(item.id, item.quantity - 1)}
              onIncrement={() => updateQty(item.id, item.quantity + 1)}
            />
            <span className="font-bold text-sm w-16 text-right">
              {c(parseFloat(item.price) * item.quantity)}
            </span>
          </div>
        ))}
        <button type="button" onClick={() => navigate(`/cafe/${slug}/menu`)}
          className="w-full min-h-[44px] rounded-xl border border-dashed border-gray-300 text-sm font-semibold text-gray-700">
          <Plus className="w-4 h-4 inline-block align-[-3px] mr-1" aria-hidden="true" />Add more items
        </button>
      </div>

      {/* DineVerse rewards — the reason to order through the app, dine-in too */}
      {!account && growthCfg?.ladder && (
        <button type="button" onClick={() => navigate(`/account?from=${slug}&mode=signup`)}
          className="mx-4 mt-4 w-[calc(100%-2rem)] text-left rounded-xl border border-green-200 bg-green-50 p-3.5 flex items-center gap-3">
          <span className="w-10 h-10 rounded-full bg-green-100 text-green-700 flex items-center justify-center flex-shrink-0"><Gift className="w-5 h-5" /></span>
          <span className="flex-1 min-w-0">
            <span className="block font-bold text-green-800 text-sm">{c(growthCfg.ladder.first_amount)} off your first order{growthCfg.ladder.first_min > 0 && ` of ${c(growthCfg.ladder.first_min)} or more`}</span>
            <span className="block text-xs text-green-700 mt-0.5">
              Then {c(growthCfg.ladder.unlock_amount)} off your 3rd visit and every {growthCfg.ladder.stamp_every}th visit after. Taken off your bill. Free account.
            </span>
          </span>
          <span className="text-green-700 font-bold text-sm flex-shrink-0">Sign up <ChevronRight className="inline-block w-4 h-4 align-[-3px]" aria-hidden="true" /></span>
        </button>
      )}
      {account && reward && dv.reward === 0 && Math.max(0, total - offerAmt) < reward.min_bill && (
        <p className="mx-4 mt-4 rounded-xl border border-green-200 bg-green-50 px-3.5 py-3 text-sm text-green-800" data-testid="reward-nudge">
          <Gift className="w-4 h-4 inline-block align-[-3px] mr-1.5" />Add {c(reward.min_bill - Math.max(0, total - offerAmt))} more to get <b>{c(reward.amount)} off</b>
        </p>
      )}
      {account && !reward && ladderLine(perks?.ladder) && (
        <p className="mx-4 mt-4 rounded-xl border border-gray-200 bg-white px-3.5 py-3 text-sm text-gray-700" data-testid="reward-progress">
          <Gift className="w-4 h-4 inline-block align-[-3px] mr-1.5 text-green-600" />{ladderLine(perks.ladder)}
        </p>
      )}
      {account && perks?.needs_verification && growthCfg?.ladder && (
        <button type="button" onClick={() => navigate(`/account?from=${slug}`)}
          className="mx-4 mt-4 w-[calc(100%-2rem)] text-left rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-sm text-amber-900">
          <Gift className="w-4 h-4 inline-block align-[-3px] mr-1.5" />Verify your email to get <b>{c(growthCfg.ladder.first_amount)} off</b> →
        </button>
      )}
      {account && perks?.credits > 0 && (
        <label className="mx-4 mt-4 flex items-center gap-3 rounded-xl border border-gray-200 bg-white px-3.5 min-h-[52px] cursor-pointer">
          <input type="checkbox" className="w-5 h-5 accent-green-600" checked={useCredits} onChange={(e) => setUseCredits(e.target.checked)} />
          <span className="flex-1 text-sm text-gray-800">
            Use my DineVerse credits <span className="text-gray-500">(₹{Math.floor(perks.credits)} available)</span>
          </span>
          {useCredits && dv.credits > 0 && <span className="text-sm font-bold text-green-700">-{c(dv.credits)}</span>}
        </label>
      )}
      <div className="mb-2" />

      {/* Upsell suggestions */}
      {suggestions.length > 0 && (
        <div className="px-4 mb-2">
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Customers also ordered</p>
          <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-none">
            {suggestions.map((s) => (
              <button
                key={s.id}
                onClick={() => addItem({ id: s.id, menu_item_id: s.id, name: s.name, price: s.price, image_url: s.image_url })}
                className="flex-shrink-0 w-28 bg-white border border-gray-100 rounded-xl p-2 text-left hover:border-brand-300 transition-colors shadow-sm"
              >
                {s.image_url ? (
                  <img src={s.image_url} alt={s.name} className="w-full h-14 object-cover rounded-lg mb-1.5" />
                ) : (
                  <div className="w-full h-14 bg-gray-100 rounded-lg mb-1.5 flex items-center justify-center text-gray-400"><UtensilsCrossed className="w-6 h-6" /></div>
                )}
                <p className="text-xs font-semibold text-gray-800 line-clamp-2 leading-tight">{s.name}</p>
                <p className="text-xs text-brand-600 font-bold mt-0.5">{c(parseFloat(s.price))}</p>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Min-order progress bar (delivery only) */}
      {isDelivery && deliveryMinOrder > 0 && total < deliveryMinOrder && (
        <div className="mx-4 mb-2 p-3 bg-amber-50 border border-amber-200 rounded-xl">
          <div className="flex justify-between text-xs text-amber-700 font-medium mb-1.5">
            <span>Min. order for delivery: {c(deliveryMinOrder)}</span>
            <span>Add {c(deliveryMinOrder - total)} more</span>
          </div>
          <div className="w-full bg-amber-100 rounded-full h-2">
            <div
              className="bg-amber-500 h-2 rounded-full transition-all"
              style={{ width: `${Math.min((total / deliveryMinOrder) * 100, 100)}%` }}
            />
          </div>
        </div>
      )}

      {/* Your details — only when skipped on the entry screen */}
      {showDetails && (
        <div className="px-4 mt-4 space-y-3">
          <p className="text-sm font-bold text-gray-800">{t('cart.details')}</p>
          <div>
            <label className="label" htmlFor="cart-name">{t('cart.name')}</label>
            <input id="cart-name" className={`input ${detailErr.name ? 'border-red-400' : ''}`} autoComplete="name" placeholder="e.g. Rahul"
              value={details.customer_name} aria-invalid={!!detailErr.name}
              onChange={(e) => { setDetailErr((x) => ({ ...x, name: undefined })); setDetails((d) => ({ ...d, customer_name: e.target.value })); }} />
            {detailErr.name && <p className="text-red-500 text-xs mt-1">{detailErr.name}</p>}
          </div>
          <div>
            <label className="label" htmlFor="cart-phone">{t('cart.phone')}</label>
            <PhoneInput id="cart-phone" value={details.customer_phone} placeholder="e.g. 9876543210"
              error={detailErr.phone}
              onChange={(v) => { setDetailErr((x) => ({ ...x, phone: undefined })); setDetails((d) => ({ ...d, customer_phone: v })); }} />
            {!detailErr.phone && <p className="text-xs text-gray-400 mt-1">{t('cart.phoneHint')}</p>}
          </div>
          {!account && (
            <p className="text-sm text-gray-500">
              Have an account?{' '}
              <button type="button" onClick={() => navigate(`/account?from=${slug}`)} className="min-h-[40px] font-semibold text-brand-600">Log in</button>
              {' '}to keep your orders on any phone.
            </p>
          )}
        </div>
      )}

      {/* Delivery address form — only for delivery orders */}
      {isDelivery && (
        <div className="px-4 mt-4 space-y-3">
          <div className="flex items-center gap-2 mb-1">
            <Motorbike className="w-5 h-5 text-gray-700" />
            <h3 className="font-semibold text-gray-800">Delivery Details</h3>
          </div>
          {deliveryEstMins > 0 && (
            <p className="text-xs text-gray-500">Estimated delivery: ~{deliveryEstMins} min</p>
          )}
          {deliveryMinOrder > 0 && (
            <div className={`rounded-xl px-3 py-2.5 text-xs font-medium flex items-center justify-between ${
              total >= deliveryMinOrder
                ? 'bg-green-50 border border-green-200 text-green-700'
                : 'bg-amber-50 border border-amber-200 text-amber-700'
            }`}>
              <span>Min. order for delivery: {c(deliveryMinOrder)}</span>
              {total < deliveryMinOrder
                ? <span className="font-bold">Add {c(deliveryMinOrder - total)} more</span>
                : <span className="inline-flex items-center gap-1"><Check className="w-3.5 h-3.5" />Met</span>}
            </div>
          )}
          <button
            type="button"
            onClick={handleUseMyLocation}
            disabled={quoting}
            className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl border border-brand-300 text-brand-700 text-sm font-semibold bg-brand-50 disabled:opacity-60"
          >
            <MapPin className="w-4 h-4 flex-shrink-0" />{quoting ? 'Checking location…' : deliveryQuote?.source === 'gps' ? <>Using your current location <Check className="w-4 h-4" /></> : t('cart.useLocation')}
          </button>
          <input
            id="delivery-address"
            aria-label="Street address"
            aria-invalid={addrErr || undefined}
            autoComplete="address-line1"
            className={`input ${addrErr ? 'border-red-400 ring-2 ring-red-200' : ''}`}
            placeholder="House no., street, area *"
            value={deliveryForm.delivery_address}
            onChange={(e) => { setAddrErr(false); setDeliveryForm((f) => ({ ...f, delivery_address: e.target.value })); clearAddressQuote(); }}
          />
          {addrErr && <p className="text-xs text-red-600 -mt-1">The rider needs your house number and street</p>}
          <input
            aria-label="Apartment, floor, landmark"
            autoComplete="address-line2"
            className="input"
            placeholder="Apartment, floor, landmark (optional)"
            value={deliveryForm.delivery_address2}
            onChange={(e) => { setDeliveryForm((f) => ({ ...f, delivery_address2: e.target.value })); clearAddressQuote(); }}
          />
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              aria-label="City"
              autoComplete="address-level2"
              className="input flex-1"
              placeholder="City"
              value={deliveryForm.delivery_city}
              onChange={(e) => { setDeliveryForm((f) => ({ ...f, delivery_city: e.target.value })); clearAddressQuote(); }}
            />
            <input
              aria-label="Pincode"
              autoComplete="postal-code"
              inputMode="numeric"
              className="input sm:w-32"
              placeholder="Pincode"
              value={deliveryForm.delivery_zipcode}
              onChange={(e) => { setDeliveryForm((f) => ({ ...f, delivery_zipcode: e.target.value })); clearAddressQuote(); }}
            />
          </div>
          {quoteErr && !quoting && (
            <p className="text-xs text-red-600" role="alert" data-testid="delivery-quote-error">{quoteErr}</p>
          )}
          {deliveryQuote?.approximate && !quoteErr && (
            <p className="text-xs text-amber-700" data-testid="delivery-quote-approx">
              We found your PIN code area, not the exact street, so the delivery fee is approximate. Tap "Use my current location" for an exact fee.
            </p>
          )}
          <input
            aria-label="Different phone for the rider"
            className="input"
            placeholder="Different phone for the rider (optional)"
            type="tel"
            value={deliveryForm.delivery_phone}
            onChange={(e) => setDeliveryForm((f) => ({ ...f, delivery_phone: e.target.value }))}
          />
          <input
            aria-label="Delivery instructions"
            className="input"
            placeholder="Delivery instructions (optional)"
            value={deliveryForm.delivery_instructions}
            onChange={(e) => setDeliveryForm((f) => ({ ...f, delivery_instructions: e.target.value }))}
          />
        </div>
      )}

      <div className="px-4 mt-4">
        <label className="label" htmlFor="cart-field-720">{t('cart.instructions')}</label>
        <textarea id="cart-field-720"
          className="input resize-none"
          rows={2}
          placeholder="e.g. No sugar, extra spicy..."
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </div>

      {/* Offers panel — Zomato/Swiggy-style. Auto-applies when threshold met,
          tap-to-apply for coded offers. Min order is checked against pre-tax total. */}
      <OffersPanel
        offers={allOffers}
        total={total}
        offerPreview={useReward ? null : offerPreview}
        reward={account && reward ? { ...reward, applied: useReward, eligible: total >= reward.min_bill } : null}
        onApplyReward={() => setOfferChoice('dineverse')}
        onRemoveReward={() => setOfferChoice('cafe')}
        couponApplied={couponApplied}
        couponLoading={couponLoading}
        appliedCode={couponInput}
        currencyFmt={c}
        onApplyCode={async (code) => {
          if (!code) return;
          setCouponInput(code);
          setCouponLoading(true);
          try {
            const { data } = await validateCoupon(slug, {
              coupon_code: code,
              items: items.map((i) => ({
                menu_item_id: i.menu_item_id || i.id,
                quantity: i.quantity,
                variant_id: i.variant_id || null,
                selected_modifiers: i.selected_modifiers || [],
                modifier_total: i.modifier_total || 0,
              })),
              total,
            });
            setOfferPreview(data);
            setCouponApplied(true);
            setOfferChoice('cafe');
            toast.success(`Coupon applied — you save ${c(data.discount_amount)}`);
          } catch (err) {
            setCouponInput('');
            setCouponApplied(false);
            toast.error(err?.response?.data?.message || 'Coupon could not be applied');
          } finally {
            setCouponLoading(false);
          }
        }}
        onRemove={handleRemoveCoupon}
      />

      <div className="mx-4 mt-3 bg-white border border-gray-200 rounded-xl p-4">
        <p className="text-sm font-semibold text-gray-700 mb-2.5">{t('cart.addTip')}</p>
        <div className="flex gap-2 flex-wrap">
          {TIP_OPTIONS.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTip(t)}
              className={`px-3 min-h-[40px] rounded-lg text-sm font-medium border transition-colors ${
                tip === t
                  ? 'bg-brand-500 text-white border-brand-500'
                  : 'bg-white text-gray-600 border-gray-200 hover:border-brand-300'
              }`}
            >
              {t === 0 ? 'No tip' : c(t)}
            </button>
          ))}
          <input
            type="number"
            min="0"
            placeholder="Custom"
            inputMode="numeric"
            aria-label="Custom tip"
            className="border border-gray-200 rounded-lg px-3 min-h-[40px] text-sm w-24 focus:border-brand-400 outline-none"
            value={tip > 0 && !TIP_OPTIONS.includes(tip) ? tip : ''}
            onChange={(e) => setTip(Math.max(0, parseFloat(e.target.value) || 0))}
          />
        </div>
      </div>

      <div className="mx-4 mt-4 bg-gray-50 rounded-xl p-4">
        <h3 className="font-semibold text-gray-800 mb-3">{t('cart.summary')}</h3>
        <div className="space-y-3 text-sm">
          {/* Prices already include GST: one line, tax shown small under it.
              GST added on top: the CGST/SGST lines the customer pays. */}
          {hasGst && taxInclusive && (
            <div>
              <div className="flex justify-between text-gray-600">
                <span>Item total</span>
                <span>{c(total)}</span>
              </div>
              <p className="text-[11px] text-gray-400 mt-0.5">Includes GST {c(totalTax)} (CGST {c(totalTax / 2)} + SGST {c(totalTax / 2)})</p>
            </div>
          )}
          {hasGst && !taxInclusive && (
            <>
              <div className="flex justify-between text-gray-600">
                <span>Subtotal</span>
                <span>{c(total)}</span>
              </div>
              {discountAmt > 0 && (
                <div className="flex justify-between text-green-600 font-medium">
                  <span>Discount</span>
                  <span>-{c(discountAmt)}</span>
                </div>
              )}
              <div className="flex justify-between text-gray-500">
                <span>GST {gstRate}% (CGST + SGST)</span>
                <span>{c(totalTax)}</span>
              </div>
            </>
          )}

          {!hasGst && (
            <div className="flex justify-between text-gray-600">
              <span>Subtotal</span>
              <span>{c(total)}</span>
            </div>
          )}

          {offerPreview?.applied && offerAmt > 0 && (
            <div className="flex justify-between text-green-600 font-medium">
              <span className="inline-flex items-center gap-1.5"><PartyPopper className="w-4 h-4" />{offerPreview.offer_name || 'Offer applied'}</span>
              <span>-{c(offerAmt)}</span>
            </div>
          )}

          {dv.reward > 0 && (
            <div className="flex justify-between text-green-600 font-medium" data-testid="reward-line">
              <span className="flex items-center gap-1"><Gift className="w-4 h-4" />DineVerse reward</span>
              <span>-{c(dv.reward)}</span>
            </div>
          )}

          {dv.credits > 0 && (
            <div className="flex justify-between text-green-600 font-medium">
              <span className="inline-flex items-center gap-1.5"><Coins className="w-4 h-4" />DineVerse credits</span>
              <span>-{c(dv.credits)}</span>
            </div>
          )}

          {tip > 0 && (
            <div className="flex justify-between text-gray-600">
              <span>{t('cart.tip')}</span>
              <span>{c(tip)}</span>
            </div>
          )}

          {isDelivery && (
            <div className="flex justify-between text-gray-600">
              <span className="inline-flex items-center gap-1.5"><Motorbike className="w-4 h-4" />Delivery fee</span>
              <span>
                {deliveryQuote?.distance_km != null && <span className="text-xs text-gray-400 mr-1">{deliveryQuote.approximate ? 'about ' : ''}{deliveryQuote.distance_km} km{deliveryQuote.by_road ? ' by road' : ''} ·</span>}
                {feeWaived > 0 ? (
                  <><s className="text-gray-400 mr-1">{c(deliveryFee)}</s><span className="text-green-700 font-semibold" data-testid="delivery-free">Free</span></>
                ) : deliveryFee > 0 ? c(deliveryFee) : 'Free'}
              </span>
            </div>
          )}
          {feeWaived > 0 && (
            <p className="text-xs text-green-700 -mt-1">Your first DineVerse delivery is on us</p>
          )}

          {handlingFee > 0 && (
            <div className="flex justify-between text-gray-500" data-testid="handling-fee">
              <span className="flex items-center gap-1" title="Packing check and rider coordination">Handling charge</span>
              <span>{c(handlingFee)}</span>
            </div>
          )}

          {platformFee > 0 && (
            <div className="flex justify-between text-gray-500">
              <span className="flex items-center gap-1">
                {dvRates ? 'Platform fee' : 'App fee'}
                <span className="text-[10px] bg-gray-100 text-gray-400 rounded px-1">DineVerse</span>
              </span>
              <span>{c(platformFee)}</span>
            </div>
          )}
          {dvRates && (
            <p className="text-[11px] text-gray-400 -mt-1" data-testid="dv-note">Delivered by a DineVerse rider. Delivery fee and handling go to the rider.</p>
          )}

          <div className="flex justify-between items-center font-bold text-gray-900 pt-3 border-t border-gray-200">
            <span className="text-base">Total amount due</span>
            <span className="text-base">{c(grandTotal)}</span>
          </div>
        </div>
      </div>

      {/* Takeaway: pay part or all now, straight to the café, so the kitchen
          only cooks orders that will be collected */}
      {needsAdvance && (
        <fieldset className="mx-4 mt-3 bg-white border border-gray-200 rounded-xl p-4" data-testid="advance-choice">
          <legend className="sr-only">Pay now</legend>
          <p className="text-sm font-semibold text-gray-800">Pay now to {cafePay?.name || 'the café'} (UPI)</p>
          <p className="text-xs text-gray-500 mt-0.5 mb-3">The kitchen starts when your payment arrives.{dvRates ? ' Delivery orders are paid in full, so nothing is collected at your door.' : ''}</p>
          <div className={`grid gap-2 ${dvRates ? 'grid-cols-1' : 'grid-cols-2'}`}>
            {(dvRates ? [100] : [50, 100]).map((pct) => {
              const amt = advanceAmount(grandTotal, pct);
              const on = dvRates ? true : advancePct === pct;
              return (
                <label key={pct} className={`min-h-[56px] rounded-xl border-2 px-3 py-2 cursor-pointer flex flex-col justify-center ${on ? 'border-brand-500 bg-brand-50' : 'border-gray-200'}`}>
                  <input type="radio" name="advance" value={pct} checked={on} onChange={() => setAdvancePct(pct)} className="sr-only" />
                  <span className="text-sm font-bold text-gray-900">{pct === 100 ? 'Full' : 'Half'} · {c(amt)}</span>
                  <span className="text-[11px] text-gray-500">{pct === 100 ? (dvRates ? 'Nothing at delivery' : 'Nothing at pickup') : `${c(Math.max(0, grandTotal - amt))} at pickup`}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
      )}

      <div className="fixed left-0 right-0 bottom-0 z-30 bg-white border-t border-gray-200 px-4 pt-3 shadow-[0_-4px_16px_rgba(0,0,0,0.06)]" style={{ paddingBottom: 'calc(12px + env(safe-area-inset-bottom))' }}>
        <div className="max-w-2xl mx-auto space-y-2">
          {!cafeOpen && (
            <div className="flex items-center gap-2 bg-red-50 border border-red-200 rounded-xl px-3 py-2 text-xs text-red-700 font-medium">
              <CircleAlert className="w-4 h-4 flex-shrink-0" />This café is currently closed — orders cannot be placed right now.
            </div>
          )}
          {orderError && (
            <div className="bg-red-50 border border-red-200 rounded-xl px-3 py-2 text-xs text-red-700 space-y-2">
              <p className="flex items-start gap-1.5"><AlertTriangle className="w-4 h-4 flex-shrink-0" /><span>{orderError}</span></p>
              <div className="flex items-center gap-3">
                {soldOut.length > 0 ? (
                  <button
                    onClick={() => {
                      items.filter((i) => soldOut.includes(i.menu_item_id || i.id)).forEach((i) => removeItem(i.id));
                      setSoldOut([]); setOrderError(null);
                      toast.success('Removed — check your cart and place the order');
                    }}
                    className="font-semibold underline"
                  >
                    Remove sold-out {soldOut.length > 1 ? 'items' : 'item'}
                  </button>
                ) : (
                <button
                  onClick={handlePlaceOrder}
                  disabled={loading}
                  className="font-semibold underline disabled:opacity-50"
                >
                  Try again
                </button>
                )}
                <button
                  onClick={() => navigate(`/cafe/${slug}/my-orders`)}
                  className="font-semibold underline text-teal-700"
                >
                  Check My Orders <ChevronRight className="inline-block w-4 h-4 align-[-3px]" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
          <button
            onClick={() => {
              // Validate delivery form before opening confirm modal so errors show inline
              if (!checkDetails()) return;
              if (askTableIfMissing()) return;
              if (isDelivery && !deliveryForm.delivery_address.trim()) {
                setAddrErr(true);
                const el = document.getElementById('delivery-address');
                el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                el?.focus({ preventScroll: true });
                toast.error('Please enter your delivery address', { id: 'addr' });
                return;
              }
              setShowConfirm(true);
            }}
            disabled={loading || offline || !cafeOpen || (isDelivery && deliveryMinOrder > 0 && total < deliveryMinOrder)}
            className="btn-primary w-full flex items-center justify-between disabled:opacity-50 disabled:cursor-not-allowed"
            title={!cafeOpen ? 'This café is currently closed' : undefined}
          >
            <span>
              {offline ? 'No internet — waiting…' : loading ? 'Sending…' : needsAdvance ? 'Continue to pay' : t('cart.placeOrder')}
            </span>
            <span>{c(needsAdvance ? advanceNow : grandTotal)}</span>
          </button>
        </div>
      </div>

      {/* Table / order-type re-confirm modal — shown when previous orders are all paid */}
      {showTableModal && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 px-4 pb-6">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm overflow-hidden">
            <div className="h-1 bg-brand-500 rounded-t-2xl" />
            <div className="p-5 space-y-4">
              <div className="text-center">
                <div className="w-12 h-12 bg-amber-50 text-amber-600 rounded-full flex items-center justify-center mx-auto mb-3">
                  <UtensilsCrossed className="w-6 h-6" />
                </div>
                <h3 className="font-bold text-gray-900 text-lg">{tableWhy === 'choose' ? 'Where are you sitting?' : 'New Order?'}</h3>
                <p className="text-sm text-gray-500 mt-1">
                  {tableWhy === 'choose' ? 'Pick your table so the food comes to the right place.' : isDelivery ? 'Your previous order is done. Check the order type for this new order.' : "Your previous order was paid. Please confirm where you're sitting for this new order."}
                </p>
              </div>

              {/* Order type selector */}
              <div>
                <label className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1.5 block">Order Type</label>
                <div className="flex rounded-xl border border-gray-200 overflow-hidden">
                  {[
                    { key: 'dine-in',  label: 'Dine In', Icon: UtensilsCrossed },
                    { key: 'takeaway', label: 'Takeaway', Icon: ShoppingBag },
                    { key: 'delivery', label: 'Delivery', Icon: Motorbike },
                  ].map(({ key, label, Icon }) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setTableForm((f) => ({ ...f, order_type: key, table_number: '' }))}
                      className={`flex-1 py-2.5 px-1 inline-flex items-center justify-center gap-1.5 text-sm font-medium transition-colors ${
                        tableForm.order_type === key ? 'bg-brand-500 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'
                      }`}
                    >
                      <Icon className="w-4 h-4 flex-shrink-0" />{label}
                    </button>
                  ))}
                </div>
              </div>

              {tableForm.order_type === 'dine-in' && tableAreas.length > 0 && (
                <div>
                  <label className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1.5 block">Area</label>
                  <select
                    className="input"
                    value={tableForm.area_id}
                    onChange={(e) => setTableForm((f) => ({ ...f, area_id: e.target.value, table_number: '' }))}
                  >
                    <option value="">All areas</option>
                    {tableAreas.map((area) => (
                      <option key={area.id} value={area.id}>{area.name}</option>
                    ))}
                  </select>
                </div>
              )}

              {tableForm.order_type === 'dine-in' && (
                <div>
                  <label className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1.5 block">Table Number</label>
                  <div className="relative">
                    <input
                      ref={tableInputRef}
                      type="text"
                      className="input"
                      placeholder="e.g. 5 or Table 5"
                      value={tableForm.table_number}
                      autoComplete="off"
                      onChange={(e) => {
                        setTableForm((f) => ({ ...f, table_number: e.target.value }));
                        setTableDropOpen(true);
                      }}
                      onFocus={() => setTableDropOpen(true)}
                      onBlur={() => setTimeout(() => setTableDropOpen(false), 150)}
                    />
                    {/* Suggestions from fetched tables */}
                    {tableDropOpen && tableSuggestions.length > 0 && (
                      <div className="absolute z-20 left-0 right-0 mt-1 bg-white border border-gray-200 rounded-xl shadow-lg overflow-y-auto max-h-64">
                        {tableSuggestions.map((t) => (
                          <button
                            key={t.id}
                            type="button"
                            onMouseDown={(e) => {
                              e.preventDefault();
                              setTableForm((f) => ({ ...f, table_number: t.label, area_id: String(t.area_id) }));
                              setTableDropOpen(false);
                            }}
                            className="w-full text-left px-4 py-2.5 text-sm hover:bg-brand-50 flex items-center justify-between"
                          >
                            <span className="font-medium text-gray-800">{t.label}</span>
                            {t.area_name && t.area_name !== 'General' && (
                              <span className="text-xs text-gray-400">{t.area_name}</span>
                            )}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {tableForm.order_type === 'takeaway' && (
                <p className="text-xs text-gray-500 bg-brand-50 border border-brand-100 rounded-lg px-3 py-2">
                  Your order will be ready for pickup at the counter.
                </p>
              )}

              {tableForm.order_type === 'delivery' && (
                <p className="text-xs text-gray-500 bg-blue-50 border border-blue-100 rounded-lg px-3 py-2">
                  Delivery details will be collected in the cart before checkout.
                </p>
              )}

              <div className="flex flex-col gap-2 pt-1">
                <button
                  onClick={handleConfirmTable}
                  className="btn-primary w-full py-3"
                >
                  Confirm & Continue
                </button>
                <button
                  onClick={() => navigate(`/cafe/${slug}`)}
                  className="btn-secondary w-full py-3"
                >
                  Back to Entry
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 px-4 pb-6"
          onClick={(e) => { if (e.target === e.currentTarget) setShowConfirm(false); }}
        >
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm overflow-hidden">
            <div className="h-1 bg-brand-500 rounded-t-2xl" />

            <div className="p-5 space-y-4">
              <div className="text-center">
                <div className="w-14 h-14 bg-brand-50 text-brand-600 rounded-full flex items-center justify-center mx-auto mb-3">
                  <BellRing className="w-7 h-7" />
                </div>
                <h3 className="font-bold text-gray-900 text-lg">Confirm Your Order?</h3>
                <p className="text-sm text-gray-500 mt-2 leading-relaxed">
                  Once the café confirms your order,{' '}
                  <span className="font-semibold text-gray-800">it cannot be modified or cancelled.</span>
                </p>
              </div>

              {session.order_type === 'dine-in' && (
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 space-y-1">
                  <p className="text-xs font-semibold text-amber-800">Ordering more later?</p>
                  <p className="text-xs text-amber-700 leading-relaxed">
                    You can place another order anytime. It reaches the kitchen separately and
                    is added to your table's final bill.
                  </p>
                </div>
              )}

              {session.cafe_name && (
                <div className="flex items-center justify-center gap-2 bg-green-50 border border-green-200 rounded-xl px-4 py-2.5">
                  <Lock className="w-5 h-5 text-green-600 flex-shrink-0" />
                  <div className="text-center">
                    <p className="text-xs text-green-700">Payment goes to</p>
                    <p className="text-sm font-bold text-green-900">{session.cafe_name}</p>
                  </div>
                </div>
              )}

              <div className="bg-gray-50 rounded-xl px-4 py-3 space-y-1">
                <div className="flex justify-between text-sm text-gray-500">
                  <span>{itemCount} item{itemCount !== 1 ? 's' : ''}</span>
                  <span>{session.table_number || session.order_type}</span>
                </div>
                {hasGst && (
                  <div className="flex justify-between text-xs text-gray-400">
                    <span>GST ({gstRate}%)</span>
                    <span>{taxInclusive ? 'included' : `+${c(totalTax)}`}</span>
                  </div>
                )}
                {discountAmt > 0 && (
                  <div className="flex justify-between text-xs text-green-600">
                    <span>Discount</span>
                    <span>-{c(discountAmt)}</span>
                  </div>
                )}
                {tip > 0 && (
                  <div className="flex justify-between text-xs text-gray-400">
                    <span>{t('cart.tip')}</span>
                    <span>{c(tip)}</span>
                  </div>
                )}
                {isDelivery && deliveryFee > 0 && (
                  <div className="flex justify-between text-xs text-gray-400">
                    <span>Delivery fee</span>
                    <span>{feeWaived > 0 ? 'Free' : c(deliveryFee)}</span>
                  </div>
                )}
                {handlingFee > 0 && (
                  <div className="flex justify-between text-xs text-gray-400">
                    <span>Handling charge</span>
                    <span>{c(handlingFee)}</span>
                  </div>
                )}
                {platformFee > 0 && (
                  <div className="flex justify-between text-xs text-gray-400" data-testid="confirm-app-fee">
                    <span>{dvRates ? 'Platform fee' : 'App fee'} (DineVerse)</span>
                    <span>{c(platformFee)}</span>
                  </div>
                )}
                <div className="flex justify-between font-bold text-gray-900 pt-1 border-t border-gray-200">
                  <span>Total</span>
                  <span>{c(grandTotal)}</span>
                </div>
              </div>

              <p className="text-center text-xs text-gray-400 leading-relaxed">
                By placing this order you agree to the café's service terms.
                See DineVerse{' '}
                <a href="/terms" target="_blank" rel="noreferrer" className="underline hover:text-gray-600">Terms</a>
                {' & '}
                <a href="/privacy" target="_blank" rel="noreferrer" className="underline hover:text-gray-600">Privacy Policy</a>.
              </p>

              <div className="flex flex-col gap-2 pt-1">
                <button
                  onClick={handlePlaceOrder}
                  disabled={loading || offline}
                  className="btn-primary w-full py-3 disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {offline ? 'No internet — waiting…' : loading ? 'Sending…' : t('cart.confirmPlace')}
                </button>
                <button
                  onClick={() => setShowConfirm(false)}
                  className="btn-secondary w-full py-3"
                >
                  Review Cart
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────
// OffersPanel — Zomato/Swiggy-style "Offers for you" section.
//
// Logic:
//   • Currently applied offer (auto OR coupon) shows at the top with
//     "Applied · Remove" and the savings amount.
//   • Coupon-coded offers visible to the customer with their code; tap
//     "Apply" to use that specific code (becomes the manual coupon).
//   • Codeless offers show a "Auto-applied when ₹X" hint or, if eligible,
//     a "Best offer" badge confirming the auto path will pick it.
//   • Locked offers (min_order not met) show progress: "Add ₹X more".
//   • Combo offers point the customer back to the menu's Deals tab.
// ────────────────────────────────────────────────────────────────────
function OffersPanel({ offers, total, offerPreview, reward, onApplyReward, onRemoveReward, couponApplied, couponLoading, appliedCode, currencyFmt, onApplyCode, onRemove }) {
  const c = currencyFmt;
  const orderTotal = parseFloat(total) || 0;

  // Currently applied offer
  const appliedName = offerPreview?.applied ? offerPreview.offer_name : null;
  const appliedFundedBy = offerPreview?.applied ? offerPreview.funded_by : null;
  const appliedOfferId = offerPreview?.offer_id || null;
  const appliedPlatformOfferId = offerPreview?.platform_offer_id || null;
  const appliedDiscount = parseFloat(offerPreview?.discount_amount || 0);

  // Group offers
  const visibleOffers = (offers || []).filter((o) => o.offer_type !== 'combo');
  const comboCount = (offers || []).filter((o) => o.offer_type === 'combo').length;

  const isApplied = (o) => {
    if (!offerPreview?.applied) return false;
    // ID-based match when available (coupon path returns IDs)
    if (o.funded_by === 'platform' && appliedPlatformOfferId) return o.id === appliedPlatformOfferId;
    if (o.funded_by !== 'platform' && appliedOfferId) return o.id === appliedOfferId;
    // Fallback: name + funded_by match (auto-apply path)
    return o.name === appliedName && (o.funded_by || 'owner') === (appliedFundedBy || 'owner');
  };

  const offerLabel = (o) => {
    if (o.offer_type === 'percentage')   return `${parseFloat(o.discount_value)}% OFF`;
    if (o.offer_type === 'fixed')        return `${c(o.discount_value)} OFF`;
    if (o.offer_type === 'first_order')  return `${parseFloat(o.discount_value)}% OFF · First order`;
    if (o.offer_type === 'bogo')         return 'Buy 2 Get 1 Free';
    return 'Offer';
  };

  const minNeeded = (o) => Math.max(0, parseFloat(o.min_order_amount || 0) - orderTotal);

  return (
    <div className="mx-4 mt-4">
      {/* Applied banner — sticky on top so customer always sees the discount */}
      {appliedName && (
        <div className={`flex items-center gap-2 rounded-xl px-4 py-3 border-2 mb-3 ${
          appliedFundedBy === 'platform' ? 'bg-purple-50 border-purple-300' : 'bg-green-50 border-green-300'
        }`}>
          {appliedFundedBy === 'platform' ? <Zap className="w-5 h-5 text-purple-600 flex-shrink-0" /> : <Check className="w-5 h-5 text-green-600 flex-shrink-0" />}
          <div className="flex-1 min-w-0">
            <p className={`text-sm font-bold truncate ${appliedFundedBy === 'platform' ? 'text-purple-800' : 'text-green-800'}`}>
              {appliedName} {couponApplied && appliedCode ? `· ${appliedCode}` : ''}
            </p>
            <p className={`text-xs ${appliedFundedBy === 'platform' ? 'text-purple-600' : 'text-green-600'}`}>
              You saved {c(appliedDiscount)}
            </p>
          </div>
          <button onClick={onRemove} className="text-xs font-semibold text-gray-500 hover:text-red-500 px-2 py-1">Remove</button>
        </div>
      )}

      {reward?.applied && (
        <div className="flex items-center gap-2 rounded-xl px-4 py-3 border-2 mb-3 bg-green-50 border-green-300" data-testid="reward-applied">
          <Check className="w-5 h-5 text-green-600 flex-shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-bold truncate text-green-800">DineVerse reward</p>
            <p className="text-xs text-green-600">You saved {c(reward.amount)}</p>
          </div>
          <button onClick={onRemoveReward} className="text-xs font-semibold text-gray-500 hover:text-red-500 px-2 py-1">Remove</button>
        </div>
      )}

      {/* Offers list */}
      {visibleOffers.length === 0 && comboCount === 0 && !reward ? null : (
        <div className="bg-white border border-gray-100 rounded-2xl shadow-sm overflow-hidden">
          <div className="px-4 py-3 bg-gradient-to-r from-brand-50 via-brand-100 to-brand-50 border-b border-gray-100 flex items-center justify-between">
            <h3 className="font-bold text-sm text-gray-900 flex items-center gap-1.5"><PartyPopper className="w-4 h-4 text-brand-600" />Offers for you</h3>
            <span className="text-[10px] font-bold uppercase tracking-wide text-brand-600">
              {visibleOffers.length}{comboCount > 0 ? ` + ${comboCount} combos` : ''}
            </span>
          </div>

          <p className="px-4 py-1.5 text-[11px] text-gray-500 border-b border-gray-50">One offer per order. The best one is applied for you.</p>
          <div className="divide-y divide-gray-50 max-h-72 overflow-y-auto">
            {reward && (
              <div className={`px-4 py-3 flex items-start gap-3 ${reward.applied ? 'bg-green-50/50' : ''}`} data-testid="reward-offer">
                <div className="flex-shrink-0 w-11 h-11 rounded-xl flex items-center justify-center bg-green-100 text-green-700"><Gift className="w-5 h-5" /></div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-xs font-black uppercase text-green-700">{c(reward.amount)} OFF</span>
                    <span className="text-[10px] bg-green-100 text-green-700 font-bold px-1.5 rounded">DineVerse</span>
                  </div>
                  <p className="text-sm font-semibold text-gray-800 mt-0.5">Your DineVerse reward</p>
                  <p className="text-[11px] text-gray-500 mt-0.5">
                    {reward.eligible ? `On bills of ${c(reward.min_bill)} or more` : `Add ${c(Math.max(0, reward.min_bill - orderTotal))} more to unlock`}
                  </p>
                </div>
                <div className="flex-shrink-0 self-center">
                  {reward.applied ? (
                    <span className="inline-block text-[10px] font-bold text-green-700 bg-green-100 px-2 py-1 rounded-md">APPLIED</span>
                  ) : reward.eligible ? (
                    <button onClick={onApplyReward} data-testid="apply-reward"
                      className="text-xs font-bold text-brand-600 border border-brand-300 rounded-lg px-3 py-1.5 hover:bg-brand-50">Apply</button>
                  ) : <span className="inline-block text-[10px] font-medium text-gray-400">—</span>}
                </div>
              </div>
            )}
            {visibleOffers.map((o) => {
              const applied  = isApplied(o);
              const eligible = orderTotal >= parseFloat(o.min_order_amount || 0);
              const hasCode  = !!o.coupon_code;
              const platform = o.funded_by === 'platform';
              const need     = minNeeded(o);

              return (
                <div key={o.id} className={`px-4 py-3 flex items-start gap-3 ${applied ? 'bg-green-50/50' : ''}`}>
                  <div className={`flex-shrink-0 w-11 h-11 rounded-xl flex items-center justify-center text-lg ${
                    platform ? 'bg-purple-100 text-purple-600' : 'bg-brand-100 text-brand-600'
                  }`}>
                    {platform ? <Zap className="w-5 h-5" /> : (o.offer_type === 'first_order' ? <Medal className="w-5 h-5" /> : o.offer_type === 'bogo' ? <Gift className="w-5 h-5" /> : <Tag className="w-5 h-5" />)}
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className={`text-xs font-black uppercase ${platform ? 'text-purple-700' : 'text-brand-700'}`}>
                        {offerLabel(o)}
                      </span>
                      {o.max_discount_amount && (
                        <span className="text-[10px] text-gray-400 font-medium">up to {c(o.max_discount_amount)}</span>
                      )}
                      {platform && (
                        <span className="text-[10px] bg-purple-100 text-purple-700 font-bold px-1.5 rounded">DineVerse</span>
                      )}
                    </div>
                    <p className="text-sm font-semibold text-gray-800 mt-0.5 truncate">{o.name}</p>
                    {o.description && (
                      <p className="text-[11px] text-gray-500 mt-0.5 line-clamp-2">{o.description}</p>
                    )}

                    {/* Status row */}
                    <div className="mt-1.5 text-[11px]">
                      {applied ? (
                        <span className="text-green-700 font-bold inline-flex items-center gap-1"><Check className="w-3.5 h-3.5" />Applied</span>
                      ) : !eligible ? (
                        <div>
                          <div className="flex items-center gap-1 text-amber-700 font-medium mb-1">
                            <Lock className="w-3.5 h-3.5" />Add {c(need)} more to unlock
                          </div>
                          <div className="w-full bg-amber-100 rounded-full h-1.5">
                            <div
                              className="bg-amber-400 h-1.5 rounded-full transition-all duration-300"
                              style={{ width: `${Math.min((orderTotal / parseFloat(o.min_order_amount)) * 100, 100)}%` }}
                            />
                          </div>
                        </div>
                      ) : hasCode ? (
                        <span className="text-gray-500">Tap "Apply" to use code <span className="font-mono font-bold">{o.coupon_code}</span></span>
                      ) : (
                        <span className="text-gray-500">
                          Auto-applied — {parseFloat(o.min_order_amount || 0) > 0
                            ? `min order ${c(o.min_order_amount)}`
                            : 'no minimum'}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Action button */}
                  <div className="flex-shrink-0 self-center">
                    {applied ? (
                      <span className="inline-block text-[10px] font-bold text-green-700 bg-green-100 px-2 py-1 rounded-md">APPLIED</span>
                    ) : !eligible ? (
                      <span className="inline-block text-[10px] font-medium text-gray-400">—</span>
                    ) : hasCode ? (
                      <button
                        onClick={() => onApplyCode(o.coupon_code)}
                        disabled={couponLoading || couponApplied}
                        className="text-xs font-bold text-brand-600 hover:text-brand-700 border border-brand-300 rounded-lg px-3 py-1.5 hover:bg-brand-50 disabled:opacity-40 transition-colors"
                      >
                        {couponLoading ? '…' : 'Apply'}
                      </button>
                    ) : reward?.applied ? (
                      <button onClick={onRemoveReward}
                        className="text-xs font-bold text-brand-600 border border-brand-300 rounded-lg px-3 py-1.5 hover:bg-brand-50">Apply</button>
                    ) : (
                      <span className="inline-block text-[10px] font-bold text-gray-500 bg-gray-100 px-2 py-1 rounded-md">AUTO</span>
                    )}
                  </div>
                </div>
              );
            })}

            {comboCount > 0 && (
              <div className="px-4 py-3 bg-gray-50 text-center">
                <p className="text-xs text-gray-500">
                  <Gift className="w-3.5 h-3.5 inline-block align-[-2px] mr-1" />{comboCount} combo deal{comboCount !== 1 ? 's' : ''} available — see them in the menu
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
