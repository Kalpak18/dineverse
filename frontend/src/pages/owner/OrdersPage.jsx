import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { io } from 'socket.io-client';
import SOCKET_URL from '../../utils/socketUrl';
import { ownerSocketAuth } from '../../utils/socketAuth';
import { getOrders, updateOrderStatus, setKitchenMode, updateItemStatus, getOwnerMessages, postOwnerMessage, remindBill,
  getRiders, assignRider, updateSelfDeliveryStatus, getDeliveryPlatforms, dispatchToPartner, generateOrderKot,
  recordPayment, recordCashRefund, setOrderRush, getOrderEvents } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useBadges } from '../../context/BadgeContext';
import { useSocketIO } from '../../hooks/useSocketIO';
import { useLatestRequest, isStale } from '../../hooks/useLatestRequest';
import { useReliableAction, SavingPill, useLiveStatus, OfflineBanner } from '../../hooks/useReliableAction';
import OrderPad from '../../components/OrderPad';
import TableFloor from '../../components/TableFloor';
import OfflineSyncBar from '../../components/OfflineSyncBar';
import PhoneAlertPrompt from '../../components/PhoneAlertPrompt';
import { isNetworkError, isLocalId, localOrders, pending, readCopy, saveCopy, saveOfflinePayment, requestSync, offlineKot } from '../../utils/offlineBilling';
import LoadingSpinner from '../../components/LoadingSpinner';
import DeliveryMap from '../../components/DeliveryMap';
import PageHint from '../../components/PageHint';
import { getApiError } from '../../utils/apiError';
import toast from 'react-hot-toast';
import { Search, X, MessageCircle, ClipboardList, CreditCard, ReceiptIndianRupee as Receipt, UtensilsCrossed, Clock, Package, Rocket, CircleCheck, MapPin, TriangleExclamationPoint, Copy, Check, Banknote, Zap, Plus, Bookmark, ShoppingBag, Printer, Bell, Smartphone, Divide, Truck, StickyNote, Motorbike, Gift, ChevronRight, RefreshCw, ChevronDown, History } from 'lucide-react';
import { STATUS_CONFIG, getNextStatus, getActionLabel } from '../../constants/statusConfig';
import { fmtToken, fmtCurrency, fmtTime, fmtDateTime, fmtClock } from '../../utils/formatters';
import { printBill, printReceiptCounted } from '../../utils/printBill';
import { printKot, printFullKot } from '../../utils/printKot';
import { TableStatusBadge, TableConfirmButton } from '../../components/TableConfirm';
import ServiceRequestsPanel from '../../components/ServiceRequestsPanel';
import FloorTools from '../../components/FloorTools';
import { KitchenBadges } from '../../components/kds/KitchenFlags';
import MoneyFlags from '../../components/MoneyFlags';
import { announceNewOrder } from '../../utils/voiceAlerts';
import UpiPayQR from '../../components/UpiPayQR';
import { tableName } from '../../utils/tableName';
import { feeLabel } from '../../utils/billDisplay';
import { appUrl } from '../../utils/appOrigins';
import { askConfirm } from '../../utils/confirm';
import NoticeCard from '../../components/NoticeCard';
import { BellRing } from 'lucide-react';

const QUICK_REASONS = [
  'Item(s) out of stock',
  'Kitchen is closed',
  'Too busy — cannot prepare',
  'Customer requested cancellation',
  'Incorrect order details',
  'Item unavailable today',
];

const TABS = { TABLES: 'tables', ORDERS: 'orders', BILLS: 'bills', HISTORY: 'history' };
// The tab a device last used (a counter that bills by table keeps Tables)
const TAB_KEY = 'dv_orders_tab';
const savedTab = () => { try { const t = localStorage.getItem(TAB_KEY); return Object.values(TABS).includes(t) ? t : TABS.ORDERS; } catch { return TABS.ORDERS; } };

function itemDetails(item) {
  const parts = [];
  if (item?.variant_name) parts.push(`Variant: ${item.variant_name}`);
  const mods = Array.isArray(item?.selected_modifiers)
    ? item.selected_modifiers.map((m) => m.option_name).filter(Boolean)
    : [];
  if (mods.length) parts.push(`Add-ons: ${mods.join(', ')}`);
  return parts.join(' | ');
}

function itemDisplayName(item) {
  const details = itemDetails(item);
  return details ? `${item.item_name} (${details})` : item.item_name;
}

