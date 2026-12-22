/**
 * MyOrdersPage — customer-facing "My Orders & Bookings" page.
 * Shows all orders and reservations stored on this device for a given café slug.
 * Live status updates via Socket.io.
 */
import { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate, useSearchParams, Link } from 'react-router-dom';
import { io } from 'socket.io-client';
import SOCKET_URL from '../../utils/socketUrl';
import { fmtToken, fmtPrice, fmtTime, fmtCurrency, groupByDate, fmtHHMM } from '../../utils/formatters';
import { itemRemainingMins, orderEtaMins, orderHasPrepTime, fmtMins } from '../../utils/prepTime';
import { useCart } from '../../context/CartContext';
import { loadOrders, upsertOrder, removeOrder } from '../../utils/cafeOrderStorage';
import { loadReservations, upsertReservation, removeReservation } from '../../utils/cafeReservationStorage';
import { getOrderStatus, cancelOrder, getCafeBySlug, getCustomerMessages, postCustomerMessage } from '../../services/api';
import toast from 'react-hot-toast';
import {
  Hourglass, CircleCheck, ChefHat, BellRing, UtensilsCrossed, BadgeCheck, CircleX, Clock, CircleQuestionMark,
  HandHeart, ClipboardList, CalendarDays, ReceiptIndianRupee as Receipt, ShoppingBag, Timer, Check, Motorbike, RotateCcw, MapPin, MessageCircle, ChevronDown } from 'lucide-react';
import { pushNotification } from '../../utils/customerNotifications';
import { isInclusiveTax, feeLabel } from '../../utils/billDisplay';
import DiscountLines from '../../components/DiscountLines';
import { askConfirm } from '../../utils/confirm';

const ORDER_STATUS = {
  pending:   { label: 'Waiting',   color: 'bg-yellow-100 text-yellow-800 border-yellow-200', dot: 'bg-yellow-400', icon: Hourglass },
  confirmed: { label: 'Accepted',  color: 'bg-blue-100 text-blue-800 border-blue-200',       dot: 'bg-blue-400',   icon: CircleCheck },
  preparing: { label: 'Preparing', color: 'bg-orange-100 text-orange-800 border-orange-200', dot: 'bg-orange-400', icon: ChefHat },
  ready:     { label: 'Ready!',    color: 'bg-teal-100 text-teal-800 border-teal-200',        dot: 'bg-teal-400',   icon: BellRing },
  served:    { label: 'Served',    color: 'bg-green-100 text-green-800 border-green-200',     dot: 'bg-green-400',  icon: UtensilsCrossed },
  paid:      { label: 'Paid',      color: 'bg-purple-100 text-purple-800 border-purple-200',  dot: 'bg-purple-400', icon: BadgeCheck },
  cancelled: { label: 'Cancelled', color: 'bg-red-100 text-red-800 border-red-200',           dot: 'bg-red-400',    icon: CircleX },
};

const RES_STATUS = {
  pending:   { label: 'Awaiting Confirmation', color: 'bg-yellow-100 text-yellow-800', icon: Hourglass },
  confirmed: { label: 'Confirmed',             color: 'bg-green-100 text-green-800',   icon: CircleCheck },
  cancelled: { label: 'Cancelled',             color: 'bg-red-100 text-red-800',       icon: CircleX },
  completed: { label: 'Completed',             color: 'bg-gray-100 text-gray-600',     icon: UtensilsCrossed },
  no_show:   { label: 'Expired',               color: 'bg-gray-100 text-gray-500',     icon: Clock },
};

const TABS = { ACTIVE: 'active', RESERVATIONS: 'reservations', HISTORY: 'history' };

