import { useState, useEffect, useCallback, useRef } from 'react';
import { useCafeMenuStyle } from '../../menuStyles/MenuStyleContext';
import { Helmet } from 'react-helmet-async';
import { useParams, useNavigate, useSearchParams, Link } from 'react-router-dom';
import { io } from 'socket.io-client';
import SOCKET_URL from '../../utils/socketUrl';
import { getCafeBySlug, getCafeTables, createReservation, joinWaitlist, getWaitlistPosition, checkReservationByPhone, getTableByQr, moveToTable } from '../../services/api';
import { loadOrders, upsertOrder } from '../../utils/cafeOrderStorage';
import { loadReservations, upsertReservation, removeReservation } from '../../utils/cafeReservationStorage';
import { loadWaitlist, upsertWaitlist, removeWaitlist } from '../../utils/cafeWaitlistStorage';
import { trackVisit } from '../../utils/visitedCafes';
import { getScheduleStatus, getTodayHours } from '../../utils/scheduleUtils';
import { fmtCurrency, fmtHHMM } from '../../utils/formatters';
import LoadingSpinner from '../../components/LoadingSpinner';
import PhoneInput from '../../components/PhoneInput';
import toast from 'react-hot-toast';
import { pushNotification } from '../../utils/customerNotifications';
import { useT } from '../../i18n';
import LanguageSwitcher from '../../components/LanguageSwitcher';
import RatingPill from '../../components/RatingPill';
import { getCustomer } from '../../utils/customerAccount';
import {
  Hourglass, CircleCheck, CircleX, UtensilsCrossed, Clock, SearchX, CircleExclamationPoint as CircleAlert, TriangleExclamationPoint as AlertTriangle,
  Motorbike, Gift, ShoppingBag, Check, CalendarDays, MapPin, X, ChevronRight } from 'lucide-react';

const RESERVATION_STATUS = {
  pending:   { label: 'Pending Confirmation', color: 'bg-yellow-100 text-yellow-800', icon: Hourglass },
  confirmed: { label: 'Confirmed!',           color: 'bg-green-100 text-green-800',  icon: CircleCheck },
  cancelled: { label: 'Cancelled',            color: 'bg-red-100 text-red-800',      icon: CircleX },
  completed: { label: 'Completed',            color: 'bg-gray-100 text-gray-600',    icon: UtensilsCrossed },
  no_show:   { label: 'Expired / No-show',    color: 'bg-gray-100 text-gray-500',    icon: Clock },
};

function parseNameStyle(raw) {
  if (!raw || raw === 'normal') return {};
  if (raw === 'bold')        return { fontWeight: 'bold' };
  if (raw === 'italic')      return { fontStyle: 'italic' };
  if (raw === 'bold-italic') return { fontWeight: 'bold', fontStyle: 'italic' };
  try {
    const obj = JSON.parse(raw);
    return {
      ...(obj.fontFamily && obj.fontFamily !== 'inherit' ? { fontFamily: obj.fontFamily } : {}),
      ...(obj.fontSize ? { fontSize: obj.fontSize + 'px' } : {}),
      ...(obj.bold  ? { fontWeight: 'bold' }   : {}),
      ...(obj.italic ? { fontStyle: 'italic' } : {}),
    };
  } catch { return {}; }
}

// Returns today as YYYY-MM-DD and current time as HH:MM (local)
function nowParts() {
  const d = new Date();
  const date = d.toLocaleDateString('en-CA'); // YYYY-MM-DD
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return { date, time };
}

// Map DB business_type → Schema.org @type
const SCHEMA_TYPE = {
  restaurant:    'Restaurant',
  cafe:          'CafeOrCoffeeShop',
  coffee_shop:   'CafeOrCoffeeShop',
  bakery:        'Bakery',
  bar:           'BarOrPub',
  food_truck:    'FoodEstablishment',
};

// Convert opening_hours JSONB { mon: { open, close, closed }, … } → Schema.org strings
// e.g. "Mo-Fr 09:00-21:00"
function hoursToSchema(hours) {
  if (!hours || typeof hours !== 'object') return [];
  const DAY = { mon: 'Mo', tue: 'Tu', wed: 'We', thu: 'Th', fri: 'Fr', sat: 'Sa', sun: 'Su' };
  return Object.entries(hours)
    .filter(([, v]) => !v?.closed && v?.open && v?.close)
    .map(([day, v]) => `${DAY[day] || day} ${v.open}-${v.close}`);
}

function CafeSeoHead({ cafe, slug }) {
  const pageUrl     = `https://www.dine-verse.com/cafe/${slug}`;
  const title       = `${cafe.name} — Order Online | DineVerse`;
  const description = cafe.description
    ? `${cafe.description.slice(0, 140)}…`
    : `Order food from ${cafe.name}${cafe.city ? ` in ${cafe.city}` : ''}. Place your order online via DineVerse.`;
  const image = cafe.cover_image_url || cafe.logo_url || 'https://www.dine-verse.com/.preview.png';

  const schemaType = SCHEMA_TYPE[cafe.business_type] || 'FoodEstablishment';

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type':    schemaType,
    name:       cafe.name,
    url:        pageUrl,
    ...(image !== 'https://www.dine-verse.com/.preview.png' && { image }),
    ...(cafe.phone     && { telephone: cafe.phone }),
    ...(cafe.address   && {
      address: {
        '@type':         'PostalAddress',
        streetAddress:   cafe.address,
        ...(cafe.city   && { addressLocality: cafe.city }),
        addressCountry:  cafe.country || 'IN',
      },
    }),
    ...(cafe.latitude && cafe.longitude && {
      geo: {
        '@type':    'GeoCoordinates',
        latitude:   parseFloat(cafe.latitude),
        longitude:  parseFloat(cafe.longitude),
      },
    }),
    ...(cafe.avg_rating && parseInt(cafe.rating_count) > 0 && {
      aggregateRating: {
        '@type':       'AggregateRating',
        ratingValue:   String(cafe.avg_rating),
        reviewCount:   String(cafe.rating_count),
        bestRating:    '5',
        worstRating:   '1',
      },
    }),
    hasMenu: `${pageUrl}/menu`,
    menu:    `${pageUrl}/menu`,
    ...(cafe.opening_hours && {
      openingHours: hoursToSchema(
        typeof cafe.opening_hours === 'string'
          ? JSON.parse(cafe.opening_hours)
          : cafe.opening_hours
      ),
    }),
    servesCuisine: 'Indian',
    potentialAction: {
      '@type':  'ViewAction',
      target:   pageUrl,
    },
  };

  return (
    <Helmet>
      <title>{title}</title>
      <meta name="description" content={description} />
      <link rel="canonical" href={pageUrl} />

      {/* Open Graph */}
      <meta property="og:type"        content="restaurant" />
      <meta property="og:url"         content={pageUrl} />
      <meta property="og:title"       content={title} />
      <meta property="og:description" content={description} />
      <meta property="og:image"       content={image} />
      <meta property="og:site_name"   content="DineVerse" />

      {/* Twitter */}
      <meta name="twitter:card"        content="summary_large_image" />
      <meta name="twitter:title"       content={title} />
      <meta name="twitter:description" content={description} />
      <meta name="twitter:image"       content={image} />

      {/* JSON-LD structured data */}
      <script type="application/ld+json">
        {JSON.stringify(jsonLd)}
      </script>
    </Helmet>
  );
}