function SearchInput({ value, onChange, placeholder }) {
  return (
    <div className="relative">
      <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 pointer-events-none" />
      <input
        type="text"
        placeholder={placeholder}
        className="input pl-8"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {value && (
        <button
          onClick={() => onChange('')}
          aria-label="Clear search"
          className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-gray-400 hover:text-gray-600"
        >
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  );
}

// Money on an order: paid in full (online or at the counter) and any refund
// still owed to the customer (an item cancelled after paying, or the order
// cancelled). final_amount is what the order costs now.
const owed = (o) => parseFloat(o.final_amount || o.total_amount) || 0;
// Free orders (staff meal / on the house) owe nothing
const paidInFull = (o) => !!o.payment_verified || !!o.comp_type || ((parseFloat(o.amount_paid) || 0) > 0 && (parseFloat(o.amount_paid) || 0) >= owed(o) - 0.004);

// One bill for several orders (a table's rounds). Subtotal is food pre-tax
// (total_amount minus tax_amount) so the tax line is never counted twice.
function newBill(o) {
  return {
    table_number: o.table_number,
    customer_name: o.customer_name,
    orders: [],
    total: 0, subtotal: 0, taxAmount: 0, discountAmount: 0, tipAmount: 0, deliveryFee: 0,
    handlingFee: 0, feeWaived: 0, dv: !!o.dv_delivery,
    platformFee: 0, platformFeeRate: parseFloat(o.platform_fee_rate) || 0,
    taxRate: parseFloat(o.tax_rate) || 0,
    itemMap: {},
  };
}
function addOrderToBill(bill, o) {
  const taxAmt = parseFloat(o.tax_amount) || 0;
  const tot    = parseFloat(o.total_amount) || 0;
  bill.orders.push(o);
  bill.subtotal       += Math.max(0, tot - taxAmt);
  bill.taxAmount      += taxAmt;
  bill.discountAmount += parseFloat(o.discount_amount) || 0;
  bill.tipAmount      += parseFloat(o.tip_amount)      || 0;
  bill.deliveryFee    += parseFloat(o.delivery_fee)    || 0;
  bill.platformFee    += parseFloat(o.platform_fee)    || 0;
  bill.handlingFee    += parseFloat(o.handling_fee)    || 0;
  bill.feeWaived      += parseFloat(o.dv_fee_waived)   || 0;
  bill.total          += parseFloat(o.final_amount || o.total_amount) || 0;
  o.items?.forEach((item) => {
    if (item.item_status === 'cancelled') return; // not charged
    const displayName = itemDisplayName(item);
    if (!bill.itemMap[displayName]) bill.itemMap[displayName] = { name: displayName, qty: 0, total: 0 };
    bill.itemMap[displayName].qty += item.quantity;
    bill.itemMap[displayName].total += parseFloat(item.subtotal);
  });
}
const finishBill = (b) => ({ ...b, aggregatedItems: Object.values(b.itemMap) });
function billFromOrders(list) {
  const b = newBill(list[0]);
  list.forEach((o) => addOrderToBill(b, o));
  return finishBill(b);
}

// Pays every order on the bill. Throws if any order wasn't marked paid, so
// the billing sheet stays open and says so instead of "Payment Collected!"
async function payBillOrders(bill, onPayment, cashReceived, paymentMode = null, splits = null) {
  const toPay = bill.orders.filter((o) => !paidInFull(o) && o.status !== 'cancelled');
  if (!toPay.length) throw new Error('Nothing on this bill is left to pay');
  if (paymentMode === 'split' && splits?.length) {
    // Each round gets its own part of the split shares, so every order is
    // recorded with amounts that add up to what it owes
    const parts = splitAcrossOrders(toPay, splits);
    const results = await Promise.allSettled(toPay.map((o, i) => {
      const p = parts[i];
      return p.length > 1 ? onPayment(o.id, 'split', null, p) : onPayment(o.id, p[0]?.mode || 'cash', null, null);
    }));
    const failed = results.filter((r) => r.status === 'rejected').length;
    if (failed) throw new Error(`${failed} of ${toPay.length} orders on this bill were not marked paid. Check the bill and collect again.`);
    return;
  }
  // Cash received is recorded once, on the first order, against the whole
  // bill (so change is worked out on the bill total)
  const [first, ...rest] = toPay;
  await onPayment(first.id, paymentMode, cashReceived, null, bill.total);
  const results = await Promise.allSettled(rest.map((o) => onPayment(o.id, paymentMode, null, null)));
  const failed = results.filter((r) => r.status === 'rejected').length;
  if (failed) throw new Error(`${failed} of ${toPay.length} orders on this bill were not marked paid. Check the bill and collect again.`);
}
// Shares one bill's split payment (e.g. ₹300 cash + ₹200 UPI) across its
// orders, filling each order's balance in turn. The last order takes any
// rounding left over. Returns one list of { amount, mode } per order.
function splitAcrossOrders(orders, splits) {
  const left = splits.map((s) => ({ mode: s.mode, amount: Math.round(Number(s.amount) * 100) }));
  return orders.map((o, i) => {
    const last = i === orders.length - 1;
    let need = Math.round((owed(o) - (parseFloat(o.amount_paid) || 0)) * 100);
    const got = {};
    for (const s of left) {
      if (!last && need <= 0) break;
      const take = last ? s.amount : Math.min(s.amount, need);
      if (take <= 0) continue;
      s.amount -= take; need -= take;
      got[s.mode] = (got[s.mode] || 0) + take;
    }
    return Object.entries(got).map(([mode, paise]) => ({ mode, amount: paise / 100 }));
  });
}
// An advance paid online goes back through Razorpay by itself — only cash is handed back
const onlineAdvance = (o) => (o.advance_mode === 'online' && o.advance_status === 'paid' ? parseFloat(o.advance_amount) || 0 : 0);
const refundOwed = (o) => (o.payment_verified ? 0
  : Math.max(0, (parseFloat(o.amount_paid) || 0) - (o.status === 'cancelled' ? onlineAdvance(o) : owed(o))));

export default function OrdersPage() {
  const { cafe } = useAuth();
  const c = (n) => fmtCurrency(n, cafe?.currency);
  const { setBadge } = useBadges();
  // Open on the last saved list at once (tapping an order alert used to show
  // a spinner until the server answered); the fresh list replaces it right after
  const [orders, setOrders] = useState(() => readCopy(cafe?.id, 'orders') || []);
  const [loading, setLoading] = useState(() => !readCopy(cafe?.id, 'orders'));
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [detailOrderId, setDetailOrderId] = useState(null);
  const [activeTab, setActiveTabState] = useState(savedTab);
  const setActiveTab = (t) => { setActiveTabState(t); try { localStorage.setItem(TAB_KEY, t); } catch { /* private mode */ } };
  // Order pad: null | { addTo?: order, table?: table } — a new counter order or more items
  const [pad, setPad] = useState(null);
  // Cancel with reason
  const [cancelTarget, setCancelTarget] = useState(null);
  // Billing modal — lifted to top level so OrderCard can open it too
  // Shape: { bill: {...}, onConfirm: (cashReceived) => void } | null
  const [billingModal, setBillingModal] = useState(null);
  // Chat
  const [chatOrderId, setChatOrderId] = useState(null);
  const [unreadChats, setUnreadChats] = useState({}); // { orderId: count }
  const [chatMessages, setChatMessages] = useState({}); // { orderId: Message[] }
  const [chatLoading, setChatLoading] = useState({}); // { orderId: bool }
  const socketRef = useRef(null);
  // Tracks order IDs currently being mutated — prevents double-tap / concurrent updates
  const inFlightRef = useRef(new Set());

  const latest = useLatestRequest();
  // Orders and payments made on this device with no internet sit on top of
  // the server's list until they sync (a paid copy replaces the server's)
  const withLocal = useCallback((list) => {
    const mine = cafe?.id ? localOrders(cafe.id) : [];
    if (!mine.length) return list;
    const byId = new Map(mine.map((o) => [o.id, o]));
    return [...mine.filter((o) => isLocalId(o.id)), ...list.map((o) => (byId.has(o.id) ? { ...o, ...byId.get(o.id) } : o))];
  }, [cafe?.id]);
  const loadOrders = useCallback(async () => {
    try {
      // Every order not yet paid/cancelled (plus today's finished ones) — a
      // "latest 200" feed let unpaid orders drop off on a busy day
      const { data } = await latest(getOrders({ scope: 'open' }));
      setOrders(withLocal(data.orders || []));
      saveCopy(cafe?.id, 'orders', data.orders || []);
    } catch (err) {
      if (isStale(err)) return;
      // No internet: open on the last copy so the counter can keep billing
      const copy = isNetworkError(err) ? readCopy(cafe?.id, 'orders') : null;
      if (copy) setOrders(withLocal(copy));
      else toast.error('Could not load orders — check your connection and refresh.');
    } finally {
      setLoading(false);
    }
  }, [latest, withLocal, cafe?.id]);

  useEffect(() => { loadOrders(); }, [loadOrders]);

  // Show the server's copy of an order. Partial updates (table moves, rider
  // events) merge; a full order we didn't have yet is added.
  const applyOrder = useCallback((order) => {
    if (!order?.id) return;
    setOrders((prev) => (prev.some((o) => o.id === order.id)
      ? prev.map((o) => (o.id === order.id ? { ...o, ...order } : o))
      : (order.status && order.items ? [order, ...prev] : prev)));
  }, []);

  // Order actions are retried until they land; a clash with another device
  // shows the latest state instead of an error
  const { send, saving, retrying } = useReliableAction({ applyOrder, refetch: loadOrders });

  const padRef = useRef(null);
  const placedAtRef = useRef(0);
  const newBurst = useRef({ n: 0, t: null });
  useEffect(() => () => clearTimeout(newBurst.current.t), []);
  const { connected } = useSocketIO(
    cafe?.id,
    (order) => {
      // A catch-up refetch may already have brought this order in
      setOrders((prev) => (prev.some((o) => o.id === order.id) ? prev : [order, ...prev]));
      const token = fmtToken(order.daily_order_number, order.order_type);
      // The pad here just placed it — "Order placed" already said so
      const mine = order.source === 'staff' && (padRef.current || Date.now() - placedAtRef.current < 4000);
      if (!mine) {
        // One note for a rush, at the bottom: a stack of these used to cover
        // the header and the top of the payment window
        const b = newBurst.current;
        b.n += 1;
        clearTimeout(b.t);
        b.t = setTimeout(() => { b.n = 0; }, 5000);
        const kind = order.order_type === 'takeaway' ? 'Takeaway' : order.order_type === 'delivery' ? 'Delivery' : tableName(order.table_number);
        const count = (order.items || []).reduce((n, i) => n + (Number(i.quantity) || 0), 0);
        toast.custom((t) => (
          <NoticeCard icon={BellRing} label={b.n > 1 ? 'New orders' : 'New order'}
            title={b.n > 1 ? `${b.n} new orders` : `New order ${token} from ${order.customer_name}!`}
            body={b.n > 1 ? '' : [kind, count && `${count} item${count > 1 ? 's' : ''}`, order.final_amount && `₹${Number(order.final_amount)}`].filter(Boolean).join(' · ')}
            onOpen={() => toast.dismiss(t.id)} onClose={() => toast.dismiss(t.id)} />
        ), { id: 'orders-new', duration: 6000, position: document.querySelector('[role="dialog"]') ? 'bottom-center' : 'top-right' }); // never over a payment window
      }
      announceNewOrder(order);
      // Native OS notification when running as Electron desktop app
      window.electronAPI?.notifyNewOrder(
        `New Order — ${token}`,
        `${order.customer_name} · ${order.order_type === 'takeaway' ? 'Takeaway' : tableName(order.table_number)}`
      );
    },
    applyOrder,
    null,
    // catch up on anything missed while not connected; demo orders cleared → refetch
    { onReconnect: loadOrders, events: { orders_refresh: loadOrders } }
  );
  useEffect(() => { padRef.current = pad; }, [pad]);
  const { showOffline } = useLiveStatus(connected, loadOrders);
  const ordersRef = useRef(orders);
  useEffect(() => { ordersRef.current = orders; }, [orders]);

  // Offline billing: send what this device kept while offline, oldest first,
  // every 10 s and whenever the connection comes back
  const [waiting, setWaiting] = useState(() => (cafe?.id ? pending(cafe.id).length : 0));
  const [syncStuck, setSyncStuck] = useState(false); // last try couldn't reach the server
  useEffect(() => {
    if (!cafe?.id) return undefined;
    const update = () => setWaiting(pending(cafe.id).length);
    window.addEventListener('dv:offline-changed', update);
    return () => window.removeEventListener('dv:offline-changed', update);
  }, [cafe?.id]);
  // The sync itself runs on every business screen (OwnerLayout); here the
  // synced orders replace this device's copies on screen
  useEffect(() => {
    const onSynced = (e) => {
      const { order, localId } = e.detail || {};
      if (!order?.id) return;
      placedAtRef.current = Date.now(); // our own orders coming back: no "new order" note
      setOrders((prev) => [order, ...prev.filter((o) => o.id !== localId && o.id !== order.id)]);
    };
    const onResult = (e) => {
      const { sent, left } = e.detail || {};
      setSyncStuck(left > 0 && !sent);
      if (sent && !left) loadOrders();
    };
    window.addEventListener('dv:offline-synced', onSynced);
    window.addEventListener('dv:offline-sync-result', onResult);
    return () => { window.removeEventListener('dv:offline-synced', onSynced); window.removeEventListener('dv:offline-sync-result', onResult); };
  }, [loadOrders]);
  const runSync = requestSync;
  useEffect(() => { if (connected) requestSync(); }, [connected]);

  // Opens BillingModal — builds bill object at click-time so the modal opens
  // immediately (no dependency on a separate orders.find() pass that could fail
  // if the order is filtered out by another view).
  const openOrderBilling = useCallback((order) => {
    if (!order) return;
    const taxAmt = parseFloat(order.tax_amount) || 0;
    const total  = parseFloat(order.total_amount) || 0;
    const bill = {
      isTakeaway:     order.order_type === 'takeaway',
      customerName:   order.customer_name,
      orderNumber:    order.daily_order_number,
      table_number:   order.table_number,
      // Subtotal = food pre-tax. total_amount stores food+tax for non-inclusive
      // GST and food-incl-tax for inclusive. Subtracting tax_amount gives the
      // pre-tax base in BOTH modes — eliminates the "GST counted twice" display.
      subtotal:        Math.max(0, total - taxAmt),
      taxAmount:       taxAmt,
      taxRate:         parseFloat(order.tax_rate) || 0,
      discountAmount:  parseFloat(order.discount_amount) || 0,
      tipAmount:       parseFloat(order.tip_amount) || 0,
      deliveryFee:     parseFloat(order.delivery_fee) || 0,
      platformFee:     parseFloat(order.platform_fee) || 0,
      platformFeeRate: parseFloat(order.platform_fee_rate) || 0,
      total:           parseFloat(order.final_amount || order.total_amount) || 0,
      aggregatedItems: (order.items || []).filter((i) => i.item_status !== 'cancelled').map((i) => ({
        name: itemDisplayName(i), qty: i.quantity, total: parseFloat(i.subtotal),
      })),
      orders: [order],
      // Payment can be taken at any time (a takeaway often pays first)
      canCollect: order.status !== 'cancelled' && !paidInFull(order),
    };
    setBillingModal({
      bill,
      onConfirm: (cashReceived, paymentMode, splits) =>
        handlePayment(order.id, paymentMode, cashReceived, splits, bill.total),
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const billingBill = billingModal?.bill || null;
  const ordersById = useMemo(() => new Map(orders.map((o) => [o.id, o])), [orders]);

  // Resolves with the saved order; throws if the change didn't apply (the
  // caller — e.g. the billing sheet — then stays open instead of claiming success)
  const handleStatusUpdate = async (orderId, newStatus, cashReceived = null, cancellationReason = null, paymentMode = null, paymentSplits = null, billTotal = null, foodMade = null) => {
    if (inFlightRef.current.has(orderId)) return null; // same tap twice
    inFlightRef.current.add(orderId);
    try {
      const data = await send(orderId,
        () => updateOrderStatus(orderId, newStatus, cashReceived, cancellationReason, paymentMode, paymentSplits, billTotal, foodMade),
        (o) => o.status === newStatus);
      if (!data) throw new Error('Order not updated');
      applyOrder(data.order);
      toast.success(`Order marked as ${newStatus}`);
      return data.order;
    } finally {
      inFlightRef.current.delete(orderId);
    }
  };

  // Takes payment for an order at any stage (closes it if already Ready/Served).
  // Throws if it didn't save, so the billing sheet stays open.
  // No internet: the payment is kept on this device and sent when it's back.
  // A dine-in table settled offline has paid and left — it closes on sync.
  const payOffline = (orderId, paymentMode, cashReceived, splits, billTotal) => {
    const order = ordersRef.current.find((o) => o.id === orderId);
    if (!order) throw new Error('Order not found on this device');
    const saved = saveOfflinePayment({ cafeId: cafe.id, order, mode: paymentMode || 'cash', cashReceived, splits, billTotal,
      close: order.order_type === 'dine-in' });
    applyOrder(saved);
    return { order: saved };
  };
  const handlePayment = async (orderId, paymentMode, cashReceived = null, splits = null, billTotal = null) => {
    if (inFlightRef.current.has(`pay:${orderId}`)) return null;
    inFlightRef.current.add(`pay:${orderId}`);
    try {
      if (isLocalId(orderId) || pending(cafe.id).length) {
        // Made offline, or older changes still waiting: keep them in order
        return payOffline(orderId, paymentMode, cashReceived, splits, billTotal).order;
      }
      const data = await send(orderId,
        () => recordPayment(orderId, {
          payment_mode: paymentMode || 'cash',
          cash_received: cashReceived,
          payment_splits: splits,
          bill_total: billTotal,
        }),
        (o) => paidInFull(o),
        { onNoNetwork: () => payOffline(orderId, paymentMode, cashReceived, splits, billTotal) });
      if (!data) throw new Error('Order not updated');
      applyOrder(data.order);
      return data.order;
    } finally {
      inFlightRef.current.delete(`pay:${orderId}`);
    }
  };

  const handleCashRefund = async (order) => {
    const data = await send(order.id, () => recordCashRefund(order.id), (o) => refundOwed(o) < 0.005);
    if (data) { applyOrder(data.order); toast.success('Refund recorded'); }
  };

  const handleKitchenModeToggle = async (orderId, mode) => {
    if (orders.find((o) => o.id === orderId)?.kitchen_mode === mode) return; // already that mode
    if (inFlightRef.current.has(`km:${orderId}`)) return;
    inFlightRef.current.add(`km:${orderId}`);
    try {
      const data = await send(orderId, () => setKitchenMode(orderId, mode), (o) => o.kitchen_mode === mode);
      if (data) applyOrder(data.order);
    } finally {
      inFlightRef.current.delete(`km:${orderId}`);
    }
  };

  const handleItemStatusUpdate = async (orderId, itemId, status) => {
    const key = `item:${orderId}:${itemId}`;
    if (inFlightRef.current.has(key)) return;
    inFlightRef.current.add(key);
    try {
      const data = await send(orderId, () => updateItemStatus(orderId, itemId, status),
        (o) => (o.items || []).some((i) => i.id === itemId && i.item_status === status));
      if (data) applyOrder(data.order);
    } finally {
      inFlightRef.current.delete(key);
    }
  };

  // Connect socket + page-level listener for incoming customer messages
  useEffect(() => {
    if (!cafe?.id) return;
    const socket = io(SOCKET_URL, { auth: ownerSocketAuth, withCredentials: true, transports: ['polling', 'websocket'], reconnection: true });
    socketRef.current = socket;
    socket.emit('join_cafe', cafe.id);
    socket.on('connect', () => socket.emit('join_cafe', cafe.id));

    // Page-level listener: handles ALL chat messages (both directions)
    socket.on('order_message', (msg) => {
      // Always add message to state (dedup by id)
      setChatMessages((prev) => {
        const existing = prev[msg.order_id] || [];
        if (existing.find((m) => m.id === msg.id)) return prev;
        return { ...prev, [msg.order_id]: [...existing, msg] };
      });

      // Toast + unread badge only for incoming customer messages when chat panel is closed
      if (msg.sender_type !== 'customer') return;
      setChatOrderId((currentChatId) => {
        if (currentChatId !== msg.order_id) {
          setUnreadChats((prev) => ({ ...prev, [msg.order_id]: (prev[msg.order_id] || 0) + 1 }));
          toast(`New message from customer`, { duration: 4000, icon: <MessageCircle className="w-5 h-5 text-blue-500 flex-shrink-0" /> });
        }
        return currentChatId;
      });
    });

    return () => { socket.disconnect(); socketRef.current = null; };
  }, [cafe?.id]);

  // Orders tab: active kitchen orders.
  // Takeaway "ready" → Bills tab (ready for pickup + payment)
  // Dine-in "served" → Bills tab (Table Bills)
  const isOrdersTabVisible = (o) => {
    if (!o.status) return false;
    if (o.status === 'paid' && refundOwed(o) > 0.004) return true;
    if (['paid', 'cancelled'].includes(o.status)) return false;
    if (o.status === 'cancelled' && refundOwed(o) > 0.004) return true; // hand the money back first
    if (o.order_type === 'takeaway' && o.status === 'ready' && !paidInFull(o)) return false;
    // Served dine-in goes to its table's bill — except prepaid orders (Mark
    // Complete here) and unconfirmed tables (Confirm table here first)
    if (o.order_type !== 'takeaway' && o.status === 'served' && !paidInFull(o) && o.table_verified !== false) return false;
    return true;
  };

  const filteredOrders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orders.filter((o) => {
      if (!isOrdersTabVisible(o)) return false;
      if (statusFilter && o.status !== statusFilter) return false;
      if (!q) return true;
      const token = String(o.daily_order_number || '');
      return (o.customer_name || '').toLowerCase().includes(q) || (o.table_number || '').toLowerCase().includes(q) || token.includes(q);
    });
  }, [orders, statusFilter, search]); // eslint-disable-line react-hooks/exhaustive-deps

  // Bills tab: takeaway orders ready for pickup
  const takeawayPickups = useMemo(
    () => orders.filter((o) => o.order_type === 'takeaway' && o.status === 'ready' && !paidInFull(o)),
    [orders]
  );

  // Bills tab: dine-in tables with ≥1 served order
  const tableBills = useMemo(() => {
    const tableMap = {};

    orders.forEach((o) => {
      if (o.status === 'cancelled' || o.status === 'paid') return;
      if (o.order_type === 'takeaway') return;
      // Paid already (online or earlier at the counter) — never billed again
      if (paidInFull(o)) return;
      // Not on any table's bill until the table is confirmed (QR scan or staff)
      if (o.table_verified === false) return;

      // One bill per dine-in table; a delivery is billed on its own (all
      // deliveries share the label "Delivery" and must not be merged)
      const key = o.order_type === 'dine-in' ? o.table_number : `order:${o.id}`;
      if (!tableMap[key]) tableMap[key] = newBill(o);
      addOrderToBill(tableMap[key], o);
    });

    return Object.values(tableMap)
      .filter((b) => b.orders.some((o) => o.status === 'served'))
      .map(finishBill)
      .sort((a, b) => new Date(b.orders[0].created_at) - new Date(a.orders[0].created_at));
  }, [orders]);

  const billsCount = tableBills.length + takeawayPickups.length;

  const [historyDateRange, setHistoryDateRange] = useState('today');

  // History: paid orders for the chosen range come from the server (the live
  // list only holds what's open or finished today); live payments merge in
  const [historyServer, setHistoryServer] = useState([]);
  // Also loaded once on arrival, so the History tab's count is today's paid
  // orders, not just what the live feed still holds (it drops orders untouched
  // for 18 hours, so in the evening it showed 2 when the day had 8)
  const historyLoaded = useRef(false);
  useEffect(() => {
    if (activeTab !== TABS.HISTORY && historyLoaded.current) return;
    historyLoaded.current = true;
    const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
    const since = {
      today: dayStart,
      yesterday: new Date(dayStart.getTime() - 86400000),
      '7d': new Date(Date.now() - 7 * 86400000),
      '30d': new Date(Date.now() - 30 * 86400000),
    }[historyDateRange];
    getOrders({ status: 'paid', limit: 1000, ...(since && { since: since.toISOString() }) })
      .then(({ data }) => setHistoryServer(data.orders || []))
      .catch(() => toast.error('Could not load order history — check your connection'));
  }, [activeTab, historyDateRange]);

  const paidOrders = useMemo(() => {
    const byId = new Map(historyServer.map((o) => [o.id, o]));
    orders.forEach((o) => { if (o.status === 'paid') byId.set(o.id, { ...byId.get(o.id), ...o }); });
    return [...byId.values()].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  }, [orders, historyServer]);

  const historyFilteredCount = useMemo(() => {
    if (historyDateRange === 'all') return paidOrders.length;
    const todayStart     = new Date(); todayStart.setHours(0, 0, 0, 0);
    const yesterdayStart = new Date(); yesterdayStart.setHours(0, 0, 0, 0); yesterdayStart.setDate(yesterdayStart.getDate() - 1);
    return paidOrders.filter((o) => {
      const t = new Date(o.created_at).getTime();
      if (historyDateRange === 'today')     return t >= todayStart.getTime();
      if (historyDateRange === 'yesterday') return t >= yesterdayStart.getTime() && t < todayStart.getTime();
      if (historyDateRange === '7d')        return t >= Date.now() - 7  * 86400000;
      if (historyDateRange === '30d')       return t >= Date.now() - 30 * 86400000;
      return true;
    }).length;
  }, [paidOrders, historyDateRange]);

  const statusCounts = useMemo(() => {
    const counts = {};
    orders.filter(isOrdersTabVisible).forEach((o) => { counts[o.status] = (counts[o.status] || 0) + 1; });
    return counts;
  }, [orders]);

  // Push active (non-paid, non-cancelled) order count to sidebar badge
  useEffect(() => {
    const activeCount = orders.filter((o) => !['paid', 'cancelled'].includes(o.status)).length;
    setBadge('/owner/orders', activeCount);
  }, [orders, setBadge]);

  if (loading) return <LoadingSpinner />;

  return (
    <div className="max-w-4xl space-y-5 pb-32">
      <OfflineBanner show={showOffline && !waiting} onRetry={loadOrders} offlineBilling />
      <OfflineSyncBar cafeId={cafe?.id} waiting={waiting} offline={showOffline || syncStuck || navigator.onLine === false} onRetry={runSync} />
      <PhoneAlertPrompt />
      <SavingPill saving={saving} retrying={retrying} />
      <PageHint
        storageKey="dv_hint_orders"
        title="Orders — manage every order from receipt to payment"
        items={[
          { icon: ClipboardList, text: 'Orders tab: live incoming orders. Advance each order: Accept → Preparing → Ready → Served → Bill. Dine-in and delivery go through all steps; takeaway skips Served.' },
          { icon: CreditCard, text: 'Prepaid orders (paid online) show a badge and a "Mark Complete" button — no billing modal needed.' },
          { icon: Receipt, text: 'Bills tab: collect cash or card payment. Multiple rounds for the same dine-in table are merged into one bill automatically.' },
          { icon: UtensilsCrossed, text: 'Tables tab: tap a free table to start its order; tap a busy table to add items or settle the whole table. The tab you use stays open next time.' },
          { icon: Clock, text: 'History tab: all paid orders. Filter by date range, search by order number, and reprint any receipt.' },
          { icon: MessageCircle, text: 'Chat button on each card lets you message the customer in real time (e.g. "Your order is almost ready!").' },
        ]}
        tip="Keep this page open on your counter device. New orders appear in real time with a sound alert."
      />

      <div className="flex items-center justify-between flex-wrap gap-3">
        <h1 className="text-2xl font-bold text-gray-900">Orders</h1>
        <div className="flex items-center gap-2">
          <button onClick={() => setPad({})} className="btn-primary text-sm min-h-[44px]"><Plus className="w-4 h-4 inline-block align-[-3px] mr-1" aria-hidden="true" />New order</button>
          <button onClick={loadOrders} aria-label="Refresh" className="btn-secondary text-sm min-h-[44px] inline-flex items-center gap-1.5"><RefreshCw className="w-4 h-4" aria-hidden="true" /><span className="hidden sm:inline">Refresh</span></button>
        </div>
      </div>

      <FloorTools />

      {/* Tabs */}
      <div className="flex gap-1 border-b border-gray-200 overflow-x-auto">
        {[
          { key: TABS.TABLES,  label: 'Tables',  count: 0 },
          { key: TABS.ORDERS,  label: 'Orders',  count: orders.filter(isOrdersTabVisible).length },
          { key: TABS.BILLS,   label: 'Bills',   count: billsCount },
          { key: TABS.HISTORY, label: 'History', count: historyFilteredCount },
        ].map(({ key, label, count }) => (
          <button
            key={key}
            onClick={() => setActiveTab(key)}
            className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${
              activeTab === key
                ? 'border-brand-500 text-brand-700'
                : 'border-transparent text-gray-500 hover:text-gray-700'
            }`}
          >
            {label}
            {count > 0 && (
              <span className={`ml-1.5 text-xs px-1.5 py-0.5 rounded-full ${
                activeTab === key ? 'bg-brand-100 text-brand-700' : 'bg-gray-100 text-gray-500'
              }`}>
                {count}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* ── Orders Tab ── */}
      {/* Table requests and "paid by UPI" claims: on Bills too — the cashier lives there */}
      {activeTab !== TABS.HISTORY && <div className="mb-4 empty:hidden"><ServiceRequestsPanel /></div>}

      {activeTab === TABS.ORDERS && (
        <div className="space-y-4">
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="Search by customer name or table number..."
          />

          {/* Status filter pills */}
          <div className="flex gap-2 flex-wrap">
            {['', 'pending', 'confirmed', 'preparing', 'ready'].map((s) => (
              <button
                key={s}
                onClick={() => setStatusFilter(s)}
                className={`px-3 py-1.5 rounded-full text-sm font-medium transition-colors ${
                  statusFilter === s
                    ? 'bg-brand-500 text-white'
                    : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                }`}
              >
                {s === '' ? 'All' : STATUS_CONFIG[s].label}
                {s !== '' && (
                  <span className="ml-1 text-xs">({statusCounts[s] || 0})</span>
                )}
              </button>
            ))}
          </div>

          {(search || statusFilter) && (
            <p className="text-xs text-gray-400">
              {filteredOrders.length} result{filteredOrders.length !== 1 ? 's' : ''}
              {search && ` for "${search}"`}
              {statusFilter && ` · ${STATUS_CONFIG[statusFilter].label}`}
            </p>
          )}

          {filteredOrders.length === 0 ? (
            <div className="card text-center py-16 text-gray-400">
              <div className="w-14 h-14 rounded-full bg-brand-50 text-brand-600 flex items-center justify-center mx-auto mb-3"><ClipboardList className="w-7 h-7" /></div>
              <p>
                No active orders
                {search && ` matching "${search}"`}
                {statusFilter && ` with status "${STATUS_CONFIG[statusFilter].label}"`}.
              </p>
              {(search || statusFilter) && (
                <button
                  onClick={() => { setSearch(''); setStatusFilter(''); }}
                  className="mt-3 text-sm text-brand-600 hover:underline"
                >
                  Clear filters
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
              {filteredOrders.map((order) => (
                <OrderCard
                  key={order.id}
                  order={order}
                  onAddItems={(o) => setPad({ addTo: o })}
                  onCashRefund={handleCashRefund}
                  addedToToken={order.added_to_order_id && ordersById.get(order.added_to_order_id)
                    ? fmtToken(ordersById.get(order.added_to_order_id).daily_order_number, order.order_type) : null}
                  onStatusUpdate={handleStatusUpdate}
                  onKitchenModeToggle={handleKitchenModeToggle}
                  onItemStatusUpdate={handleItemStatusUpdate}
                  onCancelClick={(o) => setCancelTarget(o)}
                  onChatClick={async (o) => {
                    const newChatId = chatOrderId === o.id ? null : o.id;
                    setChatOrderId(newChatId);
                    setUnreadChats((prev) => ({ ...prev, [o.id]: 0 }));
                    if (newChatId && !chatLoading[o.id]) {
                      setChatLoading((prev) => ({ ...prev, [o.id]: true }));
                      try {
                        const { data } = await getOwnerMessages(o.id);
                        setChatMessages((prev) => {
                          const all = [...(data.messages || []), ...(prev[o.id] || [])];
                          const merged = [...new Map(all.map((m) => [m.id, m])).values()];
                          merged.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
                          return { ...prev, [o.id]: merged };
                        });
                      } catch { } finally {
                        setChatLoading((prev) => ({ ...prev, [o.id]: false }));
                      }
                    }
                  }}
                  onOpenBilling={openOrderBilling}
                  onOpenDetail={() => setDetailOrderId(order.id)}
                  chatOpen={chatOrderId === order.id}
                  chatUnread={unreadChats[order.id] || 0}
                  chatMessages={chatMessages[order.id] || []}
                  chatMessagesLoading={chatLoading[order.id] || false}
                  onOrderUpdated={(updated) => setOrders((prev) => prev.map((o) => o.id === updated.id ? { ...o, ...updated } : o))}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {/* ── Bills Tab ── */}
      {activeTab === TABS.BILLS && (
        <BillsView
          takeawayPickups={takeawayPickups}
          tableBills={tableBills}
          onStatusUpdate={handleStatusUpdate}
          onPayment={handlePayment}
          onOpenBilling={(bill, onConfirm) => setBillingModal({ bill, onConfirm })}
          onRemind={async (tableNumber) => {
            try {
              await remindBill(tableNumber);
              toast.success(`Reminder sent to table ${tableNumber}`);
            } catch {
              toast.error('Could not send reminder');
            }
          }}
        />
      )}

      {/* ── Tables Tab: dine-in, table first ── */}
      {activeTab === TABS.TABLES && (
        <TableFloor
          orders={orders}
          paidInFull={paidInFull}
          owed={owed}
          onStart={(table) => setPad({ table })}
          onAddItems={(o) => setPad({ addTo: o })}
          onSettle={(list) => {
            const bill = billFromOrders(list);
            setBillingModal({
              bill,
              onConfirm: async (cashReceived, paymentMode, splits) => {
                try {
                  await payBillOrders(bill, handlePayment, cashReceived, paymentMode, splits);
                  toast.success(`${tableName(bill.table_number)} — payment collected!`);
                } catch (err) {
                  if (err?.message && err.message !== 'Order not updated') toast.error(err.message);
                  throw err;
                }
              },
            });
          }}
        />
      )}

      {/* ── History Tab ── */}
      {activeTab === TABS.HISTORY && (
        <HistoryView orders={paidOrders} dateRange={historyDateRange} onDateRangeChange={setHistoryDateRange} />
      )}

      {/* ── Order Detail Modal ── */}
      {detailOrderId && (() => {
        const detailOrder = orders.find(o => o.id === detailOrderId);
        return detailOrder ? (
          <OrderDetailModal
            order={detailOrder}
            cafe={cafe}
            onClose={() => setDetailOrderId(null)}
            onStatusUpdate={handleStatusUpdate}
            onOpenBilling={openOrderBilling}
            onCancelClick={(o) => { setDetailOrderId(null); setCancelTarget(o); }}
          />
        ) : null;
      })()}

      {/* ── Billing Modal (shared: Bills tab + OrderCard print) ── */}
      {billingBill && (
        <BillingModal
          bill={billingBill}
          onConfirm={billingModal.onConfirm}
          onClose={() => setBillingModal(null)}
        />
      )}

      {/* ── Order pad: new counter order / add items ── */}
      {pad && (
        <OrderPad
          addTo={pad.addTo || null}
          table={pad.table || null}
          onClose={() => setPad(null)}
          onPlaced={(order, { pay, offline }) => {
            placedAtRef.current = Date.now();
            setPad(null);
            applyOrder(order);
            if (pay) openOrderBilling(order);
            // The kitchen screen can't see it until it syncs: print the KOT
            else if (offline) printFullKot(offlineKot(order), cafe?.name, order);
          }}
        />
      )}

      {/* ── Cancel Reason Modal ── */}
      {cancelTarget && (
        <CancelReasonModal
          order={cancelTarget}
          onConfirm={async (reason, foodMade) => {
            try {
              await handleStatusUpdate(cancelTarget.id, 'cancelled', null, reason, null, null, null, foodMade);
              setCancelTarget(null);
            } catch { /* not cancelled — the sheet stays open */ }
          }}
          onClose={() => setCancelTarget(null)}
        />
      )}
    </div>
  );
}

// ─── Order Card (Grid Item) ───────────────────────────────────────────────

const DELIVERY_STATUS_STEPS = [
  { key: 'pending',          label: 'Pending',         icon: Clock },
  { key: 'assigned',         label: 'Rider Assigned',  icon: Motorbike },
  { key: 'picked_up',        label: 'Picked Up',       icon: Package },
  { key: 'out_for_delivery', label: 'On the Way',      icon: Rocket },
  { key: 'delivered',        label: 'Delivered',       icon: CircleCheck },
];

const DELIVERY_NEXT_STATUS = {
  assigned: 'picked_up', picked_up: 'out_for_delivery', out_for_delivery: 'delivered',
};

const PLATFORM_LABELS = { dunzo: 'Dunzo', porter: 'Porter', shadowfax: 'Shadowfax', wefast: 'Wefast' };

// One fetch shared by every delivery card on the page (was 2 requests per
// card, again on every tab switch); refreshed after a minute
const sharedCache = new Map();
function sharedFetch(key, load) {
  const hit = sharedCache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.promise;
  const promise = load().catch((err) => { sharedCache.delete(key); throw err; });
  sharedCache.set(key, { at: Date.now(), promise });
  return promise;
}

function DeliveryPanel({ order, cafeDeliveryMode, onOrderUpdated }) {
  const { cafe } = useAuth();
  const [riders, setRiders]           = useState([]);
  const [platforms, setPlatforms]     = useState([]);
  const [loading, setLoading]         = useState(false);
  const [showAssign, setShowAssign]   = useState(false);
  const [selectedRider, setSelectedRider] = useState('');
  const [manualName, setManualName]   = useState('');
  const [manualPhone, setManualPhone] = useState('');
  const [dropCode, setDropCode]       = useState('');

  useEffect(() => {
    if (['self', 'both', 'dineverse'].includes(cafeDeliveryMode)) {
      sharedFetch('riders', () => getRiders().then(r => r.data.riders.filter(x => x.is_active))).then(setRiders).catch(() => {});
    }
    if (['third_party', 'both'].includes(cafeDeliveryMode)) {
      sharedFetch('platforms', () => getDeliveryPlatforms().then(r => r.data.platforms.filter(x => x.is_active && x.has_api_key))).then(setPlatforms).catch(() => {});
    }
  }, [cafeDeliveryMode]);

  const currentStep = DELIVERY_STATUS_STEPS.findIndex(s => s.key === order.delivery_status);
  const nextSelfStatus = DELIVERY_NEXT_STATUS[order.delivery_status];
  // A failed delivery can go to another rider (or the same one again)
  const canAssign = !order.delivery_status || ['pending', 'failed'].includes(order.delivery_status);
  const isSelfManaged = order.delivery_partner === 'self' || (!order.delivery_partner && ['self', 'both'].includes(cafeDeliveryMode));
  // DineVerse riders: the café waits while DineVerse finds a rider; if none
  // comes within 8 minutes it may deliver this one itself
  const dvWaiting = !!order.dv_delivery && !order.driver_name && order.delivery_status === 'pending';
  const [, tick] = useState(0);
  useEffect(() => {
    if (!dvWaiting) return undefined;
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, [dvWaiting]);
  const dvWaitMins = dvWaiting ? Math.max(0, Math.floor((Date.now() - new Date(order.advance_paid_at || order.created_at)) / 60000)) : 0;
  const dvLate = dvWaiting && (order.dv_no_rider || dvWaitMins >= 8);
  const ownRidersHere = ['self', 'both'].includes(cafeDeliveryMode) || (order.dv_delivery && dvLate);

  const handleAssign = async () => {
    const riderId    = selectedRider && selectedRider !== '__manual' ? selectedRider : null;
    const riderName  = riderId ? null : manualName.trim();
    const riderPhone = riderId ? null : manualPhone.trim();
    if (!riderId && !riderName) return toast.error('Enter rider name');
    setLoading(true);
    try {
      const { data } = await assignRider(order.id, { rider_id: riderId, rider_name: riderName, rider_phone: riderPhone });
      onOrderUpdated(data.order);
      setShowAssign(false);
      toast.success(`Rider assigned`);
    } catch (err) { toast.error(err?.response?.data?.message || 'Failed to assign rider'); }
    finally { setLoading(false); }
  };

  const handleStatusAdvance = async () => {
    if (!nextSelfStatus) return;
    setLoading(true);
    try {
      const { data } = await updateSelfDeliveryStatus(order.id, nextSelfStatus,
        nextSelfStatus === 'delivered' ? { delivery_code: dropCode.trim() } : {});
      onOrderUpdated(data.order);
      setDropCode('');
    } catch (err) { toast.error(err?.response?.data?.message || 'Failed'); }
    finally { setLoading(false); }
  };

  const handleDispatch = async (platform) => {
    setLoading(true);
    try {
      const { data } = await dispatchToPartner(order.id, platform);
      onOrderUpdated(data.order);
      toast.success(`Dispatched to ${PLATFORM_LABELS[platform] || platform}`);
    } catch (err) { toast.error(err?.response?.data?.message || 'Dispatch failed'); }
    finally { setLoading(false); }
  };

  return (
    <div className="border-t border-gray-100 px-3 pt-3 pb-3 space-y-3">
      {/* Delivery address */}
      {order.delivery_address && (
        <p className="text-xs text-gray-500 flex items-start gap-1">
          <MapPin className="w-3.5 h-3.5 flex-shrink-0 mt-px" />
          <span>{[order.delivery_address, order.delivery_address2, order.delivery_city].filter(Boolean).join(', ')}</span>
        </p>
      )}

      {/* Status timeline */}
      {order.delivery_status && (
        <div className="flex items-center gap-1 overflow-x-auto pb-1">
          {DELIVERY_STATUS_STEPS.filter(s => s.key !== 'failed').map((step, idx) => {
            const done    = idx <= currentStep;
            const active  = idx === currentStep;
            return (
              <div key={step.key} className="flex items-center gap-1 flex-shrink-0">
                <div className={`flex items-center gap-1 px-2 py-1 rounded-full text-[10px] font-semibold ${
                  active ? 'bg-brand-500 text-white' : done ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-400'
                }`}>
                  <step.icon className="w-3 h-3" /><span className="hidden sm:inline">{step.label}</span>
                </div>
                {idx < DELIVERY_STATUS_STEPS.length - 2 && (
                  <span className={`text-[10px] ${done ? 'text-green-400' : 'text-gray-300'}`}>›</span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Rider info */}
      {order.driver_name && (
        <div className="flex items-center gap-2 text-xs text-gray-600 bg-gray-50 rounded-lg px-3 py-2">
          <Motorbike className="w-4 h-4 flex-shrink-0 text-gray-500" />
          <span className="font-medium">{order.driver_name}</span>
          {order.driver_phone && <a href={`tel:${order.driver_phone}`} className="text-brand-500 underline">{order.driver_phone}</a>}
        </div>
      )}

      {dvWaiting && (
        <div className={`flex items-start gap-2 rounded-xl px-3 py-2.5 text-xs ${dvLate ? 'bg-amber-50 border border-amber-200 text-amber-800' : 'bg-blue-50 border border-blue-100 text-blue-800'}`} data-testid="dv-waiting">
          <Motorbike className="w-4 h-4 flex-shrink-0 mt-px" />
          <p className="leading-relaxed flex-1">
            {dvLate
              ? `No DineVerse rider has taken this yet (${dvWaitMins} min). We are still looking. You can deliver it with your own staff below, or call the customer.`
              : `Finding a DineVerse rider near you… The rider's name shows here when someone accepts.`}
          </p>
        </div>
      )}

      {/* ── No-fulfillment warning ── */}
      {canAssign && !order.dv_delivery && (() => {
        const wantsOwnRiders  = ['self', 'both'].includes(cafeDeliveryMode);
        const wantsPlatforms  = ['third_party', 'both'].includes(cafeDeliveryMode);
        const hasRiders       = riders.length > 0;
        const hasPlatforms    = platforms.length > 0;
        const noWayToFulfill  = (wantsOwnRiders && !hasRiders) && (wantsPlatforms ? !hasPlatforms : true);

        if (!noWayToFulfill) return null;

        let hint = '';
        if (cafeDeliveryMode === 'self')        hint = 'No active riders in your pool. Add riders in Settings → Delivery so you can assign someone to this order.';
        else if (cafeDeliveryMode === 'third_party') hint = 'No courier platforms are configured with an API key. Go to Settings → Delivery to add one.';
        else hint = 'No riders or courier platforms available. Go to Settings → Delivery to add riders or configure a courier.';

        return (
          <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2.5 text-xs text-amber-800">
            <TriangleExclamationPoint className="w-4 h-4 flex-shrink-0 mt-px text-amber-600" />
            <p className="leading-relaxed flex-1">{hint}</p>
          </div>
        );
      })()}

      {/* Actions */}
      <div className="space-y-2">
        {/* Self-managed: assign rider */}
        {canAssign && (ownRidersHere || order.delivery_status === 'failed')
          && (!order.delivery_partner || order.delivery_status === 'failed')
          && (!order.dv_delivery || dvLate || order.delivery_status === 'failed') && (
          <>
            {!showAssign ? (
              <button onClick={() => setShowAssign(true)}
                className="w-full py-2 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5">
                <Motorbike className="w-3.5 h-3.5" />Assign Rider
              </button>
            ) : (
              <div className="space-y-2 border border-gray-200 rounded-xl p-3">
                <p className="text-xs font-semibold text-gray-700">Assign rider</p>
                {riders.length > 0 ? (
                  <select className="input text-sm" value={selectedRider}
                    onChange={(e) => setSelectedRider(e.target.value)}>
                    <option value="">Select from pool…</option>
                    {riders.map(r => <option key={r.id} value={r.id}>{r.name}{r.phone ? ` · ${r.phone}` : ''}</option>)}
                    <option value="__manual">Enter manually…</option>
                  </select>
                ) : (
                  <p className="text-xs text-amber-700 bg-amber-50 border border-amber-100 rounded-lg px-2.5 py-2">
                    No riders in your pool yet — enter a name manually below or add riders in Settings → Delivery.
                  </p>
                )}
                {(!riders.length || selectedRider === '__manual') && (
                  <div className="flex gap-2">
                    <input type="text" placeholder="Rider name" value={manualName}
                      onChange={e => setManualName(e.target.value)} className="input flex-1 text-sm" />
                    <input type="tel" placeholder="Phone" value={manualPhone}
                      onChange={e => setManualPhone(e.target.value)} className="input w-28 text-sm" />
                  </div>
                )}
                <div className="flex gap-2">
                  <button onClick={() => setShowAssign(false)} className="flex-1 py-1.5 rounded-lg border border-gray-200 text-gray-500 text-xs">Cancel</button>
                  <button onClick={handleAssign} disabled={loading}
                    className="flex-1 py-1.5 rounded-lg bg-brand-500 text-white text-xs font-semibold disabled:opacity-60">
                    {loading ? '…' : 'Assign'}
                  </button>
                </div>
              </div>
            )}
          </>
        )}

        {/* Self-managed: advance status */}
        {isSelfManaged && nextSelfStatus === 'delivered' && (
          <label className="block">
            <span className="text-xs text-gray-500">Delivery code from the customer's screen</span>
            <input
              value={dropCode}
              onChange={(e) => setDropCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
              inputMode="numeric" autoComplete="off" maxLength={4} placeholder="4-digit code"
              aria-label="Delivery code"
              className="input mt-1 text-center tracking-[0.4em] font-semibold"
            />
          </label>
        )}
        {isSelfManaged && nextSelfStatus && (
          <button onClick={handleStatusAdvance}
            disabled={loading || (nextSelfStatus === 'delivered' && dropCode.length !== 4)}
            className="w-full py-2 rounded-xl bg-green-600 hover:bg-green-700 text-white text-xs font-semibold transition-colors disabled:opacity-60 inline-flex items-center justify-center gap-1.5">
            {loading ? '…' : (() => {
              const step = DELIVERY_STATUS_STEPS.find(s => s.key === nextSelfStatus);
              const StepIcon = step?.icon;
              return <>{StepIcon && <StepIcon className="w-3.5 h-3.5" />}{`Mark ${step?.label}`}</>;
            })()}
          </button>
        )}

        {/* Third-party dispatch */}
        {canAssign && ['third_party', 'both'].includes(cafeDeliveryMode) && platforms.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {platforms.map(p => (
              <button key={p.id} onClick={() => handleDispatch(p.platform)} disabled={loading}
                className="flex-1 py-1.5 px-3 rounded-xl border border-orange-200 text-orange-600 bg-orange-50 hover:bg-orange-100 text-xs font-semibold transition-colors disabled:opacity-60 whitespace-nowrap inline-flex items-center justify-center gap-1.5">
                <Package className="w-3.5 h-3.5" />Request {PLATFORM_LABELS[p.platform] || p.platform}
              </button>
            ))}
          </div>
        )}

        {/* Driver tracking link */}
        {order.delivery_token && (
          <button
            onClick={() => {
              const url = appUrl('rider', `/driver/${order.id}/${order.delivery_token}`);
              navigator.clipboard.writeText(url).then(() => toast.success('Driver link copied!'), () => toast.error('Copy failed'));
            }}
            className="w-full py-1.5 rounded-xl border border-gray-200 text-gray-500 text-xs font-medium hover:bg-gray-50 transition-colors inline-flex items-center justify-center gap-1.5"
          >
            <Copy className="w-3.5 h-3.5" />Copy Driver Tracking Link
          </button>
        )}
      </div>

      {/* Map */}
      {cafe?.latitude && order.delivery_lat && (
        <div className="rounded-xl overflow-hidden">
          <DeliveryMap
            cafeLat={parseFloat(cafe.latitude)} cafeLng={parseFloat(cafe.longitude)} cafeLabel={cafe.name || 'Restaurant'}
            customerLat={parseFloat(order.delivery_lat)} customerLng={parseFloat(order.delivery_lng)}
            deliveryAddress={order.delivery_address}
            driverLat={order.driver_lat ? parseFloat(order.driver_lat) : undefined}
            driverLng={order.driver_lng ? parseFloat(order.driver_lng) : undefined}
            height="220px"
          />
        </div>
      )}
    </div>
  );
}

function OrderCard({ order, onStatusUpdate, onKitchenModeToggle, onItemStatusUpdate, onCancelClick, onChatClick, onOpenBilling, onOpenDetail, onAddItems, onCashRefund, addedToToken, chatOpen, chatUnread, chatMessages, chatMessagesLoading, onOrderUpdated }) {
  const { cafe } = useAuth();
  const c = (n) => fmtCurrency(n, cafe?.currency);
  const [advancing, setAdvancing] = useState(false);
  const [kotPrinting, setKotPrinting] = useState(false);
  const statusCfg = STATUS_CONFIG[order.status] || {};
  const nextStatus = getNextStatus(order.status, order.order_type);
  const rawActionLabel = getActionLabel(order.status, order.order_type);
  const isPaid = paidInFull(order);
  const refund = refundOwed(order);
  const actionLabel = isPaid && (nextStatus === 'paid' || order.status === 'served')
    ? 'Mark Complete'
    : rawActionLabel;
  const ActionIcon = actionLabel === 'Mark Complete' ? Check : actionLabel === 'Collect Payment' ? Banknote : null;
  const isIndividual = order.kitchen_mode === 'individual';
  const canRush = ['pending', 'confirmed', 'preparing', 'ready'].includes(order.status);
  const [rushing, setRushing] = useState(false);
  const toggleRush = async (e) => {
    e.stopPropagation();
    if (rushing) return;
    const want = !order.rush_at;
    setRushing(true);
    try {
      const { data } = await setOrderRush(order.id, want);
      onOrderUpdated?.(data.order);
      if (want) toast.success('Kitchen will see this as RUSH');
    } catch (err) {
      toast.error(getApiError(err));
    } finally {
      setRushing(false);
    }
  };

  const handleAdvance = async () => {
    if (!nextStatus || advancing) return;
    // Unpaid → the billing sheet takes the payment (never "paid" with no money)
    if (nextStatus === 'paid' && !isPaid) { onOpenBilling(order); return; }
    setAdvancing(true);
    try { await onStatusUpdate(order.id, nextStatus); }
    catch { }
    finally { setAdvancing(false); }
  };

  const handleKotPrint = async () => {
    setKotPrinting(true);
    try {
      const { data } = await generateOrderKot(order.id);
      printFullKot(data.kot, cafe?.name, order);
    } catch { toast.error('Could not generate KOT'); }
    finally { setKotPrinting(false); }
  };

  const borderColor = {
    pending:   'border-l-yellow-400',
    confirmed: 'border-l-blue-400',
    preparing: 'border-l-orange-400',
    ready:     'border-l-teal-400',
    served:    'border-l-green-400',
  }[order.status] || 'border-l-gray-300';

  // Individual mode: kitchen/waiter handle intermediate states; only show
  // advance button at the bookends — 'pending' (accept) and 'served' (collect payment).
  const showNextBtn = nextStatus && (!isIndividual || ['pending', 'served'].includes(order.status));

  return (
    <div className={`bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden border-l-4 ${borderColor} flex flex-col`}>
      {/* Card header — click to open detail modal */}
      <div className="px-4 pt-4 pb-3 cursor-pointer hover:bg-gray-50 transition-colors" onClick={onOpenDetail}>
        <div className="flex items-center justify-between mb-2">
          <span className="font-bold text-gray-900 text-sm">{fmtToken(order.daily_order_number, order.order_type)}</span>
          <div className="flex items-center gap-1.5">
            {canRush && (
              <button type="button" onClick={toggleRush} disabled={rushing} aria-pressed={!!order.rush_at}
                aria-label={order.rush_at ? 'Remove rush' : 'Mark rush'}
                className={`inline-flex items-center gap-1 min-h-[36px] px-2.5 -my-1 rounded-lg text-[11px] font-black tracking-wide border ${
                  order.rush_at ? 'bg-red-600 text-white border-red-600' : 'bg-white text-gray-400 border-gray-200 hover:text-red-600 hover:border-red-200'}`}
                title={order.rush_at ? 'Rush — tap to remove' : 'Tap to mark this order as rush for the kitchen'}>
                <Zap className="w-3 h-3" fill={order.rush_at ? 'currentColor' : 'none'} />{order.rush_at ? 'RUSH' : 'Rush'}
              </button>
            )}
            {isIndividual && (
              <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-purple-100 text-purple-700 uppercase tracking-wide">KOT</span>
            )}
            <span className={`badge text-xs ${statusCfg.color}`}>{statusCfg.label}</span>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <p className="font-semibold text-gray-800 text-sm leading-tight">{order.customer_name}</p>
          {isPaid && order.status !== 'paid' && order.status !== 'cancelled' && (
            <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 whitespace-nowrap">
              <Check className="w-3 h-3" strokeWidth={3} />Paid{order.payment_mode ? ` · ${PAYMENT_MODE_SHORT[order.payment_mode] || order.payment_mode}` : ''}
            </span>
          )}
          {order.added_to_order_id && (
            <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 whitespace-nowrap">
              <Plus className="w-3 h-3" strokeWidth={3} />Added{addedToToken ? ` to ${addedToToken}` : ''}
            </span>
          )}
          {order.reservation_id && (
            <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 whitespace-nowrap"><Bookmark className="w-3 h-3" />Reserved</span>
          )}
        </div>
        <p className="text-xs text-gray-400 mt-0.5 flex items-center gap-1">
          {order.order_type === 'takeaway'
            ? <><ShoppingBag className="w-3.5 h-3.5 flex-shrink-0" />Takeaway</>
            : order.order_type === 'delivery'
              ? <><Motorbike className="w-3.5 h-3.5 flex-shrink-0" />Delivery</>
              : <><UtensilsCrossed className="w-3.5 h-3.5 flex-shrink-0" />{order.table_number}</>}{' · '}{fmtTime(order.created_at)}
        </p>
        <div className="mt-1.5 empty:hidden"><KitchenBadges order={order} compact hideRush={canRush} /></div>
        <MoneyFlags order={order} currency={cafe?.currency} />
        {refund > 0.004 && (
          <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-red-50 border border-red-200 px-2.5 py-1.5" role="alert">
            <span className="text-xs font-bold text-red-700">↩ Refund {fmtCurrency(refund, cafe?.currency)} to the customer</span>
            <button type="button" onClick={() => onCashRefund?.(order)} className="min-h-[36px] px-2.5 rounded-lg bg-red-600 text-white text-xs font-bold">Refunded</button>
          </div>
        )}
        {/* Item preview */}
        <div className="mt-2 space-y-0.5">
          {(order.items || []).slice(0, 3).map((item) => (
            <div key={item.id} className="flex justify-between text-xs text-gray-500">
              <span className="truncate mr-2">{item.item_name}{itemDetails(item) ? ` (${itemDetails(item)})` : ''} × {item.quantity}</span>
              <span className="flex-shrink-0">{c(item.subtotal)}</span>
            </div>
          ))}
          {(order.items || []).length > 3 && (
            <p className="text-xs text-gray-400 italic">+{order.items.length - 3} more…</p>
          )}
        </div>
        {/* The customer's note (allergies, "less spicy"): on the card itself,
            not only inside the detail view */}
        {order.notes && (
          <p className="mt-2 rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-xs font-semibold text-amber-900 break-words" data-testid="order-note">
            <StickyNote className="inline-block w-3.5 h-3.5 mr-1 -mt-0.5 align-middle" aria-hidden="true" />Note: {order.notes}
          </p>
        )}
      </div>

      {/* Table confirmation — unverified dine-in orders stay off table bills */}
      {order.order_type !== 'takeaway' && order.order_type !== 'delivery' && !['paid', 'cancelled'].includes(order.status) && (
        <div className="px-4 pb-2 flex items-center justify-between gap-2 flex-wrap">
          <TableStatusBadge order={order} />
          <TableConfirmButton
            order={order}
            className="ml-auto"
            onDone={({ order_ids, table_number }) => order_ids.forEach((id) =>
              onOrderUpdated({ id, table_number, table_verified: true }))}
          />
        </div>
      )}

      {/* Per-item status rows — individual mode */}
      {isIndividual && (
        <div className="px-4 pb-2">
          <div className="space-y-1">
            {(order.items || []).map((item) => (
              <ItemKotRow
                key={item.id}
                item={item}
                cafe={cafe}
                orderToken={fmtToken(order.daily_order_number, order.order_type)}
                tableNumber={order.table_number}
                orderType={order.order_type}
                onStatusUpdate={(status) => onItemStatusUpdate(order.id, item.id, status)}
              />
            ))}
          </div>
        </div>
      )}

      {/* Kitchen mode toggle */}
      {!['paid', 'cancelled', 'served'].includes(order.status) && (
        <div className="px-4 pb-2 flex items-center justify-between gap-2">
          <span className="text-[10px] text-gray-400 font-medium uppercase tracking-wide shrink-0">Kitchen</span>
          <div className="flex rounded-lg border border-gray-200 overflow-hidden text-xs font-medium">
            <button onClick={() => onKitchenModeToggle(order.id, 'combined')} className={`min-h-[32px] px-3 transition-colors ${!isIndividual ? 'bg-gray-700 text-white' : 'bg-white text-gray-500 hover:bg-gray-50'}`}>Combined</button>
            <button onClick={() => onKitchenModeToggle(order.id, 'individual')} className={`min-h-[32px] px-3 transition-colors ${isIndividual ? 'bg-purple-600 text-white' : 'bg-white text-gray-500 hover:bg-gray-50'}`}>Individual</button>
          </div>
        </div>
      )}

      {/* Total row */}
      <div className="px-4 py-2.5 border-t border-gray-50 flex items-center justify-between">
        {order.comp_type ? (
          <span className="font-bold text-violet-700 text-sm inline-flex items-center gap-1" title={order.comp_note || undefined}>
            <Gift className="w-4 h-4" aria-hidden="true" />{order.comp_type === 'staff' ? 'Staff meal' : 'On the house'} · free
          </span>
        ) : <span className="font-bold text-gray-900 text-sm">{c(order.final_amount || order.total_amount)}</span>}
        <span className="text-xs text-gray-400 cursor-pointer hover:text-brand-500" onClick={onOpenDetail}>View details <ChevronRight className="inline-block w-4 h-4 align-[-3px]" aria-hidden="true" /></span>
      </div>

      {/* Action buttons */}
      <div className="px-3 pb-3 pt-1 flex gap-1.5 mt-auto flex-wrap">
        {showNextBtn && (
          <button onClick={handleAdvance} disabled={advancing} className="basis-full min-h-[44px] px-3 py-2.5 rounded-xl bg-brand-500 hover:bg-brand-600 active:bg-brand-700 disabled:opacity-60 text-white text-sm font-bold transition-colors inline-flex items-center justify-center gap-1.5">
            {advancing ? '…' : <>{ActionIcon && <ActionIcon className="w-4 h-4" />}{actionLabel}</>}
          </button>
        )}
        <button onClick={handleKotPrint} disabled={kotPrinting} className="flex-1 justify-center whitespace-nowrap min-h-[40px] px-2.5 py-1.5 rounded-xl border border-gray-200 text-gray-600 text-xs font-medium hover:bg-gray-50 transition-colors flex items-center gap-1" title="Print KOT">
          <ClipboardList className="w-3.5 h-3.5" /><span>KOT</span>
        </button>
        {order.status === 'paid' || isPaid ? (
          <span className="px-2.5 py-1.5 rounded-xl border border-green-200 text-green-600 text-xs font-medium flex-shrink-0 flex items-center gap-1"><Check className="w-3.5 h-3.5" strokeWidth={3} />{order.comp_type ? 'Free' : 'Paid'}</span>
        ) : order.status !== 'cancelled' && (
          <button onClick={() => onOpenBilling(order)} className="flex-1 justify-center whitespace-nowrap min-h-[40px] px-2.5 py-1.5 rounded-xl border border-gray-200 text-gray-600 text-xs font-medium hover:bg-gray-50 active:bg-gray-100 transition-colors flex items-center gap-1">
            <Banknote className="w-3.5 h-3.5" /><span>Bill / Pay</span>
          </button>
        )}
        {!['cancelled', 'paid'].includes(order.status) && order.order_type !== 'delivery' && onAddItems && (
          <button onClick={() => onAddItems(order)} className="flex-1 justify-center whitespace-nowrap min-h-[40px] px-2.5 py-1.5 rounded-xl border border-gray-200 text-gray-700 text-xs font-semibold hover:bg-gray-50 transition-colors flex items-center gap-1">
            <Plus className="w-4 h-4 inline-block align-[-3px] mr-1" aria-hidden="true" /><span>Add items</span>
          </button>
        )}
        <button onClick={() => onChatClick(order)} className={`relative flex-1 justify-center whitespace-nowrap min-h-[40px] px-2.5 py-1.5 rounded-xl border text-xs font-medium transition-colors flex items-center gap-1 ${chatOpen ? 'bg-blue-50 border-blue-300 text-blue-600' : 'border-gray-200 text-gray-600 hover:bg-gray-50'}`}>
          <MessageCircle className="w-3.5 h-3.5" /><span>Chat</span>
          {chatUnread > 0 && <span className="absolute -top-1 -right-1 bg-red-500 text-white text-[9px] font-bold w-4 h-4 rounded-full flex items-center justify-center">{chatUnread}</span>}
        </button>
        {['pending', 'confirmed', 'preparing'].includes(order.status) && (
          <button onClick={() => onCancelClick(order)} aria-label="Cancel order" className="min-h-[40px] min-w-[40px] justify-center px-2.5 py-1.5 rounded-xl border border-red-200 text-red-500 text-xs font-medium hover:bg-red-50 transition-colors flex-shrink-0 flex items-center gap-1">
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Delivery panel */}
      {order.order_type === 'delivery' && (
        <DeliveryPanel
          order={order}
          cafeDeliveryMode={cafe?.delivery_mode || 'self'}
          onOrderUpdated={onOrderUpdated}
        />
      )}

      {/* Inline chat panel */}
      {chatOpen && (
        <OwnerChatPanel order={order} messages={chatMessages} loading={chatMessagesLoading} />
      )}
    </div>
  );
}

// ─── Per-Item KOT Row (Individual Kitchen Mode) ───────────────────────────

function ItemKotRow({ item, cafe, orderToken, tableNumber, orderType, onStatusUpdate }) {
  const [loading, setLoading] = useState(false);

  const handleUpdate = async (status) => {
    setLoading(true);
    try { await onStatusUpdate(status); }
    finally { setLoading(false); }
  };

  const statusStyle = {
    pending:   'bg-gray-100 text-gray-500',
    preparing: 'bg-orange-100 text-orange-700',
    ready:     'bg-teal-100 text-teal-700',
    served:    'bg-green-100 text-green-700',
  }[item.item_status] || 'bg-gray-100 text-gray-400';

  const statusLabel = { pending: 'Pending', preparing: 'Cooking', ready: 'Ready', served: 'Served' };
  const isServed = item.item_status === 'served';

  return (
    <div className={`flex items-center gap-1.5 py-1 px-2 rounded-lg ${isServed ? 'opacity-40' : 'bg-gray-50'}`}>
      <span className={`shrink-0 text-[9px] font-bold px-1.5 py-0.5 rounded-full ${statusStyle}`}>
        {statusLabel[item.item_status] || item.item_status}
      </span>
      <span className={`flex-1 text-xs min-w-0 truncate ${isServed ? 'line-through text-gray-400' : 'text-gray-700 font-medium'}`}>
        {item.item_name} × {item.quantity}
        {itemDetails(item) && <span className="block text-[11px] font-normal text-gray-400">{itemDetails(item)}</span>}
      </span>
      {item.item_status === 'pending' && (
        <button
          disabled={loading}
          onClick={() => handleUpdate('preparing')}
          className="shrink-0 text-[10px] px-2 py-0.5 rounded-md bg-orange-50 text-orange-600 hover:bg-orange-100 font-semibold transition-colors disabled:opacity-50"
        >
          Start
        </button>
      )}
      {item.item_status === 'preparing' && (
        <button
          disabled={loading}
          onClick={() => handleUpdate('ready')}
          className="shrink-0 text-[10px] px-2 py-0.5 rounded-md bg-teal-50 text-teal-600 hover:bg-teal-100 font-semibold transition-colors disabled:opacity-50"
        >
          Ready
        </button>
      )}
      {(item.item_status === 'preparing' || item.item_status === 'ready') && (
        <button
          onClick={() => printKot({ cafe, item, orderToken, tableNumber, orderType })}
          className="shrink-0 text-[10px] px-1.5 py-0.5 rounded-md bg-gray-100 text-gray-500 hover:bg-gray-200 transition-colors"
          title="Print KOT for this item"
        >
          <Printer className="w-3 h-3" />
        </button>
      )}
      {item.item_status === 'ready' && (
        <button
          disabled={loading}
          onClick={() => handleUpdate('served')}
          className="shrink-0 text-[10px] px-2 py-0.5 rounded-md bg-green-50 text-green-600 hover:bg-green-100 font-semibold transition-colors disabled:opacity-50"
        >
          Served
        </button>
      )}
      {isServed && (
        <Check className="shrink-0 w-3.5 h-3.5 text-green-500" strokeWidth={3} />
      )}
    </div>
  );
}

// ─── Bills View (Takeaway Pickup + Table Bills) ────────────────────────────

function BillsView({ takeawayPickups, tableBills, onStatusUpdate, onPayment, onOpenBilling, onRemind }) {
  const { cafe: _bv } = useAuth();
  const c = (n) => fmtCurrency(n, _bv?.currency);
  const [expandedTable, setExpandedTable] = useState(null);
  const [search, setSearch] = useState('');
  const [collecting, setCollecting] = useState(null); // orderId or tableNumber being paid
  const [reminding, setReminding] = useState(null);

  // Pays every order on the bill. Throws if any order wasn't marked paid, so
  // the billing sheet stays open and says so instead of "Payment Collected!"
  const handleCollect = async (bill, cashReceived, paymentMode = null, splits = null) => {
    const key = bill.isTakeaway ? bill.orders[0].id : bill.table_number;
    setCollecting(key);
    try {
      await payBillOrders(bill, onPayment, cashReceived, paymentMode, splits);
      toast.success(
        bill.isTakeaway
          ? `${fmtToken(bill.orders[0].daily_order_number, 'takeaway')} — payment collected!`
          : `${tableName(bill.table_number)} — payment collected!`
      );
    } catch (err) {
      if (err?.message && err.message !== 'Order not updated') toast.error(err.message);
      throw err;
    } finally {
      setCollecting(null);
    }
  };

  const openTakeawayBilling = (order) => {
    const taxAmt = parseFloat(order.tax_amount) || 0;
    const total  = parseFloat(order.total_amount) || 0;
    const bill = {
      isTakeaway: true,
      customerName: order.customer_name,
      orderNumber: order.daily_order_number,
      table_number: 'Takeaway',
      // food pre-tax (see openOrderBilling for explanation)
      subtotal:        Math.max(0, total - taxAmt),
      taxAmount:       taxAmt,
      taxRate:         parseFloat(order.tax_rate) || 0,
      discountAmount:  parseFloat(order.discount_amount) || 0,
      tipAmount:       parseFloat(order.tip_amount) || 0,
      deliveryFee:     parseFloat(order.delivery_fee) || 0,
      platformFee:     parseFloat(order.platform_fee) || 0,
      platformFeeRate: parseFloat(order.platform_fee_rate) || 0,
      total:           parseFloat(order.final_amount || order.total_amount) || 0,
      aggregatedItems: (order.items || []).filter((i) => i.item_status !== 'cancelled').map((i) => ({
        name: itemDisplayName(i), qty: i.quantity, total: parseFloat(i.subtotal),
      })),
      orders: [order],
    };
    onOpenBilling(bill, (cashReceived, paymentMode, splits) => handleCollect(bill, cashReceived, paymentMode, splits));
  };

  const q = search.trim().toLowerCase();

  const filteredTakeaway = useMemo(() => {
    if (!q) return takeawayPickups;
    return takeawayPickups.filter((o) => {
      const token = String(o.daily_order_number || '');
      return (
        token.includes(q) ||
        o.customer_name.toLowerCase().includes(q) ||
        o.table_number.toLowerCase().includes(q)
      );
    });
  }, [takeawayPickups, q]); // eslint-disable-line react-hooks/exhaustive-deps

  const filteredTables = useMemo(() => {
    if (!q) return tableBills;
    return tableBills.filter((b) => {
      const tokenMatch = b.orders.some((o) =>
        String(o.daily_order_number || '').includes(q)
      );
      return (
        tokenMatch ||
        b.table_number.toLowerCase().includes(q) ||
        b.customer_name.toLowerCase().includes(q)
      );
    });
  }, [tableBills, q]); // eslint-disable-line react-hooks/exhaustive-deps

  if (takeawayPickups.length === 0 && tableBills.length === 0) {
    return (
      <div className="card text-center py-16 text-gray-400">
        <div className="w-14 h-14 rounded-full bg-brand-50 text-brand-600 flex items-center justify-center mx-auto mb-3"><Receipt className="w-7 h-7" /></div>
        <p>No active bills right now.</p>
        <p className="text-xs mt-1">
          Takeaway orders ready for pickup and dine-in served orders appear here.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Combined search */}
      <SearchInput
        value={search}
        onChange={setSearch}
        placeholder="Search by token #, customer or table..."
      />

      {/* ── Takeaway Pickup section ── */}
      {takeawayPickups.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide flex items-center gap-1.5">
              <ShoppingBag className="w-4 h-4" />Takeaway Pickup
            </h2>
            <span className="text-xs bg-teal-100 text-teal-700 font-semibold px-2 py-0.5 rounded-full">
              {filteredTakeaway.length}
            </span>
          </div>

          {filteredTakeaway.length === 0 ? (
            <div className="card text-center py-8 text-gray-400">
              <p>No takeaway orders match "{search}".</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
              {filteredTakeaway.map((order) => {
                const token = order.daily_order_number;
                return (
                  <div key={order.id} className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden border-l-4 border-l-teal-400 flex flex-col">
                    <div className="px-4 pt-4 pb-3 flex-1">
                      <div className="flex items-center justify-between mb-2">
                        <span className="font-bold text-gray-900 text-sm">{fmtToken(token, 'takeaway')}</span>
                        <span className="badge bg-teal-100 text-teal-700 text-xs">Ready for Pickup</span>
                      </div>
                      <p className="font-semibold text-gray-800 text-sm leading-tight">{order.customer_name}</p>
                      <p className="text-xs text-gray-400 mt-0.5 flex items-center gap-1"><ShoppingBag className="w-3.5 h-3.5 flex-shrink-0" />Takeaway · {fmtTime(order.created_at)}</p>
                      <div className="mt-2 space-y-0.5">
                        {order.items?.map((item) => (
                          <div key={item.id} className="flex justify-between text-xs text-gray-600">
                            <span className="truncate mr-2">{item.item_name}{itemDetails(item) ? ` (${itemDetails(item)})` : ''} × {item.quantity}</span>
                            <span className="flex-shrink-0">{c(item.subtotal)}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                    <div className="px-4 py-3 border-t border-gray-50 flex items-center justify-between">
                      <span className="font-bold text-gray-900 text-sm">{c(order.final_amount || order.total_amount)}</span>
                    </div>
                    <div className="px-3 pb-3 pt-0">
                      <button
                        onClick={() => openTakeawayBilling(order)}
                        disabled={collecting === order.id}
                        className="w-full py-2.5 rounded-xl bg-green-500 hover:bg-green-600 disabled:opacity-60 text-white font-bold text-sm transition-colors inline-flex items-center justify-center gap-1.5"
                      >
                        {collecting === order.id ? 'Processing…' : <><Banknote className="w-4 h-4" />Collect Payment</>}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ── Table Bills section ── */}
      {tableBills.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide flex items-center gap-1.5">
              <UtensilsCrossed className="w-4 h-4" />Table Bills
            </h2>
            <span className="text-xs bg-green-100 text-green-700 font-semibold px-2 py-0.5 rounded-full">
              {filteredTables.length}
            </span>
          </div>

          {filteredTables.length === 0 ? (
            <div className="card text-center py-8 text-gray-400">
              <p>No tables match "{search}".</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
              {filteredTables.map((bill) => {
                const allServed = bill.orders.every((o) => o.status === 'served');
                const hasActive = bill.orders.some((o) =>
                  ['pending', 'confirmed', 'preparing', 'ready'].includes(o.status)
                );
                const servedTotal = bill.orders
                  .filter((o) => o.status === 'served')
                  .reduce((s, o) => s + parseFloat(o.final_amount || o.total_amount), 0);
                const isExpanded = expandedTable === bill.table_number;

                return (
                  <div key={bill.table_number} className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden border-l-4 border-l-green-400 flex flex-col">
                    {/* Summary row */}
                    <div
                      className="flex items-center justify-between px-4 pt-4 pb-3 cursor-pointer hover:bg-gray-50 transition-colors"
                      onClick={() => setExpandedTable(isExpanded ? null : bill.table_number)}
                    >
                      <div className="flex items-center gap-3">
                        <div title={tableName(bill.table_number)} className="min-w-[44px] max-w-[110px] h-11 px-2 rounded-xl bg-brand-100 text-brand-700 flex items-center justify-center font-bold text-sm flex-shrink-0 whitespace-nowrap truncate">
                          {String(bill.table_number).replace(/^Table\s+/i, '')}
                        </div>
                        <div>
                          <p className="text-sm font-semibold text-gray-800">{bill.customer_name}</p>
                          <p className="text-xs text-gray-400">
                            {bill.orders.length} order{bill.orders.length !== 1 ? 's' : ''}
                            {bill.orders.length > 1 && (
                              <span className="ml-1 text-orange-500 font-medium">· multiple rounds</span>
                            )}
                          </p>
                        </div>
                      </div>
                      <div className="text-right">
                        <p className="font-bold text-gray-900">{c(bill.total)}</p>
                        <p className={`text-xs font-medium ${
                          allServed ? 'text-green-600' : hasActive ? 'text-orange-500' : 'text-gray-400'
                        }`}>
                          {allServed ? <span className="inline-flex items-center gap-0.5"><Check className="w-3 h-3" strokeWidth={3} />Ready to bill</span> : hasActive ? `Served ${c(servedTotal)}` : 'Partial'}
                        </p>
                      </div>
                    </div>

                    <div className="px-4 pb-3 border-t border-gray-50 flex items-center justify-between pt-2">
                      <span className="text-xs text-gray-400 inline-flex items-center gap-1">{isExpanded ? 'Hide details' : 'Show details'}<ChevronDown className={`w-3.5 h-3.5 transition-transform ${isExpanded ? 'rotate-180' : ''}`} aria-hidden="true" /></span>
                      <div className="flex items-center gap-2">
                        {allServed && onRemind && (
                          <button
                            onClick={async () => {
                              setReminding(bill.table_number);
                              await onRemind(bill.table_number);
                              setReminding(null);
                            }}
                            disabled={reminding === bill.table_number}
                            className="min-h-[44px] px-3 rounded-xl bg-amber-100 hover:bg-amber-200 disabled:opacity-60 text-amber-700 font-semibold text-sm transition-colors inline-flex items-center justify-center gap-1.5"
                          >
                            {reminding === bill.table_number ? 'Sending…' : <><Bell className="w-4 h-4" />Remind</>}
                          </button>
                        )}
                        {allServed && (
                          <button
                            onClick={() => onOpenBilling(bill, (cashReceived, paymentMode, splits) => handleCollect(bill, cashReceived, paymentMode, splits))}
                            disabled={collecting === bill.table_number}
                            className="min-h-[44px] px-4 rounded-xl bg-green-500 hover:bg-green-600 disabled:opacity-60 text-white font-bold text-sm transition-colors inline-flex items-center justify-center gap-1.5"
                          >
                            {collecting === bill.table_number ? 'Processing…' : <><Banknote className="w-4 h-4" />Collect Payment</>}
                          </button>
                        )}
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="border-t border-gray-100 bg-gray-50 px-4 py-4 space-y-4">
                        {/* Aggregated items */}
                        <div>
                          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">
                            Combined Items
                          </p>
                          <div className="bg-white rounded-xl border border-gray-100 divide-y divide-gray-50">
                            {bill.aggregatedItems.map((item) => (
                              <div key={item.name} className="flex justify-between text-sm text-gray-700 px-3 py-2">
                                <span>{item.name} × {item.qty}</span>
                                <span className="font-medium">{c(item.total)}</span>
                              </div>
                            ))}
                            <div className="flex justify-between font-bold text-gray-900 px-3 py-2.5 bg-gray-50 rounded-b-xl">
                              <span>Total Bill</span>
                              <span>{c(bill.total)}</span>
                            </div>
                          </div>
                        </div>

                        {/* Per-order breakdown */}
                        <div>
                          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">
                            Order Breakdown
                          </p>
                          <div className="space-y-2">
                            {bill.orders.map((order) => {
                              const token = order.daily_order_number;
                              return (
                                <div key={order.id} className="bg-white rounded-xl border border-gray-100 px-3 py-2.5">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="font-semibold text-gray-800 text-sm">{fmtToken(token, order.order_type)}</span>
                                    <span className="text-xs text-gray-400">{fmtTime(order.created_at)}</span>
                                    <span className={`badge text-xs ${STATUS_CONFIG[order.status].color}`}>
                                      {STATUS_CONFIG[order.status].label}
                                    </span>
                                    <span className="font-bold text-gray-900 text-sm">{c(order.final_amount || order.total_amount)}</span>
                                  </div>
                                  {order.items?.length > 0 && (
                                    <div className="mt-1.5 pl-1 space-y-0.5">
                                      {order.items.map((item) => (
                                        <p key={item.id} className="text-xs text-gray-400">
                                          {item.item_name}{itemDetails(item) ? ` (${itemDetails(item)})` : ''} × {item.quantity}
                                        </p>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Billing Modal ────────────────────────────────────────────────────────

const PAYMENT_MODE_SHORT = { cash: 'Cash', upi: 'UPI', card: 'Card', online: 'Online', split: 'Split' };

const PAYMENT_MODES = [
  { value: 'cash',    label: 'Cash',       icon: Banknote },
  { value: 'upi',     label: 'UPI',        icon: Smartphone },
  { value: 'card',    label: 'Card / POS', icon: CreditCard },
];

function BillingModal({ bill, onConfirm, onClose, initialStep = 'collect' }) {
  const { cafe } = useAuth();
  const c = (n) => fmtCurrency(n, cafe?.currency);
  // step: 'collect' → select payment & mark paid  |  'receipt' → print / done
  const [step, setStep]           = useState(initialStep);
  const [confirming, setConfirming] = useState(false);
  const [payError, setPayError] = useState('');
  const [cashInput, setCashInput] = useState('');
  const [paymentMode, setPaymentMode] = useState('cash');
  // saved values carried into receipt step (pre-seeded when viewing history)
  const [paidMode, setPaidMode]   = useState(bill.paidMode || null);
  const [paidCash, setPaidCash]   = useState(null);
  const [paidSplits, setPaidSplits] = useState(bill.paidSplits || null);
  // Split bill: N shares, each with its own amount + payment mode
  const [splitOn, setSplitOn]     = useState(false);
  const [shares, setShares]       = useState([]);
  const equalShares = (n, prev = []) => {
    const paise = Math.round(bill.total * 100);
    const base = Math.floor(paise / n);
    return Array.from({ length: n }, (_, i) => ({
      amount: ((base + (i === n - 1 ? paise - base * n : 0)) / 100).toFixed(2), // remainder on the last share
      mode: prev[i]?.mode || 'cash',
    }));
  };
  const sharesTotal = shares.reduce((s, x) => s + (parseFloat(x.amount) || 0), 0);
  const sharesValid = splitOn && shares.length >= 2 && shares.every((x) => parseFloat(x.amount) > 0)
    && Math.abs(sharesTotal - bill.total) < 0.01;

  const grandTotal  = bill.total;
  // What is still owed (payment can be taken in parts) — the UPI QR asks for this
  const paidSoFar   = (bill.orders || []).reduce((sum, o) => sum + (parseFloat(o.amount_paid) || 0), 0);
  const amountDue   = Math.max(0, Math.round((grandTotal - Math.min(paidSoFar, grandTotal)) * 100) / 100);
  const billNote    = `Bill ${cafe?.bill_prefix || 'INV'}-${String(bill.orders?.[0]?.order_number || bill.orderNumber || 0).padStart(4, '0')}`;
  const cash        = parseFloat(cashInput) || 0;
  const change      = cash - grandTotal;
  const isValid     = cash >= grandTotal;
  const isCash      = paymentMode === 'cash';

  // Paid receipts are counted (a reprint says DUPLICATE COPY); draft bills aren't
  const doPrint = (mode, cashVal, isPaid = true) =>
    (isPaid ? printReceiptCounted : printBill)({ cafe, bill, cashReceived: cashVal, paymentMode: mode, isPaid, splits: mode === 'split' ? (paidSplits || shares) : null });

  const handleMarkPaid = async () => {
    const cashVal = !splitOn && isCash && cashInput ? parseFloat(cashInput) : null;
    const splits = splitOn ? shares.map((x) => ({ amount: parseFloat(x.amount), mode: x.mode })) : null;
    setConfirming(true);
    setPayError('');
    try {
      await onConfirm(cashVal, splitOn ? 'split' : paymentMode, splits);
      setPaidMode(splitOn ? 'split' : paymentMode);
      setPaidCash(cashVal);
      setPaidSplits(splits);
      setStep('receipt');
    } catch (err) {
      // Not saved: stay here, and say so on the sheet itself so nobody
      // walks away thinking the bill is settled
      setPayError(err?.message && err.message !== 'Order not updated'
        ? err.message : 'Payment was not saved. Check the bill and try again.');
    } finally {
      setConfirming(false);
    }
  };

  const isDirty = cashInput !== '' || paymentMode !== 'cash';

  const handleBackdropClick = async (e) => {
    if (e.target !== e.currentTarget) return;
    if (step === 'receipt') { onClose(); return; }
    if (isDirty) {
      if (await askConfirm({ title: 'Close without taking payment?', body: 'What you typed here will be lost.', action: 'Close', cancel: 'Keep going' })) onClose();
    } else {
      onClose();
    }
  };

  const overlay = (children) => (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 px-4 pb-6"
      onClick={handleBackdropClick}
    >
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm sm:max-w-md overflow-hidden max-h-[90vh] overflow-y-auto">
        <div className="h-1 bg-green-500 rounded-t-2xl" />
        {children}
      </div>
    </div>
  );

  // ── Step 2: Receipt ───────────────────────────────────────────
  if (step === 'receipt') {
    const modeLabel = paidMode === 'split' ? 'Split' : PAYMENT_MODES.find((m) => m.value === paidMode)?.label ?? paidMode;
    const gstRate = parseInt(cafe?.gst_rate ?? 5);
    const hasGst = !!(cafe?.gst_number) && gstRate > 0 && bill.taxAmount > 0;
    const hasPlainTax = !hasGst && bill.taxAmount > 0; // tax without a GSTIN: one "Tax" line, same as the bill
    const hasBreakdownReceipt = hasGst || hasPlainTax || bill.discountAmount > 0 || bill.tipAmount > 0 || bill.deliveryFee > 0 || bill.platformFee > 0 || bill.handlingFee > 0;
    return overlay(
      <div className="p-5 space-y-4">
        <div className="text-center py-2">
          <div className="w-14 h-14 rounded-full bg-green-50 text-green-600 flex items-center justify-center mx-auto mb-2"><CircleCheck className="w-7 h-7" /></div>
          <h3 className="font-bold text-gray-900 text-lg">Payment Collected!</h3>
          <p className="text-sm text-gray-500 mt-0.5 flex items-center justify-center gap-1">
            {bill.isTakeaway
              ? <><ShoppingBag className="w-4 h-4 flex-shrink-0" />{bill.customerName}</>
              : bill.table_number === 'Delivery'
                ? <><Motorbike className="w-4 h-4 flex-shrink-0" />{`Delivery · ${bill.customerName}`}</>
                : <><UtensilsCrossed className="w-4 h-4 flex-shrink-0" />{tableName(bill.table_number)}</>}
            {' · '}{modeLabel}
          </p>
          {paidMode === 'split' && Array.isArray(paidSplits) && (
            <ul className="mt-2 text-xs text-gray-600 space-y-0.5">
              {paidSplits.map((x, i) => (
                <li key={i}>Share {i + 1}: {c(x.amount)} · {({ cash: 'Cash', upi: 'UPI', card: 'Card' })[x.mode] || x.mode}</li>
              ))}
            </ul>
          )}
        </div>

        {/* Charge breakdown */}
        <div className="bg-gray-50 rounded-xl px-4 py-3 space-y-1.5 text-sm">
          {hasBreakdownReceipt && bill.subtotal > 0 && (
            <div className="flex justify-between text-gray-500 text-xs">
              <span>Subtotal</span><span>{c(bill.subtotal)}</span>
            </div>
          )}
          {hasGst && (
            <>
              <div className="flex justify-between text-gray-500 text-xs">
                <span>CGST @ {gstRate / 2}%</span><span>{c(bill.taxAmount / 2)}</span>
              </div>
              <div className="flex justify-between text-gray-500 text-xs">
                <span>SGST @ {gstRate / 2}%</span><span>{c(bill.taxAmount / 2)}</span>
              </div>
            </>
          )}
          {hasPlainTax && (
            <div className="flex justify-between text-gray-500 text-xs">
              <span>Tax{bill.taxRate > 0 ? ` (${bill.taxRate}%)` : ''}</span><span>{c(bill.taxAmount)}</span>
            </div>
          )}
          {bill.discountAmount > 0 && (
            <div className="flex justify-between text-green-600 text-xs">
              <span>Discount</span><span>− {c(bill.discountAmount)}</span>
            </div>
          )}
          {bill.tipAmount > 0 && (
            <div className="flex justify-between text-gray-500 text-xs">
              <span>Tip (customer)</span><span>{c(bill.tipAmount)}</span>
            </div>
          )}
          {bill.deliveryFee > 0 && (
            <div className="flex justify-between text-gray-500 text-xs">
              <span>Delivery fee</span><span>{c(bill.deliveryFee)}</span>
            </div>
          )}
          {bill.feeWaived > 0 && (
            <div className="flex justify-between text-gray-500 text-xs">
              <span>First DineVerse delivery free</span><span>−{c(bill.feeWaived)}</span>
            </div>
          )}
          {bill.handlingFee > 0 && (
            <div className="flex justify-between text-gray-500 text-xs">
              <span>Handling charge</span><span>{c(bill.handlingFee)}</span>
            </div>
          )}
          {bill.platformFee > 0 && (
            <div className="flex justify-between text-gray-500 text-xs">
              <span>{feeLabel(bill.platformFeeRate, bill.dv)}</span><span>{c(bill.platformFee)}</span>
            </div>
          )}
          <div className={`flex justify-between font-bold text-gray-900 ${hasBreakdownReceipt ? 'pt-1.5 border-t border-gray-200' : ''}`}>
            <span>Total Paid</span><span>{c(bill.total)}</span>
          </div>
        </div>

        <div className="flex flex-col gap-2 pt-1">
          <button
            onClick={() => { doPrint(paidMode, paidCash); onClose(); }}
            className="w-full py-3 rounded-xl bg-blue-500 hover:bg-blue-600 text-white font-bold text-sm transition-colors inline-flex items-center justify-center gap-1.5"
          >
            <Printer className="w-4 h-4" />Print Bill &amp; Done
          </button>
          <button onClick={onClose} className="btn-secondary w-full py-3">
            Done (Skip Print)
          </button>
        </div>
      </div>
    );
  }

  // ── Step 1: Collect ───────────────────────────────────────────
  const hasBreakdown = (bill.taxAmount > 0) || (bill.discountAmount > 0) || (bill.tipAmount > 0) || (bill.deliveryFee > 0) || (bill.platformFee > 0);

  return overlay(
    <div className="p-5 space-y-4">
      <div>
        <h3 className="font-bold text-gray-900 text-lg">Collect Payment</h3>
        <p className="text-sm text-gray-500 mt-0.5 flex items-center gap-1">
          {bill.isTakeaway
            ? <><ShoppingBag className="w-4 h-4 flex-shrink-0" />{`${bill.customerName} — ${fmtToken(bill.orderNumber, 'takeaway')}`}</>
            : bill.table_number === 'Delivery'
              ? <><Motorbike className="w-4 h-4 flex-shrink-0" />{`Delivery · ${bill.customerName}`}</>
              : <><UtensilsCrossed className="w-4 h-4 flex-shrink-0" />{tableName(bill.table_number)}</>}
        </p>
      </div>

      {/* Item list + price breakdown */}
      <div className="bg-gray-50 rounded-xl px-4 py-3 space-y-1 text-sm">
        {bill.aggregatedItems.map((item) => (
          <div key={item.name} className="flex justify-between text-gray-600">
            <span>{item.name} × {item.qty}</span>
            <span>{c(item.total)}</span>
          </div>
        ))}

        {hasBreakdown && (
          <>
            <div className="border-t border-gray-200 pt-2 mt-1 space-y-1">
              <div className="flex justify-between text-gray-500 text-xs">
                <span>Subtotal</span>
                <span>{c(bill.subtotal)}</span>
              </div>
              {bill.taxAmount > 0 && (
                <div className="flex justify-between text-gray-500 text-xs">
                  <span>Tax{bill.taxRate > 0 ? ` (${bill.taxRate}%)` : ''}</span>
                  <span>{c(bill.taxAmount)}</span>
                </div>
              )}
              {bill.discountAmount > 0 && (
                <div className="flex justify-between text-green-600 text-xs">
                  <span>Discount</span>
                  <span>− {c(bill.discountAmount)}</span>
                </div>
              )}
              {bill.tipAmount > 0 && (
                <div className="flex justify-between text-gray-500 text-xs">
                  <span>Tip (customer)</span>
                  <span>{c(bill.tipAmount)}</span>
                </div>
              )}
              {bill.deliveryFee > 0 && (
                <div className="flex justify-between text-gray-500 text-xs">
                  <span>Delivery fee</span>
                  <span>{c(bill.deliveryFee)}</span>
                </div>
              )}
              {bill.feeWaived > 0 && (
                <div className="flex justify-between text-gray-500 text-xs">
                  <span>First DineVerse delivery free</span>
                  <span>−{c(bill.feeWaived)}</span>
                </div>
              )}
              {bill.handlingFee > 0 && (
                <div className="flex justify-between text-gray-500 text-xs">
                  <span>Handling charge</span>
                  <span>{c(bill.handlingFee)}</span>
                </div>
              )}
              {bill.platformFee > 0 && (
                <div className="flex justify-between text-gray-500 text-xs">
                  <span>{feeLabel(bill.platformFeeRate, bill.dv)}</span>
                  <span>{c(bill.platformFee)}</span>
                </div>
              )}
            </div>
          </>
        )}

        <div className={`${hasBreakdown ? '' : 'border-t border-gray-200 pt-2'} flex justify-between font-bold text-gray-900`}>
          <span>Total</span>
          <span>{c(grandTotal)}</span>
        </div>
      </div>

      {/* Split bill */}
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-gray-700">Split between friends</span>
        <button type="button"
          onClick={() => { setSplitOn((on) => !on); if (!splitOn) setShares(equalShares(2)); }}
          className={`inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 rounded-xl text-sm font-bold border ${splitOn ? 'bg-brand-500 text-white border-brand-500' : 'bg-white text-gray-600 border-gray-300'}`}>
          {splitOn ? 'On' : <><Divide className="w-4 h-4" />Split bill</>}
        </button>
      </div>
      {splitOn && (
        <div className="rounded-xl border border-gray-200 p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-sm text-gray-600">People</span>
            <div className="flex items-center gap-2">
              <button type="button" aria-label="Fewer people" disabled={shares.length <= 2}
                onClick={() => setShares((s) => equalShares(s.length - 1, s))}
                className="w-10 h-10 rounded-full bg-gray-100 text-lg font-bold disabled:opacity-40">−</button>
              <span className="w-6 text-center font-bold tabular-nums">{shares.length}</span>
              <button type="button" aria-label="More people" disabled={shares.length >= 20}
                onClick={() => setShares((s) => equalShares(s.length + 1, s))}
                className="w-10 h-10 rounded-full bg-gray-100 text-lg font-bold disabled:opacity-40">+</button>
            </div>
          </div>
          {shares.map((x, i) => (
            <div key={i} className="flex items-center gap-2">
              <span className="w-6 text-xs text-gray-400 tabular-nums">#{i + 1}</span>
              <input type="number" min="0" step="0.01" aria-label={`Share ${i + 1} amount`}
                className="input flex-1 min-w-0" value={x.amount}
                onChange={(e) => setShares((s) => s.map((y, j) => (j === i ? { ...y, amount: e.target.value } : y)))} />
              <select aria-label={`Share ${i + 1} payment mode`} className="input w-28"
                value={x.mode}
                onChange={(e) => setShares((s) => s.map((y, j) => (j === i ? { ...y, mode: e.target.value } : y)))}>
                <option value="cash">Cash</option>
                <option value="upi">UPI</option>
                <option value="card">Card</option>
              </select>
            </div>
          ))}
          <p className={`text-xs flex items-center justify-end gap-1 ${sharesValid ? 'text-green-600' : 'text-red-600'}`}>
            {sharesValid ? <>{`Shares add up to ${c(bill.total)}`}<Check className="w-3.5 h-3.5" strokeWidth={3} /></> : `Shares total ${c(sharesTotal)} — must equal ${c(bill.total)}`}
          </p>
        </div>
      )}

      {/* Payment mode selector */}
      {!splitOn && (<>
      <div>
        <label className="label">Payment Mode</label>
        <div className="flex gap-2">
          {PAYMENT_MODES.map((m) => (
            <button
              key={m.value}
              type="button"
              onClick={() => { setPaymentMode(m.value); if (m.value !== 'cash') setCashInput(''); }}
              className={`flex-1 inline-flex items-center justify-center gap-1.5 py-2 rounded-xl text-sm font-medium border transition-colors ${
                paymentMode === m.value
                  ? 'bg-brand-500 text-white border-brand-500'
                  : 'bg-white text-gray-600 border-gray-300 hover:border-brand-400'
              }`}
            >
              <m.icon className="w-4 h-4 flex-shrink-0" />{m.label}
            </button>
          ))}
        </div>
      </div>

      {/* Cash received */}
      {isCash && (
        <div>
          <label className="label" htmlFor="cash-received">Cash Received</label>
          <input
            id="cash-received"
            type="number"
            min={grandTotal}
            step="0.50"
            placeholder={`Min ${c(grandTotal)}`}
            className="input text-lg font-semibold"
            value={cashInput}
            onChange={(e) => setCashInput(e.target.value)}
            autoFocus
          />
          {/* Common notes handed over: exact, then the next round amounts */}
          {/* One row that always fits (wrapping pushed notes out of view on tablets) */}
          <div className="grid grid-cols-5 gap-1.5 mt-2" role="group" aria-label="Quick cash amounts">
            {quickCash(grandTotal).slice(0, 5).map((v, i) => (
              <button key={v} type="button" onClick={() => setCashInput(String(v))}
                aria-label={i === 0 ? `Exact ${c(v)}` : c(v).replace(/\.00$/, '')}
                className={`min-h-[44px] px-1 rounded-xl border text-sm font-semibold touch-manipulation truncate ${
                  parseFloat(cashInput) === v ? 'bg-brand-500 border-brand-500 text-white' : 'border-gray-300 text-gray-700 bg-white'}`}>
                {i === 0 ? 'Exact' : c(v).replace(/\.00$/, '')}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Change display */}
      {isCash && cashInput && (
        <div className={`rounded-xl px-4 py-3 text-center ${
          isValid ? 'bg-green-50 border border-green-200' : 'bg-red-50 border border-red-200'
        }`}>
          {isValid ? (
            <>
              <p className="text-xs text-green-600 font-medium">Return to Customer</p>
              <p className="text-3xl font-bold text-green-700 mt-0.5">{c(change)}</p>
            </>
          ) : (
            <p className="text-sm text-red-600 font-medium">Short by {c(grandTotal - cash)}</p>
          )}
        </div>
      )}

      </>)}

      {/* UPI: a QR for the exact amount the customer can scan off this screen */}
      {!splitOn && paymentMode === 'upi' && (
        <UpiPayQR cafe={cafe} amount={amountDue} note={billNote} />
      )}
      {splitOn && shares.some((x) => x.mode === 'upi') && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {shares.map((x, i) => (x.mode === 'upi' && parseFloat(x.amount) > 0 ? (
            <UpiPayQR key={i} compact cafe={cafe} amount={parseFloat(x.amount)} note={`${billNote} share ${i + 1}`} label={`Share ${i + 1}:`} />
          ) : null))}
        </div>
      )}

      <div className="sticky bottom-0 -mx-5 -mb-5 px-5 pb-5 pt-3 bg-white border-t border-gray-100 flex flex-col gap-2">
        {bill.canCollect === false && (
          <p className="text-xs text-center text-amber-700 bg-amber-50 rounded-lg px-3 py-2">
            Payment can be taken once the order is Ready or Served — you can print a draft bill now.
          </p>
        )}
        {/* Change to hand back, pinned next to the button: the box above
            scrolls out of view on phones */}
        {!splitOn && isCash && cashInput && (
          <p className={`text-center text-sm font-bold rounded-lg px-3 py-1.5 ${isValid ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-700'}`} data-testid="change-pinned">
            {isValid ? `Return ${c(change)} to the customer` : `Short by ${c(grandTotal - cash)}`}
          </p>
        )}
        {payError && (
          <p role="alert" data-testid="pay-error" className="text-center text-sm font-bold rounded-lg px-3 py-2 bg-red-50 text-red-700 border border-red-200">
            {payError}
          </p>
        )}
        {bill.canCollect !== false && <button
          onClick={handleMarkPaid}
          disabled={confirming || (splitOn ? !sharesValid : (isCash && cashInput !== '' && !isValid))}
          className="w-full py-3 rounded-xl bg-green-500 hover:bg-green-600 disabled:opacity-50 text-white font-bold text-sm transition-colors"
        >
          {confirming ? 'Processing…' : isCash && cashInput ? 'Confirm & Mark Paid' : 'Mark Paid'}
        </button>}
        <button
          onClick={() => doPrint(paymentMode, isCash && cashInput ? parseFloat(cashInput) : null, false)}
          className="w-full py-3 rounded-xl bg-blue-500 hover:bg-blue-600 text-white font-bold text-sm transition-colors inline-flex items-center justify-center gap-1.5"
        >
          <Printer className="w-4 h-4" />Print Draft Bill
        </button>
        <button onClick={onClose} className="btn-secondary w-full py-3">
          Cancel
        </button>
      </div>
    </div>
  );
}

// ─── Cancel Reason Modal ───────────────────────────────────────
function CancelReasonModal({ order, onConfirm, onClose }) {
  const [reason, setReason] = useState('');
  // Once the café has accepted, the kitchen may have cooked it: ask, so raw
  // stock is only put back for food that was never made
  const ask = order.status !== 'pending';
  const [foodMade, setFoodMade] = useState(undefined);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center px-4 bg-black/50">
      <div role="dialog" aria-modal="true" aria-label="Cancel order" className="bg-white rounded-2xl shadow-2xl w-full max-w-sm overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
          <div>
            <h3 className="font-bold text-gray-900">Cancel Order</h3>
            <p className="text-xs text-gray-400 mt-0.5">
              {fmtToken(order.daily_order_number, order.order_type)} · {order.customer_name}
            </p>
          </div>
          <button onClick={onClose} aria-label="Close" className="text-gray-400 hover:text-gray-600 p-1 -m-1"><X className="w-5 h-5" /></button>
        </div>
        <div className="px-5 py-4 space-y-3">
          <p className="text-sm text-gray-600 font-medium">Select a reason (required):</p>
          <div className="flex flex-wrap gap-2">
            {QUICK_REASONS.map((r) => (
              <button
                key={r}
                onClick={() => setReason(r)}
                className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${
                  reason === r
                    ? 'bg-red-500 text-white border-red-500'
                    : 'bg-white text-gray-700 border-gray-300 hover:border-red-300 hover:text-red-600'
                }`}
              >
                {r}
              </button>
            ))}
          </div>
          <textarea
            className="input resize-none text-sm"
            rows={2}
            placeholder="Or type a custom reason…"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          {ask && (
            <div>
              <p className="text-sm text-gray-800 font-semibold mb-2">Was the food already made?</p>
              <div className="grid grid-cols-2 gap-2" role="group" aria-label="Was the food already made?">
                {[[true, 'Yes, made'], [false, 'No, not made']].map(([v, label]) => (
                  <button key={label} type="button" onClick={() => setFoodMade(v)} aria-pressed={foodMade === v}
                    className={`py-2.5 rounded-xl border text-sm font-semibold ${foodMade === v ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-300'}`}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="flex gap-2 pt-1">
            <button
              onClick={() => onConfirm(reason.trim(), ask ? foodMade : null)}
              disabled={!reason.trim() || (ask && foodMade === undefined)}
              className="flex-1 py-2.5 rounded-xl bg-red-500 hover:bg-red-600 disabled:opacity-40 text-white text-sm font-bold transition-colors"
            >
              Cancel Order
            </button>
            <button
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl border border-gray-200 text-gray-500 text-sm hover:bg-gray-50 transition-colors"
            >
              Keep Order
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Owner Chat Panel (inline on OrderCard) ────────────────────
// messages and loading are lifted to OrdersPage level.
// The page-level socket handler updates chatMessages state, which flows down here.
// No socket subscription or HTTP fetch needed in this component.
function OwnerChatPanel({ order, messages, loading }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const bottomRef = useRef(null);
  const hasScrolledRef = useRef(false);

  useEffect(() => {
    if (!bottomRef.current) return;
    // First render: jump instantly so the panel opens already at the bottom
    // Subsequent new messages: smooth scroll
    bottomRef.current.scrollIntoView({ behavior: hasScrolledRef.current ? 'smooth' : 'instant' });
    hasScrolledRef.current = true;
  }, [messages]);

  const handleSend = async () => {
    const msg = text.trim();
    if (!msg || sending) return;
    setSending(true);
    try {
      await postOwnerMessage(order.id, msg);
      setText('');
      // Message appears via socket → page-level handler → chatMessages state update
    } catch { toast.error('Could not send message'); }
    finally { setSending(false); }
  };

  return (
    <div className="border-t border-gray-100 bg-gray-50">
      <div className="px-3 py-1.5 flex items-center gap-2 border-b border-gray-100">
        <span className="text-xs font-semibold text-gray-500 flex items-center gap-1.5"><MessageCircle className="w-3.5 h-3.5" />Customer Chat</span>
      </div>
      <div className="px-3 py-2 space-y-1.5 max-h-40 overflow-y-auto">
        {loading && <p className="text-xs text-gray-400">Loading…</p>}
        {!loading && messages.length === 0 && (
          <p className="text-xs text-gray-400 text-center py-2">No messages yet.</p>
        )}
        {messages.map((m) => (
          <div key={m.id} className={`flex ${m.sender_type === 'owner' ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[80%] px-2.5 py-1.5 rounded-xl text-xs leading-snug ${
              m.sender_type === 'owner'
                ? 'bg-brand-500 text-white rounded-br-none'
                : 'bg-white border border-gray-200 text-gray-800 rounded-bl-none'
            }`}>
              {m.sender_type === 'customer' && (
                <span className="block text-[10px] font-semibold text-gray-400 mb-0.5">Customer</span>
              )}
              {m.message}
            </div>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>
      <div className="px-3 pb-3 pt-1 flex gap-2">
        <input
          className="flex-1 input text-xs py-1.5"
          placeholder="Reply to customer…"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && handleSend()}
        />
        <button
          onClick={handleSend}
          disabled={!text.trim() || sending}
          className="px-3 py-1.5 rounded-xl bg-brand-500 hover:bg-brand-600 disabled:opacity-40 text-white text-xs font-bold transition-colors"
        >
          Send
        </button>
      </div>
    </div>
  );
}

// ─── History View ─────────────────────────────────────────────────────────

const HISTORY_DATE_PRESETS = [
  { key: 'today',     label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: '7d',        label: 'Last 7 days' },
  { key: '30d',       label: 'Last 30 days' },
  { key: 'all',       label: 'All time' },
];

const HISTORY_PAGE_SIZE = 50;

function HistoryView({ orders, dateRange, onDateRangeChange }) {
  const { cafe } = useAuth();
  const c = (n) => fmtCurrency(n, cafe?.currency);
  const [search, setSearch] = useState('');
  const [visibleCount, setVisibleCount] = useState(HISTORY_PAGE_SIZE);
  const [receiptBill, setReceiptBill] = useState(null);
  const setDateRange = onDateRangeChange;

  const openReceipt = (order) => {
    const taxAmt = parseFloat(order.tax_amount) || 0;
    const total  = parseFloat(order.total_amount) || 0;
    setReceiptBill({
      isTakeaway:     order.order_type === 'takeaway',
      customerName:   order.customer_name,
      orderNumber:    order.daily_order_number,
      table_number:   order.table_number,
      subtotal:        Math.max(0, total - taxAmt),
      taxAmount:       taxAmt,
      taxRate:         parseFloat(order.tax_rate) || 0,
      discountAmount:  parseFloat(order.discount_amount) || 0,
      tipAmount:       parseFloat(order.tip_amount) || 0,
      deliveryFee:     parseFloat(order.delivery_fee) || 0,
      platformFee:     parseFloat(order.platform_fee) || 0,
      platformFeeRate: parseFloat(order.platform_fee_rate) || 0,
      total:           parseFloat(order.final_amount || order.total_amount) || 0,
      paidMode:        order.payment_mode || 'cash',
      paidSplits:      order.payment_splits || null,
      aggregatedItems: (order.items || []).map((i) => ({
        name: itemDisplayName(i), qty: i.quantity, total: parseFloat(i.subtotal),
      })),
      orders: [order],
    });
  };

  useEffect(() => { setVisibleCount(HISTORY_PAGE_SIZE); }, [dateRange, search]);

  const dateFiltered = useMemo(() => {
    if (dateRange === 'all') return orders;
    const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
    const yStart = new Date(); yStart.setHours(0, 0, 0, 0); yStart.setDate(yStart.getDate() - 1);
    return orders.filter((o) => {
      const t = new Date(o.created_at).getTime();
      if (dateRange === 'today')     return t >= todayStart.getTime();
      if (dateRange === 'yesterday') return t >= yStart.getTime() && t < todayStart.getTime();
      if (dateRange === '7d')        return t >= Date.now() - 7  * 86400000;
      if (dateRange === '30d')       return t >= Date.now() - 30 * 86400000;
      return true;
    });
  }, [orders, dateRange]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return dateFiltered;
    return dateFiltered.filter((o) => {
      const rawToken = String(o.daily_order_number || '');
      const fmtTok   = fmtToken(o.daily_order_number, o.order_type).toLowerCase();
      return (
        rawToken.includes(q) ||
        fmtTok.includes(q) ||
        o.customer_name.toLowerCase().includes(q) ||
        (o.table_number || '').toLowerCase().includes(q)
      );
    });
  }, [dateFiltered, search]);

  const dateLabel = HISTORY_DATE_PRESETS.find((p) => p.key === dateRange)?.label ?? 'Period';

  // No early "nothing yet" screen: the date filters must stay reachable when
  // the chosen period is empty (the list below says so)
  return (
    <div className="space-y-4">
      {/* Date filter pills */}
      <div className="flex items-center gap-2 flex-wrap">
        {HISTORY_DATE_PRESETS.map((preset) => (
          <button
            key={preset.key}
            onClick={() => setDateRange(preset.key)}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-colors ${
              dateRange === preset.key
                ? 'bg-brand-500 text-white'
                : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
            }`}
          >
            {preset.label}
          </button>
        ))}
      </div>

      {/* Summary line */}
      <p className="text-xs text-gray-400">
        {dateLabel} · {dateFiltered.length} order{dateFiltered.length !== 1 ? 's' : ''} ·{' '}
        Revenue: <span className="font-semibold text-gray-600">
          {c(dateFiltered.reduce((s, o) => s + parseFloat(o.final_amount || o.total_amount), 0))}
        </span>
      </p>

      <SearchInput value={search} onChange={setSearch} placeholder="Search by token (e.g. T-05, TK-3), customer or table..." />

      {filtered.length === 0 && (
        <div className="text-center py-10 text-gray-400">
          <div className="w-12 h-12 rounded-full bg-gray-100 text-gray-400 flex items-center justify-center mx-auto mb-2"><Search className="w-6 h-6" /></div>
          <p className="text-sm">No orders match{search ? ' your search' : ` for ${dateLabel.toLowerCase()}`}.</p>
          {!search && dateRange !== 'all' && (
            <button
              onClick={() => setDateRange('all')}
              className="mt-2 text-xs text-brand-500 hover:underline"
            >
              View all history <ChevronRight className="inline-block w-4 h-4 align-[-3px]" aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      {receiptBill && (
        <BillingModal
          bill={receiptBill}
          onConfirm={null}
          onClose={() => setReceiptBill(null)}
          initialStep="receipt"
        />
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
        {filtered.slice(0, visibleCount).map((order) => {
          const token = order.daily_order_number;
          return (
            <div key={order.id} className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden border-l-4 border-l-purple-400 flex flex-col">
              <div className="px-4 pt-4 pb-3 flex-1">
                <div className="flex items-center justify-between mb-2">
                  <span className="font-bold text-gray-900 text-sm">{fmtToken(token, order.order_type)}</span>
                  <span className="badge bg-purple-100 text-purple-800 text-xs">Paid</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <p className="font-semibold text-gray-800 text-sm leading-tight">{order.customer_name}</p>
                  {order.reservation_id && (
                    <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 whitespace-nowrap">
                      <Bookmark className="w-3 h-3" />Reserved
                    </span>
                  )}
                </div>
                <p className="text-xs text-gray-400 mt-0.5 flex items-center gap-1">
                  {order.order_type === 'takeaway'
                    ? <><ShoppingBag className="w-3.5 h-3.5 flex-shrink-0" />Takeaway</>
                    : order.order_type === 'delivery'
                      ? <><Motorbike className="w-3.5 h-3.5 flex-shrink-0" />Delivery</>
                      : <><UtensilsCrossed className="w-3.5 h-3.5 flex-shrink-0" />{order.table_number}</>}
                  {' · '}{fmtDateTime(order.created_at)}
                </p>
                <div className="mt-2 space-y-0.5">
                  {(order.items || []).slice(0, 3).map((item) => (
                    <div key={item.id} className="flex justify-between text-xs text-gray-500">
                      <span className="truncate mr-2">{item.item_name}{itemDetails(item) ? ` (${itemDetails(item)})` : ''} × {item.quantity}</span>
                      <span className="flex-shrink-0">{c(item.subtotal)}</span>
                    </div>
                  ))}
                  {(order.items || []).length > 3 && (
                    <p className="text-xs text-gray-400 italic">+{order.items.length - 3} more…</p>
                  )}
                </div>
              </div>
              <div className="px-4 py-3 border-t border-gray-50 flex items-center justify-between gap-2">
                <span className="font-bold text-gray-900 text-sm">{c(order.final_amount || order.total_amount)}</span>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => openReceipt(order)}
                    className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-xl bg-purple-50 text-purple-600 hover:bg-purple-100 transition-colors font-medium"
                  >
                    <Receipt className="w-3.5 h-3.5" />Receipt
                  </button>
                  <button
                    onClick={() => printReceiptCounted({
                      cafe,
                      isPaid: true,
                      paymentMode: order.payment_mode || 'cash',
                      splits: Array.isArray(order.payment_splits) ? order.payment_splits : null,
                      bill: {
                        isTakeaway: order.order_type === 'takeaway',
                        customerName: order.customer_name,
                        orderNumber: token,
                        table_number: order.table_number,
                        subtotal:        Math.max(0, (parseFloat(order.total_amount) || 0) - (parseFloat(order.tax_amount) || 0)),
                        taxAmount:       parseFloat(order.tax_amount) || 0,
                        taxRate:         parseFloat(order.tax_rate) || 0,
                        discountAmount:  parseFloat(order.discount_amount) || 0,
                        tipAmount:       parseFloat(order.tip_amount) || 0,
                        deliveryFee:     parseFloat(order.delivery_fee) || 0,
                        platformFee:     parseFloat(order.platform_fee) || 0,
                        platformFeeRate: parseFloat(order.platform_fee_rate) || 0,
                        total: parseFloat(order.final_amount || order.total_amount),
                        aggregatedItems: (order.items || []).map((i) => ({
                          name: itemDisplayName(i), qty: i.quantity, total: parseFloat(i.subtotal),
                        })),
                        orders: [order],
                      },
                    })}
                    className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-xl bg-blue-50 text-blue-600 hover:bg-blue-100 transition-colors font-medium"
                    title="Print bill"
                  >
                    <Printer className="w-3.5 h-3.5" />Print
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {filtered.length > visibleCount && (
        <div className="flex justify-center pt-2">
          <button
            onClick={() => setVisibleCount((n) => n + HISTORY_PAGE_SIZE)}
            className="px-6 py-2 rounded-xl bg-gray-100 text-gray-600 hover:bg-gray-200 text-sm font-medium transition-colors"
          >
            Load more ({filtered.length - visibleCount} remaining)
          </button>
        </div>
      )}
    </div>
  );
}

// ─── Order Detail Modal ───────────────────────────────────────────────────────

// Who did what to this order, in order: every status change, cancel and
// dish taken off the bill. Loaded when opened.
const EVENT_LABEL = {
  pending: 'Placed', confirmed: 'Accepted', preparing: 'Cooking', ready: 'Ready',
  served: 'Served', paid: 'Paid', cancelled: 'Cancelled',
};
function OrderActivity({ orderId }) {
  const [events, setEvents] = useState(null);
  const [failed, setFailed] = useState(false);
  const load = () => {
    if (events || failed) return;
    getOrderEvents(orderId).then(({ data }) => setEvents(data.events || [])).catch(() => setFailed(true));
  };
  return (
    <details className="rounded-xl border border-gray-200" onToggle={(e) => e.currentTarget.open && load()}>
      <summary className="px-3 py-2.5 text-sm font-semibold text-gray-700 cursor-pointer flex items-center gap-1.5 select-none">
        <History className="w-4 h-4 text-gray-500" aria-hidden="true" />Activity
        <span className="ml-auto text-xs font-normal text-gray-400">Who did what</span>
      </summary>
      <div className="px-3 pb-3">
        {failed ? <p className="text-xs text-gray-500">Only the owner, manager or cashier can see this.</p>
          : !events ? <p className="text-xs text-gray-400">Loading…</p>
          : events.length === 0 ? <p className="text-xs text-gray-400">Nothing recorded yet.</p>
          : (
            <ol className="space-y-2" data-testid="order-activity">
              {events.map((e, i) => {
                const dish = e.from_status === e.to_status;
                const label = dish ? 'Dish cancelled' : (EVENT_LABEL[e.to_status] || e.to_status);
                const red = dish || e.to_status === 'cancelled';
                return (
                  <li key={i} className="flex gap-2 text-xs">
                    <span className="w-14 flex-shrink-0 text-gray-400 tabular-nums">{fmtClock(e.created_at)}</span>
                    <span className="min-w-0">
                      <span className={`font-semibold ${red ? 'text-red-600' : 'text-gray-800'}`}>{label}</span>
                      <span className="text-gray-500"> · {e.actor_name || (e.actor_type === 'customer' ? 'Customer' : e.actor_type === 'system' ? 'Automatic' : 'Not recorded')}</span>
                      {e.note && <span className="block text-gray-600 break-words">{dish ? e.note.replace(/^Dish cancelled: /, '') : e.note}</span>}
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
      </div>
    </details>
  );
}

function OrderDetailModal({ order, cafe, onClose, onStatusUpdate, onOpenBilling, onCancelClick }) {
  const c = (n) => fmtCurrency(n, cafe?.currency);
  const [advancing, setAdvancing] = useState(false);
  const [kotPrinting, setKotPrinting] = useState(false);
  const statusCfg = STATUS_CONFIG[order.status] || {};
  const nextStatus = getNextStatus(order.status, order.order_type);
  const actionLabel = getActionLabel(order.status, order.order_type);
  const isIndividual = order.kitchen_mode === 'individual';
  const showNextBtn = nextStatus && (!isIndividual || ['pending', 'served'].includes(order.status));

  const taxAmount      = parseFloat(order.tax_amount)      || 0;
  // Food before tax (total_amount already includes the tax shown below)
  const subtotal       = Math.max(0, (parseFloat(order.total_amount) || 0) - taxAmount);
  const discountAmount = parseFloat(order.discount_amount) || 0;
  const tipAmount      = parseFloat(order.tip_amount)      || 0;
  const deliveryFee    = parseFloat(order.delivery_fee)    || 0;
  const platformFee    = parseFloat(order.platform_fee)    || 0;
  const platformFeeRate = parseFloat(order.platform_fee_rate) || 0;
  const total          = parseFloat(order.final_amount || order.total_amount) || 0;

  const handleAdvance = async () => {
    if (!nextStatus || advancing) return;
    setAdvancing(true);
    try { await onStatusUpdate(order.id, nextStatus); onClose(); }
    catch { }
    finally { setAdvancing(false); }
  };

  const handleKotPrint = async () => {
    setKotPrinting(true);
    try {
      const { data } = await generateOrderKot(order.id);
      printFullKot(data.kot, cafe?.name, order);
    } catch { toast.error('Could not generate KOT'); }
    finally { setKotPrinting(false); }
  };

  const ITEM_STATUS_BADGE = {
    pending:   'bg-gray-100 text-gray-500',
    preparing: 'bg-orange-100 text-orange-700',
    ready:     'bg-teal-100 text-teal-700',
    served:    'bg-green-100 text-green-700',
    cancelled: 'bg-red-100 text-red-500',
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 px-2 pb-4 sm:px-4" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden max-h-[92vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100 flex-shrink-0">
          <div className="flex items-center gap-2">
            <span className="font-bold text-gray-900 text-lg">{fmtToken(order.daily_order_number, order.order_type)}</span>
            <span className={`badge text-xs ${statusCfg.color}`}>{statusCfg.label}</span>
          </div>
          <button onClick={onClose} aria-label="Close" className="text-gray-400 hover:text-gray-600 p-1 -m-1"><X className="w-5 h-5" /></button>
        </div>

        <div className="overflow-y-auto flex-1 px-5 py-4 space-y-4">
          <div>
            <p className="font-semibold text-gray-800 text-base">{order.customer_name}</p>
            <p className="text-sm text-gray-400 mt-0.5 flex items-center gap-1">
              {order.order_type === 'takeaway'
                ? <><ShoppingBag className="w-4 h-4 flex-shrink-0" />Takeaway</>
                : order.order_type === 'delivery'
                  ? <><Motorbike className="w-4 h-4 flex-shrink-0" />Delivery</>
                  : <><UtensilsCrossed className="w-4 h-4 flex-shrink-0" />{tableName(order.table_number)}</>}
              {' · '}{fmtDateTime(order.created_at)}
            </p>
            {order.customer_phone && <p className="text-sm text-gray-400">{order.customer_phone}</p>}
          </div>

          <div>
            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2">Items</p>
            <div className="space-y-1">
              {(order.items || []).map((item) => (
                <div key={item.id} className="flex items-center gap-2 py-1.5 border-b border-gray-50 last:border-0">
                  <span className="w-6 h-6 rounded bg-gray-100 flex items-center justify-center text-xs font-bold text-gray-700 flex-shrink-0">{item.quantity}</span>
                  <span className={`flex-1 text-sm font-medium ${item.item_status === 'cancelled' ? 'line-through text-gray-400' : 'text-gray-800'}`}>
                    <span className="block">{item.item_name}</span>
                    {itemDetails(item) && <span className="block text-[11px] font-normal text-gray-400">{itemDetails(item)}</span>}
                  </span>
                  {isIndividual && item.item_status && (
                    <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full flex-shrink-0 ${ITEM_STATUS_BADGE[item.item_status] || 'bg-gray-100 text-gray-500'}`}>
                      {item.item_status}
                    </span>
                  )}
                  <span className="text-sm font-medium text-gray-700 flex-shrink-0">{c(item.subtotal)}</span>
                </div>
              ))}
            </div>
          </div>

          {order.notes && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl px-3 py-2.5">
              <p className="text-sm text-amber-800"><StickyNote className="inline-block w-4 h-4 mr-1.5 -mt-0.5 align-middle" />{order.notes}</p>
            </div>
          )}

          {order.status === 'cancelled' && (
            <div className="bg-red-50 border border-red-200 rounded-xl px-3 py-2.5 text-sm text-red-800" data-testid="cancel-info">
              <p className="font-semibold">Cancelled{order.cancelled_by ? ` by ${order.cancelled_by}` : ''}</p>
              {order.cancellation_reason && <p className="text-red-700">{order.cancellation_reason}</p>}
              {order.cancel_after_served && <p className="text-xs text-red-600 mt-1">After the food was served. The DineVerse fee still applies.</p>}
            </div>
          )}

          {order.offline_ref && (
            <p className="text-xs text-gray-600 bg-gray-50 border border-gray-200 rounded-xl px-3 py-2" data-testid="offline-ref">
              Billed offline as <b>{order.offline_ref}</b>{order.offline_at ? ` at ${fmtClock(order.offline_at)}` : ''}. The printed bill shows this number.
            </p>
          )}

          <OrderActivity orderId={order.id} />

          <div className="bg-gray-50 rounded-xl px-4 py-3 space-y-1.5 text-sm">
            <div className="flex justify-between text-gray-600"><span>Subtotal</span><span>{c(subtotal)}</span></div>
            {taxAmount > 0 && <div className="flex justify-between text-gray-500"><span>Tax {order.tax_rate > 0 ? `(${order.tax_rate}%)` : ''}</span><span>{c(taxAmount)}</span></div>}
            {discountAmount > 0 && <div className="flex justify-between text-green-600"><span>Discount</span><span>− {c(discountAmount)}</span></div>}
            {tipAmount > 0 && <div className="flex justify-between text-gray-500"><span>Tip</span><span>{c(tipAmount)}</span></div>}
            {deliveryFee > 0 && <div className="flex justify-between text-gray-500"><span>Delivery fee</span><span>{c(deliveryFee)}</span></div>}
            {parseFloat(order.dv_fee_waived) > 0 && <div className="flex justify-between text-gray-500"><span>First DineVerse delivery free</span><span>−{c(order.dv_fee_waived)}</span></div>}
            {parseFloat(order.handling_fee) > 0 && <div className="flex justify-between text-gray-500"><span>Handling charge</span><span>{c(order.handling_fee)}</span></div>}
            {platformFee > 0 && <div className="flex justify-between text-gray-500"><span>{feeLabel(platformFeeRate, order.dv_delivery)}</span><span>{c(platformFee)}</span></div>}
            <div className="flex justify-between font-bold text-gray-900 text-base pt-1.5 border-t border-gray-200">
              <span>Total</span><span>{c(total)}</span>
            </div>
          </div>
        </div>

        <div className="px-5 pb-5 pt-3 border-t border-gray-100 space-y-2 flex-shrink-0">
          {showNextBtn && (
            <button onClick={handleAdvance} disabled={advancing} className="w-full py-3 rounded-xl bg-brand-500 hover:bg-brand-600 disabled:opacity-60 text-white font-bold text-sm transition-colors inline-flex items-center justify-center gap-1.5">
              {advancing ? 'Updating…' : <>{actionLabel === 'Collect Payment' && <Banknote className="w-4 h-4" />}{actionLabel}</>}
            </button>
          )}
          <div className="flex gap-2">
            <button onClick={handleKotPrint} disabled={kotPrinting} className="flex-1 py-2.5 rounded-xl border border-gray-200 text-gray-700 text-sm font-medium hover:bg-gray-50 transition-colors flex items-center justify-center gap-1.5">
              <ClipboardList className="w-4 h-4" />{kotPrinting ? 'Generating…' : 'Print KOT'}
            </button>
            <button onClick={() => { onClose(); onOpenBilling(order); }} className="flex-1 py-2.5 rounded-xl border border-gray-200 text-gray-700 text-sm font-medium hover:bg-gray-50 transition-colors flex items-center justify-center gap-1.5">
              <Printer className="w-4 h-4" />Print Bill
            </button>
            {['pending', 'confirmed', 'preparing'].includes(order.status) && (
              <button onClick={() => onCancelClick(order)} className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl border border-red-200 text-red-500 text-sm font-medium hover:bg-red-50 transition-colors">
                <X className="w-4 h-4" />Cancel
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Tables View ──────────────────────────────────────────────────────────────

function TablesView({ tables, orders, onOpenDetail, onOpenBilling, c }) {
  const todayStr = new Date().toDateString();

  const ordersByTable = useMemo(() => {
    const map = {};
    orders.forEach((o) => {
      if (o.status === 'cancelled' || o.status === 'paid') return;
      if (o.order_type === 'takeaway' || o.order_type === 'delivery') return;
      if (new Date(o.created_at).toDateString() !== todayStr) return;
      if (!map[o.table_number]) map[o.table_number] = [];
      map[o.table_number].push(o);
    });
    return map;
  }, [orders, todayStr]);

  const TABLE_STATUS_STYLE = {
    empty:    { bg: 'bg-gray-50 border-gray-200',     label: 'Empty',    dot: 'bg-gray-300',   text: 'text-gray-500'   },
    reserved: { bg: 'bg-blue-50 border-blue-200',     label: 'Reserved', dot: 'bg-blue-400',   text: 'text-blue-600'   },
    occupied: { bg: 'bg-orange-50 border-orange-200', label: 'Active',   dot: 'bg-orange-400', text: 'text-orange-600' },
    ready:    { bg: 'bg-teal-50 border-teal-200',     label: 'Ready',    dot: 'bg-teal-400',   text: 'text-teal-600'   },
    served:   { bg: 'bg-green-50 border-green-200',   label: 'Served',   dot: 'bg-green-400',  text: 'text-green-600'  },
  };

  const getTableState = (table) => {
    const tOrders = ordersByTable[table.table_number] || [];
    if (tOrders.length === 0) return table.status === 'reserved' ? 'reserved' : 'empty';
    if (tOrders.every(o => o.status === 'served')) return 'served';
    if (tOrders.some(o => o.status === 'ready')) return 'ready';
    return 'occupied';
  };

  if (tables.length === 0) {
    return (
      <div className="card text-center py-16 text-gray-400">
        <div className="w-14 h-14 rounded-full bg-brand-50 text-brand-600 flex items-center justify-center mx-auto mb-3"><UtensilsCrossed className="w-7 h-7" /></div>
        <p className="font-medium text-gray-600">No tables set up yet</p>
        <p className="text-xs mt-1">Go to Tables → Add tables to your layout. Once added, their live status will appear here.</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="bg-blue-50 border border-blue-100 rounded-xl px-4 py-3 text-xs text-blue-700 space-y-0.5">
        <p className="font-semibold flex items-center gap-1.5"><UtensilsCrossed className="w-3.5 h-3.5" />Tables — live floor view</p>
        <p>Each card shows the current table status. <span className="font-medium">Tap a table</span> to open the full order details, advance its status, print KOT, or collect the bill. The <span className="font-medium text-green-700">Bill</span> button appears automatically when a table is ready to pay.</p>
        <p className="text-blue-500 mt-0.5">Status colours: <span className="text-gray-500 font-medium">grey = empty</span> · <span className="text-blue-600 font-medium">blue = reserved</span> · <span className="text-orange-600 font-medium">orange = active</span> · <span className="text-teal-600 font-medium">teal = food ready</span> · <span className="text-green-600 font-medium">green = served, awaiting bill</span></p>
      </div>
      <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-3">
        {tables.map((table) => {
          const state = getTableState(table);
          const style = TABLE_STATUS_STYLE[state];
          const tOrders = ordersByTable[table.table_number] || [];
          const latestOrder = tOrders[tOrders.length - 1];
          const total = tOrders.reduce((s, o) => s + parseFloat(o.final_amount || o.total_amount), 0);

          return (
            <div
              key={table.id}
              onClick={() => latestOrder && onOpenDetail(latestOrder)}
              className={`rounded-2xl border-2 p-3 flex flex-col items-center gap-1.5 transition-all select-none ${style.bg} ${latestOrder ? 'cursor-pointer hover:shadow-md active:scale-95' : 'cursor-default'}`}
            >
              <div className="text-xl font-black text-gray-800">{table.table_number}</div>
              <div className="flex items-center gap-1">
                <span className={`w-2 h-2 rounded-full flex-shrink-0 ${style.dot}`} />
                <span className={`text-[10px] font-semibold ${style.text}`}>{style.label}</span>
              </div>
              {tOrders.length > 0 && (
                <>
                  <p className="text-[10px] text-gray-500 truncate w-full text-center leading-tight">{tOrders[0].customer_name}</p>
                  <p className="text-xs font-bold text-gray-700">{c(total)}</p>
                  {tOrders.some(o => o.status === 'served') && (
                    <button
                      onClick={(e) => { e.stopPropagation(); if (latestOrder) onOpenBilling(latestOrder); }}
                      className="inline-flex items-center gap-1 text-[9px] font-bold px-2 py-0.5 rounded-full bg-green-500 text-white hover:bg-green-600 transition-colors"
                    >
                      <Banknote className="w-3 h-3" />Bill
                    </button>
                  )}
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// Exact amount, then the next amounts a customer is likely to hand over
function quickCash(total) {
  const t = Math.round(total * 100) / 100;
  const ups = [10, 50, 100, 500, 2000].map((step) => Math.ceil(t / step) * step);
  return [t, ...[...new Set(ups)].filter((v) => v > t)].slice(0, 5);
}
