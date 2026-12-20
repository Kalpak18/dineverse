import { useState, useEffect, useCallback, useRef } from 'react';
import { getOrders, updateOrderStatus, updateItemStatus } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useSocketIO, playNotificationSound } from '../../hooks/useSocketIO';
import { useLatestRequest, isStale } from '../../hooks/useLatestRequest';
import { fmtToken, fmtTime } from '../../utils/formatters';
import PageHint from '../../components/PageHint';
import LoadingSpinner from '../../components/LoadingSpinner';
import toast from 'react-hot-toast';
import { ConciergeBell, CookingPot, UtensilsCrossed, StickyNote, CircleDot, Zap, CircleCheck, RefreshCw, Plus } from 'lucide-react';
import { TableStatusBadge, TableConfirmButton } from '../../components/TableConfirm';
import ServiceRequestsPanel from '../../components/ServiceRequestsPanel';
import { tableName } from '../../utils/tableName';
import OrderPad from '../../components/OrderPad';
import { printFullKot } from '../../utils/printKot';
import { offlineKot } from '../../utils/offlineBilling';

const ACTIVE_STATUSES = ['pending', 'confirmed', 'preparing', 'ready'];
const OVERDUE_MS = 25 * 60 * 1000;

function useTimer() {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);
  return now;
}

const STATUS_LABEL = {
  pending:   { text: 'Waiting',   color: 'text-yellow-400 bg-yellow-900/40' },
  confirmed: { text: 'Accepted',  color: 'text-blue-400   bg-blue-900/40'   },
  preparing: { text: 'Cooking',   color: 'text-orange-400 bg-orange-900/40' },
  ready:     { text: 'READY',      color: 'text-teal-300  bg-teal-900/60 font-bold' },
};

// "3" → "TABLE 3"; "Table 3" / "Patio — Table 3" stay as they are (no "TABLE Table 3")
const tableLabel = (t) => tableName(t).toUpperCase();
const placeOf = (o) => (o.order_type === 'dine-in' ? tableName(o.table_number) : fmtToken(o.daily_order_number, o.order_type));