export default function MyOrdersPage() {
  const { slug }              = useParams();
  const navigate              = useNavigate();
  const [searchParams]        = useSearchParams();
  const { addItem, clearCart } = useCart();
  const [cafeCurrency, setCafeCurrency] = useState(
    () => { try { return JSON.parse(localStorage.getItem(`session_${slug}`) || '{}').currency || 'INR'; } catch { return 'INR'; } }
  );
  const c = (n) => fmtCurrency(n, cafeCurrency);
  const [orders, setOrders]           = useState([]);
  const [reservations, setReservations] = useState([]);
  const [cafeName, setCafeName]       = useState('');
  const [cafeInfo, setCafeInfo]       = useState(null);
  // Respect ?tab=reservations from the bottom nav Bookings tab
  const [activeTab, setActiveTab]     = useState(
    searchParams.get('tab') === 'reservations' ? TABS.RESERVATIONS : TABS.ACTIVE
  );
  const [initialized, setInitialized] = useState(false);
  const socketRef   = useRef(null);
  const pollRef     = useRef(null);
  const pollStartTs = useRef(null);
  const trackedIds  = useRef(new Set());

  const refreshOrders = useCallback(() => setOrders(loadOrders(slug)), [slug]);
  const refreshRes    = useCallback(() => setReservations(loadReservations(slug)), [slug]);

  // Poll one order
  const pollOrder = useCallback(async (order) => {
    try {
      const { data } = await getOrderStatus(slug, order.id);
      upsertOrder(slug, data.order);
      refreshOrders();
    } catch {}
  }, [slug, refreshOrders]);

  useEffect(() => {
    // Load stored data
    refreshOrders();
    refreshRes();

    // Load café name + currency for display
    getCafeBySlug(slug).then(({ data }) => {
      setCafeName(data.cafe?.name || '');
      if (data.cafe?.currency) setCafeCurrency(data.cafe.currency);
      setCafeInfo(data.cafe || null);
    }).catch(() => {});

    setInitialized(true);

    // Socket setup
    const socket = io(SOCKET_URL, {
      transports: ['polling', 'websocket'],
      reconnection: true,
    });
    socketRef.current = socket;

    // Track all live orders
    const currentOrders = loadOrders(slug);
    const currentRes    = loadReservations(slug);
    currentOrders.filter((o) => !['paid', 'cancelled'].includes(o.status)).forEach((o) => {
      socket.emit('track_order', o.id);
      trackedIds.current.add(o.id);
    });
    // Track all reservations
    currentRes.forEach((r) => socket.emit('track_reservation', r.id));

    socket.on('connect', () => {
      trackedIds.current.forEach((id) => socket.emit('track_order', id));
      loadReservations(slug).forEach((r) => socket.emit('track_reservation', r.id));
    });

    socket.on('order_updated', (updated) => {
      upsertOrder(slug, updated);
      refreshOrders();
      if (updated.status === 'ready') {
        toast('Your order is ready!', { duration: 6000 });
        pushNotification(slug, { title: 'Order Ready!', body: 'Your order is ready for pickup / serving.', type: 'order' });
      }
      if (updated.status === 'confirmed') {
        pushNotification(slug, { title: 'Order Confirmed', body: 'The café has accepted your order.', type: 'order' });
      }
      if (updated.status === 'cancelled') {
        toast.error('Order cancelled by café.');
        pushNotification(slug, { title: 'Order Cancelled', body: 'Your order was cancelled by the café.', type: 'order' });
      }
    });

    socket.on('reservation_updated', (updated) => {
      upsertReservation(slug, updated);
      refreshRes();
      if (updated.status === 'confirmed') {
        toast.success('Table reservation confirmed!', { duration: 6000 });
        pushNotification(slug, { title: 'Reservation confirmed', body: `Your table is confirmed for ${updated.reserved_time ? fmtHHMM(updated.reserved_time) : 'your slot'}`, type: 'reservation' });
      }
      if (updated.status === 'cancelled') {
        toast.error('Reservation cancelled by café.');
        pushNotification(slug, { title: 'Reservation Cancelled', body: 'Your table reservation was cancelled by the café.', type: 'reservation' });
      }
    });

    socket.on('bill_reminder', () => {
      toast('Time to pay your bill!', { duration: 8000 });
      pushNotification(slug, { title: 'Bill Ready', body: 'Your table bill is ready. Please proceed to payment.', type: 'order' });
    });

    // Fallback polling — stops after 2h or when all orders reach terminal state
    const POLL_MAX_MS = 2 * 60 * 60 * 1000;
    pollStartTs.current = Date.now();
    const pollAll = async () => {
      if (Date.now() - pollStartTs.current > POLL_MAX_MS) {
        clearInterval(pollRef.current);
        return;
      }
      const live = loadOrders(slug).filter((o) => !['paid', 'cancelled'].includes(o.status));
      if (live.length === 0) { clearInterval(pollRef.current); return; }
      await Promise.all(live.map(pollOrder));
    };
    pollAll();
    pollRef.current = setInterval(pollAll, 15000);

    return () => {
      clearInterval(pollRef.current);
      socket.disconnect();
      socketRef.current = null;
    };
  }, [slug]); // eslint-disable-line react-hooks/exhaustive-deps

  // When new orders appear, track them
  useEffect(() => {
    orders.forEach((o) => {
      if (!['paid', 'cancelled'].includes(o.status) && !trackedIds.current.has(o.id)) {
        socketRef.current?.emit('track_order', o.id);
        trackedIds.current.add(o.id);
      }
    });
  }, [orders]);

  const handleCancel = async (order) => {
    if (!(await askConfirm({ title: 'Cancel this order?', body: 'The café will not make it.', action: 'Yes, cancel', cancel: 'Keep order' }))) return;
    const session = (() => { try { return JSON.parse(localStorage.getItem(`session_${slug}`) || '{}'); } catch { return {}; } })();
    try {
      const { data } = await cancelOrder(slug, order.id, session.customer_name || order.customer_name, session.customer_phone || order.customer_phone);
      upsertOrder(slug, data.order);
      refreshOrders();
      toast.success('Order cancelled');
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Cannot cancel this order');
    }
  };

  const handleDismissOrder = (id) => {
    removeOrder(slug, id);
    const remaining = loadOrders(slug);
    setOrders(remaining);
    if (remaining.length === 0 && reservations.length === 0) navigate(`/cafe/${slug}`);
  };

  const handleDismissRes = (id) => {
    removeReservation(slug, id);
    refreshRes();
  };

  const handleReorder = (order) => {
    clearCart();
    (order.items || []).filter((oi) => oi.item_status !== 'cancelled').forEach((oi) => {
      // Same cart-line shape MenuPage builds, so variant + add-ons are kept
      const mods = Array.isArray(oi.selected_modifiers) ? oi.selected_modifiers : [];
      const hasOptions = oi.variant_id || mods.length > 0;
      const unitPrice = parseFloat(oi.unit_price);
      const item = hasOptions
        ? {
            id: `${oi.menu_item_id}:${oi.variant_id || 'base'}:${mods.map((m) => m.option_id).join(',')}`,
            menu_item_id: oi.menu_item_id,
            name: `${oi.item_name}${oi.variant_name ? ` (${oi.variant_name})` : ''}`,
            price: unitPrice, unit_price: unitPrice,
            variant_id: oi.variant_id || null, variant_name: oi.variant_name || null,
            selected_modifiers: mods, modifier_total: parseFloat(oi.modifier_total || 0),
          }
        : { id: oi.menu_item_id, name: oi.item_name, price: unitPrice };
      for (let q = 0; q < (oi.quantity || 1); q++) addItem(item);
    });
    toast.success('Items added to cart — review before ordering');
    navigate(`/cafe/${slug}/cart`);
  };

  const activeOrders  = orders.filter((o) => !['paid', 'cancelled'].includes(o.status));
  const historyOrders = orders.filter((o) => ['paid', 'cancelled'].includes(o.status));
  const activeRes     = reservations.filter((r) => ['pending', 'confirmed'].includes(r.status));

  // All done — no active orders AND no active reservations
  const allDone = activeOrders.length === 0 && activeRes.length === 0 && orders.length > 0;

  const startNewOrder = () => {
    localStorage.removeItem(`session_${slug}`);
    navigate(`/cafe/${slug}`, { replace: true });
  };

  const tabCounts = {
    [TABS.ACTIVE]:       activeOrders.length,
    [TABS.RESERVATIONS]: reservations.length,
    [TABS.HISTORY]:      historyOrders.length,
  };

  if (!initialized) {
    return (
      <div className="min-h-screen m-page-tint flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-brand-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="min-h-screen m-page-tint">
      {/* Header */}
      <div className="m-page-surface border-b border-gray-100 sticky top-0 z-10 shadow-sm">
        <div className="max-w-lg mx-auto px-4 py-3 flex items-center gap-3">
          <div className="flex-1 min-w-0">
            <h1 className="m-title text-gray-900 text-lg">
              {activeTab === TABS.RESERVATIONS ? 'My Bookings' : 'My Orders'}
            </h1>
            {cafeName && <p className="text-xs text-gray-400 truncate">{cafeName}</p>}
          </div>
          <Link
            to={`/cafe/${slug}/menu`}
            className="text-xs font-semibold text-brand-600 bg-brand-50 hover:bg-brand-100 px-3 py-1.5 rounded-xl transition-colors border border-brand-200"
          >
            + Order More
          </Link>
        </div>

        {/* Tabs */}
        <div className="max-w-lg mx-auto px-4 flex border-t border-gray-50">
          {[
            { key: TABS.ACTIVE,       label: 'Active' },
            { key: TABS.RESERVATIONS, label: 'Bookings' },
            { key: TABS.HISTORY,      label: 'History' },
          ].map(({ key, label }) => (
            <button
              key={key}
              onClick={() => setActiveTab(key)}
              className={`flex-1 py-2.5 text-sm font-medium border-b-2 transition-colors ${
                activeTab === key
                  ? 'border-brand-500 text-brand-700'
                  : 'border-transparent text-gray-400 hover:text-gray-600'
              }`}
            >
              {label}
              {tabCounts[key] > 0 && (
                <span className={`ml-1.5 text-xs px-1.5 py-0.5 rounded-full ${
                  activeTab === key ? 'bg-brand-100 text-brand-700' : 'bg-gray-100 text-gray-500'
                }`}>
                  {tabCounts[key]}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      <div className="max-w-lg mx-auto px-4 py-5 space-y-4 pb-20">

        {/* ── Active Orders ── */}
        {activeTab === TABS.ACTIVE && (
          <>
            {activeOrders.length === 0 ? (
              allDone ? (
                <div className="text-center py-12 px-4">
                  <div className="w-16 h-16 rounded-full bg-green-50 text-green-600 flex items-center justify-center mx-auto mb-3"><HandHeart className="w-8 h-8" /></div>
                  <h2 className="font-bold text-gray-900 text-lg">All done!</h2>
                  <p className="text-gray-500 text-sm mt-1 mb-5">Your orders are complete. Hope you enjoyed!</p>
                  <button
                    onClick={startNewOrder}
                    className="w-full py-3 rounded-xl bg-brand-500 hover:bg-brand-600 text-white font-bold text-sm transition-colors"
                  >
                    + New Order
                  </button>
                </div>
              ) : (
                <EmptyState icon={ClipboardList} title="No active orders" sub="Place a new order from the menu." action={{ label: 'View Menu', to: `/cafe/${slug}/menu` }} />
              )
            ) : (
              activeOrders.map((order) => (
                <OrderCard
                  key={order.id}
                  order={order}
                  slug={slug}
                  cafeInfo={cafeInfo}
                  socketRef={socketRef}
                  onCancel={handleCancel}
                  onDismiss={handleDismissOrder}
                />
              ))
            )}
          </>
        )}

        {/* ── Reservations ── */}
        {activeTab === TABS.RESERVATIONS && (
          <>
            {reservations.length === 0 ? (
              <EmptyState icon={CalendarDays} title="No bookings" sub="Book a table from the café page." action={{ label: 'Book a Table', to: `/cafe/${slug}` }} />
            ) : (
              reservations.map((r) => (
                <ReservationCard key={r.id} res={r} onDismiss={handleDismissRes} />
              ))
            )}
          </>
        )}

        {/* ── History — grouped by date ── */}
        {activeTab === TABS.HISTORY && (
          <>
            {historyOrders.length === 0 ? (
              <EmptyState icon={Receipt} title="No past orders" sub="Completed orders will appear here." />
            ) : (
              groupByDate(historyOrders.filter((o) => o.created_at)).map(({ label, orders: dayOrders }) => (
                <div key={label}>
                  <p className="text-xs font-semibold text-gray-400 uppercase tracking-widest mb-2 px-1">{label}</p>
                  {dayOrders.map((order) => (
                    <div key={order.id} className="mb-3">
                      <OrderCard
                        order={order}
                        slug={slug}
                        cafeInfo={cafeInfo}
                        socketRef={socketRef}
                        onCancel={handleCancel}
                        onDismiss={handleDismissOrder}
                        onReorder={handleReorder}
                      />
                    </div>
                  ))}
                </div>
              ))
            )}
          </>
        )}
      </div>
    </div>
  );
}

// ─── Order Card ───────────────────────────────────────────────
function OrderCard({ order, slug, cafeInfo, socketRef, onCancel, onDismiss, onReorder }) {
  const [chatOpen, setChatOpen] = useState(false);
  const [receiptOrder, setReceiptOrder] = useState(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!orderHasPrepTime(order.items)) return;
    const id = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(id);
  }, [order.items]);
  const currency = (() => { try { return JSON.parse(localStorage.getItem(`session_${slug}`) || '{}').currency || 'INR'; } catch { return 'INR'; } })();
  const c = (n) => fmtCurrency(n, cafeInfo?.currency || currency);
  const cfg        = ORDER_STATUS[order.status] || ORDER_STATUS.pending;
  const isPending  = order.status === 'pending';
  const isTerminal = ['paid', 'cancelled'].includes(order.status);
  const isReady    = order.status === 'ready' || (order.order_type === 'takeaway' && order.status === 'served');
  const etaMins    = orderEtaMins(order.items, now);

  return (
    <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
      {/* Status bar */}
      <div className={`flex items-center gap-2 px-4 py-2.5 border-b border-gray-50 ${cfg.color} bg-opacity-60`}>
        <cfg.icon className="w-4 h-4 flex-shrink-0" />
        <span className="text-xs font-bold tracking-wide">{cfg.label}</span>
        <div className={`ml-auto w-2 h-2 rounded-full ${cfg.dot} ${!isTerminal ? 'animate-pulse' : ''}`} />
      </div>

      <div className="px-4 py-3">
        {/* Order meta */}
        <div className="flex items-start justify-between mb-3">
          <div>
            <p className="text-xs text-gray-400 font-medium tracking-wide">
              {order.order_type === 'takeaway' ? 'PICKUP TOKEN' : order.order_type === 'delivery' ? 'DELIVERY TOKEN' : 'TABLE TOKEN'}
            </p>
            <p className="font-black text-gray-900 text-xl leading-none tracking-tight">
              {fmtToken(order.daily_order_number, order.order_type)}
            </p>
          </div>
          <div className="text-right">
            <p className="text-xs text-gray-400">{fmtTime(order.created_at)}</p>
            <p className="text-xs font-medium text-gray-600 mt-0.5 inline-flex items-center gap-1">
              {order.order_type === 'takeaway' ? <><ShoppingBag className="w-3.5 h-3.5" />Takeaway</>
                : order.order_type === 'delivery' ? <><Motorbike className="w-3.5 h-3.5" />Delivery</>
                : <><UtensilsCrossed className="w-3.5 h-3.5" />{order.table_number}</>}
            </p>
          </div>
        </div>

        {/* ETA banner — shown when kitchen has set prep time */}
        {etaMins !== null && !isTerminal && (
          <div className={`flex items-center gap-2 px-3 py-2 rounded-xl mb-3 text-sm font-semibold ${
            etaMins <= 0 ? 'bg-teal-50 text-teal-700 border border-teal-200' :
            etaMins <= 5 ? 'bg-orange-50 text-orange-700 border border-orange-200' :
            'bg-blue-50 text-blue-700 border border-blue-100'
          }`}>
            {etaMins <= 0 ? <BellRing className="w-4 h-4 flex-shrink-0" /> : <Timer className="w-4 h-4 flex-shrink-0" />}
            <span>
              {etaMins <= 0 ? 'Your order is almost ready!' : `Ready in ~${etaMins} min`}
            </span>
          </div>
        )}

        {/* Items */}
        <div className="space-y-0.5 mb-3 border-t border-dashed border-gray-100 pt-2.5">
          {(order.items || []).map((item, i) => {
            const itemRemaining = itemRemainingMins(item, now);
            return (
            <div key={i} className="flex justify-between text-sm">
              <div className="flex-1">
                <span className={`text-gray-700 ${isTerminal && order.status === 'cancelled' ? 'line-through text-gray-400' : ''}`}>
                  {item.item_name} × {item.quantity}
                </span>
                {/* Item status + per-item ETA */}
                {order.kitchen_mode === 'individual' && item.item_status && (
                  <div className="flex items-center flex-wrap gap-1 mt-0.5">
                    <span className={`inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded-full ${
                      item.item_status === 'pending' ? 'bg-yellow-100 text-yellow-700' :
                      item.item_status === 'preparing' ? 'bg-orange-100 text-orange-700' :
                      item.item_status === 'ready' ? 'bg-teal-100 text-teal-700' :
                      item.item_status === 'served' ? 'bg-green-100 text-green-700' :
                      item.item_status === 'cancelled' ? 'bg-red-100 text-red-700' :
                      'bg-gray-100 text-gray-600'
                    }`}>
                      {(() => {
                        const ItemIcon = item.item_status === 'pending' ? Hourglass :
                          item.item_status === 'preparing' ? ChefHat :
                          item.item_status === 'ready' ? BellRing :
                          item.item_status === 'served' ? CircleCheck :
                          item.item_status === 'cancelled' ? CircleX : CircleQuestionMark;
                        return <ItemIcon className="w-3 h-3" />;
                      })()}
                      {item.item_status}
                    </span>
                    {itemRemaining !== null && (
                      <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${
                        itemRemaining <= 0 ? 'bg-teal-100 text-teal-700' :
                        itemRemaining <= 3 ? 'bg-red-100 text-red-600' :
                        'bg-orange-100 text-orange-600'
                      }`}>
                        {itemRemaining <= 0 ? <span className="inline-flex items-center gap-0.5"><Check className="w-3 h-3" />Ready</span> : `~${itemRemaining}m`}
                      </span>
                    )}
                    {item.cancellation_reason && (
                      <span className="text-[10px] text-red-600 ml-1">{item.cancellation_reason}</span>
                    )}
                  </div>
                )}
              </div>
              <span className="text-gray-600 font-medium">{c(item.subtotal)}</span>
            </div>
            );
          })}
        </div>

        {/* Price breakdown — handles inclusive vs exclusive GST so the line items
            visually sum to the displayed Total without double-counting tax. */}
        <div className="pt-2 border-t border-gray-100 space-y-1 text-sm">
          {(() => {
            const inclusive = isInclusiveTax(order);
            const taxAmt = parseFloat(order.tax_amount || 0);
            const taxRate = parseFloat(order.tax_rate || 0);
            const totalAmt = parseFloat(order.total_amount || 0);
            const subtotalDisplay = inclusive ? totalAmt : (totalAmt - taxAmt);
            return (
              <>
                <div className="flex justify-between text-gray-500">
                  <span>Order subtotal{inclusive && taxAmt > 0 ? ' (incl. GST)' : ''}</span>
                  <span>{c(subtotalDisplay)}</span>
                </div>
                {taxAmt > 0 && (
                  inclusive ? (
                    <div className="pl-3 -mt-0.5 text-[11px] text-gray-400 italic">
                      includes GST {taxRate}% &nbsp;·&nbsp; CGST {c(taxAmt / 2)} + SGST {c(taxAmt / 2)}
                    </div>
                  ) : (
                    <>
                      <div className="flex justify-between text-gray-500">
                        <span>CGST ({(taxRate / 2).toFixed(1)}%)</span>
                        <span>{c(taxAmt / 2)}</span>
                      </div>
                      <div className="flex justify-between text-gray-500">
                        <span>SGST ({(taxRate / 2).toFixed(1)}%)</span>
                        <span>{c(taxAmt / 2)}</span>
                      </div>
                    </>
                  )
                )}
              </>
            );
          })()}
          <DiscountLines order={order} c={c} small />
          {parseFloat(order.tip_amount || 0) > 0 && (
            <div className="flex justify-between text-gray-500 text-xs">
              <span>Tip</span>
              <span>{c(order.tip_amount)}</span>
            </div>
          )}
          {parseFloat(order.delivery_fee || 0) > 0 && (
            <div className="flex justify-between text-gray-500 text-xs">
              <span className="inline-flex items-center gap-1"><Motorbike className="w-3.5 h-3.5" />Delivery fee</span>
              <span>{c(order.delivery_fee)}</span>
            </div>
          )}
          {parseFloat(order.dv_fee_waived || 0) > 0 && (
            <div className="flex justify-between text-gray-500 text-xs text-green-700">
              <span>First DineVerse delivery free</span>
              <span>−{c(order.dv_fee_waived)}</span>
            </div>
          )}
          {parseFloat(order.handling_fee || 0) > 0 && (
            <div className="flex justify-between text-gray-500 text-xs">
              <span>Handling charge</span>
              <span>{c(order.handling_fee)}</span>
            </div>
          )}
          {parseFloat(order.platform_fee || 0) > 0 && (
            <div className="flex justify-between text-gray-500 text-xs">
              <span>{feeLabel(order.platform_fee_rate, order.dv_delivery)}</span>
              <span>{c(order.platform_fee)}</span>
            </div>
          )}
          <div className="flex justify-between font-bold text-gray-900">
            <span>Total</span>
            <span>{c(order.final_amount || order.total_amount)}</span>
          </div>
        </div>

        {/* Cancellation reason */}
        {order.status === 'cancelled' && order.cancellation_reason && (
          <div className="mt-2.5 bg-red-50 rounded-xl px-3 py-2 border border-red-100">
            <p className="text-xs font-semibold text-red-700">Cancelled by café:</p>
            <p className="text-xs text-red-600 mt-0.5">{order.cancellation_reason}</p>
          </div>
        )}

        {order.status === 'cancelled' && order.refund_status && (
          <p className="mt-2 text-xs text-gray-600 bg-gray-50 rounded-xl px-3 py-2 border border-gray-100">
            {order.refund_status === 'failed'
              ? 'Refund could not be started automatically — the café will refund you.'
              : 'Your payment is being refunded to the original method (usually 5–7 working days).'}
          </p>
        )}

        {/* Ready banner */}
        {isReady && (
          <div className="mt-2.5 bg-teal-50 border border-teal-200 rounded-xl px-3 py-2 text-xs text-teal-800 font-medium flex items-center gap-1.5">
            <BellRing className="w-3.5 h-3.5 flex-shrink-0" />
            {order.order_type === 'takeaway'
              ? 'Ready! Please collect at the counter.'
              : 'Food is ready — your waiter is on the way!'}
          </div>
        )}

        {/* Actions */}
        <div className="mt-3 flex gap-2 flex-wrap">
          {isPending && (
            <button
              onClick={() => onCancel(order)}
              className="flex-1 py-2 rounded-xl border border-red-200 text-red-600 text-xs font-medium hover:bg-red-50 transition-colors"
            >
              Cancel Order
            </button>
          )}
          {order.status === 'paid' && (
            <button
              onClick={() => setReceiptOrder(order)}
              className="flex-1 min-h-[40px] rounded-xl border border-gray-200 bg-white text-gray-800 text-xs font-semibold hover:bg-gray-50 transition-colors inline-flex items-center justify-center gap-1.5"
            >
              <Receipt className="w-3.5 h-3.5" />Receipt
            </button>
          )}
          {order.status === 'paid' && onReorder && (order.items || []).length > 0 && (
            <button
              onClick={() => onReorder(order)}
              className="flex-1 min-h-[40px] rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-xs font-bold transition-colors inline-flex items-center justify-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" />Order again
            </button>
          )}
          {isTerminal && (
            <button
              onClick={() => onDismiss(order.id)}
              aria-label="Hide this order from the list"
              className="min-h-[40px] px-3 rounded-xl text-gray-600 text-xs font-medium hover:bg-gray-100 transition-colors"
            >
              Hide
            </button>
          )}
        </div>

        {/* Chat */}
        <CustomerChatInline
          order={order}
          slug={slug}
          socketRef={socketRef}
          open={chatOpen}
          onToggle={() => setChatOpen((v) => !v)}
        />
      </div>

      {/* Digital receipt modal */}
      {receiptOrder && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 px-4 pb-4"
          onClick={(e) => { if (e.target === e.currentTarget) setReceiptOrder(null); }}
        >
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm overflow-hidden max-h-[90vh] flex flex-col">
            <div className="bg-brand-600 text-white text-center px-5 pt-5 pb-4 flex-shrink-0">
              {cafeInfo?.logo_url && (
                <img src={cafeInfo.logo_url} alt={cafeInfo.name} className="w-12 h-12 rounded-xl mx-auto mb-2 object-cover" />
              )}
              <p className="font-bold text-base">{cafeInfo?.name || 'Café'}</p>
              {cafeInfo?.address && <p className="text-xs text-brand-200 mt-0.5">{cafeInfo.address}</p>}
              {cafeInfo?.gst_number && <p className="text-xs text-brand-200 mt-0.5">GSTIN: {cafeInfo.gst_number}</p>}
            </div>

            <div className="overflow-y-auto flex-1 px-5 py-4 space-y-4">
              <div className="flex justify-between text-xs text-gray-500">
                <span>Token {fmtToken(receiptOrder.daily_order_number, receiptOrder.order_type)}</span>
                <span>{new Date(receiptOrder.created_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
              </div>
              <div className="flex justify-between text-xs text-gray-500">
                <span className="inline-flex items-center gap-1">{receiptOrder.order_type === 'takeaway' ? <><ShoppingBag className="w-3.5 h-3.5" />Takeaway</> : receiptOrder.order_type === 'delivery' ? <><Motorbike className="w-3.5 h-3.5" />Delivery</> : <><UtensilsCrossed className="w-3.5 h-3.5" />{receiptOrder.table_number}</>}</span>
                <span>Customer: {receiptOrder.customer_name}</span>
              </div>

              <div className="border-t border-dashed border-gray-200 pt-3 space-y-1.5">
                {(receiptOrder.items || []).map((item, i) => (
                  <div key={i} className="flex justify-between text-sm">
                    <span className="text-gray-700">{item.item_name} × {item.quantity}</span>
                    <span className="font-medium text-gray-900">{c(item.subtotal)}</span>
                  </div>
                ))}
              </div>

              <div className="border-t border-dashed border-gray-200 pt-3 space-y-1 text-sm">
                {(() => {
                  const inclusive = isInclusiveTax(receiptOrder);
                  const taxAmt = parseFloat(receiptOrder.tax_amount || 0);
                  const taxRate = parseFloat(receiptOrder.tax_rate || 0);
                  const totalAmt = parseFloat(receiptOrder.total_amount || 0);
                  const subtotalDisplay = inclusive ? totalAmt : (totalAmt - taxAmt);
                  return (
                    <>
                      <div className="flex justify-between text-gray-500">
                        <span>Order subtotal{inclusive && taxAmt > 0 ? ' (incl. GST)' : ''}</span>
                        <span>{c(subtotalDisplay)}</span>
                      </div>
                      {taxAmt > 0 && (
                        inclusive ? (
                          <div className="pl-3 -mt-0.5 text-[11px] text-gray-400 italic">
                            includes GST {taxRate}% &nbsp;·&nbsp; CGST {c(taxAmt / 2)} + SGST {c(taxAmt / 2)}
                          </div>
                        ) : (
                          <>
                            <div className="flex justify-between text-gray-500">
                              <span>CGST ({(taxRate / 2).toFixed(1)}%)</span>
                              <span>{c(taxAmt / 2)}</span>
                            </div>
                            <div className="flex justify-between text-gray-500">
                              <span>SGST ({(taxRate / 2).toFixed(1)}%)</span>
                              <span>{c(taxAmt / 2)}</span>
                            </div>
                          </>
                        )
                      )}
                    </>
                  );
                })()}
                <DiscountLines order={receiptOrder} c={c} />
                {parseFloat(receiptOrder.tip_amount || 0) > 0 && (
                  <div className="flex justify-between text-gray-500">
                    <span>Tip</span>
                    <span>{c(receiptOrder.tip_amount)}</span>
                  </div>
                )}
                {parseFloat(receiptOrder.delivery_fee || 0) > 0 && (
                  <div className="flex justify-between text-gray-500">
                    <span className="inline-flex items-center gap-1"><Motorbike className="w-3.5 h-3.5" />Delivery fee</span>
                    <span>{c(receiptOrder.delivery_fee)}</span>
                  </div>
                )}
                {parseFloat(receiptOrder.dv_fee_waived || 0) > 0 && (
                  <div className="flex justify-between text-gray-500 text-green-700">
                    <span>First DineVerse delivery free</span>
                    <span>−{c(receiptOrder.dv_fee_waived)}</span>
                  </div>
                )}
                {parseFloat(receiptOrder.handling_fee || 0) > 0 && (
                  <div className="flex justify-between text-gray-500">
                    <span>Handling charge</span>
                    <span>{c(receiptOrder.handling_fee)}</span>
                  </div>
                )}
                {parseFloat(receiptOrder.platform_fee || 0) > 0 && (
                  <div className="flex justify-between text-gray-500">
                    <span>{feeLabel(receiptOrder.platform_fee_rate, receiptOrder.dv_delivery)}</span>
                    <span>{c(receiptOrder.platform_fee)}</span>
                  </div>
                )}
                <div className="flex justify-between font-bold text-gray-900 text-base pt-1">
                  <span>Total Paid</span>
                  <span>{c(receiptOrder.final_amount || receiptOrder.total_amount)}</span>
                </div>
              </div>

              <div className="text-center pt-2">
                <div className="inline-flex items-center gap-1.5 bg-green-50 border border-green-200 rounded-full px-4 py-1.5">
                  <span className="text-green-600 font-bold text-xs inline-flex items-center gap-1"><Check className="w-3.5 h-3.5" />PAID</span>
                </div>
                <p className="text-xs text-gray-400 mt-3">Thank you for dining with us!</p>
              </div>
            </div>

            <div className="px-5 pb-4 flex-shrink-0">
              <button onClick={() => setReceiptOrder(null)} className="w-full py-2.5 rounded-xl bg-gray-100 text-gray-600 text-sm font-medium">
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Reservation Card ─────────────────────────────────────────
function ReservationCard({ res, onDismiss }) {
  const cfg = RES_STATUS[res.status] || RES_STATUS.pending;
  const canDismiss = ['cancelled', 'completed', 'no_show'].includes(res.status);
  const dateStr = res.reserved_date
    ? new Date(String(res.reserved_date).slice(0, 10) + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'long' })
    : '';
  const timeStr = res.reserved_time ? fmtHHMM(res.reserved_time) : '';

  return (
    <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
      {/* Status bar */}
      <div className={`flex items-center gap-2 px-4 py-2.5 ${cfg.color}`}>
        <cfg.icon className="w-4 h-4 flex-shrink-0" />
        <span className="text-xs font-bold">{cfg.label}</span>
        {res.status === 'pending' && (
          <span className="ml-auto w-2 h-2 rounded-full bg-yellow-400 animate-pulse" />
        )}
      </div>

      <div className="px-4 py-3 space-y-2">
        <div className="flex items-start justify-between">
          <div>
            <p className="font-bold text-gray-900">{res.customer_name}</p>
            <p className="text-sm text-gray-600 mt-0.5">{dateStr} at {timeStr}</p>
            <p className="text-xs text-gray-400 mt-0.5">
              {res.party_size} {res.party_size === 1 ? 'person' : 'people'}
              {res.notes ? ` · ${res.notes}` : ''}
            </p>
            {(res.area_name || res.table_label) && (
              <p className="text-xs text-brand-600 font-medium mt-1 flex items-center gap-1">
                <MapPin className="w-3.5 h-3.5 flex-shrink-0" />{[res.area_name, res.table_label ? `Table ${res.table_label}` : null].filter(Boolean).join(' · ')}
              </p>
            )}
          </div>
          <span className="w-10 h-10 rounded-full bg-brand-50 text-brand-600 flex items-center justify-center flex-shrink-0"><CalendarDays className="w-5 h-5" /></span>
        </div>

        {res.status === 'confirmed' && (
          <div className="bg-green-50 border border-green-200 rounded-xl px-3 py-2 text-xs text-green-700 font-medium flex items-center gap-1.5">
            <CircleCheck className="w-3.5 h-3.5 flex-shrink-0" />Your table is confirmed! See you then.
          </div>
        )}
        {res.status === 'pending' && (
          <p className="text-xs text-yellow-700 bg-yellow-50 rounded-xl px-3 py-2 flex items-center gap-1.5">
            <Hourglass className="w-3.5 h-3.5 flex-shrink-0" />Waiting for the café to confirm your booking…
          </p>
        )}
        {res.status === 'cancelled' && (
          <p className="text-xs text-red-600 bg-red-50 rounded-xl px-3 py-2 flex items-center gap-1.5">
            <CircleX className="w-3.5 h-3.5 flex-shrink-0" />This booking was cancelled. Please contact the café or book again.
          </p>
        )}

        {canDismiss && (
          <button
            onClick={() => onDismiss(res.id)}
            className="w-full py-2 rounded-xl border border-gray-200 text-gray-400 text-xs font-medium hover:bg-gray-50 transition-colors"
          >
            Dismiss
          </button>
        )}
      </div>
    </div>
  );
}

// ─── Customer Chat Inline ─────────────────────────────────────
function CustomerChatInline({ order, slug, socketRef, open, onToggle }) {
  const [messages, setMessages]   = useState([]);
  const [text, setText]           = useState('');
  const [sending, setSending]     = useState(false);
  const [unread, setUnread]       = useState(0);
  const loadedRef = useRef(false);
  const bottomRef = useRef(null);

  useEffect(() => {
    if (!open || loadedRef.current) return;
    loadedRef.current = true;
    getCustomerMessages(slug, order.id)
      .then(({ data }) => setMessages(data.messages || []))
      .catch(() => {});
  }, [open, slug, order.id]);

  useEffect(() => {
    if (!socketRef?.current) return;
    const handler = (msg) => {
      if (msg.order_id !== order.id) return;
      setMessages((prev) => prev.find((m) => m.id === msg.id) ? prev : [...prev, msg]);
      if (!open && msg.sender_type === 'owner') setUnread((n) => n + 1);
    };
    socketRef.current.on('order_message', handler);
    return () => socketRef.current?.off('order_message', handler);
  }, [order.id, socketRef, open]);

  useEffect(() => { if (open) setUnread(0); }, [open]);
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages, open]);

  const handleSend = async () => {
    const msg = text.trim();
    if (!msg || sending) return;
    setSending(true);
    try {
      await postCustomerMessage(slug, order.id, msg);
      setText('');
      // Do NOT append here — the backend broadcasts via socket and the
      // order_message handler (with dedup) adds it. Appending here too
      // causes the message to appear twice.
    } catch {}
    finally { setSending(false); }
  };

  return (
    <div className="mt-3 pt-3 border-t border-dashed border-gray-100">
      <button
        onClick={onToggle}
        className="flex items-center gap-2 text-xs font-medium text-gray-500 hover:text-brand-600 transition-colors w-full"
      >
        <span className="inline-flex items-center gap-1.5"><MessageCircle className="w-3.5 h-3.5" />Chat with café</span>
        {unread > 0 && (
          <span className="bg-red-500 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full">{unread}</span>
        )}
        <span className="ml-auto text-gray-300"><ChevronDown className={`inline-block w-4 h-4 align-[-3px] transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" /></span>
      </button>

      {open && (
        <div className="mt-2 rounded-xl border border-gray-200 overflow-hidden bg-gray-50">
          <div className="px-3 py-2 max-h-48 overflow-y-auto space-y-1.5">
            {messages.length === 0 && (
              <p className="text-xs text-gray-400 text-center py-3">Ask the café anything about your order.</p>
            )}
            {messages.map((m) => (
              <div key={m.id} className={`flex ${m.sender_type === 'customer' ? 'justify-end' : 'justify-start'}`}>
                <div className={`max-w-[85%] px-3 py-2 rounded-xl text-xs leading-snug ${
                  m.sender_type === 'customer'
                    ? 'bg-brand-500 text-white rounded-br-none'
                    : 'bg-white border border-gray-200 text-gray-800 rounded-bl-none shadow-sm'
                }`}>
                  {m.sender_type === 'owner' && (
                    <span className="block text-[10px] font-bold text-brand-500 mb-0.5">Café</span>
                  )}
                  {m.message}
                </div>
              </div>
            ))}
            <div ref={bottomRef} />
          </div>
          <div className="px-3 pb-3 pt-2 flex gap-2 border-t border-gray-100 bg-white">
            <input
              className="flex-1 border border-gray-200 rounded-lg px-3 py-1.5 text-xs outline-none focus:border-brand-400 focus:ring-1 focus:ring-brand-200 transition"
              placeholder="Type a message…"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && handleSend()}
            />
            <button
              onClick={handleSend}
              disabled={!text.trim() || sending}
              className="px-3 py-1.5 rounded-lg bg-brand-500 hover:bg-brand-600 disabled:opacity-40 text-white text-xs font-bold transition-colors"
            >
              {sending ? '…' : 'Send'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Empty State ──────────────────────────────────────────────
function EmptyState({ icon: Icon, title, sub, action }) {
  return (
    <div className="text-center py-16">
      <div className="w-16 h-16 rounded-full bg-brand-50 text-brand-600 flex items-center justify-center mx-auto mb-3"><Icon className="w-8 h-8" /></div>
      <p className="font-semibold text-gray-700">{title}</p>
      <p className="text-sm text-gray-400 mt-1 mb-4">{sub}</p>
      {action && (
        <Link
          to={action.to}
          className="inline-block px-5 py-2.5 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-bold transition-colors"
        >
          {action.label}
        </Link>
      )}
    </div>
  );
}
