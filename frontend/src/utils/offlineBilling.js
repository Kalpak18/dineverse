// Offline billing for the counter: when the internet drops, orders, extra
// rounds and payments are kept on this device (localStorage) and sent to the
// server in order once it's back. The server's client_order_id makes a resend
// safe (it returns the order it already made), and a payment on an order that
// is already paid counts as done.
//
// Local orders look like server orders (so every screen can show them) with
// id "off-…" and _offline: true. They are priced here exactly like the server
// prices a staff order: dish + size + add-ons, GST from the café settings, no
// automatic offer (the server skips it for orders marked offline).
import { createStaffOrder, addItemsToOrder, recordPayment } from '../services/api';

const k = (cafeId, name) => `dv_off_${name}_${cafeId}`;
const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const write = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* storage full */ } };
const changed = () => window.dispatchEvent(new Event('dv:offline-changed'));

// ── Saved copies (menu, tables, open orders) for opening the screen offline
export const saveCopy = (cafeId, name, data) => cafeId && write(k(cafeId, `copy_${name}`), data);
export const readCopy = (cafeId, name) => (cafeId ? read(k(cafeId, `copy_${name}`), null) : null);

// No answer at all (not a refusal from the server) = no connection
export const isNetworkError = (err) => !!err && !err.response && err.code !== 'ERR_CANCELED';
export const isLocalId = (id) => typeof id === 'string' && id.startsWith('off-');

// ── Queue + local orders
export const pending = (cafeId) => read(k(cafeId, 'queue'), []);
export const localOrders = (cafeId) => read(k(cafeId, 'orders'), []);
const saveQueue = (cafeId, q) => { write(k(cafeId, 'queue'), q); changed(); };
const saveLocal = (cafeId, list) => { write(k(cafeId, 'orders'), list); changed(); };
const failed = (cafeId) => read(k(cafeId, 'failed'), []);
export const failedOps = failed;
export const clearFailed = (cafeId) => { write(k(cafeId, 'failed'), []); changed(); };

const r2 = (n) => Math.round(n * 100) / 100;
// Same maths as the server (orderController: tax inclusive / on top)
export function priceOrder(lines, cafe) {
  const total = r2(lines.reduce((s, l) => s + l.unitPrice * l.qty, 0));
  const rate = parseInt(cafe?.gst_rate || 0, 10) || 0;
  let tax = 0;
  let final = total;
  if (rate > 0) {
    if (cafe?.tax_inclusive) tax = parseFloat((total * rate / (100 + rate)).toFixed(2));
    else { tax = parseFloat((total * rate / 100).toFixed(2)); final = r2(total + tax); }
  }
  return { total_amount: cafe?.tax_inclusive || !rate ? total : r2(total + tax), tax_amount: tax, tax_rate: rate, final_amount: final };
}

let seq = Number(localStorage.getItem('dv_off_seq') || 0);
const nextNo = () => { seq += 1; try { localStorage.setItem('dv_off_seq', String(seq)); } catch { /* */ } return seq; };
// Two counters offline at once must not print the same bill number: each
// device has its own two-letter code (OFF-K7-3 here, OFF-P2-3 on the other)
function deviceCode() {
  let d = null;
  try { d = localStorage.getItem('dv_off_dev'); } catch { /* */ }
  if (!d || !/^[A-Z0-9]{2}$/.test(d)) {
    const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    d = chars[Math.floor(Math.random() * chars.length)] + chars[Math.floor(Math.random() * chars.length)];
    try { localStorage.setItem('dv_off_dev', d); } catch { /* */ }
  }
  return d;
}

// A new order or a round, kept on this device until it syncs.
//   body: what would have been sent (createStaffOrder / addItemsToOrder body)
//   lines: the pad lines (for names and prices); parent: order a round is added to
export function saveOfflineOrder({ cafe, body, lines, parent = null, table = null }) {
  const no = nextNo();
  const id = `off-${Date.now().toString(36)}-${no}`;
  const ref = `OFF-${deviceCode()}-${no}`;
  const at = new Date().toISOString();
  const price = priceOrder(lines, cafe);
  const orderType = parent ? parent.order_type : body.order_type;
  const order = {
    id,
    _offline: true,
    order_number: ref,
    daily_order_number: ref,
    status: 'confirmed',
    source: 'staff',
    order_type: orderType,
    table_id: parent ? parent.table_id || null : body.table_id || null,
    table_number: parent ? parent.table_number : orderType === 'dine-in' ? (table?.label || '') : 'Takeaway',
    table_verified: true,
    customer_name: parent ? parent.customer_name : (body.customer_name || (orderType === 'takeaway' ? 'Walk-in' : 'Table guest')),
    customer_phone: parent ? parent.customer_phone : body.customer_phone || null,
    added_to_order_id: parent ? (parent.added_to_order_id || parent.id) : null,
    notes: body.notes || null,
    ...price,
    discount_amount: 0, tip_amount: 0, delivery_fee: 0, platform_fee: 0, platform_fee_rate: 0,
    amount_paid: 0,
    created_at: at,
    updated_at: at,
    items: lines.map((l, i) => ({
      id: `${id}-${i}`,
      item_name: l.item.name,
      variant_name: l.variant?.name || null,
      selected_modifiers: l.mods.map((m) => ({ option_name: m.option_name, price: m.price })),
      quantity: l.qty,
      unit_price: l.unitPrice,
      subtotal: r2(l.unitPrice * l.qty),
      item_status: 'pending',
    })),
  };
  saveLocal(cafe.id, [...localOrders(cafe.id), order]);
  saveQueue(cafe.id, [...pending(cafe.id), parent
    ? { kind: 'add', localId: id, parentId: parent.id, body: { ...body, offline: true, offline_ref: ref, offline_at: at } }
    : { kind: 'order', localId: id, body: { ...body, offline: true, offline_ref: ref, offline_at: at } }]);
  return order;
}

