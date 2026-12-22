import { useLocation, useParams, useNavigate, Link } from 'react-router-dom';
import { useEffect, useRef, useState, useCallback } from 'react';
import { io } from 'socket.io-client';
import toast from 'react-hot-toast';
import SOCKET_URL from '../../utils/socketUrl';
import { fmtToken, fmtTime, fmtCurrency, fmtClock } from '../../utils/formatters';
import { getOrderStatus, cancelOrder, getCafeBySlug, submitRating, createOrderPayment, verifyOrderPayment, getCustomerMessages, postCustomerMessage, getTableBill } from '../../services/api';
import DeliveryMap from '../../components/DeliveryMap';
import { loadRazorpayScript } from '../../utils/razorpayLoader';
import { loadOrders, upsertOrder, removeOrder } from '../../utils/cafeOrderStorage';
import { pushNotification } from '../../utils/customerNotifications';
import { isInclusiveTax, feeLabel } from '../../utils/billDisplay';
import { itemRemainingMins, orderEtaMins, orderHasPrepTime } from '../../utils/prepTime';
import TableServiceButtons from '../../components/TableServiceButtons';
import UpiPayBox from '../../components/UpiPayBox';
import { canUpiPay } from '../../utils/upiPay';
import { useT } from '../../i18n';
import DiscountLines from '../../components/DiscountLines';
import { getCustomer } from '../../utils/customerAccount';
import {
  Hourglass, CircleCheck, ChefHat, BellRing, UtensilsCrossed, BadgeCheck, CircleX, Check, X, PartyPopper, Timer,
  TriangleExclamationPoint as AlertTriangle, ReceiptIndianRupee as Receipt, HandHeart, Motorbike, Package, Lock, CreditCard, Smartphone,
  Banknote, Coins, Star, ShoppingBag, MessageCircle, Phone, Divide, ChevronDown, Plus } from 'lucide-react';

// "Chicken Rice (Half) + Extra cheese": the size and add-ons the customer
// picked, the same as on the bill and the kitchen ticket
function itemLabel(item) {
  let mods = item.selected_modifiers;
  if (typeof mods === 'string') { try { mods = JSON.parse(mods); } catch { mods = null; } }
  const extras = Array.isArray(mods) ? mods.map((m) => m?.option_name || m?.name).filter(Boolean) : [];
  return `${item.item_name}${item.variant_name ? ` (${item.variant_name})` : ''}${extras.length ? ` + ${extras.join(', ')}` : ''}`;
}

const STATUS_LABELS = {
  pending:   { label: 'Order Received', color: 'text-yellow-600 bg-yellow-50', icon: Hourglass },
  confirmed: { label: 'Accepted',       color: 'text-blue-600 bg-blue-50',    icon: CircleCheck },
  preparing: { label: 'Preparing',      color: 'text-orange-600 bg-orange-50', icon: ChefHat },
  ready:     { label: 'Ready!',         color: 'text-teal-600 bg-teal-50',    icon: BellRing },
  served:    { label: 'Served',         color: 'text-green-600 bg-green-50',  icon: UtensilsCrossed },
  paid:      { label: 'Paid',           color: 'text-purple-600 bg-purple-50', icon: BadgeCheck },
  cancelled: { label: 'Cancelled',      color: 'text-red-600 bg-red-50',      icon: CircleX },
};

// Swiggy-style tracker: where the order is, at a glance
const PROGRESS_STEPS = {
  'dine-in':  [['pending', 'Placed'], ['confirmed', 'Accepted'], ['preparing', 'Cooking'], ['ready', 'Ready'], ['served', 'Served']],
  takeaway:   [['pending', 'Placed'], ['confirmed', 'Accepted'], ['preparing', 'Cooking'], ['ready', 'Ready for pickup']],
  delivery:   [['pending', 'Placed'], ['confirmed', 'Accepted'], ['preparing', 'Cooking'], ['ready', 'Packed'], ['on_way', 'On the way'], ['served', 'Delivered']],
};
const STEP_RANK = { pending: 0, confirmed: 1, preparing: 2, ready: 3, on_way: 3.5, served: 4, paid: 5 };
const RIDER_MOVING = ['picked_up', 'out_for_delivery'];

// Delivery orders follow the rider once the food leaves the kitchen —
// the kitchen's "ready/served/paid" alone says nothing about the doorstep
// What the top of the tracking page says about the latest open order
function trackHeadline(order) {
  if (!order) return { Icon: CircleCheck, tone: 'bg-green-50 text-green-600', title: 'All done' };
  const st = order.status;
  const takeaway = order.order_type === 'takeaway';
  const delivery = order.order_type === 'delivery';
  if (order.advance_status === 'due' && st === 'pending') return { Icon: Hourglass, tone: 'bg-amber-50 text-amber-600', title: 'Pay to place your order', sub: 'The kitchen sees it once the advance is paid' };
  if (delivery) {
    const stage = deliveryStage(order);
    if (stage === 'on_way') return { Icon: Motorbike, tone: 'bg-blue-50 text-blue-600', title: 'On the way to you' };
    if (stage === 'delivered') return { Icon: CircleCheck, tone: 'bg-green-50 text-green-600', title: 'Delivered', sub: 'Enjoy your meal' };
    if (stage === 'ready') return { Icon: Package, tone: 'bg-teal-50 text-teal-600', title: 'Packed and waiting for the rider' };
  }
  if (st === 'pending') return { Icon: Hourglass, tone: 'bg-amber-50 text-amber-600', title: 'Waiting for the café', sub: 'They will accept it in a moment', spin: true };
  if (st === 'confirmed') return { Icon: BadgeCheck, tone: 'bg-blue-50 text-blue-600', title: 'Order accepted', sub: 'The kitchen starts on it next' };
  if (st === 'preparing') return { Icon: ChefHat, tone: 'bg-orange-50 text-brand-600', title: 'Your food is being prepared', spin: true };
  if (st === 'ready' || (takeaway && st === 'served')) {
    return takeaway
      ? { Icon: BellRing, tone: 'bg-green-50 text-green-600', title: 'Ready for pickup', sub: `Show token ${fmtToken(order.daily_order_number, order.order_type)} at the counter` }
      : { Icon: BellRing, tone: 'bg-green-50 text-green-600', title: 'Your food is ready', sub: 'It is on its way to your table' };
  }
  if (st === 'served') return { Icon: UtensilsCrossed, tone: 'bg-green-50 text-green-600', title: 'Enjoy your meal' };
  return { Icon: PartyPopper, tone: 'bg-green-50 text-green-600', title: 'Your orders' };
}

function deliveryStage(order) {
  const ds = order.delivery_status;
  if (ds === 'delivered') return 'delivered';
  if (RIDER_MOVING.includes(ds)) return 'on_way';
  if (order.status === 'paid' && !ds) return 'delivered';
  if (['served', 'paid'].includes(order.status)) return 'ready';
  return order.status;
}

function OrderProgress({ order }) {
  if (order.status === 'cancelled') return null;
  const steps = PROGRESS_STEPS[order.order_type] || PROGRESS_STEPS['dine-in'];
  const isDelivery = order.order_type === 'delivery';
  const stage = isDelivery ? deliveryStage(order) : order.status;
  const rank = STEP_RANK[stage] ?? 0;
  const doneAll = isDelivery ? stage === 'delivered' : order.status === 'paid';
  return (
    <ol className="flex items-start mb-4" aria-label="Order progress">
      {steps.map(([key, label], i) => {
        const r = STEP_RANK[key];
        // The last step (Served / Picked up / Delivered) is finished the
        // moment it is reached: a tick, not a pulsing number
        const last = i === steps.length - 1;
        const done = doneAll || rank > r || (last && rank >= r);
        const current = !done && rank === r;
        return (
          <li key={key} className="flex-1 flex flex-col items-center text-center relative" aria-current={current ? 'step' : undefined}>
            {i > 0 && <span className={`absolute top-3 right-1/2 w-full h-0.5 ${done || current ? 'bg-green-500' : 'bg-gray-200'}`} aria-hidden="true" />}
            <span className={`relative z-10 w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-black ${
              done ? 'bg-green-500 text-white' : current ? 'bg-white border-2 border-green-500 text-green-600 animate-pulse' : 'bg-gray-200 text-gray-400'}`}>
              {done ? <Check className="w-3.5 h-3.5" strokeWidth={3} /> : i + 1}
            </span>
            <span className={`mt-1 text-[10px] leading-tight ${current ? 'font-extrabold text-gray-900' : done ? 'text-gray-600' : 'text-gray-400'}`}>{label}</span>
          </li>
        );
      })}
    </ol>
  );
}