export default function CafeEntry() {
  const { t } = useT();
  const { slug } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [cafe, setCafe]           = useState(null);
  const [areas, setAreas]         = useState([]);
  const [hasTables, setHasTables] = useState(false);
  const [loading, setLoading]     = useState(true);
  const [showReserve, setShowReserve]   = useState(false);
  const [showWaitlist, setShowWaitlist] = useState(false);
  const [myBookings, setMyBookings] = useState([]);
  // This device's waitlist spots, shown on the page after the pop-up closes
  const [myWaitlist, setMyWaitlist] = useState([]);
  const refreshWaitlist = () => setMyWaitlist(loadWaitlist(slug).filter((w) => w.status === 'waiting' || w.status === 'seated'));
  const socketRef = useRef(null);

  const tableFromUrl = searchParams.get('table') || '';
  const tableTokenFromUrl = searchParams.get('t') || '';
  // Open orders from this device at another table → offer to move them here
  const [movePrompt, setMovePrompt] = useState(null); // { from, to, tokens }
  const [moving, setMoving] = useState(false);
  const [form, setForm] = useState(() => {
    try {
      const saved = localStorage.getItem(`session_${slug}`);
      const base = saved
        ? JSON.parse(saved)
        : { customer_name: '', customer_phone: '', area_id: '', table_id: '', table_number: '', order_type: 'dine-in' };
      // QR table param always wins over stale session value. A table token
      // is only trusted from a fresh scan (≤ 4 h); the server re-checks it.
      if (tableFromUrl) base.table_number = tableFromUrl;
      // Logged-in customers never retype their name and number
      const acct = getCustomer();
      if (acct) {
        base.customer_name  = base.customer_name  || acct.name  || '';
        base.customer_phone = base.customer_phone || acct.phone || '';
      }
      if (tableFromUrl || !base.table_scanned_at || Date.now() - base.table_scanned_at > 4 * 3600 * 1000) {
        delete base.table_token;
        delete base.table_scanned_at;
      }
      return base;
    } catch {
      return { customer_name: '', customer_phone: '', area_id: '', table_id: '', table_number: tableFromUrl, order_type: 'dine-in' };
    }
  });
  const [errors, setErrors] = useState({});
  const [reservationHint, setReservationHint] = useState(null);

  // Scanned a table QR: resolve its secret token to the real table, lock the
  // table field to it, and offer to move this device's open orders here.
  useEffect(() => {
    if (!tableTokenFromUrl) return;
    let cancelled = false;
    getTableByQr(slug, tableTokenFromUrl)
      .then(({ data }) => {
        if (cancelled) return;
        const label = data.table_number;
        setForm((f) => ({ ...f, order_type: 'dine-in', table_number: label, table_token: tableTokenFromUrl, table_scanned_at: Date.now() }));
        const elsewhere = loadOrders(slug).filter((o) =>
          o.customer_token && !['takeaway', 'delivery'].includes(o.order_type) &&
          !['paid', 'cancelled'].includes(o.status) && o.table_number && o.table_number !== label);
        if (elsewhere.length) {
          setMovePrompt({ from: elsewhere[0].table_number, to: label, tokens: elsewhere.map((o) => o.customer_token) });
        }
      })
      .catch(() => {
        if (!cancelled) toast.error('This table QR code is out of date — your table will be confirmed by staff');
      });
    return () => { cancelled = true; };
  }, [slug, tableTokenFromUrl]);

  const handleMoveOrders = async () => {
    setMoving(true);
    try {
      const { data } = await moveToTable(slug, tableTokenFromUrl, movePrompt.tokens);
      data.order_ids.forEach((id) => upsertOrder(slug, { id, table_number: data.table_number, table_verified: true }));
      toast.success(`Your orders are now at ${data.table_number}`);
      setMovePrompt(null);
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not move your orders — please tell a waiter');
    } finally {
      setMoving(false);
    }
  };
  const reservationCheckTimer = useRef(null);

  // When phone changes and order is dine-in, check for a reservation today
  const handlePhoneChange = (v) => {
    setForm((f) => ({ ...f, customer_phone: v }));
    clearTimeout(reservationCheckTimer.current);
    const digits = v.replace(/\D/g, '');
    if (digits.length >= 10 && form.order_type === 'dine-in') {
      reservationCheckTimer.current = setTimeout(async () => {
        try {
          const { data } = await checkReservationByPhone(slug, v.trim());
          if (data?.reservation) {
            setReservationHint(data.reservation);
            // Pre-fill name only if the field is still empty
            setForm((f) => ({
              ...f,
              customer_name: f.customer_name.trim() ? f.customer_name : data.reservation.customer_name,
            }));
          } else {
            setReservationHint(null);
          }
        } catch {
          setReservationHint(null);
        }
      }, 600);
    } else {
      setReservationHint(null);
    }
  };

  useEffect(() => {
    const { date, time } = nowParts();
    Promise.all([getCafeBySlug(slug), getCafeTables(slug, { date, time })])
      .then(([cafeRes, tablesRes]) => {
        const cafeData = cafeRes.data.cafe;
        setCafe(cafeData);
        // Delivery picked on an earlier visit but the café has since turned it
        // off: fall back to takeaway instead of a choice that can't be ordered
        if (!cafeData?.delivery_enabled) {
          setForm((f) => (f.order_type === 'delivery' ? { ...f, order_type: 'takeaway' } : f));
        }
        setAreas(tablesRes.data.areas || []);
        setHasTables(tablesRes.data.has_tables || false);
        // Record this café in the device's visited history
        trackVisit(slug, cafeData?.name, cafeData?.logo_url);
      })
      .catch(() => setCafe(null))
      .finally(() => setLoading(false));

    setMyBookings(loadReservations(slug));
    refreshWaitlist();
    // Positions move while the page was closed: ask the server once
    loadWaitlist(slug).filter((w) => w.status === 'waiting').forEach((w) => {
      getWaitlistPosition(slug, w.id).then(({ data }) => {
        upsertWaitlist(slug, { id: w.id, ...(data.position != null ? { position: data.position } : {}), ...(data.status ? { status: data.status } : {}) });
        refreshWaitlist();
      }).catch(() => {});
    });

    // Connect socket to track reservation status updates
    const socket = io(SOCKET_URL, {
      transports: ['polling', 'websocket'],
      reconnection: true,
    });
    socketRef.current = socket;

    const stored = loadReservations(slug);
    stored.forEach((r) => socket.emit('track_reservation', r.id));

    const storedWaitlist = loadWaitlist(slug);
    storedWaitlist.forEach((w) => socket.emit('track_waitlist', w.id));

    socket.on('connect', () => {
      socket.emit('join_menu', slug);
      loadReservations(slug).forEach((r) => socket.emit('track_reservation', r.id));
      loadWaitlist(slug).forEach((w) => socket.emit('track_waitlist', w.id));
    });
    socket.emit('join_menu', slug);

    socket.on('cafe_status', ({ is_open }) => {
      setCafe((prev) => prev ? { ...prev, is_open } : prev);
    });

    socket.on('reservation_updated', (updated) => {
      upsertReservation(slug, updated);
      setMyBookings(loadReservations(slug));
      if (updated.status === 'confirmed') {
        toast.success('Your table reservation has been confirmed!', { duration: 6000 });
        pushNotification(slug, { title: 'Reservation confirmed', body: `Your table is confirmed for ${updated.reserved_time ? fmtHHMM(updated.reserved_time) : 'your slot'}`, type: 'reservation' });
      } else if (updated.status === 'cancelled') {
        toast.error('Your reservation was cancelled by the café.', { duration: 6000 });
        pushNotification(slug, { title: 'Reservation Cancelled', body: 'Your table reservation was cancelled by the café.', type: 'reservation' });
      } else if (updated.status === 'completed') {
        toast.success('Thank you for dining with us!', { duration: 4000 });
        pushNotification(slug, { title: 'Reservation Completed', body: 'Thanks for visiting!', type: 'reservation' });
      } else if (updated.status === 'no_show') {
        toast.info('Your reservation expired.', { duration: 4000 });
        pushNotification(slug, { title: 'Reservation Expired', body: 'Your reservation time has passed.', type: 'reservation' });
      }
    });

    socket.on('waitlist_called', (data) => {
      const { entry, table_number } = data;
      if (entry && entry.id) {
        upsertWaitlist(slug, { ...entry, status: 'seated', notified_at: new Date().toISOString() });
        refreshWaitlist();
        toast.success(`Your table is ready! ${table_number ? `Seat: ${table_number}` : ''}`, { duration: 8000 });
        pushNotification(slug, {
          title: 'Your Table is Ready!',
          body: table_number ? `Please proceed to ${table_number}` : 'Please check in at the counter.',
          type: 'waitlist'
        });
      }
    });

    socket.on('waitlist_update', (data) => {
      const { action, entry, id: deletedId } = data;
      if (action === 'deleted' && deletedId) {
        removeWaitlist(slug, deletedId);
      } else if (action === 'updated' && entry) {
        upsertWaitlist(slug, entry);
      }
      refreshWaitlist();
    });

    // Server broadcasts each remaining customer's new position after a queue change
    socket.on('waitlist_position_update', ({ position }) => {
      // Update all locally-tracked waitlist entries' position (position is per-entry, server sends it to each room)
      const stored = loadWaitlist(slug);
      if (stored.length > 0) {
        // Update the position field of the relevant entry(ies)
        const updated = stored.map((w) => w.status === 'waiting' ? { ...w, position } : w);
        updated.forEach((w) => upsertWaitlist(slug, w));
        refreshWaitlist();
      }
    });

    // Server signals this customer's entry was cancelled without seating
    socket.on('waitlist_cancelled', ({ entry }) => {
      if (entry?.id) {
        upsertWaitlist(slug, { ...entry, status: 'cancelled' });
        refreshWaitlist();
        toast.error('Your waitlist spot was cancelled by the café.', { duration: 6000 });
        pushNotification(slug, {
          title: 'Waitlist Cancelled',
          body: 'Your entry was removed from the waitlist.',
          type: 'waitlist',
        });
      }
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [slug]);

  // Normalize table number: "5" → "Table 5", "T5" → "Table 5", already "Table 5" → unchanged
  const normalizeTableNumber = (raw, areaName) => {
    const t = raw.trim();
    if (!t) return t;
    // If purely numeric or "T<number>", prefix with "Table "
    const normalized = /^\d+$/.test(t) ? `Table ${t}`
      : /^t\d+$/i.test(t) ? `Table ${t.slice(1)}`
      : t;
    // Prepend area name if area is set and not already included
    if (areaName && areaName !== 'General' && !normalized.startsWith(areaName)) {
      return `${areaName} — ${normalized}`;
    }
    return normalized;
  };

  const validate = () => {
    const e = {};
    // Browse first: name, phone and table are asked for at checkout if they
    // are still missing. Only something typed wrong is pointed out here.
    // Same phone rule as the cart (10 digits in India, 6–12 elsewhere).
    const local = form.customer_phone.replace(/^\+\d+\s/, '').replace(/\D/g, '');
    const isIndia = !/^\+/.test(form.customer_phone) || form.customer_phone.startsWith('+91 ');
    if (local && (isIndia ? local.length !== 10 : (local.length < 6 || local.length > 12))) e.customer_phone = t('cart.needPhone');
    setErrors(e);
    if (e.customer_phone) {
      const el = document.getElementById('entry-phone');
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el?.focus({ preventScroll: true });
    }
    return Object.keys(e).length === 0;
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!validate()) return;

    const selectedArea = areas.find((a) => String(a.id) === String(form.area_id));
    const tableLabel = normalizeTableNumber(form.table_number, selectedArea?.name);

    const session = {
      customer_name:  form.customer_name.trim(),
      customer_phone: form.customer_phone || '',
      table_number:   form.order_type === 'takeaway' ? 'Takeaway' : form.order_type === 'delivery' ? 'Delivery' : (form.table_token ? form.table_number : tableLabel),
      // Scanned table QR (verified server-side on every order)
      ...(form.order_type === 'dine-in' && form.table_token && { table_token: form.table_token, table_scanned_at: form.table_scanned_at }),
      order_type:     form.order_type,
      reservation_id: reservationHint?.id || null,
      cafe_name:      cafe?.name || '',
      currency:       cafe?.currency || 'INR',
      // GST + delivery config forwarded to CartPage
      gst_rate:         cafe?.gst_rate,
      gst_number:       cafe?.gst_number,
      tax_inclusive:    cafe?.tax_inclusive,
      is_open:          cafe?.is_open,
      delivery_enabled:   cafe?.delivery_enabled,
      delivery_fee_base:  cafe?.dv_delivery ? cafe.dv_delivery.base_fee : cafe?.delivery_fee_base,
      delivery_fee_per_km: cafe?.delivery_fee_per_km,
      delivery_min_order: cafe?.delivery_min_order,
      delivery_est_mins:  cafe?.delivery_est_mins,
      delivery_radius_km: cafe?.delivery_radius_km,
      // Use the rate the server reports. Default to 0 (not 2) so a missing
      // backend field shows "no platform charge" rather than silently picking
      // a number that may not match what the server will actually charge.
      // The trust-check on the server will reject any drift > ₹1 if rates diverge.
      // App fee + DineVerse offers (the cart re-reads them fresh)
      growth:             cafe?.growth || null,
      // When the customer last chose how/where to order (cart skips re-asking)
      started_at:         Date.now(),
    };
    localStorage.setItem(`session_${slug}`, JSON.stringify(session));
    navigate(`/cafe/${slug}/menu`);
  };


  // The café's menu look starts here, at the first screen after the QR scan
  useCafeMenuStyle(cafe?.menu_style);

  if (loading) return (
    <div className="menu-theme min-h-screen flex items-center justify-center px-4 py-8">
      <div className="w-full max-w-sm space-y-4 animate-pulse">
        <div className="h-20 w-20 rounded-2xl bg-white/60 mx-auto" />
        <div className="h-6 rounded-lg bg-white/60 w-40 mx-auto" />
        <div className="card shadow-lg space-y-3">
          <div className="h-4 rounded bg-gray-100 w-32" />
          <div className="h-10 rounded-xl bg-gray-100" />
          <div className="h-10 rounded-xl bg-gray-100" />
          <div className="h-10 rounded-xl bg-gray-100" />
          <div className="h-11 rounded-xl bg-brand-100" />
        </div>
      </div>
    </div>
  );

  if (!cafe) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4">
        <div className="text-center">
          <div className="w-16 h-16 rounded-full bg-gray-100 text-gray-500 flex items-center justify-center mx-auto mb-4"><SearchX className="w-8 h-8" /></div>
          <h1 className="text-2xl font-bold text-gray-800">Café not found</h1>
          <p className="text-gray-500 mt-2">This café link may be invalid or inactive.</p>
        </div>
      </div>
    );
  }

  const nameStyleCss = parseNameStyle(cafe.name_style);

  return (
    <div className="menu-theme relative min-h-screen flex items-center justify-center px-4 pt-16 pb-8 sm:py-8"
      style={{ background: 'linear-gradient(165deg, color-mix(in srgb, var(--m-accent) 12%, var(--m-bg)) 0%, var(--m-bg) 55%)' }}>
      <CafeSeoHead cafe={cafe} slug={slug} />
      {/* Scrolls with the page (fixed, it sat on top of the café's text) */}
      <Link to="/" className="absolute top-4 left-4 z-10" aria-label="DineVerse home">
        <img src="/icons/header_logo_round_192x192.png" alt="DineVerse" className="w-9 h-9 rounded-full shadow-sm" />
      </Link>
      <div className="w-full max-w-sm">


        {/* Closed / schedule banner */}
        {(() => {
          const status = getScheduleStatus(cafe.opening_hours, cafe.timezone, cafe.is_open);
          const todayHours = getTodayHours(cafe.opening_hours, cafe.timezone);
          if (!status.isOpen) {
            return (
              <div className="mb-5 bg-red-50 border border-red-200 rounded-2xl px-4 py-4 text-center">
                <p className="text-red-700 font-semibold text-sm inline-flex items-center justify-center gap-1.5"><CircleAlert className="w-4 h-4 flex-shrink-0" />{status.reason}</p>
                {todayHours && <p className="text-red-500 text-xs mt-1">Today's hours: {todayHours}</p>}
                <p className="text-red-400 text-xs mt-0.5">You can browse the menu but cannot place orders right now.</p>
              </div>
            );
          }
          if (status.closingSoon) {
            return (
              <div className="mb-5 bg-amber-50 border border-amber-200 rounded-2xl px-4 py-3 text-center">
                <p className="text-amber-700 font-semibold text-sm inline-flex items-center justify-center gap-1.5"><AlertTriangle className="w-4 h-4 flex-shrink-0" />{status.reason}</p>
              </div>
            );
          }
          if (todayHours) {
            return (
              <div className="mb-5 bg-green-50 border border-green-200 rounded-2xl px-4 py-2.5 text-center">
                <p className="text-green-700 text-xs font-medium inline-flex items-center justify-center gap-1.5"><span className="w-2 h-2 rounded-full bg-green-500 flex-shrink-0" />Open today: {todayHours}</p>
              </div>
            );
          }
          return null;
        })()}

        {/* Café header */}
        <div className="text-center mb-8">
          {cafe.logo_url ? (
            <img src={cafe.logo_url} alt={cafe.name} className="w-20 h-20 m-radius mx-auto mb-4 object-cover m-shadow" />
          ) : (
            <div className="w-20 h-20 m-radius m-accent-bg flex items-center justify-center mx-auto mb-4 m-shadow">
              <span className="text-3xl m-display">{cafe.name.charAt(0)}</span>
            </div>
          )}
          <h1 className="m-display text-[28px] leading-tight m-text" style={nameStyleCss}>{cafe.name}</h1>
          {cafe.description && <p className="m-muted text-sm mt-1.5">{cafe.description}</p>}
          <Link to={`/cafe/${slug}/reviews`} data-testid="entry-rating"
            className="flex w-fit mx-auto items-center gap-2 mt-2 text-xs font-medium m-muted hover:underline">
            <RatingPill value={cafe.avg_rating} count={cafe.rating_count} />
            {parseInt(cafe.rating_count) > 0 ? `${cafe.rating_count} rating${parseInt(cafe.rating_count) === 1 ? '' : 's'} · See reviews` : 'No reviews yet'}
          </Link>
          {cafe.delivery_enabled && (
            <div className="inline-flex items-center gap-1.5 mt-2 bg-blue-50 border border-blue-200 text-blue-700 text-xs font-medium px-3 py-1 rounded-full">
              <Motorbike className="w-3.5 h-3.5 flex-shrink-0" />
              <span>Delivery available{cafe.delivery_est_mins ? ` · Est. ${cafe.delivery_est_mins} min` : ''}</span>
            </div>
          )}
        </div>

        {/* DineVerse offer — why a guest should make a free account */}
        {!getCustomer() && cafe?.growth?.ladder && (
          <Link to={`/account?from=${slug}&mode=signup`}
            className="mb-3 flex items-center gap-3 rounded-2xl border border-green-200 bg-green-50 px-4 py-3">
            <span className="w-10 h-10 rounded-full bg-green-100 text-green-700 flex items-center justify-center flex-shrink-0"><Gift className="w-5 h-5" /></span>
            <span className="flex-1 min-w-0 text-sm text-green-800">
              <b>{fmtCurrency(cafe.growth.ladder.first_amount, cafe?.currency)} off your first order</b>{cafe.growth.ladder.first_min > 0 && <> of {fmtCurrency(cafe.growth.ladder.first_min, cafe?.currency)} or more</>} with a free DineVerse account
              <span className="block text-xs text-green-700">
                then {fmtCurrency(cafe.growth.ladder.unlock_amount, cafe?.currency)} off your 3rd visit and every {cafe.growth.ladder.stamp_every}th visit, at any DineVerse café
              </span>
            </span>
            <span className="text-sm font-bold text-green-700 flex-shrink-0">Sign up <ChevronRight className="inline-block w-4 h-4 align-[-3px]" aria-hidden="true" /></span>
          </Link>
        )}

        {/* Entry form */}
        <div className="m-card m-shadow p-5">
          <div className="flex items-start justify-between gap-3 mb-5">
            <h2 className="text-lg font-semibold text-gray-800">{t('entry.title')}</h2>
            <LanguageSwitcher className="flex-shrink-0" />
          </div>
          <form onSubmit={handleSubmit} className="space-y-4">

            {/* Order type */}
            <div>
              <p className="label">{t('entry.orderType')}</p>
              <div className="flex rounded-xl border border-gray-200 overflow-hidden">
                {[
                  { key: 'dine-in',  label: t('entry.dineIn'), Icon: UtensilsCrossed },
                  { key: 'takeaway', label: t('entry.takeaway'), Icon: ShoppingBag },
                  ...(cafe?.delivery_enabled ? [{ key: 'delivery', label: t('entry.delivery'), Icon: Motorbike }] : []),
                ].map(({ key, label, Icon }) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setForm({ ...form, order_type: key })}
                    className={`flex-1 py-2.5 px-1 inline-flex items-center justify-center gap-1.5 text-sm font-medium transition-colors ${
                      form.order_type === key ? 'm-accent-bg' : 'bg-white text-gray-600 hover:bg-gray-50'
                    }`}
                  >
                    <Icon className="w-4 h-4 flex-shrink-0" />{label}
                  </button>
                ))}
              </div>
            </div>

            {/* Name + phone (prefilled for returning customers and signed-in
                accounts). Optional here: the cart asks for whatever is missing */}
            <p className="text-xs m-muted -mb-1" data-testid="entry-optional-hint">{t('entry.optionalNow')}</p>
            {/* Name */}
            <div>
              <label className="label" htmlFor="entry-name">
                {t('entry.name')}
              </label>
              <input
                id="entry-name" autoComplete="name"
                type="text" placeholder="e.g. Rahul" className={`input ${errors.customer_name ? 'border-red-400' : ''}`}
                aria-invalid={!!errors.customer_name}
                value={form.customer_name}
                onChange={(e) => { setErrors((er) => ({ ...er, customer_name: undefined })); setForm({ ...form, customer_name: e.target.value }); }}
              />
              {errors.customer_name && <p className="text-red-500 text-xs mt-1">{errors.customer_name}</p>}
            </div>

            {/* Phone */}
            <div>
              <label className="label" htmlFor="entry-phone">
                {t('entry.phone')}
              </label>
              <PhoneInput
                id="entry-phone"
                value={form.customer_phone}
                onChange={(v) => { setErrors((er) => ({ ...er, customer_phone: undefined })); handlePhoneChange(v); }}
                placeholder="e.g. 9876543210"
                error={errors.customer_phone}
              />
              {reservationHint && (
                <div className="mt-2 flex items-start gap-2 bg-green-50 border border-green-200 rounded-xl px-3 py-2.5">
                  <Check className="w-4 h-4 text-green-500 flex-shrink-0 mt-0.5" />
                  <div className="text-xs text-green-800 leading-relaxed">
                    <p className="font-semibold">Reservation found for today!</p>
                    <p>
                      {fmtHHMM(reservationHint.reserved_time)} · Party of {reservationHint.party_size}
                      {reservationHint.table_label ? ` · Table ${reservationHint.table_label}` : ''}
                    </p>
                    <p className="text-green-600 mt-0.5">Your table is ready — go ahead and order.</p>
                  </div>
                </div>
              )}
            </div>

            {/* Table selection — dine-in only */}
            {form.order_type === 'dine-in' && form.table_token ? (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-green-200 bg-green-50 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-green-700 inline-flex items-center gap-1"><Check className="w-3.5 h-3.5" />{t('entry.tableScanned')}</p>
                  <p className="font-bold text-gray-900 truncate">{form.table_number}</p>
                </div>
                <button type="button"
                  onClick={() => setForm((f) => ({ ...f, table_number: '', table_token: undefined, table_scanned_at: undefined }))}
                  className="flex-shrink-0 min-h-[44px] px-3 text-xs font-semibold text-gray-500 underline">
                  {t('entry.notYourTable')}
                </button>
              </div>
            ) : form.order_type === 'dine-in' && (
              <>
              <TableSearch
                hasTables={hasTables}
                areas={areas}
                form={form}
                setForm={setForm}
                errors={errors}
                setErrors={setErrors}
                normalizeTableNumber={normalizeTableNumber}
              />
              {hasTables && (
                <p className="text-xs text-gray-500 -mt-1">
                  {t('entry.scanTip')}
                </p>
              )}
              </>
            )}

            {form.order_type === 'takeaway' && (
              <p className="text-xs text-gray-500 bg-orange-50 border border-orange-100 rounded-lg px-3 py-2">
                Your order will be prepared and ready for pickup at the counter.
              </p>
            )}

            {form.order_type === 'delivery' && (
              <div className="text-xs bg-blue-50 border border-blue-100 rounded-lg px-3 py-2 space-y-0.5">
                <p className="font-semibold text-blue-800 inline-flex items-center gap-1.5"><Motorbike className="w-3.5 h-3.5" />Delivery to your address</p>
                {cafe?.dv_delivery
                  ? <p className="text-blue-600">Delivery fee: {fmtCurrency(cafe.dv_delivery.base_fee, cafe?.currency)} up to {Number(cafe.dv_delivery.base_km)} km, then {fmtCurrency(cafe.dv_delivery.per_km, cafe?.currency)}/km</p>
                  : cafe?.delivery_fee_base > 0
                  ? <p className="text-blue-600">Delivery fee: {fmtCurrency(cafe.delivery_fee_base, cafe?.currency)}</p>
                  : <p className="text-blue-600">Free delivery!</p>
                }
                {cafe?.delivery_est_mins > 0 && (
                  <p className="text-blue-600">Estimated time: ~{cafe.delivery_est_mins} min</p>
                )}
                {cafe?.delivery_min_order > 0 && (
                  <p className="text-blue-600">Min order: {fmtCurrency(cafe.delivery_min_order, cafe?.currency)}</p>
                )}
                <p className="text-blue-500 mt-1">You'll enter your delivery address at checkout.</p>
              </div>
            )}

            <button type="submit" className="w-full mt-2 min-h-[48px] m-radius-sm m-accent-bg font-semibold active:scale-[0.98] transition">
              {t('entry.viewMenu')}
            </button>
          </form>
        </div>

        {/* Book a Table */}
        <button
          onClick={() => setShowReserve(true)}
          className="w-full mt-4 py-3 m-radius-sm border-2 m-accent-border m-accent font-semibold text-sm transition-colors inline-flex items-center justify-center gap-1.5"
        >
          <CalendarDays className="w-4 h-4" />{t('entry.bookTable')}
        </button>

        {/* Join Waitlist */}
        <button
          onClick={() => setShowWaitlist(true)}
          className="w-full mt-2 py-3 m-radius-sm border m-line m-muted font-medium text-sm transition-colors inline-flex items-center justify-center gap-1.5"
        >
          <Clock className="w-4 h-4" />{t('entry.joinWaitlist')}
        </button>

        {/* My waitlist spot — stays visible after the pop-up is closed */}
        {myWaitlist.length > 0 && (
          <div className="mt-4 space-y-2" data-testid="my-waitlist">
            {myWaitlist.map((w) => (
              <div key={w.id} className={`flex items-center gap-3 rounded-xl border px-3 py-2.5 ${w.status === 'seated' ? 'border-green-200 bg-green-50' : 'border-gray-200 bg-white'}`}>
                {w.status === 'seated'
                  ? <UtensilsCrossed className="w-5 h-5 text-green-600 flex-shrink-0" />
                  : <Clock className="w-5 h-5 text-brand-600 flex-shrink-0" />}
                <div className="flex-1 min-w-0 text-sm">
                  {w.status === 'seated' ? (
                    <p className="font-semibold text-green-800">Your table is ready{w.table_number ? `: ${w.table_number}` : ''}</p>
                  ) : (
                    <p className="font-semibold text-gray-900">You are #{w.position ?? '?'} in line</p>
                  )}
                  <p className="text-xs text-gray-500">Waitlist · party of {w.party_size}</p>
                </div>
                <button
                  type="button"
                  aria-label="Hide"
                  onClick={() => { removeWaitlist(slug, w.id); refreshWaitlist(); }}
                  className="text-gray-400 hover:text-gray-600 w-9 h-9 flex items-center justify-center flex-shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* My Bookings — live status tracker */}
        {myBookings.length > 0 && (
          <div className="mt-4 space-y-2">
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">My Bookings</p>
            {myBookings.map((r) => {
              const cfg = RESERVATION_STATUS[r.status] || RESERVATION_STATUS.pending;
              const dateStr = r.reserved_date
                ? new Date(String(r.reserved_date).slice(0, 10) + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
                : '';
              const timeStr = r.reserved_time ? fmtHHMM(r.reserved_time) : '';
              return (
                <div key={r.id} className="rounded-xl border border-gray-200 bg-white p-3 flex items-start justify-between gap-3 shadow-sm">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 mb-1">
                      <span className={`inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-full ${cfg.color}`}>
                        <cfg.icon className="w-3.5 h-3.5" />{cfg.label}
                      </span>
                    </div>
                    <p className="text-sm font-medium text-gray-800">{r.customer_name}</p>
                    <p className="text-xs text-gray-500">
                      {dateStr} at {timeStr} · {r.party_size} {r.party_size === 1 ? 'person' : 'people'}
                    </p>
                    {(r.area_name || r.table_label) && (
                      <p className="text-xs text-brand-600 font-medium mt-0.5 flex items-center gap-1">
                        <MapPin className="w-3.5 h-3.5 flex-shrink-0" />{[r.area_name, r.table_label ? `Table ${r.table_label}` : null].filter(Boolean).join(' · ')}
                      </p>
                    )}
                    {r.status === 'confirmed' && (
                      <p className="text-xs text-green-700 font-medium mt-1">Your table is confirmed — see you then!</p>
                    )}
                    {r.status === 'cancelled' && (
                      <p className="text-xs text-red-600 mt-1">This booking was cancelled. Please contact the café or book again.</p>
                    )}
                    {r.status === 'pending' && (
                      <p className="text-xs text-yellow-700 mt-1">Waiting for café to confirm your table…</p>
                    )}
                  </div>
                  {['cancelled', 'completed', 'no_show'].includes(r.status) && (
                    <button
                      onClick={() => { removeReservation(slug, r.id); setMyBookings(loadReservations(slug)); }}
                      className="text-gray-300 hover:text-gray-500 text-lg leading-none flex-shrink-0"
                      title="Dismiss"
                    >×</button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Address + map link */}
        {(cafe.address || cafe.city) && (
          <div className="text-center mt-4 space-y-0.5">
            {cafe.address && <p className="text-xs text-gray-400 inline-flex items-center justify-center gap-1"><MapPin className="w-3.5 h-3.5 flex-shrink-0" />{cafe.address}</p>}
            {cafe.address_line2 && <p className="text-xs text-gray-400">{cafe.address_line2}</p>}
            {(cafe.city || cafe.state || cafe.pincode) && (
              <p className="text-xs text-gray-400">
                {[cafe.city, cafe.state, cafe.pincode].filter(Boolean).join(', ')}
              </p>
            )}
            {cafe.latitude && cafe.longitude && (
              <a
                href={`https://www.google.com/maps?q=${cafe.latitude},${cafe.longitude}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-block py-2 text-xs text-brand-600 hover:underline font-medium"
              >
                Open in Google Maps <ChevronRight className="inline-block w-4 h-4 align-[-3px]" aria-hidden="true" />
              </a>
            )}
          </div>
        )}

        <p className="text-center text-xs m-muted opacity-70 mt-6 pb-2">
          Powered by <span className="font-semibold">DineVerse</span>
        </p>
      </div>

      {movePrompt && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 px-4 pb-4 sm:pb-0"
          role="dialog" aria-modal="true" aria-labelledby="move-table-title">
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-xl space-y-4">
            <h2 id="move-table-title" className="text-lg font-bold text-gray-900">{t('entry.movedTitle')}</h2>
            <p className="text-sm text-gray-600">{t('entry.movedBody', { from: movePrompt.from, to: movePrompt.to })}</p>
            <div className="flex flex-col-reverse sm:flex-row gap-2">
              <button type="button" onClick={() => setMovePrompt(null)} className="btn-secondary flex-1 min-h-[44px]">{t('entry.movedNo')}</button>
              <button type="button" onClick={handleMoveOrders} disabled={moving} className="btn-primary flex-1 min-h-[44px] disabled:opacity-60">
                {moving ? '…' : t('entry.movedYes', { to: movePrompt.to })}
              </button>
            </div>
          </div>
        </div>
      )}

      {showWaitlist && (
        <WaitlistModal
          slug={slug}
          cafeName={cafe.name}
          onJoined={(entry) => {
            upsertWaitlist(slug, { ...entry, status: entry.status || 'waiting' });
            socketRef.current?.emit('track_waitlist', entry.id);
            refreshWaitlist();
          }}
          onClose={() => { setShowWaitlist(false); refreshWaitlist(); }}
        />
      )}

      {showReserve && (
        <ReservationModal
          slug={slug}
          cafeName={cafe.name}
          onClose={() => setShowReserve(false)}
          onBooked={(reservation) => {
            upsertReservation(slug, reservation);
            setMyBookings(loadReservations(slug));
            // Track this reservation — emit now if connected, otherwise queue via connect handler
            const sock = socketRef.current;
            if (sock) {
              if (sock.connected) {
                sock.emit('track_reservation', reservation.id);
              } else {
                sock.once('connect', () => sock.emit('track_reservation', reservation.id));
              }
            }
          }}
        />
      )}
    </div>
  );
}

// ─── Reservation Modal ────────────────────────────────────────
function ReservationModal({ slug, cafeName, onClose, onBooked }) {
  const todayISO = new Date().toLocaleDateString('en-CA');
  const [form, setForm] = useState({
    customer_name: getCustomer()?.name || '', customer_phone: getCustomer()?.phone || '', party_size: 2,
    reserved_date: todayISO, reserved_time: '',
    area_id: '', table_id: '', notes: '',
  });
  const [saving, setSaving]           = useState(false);
  const [tableAreas, setTableAreas]   = useState([]);
  const [loadingTables, setLoadingTables] = useState(false);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  // Fetch table availability whenever date+time are both set
  const fetchAvailability = useCallback(async (date, time) => {
    if (!date || !time) { setTableAreas([]); return; }
    setLoadingTables(true);
    try {
      const res = await getCafeTables(slug, { date, time });
      setTableAreas(res.data.areas || []);
    } catch {
      setTableAreas([]);
    } finally {
      setLoadingTables(false);
    }
  }, [slug]);

  useEffect(() => {
    if (form.reserved_date && form.reserved_time) {
      fetchAvailability(form.reserved_date, form.reserved_time);
    }
  }, [form.reserved_date, form.reserved_time, fetchAvailability]);

  const allTables = tableAreas.flatMap((a) => a.tables.map((t) => ({ ...t, area_name: a.name })));
  const hasTableData = allTables.length > 0;
  const selectedAreaTables = form.area_id
    ? tableAreas.find((a) => a.id === form.area_id)?.tables || []
    : allTables;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!form.customer_name.trim()) return toast.error('Name is required');
    if (!form.reserved_date)        return toast.error('Date is required');
    if (!form.reserved_time)        return toast.error('Time is required');
    setSaving(true);
    try {
      const res = await createReservation(slug, {
        customer_name:    form.customer_name.trim(),
        customer_phone:   form.customer_phone.trim(),
        party_size:       parseInt(form.party_size) || 2,
        reserved_date:    form.reserved_date,
        reserved_time:    form.reserved_time,
        area_id:          form.area_id  || null,
        table_id:         form.table_id || null,
        notes:            form.notes.trim() || null,
        duration_minutes: 90,
      });
      // Save to device so customer can track status
      if (res.data?.reservation) {
        onBooked(res.data.reservation);
      }
      toast.success("Table booked! We'll confirm shortly.");
      onClose();
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not book table');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center px-4 pb-4 sm:pb-0 bg-black/50">
      <div className="bg-white rounded-2xl w-full max-w-sm shadow-xl overflow-y-auto max-h-[92dvh]">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
          <h3 className="font-bold text-gray-900">Book a Table</h3>
          <button onClick={onClose} aria-label="Close" className="text-gray-400 hover:text-gray-600 w-9 h-9 -mr-2 flex items-center justify-center"><X className="w-5 h-5" /></button>
        </div>

        <form onSubmit={handleSubmit} className="px-5 py-4 space-y-4">
          <p className="text-sm text-gray-500">Reserve a table at <strong>{cafeName}</strong></p>

          <div>
            <label className="label" htmlFor="ce-field-876">Your Name *</label>
            <input id="ce-field-876" className="input" placeholder="e.g. Rahul" value={form.customer_name} onChange={set('customer_name')} />
          </div>
          <div>
            <label className="label" htmlFor="ce-field-880">Mobile Number</label>
            <input id="ce-field-880" className="input" type="tel" placeholder="for confirmation" value={form.customer_phone} onChange={set('customer_phone')} />
          </div>

          {/* Date + Time */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label" htmlFor="ce-field-887">Date *</label>
              <input id="ce-field-887" className="input" type="date" min={todayISO} value={form.reserved_date} onChange={set('reserved_date')} />
            </div>
            <div>
              <label className="label" htmlFor="ce-field-891">Time *</label>
              <input id="ce-field-891" className="input" type="time" value={form.reserved_time} onChange={set('reserved_time')} />
            </div>
          </div>

          <div>
            <label className="label" htmlFor="ce-field-897">Party Size</label>
            <input id="ce-field-897" className="input" type="number" min="1" max="50" value={form.party_size} onChange={set('party_size')} />
          </div>

          {/* Table picker — appears once date+time are chosen */}
          {form.reserved_date && form.reserved_time && (
            <div>
              <label className="label">
                Choose a Table
                <span className="text-gray-400 font-normal text-xs ml-1">
                  {loadingTables ? '— checking...' : <>— <span className="inline-block w-2 h-2 rounded-full bg-red-500 align-middle" /> reserved for this slot</>}
                </span>
              </label>

              {loadingTables ? (
                <p className="text-xs text-gray-400 py-2">Checking availability…</p>
              ) : !hasTableData ? (
                <p className="text-xs text-gray-400 py-1">No specific tables configured — we'll assign one for you.</p>
              ) : (
                <>
                  {/* Area filter */}
                  {tableAreas.length > 1 && (
                    <div className="mb-2">
                      <select
                        className="input text-sm"
                        value={form.area_id}
                        onChange={(e) => setForm((f) => ({ ...f, area_id: e.target.value, table_id: '' }))}
                      >
                        <option value="">All areas</option>
                        {tableAreas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                      </select>
                    </div>
                  )}

                  {/* Table grid */}
                  <div className="grid grid-cols-3 gap-2">
                    {selectedAreaTables.map((t) => {
                      const reserved   = t.is_reserved;
                      const isSelected = form.table_id === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          disabled={reserved}
                          onClick={() => setForm((f) => ({ ...f, table_id: isSelected ? '' : t.id }))}
                          title={reserved ? `Reserved until ${t.reserved_until}` : `Book ${t.label}`}
                          className={`py-2.5 px-1 rounded-xl border-2 text-xs font-semibold transition-all ${
                            reserved
                              ? 'border-red-200 bg-red-50 text-red-400 cursor-not-allowed opacity-70'
                              : isSelected
                                ? 'border-brand-500 bg-brand-50 text-brand-700'
                                : 'border-gray-200 bg-white text-gray-700 hover:border-brand-300 hover:bg-brand-50'
                          }`}
                        >
                          {t.label}
                          {reserved && (
                            <span className="block text-[9px] font-normal text-red-400 mt-0.5">
                              until {t.reserved_until}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  {!form.table_id && (
                    <p className="text-xs text-gray-400 mt-1">No table selected — café will assign one</p>
                  )}
                </>
              )}
            </div>
          )}

          <div>
            <label className="label" htmlFor="ce-field-970">Special Requests (optional)</label>
            <textarea id="ce-field-970"
              className="input resize-none" rows={2}
              placeholder="e.g. window seat, birthday..."
              value={form.notes} onChange={set('notes')}
            />
          </div>

          {/* Info about slot expiry */}
          <div className="bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
            <p className="text-xs text-amber-700">
              <strong>Note:</strong> Your reserved table is held for <strong>90 minutes</strong> from your booking time.
              If you're running late, please call ahead — the slot expires 15 minutes after your time if not confirmed.
            </p>
          </div>

          <button type="submit" disabled={saving} className="btn-primary w-full">
            {saving ? 'Booking…' : 'Confirm Reservation'}
          </button>
        </form>
      </div>
    </div>
  );
}

// ─── Waitlist Join Modal ──────────────────────────────────────
function WaitlistModal({ slug, cafeName, onJoined, onClose }) {
  const [form, setForm] = useState({ customer_name: getCustomer()?.name || '', customer_phone: getCustomer()?.phone || '', party_size: 2, notes: '' });
  const [saving, setSaving] = useState(false);
  const [joined, setJoined] = useState(null); // { id, position, ... }
  const [called, setCalled] = useState(false); // true when café seats this customer
  const [assignedTable, setAssignedTable] = useState(null);
  const socketRef = useRef(null);

  // Join per-entry socket room once we have the entry ID, listen for café call
  useEffect(() => {
    if (!joined?.id) return;
    const socket = io(SOCKET_URL, { transports: ['polling', 'websocket'], reconnection: true });
    socketRef.current = socket;

    const trackSelf = () => socket.emit('track_waitlist', joined.id);
    socket.on('connect', trackSelf);
    if (socket.connected) trackSelf();

    socket.on('waitlist_called', ({ entry, table_number } = {}) => {
      const tbl = table_number || entry?.table_number || null;
      setCalled(true);
      setAssignedTable(tbl);
      upsertWaitlist(slug, { ...entry, status: 'seated' });
      const msg = tbl ? `Your table is ready! Please go to ${tbl}.` : 'Your table is ready! Please proceed to the counter.';
      toast.success(msg, { duration: 10000 });
      pushNotification(slug, {
        title: tbl ? `Table ${tbl} is ready!` : 'Your table is ready!',
        body: tbl ? `Please proceed to table ${tbl}.` : 'Please come to the counter.',
        type: 'waitlist',
      });
    });

    // Queue moved up — update position display in real time
    socket.on('waitlist_position_update', ({ position }) => {
      setJoined((prev) => prev ? { ...prev, position } : prev);
      if (position === 1) {
        toast('You\'re next! Get ready.', { duration: 5000 });
        pushNotification(slug, {
          title: "You're next on the waitlist!",
          body: `You are now #1 in line at ${cafeName}.`,
          type: 'waitlist',
        });
      }
    });

    // Cancelled by café without seating
    socket.on('waitlist_cancelled', ({ entry } = {}) => {
      setCalled(false);
      setAssignedTable(null);
      if (entry?.id) upsertWaitlist(slug, { ...entry, status: 'cancelled' });
      toast.error('Your waitlist spot was cancelled by the café.', { duration: 6000 });
      pushNotification(slug, {
        title: 'Waitlist Cancelled',
        body: 'Your entry was removed from the waitlist.',
        type: 'waitlist',
      });
    });

    return () => socket.disconnect();
  }, [joined?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Poll position every 60s while waiting
  useEffect(() => {
    if (!joined?.id || called) return;
    const poll = async () => {
      try {
        const { data } = await getWaitlistPosition(slug, joined.id);
        if (data.position != null) setJoined((prev) => ({ ...prev, position: data.position }));
        if (data.status === 'seated') setCalled(true);
      } catch { /* ignore — socket is the primary channel */ }
    };
    const timer = setInterval(poll, 60000);
    return () => clearInterval(timer);
  }, [joined?.id, called, slug]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!form.customer_name.trim()) return toast.error('Name is required');
    setSaving(true);
    try {
      const { data } = await joinWaitlist(slug, {
        customer_name:  form.customer_name.trim(),
        customer_phone: form.customer_phone.trim(),
        party_size:     parseInt(form.party_size) || 2,
        notes:          form.notes.trim() || undefined,
      });
      setJoined(data.entry);
      onJoined?.(data.entry);
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not join waitlist');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center px-4 pb-4 sm:pb-0 bg-black/50">
      <div className="bg-white rounded-2xl w-full max-w-xs shadow-xl">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
          <h3 className="font-bold text-gray-900">Join Waitlist</h3>
          <button onClick={onClose} aria-label="Close" className="text-gray-400 hover:text-gray-600 w-9 h-9 -mr-2 flex items-center justify-center"><X className="w-5 h-5" /></button>
        </div>

        {joined ? (
          <div className="px-5 py-6 text-center space-y-3">
            {called ? (
              <>
                <div className="w-14 h-14 rounded-full bg-green-100 text-green-600 flex items-center justify-center mx-auto"><UtensilsCrossed className="w-7 h-7" /></div>
                <p className="font-bold text-green-700 text-lg">Your table is ready!</p>
                {assignedTable ? (
                  <p className="text-sm text-gray-700 font-medium">Please go to <strong className="text-green-700">{assignedTable}</strong> at <strong>{cafeName}</strong>.</p>
                ) : (
                  <p className="text-sm text-gray-500">Please proceed to <strong>{cafeName}</strong>. The team is expecting you.</p>
                )}
              </>
            ) : (
              <>
                <div className="w-14 h-14 rounded-full bg-green-100 text-green-600 flex items-center justify-center mx-auto"><Clock className="w-7 h-7" /></div>
                <p className="font-bold text-gray-900">You're on the waitlist!</p>
                <p className="text-sm text-gray-500">
                  You are <strong className="text-brand-600">#{joined.position}</strong> in line at <strong>{cafeName}</strong>.
                </p>
                <p className="text-xs text-gray-400">The café will notify you when your table is ready.</p>
              </>
            )}
            <button onClick={onClose} className="btn-primary w-full mt-2">Done</button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="px-5 py-4 space-y-4">
            <p className="text-sm text-gray-500">Add yourself to the waiting list at <strong>{cafeName}</strong>.</p>
            <div>
              <label className="label" htmlFor="ce-field-1126">Your Name *</label>
              <input id="ce-field-1126"
                className="input" placeholder="e.g. Rahul"
                value={form.customer_name}
                onChange={(e) => setForm((f) => ({ ...f, customer_name: e.target.value }))}
              />
            </div>
            <div>
              <label className="label" htmlFor="ce-field-1134">Mobile Number</label>
              <input id="ce-field-1134"
                className="input" type="tel" placeholder="for café to reach you"
                value={form.customer_phone}
                onChange={(e) => setForm((f) => ({ ...f, customer_phone: e.target.value }))}
              />
            </div>
            <div>
              <label className="label" htmlFor="ce-field-1142">Party Size</label>
              <input id="ce-field-1142"
                className="input" type="number" min="1" max="50"
                value={form.party_size}
                onChange={(e) => setForm((f) => ({ ...f, party_size: e.target.value }))}
              />
            </div>
            <div>
              <label className="label" htmlFor="ce-field-1150">Notes (optional)</label>
              <input id="ce-field-1150"
                className="input" placeholder="e.g. high chair needed"
                value={form.notes}
                onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
              />
            </div>
            <button type="submit" disabled={saving} className="btn-primary w-full">
              {saving ? 'Adding…' : 'Join Waitlist'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

// ─── Smart table search combobox ──────────────────────────────
function TableSearch({ hasTables, areas, form, setForm, errors, setErrors, normalizeTableNumber }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const inputRef = useRef(null);
  const dropdownRef = useRef(null);

  const namedAreas = areas.filter((a) => a.id !== null);
  const selectedArea = areas.find((a) => String(a.id) === String(form.area_id));
  const allTables = selectedArea ? selectedArea.tables : areas.flatMap((a) => a.tables);

  // Filter suggestions by what the user typed
  const query = form.table_number.toLowerCase().trim();
  const availableTables = hasTables ? allTables.filter((t) => !t.is_reserved) : [];
  const allReserved = hasTables && allTables.length > 0 && availableTables.length === 0;
  const suggestions = availableTables
    .filter((t) => {
      const label = t.label.toLowerCase();
      const areaLabel = (t.area_name || '').toLowerCase();
      return !query || label.includes(query) || areaLabel.includes(query) ||
        label.replace('table ', '').startsWith(query);
    })
    .slice(0, 8);

  const handleSelect = (t) => {
    const aName = selectedArea?.name || t.area_name;
    const normalized = normalizeTableNumber(t.label, aName !== 'General' ? aName : '');
    setForm((f) => ({ ...f, table_number: normalized, table_id: t.id }));
    setErrors((e) => ({ ...e, table_number: undefined }));
    setOpen(false);
    inputRef.current?.blur();
  };

  // Close on outside click
  useEffect(() => {
    const handler = (e) => {
      if (!dropdownRef.current?.contains(e.target) && !inputRef.current?.contains(e.target)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  return (
    <div className="space-y-3">
      {/* Area filter — only when multiple named areas */}
      {namedAreas.length > 0 && (
        <div>
          <label className="label" htmlFor="ce-field-1215">Area <span className="text-gray-400 font-normal text-xs">(optional)</span></label>
          <select id="ce-field-1215"
            className="input"
            value={form.area_id}
            onChange={(e) => {
              setForm((f) => ({ ...f, area_id: e.target.value, table_id: '', table_number: '' }));
              setErrors((er) => ({ ...er, table_number: undefined }));
            }}
          >
            <option value="">All areas</option>
            {namedAreas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </div>
      )}

      {/* Smart search input */}
      <div className="relative">
        <label className="label" htmlFor="ce-field-1232">{t('entry.table')}</label>
        <input id="ce-field-1232"
          ref={inputRef}
          type="text"
          className="input"
          placeholder={hasTables ? 'Type to search or enter table number…' : 'e.g. 5 or Table 5'}
          value={form.table_number}
          autoComplete="off"
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setForm((f) => ({ ...f, table_number: e.target.value, table_id: '' }));
            setErrors((er) => ({ ...er, table_number: undefined }));
            setOpen(true);
          }}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
        />

        {/* Dropdown */}
        {open && suggestions.length > 0 && (
          <div
            ref={dropdownRef}
            className="absolute z-20 left-0 right-0 mt-1 bg-white border border-gray-200 rounded-xl shadow-lg overflow-hidden"
          >
            {suggestions.map((t) => (
              <button
                key={t.id}
                type="button"
                onMouseDown={(e) => { e.preventDefault(); handleSelect(t); }}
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

        {errors.table_number && <p className="text-red-500 text-xs mt-1">{errors.table_number}</p>}
        {allReserved && (
          <p className="text-xs text-amber-600 mt-1">All tables appear occupied right now — you can still type your table number manually.</p>
        )}
        {!hasTables && (
          <p className="text-xs text-gray-400 mt-1">Type "5" and it'll appear as "Table 5" on your order</p>
        )}
      </div>
    </div>
  );
}