// A payment taken with no internet (on a local or a server order).
// Returns the order as it should now look on screen.
export function saveOfflinePayment({ cafeId, order, mode, cashReceived, splits, billTotal, close }) {
  const paid = { ...order, amount_paid: order.final_amount, payment_mode: mode, paid_at: new Date().toISOString(), _offlinePaid: true,
    status: close || ['ready', 'served'].includes(order.status) ? 'paid' : order.status };
  if (isLocalId(order.id)) saveLocal(cafeId, localOrders(cafeId).map((o) => (o.id === order.id ? paid : o)));
  else saveLocal(cafeId, [...localOrders(cafeId).filter((o) => o.id !== order.id), { ...paid, _serverPaidOffline: true }]);
  saveQueue(cafeId, [...pending(cafeId), { kind: 'pay', orderId: order.id, mode, cash: cashReceived ?? null, splits: splits || null, billTotal: billTotal || null, close: !!close, at: paid.paid_at }]);
  return paid;
}

// Sends everything waiting, oldest first. Stops at the first network error
// (still offline); a refusal from the server is set aside for the manager.
//   onSynced(serverOrder, localId) — replace the local copy on screen
let running = null;
export function syncOffline(cafeId, onSynced) {
  if (running) return running;
  running = (async () => {
    let q = pending(cafeId);
    const ids = read(k(cafeId, 'ids'), {}); // local id → server id
    let sent = 0;
    while (q.length) {
      const op = q[0];
      try {
        if (op.kind === 'order' || op.kind === 'add') {
          const parentId = op.kind === 'add' ? (ids[op.parentId] || op.parentId) : null;
          if (parentId && isLocalId(parentId)) throw Object.assign(new Error('parent not synced'), { response: { status: 409 } });
          const { data } = op.kind === 'add' ? await addItemsToOrder(parentId, op.body) : await createStaffOrder(op.body);
          ids[op.localId] = data.order.id;
          write(k(cafeId, 'ids'), ids);
          // A payment taken offline on this order rides along on the next ops
          const local = localOrders(cafeId).find((o) => o.id === op.localId);
          saveLocal(cafeId, localOrders(cafeId).filter((o) => o.id !== op.localId));
          onSynced?.(data.order, op.localId, local);
          window.dispatchEvent(new CustomEvent('dv:offline-synced', { detail: { order: data.order, localId: op.localId } }));
        } else if (op.kind === 'pay') {
          const id = ids[op.orderId] || op.orderId;
          try {
            const { data } = await recordPayment(id, {
              payment_mode: op.mode, cash_received: op.cash, payment_splits: op.splits, bill_total: op.billTotal, close: op.close,
              ...(op.at ? { offline: true, paid_at: op.at } : {}),
            });
            onSynced?.(data.order, null);
            window.dispatchEvent(new CustomEvent('dv:offline-synced', { detail: { order: data.order, localId: null } }));
          } catch (err) {
            if (err?.response?.status !== 409) throw err; // 409 = already paid: done
          }
          saveLocal(cafeId, localOrders(cafeId).filter((o) => o.id !== op.orderId));
        }
        sent += 1;
      } catch (err) {
        if (isNetworkError(err) || (err?.response?.status >= 500)) break; // try again later
        // Refused (e.g. a dish was removed from the menu meanwhile): keep it for review
        write(k(cafeId, 'failed'), [...failed(cafeId), { ...op, error: err?.response?.data?.message || err.message, at: new Date().toISOString() }]);
        if (op.localId) saveLocal(cafeId, localOrders(cafeId).filter((o) => o.id !== op.localId));
      }
      q = q.slice(1);
      saveQueue(cafeId, q);
    }
    const result = { sent, left: q.length };
    window.dispatchEvent(new CustomEvent('dv:offline-sync-result', { detail: result }));
    return result;
  })().finally(() => { running = null; });
  return running;
}

// Runs on every business screen (OwnerLayout): sends what's waiting every
// 10 s, when the browser says it's back online, and on "Sync now"
export const requestSync = () => window.dispatchEvent(new Event('dv:offline-sync-now'));
export function startOfflineSync(cafeId, onDone) {
  const run = async () => {
    if (!pending(cafeId).length) return;
    const r = await syncOffline(cafeId);
    if (r.sent && !r.left) onDone?.(r.sent);
  };
  run();
  const t = setInterval(run, 10000);
  window.addEventListener('online', run);
  window.addEventListener('dv:offline-sync-now', run);
  return () => { clearInterval(t); window.removeEventListener('online', run); window.removeEventListener('dv:offline-sync-now', run); };
}

// The KOT for an order made offline (the kitchen screen can't see it yet)
export const offlineKot = (order) => ({
  slip_number: order.daily_order_number,
  table_number: order.order_type === 'dine-in' ? order.table_number : null,
  customer_name: order.customer_name,
  items: order.items,
});