export default function WaiterPage() {
  const { cafe } = useAuth();
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [serving, setServing] = useState({});
  // Order pad: null | { addTo?: order } — the waiter takes an order at the table
  const [pad, setPad] = useState(null);
  const placedAt = useRef(0);
  // An order kept offline reached the server: show the server's copy instead
  useEffect(() => {
    const onSynced = (e) => {
      const { order, localId } = e.detail || {};
      if (!localId || !order?.id) return;
      placedAt.current = Date.now();
      setOrders((prev) => [...prev.filter((o) => o.id !== localId && o.id !== order.id), order]);
    };
    window.addEventListener('dv:offline-synced', onSynced);
    return () => window.removeEventListener('dv:offline-synced', onSynced);
  }, []);
  const now = useTimer();

  const latest = useLatestRequest();
  const fetchOrders = useCallback(async () => {
    try {
      const { data } = await latest(getOrders({ limit: 200 }));
      setOrders((data.orders || []).filter((o) => ACTIVE_STATUSES.includes(o.status)));
    } catch (err) {
      if (!isStale(err)) toast.error('Could not load orders — check your connection.');
    } finally {
      setLoading(false);
    }
  }, [latest]);

  useEffect(() => { fetchOrders(); }, [fetchOrders]);

  // What the waiter must act on: food reaching the pass. Keep a mirror of the
  // list so a status change can be compared with what was there before.
  const ordersRef = useRef(orders);
  useEffect(() => { ordersRef.current = orders; }, [orders]);
  const burst = useRef({ ready: [], fresh: 0, t: null });
  useEffect(() => () => clearTimeout(burst.current.t), []);
  const resetBurstSoon = () => {
    clearTimeout(burst.current.t);
    burst.current.t = setTimeout(() => { burst.current = { ready: [], fresh: 0, t: null }; }, 6000);
  };
  const readyCount = (o) => (o?.items || []).filter((i) => i.item_status === 'ready').length;
  // Served: that table leaves the "ready to serve" note (gone when none are left)
  const clearReady = (order) => {
    const b = burst.current;
    const name = placeOf(order);
    const had = b.ready.includes(name);
    b.ready = b.ready.filter((n) => n !== name);
    if (!b.ready.length) { toast.dismiss('waiter-ready'); return; }
    if (!had) return;
    toast(b.ready.length > 1 ? `Ready to serve: ${b.ready.join(', ')}` : `${b.ready[0]} is ready to serve`,
      { id: 'waiter-ready', icon: <ConciergeBell className="w-5 h-5 flex-shrink-0" />, position: 'bottom-center', duration: 6000, style: { background: '#0f766e', color: '#fff', fontWeight: 700 } });
  };

  const alertReady = (order) => {
    const b = burst.current;
    const name = placeOf(order);
    if (!b.ready.includes(name)) b.ready.push(name);
    resetBurstSoon();
    playNotificationSound();
    navigator.vibrate?.([200, 100, 200]);
    toast(b.ready.length > 1 ? `Ready to serve: ${b.ready.join(', ')}` : `${name} is ready to serve`,
      { id: 'waiter-ready', icon: <ConciergeBell className="w-5 h-5 flex-shrink-0" />, position: 'bottom-center', duration: 6000, style: { background: '#0f766e', color: '#fff', fontWeight: 700 } });
  };

  useSocketIO(
    cafe?.id,
    (order) => {
      if (!ACTIVE_STATUSES.includes(order.status)) return;
      const exists = ordersRef.current.some((o) => o.id === order.id);
      setOrders((prev) => (prev.some((o) => o.id === order.id)
        ? prev.map((o) => o.id === order.id ? { ...o, ...order } : o)
        : [order, ...prev]));
      if (!exists && Date.now() - placedAt.current > 4000) {
        // Quiet, merged note at the bottom: new orders go to the kitchen first,
        // and a rush used to stack a pop-up per order over the header
        burst.current.fresh += 1;
        resetBurstSoon();
        toast(burst.current.fresh > 1 ? `${burst.current.fresh} new orders sent to the kitchen` : 'New order sent to the kitchen',
          { id: 'waiter-new', icon: <CookingPot className="w-5 h-5 flex-shrink-0 text-orange-500" />, position: 'bottom-center', duration: 3000 });
      }
    },
    (updated) => {
      const before = ordersRef.current.find((o) => o.id === updated.id);
      if (before && ACTIVE_STATUSES.includes(updated.status || before.status)) {
        const after = { ...before, ...updated };
        if ((after.status === 'ready' && before.status !== 'ready') ||
            (after.status !== 'ready' && readyCount(after) > readyCount(before))) alertReady(after);
      }
      setOrders((prev) => {
        // Updates without a status (table moves, rider events) only merge
        if (updated.status && !ACTIVE_STATUSES.includes(updated.status)) {
          const gone = prev.find((o) => o.id === updated.id);
          if (gone) clearReady(gone);
          return prev.filter((o) => o.id !== updated.id);
        }
        return prev.map((o) => o.id === updated.id ? { ...o, ...updated } : o);
      });
    },
    null,
    { onReconnect: fetchOrders } // catch up on anything missed while not connected
  );

  // Staff confirmed / moved a party's table
  const applyTableChange = ({ order_ids, table_number }) => setOrders((prev) =>
    prev.map((o) => (order_ids.includes(o.id) ? { ...o, table_number, table_verified: true } : o)));

  const handleOrderServe = async (orderId) => {
    setServing((s) => ({ ...s, [orderId]: true }));
    try {
      await updateOrderStatus(orderId, 'served');
      const done = ordersRef.current.find((o) => o.id === orderId);
      if (done) clearReady(done);
      setOrders((prev) => prev.filter((o) => o.id !== orderId));
      toast.success('Order marked as served', { position: 'bottom-center' });
    } catch {
      toast.error('Failed — try again');
    } finally {
      setServing((s) => ({ ...s, [orderId]: false }));
    }
  };

  // A customer's order nobody has accepted yet: the waiter can send it to
  // the kitchen (after that the customer can no longer cancel it)
  const [accepting, setAccepting] = useState({});
  const handleAccept = async (orderId) => {
    setAccepting((s) => ({ ...s, [orderId]: true }));
    try {
      const { data } = await updateOrderStatus(orderId, 'confirmed');
      setOrders((prev) => prev.map((o) => (o.id === orderId ? { ...o, ...(data?.order || { status: 'confirmed' }) } : o)));
      toast.success('Accepted: sent to the kitchen', { position: 'bottom-center' });
    } catch (e) {
      toast.error(e?.response?.data?.message || 'Could not accept, try again');
    } finally {
      setAccepting((s) => ({ ...s, [orderId]: false }));
    }
  };

  const handleItemServe = async (orderId, itemId) => {
    try {
      const { data } = await updateItemStatus(orderId, itemId, 'served');
      setOrders((prev) => prev.map((o) => o.id === orderId ? { ...o, ...data.order } : o));
    } catch (e) {
      const msg = e?.response?.data?.message || '';
      if (msg.toLowerCase().includes('premium')) {
        toast.error('Per-item serving requires Kitchen Pro. Use "Mark All Served" instead.');
      } else {
        toast.error('Failed to mark item served');
      }
    }
  };

  const byTime = (a, b) => new Date(a.created_at) - new Date(b.created_at);

  // All items ready → waiter can serve the whole order at once
  const readyOrders = orders
    .filter((o) => o.status === 'ready')
    .sort(byTime);

  // Individual KDS mode: some items are ready, others still cooking →
  // waiter serves only the ready items; cannot mark the whole order done yet
  const partialOrders = orders
    .filter((o) => o.status !== 'ready' && o.kitchen_mode === 'individual' &&
      (o.items || []).some((i) => i.item_status === 'ready'))
    .sort(byTime);

  // Nothing ready yet — waiter just needs visibility
  const inKitchenOrders = orders
    .filter((o) => o.status !== 'ready' &&
      !(o.kitchen_mode === 'individual' && (o.items || []).some((i) => i.item_status === 'ready')))
    .sort(byTime);
  // One card per dine-in table: later rounds ("more items") sit inside it
  const kitchenGroups = [];
  inKitchenOrders.forEach((o) => {
    const key = o.order_type === 'dine-in' ? `t:${o.table_number}` : o.id;
    const g = kitchenGroups.find((x) => x.key === key);
    if (g) g.rounds.push(o); else kitchenGroups.push({ key, rounds: [o] });
  });

  if (loading) return <LoadingSpinner />;

  return (
    <div className="h-full flex flex-col bg-gray-950 text-white -m-4 md:-m-6 min-h-screen">
      <PageHint
        storageKey="dv_hint_waiter"
        title="Waiter View — track all live orders and mark ready dishes as served"
        items={[
          { icon: ConciergeBell, text: 'Ready orders glow teal at the top — these need to be delivered now. Tap "Mark All Served" once you\'ve placed everything on the table.' },
          { icon: CookingPot, text: 'In-progress orders (Accepted / Cooking) are shown below so you know what\'s coming and can plan your trips.' },
          { icon: UtensilsCrossed, text: 'Kitchen Pro: tap "Serve" on individual items if only part of an order is ready. The order closes automatically when everything is served.' },
          { icon: StickyNote, text: 'Check the amber notes box for special requests (extra spice, allergies) before delivering.' },
          { icon: CircleDot, text: 'Red border = order waiting over 25 minutes. Prioritise these.' },
        ]}
        tip="Keep this page open on your floor device. Orders update in real time — you\'ll see them the moment kitchen marks them ready."
      />

      {/* Header */}
      <div className="px-3 py-2 bg-gray-900 border-b border-gray-800 flex items-center justify-between flex-shrink-0">
        <div className="flex items-center gap-2 flex-shrink-0">
          <UtensilsCrossed className="w-5 h-5 text-brand-400" />
          <h1 className="font-bold text-sm md:text-base">Waiter</h1>
          <span className="hidden sm:inline text-xs text-gray-500">{cafe?.name}</span>
        </div>
        <div className="flex items-center justify-end flex-wrap gap-1.5 whitespace-nowrap">
          {readyOrders.length > 0 && (
            <span className="text-xs font-bold bg-teal-600 text-white px-2 py-0.5 rounded-full animate-pulse">
              {readyOrders.length} ready
            </span>
          )}
          {partialOrders.length > 0 && (
            <span className="text-xs font-bold bg-orange-700 text-white px-2 py-0.5 rounded-full">
              {partialOrders.length} partial
            </span>
          )}
          {inKitchenOrders.length > 0 && (
            <span className="text-xs font-medium bg-gray-700 text-gray-300 px-2 py-0.5 rounded-full">
              {inKitchenOrders.length} in kitchen
            </span>
          )}
          <button type="button" onClick={() => setPad({})} className="min-h-[40px] px-3 rounded-lg text-sm font-bold bg-brand-500 hover:bg-brand-600 text-white touch-manipulation">
            <Plus className="w-4 h-4 inline-block align-[-3px] mr-1" aria-hidden="true" />Take order
          </button>
          <button onClick={fetchOrders} aria-label="Refresh" className="w-10 h-10 rounded-lg flex items-center justify-center bg-gray-800 text-gray-300 hover:bg-gray-700 transition-colors touch-manipulation">
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="px-3 md:px-4 pt-3 empty:hidden"><ServiceRequestsPanel dark /></div>

      {orders.length === 0 ? (
        <div className="flex flex-col items-center justify-center flex-1 py-24 text-gray-600">
          <div className="w-16 h-16 rounded-full bg-gray-800 text-gray-500 flex items-center justify-center mb-4"><UtensilsCrossed className="w-8 h-8" /></div>
          <p className="text-lg font-medium text-gray-500">All clear — no active orders</p>
          <p className="text-sm text-gray-600 mt-1">Orders appear here as soon as they come in.</p>
          <button type="button" onClick={() => setPad({})} className="mt-5 min-h-[48px] px-6 rounded-xl bg-brand-500 text-white font-bold"><Plus className="w-4 h-4 inline-block align-[-3px] mr-1" aria-hidden="true" />Take an order</button>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-3 md:p-4 space-y-5">

          {/* ── Ready to serve ── */}
          {readyOrders.length > 0 && (
            <section>
              <p className="text-xs font-bold text-teal-400 uppercase tracking-widest mb-2 px-1 flex items-center gap-1.5"><ConciergeBell className="w-3.5 h-3.5" />Ready to Serve ({readyOrders.length})</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                {readyOrders.map((order) => {
                  const overdue = (now - new Date(order.created_at).getTime()) > OVERDUE_MS;
                  const isIndividual = order.kitchen_mode === 'individual';
                  const readyItems = isIndividual
                    ? (order.items || []).filter((i) => i.item_status === 'ready')
                    : (order.items || []);
                  const isServingThis = serving[order.id];

                  return (
                    <div key={order.id} className={`rounded-xl border-l-4 p-3 bg-teal-950/40 ${overdue ? 'border-red-500' : 'border-teal-400'}`}>
                      <div className="flex items-center justify-between mb-1">
                        <span className="font-bold text-white text-xl">
                          {order.order_type === 'dine-in' ? tableLabel(order.table_number) : fmtToken(order.daily_order_number, order.order_type)}
                        </span>
                        <span className="inline-flex items-center gap-1 text-[10px] text-teal-300 bg-teal-900/60 px-2 py-0.5 rounded-full font-bold">
                          <ConciergeBell className="w-3 h-3" />READY
                        </span>
                      </div>
                      <div className="flex items-center gap-2 mb-3">
                        <div className="min-w-0 flex-1">
                          <p className="text-sm text-gray-300 truncate">
                            {order.added_to_order_id ? '+ More items' : order.customer_name}{(order.added_to_order_id || order.customer_name) && ' · '}<span className="text-xs text-gray-500">{fmtTime(order.created_at)}</span>
                          </p>
                          <TableStatusBadge order={order} dark />
                        </div>
                        <button type="button" onClick={() => setPad({ addTo: order })} aria-label={`Add items to ${placeOf(order)}`}
                          className="flex-shrink-0 min-h-[44px] px-3 rounded-xl text-xs font-bold bg-brand-500 text-white touch-manipulation"><Plus className="w-4 h-4 inline-block align-[-3px] mr-1" aria-hidden="true" />Items</button>
                        <TableConfirmButton order={order} className="flex-shrink-0" onDone={applyTableChange} />
                      </div>

                      <div className="space-y-1.5 mb-3">
                        {readyItems.map((item) => (
                          <div key={item.id} className="flex items-center gap-2 bg-teal-900/30 rounded-lg px-2 py-1.5">
                            <span className="w-6 h-6 rounded bg-teal-800 flex items-center justify-center text-xs font-bold text-white flex-shrink-0">{item.quantity}</span>
                            <span className="flex-1 text-sm font-semibold text-teal-100">{item.item_name}</span>
                            {isIndividual && (
                              <button
                                onClick={() => handleItemServe(order.id, item.id)}
                                className="min-h-[40px] px-4 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white text-sm font-bold transition-colors flex-shrink-0 touch-manipulation"
                              >
                                Serve
                              </button>
                            )}
                          </div>
                        ))}
                      </div>

                      {order.notes && (
                        <p className="text-xs text-amber-400 mb-2 bg-amber-950/30 rounded px-2 py-1"><StickyNote className="inline-block w-3.5 h-3.5 mr-1 -mt-0.5 align-middle" />{order.notes}</p>
                      )}

                      {/* Mark All Served — always shown for ready orders regardless of kitchen mode */}
                      <button
                        onClick={() => handleOrderServe(order.id)}
                        disabled={isServingThis}
                        className="w-full min-h-[48px] rounded-lg text-base font-bold bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white transition-colors inline-flex items-center justify-center gap-2"
                      >
                        {isServingThis ? '…' : <><CircleCheck className="w-5 h-5" />{order.order_type === 'dine-in' ? 'Mark All Served' : 'Handed over'}</>}
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* ── Partial ready (individual KDS — some items at the pass, rest still cooking) ── */}
          {partialOrders.length > 0 && (
            <section>
              <p className="text-xs font-bold text-orange-400 uppercase tracking-widest mb-2 px-1 flex items-center gap-1.5"><Zap className="w-3.5 h-3.5" />Items Ready — Deliver Now ({partialOrders.length})</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                {partialOrders.map((order) => {
                  const overdue = (now - new Date(order.created_at).getTime()) > OVERDUE_MS;
                  const readyItems    = (order.items || []).filter((i) => i.item_status === 'ready');
                  const cookingItems  = (order.items || []).filter((i) => !['ready','served','cancelled'].includes(i.item_status));
                  return (
                    <div key={order.id} className={`rounded-xl border-l-4 p-3 bg-orange-950/30 ${overdue ? 'border-red-500' : 'border-orange-500'}`}>
                      <div className="flex items-center justify-between mb-1">
                        <span className="font-bold text-white text-xl">
                          {order.order_type === 'dine-in' ? tableLabel(order.table_number) : fmtToken(order.daily_order_number, order.order_type)}
                        </span>
                        <span className="text-[10px] text-orange-300 bg-orange-900/60 px-2 py-0.5 rounded-full font-bold">PARTIAL</span>
                      </div>
                      <div className="flex items-center gap-2 mb-2">
                        <div className="min-w-0 flex-1">
                          <p className="text-sm text-gray-300 truncate">
                            {order.added_to_order_id ? '+ More items' : order.customer_name}{(order.added_to_order_id || order.customer_name) && ' · '}<span className="text-xs text-gray-500">{fmtTime(order.created_at)}</span>
                          </p>
                          <TableStatusBadge order={order} dark />
                        </div>
                        <button type="button" onClick={() => setPad({ addTo: order })} aria-label={`Add items to ${placeOf(order)}`}
                          className="flex-shrink-0 min-h-[44px] px-3 rounded-xl text-xs font-bold bg-brand-500 text-white touch-manipulation"><Plus className="w-4 h-4 inline-block align-[-3px] mr-1" aria-hidden="true" />Items</button>
                        <TableConfirmButton order={order} className="flex-shrink-0" onDone={applyTableChange} />
                      </div>

                      {readyItems.length > 0 && (
                        <>
                          <p className="text-[10px] text-orange-400 font-semibold uppercase mb-1">Deliver now</p>
                          <div className="space-y-1.5 mb-2">
                            {readyItems.map((item) => (
                              <div key={item.id} className="flex items-center gap-2 bg-orange-900/30 rounded-lg px-2 py-1.5">
                                <span className="w-6 h-6 rounded bg-orange-800 flex items-center justify-center text-xs font-bold text-white flex-shrink-0">{item.quantity}</span>
                                <span className="flex-1 text-sm font-semibold text-orange-100">{item.item_name}</span>
                                <button
                                  onClick={() => handleItemServe(order.id, item.id)}
                                  className="min-h-[40px] px-4 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white text-sm font-bold transition-colors flex-shrink-0 touch-manipulation"
                                >
                                  Serve
                                </button>
                              </div>
                            ))}
                          </div>
                        </>
                      )}

                      {cookingItems.length > 0 && (
                        <>
                          <p className="text-[10px] text-gray-500 font-semibold uppercase mb-1">Still cooking</p>
                          <div className="space-y-1 mb-2">
                            {cookingItems.map((item) => (
                              <div key={item.id} className="flex items-center gap-2 opacity-50">
                                <span className="text-xs text-gray-600 w-5 text-right">{item.quantity}×</span>
                                <span className="text-xs text-gray-500">{item.item_name}</span>
                              </div>
                            ))}
                          </div>
                        </>
                      )}

                      {order.notes && (
                        <p className="text-xs text-amber-400 mt-1 bg-amber-950/30 rounded px-2 py-1"><StickyNote className="inline-block w-3.5 h-3.5 mr-1 -mt-0.5 align-middle" />{order.notes}</p>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* ── In kitchen ── */}
          {inKitchenOrders.length > 0 && (
            <section>
              <p className="text-xs font-bold text-gray-500 uppercase tracking-widest mb-2 px-1 flex items-center gap-1.5"><CookingPot className="w-3.5 h-3.5" />In Kitchen ({kitchenGroups.length})</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                {kitchenGroups.map(({ key, rounds }) => {
                  const order = rounds.find((o) => !o.added_to_order_id) || rounds[0];
                  const overdue = (now - new Date(rounds[0].created_at).getTime()) > OVERDUE_MS;
                  // The table shows its least advanced round (what's still to come)
                  const RANK = ['pending', 'confirmed', 'preparing'];
                  const slowest = rounds.reduce((a, o) => (RANK.indexOf(o.status) < RANK.indexOf(a.status) ? o : a), rounds[0]);
                  const cfg = STATUS_LABEL[slowest.status] || {};
                  return (
                    <div key={key} className={`rounded-xl border-l-4 p-3 bg-gray-900/60 ${overdue ? 'border-red-700' : 'border-gray-700'} opacity-80`}>
                      <div className="flex items-center justify-between mb-1">
                        <span className="font-bold text-gray-200 text-xl">
                          {order.order_type === 'dine-in' ? tableLabel(order.table_number) : fmtToken(order.daily_order_number, order.order_type)}
                        </span>
                        <span className={`text-[10px] px-2 py-0.5 rounded-full ${cfg.color}`}>{cfg.text}</span>
                      </div>
                      <div className="flex items-center gap-2 mb-2">
                        <div className="min-w-0 flex-1">
                          <p className="text-sm text-gray-400 truncate">
                            {order.customer_name}{order.customer_name && ' · '}<span className="text-xs text-gray-600">{fmtTime(order.created_at)}</span>
                          </p>
                          <TableStatusBadge order={order} dark />
                        </div>
                        <button type="button" onClick={() => setPad({ addTo: order })} aria-label={`Add items to ${placeOf(order)}`}
                          className="flex-shrink-0 min-h-[44px] px-3 rounded-xl text-xs font-bold bg-brand-500 text-white touch-manipulation"><Plus className="w-4 h-4 inline-block align-[-3px] mr-1" aria-hidden="true" />Items</button>
                        <TableConfirmButton order={order} className="flex-shrink-0" onDone={applyTableChange} />
                      </div>
                      {rounds.map((r, idx) => (
                        <div key={r.id} className={idx ? 'mt-2 pt-2 border-t border-gray-800' : ''}>
                          {idx > 0 && <p className="text-[11px] text-gray-500 mb-1"><Plus className="w-4 h-4 inline-block align-[-3px] mr-1" aria-hidden="true" />More items · {fmtTime(r.created_at)}{r.status !== slowest.status ? ` · ${(STATUS_LABEL[r.status] || {}).text || r.status}` : ''}</p>}
                          <div className="space-y-1">
                            {(r.items || []).map((item) => (
                              <div key={item.id} className="flex items-center gap-2">
                                <span className="text-xs text-gray-500 w-5 text-right flex-shrink-0">{item.quantity}×</span>
                                <span className="text-xs text-gray-400">{item.item_name}</span>
                              </div>
                            ))}
                          </div>
                          {r.notes && (
                            <p className="text-xs text-amber-500 mt-2 bg-amber-950/20 rounded px-2 py-1"><StickyNote className="inline-block w-3.5 h-3.5 mr-1 -mt-0.5 align-middle" />{r.notes}</p>
                          )}
                          {r.status === 'pending' && (
                            <button type="button" onClick={() => handleAccept(r.id)} disabled={!!accepting[r.id]}
                              className="mt-2 w-full min-h-[44px] rounded-xl bg-green-600 hover:bg-green-700 text-white text-sm font-bold touch-manipulation disabled:opacity-60 inline-flex items-center justify-center gap-1.5">
                              <CircleCheck className="w-4 h-4" />{accepting[r.id] ? 'Accepting…' : 'Accept order'}
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      )}
      {pad && (
        <OrderPad
          floor
          addTo={pad.addTo || null}
          onClose={() => setPad(null)}
          onPlaced={(order, { offline } = {}) => {
            setPad(null);
            placedAt.current = Date.now();
            // No internet: the kitchen screen can't see it yet — print / share the KOT
            if (offline) {
              printFullKot(offlineKot(order), cafe?.name, order);
              setOrders((prev) => [...prev, order]);
              return;
            }
            if (pad.addTo) return; // the kitchen gets a new KOT; this card already shows the table
            if (order && ACTIVE_STATUSES.includes(order.status))
              setOrders((prev) => (prev.some((o) => o.id === order.id) ? prev : [order, ...prev]));
          }}
        />
      )}
    </div>
  );
}