const ITEM_STATUS_LABELS = {
  pending:   { label: 'Queued',    color: 'bg-gray-100 text-gray-500',         icon: Hourglass },
  preparing: { label: 'Preparing', color: 'bg-orange-100 text-orange-700',     icon: ChefHat },
  ready:     { label: 'Ready',     color: 'bg-teal-100 text-teal-700',         icon: BellRing },
  served:    { label: 'Served',    color: 'bg-green-100 text-green-700',       icon: Check },
  cancelled: { label: 'Unavailable', color: 'bg-red-100 text-red-600',         icon: X },
};

const POLL_MS      = 10000;               // fallback poll every 10s (socket handles real-time)
const POLL_MAX_MS  = 2 * 60 * 60 * 1000; // stop polling after 2 hours regardless

export default function OrderConfirmation() {
  const { t } = useT();
  const { slug } = useParams();
  const navigate  = useNavigate();
  const location  = useLocation();
  const sessionCurrency = (() => { try { return JSON.parse(localStorage.getItem(`session_${slug}`) || '{}').currency || 'INR'; } catch { return 'INR'; } })();
  const [orders, setOrders] = useState([]);
  const [cancelling, setCancelling] = useState(null);
  const [confirmCancel, setConfirmCancel] = useState(null); // order id awaiting a second tap
  const [paying, setPaying] = useState(null);          // order ID currently in payment flow
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);
  const [cafeInfo, setCafeInfo] = useState(null);
  const c = (n) => fmtCurrency(n, cafeInfo?.currency || sessionCurrency);
  const [ratingOrder, setRatingOrder] = useState(null); // order being rated
  const [tableBill, setTableBill] = useState(null);
  const [loadingBill, setLoadingBill] = useState(false);
  const [receiptOrder, setReceiptOrder] = useState(null); // digital receipt modal
  const [initialized, setInitialized] = useState(false);
  const [showSuccessFlash, setShowSuccessFlash] = useState(!!location.state?.order);
  const [lostConnection, setLostConnection] = useState(false); // socket gave up reconnecting
  const [live, setLive] = useState(false); // live updates actually connected right now
  const [driverPositions, setDriverPositions] = useState({});  // orderId → { lat, lng }
  const [rated, setRated] = useState(() => {           // set of order IDs already rated
    try { return new Set(JSON.parse(localStorage.getItem('dv_rated') || '[]')); }
    catch { return new Set(); }
  });
  const socketRef   = useRef(null);
  const pollRef     = useRef(null);
  const pollStartTs = useRef(null);     // timestamp when polling began
  const trackedIds  = useRef(new Set()); // order IDs we've already joined rooms for

  // ─── Refresh state from localStorage ───────────────────────────
  const refresh = useCallback(() => {
    setOrders(loadOrders(slug));
  }, [slug]);

  // ─── Poll one order's status from the API ──────────────────────
  const pollOrder = useCallback(async (order) => {
    try {
      const { data } = await getOrderStatus(slug, order.id);
      const o = data.order;
      // Cashback lands just after payment: settle once it's there (or clearly none)
      if (o?.status === 'paid' && (parseFloat(o.credits_earned) > 0 || Date.now() - new Date(o.updated_at).getTime() > 30000)) {
        o._creditsFinal = true;
      }
      upsertOrder(slug, o);
      refresh();
    } catch (err) {
      if (import.meta.env.DEV) console.error('[OrderConfirmation] status poll failed for', order.id, err?.response?.status);
    }
  }, [slug, refresh]);

  // ─── Join socket room for a single order ID ────────────────────
  // Once joined, re-check the order: a status change made before the join
  // took effect (or while disconnected) never arrives as an event
  const pollOrderRef = useRef(pollOrder);
  pollOrderRef.current = pollOrder;
  const joinOrderRoom = (socket, orderId) =>
    socket.emit('track_order', orderId, () => pollOrderRef.current({ id: orderId }));

  const trackOrder = useCallback((orderId) => {
    if (!socketRef.current || trackedIds.current.has(orderId)) return;
    joinOrderRoom(socketRef.current, orderId);
    trackedIds.current.add(orderId);
  }, []);

  // ─── Main setup effect ─────────────────────────────────────────
  useEffect(() => {
    // 1. Save newly placed order from navigation state (from CartPage)
    const newOrder = location.state?.order;
    if (newOrder) {
      upsertOrder(slug, newOrder);
      // Clear from browser history so back-navigation never re-triggers the banner
      navigate(location.pathname + location.search, { replace: true, state: null });
    }

    // 2. Load all stored orders for this café
    const stored = loadOrders(slug);
    if (stored.length === 0) {
      navigate(`/cafe/${slug}`, { replace: true });
      return;
    }
    setOrders(stored);
    setInitialized(true);

    // 2b. Load cafe info (for bill printing)
    getCafeBySlug(slug).then(({ data }) => {
      setCafeInfo(data.cafe);
      document.title = data.cafe?.name ? `Orders — ${data.cafe.name}` : 'Your Orders — DineVerse';
    }).catch(() => {});

    // 3. Connect socket.io
    const socket = io(SOCKET_URL, {
      transports: ['polling', 'websocket'],
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      reconnectionAttempts: Infinity,
    });
    socketRef.current = socket;

    // 4. On connect / reconnect — re-join all tracked rooms
    const onConnect = () => {
      setLostConnection(false);
      setLive(true);
      trackedIds.current.forEach((id) => joinOrderRoom(socket, id));
    };
    socket.on('connect', onConnect);
    socket.on('disconnect', () => setLive(false));
    socket.on('connect_error', () => setLive(false));

    // If socket exhausts all reconnection attempts, show stale-data warning and stop interval
    socket.on('reconnect_failed', () => {
      setLostConnection(true);
      clearInterval(pollRef.current);
    });

    // 5. Real-time status update from owner's action
    const onOrderUpdated = (updated) => {
      upsertOrder(slug, updated);
      setOrders(loadOrders(slug));
      if (updated.status === 'paid') {
        setRatingOrder((prev) => prev || updated);
      }
    };
    socket.on('order_updated', onOrderUpdated);

    // 5b. Per-item status update (premium KDS)
    const onItemStatusUpdate = ({ orderId, itemId, status }) => {
      const current = loadOrders(slug);
      const target = current.find((o) => o.id === orderId);
      if (!target) return;
      const updatedItems = (target.items || []).map((item) =>
        item.id === itemId ? { ...item, item_status: status } : item
      );
      upsertOrder(slug, { ...target, items: updatedItems });
      setOrders(loadOrders(slug));
    };
    socket.on('item_status_update', onItemStatusUpdate);

    // 5c. Item cancelled by kitchen
    const onItemCancelled = ({ orderId, itemId, itemName, reason }) => {
      const current = loadOrders(slug);
      const target = current.find((o) => o.id === orderId);
      if (!target) return;
      const updatedItems = (target.items || []).map((item) =>
        item.id === itemId ? { ...item, item_status: 'cancelled', cancellation_reason: reason } : item
      );
      upsertOrder(slug, { ...target, items: updatedItems });
      setOrders(loadOrders(slug));
      toast(`${itemName || 'An item'} is unavailable — ${reason}`, { duration: 8000 });
    };
    socket.on('item_cancelled', onItemCancelled);

    // 5b. Delivery partner status updates
    const onDeliveryUpdated = (update) => {
      // Merge delivery fields into the cached order
      const current = loadOrders(slug);
      const target = current.find((o) => o.id === update.order_id);
      if (target) {
        upsertOrder(slug, {
          ...target,
          delivery_status: update.delivery_status,
          driver_name:     update.driver_name,
          driver_phone:    update.driver_phone,
          delivered_at:    update.delivered_at,
        });
        setOrders(loadOrders(slug));
      }
      if (update.delivery_status === 'delivered') {
        toast.success('Your order has been delivered!');
      } else if (update.delivery_status === 'out_for_delivery') {
        toast('Your order is on the way!');
      } else if (update.delivery_status === 'assigned') {
        toast('Driver assigned — getting ready to pick up your order');
      }
    };
    socket.on('delivery_updated', onDeliveryUpdated);

    // 5d. Live driver GPS ping (self-delivery)
    const onDriverLocation = ({ order_id, lat, lng }) => {
      setDriverPositions((prev) => ({ ...prev, [order_id]: { lat, lng } }));
    };
    socket.on('driver_location', onDriverLocation);

    // 5e. Bill reminder from owner
    socket.on('bill_reminder', () => {
      toast('Time to pay your bill!', { duration: 8000 });
      pushNotification(slug, { title: 'Bill Ready', body: 'Your table bill is ready. Please proceed to payment.', type: 'order' });
    });

    // 6. Join a room for every currently active order
    const liveOrders = stored.filter((o) => !['paid', 'cancelled'].includes(o.status));
    liveOrders.forEach((o) => {
      socket.emit('track_order', o.id);
      trackedIds.current.add(o.id);
    });

    // 7. Immediate poll on mount so we don't start stale
    pollStartTs.current = Date.now();

    const pollAll = async () => {
      // Stop if we've been polling for longer than POLL_MAX_MS (2 hours)
      if (Date.now() - pollStartTs.current > POLL_MAX_MS) {
        clearInterval(pollRef.current);
        return;
      }
      const current = loadOrders(slug);
      const live = current.filter((o) => !['paid', 'cancelled'].includes(o.status)
        // logged in: keep checking a just-paid order until its credits show
        || (o.status === 'paid' && getCustomer() && !o._creditsFinal)
        // opened from the account on another phone: fetch its items once
        || !o.items?.length);
      // All orders reached terminal state — no more polling needed
      if (live.length === 0) {
        clearInterval(pollRef.current);
        return;
      }
      await Promise.all(live.map(pollOrder));
    };

    pollAll(); // fire immediately, don't wait for first interval tick

    // 8. Fallback polling every 10s (in case socket misses an event)
    pollRef.current = setInterval(pollAll, POLL_MS);

    return () => {
      clearInterval(pollRef.current);
      socket.off('connect', onConnect);
      socket.off('order_updated', onOrderUpdated);
      socket.off('item_status_update', onItemStatusUpdate);
      socket.off('item_cancelled', onItemCancelled);
      socket.off('delivery_updated', onDeliveryUpdated);
      socket.off('driver_location', onDriverLocation);
      socket.disconnect();
      socketRef.current = null;
      trackedIds.current.clear();
      document.title = 'DineVerse';
    };
  }, [slug]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-dismiss success flash after 2.5s
  useEffect(() => {
    if (!showSuccessFlash) return;
    const t = setTimeout(() => setShowSuccessFlash(false), 2500);
    return () => clearTimeout(t);
  }, [showSuccessFlash]);

  // When a new order is placed (e.g. second round from same session),
  // join its socket room immediately without remounting the whole effect
  useEffect(() => {
    orders.forEach((o) => {
      if (!['paid', 'cancelled'].includes(o.status)) {
        trackOrder(o.id);
      }
    });
  }, [orders, trackOrder]);

  // ─── Cancel order ───────────────────────────────────────────────
  const handleCancel = async (order) => {
    setCancelling(order.id);
    // Use session identity (always present — required to enter the café)
    const session = (() => { try { return JSON.parse(localStorage.getItem(`session_${slug}`) || '{}'); } catch { return {}; } })();
    try {
      const { data } = await cancelOrder(slug, order.id, session.customer_name || order.customer_name, session.customer_phone || order.customer_phone);
      upsertOrder(slug, data.order);
      refresh();
      toast.success('Order cancelled');
    } catch (err) {
      toast.error(
        err.response?.data?.message ||
        err.response?.data?.error ||
        'Cannot cancel — order may already be accepted'
      );
    } finally {
      setCancelling(null);
    }
  };

  // ─── Dismiss terminal order from device history ─────────────────
  const handleDismiss = (orderId) => {
    removeOrder(slug, orderId);
    const remaining = loadOrders(slug);
    setOrders(remaining);
    if (remaining.length === 0) navigate(`/cafe/${slug}`);
  };

  // ─── Pay via Razorpay ────────────────────────────────────────────
  // preferUpi: open Razorpay with UPI first (on phones its intent flow lists
  // the installed UPI apps — GPay, PhonePe, Paytm…); other methods stay one
  // tap away inside checkout.
  const handlePay = async (order, { preferUpi = true } = {}) => {
    setPaying(order.id);
    try {
      const loaded = await loadRazorpayScript();
      if (!loaded) { toast.error('Payment service unavailable. Please try again.'); return; }

      const { data } = await createOrderPayment(slug, order.id);

      await new Promise((resolve, reject) => {
        const rzp = new window.Razorpay({
          key:          data.key_id,
          amount:       data.amount,
          currency:     data.currency,
          order_id:     data.razorpay_order_id,
          name:         data.cafe_name,
          description:  `Order #${data.daily_order_number}`,
          image:        data.cafe_logo_url || undefined,
          prefill: { name: order.customer_name, contact: order.customer_phone || '', ...(preferUpi && { method: 'upi' }) },
          ...(preferUpi && {
            config: {
              display: {
                blocks: {
                  upi: { name: 'Pay with any UPI app', instruments: [{ method: 'upi', flows: ['intent', 'qr', 'collect'] }] },
                },
                sequence: ['block.upi'],
                preferences: { show_default_blocks: true }, // cards/netbanking still listed below
              },
            },
          }),
          theme:        { color: '#f97316' },
          notes: {
            payee: data.cafe_name,
          },
          handler: async (response) => {
            try {
              const verifyRes = await verifyOrderPayment(slug, order.id, {
                razorpay_order_id:   response.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature:  response.razorpay_signature,
              });
              upsertOrder(slug, verifyRes.data.order);
              setOrders(loadOrders(slug));
              toast.success('Payment successful!');
              resolve();
            } catch (verifyErr) {
              const status = verifyErr?.response?.status;
              const message = verifyErr?.response?.data?.message;
              if (status === 409 && /already paid/i.test(message || '')) {
                // Razorpay's webhook confirmed it first
                await confirmPaymentLanded(order.id);
              } else if (!verifyErr?.response || status >= 500) {
                // Money may have been taken; the server's webhook will settle
                // it — keep checking instead of telling them it failed
                await confirmPaymentLanded(order.id, { poll: true });
              } else {
                toast.error(message || 'Payment could not be verified. Show this screen to staff.');
              }
              reject({ handled: true }); // one message only
            }
          },
          modal: {
            ondismiss: () => reject(new Error('dismissed')),
          },
        });
        rzp.open();
      });
    } catch (err) {
      if (err?.message !== 'dismissed' && !err?.handled) {
        toast.error(err?.response?.data?.message || 'Payment failed. Please try again.');
      }
    } finally {
      setPaying(null);
    }
  };

  // A new takeaway with an online advance: open checkout straight away (once
  // per order on this device) — like food apps, the order is placed on payment
  useEffect(() => {
    const due = orders.find((o) => o.advance_status === 'due' && o.advance_mode === 'online' && o.status === 'pending');
    if (!due || paying) return;
    const key = `dv_adv_open_${due.id}`;
    try { if (sessionStorage.getItem(key)) return; sessionStorage.setItem(key, '1'); } catch { return; }
    handlePay(due);
  }, [orders]); // eslint-disable-line react-hooks/exhaustive-deps

  // After a payment whose verify call failed: check whether the server has
  // recorded it (verify retry or Razorpay webhook). Polls ~1 min if asked.
  const confirmPaymentLanded = async (orderId, { poll = false } = {}) => {
    const toastId = poll ? toast.loading('Confirming your payment…') : undefined;
    for (let i = 0; i < (poll ? 12 : 1); i++) {
      if (i > 0) await new Promise((r) => setTimeout(r, 5000));
      try {
        const { data } = await getOrderStatus(slug, orderId);
        if (data.order?.payment_verified) {
          upsertOrder(slug, data.order);
          setOrders(loadOrders(slug));
          toast.success('Payment successful!', { id: toastId });
          return true;
        }
      } catch { /* keep trying */ }
    }
    toast.error('We could not confirm your payment yet. If money was deducted, show this screen to staff — it will be confirmed or refunded automatically.', { id: toastId, duration: 10000 });
    return false;
  };

  const handleShowTableBill = async () => {
    const dineInOrder = orders.find((o) => o.order_type === 'dine-in' && o.table_number);
    if (!dineInOrder) return;
    setLoadingBill(true);
    try {
      const customerName = dineInOrder.customer_name
        || (() => { try { return JSON.parse(localStorage.getItem(`session_${slug}`) || '{}').customer_name; } catch { return null; } })();
      const { data } = await getTableBill(slug, dineInOrder.table_number, customerName);
      setTableBill(data);
    } catch {
      toast.error('Could not load table bill');
    } finally {
      setLoadingBill(false);
    }
  };

  if (!initialized) {
    return (
      <div className="min-h-screen m-page-tint flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-brand-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  const activeCount = orders.filter((o) => !['paid', 'cancelled'].includes(o.status)).length;
  const allDone     = activeCount === 0 && orders.length > 0;
  const hasDineIn   = orders.some((o) => o.order_type === 'dine-in' && o.table_number);

  const startNewOrder = () => {
    localStorage.removeItem(`session_${slug}`);
    navigate(`/cafe/${slug}`, { replace: true });
  };

  return (
    <div className="min-h-screen m-page-tint px-4 py-8">

      {/* Order-placed success flash — shown for 2.5s after navigating from CartPage */}
      {showSuccessFlash && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm"
          onClick={() => setShowSuccessFlash(false)}
        >
          <div className="bg-white rounded-3xl shadow-2xl px-8 py-10 text-center max-w-xs mx-4 animate-scale-in">
            <div className="w-20 h-20 bg-green-100 text-green-600 rounded-full flex items-center justify-center mx-auto mb-4">
              <PartyPopper className="w-10 h-10" />
            </div>
            <h2 className="text-2xl font-black text-gray-900 mb-1">Order Placed!</h2>
            <p className="text-gray-500 text-sm">
              {cafeInfo?.name ? `Your order is now with ${cafeInfo.name}` : 'Your order is on its way to the kitchen'}
            </p>
            {(() => {
              const items = location.state?.order?.items;
              if (!items?.length) return null;
              const totalQty = items.reduce((s, i) => s + (i.quantity || 1), 0);
              const minWait = Math.max(5, totalQty * 4);
              const maxWait = minWait + 5;
              return (
                <div className="mt-3 inline-flex items-center gap-1.5 bg-green-50 text-green-700 text-xs font-semibold px-3 py-1.5 rounded-full">
                  <Timer className="w-3.5 h-3.5" />
                  <span>Est. wait: {minWait}–{maxWait} min</span>
                </div>
              );
            })()}
            <p className="text-xs text-gray-400 mt-3">Tap anywhere to track your order</p>
          </div>
        </div>
      )}

      <div className="max-w-sm mx-auto space-y-4">

        {/* Lost-connection warning — shown when socket exhausted all reconnect attempts */}
        {lostConnection && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-500 flex-shrink-0" />
            <div>
              <p className="text-amber-800 text-sm font-medium">Live updates paused</p>
              <p className="text-amber-600 text-xs mt-0.5">
                Connection lost. Your order status may be out of date.{' '}
                <button
                  className="underline font-medium"
                  onClick={() => { orders.forEach((o) => pollOrder(o)); }}
                >
                  Refresh
                </button>{' '}
                to get the latest.
              </p>
            </div>
          </div>
        )}

        {/* Header */}
        <div className="text-center mb-2">
          {allDone ? (
            <>
              {orders.every((o) => o.status === 'cancelled') ? (
                <>
                  <div className="w-16 h-16 rounded-full bg-gray-100 text-gray-500 flex items-center justify-center mx-auto mb-2"><Receipt className="w-8 h-8" /></div>
                  <h1 className="m-title text-2xl text-gray-900">Order cancelled</h1>
                  <p className="text-gray-500 text-sm mt-1">Nothing to pay. Want to order something else?</p>
                </>
              ) : (
                <>
                  <div className="w-16 h-16 rounded-full bg-green-50 text-green-600 flex items-center justify-center mx-auto mb-2"><HandHeart className="w-8 h-8" /></div>
                  <h1 className="m-title text-2xl text-gray-900">Thank You!</h1>
                  <p className="text-gray-500 text-sm mt-1">All done! We hope you had a great experience.</p>
                </>
              )}
              <button
                onClick={startNewOrder}
                className="mt-4 w-full py-3 rounded-xl bg-brand-500 hover:bg-brand-600 text-white font-bold text-sm transition-colors"
              >
                + New Order
              </button>
            </>
          ) : (
            <>
              {(() => {
                // The headline is the latest open order's state, not a generic title
                const h = trackHeadline(orders.find((o) => !['paid', 'cancelled'].includes(o.status)));
                return (
                  <>
                    <div className={`w-16 h-16 rounded-full ${h.tone} flex items-center justify-center mx-auto mb-2`}>
                      <h.Icon className={`w-8 h-8 ${h.spin ? 'animate-pulse' : ''}`} aria-hidden="true" />
                    </div>
                    <h1 className="m-title text-2xl text-gray-900" data-testid="track-headline">{h.title}</h1>
                    {h.sub && <p className="text-gray-600 text-sm mt-1">{h.sub}</p>}
                  </>
                );
              })()}
              <p className="text-gray-500 text-xs mt-1.5">
                {activeCount > 1 ? `${activeCount} active orders · ` : ''}
                {live
                  ? <span className="text-green-700 font-semibold"><span className="inline-block w-2 h-2 rounded-full bg-green-500 mr-1 align-middle animate-pulse" aria-hidden="true" />Live updates on</span>
                  : <span className="text-amber-700 font-semibold">Reconnecting — showing last known status</span>}
              </p>
              {hasDineIn && (
                <button
                  onClick={handleShowTableBill}
                  disabled={loadingBill}
                  className="mt-3 px-4 min-h-[36px] rounded-full bg-white border border-gray-200 text-gray-700 text-xs font-semibold hover:bg-gray-50 transition-colors disabled:opacity-60 inline-flex items-center gap-1.5"
                >
                  {loadingBill ? '…' : <><Receipt className="w-3.5 h-3.5" />{t('order.viewTableBill')}</>}
                </button>
              )}
              {/* Call waiter / request bill for the latest open dine-in order */}
              {(() => {
                const open = orders.find((o) => o.order_type === 'dine-in' && !['paid', 'cancelled'].includes(o.status));
                return open ? <div className="mt-3 max-w-sm mx-auto"><TableServiceButtons slug={slug} order={open} /></div> : null;
              })()}
            </>
          )}
        </div>

        {/* Order cards */}
        {orders.map((order) => {
          // Takeaway "served" = kitchen passed to counter → show as "Ready for Pickup"
          const displayStatus =
            order.order_type === 'takeaway' && order.status === 'served'
              ? 'ready'
              : order.status;
          const stage = order.order_type === 'delivery' && order.status !== 'cancelled' ? deliveryStage(order) : null;
          const statusInfo = stage === 'on_way' ? { icon: Motorbike, color: 'text-blue-700 bg-blue-50' }
            : stage === 'delivered' && order.status !== 'paid' ? { icon: CircleCheck, color: 'text-green-700 bg-green-50' }
            : stage === 'ready' ? { icon: Package, color: 'text-teal-700 bg-teal-50' }
            : STATUS_LABELS[displayStatus] || STATUS_LABELS.pending;
          const statusText = stage === 'on_way' ? 'On the way'
            : stage === 'delivered' && order.status !== 'paid' ? 'Delivered'
            : stage === 'ready' ? (order.driver_name ? 'Packed · rider coming' : 'Packed')
            : order.advance_status === 'due' && order.status === 'pending' ? 'Waiting for your payment'
            : t(`status.${STATUS_LABELS[displayStatus] ? displayStatus : 'pending'}`);
          const isPending    = order.status === 'pending';
          const isAccepted   = ['confirmed', 'preparing', 'ready', 'served'].includes(order.status);
          const isTerminal   = ['paid', 'cancelled'].includes(order.status);
          const isReady      = order.status === 'ready' ||
            (order.order_type === 'takeaway' && order.status === 'served');
          // Customer can pay online when food is served (dine-in) or ready (takeaway)
          // online_payments: platform switch on AND café payout account active
          const canPayOnline = cafeInfo?.online_payments && !order.advance_status && (
            (order.status === 'served' && order.order_type === 'dine-in') ||
            (order.status === 'ready'  && order.order_type === 'takeaway') ||
            order.status === 'ready'
          );
          const isPaying     = paying === order.id;

          return (
            <div key={order.id} className="card shadow-md">
              {/* Status + order number */}
              <div className="flex items-center justify-between mb-3">
                <div>
                  <p className="text-xs text-gray-400 font-medium tracking-wide">TOKEN</p>
                  <p className="font-black text-gray-900 text-3xl leading-none">{fmtToken(order.daily_order_number, order.order_type)}</p>
                </div>
                <span className={`badge ${statusInfo.color} px-3 py-1.5 text-sm inline-flex items-center gap-1.5`}>
                  <statusInfo.icon className="w-4 h-4 flex-shrink-0" />{statusText}
                </span>
              </div>

              <OrderProgress order={order} />

              {/* Meta */}
              <div className="flex gap-4 text-xs text-gray-600 mb-3 pb-3 border-b border-dashed border-gray-200">
                <div>
                  <span className="text-gray-400">Name</span>
                  <p className="font-medium">{order.customer_name}</p>
                </div>
                {order.order_type === 'delivery' ? (
                  <div className="min-w-0 flex-1">
                    <span className="text-gray-400">Deliver to</span>
                    <p className="font-medium truncate">{order.delivery_address || '—'}</p>
                  </div>
                ) : (
                <div>
                  <span className="text-gray-400">Table</span>
                  <p className="font-medium">{order.table_number}</p>
                  {order.order_type === 'dine-in' && order.table_verified === false && (
                    <p className="text-[11px] text-amber-700 mt-0.5">{t('order.staffConfirm')}</p>
                  )}
                </div>
                )}
                <div>
                  <span className="text-gray-400">Time</span>
                  <p className="font-medium">{fmtTime(order.created_at)}</p>
                </div>
              </div>

              {/* ETA banner */}
              {(() => {
                const etaMins = orderEtaMins(order.items, now);
                if (etaMins === null || isTerminal) return null;
                return (
                  <div className={`flex items-center gap-2 px-3 py-2 rounded-xl mb-3 text-sm font-semibold ${
                    etaMins <= 0 ? 'bg-teal-50 text-teal-700 border border-teal-200' :
                    etaMins <= 5 ? 'bg-orange-50 text-orange-700 border border-orange-200' :
                    'bg-blue-50 text-blue-700 border border-blue-100'
                  }`}>
                    {etaMins <= 0 ? <BellRing className="w-4 h-4 flex-shrink-0" /> : <Timer className="w-4 h-4 flex-shrink-0" />}
                    <span>{etaMins <= 0 ? 'Your order is almost ready!' : `Ready in ~${etaMins} min`}</span>
                  </div>
                );
              })()}

              {/* Items */}
              {order.items?.length > 0 && (
                <div className="space-y-1 mb-3">
                  {order.items.map((item) => {
                    const isCancelled = item.item_status === 'cancelled';
                    const itemStatusCfg = cafeInfo?.plan_tier === 'premium' && item.item_status && item.item_status !== 'pending'
                      ? ITEM_STATUS_LABELS[item.item_status]
                      : null;
                    const itemRemaining = itemRemainingMins(item, now);
                    return (
                      <div key={item.id}>
                        <div className="flex justify-between text-sm">
                          <span className={`text-gray-700 ${isCancelled || order.status === 'cancelled' ? 'line-through text-gray-400' : ''}`}>
                            {itemLabel(item)} × {item.quantity}
                          </span>
                          <span className={`font-medium ${isCancelled || order.status === 'cancelled' ? 'line-through text-gray-400' : ''}`}>
                            {isCancelled ? <span className="text-red-400 text-xs font-semibold">Unavailable</span> : c(item.subtotal)}
                          </span>
                        </div>
                        {/* Per-item status chip + ETA */}
                        <div className="flex items-center flex-wrap gap-1.5 mt-0.5">
                          {itemStatusCfg && (
                            <>
                              <span className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full ${itemStatusCfg.color}`}>
                                <itemStatusCfg.icon className="w-3 h-3" />{itemStatusCfg.label}
                              </span>
                              {isCancelled && item.cancellation_reason && (
                                <span className="text-[11px] text-red-500">— {item.cancellation_reason}</span>
                              )}
                            </>
                          )}
                          {itemRemaining !== null && (
                            <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${
                              itemRemaining <= 0 ? 'bg-teal-100 text-teal-700' :
                              itemRemaining <= 3 ? 'bg-red-100 text-red-600' :
                              'bg-orange-100 text-orange-600'
                            }`}>
                              {itemRemaining <= 0 ? <span className="inline-flex items-center gap-0.5"><Check className="w-3 h-3" />Almost ready</span> : `~${itemRemaining}m`}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Price breakdown — inclusive vs exclusive GST handled correctly so the
                  line items always SUM to the displayed total (no double-counting). */}
              <div className="border-t border-gray-200 pt-4 space-y-3 text-sm">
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
                          // Informational: italicized + indented, NOT added to total
                          <div className="pl-3 -mt-1 text-[11px] text-gray-400 italic">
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
                <div className="flex justify-between font-bold text-gray-900 pt-2 border-t border-gray-100">
                  {/* Paid ahead (e.g. a delivery paid at the counter) counts as paid
                      even while the order is still on its way */}
                  <span>{order.status === 'paid' || order.payment_verified
                    || parseFloat(order.amount_paid || 0) >= parseFloat(order.final_amount || order.total_amount) - 0.004
                    ? 'Total paid' : 'Total amount due'}</span>
                  <span className={order.status === 'cancelled' ? 'line-through text-gray-400' : ''}>
                    {c(order.final_amount || order.total_amount)}
                  </span>
                </div>
              </div>

              {/* Cancellation reason */}
              {order.status === 'cancelled' && order.cancellation_reason && (
                <div className="mt-3 bg-red-50 border border-red-200 rounded-xl px-3 py-2">
                  <p className="text-xs font-semibold text-red-700 mb-0.5">Reason for cancellation:</p>
                  <p className="text-sm text-red-700">{order.cancellation_reason}</p>
                </div>
              )}

              {order.status === 'cancelled' && order.refund_status && (
                <p className="mt-2 text-sm text-gray-600 bg-gray-50 border border-gray-200 rounded-xl px-3 py-2">
                  {order.refund_status === 'failed'
                    ? 'Refund could not be started automatically — the café will refund you.'
                    : 'Your payment is being refunded to the original method (usually 5–7 working days).'}
                </p>
              )}

              {/* Delivery status bar — only for delivery orders */}
              {order.order_type === 'delivery' && (
                <>
                  {order.delivery_code && !['delivered', 'failed'].includes(order.delivery_status) && order.status !== 'cancelled' && (
                    <div className="mb-3 rounded-2xl border-2 border-dashed border-gray-300 px-4 py-3 flex items-center justify-between gap-3" data-testid="delivery-code">
                      <div className="text-sm text-gray-700">
                        <p className="font-semibold text-gray-900">Delivery code</p>
                        <p className="text-xs text-gray-500">Tell this to the rider when your food arrives.</p>
                      </div>
                      <p className="text-3xl font-black tracking-[0.3em] text-gray-900 tabular-nums">{order.delivery_code}</p>
                    </div>
                  )}
                  <DeliveryStatusBar
                    unpaid={order.advance_status === 'due'}
                    deliveryStatus={order.delivery_status}
                    driverName={order.driver_name}
                    driverPhone={order.driver_phone}
                    deliveredAt={order.delivered_at}
                    deliveryFailedReason={order.delivery_failed_reason}
                    deliveryAddress={order.delivery_address}
                  />
                  {order.cafe_lat && order.delivery_lat && (
                    <div className="mt-3 rounded-2xl overflow-hidden shadow-sm">
                      <DeliveryMap
                        cafeLat={parseFloat(order.cafe_lat)}
                        cafeLng={parseFloat(order.cafe_lng)}
                        cafeLabel={cafeInfo?.name || 'Restaurant'}
                        customerLat={parseFloat(order.delivery_lat)}
                        customerLng={parseFloat(order.delivery_lng)}
                        deliveryAddress={order.delivery_address}
                        driverLat={driverPositions[order.id]?.lat ?? (order.driver_lat ? parseFloat(order.driver_lat) : undefined)}
                        driverLng={driverPositions[order.id]?.lng ?? (order.driver_lng ? parseFloat(order.driver_lng) : undefined)}
                        height="260px"
                      />
                    </div>
                  )}
                </>
              )}

              {/* Ready banners — only for non-delivery orders */}
              {isReady && order.order_type !== 'delivery' && (
                <div className="mt-3 bg-teal-50 border border-teal-200 rounded-xl px-3 py-2 text-xs text-teal-800 font-medium flex items-center gap-1.5">
                  <BellRing className="w-3.5 h-3.5 flex-shrink-0" />
                  {order.order_type === 'takeaway'
                    ? 'Your order is ready! Please collect at the counter.'
                    : 'Food is ready — your waiter is on the way!'}
                </div>
              )}

              {/* Actions */}
              <div className="mt-3 flex gap-2 flex-col">
                {/* Cancel — only for pending; disabled but visible while the
                    kitchen has it. Once it's ready/served there's nothing to say. */}
                {isPending && confirmCancel === order.id && cancelling !== order.id ? (
                  <div role="alertdialog" aria-label="Cancel this order?" className="rounded-xl border border-red-200 bg-red-50 p-3">
                    <p className="text-sm font-semibold text-red-700 text-center">Cancel this order?</p>
                    <div className="mt-2 flex gap-2">
                      <button onClick={() => setConfirmCancel(null)}
                        className="flex-1 min-h-[44px] rounded-xl bg-white border border-gray-200 text-gray-700 text-sm font-semibold">
                        Keep order
                      </button>
                      <button onClick={() => { setConfirmCancel(null); handleCancel(order); }}
                        className="flex-1 min-h-[44px] rounded-xl bg-red-600 text-white text-sm font-semibold">
                        Yes, cancel
                      </button>
                    </div>
                  </div>
                ) : isAccepted && ['confirmed', 'preparing'].includes(order.status) ? (
                  <p className="text-xs text-gray-500 flex items-center justify-center gap-1.5 py-1">
                    <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                    {order.status === 'confirmed' ? 'The café has accepted it, so it can no longer be cancelled' : 'Being prepared, so it can no longer be cancelled'}
                  </p>
                ) : isPending && (
                  <button
                    onClick={() => isPending && setConfirmCancel(order.id)}
                    disabled={isAccepted || cancelling === order.id}
                    title={isAccepted ? 'Order already accepted — cannot cancel' : ''}
                    className={`w-full min-h-[44px] rounded-xl border text-sm font-medium transition-colors inline-flex items-center justify-center gap-1.5
                      ${isAccepted
                        ? 'border-gray-200 text-gray-400 bg-gray-50 cursor-not-allowed'
                        : 'border-red-300 text-red-600 bg-white hover:bg-red-50 disabled:opacity-50'
                      }`}
                  >
                    {cancelling === order.id
                      ? 'Cancelling…'
                      : isAccepted
                        ? (order.status === 'confirmed'
                            ? <><Lock className="w-4 h-4" />Cannot cancel — the café has accepted it</>
                            : <><Lock className="w-4 h-4" />Cannot cancel — order is being prepared</>)
                        : 'Cancel Order'}
                  </button>
                )}

                {/* Takeaway advance: pay the café's UPI first — the kitchen only sees the order then */}
                {order.advance_status === 'due' && order.status !== 'cancelled' && (
                  <div className="rounded-xl border-2 border-brand-500 bg-brand-50 p-3 space-y-2" data-testid="advance-due">
                    <p className="text-sm font-bold text-gray-900">
                      Pay {c(order.advance_amount)} to place your order
                    </p>
                    <p className="text-xs text-gray-600">
                      {Number(order.advance_pct) === 100 ? 'Full payment.' : `Half now, ${c(Math.max(0, parseFloat(order.final_amount) - parseFloat(order.advance_amount)))} at pickup.`}
                      {' '}Unpaid orders are cancelled after 20 minutes.
                    </p>
                    {order.advance_mode === 'online' ? (
                      <>
                        <button onClick={() => handlePay(order)} disabled={isPaying} data-testid="advance-pay"
                          className="w-full min-h-[52px] py-3.5 rounded-xl bg-brand-500 hover:bg-brand-600 disabled:opacity-60 text-white text-base font-bold flex items-center justify-center gap-2">
                          {isPaying ? 'Processing…' : <><Lock className="w-5 h-5" />Pay {c(order.advance_amount)} securely</>}
                        </button>
                        <p className="text-[11px] text-center text-gray-500">UPI · Card · Netbanking — the order is placed the moment it succeeds</p>
                      </>
                    ) : canUpiPay(cafeInfo, parseFloat(order.advance_amount)) && (
                      <UpiPayBox slug={slug} cafe={cafeInfo} order={order} amount={parseFloat(order.advance_amount)} advance />
                    )}
                  </div>
                )}
                {order.advance_status === 'paid' && order.status !== 'cancelled' && (
                  <div className="flex flex-wrap gap-1.5" data-testid="advance-paid">
                    <span className="inline-flex items-center gap-1 text-xs font-semibold px-2 py-1 rounded-full bg-green-50 text-green-700 border border-green-200">
                      <Check className="w-3.5 h-3.5" />Paid {c(order.advance_amount)} · {order.advance_mode === 'online' ? 'Online' : `UPI to ${cafeInfo?.name || 'café'}`}
                    </span>
                    {parseFloat(order.final_amount) - parseFloat(order.amount_paid || 0) > 0.004 && (
                      <span className="inline-flex items-center gap-1 text-xs font-semibold px-2 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                        Due {c(parseFloat(order.final_amount) - parseFloat(order.amount_paid || 0))} at pickup
                      </span>
                    )}
                  </div>
                )}

                {/* Paid online, waiting for staff to close the order */}
                {(order.payment_verified || parseFloat(order.amount_paid) >= parseFloat(order.final_amount || order.total_amount)) && order.status !== 'paid' && order.status !== 'cancelled' && (
                  <p role="status" className="rounded-xl bg-green-50 border border-green-200 text-green-700 text-sm font-semibold text-center px-3 py-2.5 flex items-center justify-center gap-1.5">
                    <CreditCard className="w-4 h-4 flex-shrink-0" />{t('order.paidOnline')}
                  </p>
                )}

                {/* Pay Now — shown when food is ready/served and not yet paid */}
                {canPayOnline && !order.payment_verified && (
                  <div className="space-y-2">
                    {/* Payer-payee transparency — Razorpay requirement */}
                    <div className="flex items-center gap-2.5 bg-green-50 border border-green-200 rounded-xl px-3 py-2.5">
                      {cafeInfo?.logo_url ? (
                        <img src={cafeInfo.logo_url} alt={cafeInfo.name} className="w-8 h-8 rounded-lg object-cover flex-shrink-0" />
                      ) : (
                        <Lock className="w-5 h-5 text-green-600 flex-shrink-0" />
                      )}
                      <div>
                        <p className="text-xs text-green-700">Payment goes to</p>
                        <p className="text-sm font-bold text-green-900">{cafeInfo?.name || 'the café'}</p>
                      </div>
                    </div>
                    <button
                      onClick={() => handlePay(order)}
                      disabled={isPaying}
                      className="w-full min-h-[52px] py-3.5 rounded-xl bg-brand-500 hover:bg-brand-600 disabled:opacity-60 text-white text-base font-bold transition-colors flex items-center justify-center gap-2"
                    >
                      {isPaying ? (
                        <>
                          <svg className="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24">
                            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
                            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z"/>
                          </svg>
                          Processing…
                        </>
                      ) : <><Smartphone className="w-5 h-5" />{`Pay ${c(order.final_amount || order.total_amount)} via UPI`}</>}
                    </button>
                    <p className="text-[11px] text-center text-gray-500 mt-1.5">GPay · PhonePe · Paytm · BHIM · any UPI app</p>
                    <button
                      type="button"
                      onClick={() => handlePay(order, { preferUpi: false })}
                      disabled={isPaying}
                      className="w-full min-h-[44px] mt-1 text-sm font-semibold text-gray-600 underline disabled:opacity-60"
                    >
                      Card / other payment methods
                    </button>
                  </div>
                )}

                {/* Counter payment — the default while online payment is off */}
                {/* Pay the café straight by UPI (exact amount) + "I've paid" for the cashier to confirm */}
                {!canPayOnline && isAccepted && order.status !== 'cancelled' && !order.payment_verified && !(parseFloat(order.amount_paid) >= parseFloat(order.final_amount || order.total_amount)) && (
                  canUpiPay(cafeInfo, parseFloat(order.final_amount || order.total_amount)) ? (
                    <UpiPayBox slug={slug} cafe={cafeInfo} order={order} />
                  ) : (
                    <p className="rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-sm font-semibold text-center px-3 py-2.5 flex items-center justify-center gap-1.5">
                      <Banknote className="w-4 h-4 flex-shrink-0" />{t(order.order_type === 'delivery' ? 'order.payRider' : 'order.payAtCounter', { amount: c(order.final_amount || order.total_amount) })}
                    </p>
                  )
                )}

                {/* Cashback: what this order earned (or what a free account would have) */}
                {order.status === 'paid' && parseFloat(order.credits_earned || 0) > 0 && (
                  <p className="rounded-xl bg-green-50 border border-green-200 text-green-800 text-sm font-semibold text-center px-3 py-2.5">
                    <Coins className="w-4 h-4 inline-block align-[-3px] mr-1.5" />You earned {c(order.credits_earned)} DineVerse credits — use them at any café
                  </p>
                )}
                {order.status === 'paid' && !getCustomer() && cafeInfo?.growth?.cashback && (
                  <Link to={`/account?from=${slug}&mode=signup`}
                    className="block rounded-xl bg-green-50 border border-green-200 text-green-800 text-sm text-center px-3 py-2.5">
                    <Coins className="w-4 h-4 inline-block align-[-3px] mr-1.5" />Sign up and get <b>{cafeInfo.growth.cashback.percent}% back</b> on every order at any DineVerse café →
                  </Link>
                )}

                {/* Digital receipt — only after payment */}
                {order.status === 'paid' && (
                  <button
                    onClick={() => setReceiptOrder(order)}
                    className="w-full py-2 rounded-xl bg-blue-500 hover:bg-blue-600 text-white text-xs font-bold transition-colors inline-flex items-center justify-center gap-1.5"
                  >
                    <Receipt className="w-3.5 h-3.5" />View Receipt
                  </button>
                )}

                {/* Rate — for paid orders not yet rated */}
                {order.status === 'paid' && !rated.has(order.id) && (
                  <button
                    onClick={() => setRatingOrder(order)}
                    className="w-full py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-700 text-xs font-semibold hover:bg-amber-100 transition-colors inline-flex items-center justify-center gap-1.5"
                  >
                    <Star className="w-3.5 h-3.5" fill="currentColor" />Rate your experience
                  </button>
                )}

                {isTerminal && (
                  <button
                    onClick={() => handleDismiss(order.id)}
                    className="py-2 px-3 rounded-xl border border-gray-200 text-gray-400 text-xs font-medium bg-white hover:bg-gray-50 transition-colors"
                  >
                    Dismiss
                  </button>
                )}
              </div>

              {/* Customer chat */}
              <CustomerChatWidget order={order} slug={slug} socketRef={socketRef} />
            </div>
          );
        })}

        {/* Order more (the header has "+ New Order" once everything is done) */}
        {!allDone && <button
          onClick={() => navigate(`/cafe/${slug}/menu`)}
          className="btn-primary w-full inline-flex items-center justify-center gap-1.5"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />Order more items
        </button>}

        <p className="text-center text-xs text-gray-400">
          Orders are saved on this device. Status updates in real time.
        </p>
        <p className="text-center text-xs text-gray-300 pb-4">
          Powered by <span className="text-brand-400">DineVerse</span>
        </p>
      </div>

      {/* Rating prompt — auto-shown when any order is paid */}
      {ratingOrder && !rated.has(ratingOrder.id) && (
        <RatingModal
          order={ratingOrder}
          slug={slug}
          onDone={(orderId) => {
            const next = new Set([...rated, orderId]);
            setRated(next);
            localStorage.setItem('dv_rated', JSON.stringify([...next]));
            setRatingOrder(null);
          }}
          onSkip={() => setRatingOrder(null)}
        />
      )}

      {/* Digital receipt modal */}
      {receiptOrder && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 px-4 pb-4"
          onClick={(e) => { if (e.target === e.currentTarget) setReceiptOrder(null); }}
        >
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm overflow-hidden max-h-[90vh] flex flex-col">
            {/* Café header */}
            <div className="bg-brand-600 text-white text-center px-5 pt-5 pb-4 flex-shrink-0">
              {cafeInfo?.logo_url && (
                <img src={cafeInfo.logo_url} alt={cafeInfo.name} className="w-12 h-12 rounded-xl mx-auto mb-2 object-cover" />
              )}
              <p className="font-bold text-base">{cafeInfo?.name || 'Café'}</p>
              {cafeInfo?.address && <p className="text-xs text-brand-200 mt-0.5">{cafeInfo.address}</p>}
              {cafeInfo?.gst_number && <p className="text-xs text-brand-200 mt-0.5">GSTIN: {cafeInfo.gst_number}</p>}
            </div>

            <div className="overflow-y-auto flex-1 px-5 py-4 space-y-4">
              {/* Order meta */}
              <div className="flex justify-between text-xs text-gray-500">
                <span>Token {fmtToken(receiptOrder.daily_order_number, receiptOrder.order_type)}</span>
                <span>{new Date(receiptOrder.created_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
              </div>
              <div className="flex justify-between text-xs text-gray-500">
                <span className="inline-flex items-center gap-1">{receiptOrder.order_type === 'takeaway' ? <><ShoppingBag className="w-3.5 h-3.5" />Takeaway</> : receiptOrder.order_type === 'delivery' ? <><Motorbike className="w-3.5 h-3.5" />Delivery</> : <><UtensilsCrossed className="w-3.5 h-3.5" />{receiptOrder.table_number}</>}</span>
                <span>Customer: {receiptOrder.customer_name}</span>
              </div>

              {/* Items */}
              <div className="border-t border-dashed border-gray-200 pt-3 space-y-1.5">
                {(receiptOrder.items || []).map((item, i) => (
                  <div key={i} className={`flex justify-between text-sm ${item.item_status === 'cancelled' ? 'line-through text-gray-400' : ''}`} data-cancelled={item.item_status === 'cancelled' || undefined}>
                    <span className={item.item_status === 'cancelled' ? '' : 'text-gray-700'}>{itemLabel(item)} × {item.quantity}{item.item_status === 'cancelled' && <span className="no-underline ml-1 text-xs text-red-500">(cancelled)</span>}</span>
                    <span className={item.item_status === 'cancelled' ? '' : 'font-medium text-gray-900'}>{c(item.subtotal)}</span>
                  </div>
                ))}
              </div>

              {/* Totals — inclusive vs exclusive GST handled correctly */}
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

      {/* Table bill modal */}
      {tableBill && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 px-4 pb-4"
          onClick={(e) => { if (e.target === e.currentTarget) setTableBill(null); }}
        >
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm overflow-hidden max-h-[85vh] flex flex-col">
            <div className="h-1 bg-brand-500 rounded-t-2xl flex-shrink-0" />
            <div className="px-5 pt-4 pb-2 flex items-center justify-between flex-shrink-0">
              <div>
                <h3 className="font-bold text-gray-900">Table Bill</h3>
                <p className="text-xs text-gray-400">{tableBill.table_number} · {tableBill.cafe_name}</p>
              </div>
              <button onClick={() => setTableBill(null)} aria-label="Close" className="p-1.5 hover:bg-gray-100 rounded-lg text-gray-400"><X className="w-5 h-5" /></button>
            </div>
            <div className="overflow-y-auto flex-1 px-5 pb-4 space-y-3">
              {(tableBill.orders || []).map((order, i) => (
                <div key={order.id} className="border border-gray-100 rounded-xl p-3">
                  <p className="text-xs font-semibold text-gray-500 mb-1.5">
                    Order {fmtToken(order.daily_order_number, order.order_type)} · {fmtTime(order.created_at)}
                  </p>
                  {(order.items || []).map((item, j) => (
                    <div key={j} className={`flex justify-between text-sm py-0.5 ${item.item_status === 'cancelled' ? 'line-through text-gray-400' : 'text-gray-700'}`} data-cancelled={item.item_status === 'cancelled' || undefined}>
                      <span>{itemLabel(item)} × {item.quantity}{item.item_status === 'cancelled' && <span className="ml-1 text-xs text-red-500">(cancelled)</span>}</span>
                      <span>{c(item.subtotal)}</span>
                    </div>
                  ))}
                  <div className="pt-2 space-y-1 text-sm">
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
                        <span>Delivery fee</span>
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
                    <div className="flex justify-between text-xs text-gray-500 mt-1.5 pt-1.5 border-t border-dashed border-gray-100">
                      <span className="font-semibold">Order total</span>
                      <span className="font-semibold">{c(order.final_amount || order.total_amount)}</span>
                    </div>
                  </div>
                </div>
              ))}
              <div className="bg-gray-50 rounded-xl px-4 py-3 space-y-1">
                {tableBill.combined_tip > 0 && (
                  <div className="flex justify-between text-sm text-gray-500">
                    <span>Tips</span>
                    <span>{c(tableBill.combined_tip)}</span>
                  </div>
                )}
                <div className="flex justify-between font-bold text-gray-900 text-base">
                  <span>Total ({(tableBill.orders || []).length} order{(tableBill.orders || []).length !== 1 ? 's' : ''})</span>
                  <span>{c(tableBill.combined_total)}</span>
                </div>
              </div>
              <SplitCalculator
                total={parseFloat(tableBill.combined_total) || 0}
                mine={(tableBill.orders || []).filter((o) => orders.some((m) => m.id === o.id))
                  .reduce((sum, o) => sum + parseFloat(o.final_amount || o.total_amount || 0), 0)}
                tableLabel={tableBill.table_number}
                cafeName={tableBill.cafe_name}
                c={c}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Split the table bill (customer) ──────────────────────────
// Equal split for N friends + "your orders" (what this phone ordered), with a
// share sheet so the payer can send everyone their part.
function SplitCalculator({ total, mine, tableLabel, cafeName, c }) {
  const { t } = useT();
  const [people, setPeople] = useState(2);
  if (!total) return null;
  const each = Math.ceil((total / people) * 100) / 100; // round up so shares cover the bill
  const share = async () => {
    const text = `${cafeName} · ${tableLabel}\nBill total: ${c(total)}\nSplit ${people} ways: ${c(each)} each`;
    try {
      if (navigator.share) await navigator.share({ title: 'Our bill', text });
      else { await navigator.clipboard.writeText(text); toast.success('Copied — paste it in your group chat'); }
    } catch { /* share cancelled */ }
  };
  return (
    <div className="mt-4 rounded-xl border border-gray-200 p-3 space-y-3">
      <p className="text-sm font-bold text-gray-800 flex items-center gap-1.5"><Divide className="w-4 h-4" />{t('split.title')}</p>
      <div className="flex items-center justify-between">
        <span className="text-sm text-gray-600">{t('split.people')}</span>
        <div className="flex items-center gap-2">
          <button type="button" aria-label="Fewer people" disabled={people <= 2} onClick={() => setPeople((n) => n - 1)}
            className="w-10 h-10 rounded-full bg-gray-100 text-lg font-bold disabled:opacity-40">−</button>
          <span className="w-6 text-center font-bold tabular-nums" aria-live="polite">{people}</span>
          <button type="button" aria-label="More people" disabled={people >= 20} onClick={() => setPeople((n) => n + 1)}
            className="w-10 h-10 rounded-full bg-gray-100 text-lg font-bold disabled:opacity-40">+</button>
        </div>
      </div>
      <div className="flex justify-between text-base font-bold text-gray-900">
        <span>{t('split.each')}</span><span>{c(each)}</span>
      </div>
      {mine > 0 && mine < total && (
        <div className="flex justify-between text-sm text-gray-600">
          <span>{t('split.mine')}</span><span>{c(mine)}</span>
        </div>
      )}
      <button type="button" onClick={share} className="w-full min-h-[44px] rounded-xl border-2 border-brand-500 text-brand-600 text-sm font-bold">
        {t('split.share')}
      </button>
    </div>
  );
}

// ─── Customer Chat Widget ─────────────────────────────────────
function CustomerChatWidget({ order, slug, socketRef }) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [unread, setUnread] = useState(0);
  const bottomRef = useRef(null);
  const loadedRef = useRef(false);

  // Load messages when chat is opened
  useEffect(() => {
    if (!open || loadedRef.current) return;
    loadedRef.current = true;
    getCustomerMessages(slug, order.id)
      .then(({ data }) => setMessages(data.messages || []))
      .catch(() => {});
  }, [open, slug, order.id]);

  // Listen for new messages via socket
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

  // Reset unread when opened
  useEffect(() => { if (open) setUnread(0); }, [open]);

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages, open]);

  const handleSend = async () => {
    const msg = text.trim();
    if (!msg || sending) return;
    setSending(true);
    try {
      await postCustomerMessage(slug, order.id, msg);
      setText('');
      // Do NOT append here — backend broadcasts via socket to order:<id>
      // and the socket handler (with dedup) adds it. Appending from the API
      // response too causes the message to appear twice.
    } catch { /* silent */ }
    finally { setSending(false); }
  };

  return (
    <div className="mt-3 border-t border-dashed border-gray-200 pt-3">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-2 min-h-[40px] text-xs font-medium text-gray-500 hover:text-brand-600 transition-colors"
      >
        <span className="inline-flex items-center gap-1.5"><MessageCircle className="w-3.5 h-3.5" />Chat with café</span>
        {unread > 0 && (
          <span className="bg-red-500 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full">
            {unread}
          </span>
        )}
        <span className="text-gray-300"><ChevronDown className={`inline-block w-4 h-4 align-[-3px] transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" /></span>
      </button>

      {open && (
        <div className="mt-2 rounded-xl border border-gray-200 overflow-hidden bg-gray-50">
          <div className="px-3 py-2 space-y-1.5 max-h-48 overflow-y-auto">
            {messages.length === 0 && (
              <p className="text-xs text-gray-400 text-center py-3">
                Have a question about your order? Send a message to the café.
              </p>
            )}
            {messages.map((m) => (
              <div key={m.id} className={`flex ${m.sender_type === 'customer' ? 'justify-end' : 'justify-start'}`}>
                <div className={`max-w-[85%] px-3 py-2 rounded-xl text-xs leading-snug ${
                  m.sender_type === 'customer'
                    ? 'bg-brand-500 text-white rounded-br-none'
                    : 'bg-white border border-gray-200 text-gray-800 rounded-bl-none shadow-sm'
                }`}>
                  {m.sender_type === 'owner' && (
                    <span className="block text-[10px] font-bold text-brand-600 mb-0.5">Café</span>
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
              placeholder="Ask a question about your order…"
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

// ─── Delivery Status Bar ───────────────────────────────────────
const DELIVERY_STEPS = [
  { key: 'pending',          icon: Hourglass, label: 'Order received'    },
  { key: 'assigned',         icon: Motorbike, label: 'Driver assigned'   },
  { key: 'picked_up',        icon: Package, label: 'Picked up'         },
  { key: 'out_for_delivery', icon: Motorbike, label: 'On the way'        },
  { key: 'delivered',        icon: CircleCheck, label: 'Delivered'         },
];

function DeliveryStatusBar({ unpaid, deliveryStatus, driverName, driverPhone, deliveredAt, deliveryFailedReason, deliveryAddress }) {
  if (!deliveryStatus) {
    return (
      <div className="mt-3 bg-blue-50 border border-blue-200 rounded-xl px-3 py-2 text-xs text-blue-700 flex items-center gap-1.5">
        <Motorbike className="w-3.5 h-3.5 flex-shrink-0" />Delivery order · {deliveryAddress || 'Address on file'}
      </div>
    );
  }

  if (deliveryStatus === 'failed') {
    return (
      <div className="mt-3 bg-red-50 border border-red-200 rounded-xl px-3 py-2 text-xs text-red-700">
        <p className="font-semibold flex items-center gap-1.5"><CircleX className="w-3.5 h-3.5 flex-shrink-0" />Delivery could not be completed</p>
        {deliveryFailedReason && <p className="mt-0.5">{deliveryFailedReason}</p>}
      </div>
    );
  }

  const currentIdx = DELIVERY_STEPS.findIndex((s) => s.key === deliveryStatus);

  return (
    <div className="mt-3 bg-blue-50 border border-blue-200 rounded-xl px-3 py-3">
      {/* Steps live in the progress bar above; this card is the rider */}
      <div className="hidden">
        {DELIVERY_STEPS.map((step, i) => (
          <div key={step.key} className="flex flex-col items-center gap-0.5 flex-1">
            <div className={`w-7 h-7 rounded-full flex items-center justify-center text-sm transition-all ${
              i <= currentIdx ? 'bg-brand-500 text-white' : 'bg-gray-200 text-gray-400'
            }`}>
              <step.icon className="w-4 h-4" />
            </div>
            <span className={`text-[9px] text-center leading-tight ${i <= currentIdx ? 'text-brand-700 font-semibold' : 'text-gray-400'}`}>
              {step.label}
            </span>
          </div>
        ))}
      </div>

      {/* Current status message */}
      <p className="text-xs text-blue-800 font-medium text-center">
        {deliveryStatus === 'assigned' ? 'Rider assigned — will pick up your order soon'
          : deliveryStatus === 'pending' ? (unpaid ? 'We find a rider once your payment is confirmed' : 'Finding a rider…')
          : deliveryStatus === 'delivered'
          ? `Delivered${deliveredAt ? ` at ${fmtClock(deliveredAt)}` : ''}!`
          : DELIVERY_STEPS[currentIdx]?.label || deliveryStatus}
      </p>

      {/* Driver info — show once assigned */}
      {driverName && (
        <div className="mt-2 flex items-center justify-between bg-white rounded-lg px-3 py-2 text-xs">
          <span className="text-gray-600 inline-flex items-center gap-1.5"><Motorbike className="w-3.5 h-3.5 flex-shrink-0" /><span><span className="font-medium">{driverName}</span> · your rider</span></span>
          {driverPhone && deliveryStatus !== 'delivered' && (
            <a href={`tel:${driverPhone}`} className="px-3 py-2 -my-1 rounded-lg bg-brand-500 text-white font-semibold inline-flex items-center gap-1.5">
              <Phone className="w-3.5 h-3.5" />Call
            </a>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Rating Modal ─────────────────────────────────────────────
function RatingModal({ order, slug, onDone, onSkip }) {
  const [rating, setRating] = useState(0);
  const [hovered, setHovered] = useState(0);
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async () => {
    if (!rating) return;
    setSubmitting(true);
    try {
      await submitRating(slug, order.id, { rating, comment: comment.trim() });
      toast.success('Thank you for your feedback!');
      onDone(order.id);
    } catch {
      toast.error('Could not submit rating. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 px-4 pb-6">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm overflow-hidden">
        <div className="h-1 bg-gradient-to-r from-yellow-400 to-orange-400 rounded-t-2xl" />
        <div className="p-6 space-y-4">
          <div className="text-center">
            <div className="w-14 h-14 rounded-full bg-amber-50 text-amber-500 flex items-center justify-center mx-auto mb-2"><Star className="w-7 h-7" fill="currentColor" /></div>
            <h3 className="font-bold text-gray-900 text-lg">How was your experience?</h3>
            <p className="text-sm text-gray-500 mt-1">Rate your order {fmtToken(order.daily_order_number, order.order_type)}</p>
          </div>

          {/* Stars */}
          <div className="flex justify-center gap-2">
            {[1, 2, 3, 4, 5].map((star) => (
              <button
                key={star}
                onMouseEnter={() => setHovered(star)}
                onMouseLeave={() => setHovered(0)}
                onClick={() => setRating(star)}
                aria-label={`${star} star${star !== 1 ? 's' : ''}`}
                className="text-4xl transition-transform hover:scale-110 active:scale-95"
              >
                <Star className={`w-9 h-9 ${(hovered || rating) >= star ? 'text-yellow-400' : 'text-gray-200'}`} fill="currentColor" />
              </button>
            ))}
          </div>
          {rating > 0 && (
            <p className="text-center text-sm font-medium text-gray-600">
              {['', 'Poor', 'Fair', 'Good', 'Great', 'Excellent!'][rating]}
            </p>
          )}

          {/* Comment */}
          <textarea
            className="input resize-none text-sm"
            rows={2}
            placeholder="Tell us more (optional)..."
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />

          <div className="flex gap-2">
            <button
              onClick={handleSubmit}
              disabled={!rating || submitting}
              className="flex-1 py-3 rounded-xl bg-brand-500 hover:bg-brand-600 disabled:opacity-40 text-white font-bold text-sm transition-colors"
            >
              {submitting ? 'Sending...' : 'Submit Rating'}
            </button>
            <button
              onClick={onSkip}
              className="px-4 py-3 rounded-xl border border-gray-200 text-gray-400 text-sm hover:bg-gray-50 transition-colors"
            >
              Skip
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
