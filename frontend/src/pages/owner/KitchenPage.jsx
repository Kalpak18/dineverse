import { useState, useEffect, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Check, Bell, Minus, Plus, ChevronRight } from 'lucide-react';
import { getKitchenOrders, getOrderById, updateOrderStatus, updateItemStatus, acceptOrder, rejectOrder, acceptItem, rejectItem, cancelOrderItem, setItemPrepTime } from '../../services/api';
import { itemRemainingMins, orderEtaMins, orderHasPrepTime, fmtMins } from '../../utils/prepTime';
import { useAuth } from '../../context/AuthContext';
import { useSocketIO, playNotificationSound, SOUND_PREF_KEY, soundIsLocked, unlockSound } from '../../hooks/useSocketIO';
import { useLatestRequest, isStale } from '../../hooks/useLatestRequest';
import { useReliableAction, SavingPill } from '../../hooks/useReliableAction';
import { printDocument } from '../../utils/printWindow';
import { fmtToken, fmtTime } from '../../utils/formatters';
import { STATUS_CONFIG, getNextStatus, getActionLabel } from '../../constants/statusConfig';
import { getApiError } from '../../utils/apiError';
import TicketRail, { itemOnStation } from '../../components/kds/TicketRail';
import toast from 'react-hot-toast';
import { tableName } from '../../utils/tableName';
import { announceNewOrder } from '../../utils/voiceAlerts';
import { SoldOutButton } from '../../components/FloorTools';
import { rushFirst } from '../../utils/kitchenFlags';
import { KitchenBadges, KitchenNote } from '../../components/kds/KitchenFlags';
import Icon, { VegMark } from '../../components/ui/Icon';
import NavIcon from '../../components/NavIcon';

const KDS_TOAST = { background: '#1f2937', color: '#fff' };

// A round added later to an order (staff "Add items" or the customer ordering more)
const AddedTag = ({ order }) => (order.added_to_order_id
  ? <span className="ml-1.5 inline-block text-[10px] font-black px-1.5 py-0.5 rounded bg-amber-400 text-gray-950 align-middle">ADDED</span>
  : null);

function esc(s) { return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
function itemDetails(item) {
  const parts = [];
  if (item?.variant_name) parts.push(`Variant: ${item.variant_name}`);
  const mods = Array.isArray(item?.selected_modifiers)
    ? item.selected_modifiers.map((m) => m.option_name).filter(Boolean)
    : [];
  if (mods.length) parts.push(`Add-ons: ${mods.join(', ')}`);
  return parts.join(' | ');
}

function printKitchenToken(order, cafeName, servedItems = null) {
  const num = String(order.daily_order_number).padStart(2, '0');
  const isTakeaway = order.order_type === 'takeaway';
  const isDelivery = order.order_type === 'delivery';
  const now = new Date();
  const timeStr = now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  const dateStr = now.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });

  let itemsToPrint = order.items || [];
  if (order.kitchen_mode === 'individual' && servedItems) {
    itemsToPrint = itemsToPrint.filter(item => servedItems.includes(item.id));
  }

  const itemRows = itemsToPrint.map((i) => {
    const details = itemDetails(i);
    return `<tr><td class="qty">${esc(i.quantity)}</td><td class="item">${esc(i.item_name)}${details ? `<div class="mods">${esc(details)}</div>` : ''}</td></tr>`;
  }).join('');

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"/>
<style>
  * { margin:0; padding:0; box-sizing:border-box; }
  body { font-family:'Courier New',monospace; width:80mm; margin:0 auto; padding:6mm 4mm 10mm; background:#fff; color:#000; }
  .cafe-name { text-align:center; font-size:11px; text-transform:uppercase; letter-spacing:1px; color:#555; margin-bottom:4px; }
  .token-box { border:3px solid #000; border-radius:6px; text-align:center; padding:8px 4px 6px; margin:0 0 6px; }
  .token-label { font-size:9px; font-weight:bold; letter-spacing:3px; text-transform:uppercase; color:#777; margin-bottom:2px; }
  .token-num { font-size:52px; font-weight:900; letter-spacing:3px; line-height:1; }
  .type-badge { display:inline-block; margin-top:4px; font-size:12px; font-weight:bold; letter-spacing:1px; border:1.5px solid #000; border-radius:20px; padding:2px 10px; }
  .sep { border:none; border-top:1px dashed #aaa; margin:5px 0; }
  .sep-solid { border:none; border-top:1.5px solid #000; margin:5px 0; }
  .meta { font-size:10px; color:#444; margin-bottom:4px; }
  table { width:100%; border-collapse:collapse; margin:4px 0; }
  .qty { width:28px; font-size:16px; font-weight:900; vertical-align:middle; padding:3px 4px 3px 0; }
  .item { font-size:14px; font-weight:bold; vertical-align:middle; padding:3px 0; }
  .mods { font-size:10px; font-weight:bold; color:#333; line-height:1.35; margin-top:1px; }
  .notes { font-size:11px; color:#c00; font-weight:bold; margin-top:4px; padding:3px 5px; border:1px dashed #c00; border-radius:4px; }
  @media print { @page { size:80mm auto; margin:0; } body { padding:4mm 3mm 10mm; } }
</style>
</head>
<body>
  <div class="cafe-name">${esc(cafeName || 'Kitchen')}</div>
  <div class="token-box">
    <div class="token-label">Serving Slip · Ready for Service</div>
    <div class="token-num">${isTakeaway ? `TK ${num}` : isDelivery ? `D ${num}` : `#${num}`}</div>
    <div class="type-badge">${isTakeaway ? 'TAKEAWAY' : isDelivery ? 'DELIVERY' : esc(tableName(order.table_number).toUpperCase())}</div>
  </div>
  <div class="meta">${esc(order.customer_name)} · ${dateStr} ${timeStr}</div>
  <hr class="sep-solid"/>
  <table><tbody>${itemRows}</tbody></table>
  <hr class="sep"/>
  ${order.notes ? `<div class="notes">${esc(order.notes)}</div>` : ''}
</body>
</html>`;

  const receipt = [
    { text: cafeName || 'Kitchen', align: 'center' },
    { text: 'SERVING SLIP - READY', align: 'center', bold: true },
    { text: isTakeaway ? `TK ${num}` : isDelivery ? `D ${num}` : `#${num}`, align: 'center', bold: true, big: true },
    { text: isTakeaway ? 'TAKEAWAY' : isDelivery ? 'DELIVERY' : tableName(order.table_number).toUpperCase(), align: 'center', bold: true },
    { left: order.customer_name || '', right: `${dateStr} ${timeStr}` },
    { rule: '-' },
    ...itemsToPrint.map((i) => ({ qty: i.quantity, name: i.item_name, note: itemDetails(i), bold: true })),
    order.notes && { rule: '-' },
    order.notes && { text: `NOTE: ${order.notes}`, bold: true },
  ].filter(Boolean);
  printDocument(html, { title: 'Serving slip', receipt });
}

const OVERDUE_MS = 20 * 60 * 1000;       // 20 min = overdue
const STALE_MS   = 2 * 60 * 60 * 1000;  // 2 hours = stale test data, don't pulse

function useTimer() {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 15000); // refresh every 15s (was 30s)
    return () => clearInterval(id);
  }, []);
  return now;
}

function elapsedMins(createdAt, now) {
  return Math.floor((now - new Date(createdAt).getTime()) / 60000);
}

function elapsed(createdAt, now) {
  const mins = elapsedMins(createdAt, now);
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins}m`;
  // Cap display at 99m — orders older than that are stale test data
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h >= 2) return '99m+';
  return `${h}h${m}m`;
}

// Returns Tailwind classes for timer badge based on urgency.
// Orders older than 2 hours are almost certainly stale test data — don't pulse them.
function timerCls(createdAt, now) {
  const mins = elapsedMins(createdAt, now);
  if (mins >= 120) return 'bg-gray-800 text-gray-500'; // stale test data
  if (mins < 10) return 'bg-gray-800 text-gray-300';
  if (mins < 20) return 'bg-amber-400 text-gray-950 font-bold';
  return 'bg-red-600 text-white font-bold';
}

// Age of a ticket: grey while fresh, amber from 10 min, red from 20 min.
function TimerPill({ since, now, className = '' }) {
  const iso = typeof since === 'number' ? new Date(since).toISOString() : since;
  return (
    <span className={`inline-flex items-center gap-1 text-xs tabular-nums px-2 py-0.5 rounded-full flex-shrink-0 ${timerCls(iso, now)} ${className}`}
      title="Time since the order came in">
      <Icon name="clock" className="w-3.5 h-3.5" strokeWidth={2.2} />
      {elapsed(iso, now)}
    </span>
  );
}

// Where the food goes: table, takeaway or delivery — icon + words, no emoji.
function PlaceLabel({ order, table, className = '' }) {
  const type = order?.order_type;
  const icon = type === 'takeaway' ? 'bag' : type === 'delivery' ? 'bike' : 'table';
  const text = type === 'takeaway' ? 'Takeaway' : type === 'delivery' ? 'Delivery' : (table ?? order?.table_number);
  return (
    <span className={`inline-flex items-center gap-1.5 min-w-0 ${className}`}>
      <Icon name={icon} className="w-4 h-4 opacity-70" />
      <span className="truncate">{text}</span>
    </span>
  );
}

const ITEM_STATUS_LABEL = {
  pending: 'New', preparing: 'Cooking', ready: 'Ready', served: 'Served', cancelled: 'Cancelled',
};

const KITCHEN_STATUSES = ['pending', 'confirmed', 'preparing', 'ready'];
const TAB_LABELS = { pending: 'New', confirmed: 'Accepted', preparing: 'Cooking', ready: 'Ready' };

const STATUS_COLORS = {
  pending:   'border-yellow-400 bg-yellow-950/30',
  confirmed: 'border-blue-400  bg-blue-950/30',
  preparing: 'border-orange-400 bg-orange-950/30',
  ready:     'border-teal-400  bg-teal-950/30',
};

const ACTION_COLORS = {
  pending:   'bg-blue-600 hover:bg-blue-500',
  confirmed: 'bg-orange-600 hover:bg-orange-500',
  preparing: 'bg-green-600 hover:bg-green-500',
  ready:     'bg-teal-600 hover:bg-teal-500',
};

// Item-level tap-to-cycle constants
const NEXT_ITEM_STATUS = { pending: 'preparing', preparing: 'ready', ready: 'served' };

// Kitchen flow rules:
//  - Dine-in ready → served  (waiter brings food to table; cashier bills after)
//  - Takeaway ready → null   (food is packed, kitchen's job is done;
//                             cashier handles pickup + payment in Bills tab)
//  - Kitchen never marks any order as paid
function kitchenNext(status, orderType) {
  if (status === 'ready' && orderType === 'takeaway') return null;
  const next = getNextStatus(status, orderType);
  return next === 'paid' ? 'served' : next;
}
function kitchenLabel(status, orderType) {
  if (status === 'ready') return 'Mark as Served';
  return getActionLabel(status, orderType);
}

const ITEM_ROW_STYLE = {
  pending:   'border-slate-500  bg-slate-800/40  hover:bg-slate-800/70',
  preparing: 'border-amber-400  bg-amber-950/30  hover:bg-amber-950/50',
  ready:     'border-emerald-500 bg-emerald-950/30 hover:bg-emerald-950/50',
  served:    'border-gray-700   bg-gray-900/20   opacity-50',
  cancelled: 'border-gray-800   bg-transparent   opacity-30',
};

const ITEM_BADGE_STYLE = {
  pending:   'bg-slate-600 text-slate-100',
  preparing: 'bg-amber-400 text-gray-950',
  ready:     'bg-emerald-500 text-white',
  served:    'bg-gray-700 text-gray-400',
  cancelled: 'bg-gray-800 text-gray-500',
};

// Orders placed within this window from the same table are combined in "By Table" view
const TABLE_GROUP_WINDOW_MS = 30 * 60 * 1000;

// ─── Combined Table Card ──────────────────────────────────────
function CombinedTableCard({ group, status, now, onAdvance, onAdvanceAll, onItemUpdate }) {
  const { tableKey, orders } = group;
  const orderCount = orders.length;
  const earliestTs = orders.reduce((min, o) => Math.min(min, new Date(o.created_at).getTime()), Infinity);
  const age = now - new Date(earliestTs).getTime();
  const allOverdue = age > OVERDUE_MS && age < STALE_MS && orders.every((o) => now - new Date(o.created_at).getTime() > OVERDUE_MS);

  const cardCls = `rounded-xl border-l-4 p-3 ${
    allOverdue ? 'border-red-500 bg-red-950/40 ring-1 ring-red-500/40' : STATUS_COLORS[status]
  }`;

  return (
    <div className={cardCls}>
      {/* Card header */}
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          <PlaceLabel order={orders[0]} table={tableKey} className="font-bold text-white text-base" />
          {orderCount > 1 && (
            <span className="text-[10px] bg-gray-700 text-gray-300 px-1.5 py-0.5 rounded-full font-semibold">
              {orderCount} orders
            </span>
          )}
        </div>
        <TimerPill since={earliestTs} now={now} />
      </div>

      {/* Per-order items */}
      {orders.map((order, idx) => (
        <div key={order.id}>
          {orderCount > 1 && (
            <p className="text-[11px] text-gray-500 mt-2 mb-1">
              {fmtToken(order.daily_order_number, order.order_type)} · {order.customer_name} · {fmtTime(order.created_at)}
              <AddedTag order={order} />
            </p>
          )}
          {orderCount === 1 && (
            <p className="text-xs text-gray-500 mb-2">{order.customer_name} · {fmtTime(order.created_at)}<AddedTag order={order} /></p>
          )}

          <div className="space-y-1">
            {(order.items || []).map((item) => {
              const ist = item.item_status || 'pending';
              const nextIst = NEXT_ITEM_STATUS[ist];
              const isCancelled = ist === 'cancelled';
              return (
                <div
                  key={item.id}
                  onClick={() => !isCancelled && nextIst && onItemUpdate(order.id, item.id, nextIst)}
                role={!isCancelled && nextIst ? 'button' : undefined}
                tabIndex={!isCancelled && nextIst ? 0 : undefined}
                aria-label={!isCancelled && nextIst ? `${item.quantity} × ${item.item_name}: mark ${nextIst === 'preparing' ? 'cooking' : nextIst}` : undefined}
                onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && !isCancelled && nextIst) { e.preventDefault(); onItemUpdate(order.id, item.id, nextIst); } }}
                  role={!isCancelled && nextIst ? 'button' : undefined}
                  tabIndex={!isCancelled && nextIst ? 0 : undefined}
                  aria-label={!isCancelled && nextIst ? `${item.quantity} × ${item.item_name}: mark ${nextIst === 'preparing' ? 'cooking' : nextIst}` : undefined}
                  onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && !isCancelled && nextIst) { e.preventDefault(); onItemUpdate(order.id, item.id, nextIst); } }}
                  className={`flex items-start gap-2 rounded-lg border-l-[3px] px-2 py-1.5 transition-all select-none
                    ${!isCancelled && nextIst ? 'cursor-pointer active:scale-[0.98]' : 'cursor-default'}
                    ${ITEM_ROW_STYLE[ist]}`}
                >
                  <span className="min-w-[24px] h-6 px-1 mt-0.5 rounded bg-gray-950/70 flex items-center justify-center text-sm font-black text-white flex-shrink-0 tabular-nums">
                    {item.quantity}
                  </span>
                  <span className={`flex-1 text-sm font-medium leading-snug ${isCancelled ? 'line-through text-gray-500' : 'text-gray-100'}`}>
                    {item.item_name}
                    {itemDetails(item) && <span className="block text-[11px] font-normal text-gray-400 mt-0.5">{itemDetails(item)}</span>}
                  </span>
                  <div className="flex items-center gap-1 flex-shrink-0 mt-0.5">
                    <span className={`text-[9px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded whitespace-nowrap ${ITEM_BADGE_STYLE[ist]}`}>
                      {ITEM_STATUS_LABEL[ist] || ist}
                    </span>
                    {!isCancelled && nextIst && (
                      <span className="text-gray-600 text-xs">›</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="mt-1.5 empty:hidden"><KitchenBadges order={order} /></div>
          {order.notes && (
            <KitchenNote order={order} className="text-xs mt-1.5 rounded px-2 py-1" />
          )}

          {idx < orders.length - 1 && <hr className="border-dashed border-gray-700 mt-2" />}
        </div>
      ))}

      {/* Actions */}
      <div className="mt-3 space-y-1.5">
        {orderCount === 1 ? (
          <>
            {kitchenNext(status, orders[0].order_type) && (
              <button
                onClick={() => onAdvance(orders[0])}
                className={`w-full min-h-[44px] py-2.5 rounded-lg text-sm font-bold transition-colors ${ACTION_COLORS[status]}`}
              >
                {kitchenLabel(status, orders[0].order_type)} <ChevronRight className="inline-block w-4 h-4 align-[-3px]" aria-hidden="true" />
              </button>
            )}
          </>
        ) : (
          <>
            <button
              onClick={() => onAdvanceAll(orders)}
              className={`w-full min-h-[44px] py-2.5 rounded-lg text-sm font-bold transition-colors ${ACTION_COLORS[status]}`}
            >
              Move all {orderCount} forward <ChevronRight className="inline-block w-4 h-4 align-[-3px]" aria-hidden="true" />
            </button>
            <div className={`grid gap-1`} style={{ gridTemplateColumns: `repeat(${Math.min(orderCount, 3)}, 1fr)` }}>
              {orders.map((order) => (
                kitchenNext(order.status, order.order_type) ? (
                  <button
                    key={order.id}
                    onClick={() => onAdvance(order)}
                    className="min-h-[36px] py-1.5 rounded-lg text-xs font-semibold bg-gray-700 hover:bg-gray-600 text-gray-200 transition-colors"
                  >
                    {fmtToken(order.daily_order_number, order.order_type)} <ChevronRight className="inline-block w-4 h-4 align-[-3px]" aria-hidden="true" />
                  </button>
                ) : null
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// Rush mode card — ultra-compact for high-volume peak service.
// Shows just enough to identify order + items + one action. No item-level controls.
function RushCard({ order, now, onAdvance, onItemUpdate }) {
  const mins = elapsedMins(order.created_at, now);
  const tc = timerCls(order.created_at, now);
  const nextStatus = kitchenNext(order.status, order.order_type);
  const actionLabel = kitchenLabel(order.status, order.order_type);
  const activeItems = (order.items || []).filter((i) => i.item_status !== 'cancelled');
  const allItemsDone = activeItems.every((i) => ['ready','served'].includes(i.item_status));

  const borderColor = {
    pending:   'border-yellow-500',
    confirmed: 'border-blue-500',
    preparing: 'border-orange-500',
    ready:     'border-teal-500',
  }[order.status] || 'border-gray-600';

  return (
    <div className={`rounded-lg border-l-4 ${borderColor} bg-gray-900/80 p-2`}>
      <div className="flex items-center justify-between mb-1 gap-1">
        <span className="font-black text-white text-sm leading-none">
          {fmtToken(order.daily_order_number, order.order_type)}
        </span>
        <div className="flex items-center gap-1 flex-shrink-0">
          <span className="text-[9px] text-gray-500">
            {order.order_type === 'takeaway' ? 'Takeaway' : order.order_type === 'delivery' ? 'Delivery' : `T${order.table_number}`}
            <AddedTag order={order} />
          </span>
          <span className={`text-[10px] tabular-nums px-1.5 py-0.5 rounded ${tc}`}>{mins < 1 ? 'now' : `${mins}m`}</span>
        </div>
      </div>
      <div className="space-y-0.5 mb-1.5">
        {activeItems.slice(0, 6).map((item) => {
          const ist = item.item_status || 'pending';
          const nextIst = NEXT_ITEM_STATUS[ist];
          const dot = { pending:'bg-red-500', preparing:'bg-orange-400', ready:'bg-teal-400', served:'bg-gray-600' }[ist] || 'bg-gray-600';
          return (
            <div
              key={item.id}
              onClick={() => nextIst && onItemUpdate(order.id, item.id, nextIst)}
              className={`flex items-center gap-1 ${nextIst ? 'cursor-pointer' : 'cursor-default'}`}
            >
              <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 mt-1`} style={{ backgroundColor: { pending:'#ef4444', preparing:'#fb923c', ready:'#2dd4bf', served:'#4b5563' }[ist] || '#4b5563' }} />
              <span className="text-[10px] text-gray-300 leading-snug flex-1">
                <span className="font-bold text-white">{item.quantity}×</span> {item.item_name}
              </span>
            </div>
          );
        })}
        {activeItems.length > 6 && (
          <p className="text-[9px] text-gray-500 pl-2.5">+{activeItems.length - 6} more items</p>
        )}
      </div>
      <div className="mb-1 empty:hidden"><KitchenBadges order={order} compact /></div>
      {order.notes && (
        <KitchenNote order={order} className="text-[10px] mb-1 rounded px-1" />
      )}
      {nextStatus && (
        <button
          onClick={() => onAdvance(order)}
          className={`w-full min-h-[36px] py-1.5 rounded text-xs font-bold transition-colors ${ACTION_COLORS[order.status]}`}
        >
          {actionLabel} <ChevronRight className="inline-block w-4 h-4 align-[-3px]" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

// How it works — opened from the toolbar's More menu.
function HowItWorksModal({ onClose }) {
  useEffect(() => {
    const esc = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);
  const Section = ({ title, children }) => (
    <section>
      <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wider text-gray-500">{title}</h3>
      <div className="space-y-2 text-sm text-gray-300">{children}</div>
    </section>
  );
  const Swatch = ({ cls, children }) => <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-bold ${cls}`}>{children}</span>;
  return (
    <div className="fixed inset-0 bg-black/70 z-50 flex items-end sm:items-center justify-center sm:p-4" onClick={onClose}
      role="dialog" aria-modal="true" aria-label="How the kitchen screen works">
      <div className="bg-gray-900 border border-gray-800 rounded-t-3xl sm:rounded-2xl w-full max-w-lg max-h-[88vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-800">
          <h2 className="font-bold text-white">How the kitchen screen works</h2>
          <button onClick={onClose} aria-label="Close" className="w-10 h-10 -mr-2 inline-flex items-center justify-center rounded-xl text-gray-400 hover:text-white hover:bg-gray-800">
            <Icon name="x" className="w-5 h-5" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-6">
          <Section title="Views">
            <p><b className="text-white">Lanes</b>: New, Cooking and Ready columns. Tap a ticket&apos;s header to move it along.</p>
            <p><b className="text-white">Tables</b>: one card per table, even if they order more than once.</p>
            <p><b className="text-white">Orders</b>: one card per order, with accept / reject and per-item controls.</p>
            <p><b className="text-white">Rush</b>: small cards, oldest first. Use it when the kitchen is packed.</p>
          </Section>
          <Section title="Items">
            <p>Tap an item to move it on: <Swatch cls="bg-slate-600 text-slate-100">New</Swatch> → <Swatch cls="bg-amber-400 text-gray-950">Cooking</Swatch> → <Swatch cls="bg-emerald-500 text-white">Ready</Swatch> → Served.</p>
            <p>To cancel an item, tap the small <b className="text-red-300">×</b> next to it and give a reason. The guest is told straight away.</p>
          </Section>
          <Section title="Timers">
            <p className="flex flex-wrap items-center gap-2"><Swatch cls="bg-gray-800 text-gray-300">5m</Swatch> on track</p>
            <p className="flex flex-wrap items-center gap-2"><Swatch cls="bg-amber-400 text-gray-950">12m</Swatch> waiting a while (10 min+)</p>
            <p className="flex flex-wrap items-center gap-2"><Swatch cls="bg-red-600 text-white">22m</Swatch> late, do this next (20 min+)</p>
          </Section>
          <Section title="Mistakes">
            <p>Every move can be taken back: tap <b className="text-white">Undo</b> on the message that pops up, or the Undo button in the toolbar (last 5 changes).</p>
          </Section>
          <Section title="Sound, slips and screens">
            <p>A chime plays for each new order. Browsers keep sound off until you tap the screen once.</p>
            <p>Turn on <b className="text-white">Serving slips</b> in More to print a slip when an order is ready.</p>
            <p>Give menu categories a station (e.g. Bar) and pick it from the station list to show only that station&apos;s items.</p>
          </Section>
        </div>
        <div className="px-5 py-3 border-t border-gray-800">
          <button onClick={onClose} className="w-full min-h-[44px] rounded-xl bg-white text-gray-900 text-sm font-bold">Got it</button>
        </div>
      </div>
    </div>
  );
}

// Toolbar overflow: the settings a cook rarely touches.
function KitchenMoreMenu({ items }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const ref = useRef(null);
  const btnRef = useRef(null);
  // Fixed-position menu so a scrolling toolbar can't clip it
  const toggle = () => {
    const r = btnRef.current?.getBoundingClientRect();
    if (r) setPos({ top: r.bottom + 8, right: Math.max(8, window.innerWidth - r.right) });
    setOpen((o) => !o);
  };
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <div className="relative flex-shrink-0" ref={ref}>
      <button type="button" ref={btnRef} onClick={toggle} aria-haspopup="menu" aria-expanded={open} aria-label="More kitchen options"
        className="min-w-[44px] min-h-[44px] px-3 inline-flex items-center justify-center gap-1.5 rounded-xl bg-gray-800 text-gray-200 text-xs font-bold select-none touch-manipulation">
        <Icon name="more" className="w-5 h-5" />
        <span className="hidden lg:inline">More</span>
      </button>
      {open && (
        <div role="menu" style={pos ? { top: pos.top, right: pos.right } : undefined}
          className="fixed w-64 max-w-[calc(100vw-16px)] z-50 rounded-2xl border border-gray-700 bg-gray-900 p-1.5 shadow-2xl shadow-black/50">
          {items.filter(Boolean).map((it) => (it.divider ? <div key={it.key} className="my-1 border-t border-gray-800" /> : (
            <button key={it.key} type="button" role={it.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
              aria-checked={it.checked === undefined ? undefined : it.checked} disabled={it.disabled}
              onClick={() => { if (!it.keepOpen) setOpen(false); it.onClick(); }}
              className="w-full flex items-center gap-3 px-3 min-h-[44px] rounded-lg text-sm text-gray-200 hover:bg-gray-800 text-left disabled:opacity-40">
              <Icon name={it.icon} className="w-4 h-4 text-gray-400" />
              <span className="flex-1">{it.label}</span>
              {it.checked !== undefined && (
                <span className={`relative h-5 w-9 rounded-full transition-colors ${it.checked ? 'bg-emerald-500' : 'bg-gray-700'}`}>
                  <span className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white transition-transform ${it.checked ? 'translate-x-4' : ''}`} />
                </span>
              )}
              {it.hint && <span className="text-xs text-gray-500">{it.hint}</span>}
            </button>
          )))}
        </div>
      )}
    </div>
  );
}

// Compact KDS card — designed for 25+ simultaneous orders.
// Items are tap-to-cycle rows (no per-item buttons visible by default).
// Cancel button appears on hover/long-press. No reorder arrows (use Orders page for that).
function KDSOrderCard({ order, status, now, selectedItems, onAdvance, onItemUpdate,
  onAcceptOrder, onRejectOrder, onAcceptItem, onRejectItem, onServeSelected, onCancelItem, onToggleItem,
  prepInput, onSetPrepTime }) {
  const orderAge = now - new Date(order.created_at).getTime();
  const overdue = orderAge > OVERDUE_MS && orderAge < STALE_MS;
  const nextStatus = kitchenNext(status, order.order_type);
  const actionLabel = kitchenLabel(status, order.order_type);
  const sortedItems = [...(order.items || [])].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  const activeItems = sortedItems.filter((i) => i.item_status !== 'cancelled');
  const hasPending   = activeItems.some((i) => i.item_status === 'pending');
  const hasPreparing = activeItems.some((i) => i.item_status === 'preparing');
  const hasReady     = activeItems.some((i) => i.item_status === 'ready');

  const cardBg = overdue ? 'border-l-red-500 bg-red-950/25' : STATUS_COLORS[status];
  const etaMins = orderEtaMins(order.items, now);

  return (
    <div className={`rounded-xl border-l-4 p-2.5 ${cardBg}`}>
      {/* Header row — token + location + timer + ETA */}
      <div className="flex items-center justify-between mb-1.5 gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="font-black text-white text-base leading-none flex-shrink-0">
            {fmtToken(order.daily_order_number, order.order_type)}
          </span>
          <span className="text-xs text-gray-400 truncate inline-flex items-center">
            <PlaceLabel order={order} />
            <AddedTag order={order} />
          </span>
          {etaMins !== null && (
            <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full whitespace-nowrap ${etaMins <= 0 ? 'bg-teal-600/80 text-white' : etaMins <= 3 ? 'bg-red-600/80 text-white animate-pulse' : 'bg-orange-600/60 text-orange-100'}`}>
              ETA {etaMins <= 0 ? 'Ready' : `${etaMins}m`}
            </span>
          )}
        </div>
        <TimerPill since={order.created_at} now={now} />
      </div>

      {/* Accept / Reject (individual mode, unaccepted) */}
      {order.kitchen_mode === 'individual' && !order.accepted && (
        <div className="flex gap-1.5 mb-1.5">
          <button onClick={() => onAcceptOrder(order.id)}
            className="flex-1 min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-lg text-sm font-bold bg-emerald-600 text-white hover:bg-emerald-500 transition-colors">
            <Icon name="check" strokeWidth={2.6} /> Accept
          </button>
          <button onClick={() => onRejectOrder(order.id)}
            className="flex-1 min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-lg text-sm font-bold bg-gray-800 text-red-300 hover:bg-red-900/60 transition-colors">
            <Icon name="x" strokeWidth={2.6} /> Reject
          </button>
        </div>
      )}

      {/* Bulk action row — only in individual mode */}
      {order.kitchen_mode === 'individual' && (hasPending || hasPreparing || hasReady) && (
        <div className="flex gap-1 mb-1.5">
          {hasPending && (
            <button
              onClick={() => activeItems.filter((i) => i.item_status === 'pending').forEach((i) => onItemUpdate(order.id, i.id, 'preparing'))}
              className="flex-1 min-h-[36px] rounded-lg text-xs font-bold bg-amber-600 hover:bg-amber-500 text-white transition-colors">
              Start all
            </button>
          )}
          {hasPreparing && (
            <button
              onClick={() => activeItems.filter((i) => i.item_status === 'preparing').forEach((i) => onItemUpdate(order.id, i.id, 'ready'))}
              className="flex-1 min-h-[36px] rounded-lg text-xs font-bold bg-emerald-700 hover:bg-emerald-600 text-white transition-colors">
              All ready
            </button>
          )}
          {hasReady && (
            <button
              onClick={() => activeItems.filter((i) => i.item_status === 'ready').forEach((i) => onItemUpdate(order.id, i.id, 'served'))}
              className="flex-1 min-h-[36px] rounded-lg text-xs font-bold bg-teal-700 hover:bg-teal-600 text-white transition-colors">
              Serve all
            </button>
          )}
        </div>
      )}

      {/* Item list — compact tap-to-cycle rows */}
      <div className="space-y-0.5 mb-1.5">
        {sortedItems.map((item) => {
          const ist = item.item_status || 'pending';
          const nextIst = NEXT_ITEM_STATUS[ist];
          const isCancelled = ist === 'cancelled';
          const itemRemaining = itemRemainingMins(item, now);
          const isPrepInput = prepInput?.orderId === order.id && prepInput?.itemId === item.id;
          return (
            <div key={item.id}>
              <div
                onClick={() => !isCancelled && nextIst && onItemUpdate(order.id, item.id, nextIst)}
                className={`flex items-start gap-1.5 rounded border-l-[3px] px-2 py-1.5 transition-all select-none group
                  ${!isCancelled && nextIst ? 'cursor-pointer active:scale-[0.98]' : 'cursor-default'}
                  ${ITEM_ROW_STYLE[ist]}`}
              >
                <span className="min-w-[22px] h-[22px] px-1 mt-0.5 rounded bg-gray-950/70 flex items-center justify-center text-xs font-black text-white flex-shrink-0 tabular-nums">
                  {item.quantity}
                </span>
                <span className={`flex-1 text-sm font-medium leading-snug ${isCancelled ? 'line-through text-gray-500' : 'text-gray-100'}`}>
                  {item.item_name}
                  {itemDetails(item) && (
                    <span className="block text-[10px] leading-snug text-gray-400 font-normal mt-0.5">{itemDetails(item)}</span>
                  )}
                  {isCancelled && item.cancellation_reason && (
                    <span className="block text-[9px] text-red-400 mt-0.5">{item.cancellation_reason}</span>
                  )}
                </span>
                <div className="flex items-center gap-1 flex-shrink-0">
                  {itemRemaining !== null && <EtaPill mins={itemRemaining} compact />}
                  <span className={`text-[9px] font-bold uppercase px-1.5 py-0.5 rounded whitespace-nowrap ${ITEM_BADGE_STYLE[ist]}`}>
                    {ITEM_STATUS_LABEL[ist]}
                  </span>
                  <div className="flex items-center gap-0.5">
                    {!isCancelled && ['pending', 'preparing'].includes(ist) && (
                      <button
                        onClick={(e) => { e.stopPropagation(); onCancelItem(order.id, item.id, item.item_name, item.quantity); }}
                        className="w-9 h-9 -my-1 rounded-lg bg-gray-900/70 text-red-300 hover:bg-red-900 flex items-center justify-center"
                        title="Cancel item" aria-label={`Cancel ${item.item_name}`}
                      ><Icon name="x" className="w-3.5 h-3.5" strokeWidth={2.6} /></button>
                    )}
                    {!isCancelled && nextIst && (
                      <span className="text-gray-600 text-[10px]">›</span>
                    )}
                  </div>
                </div>
              </div>
              {/* Inline prep time input — appears after item moves to preparing */}
              {isPrepInput && (
                <PrepTimeInput
                  itemId={item.id}
                  defaultMins={prepInput.defaultMins}
                  onSubmit={(mins) => onSetPrepTime(order.id, item.id, mins)}
                  onSkip={() => onSetPrepTime(order.id, item.id, null)}
                />
              )}
            </div>
          );
        })}
      </div>

      {/* Serve selected (ready items with checkbox) */}
      {order.kitchen_mode === 'individual' && (selectedItems[order.id]?.size > 0) && (
        <button onClick={() => onServeSelected(order.id)}
          className="w-full min-h-[36px] rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs mb-1 transition-colors">
          Serve {selectedItems[order.id].size} selected
        </button>
      )}

      <div className="mb-1.5 empty:hidden"><KitchenBadges order={order} compact /></div>
      {order.notes && (
        <KitchenNote order={order} className="text-[10px] mb-1.5 rounded px-1.5 py-0.5" />
      )}

      {nextStatus && (
        <button
          onClick={() => onAdvance(order)}
          className={`w-full min-h-[44px] py-2.5 rounded-lg text-sm font-bold transition-colors ${ACTION_COLORS[status]}`}
        >
          {actionLabel} <ChevronRight className="inline-block w-4 h-4 align-[-3px]" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}


function CancelItemModal({ cancelModal, setCancelModal, cancelReason, setCancelReason, cancelling, onSubmit, onClose, TB }) {
  const made = cancelModal.foodMade;
  const pick = (v) => setCancelModal((m) => ({ ...m, foodMade: v }));
  return (
    <div className="fixed inset-0 bg-black/80 flex items-end sm:items-center justify-center z-50 px-4 pb-4 sm:pb-0">
      <div role="dialog" aria-modal="true" aria-label="Cancel Item" className="bg-gray-900 rounded-2xl p-6 w-full max-w-sm border border-gray-700 shadow-2xl">
        <h3 className="font-bold text-white text-lg mb-1">Cancel Item</h3>
        <p className="text-gray-400 text-sm mb-4">
          Mark <strong className="text-white">"{cancelModal.itemName}"</strong> as unavailable? The customer will be notified.
        </p>
        {cancelModal.lineQty > 1 && (
          <div className="flex items-center justify-between mb-4" data-testid="cancel-qty">
            <p className="text-sm font-semibold text-white">How many to cancel?</p>
            <div className="flex items-center gap-2">
              <button type="button" aria-label="Fewer" disabled={cancelModal.cancelQty <= 1}
                onClick={() => setCancelModal((m) => ({ ...m, cancelQty: Math.max(1, m.cancelQty - 1) }))}
                className={`${TB} w-11 h-11 rounded-xl border border-gray-700 text-white disabled:opacity-40 inline-flex items-center justify-center`}><Minus className="w-4 h-4" /></button>
              <span className="w-14 text-center text-white font-bold tabular-nums" aria-live="polite">{cancelModal.cancelQty} of {cancelModal.lineQty}</span>
              <button type="button" aria-label="More" disabled={cancelModal.cancelQty >= cancelModal.lineQty}
                onClick={() => setCancelModal((m) => ({ ...m, cancelQty: Math.min(m.lineQty, m.cancelQty + 1) }))}
                className={`${TB} w-11 h-11 rounded-xl border border-gray-700 text-white disabled:opacity-40 inline-flex items-center justify-center`}><Plus className="w-4 h-4" /></button>
            </div>
          </div>
        )}
        <textarea value={cancelReason} onChange={(e) => setCancelReason(e.target.value)}
          placeholder="Reason (e.g. Out of stock, Sold out today…)"
          className="w-full bg-gray-800 border border-gray-700 rounded-xl px-3 py-3 text-sm text-white placeholder-gray-500 resize-none focus:outline-none focus:border-red-500 mb-4"
          rows={3} autoFocus />
        <p className="text-sm font-semibold text-white mb-2">Was the food already made?</p>
        <div className="grid grid-cols-2 gap-2 mb-4" role="group" aria-label="Was the food already made?">
          {[[true, 'Yes, made'], [false, 'No, not made']].map(([v, label]) => (
            <button key={label} type="button" onClick={() => pick(v)} aria-pressed={made === v}
              className={`${TB} min-h-[44px] rounded-xl border text-sm font-semibold ${made === v ? 'bg-white text-gray-900 border-white' : 'border-gray-700 text-gray-300'}`}>
              {label}
            </button>
          ))}
        </div>
        <div className="flex gap-3">
          <button onClick={onClose} className={`${TB} flex-1 min-h-[48px] py-3 rounded-xl border border-gray-700 text-gray-300 text-sm font-semibold`}>Keep Item</button>
          <button onClick={onSubmit} disabled={!cancelReason.trim() || made === undefined || cancelling}
            className={`${TB} flex-1 min-h-[48px] py-3 rounded-xl bg-red-600 disabled:opacity-50 text-white text-sm font-bold`}>
            {cancelling ? 'Cancelling…' : 'Cancel Item'}
          </button>
        </div>
      </div>
    </div>
  );
}

function RejectOrderModal({ rejectReason, setRejectReason, rejecting, onSubmit, onClose, TB }) {
  return (
    <div className="fixed inset-0 bg-black/80 flex items-end sm:items-center justify-center z-50 px-4 pb-4 sm:pb-0">
      <div className="bg-gray-900 rounded-2xl p-6 w-full max-w-sm border border-gray-700 shadow-2xl">
        <h3 className="font-bold text-white text-lg mb-1">Reject Order</h3>
        <p className="text-gray-400 text-sm mb-4">Give a reason — the customer will be notified immediately.</p>
        <textarea value={rejectReason} onChange={(e) => setRejectReason(e.target.value)}
          placeholder="Reason (e.g. Kitchen closed, Out of ingredients…)"
          className="w-full bg-gray-800 border border-gray-700 rounded-xl px-3 py-3 text-sm text-white placeholder-gray-500 resize-none focus:outline-none focus:border-red-500 mb-4"
          rows={3} autoFocus />
        <div className="flex gap-3">
          <button onClick={onClose} className={`${TB} flex-1 min-h-[48px] py-3 rounded-xl border border-gray-700 text-gray-300 text-sm font-semibold`}>Keep Order</button>
          <button onClick={onSubmit} disabled={!rejectReason.trim() || rejecting}
            className={`${TB} flex-1 min-h-[48px] py-3 rounded-xl bg-red-600 disabled:opacity-50 text-white text-sm font-bold`}>
            {rejecting ? 'Rejecting…' : 'Reject Order'}
          </button>
        </div>
      </div>
    </div>
  );
}

function RejectItemModal({ itemName, rejectReason, setRejectReason, rejecting, onSubmit, onClose, TB }) {
  return (
    <div className="fixed inset-0 bg-black/80 flex items-end sm:items-center justify-center z-50 px-4 pb-4 sm:pb-0">
      <div className="bg-gray-900 rounded-2xl p-6 w-full max-w-sm border border-gray-700 shadow-2xl">
        <h3 className="font-bold text-white text-lg mb-1">Reject Item</h3>
        <p className="text-gray-400 text-sm mb-4">
          Reject <strong className="text-white">"{itemName}"</strong>? The customer will be notified.
        </p>
        <textarea value={rejectReason} onChange={(e) => setRejectReason(e.target.value)}
          placeholder="Reason (e.g. Out of stock, Sold out today…)"
          className="w-full bg-gray-800 border border-gray-700 rounded-xl px-3 py-3 text-sm text-white placeholder-gray-500 resize-none focus:outline-none focus:border-red-500 mb-4"
          rows={3} autoFocus />
        <div className="flex gap-3">
          <button onClick={onClose} className={`${TB} flex-1 min-h-[48px] py-3 rounded-xl border border-gray-700 text-gray-300 text-sm font-semibold`}>Keep Item</button>
          <button onClick={onSubmit} disabled={!rejectReason.trim() || rejecting}
            className={`${TB} flex-1 min-h-[48px] py-3 rounded-xl bg-red-600 disabled:opacity-50 text-white text-sm font-bold`}>
            {rejecting ? 'Rejecting…' : 'Reject Item'}
          </button>
        </div>
      </div>
    </div>
  );
}

// Inline prep-time input that slides open when kitchen starts cooking an item.
function PrepTimeInput({ itemId, defaultMins, onSubmit, onSkip }) {
  const [val, setVal] = useState(defaultMins ? String(defaultMins) : '');
  const ref = useRef(null);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  const submit = (e) => {
    e.preventDefault();
    const n = parseInt(val, 10);
    if (!n || n < 1) { onSkip(); return; }
    onSubmit(n);
  };
  return (
    <form onSubmit={submit} className="flex items-center gap-1.5 mt-1 bg-gray-800/60 rounded-lg px-2 py-1.5">
      <span className="text-xs text-gray-300 whitespace-nowrap inline-flex items-center gap-1"><Icon name="clock" className="w-3.5 h-3.5" /> Cook time (min)</span>
      <input
        ref={ref}
        type="number" min="1" max="300" inputMode="numeric"
        value={val}
        onChange={(e) => setVal(e.target.value)}
        placeholder="15"
        aria-label="Minutes to cook"
        className="w-16 min-h-[36px] bg-gray-700 border border-gray-600 rounded-md px-1.5 text-sm text-white text-center focus:outline-none focus:border-amber-400"
      />
      <button type="submit"
        className="min-h-[36px] px-3 rounded-md bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold">
        Start
      </button>
      <button type="button" onClick={onSkip}
        className="min-h-[36px] px-3 rounded-md bg-gray-700 hover:bg-gray-600 text-gray-300 text-xs">
        Skip
      </button>
    </form>
  );
}

// Small ETA pill shown on item rows and order card headers.
function EtaPill({ mins, compact = false }) {
  if (mins === null || mins === undefined) return null;
  const done = mins <= 0;
  const urgent = mins > 0 && mins <= 3;
  const cls = done
    ? 'bg-teal-600/80 text-white'
    : urgent
      ? 'bg-red-600/80 text-white animate-pulse'
      : 'bg-orange-600/60 text-orange-100';
  return (
    <span className={`inline-flex items-center gap-0.5 text-[9px] font-bold px-1.5 py-0.5 rounded-full whitespace-nowrap ${cls}`}>
      {done ? <><Check className="w-2.5 h-2.5" strokeWidth={3.5} />Ready</> : `${mins}m`}
    </span>
  );
}

// Persist a preference to localStorage and read it back
function usePersisted(key, defaultVal) {
  const [val, setVal] = useState(() => {
    try { const s = localStorage.getItem(key); return s !== null ? JSON.parse(s) : defaultVal; }
    catch { return defaultVal; }
  });
  const set = (v) => setVal((prev) => {
    const next = typeof v === 'function' ? v(prev) : v; // supports set((s) => !s)
    try { localStorage.setItem(key, JSON.stringify(next)); } catch {}
    return next;
  });
  return [val, set];
}

export default function KitchenPage() {
  const { cafe } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  // ?station=veg  → locked to veg-only screen
  // ?station=nonveg → locked to non-veg-only screen
  // (no param) → normal unified/split UI
  const stationLock = searchParams.get('station'); // 'veg' | 'nonveg' | null
  // Any other ?station= value is a menu-category station screen ('main' = no station)
  const railStation = stationLock && !['veg', 'nonveg'].includes(stationLock) ? stationLock.toLowerCase() : null;

  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [soundEnabled, setSoundEnabled]   = usePersisted(SOUND_PREF_KEY, true); // shared with the bell menu
  const [fullscreen, setFullscreen]       = useState(false);
  // 'combined' = By Table (default). 'rail' = Lanes, available from the
  // toolbar. Key bumped (v2) so screens that got Lanes as a default reset.
  const [viewMode, setViewMode]           = usePersisted('kds_viewmode_v2', 'combined');
  // Last 5 status changes for Undo: { id, from }
  const [recallStack, setRecallStack]     = useState([]);
  // Reliability: when the screen last heard from the server, and kitchen
  // actions still waiting for it (retried until they land)
  const [lastSync, setLastSync]           = useState(() => Date.now());
  const [online, setOnline]               = useState(() => navigator.onLine !== false);
  const [soundLocked, setSoundLocked]     = useState(() => soundIsLocked());
  const [showOffline, setShowOffline]     = useState(false);
  // Serving slips print only when the kitchen turns this on
  const [autoSlip, setAutoSlip]           = usePersisted('kds_auto_slip', false);
  const [stations, setStations]           = useState([]); // e.g. ['Bar', 'Tandoor'] from menu categories
  const [density, setDensity]             = usePersisted('kds_density', 'comfortable');
  const [tvMode, setTvMode]               = usePersisted('kds_tv', false);
  const [kitchenView, setKitchenView]     = usePersisted('kds_kitchen_view', 'unified');
  const [selectedItems, setSelectedItems] = useState({});
  const [cancelModal, setCancelModal]     = useState(null); // { orderId, itemId, itemName }
  const [cancelReason, setCancelReason]   = useState('');
  const [cancelling, setCancelling]       = useState(false);
  const [rejectModal, setRejectModal]       = useState(null); // { orderId }
  const [rejectReason, setRejectReason]     = useState('');
  const [rejecting, setRejecting]           = useState(false);
  const [rejectItemModal, setRejectItemModal] = useState(null); // { orderId, itemId, itemName }
  const [rejectItemReason, setRejectItemReason] = useState('');
  const [rejectingItem, setRejectingItem]   = useState(false);
  // prepInput: { orderId, itemId, defaultMins } — shows inline time input when item moves to preparing
  const [prepInput, setPrepInput]         = useState(null);
  const [statusFilter, setStatusFilterRaw] = usePersisted('kds_status_filter', 'all');
  const [vegFilter, setVegFilter]          = usePersisted('kds_veg_filter', 'all');
  const [showHelp, setShowHelp]            = useState(false);
  // pinnedIds: order IDs that matched the filter when it was applied.
  // Orders stay visible (pinned) until they leave KITCHEN_STATUSES entirely,
  // so advancing an order's status never makes it disappear mid-workflow.
  const [pinnedIds, setPinnedIds]          = useState(null); // null = no pin (show all matching)
  const now = useTimer();

  const latest = useLatestRequest();
  const fetchOrders = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    try {
      // Dedicated feed: every active order (no page limit) with veg/prep fields
      const { data } = await latest(getKitchenOrders());
      setOrders(data.orders.filter((o) => KITCHEN_STATUSES.includes(o.status)));
      setStations(data.stations || []);
      setLastSync(Date.now());
      if (isRefresh) toast('Orders refreshed', { icon: <Check className="w-4 h-4 text-emerald-400 flex-shrink-0" strokeWidth={3} />, style: { background: '#1f2937', color: '#fff' } });
    } catch (err) { if (!isStale(err)) toast.error(`Couldn't load orders: ${getApiError(err)}`); }
    finally { setLoading(false); setRefreshing(false); }
  }, [latest]);

  useEffect(() => { fetchOrders(); }, [fetchOrders]);

  // Show the server's copy of an order (or take it off once it has left the
  // kitchen). Updates without a status — table moves, rider events — only
  // merge: they must never make an order disappear.
  const applyOrder = useCallback((order) => {
    if (!order?.id) return;
    setOrders((prev) => {
      if (order.status && !KITCHEN_STATUSES.includes(order.status)) return prev.filter((o) => o.id !== order.id);
      if (prev.some((o) => o.id === order.id)) return prev.map((o) => (o.id === order.id ? { ...o, ...order } : o));
      // e.g. a served order brought back by Undo on another screen
      return order.status && order.items ? [...prev, order] : prev;
    });
  }, []);

  // Every kitchen action is retried until it lands; a clash with another
  // screen shows the latest state instead of an error (see useReliableAction)
  const markSynced = useCallback(() => setLastSync(Date.now()), []);
  const { send, saving, retrying } = useReliableAction({
    applyOrder, refetch: fetchOrders, onSuccess: markSynced, toastStyle: KDS_TOAST,
  });

  const newBurstRef = useRef(0);
  const newBurstTimer = useRef(null);
  useEffect(() => () => clearTimeout(newBurstTimer.current), []);
  const { connected } = useSocketIO(
    cafe?.id,
    (order) => {
      if (KITCHEN_STATUSES.includes(order.status)) {
        setOrders((prev) => {
          // deduplicate: replace if exists, prepend if new
          const exists = prev.find((o) => o.id === order.id);
          return exists ? prev.map((o) => o.id === order.id ? { ...o, ...order } : o) : [order, ...prev];
        });
        playNotificationSound(); // shared player: honours mute, one sound per order
        // One pop-up for a burst of orders, at the bottom so it never covers
        // the toolbar (a rush used to stack 8 of them over the view buttons)
        newBurstRef.current += 1;
        clearTimeout(newBurstTimer.current);
        newBurstTimer.current = setTimeout(() => { newBurstRef.current = 0; }, 4000);
        toast(newBurstRef.current > 1 ? `${newBurstRef.current} new orders` : 'New order!',
          { id: 'kds-new-order', icon: <Bell className="w-4 h-4 text-amber-400 flex-shrink-0" />, position: 'bottom-center', duration: 4000, style: { background: '#1f2937', color: '#fff' } });
        announceNewOrder(order);
      }
      setLastSync(Date.now());
    },
    (updated) => {
      applyOrder(updated);
      setLastSync(Date.now());
    },
    undefined,
    // Orders placed during a Wi-Fi blip never arrive as events — refetch
    { onReconnect: () => fetchOrders(), events: { orders_refresh: () => fetchOrders() } }
  );

  // ── Staying live ──────────────────────────────────────────────
  const live = connected && online;
  useEffect(() => {
    const goOnline = () => { setOnline(true); fetchOrders(); };
    const goOffline = () => setOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => { window.removeEventListener('online', goOnline); window.removeEventListener('offline', goOffline); };
  }, [fetchOrders]);
  // Not receiving live updates: check for orders every 20 s until it's back,
  // and warn after a few seconds (short blips shouldn't flash a banner)
  useEffect(() => {
    if (live) { setShowOffline(false); return undefined; }
    const warn = setTimeout(() => setShowOffline(true), 4000);
    const poll = setInterval(() => fetchOrders(), 20000);
    return () => { clearTimeout(warn); clearInterval(poll); };
  }, [live, fetchOrders]);

  // Kitchen screens run all day: keep the display from sleeping
  useEffect(() => {
    let lock = null;
    const request = () => navigator.wakeLock?.request('screen').then((l) => { lock = l; }).catch(() => {});
    const onVisible = () => { if (document.visibilityState === 'visible') request(); };
    request();
    document.addEventListener('visibilitychange', onVisible);
    return () => { document.removeEventListener('visibilitychange', onVisible); lock?.release?.().catch(() => {}); };
  }, []);

  // Browsers mute sound until the first tap — any tap on the screen turns it on.
  // On 'click' (after the tap lands), not 'pointerdown': hiding the reminder
  // mid-tap used to shift the screen and swallow the cook's first button press.
  useEffect(() => {
    const unlock = () => unlockSound().then(() => setSoundLocked(soundIsLocked())).catch(() => {});
    document.addEventListener('click', unlock);
    return () => document.removeEventListener('click', unlock);
  }, []);

  const secsSinceSync = Math.max(0, Math.round((now - lastSync) / 1000));
  const statusBars = (
    <>
      {showOffline && (
        <div role="alert" className="flex-shrink-0 bg-red-600 text-white px-4 py-2 flex items-center justify-between gap-3 text-sm font-bold">
          <span>Offline: new orders may not show. Last updated {secsSinceSync < 60 ? 'under a minute' : `${Math.round(secsSinceSync / 60)} min`} ago.</span>
          <button type="button" onClick={() => fetchOrders(true)} className="min-h-[40px] px-3 rounded-lg bg-white/20 flex-shrink-0">Retry now</button>
        </div>
      )}
      {soundEnabled && soundLocked && (
        <button type="button" onClick={() => unlockSound().then(() => setSoundLocked(soundIsLocked()))}
          className="fixed z-40 bottom-3 inset-x-3 sm:left-auto sm:right-4 sm:max-w-sm rounded-xl shadow-2xl bg-amber-500 text-gray-950 px-4 py-3 text-sm font-bold text-left"
          style={{ marginBottom: 'env(safe-area-inset-bottom)' }}>
          <span className="inline-flex items-center gap-2"><Icon name="volumeOff" className="w-4 h-4" /> Sound is off until you tap the screen. Tap here to hear new orders.</span>
        </button>
      )}
      <SavingPill saving={saving} retrying={retrying} />
    </>
  );

  // Lanes view: tap a ticket header to move it to the next lane. NEW covers
  // pending + confirmed ('confirmed' means nothing to a cook), so a NEW
  // ticket goes straight to cooking.
  const handleBump = async (order) => {
    let current = order;
    if (current.status === 'pending') {
      const accepted = await send(order.id, () => updateOrderStatus(order.id, 'confirmed'), (o) => o.status !== 'pending');
      if (!accepted) return;
      current = accepted.order;
    }
    const from = current.status;
    const next = kitchenNext(from, current.order_type);
    if (!next) return;
    const data = await send(order.id, () => updateOrderStatus(order.id, next), (o) => o.status === next);
    if (!data) return;
    applyOrder(data.order);
    noteChange([{ order: current, from, next }]);
    if (next === 'ready') printReadySlip(data.order);
  };

  // Put orders back where they were (one step back is always allowed)
  const undoChanges = async (changes) => {
    const ids = new Set(changes.map((c) => c.id));
    setRecallStack((st) => st.filter((c) => !ids.has(c.id)));
    let undone = 0;
    for (const c of changes) {
      const data = await send(c.id, () => updateOrderStatus(c.id, c.from), (o) => o.status === c.from);
      if (data) { applyOrder(data.order); undone += 1; } // a served ticket comes back
    }
    if (undone) toast('Undone', { icon: '↶', style: { background: '#1f2937', color: '#fff' } });
  };

  const handleRecall = () => recallStack[0] && undoChanges([recallStack[0]]);

  // Every status change can be taken back: Undo toast for a few seconds,
  // then the toolbar Undo (last 5 changes)
  const noteChange = (all) => {
    const changes = all.filter((c) => c.from !== 'pending'); // accepting can't be taken back
    if (!changes.length) return;
    setRecallStack((st) => [...changes.map((c) => ({ id: c.order.id, from: c.from })), ...st].slice(0, 5));
    const label = { preparing: 'Cooking', ready: 'Ready', served: 'Served', confirmed: 'Accepted' };
    const text = changes.length === 1
      ? `#${String(changes[0].order.daily_order_number).padStart(2, '0')} → ${label[changes[0].next] || changes[0].next}`
      : `${changes.length} orders → ${label[changes[0].next] || changes[0].next}`;
    toast((t) => (
      <span className="flex items-center gap-3">
        {text}
        <button
          type="button"
          onClick={() => { toast.dismiss(t.id); undoChanges(changes.map((c) => ({ id: c.order.id, from: c.from }))); }}
          className="min-h-[36px] px-3 rounded-lg bg-white text-gray-900 text-sm font-bold"
        >
          Undo
        </button>
      </span>
    ), { duration: 8000, style: { background: '#1f2937', color: '#fff' } });
  };

  // Station screen: the header moves only this station's items — NEW starts
  // them, COOKING finishes them. The order itself advances automatically once
  // every station's items are done (server-side item → order roll-up).
  const handleStationBump = async (order, lane) => {
    const mine = (order.items || []).filter((i) =>
      i.item_status !== 'cancelled' && !['ready', 'served'].includes(i.item_status) && itemOnStation(i, railStation));
    for (const item of mine) {
      if (item.item_status === 'pending') await handleItemUpdate(order.id, item.id, 'preparing');
      if (lane === 'cooking') await handleItemUpdate(order.id, item.id, 'ready');
    }
  };

  // Tap an item line: tick it done (→ ready), tap again to undo
  const handleItemTick = async (order, item) => {
    if (item.item_status === 'ready') return handleItemUpdate(order.id, item.id, 'preparing');
    if (item.item_status === 'pending') await handleItemUpdate(order.id, item.id, 'preparing');
    return handleItemUpdate(order.id, item.id, 'ready');
  };

  // One serving slip per order when it becomes ready — only if the kitchen
  // turned slips on (More → Serving slips)
  const printReadySlip = (order) => {
    if (autoSlip) printKitchenToken(order, cafe?.name);
  };

  const handleAdvance = async (order) => {
    const next = kitchenNext(order.status, order.order_type);
    if (!next) return;
    const data = await send(order.id, () => updateOrderStatus(order.id, next), (o) => o.status === next);
    if (!data) return;
    applyOrder(data.order);
    noteChange([{ order, from: order.status, next }]);
    if (next === 'ready') printReadySlip(data.order);
  };

  const handleItemUpdate = async (orderId, itemId, status) => {
    const prevStatus = orders.find((o) => o.id === orderId)?.status;
    const data = await send(orderId, () => updateItemStatus(orderId, itemId, status),
      (o) => (o.items || []).some((i) => i.id === itemId && i.item_status === status));
    if (!data) return;
    {
      applyOrder(data.order);

      // Server starts the ETA from the item's default prep time; only ask when
      // the menu item has none
      if (status === 'preparing') {
        const item = (data.order.items || []).find((i) => i.id === itemId);
        if (!item?.prep_duration_mins) setPrepInput({ orderId, itemId, defaultMins: null });
      }

      // One slip when the last item makes the whole order ready
      if (status === 'ready' && data.order.status === 'ready' && prevStatus !== 'ready') {
        printReadySlip(data.order);
      }
    }
  };

  const handleSetPrepTime = async (orderId, itemId, mins) => {
    setPrepInput(null);
    if (!mins) return; // skipped
    try {
      const { data } = await setItemPrepTime(orderId, itemId, mins);
      setOrders((prev) => prev.map((o) => o.id === orderId ? data.order : o));
    } catch (err) {
      toast.error('Failed to set prep time');
    }
  };

  const handleCancelItemSubmit = async () => {
    if (!cancelReason.trim() || !cancelModal) return;
    setCancelling(true);
    try {
      const { data } = await cancelOrderItem(cancelModal.orderId, cancelModal.itemId, cancelReason.trim(), cancelModal.foodMade,
        cancelModal.cancelQty < cancelModal.lineQty ? cancelModal.cancelQty : undefined);
      setOrders((prev) => {
        if (!KITCHEN_STATUSES.includes(data.order.status)) return prev.filter((o) => o.id !== cancelModal.orderId);
        return prev.map((o) => (o.id === cancelModal.orderId ? data.order : o));
      });
      toast.success(`${cancelModal.cancelQty < cancelModal.lineQty ? `${cancelModal.cancelQty} × ` : ''}"${cancelModal.itemName}" cancelled. Customer notified.`);
      setCancelModal(null);
      setCancelReason('');
    } catch (err) {
      toast.error('Failed to cancel item');
    } finally {
      setCancelling(false);
    }
  };

  const handleAdvanceAll = async (groupOrders) => {
    const toAdvance = groupOrders.filter((o) => kitchenNext(o.status, o.order_type));
    if (!toAdvance.length) return;
    const done = await Promise.all(toAdvance.map(async (order) => {
      const next = kitchenNext(order.status, order.order_type);
      const data = await send(order.id, () => updateOrderStatus(order.id, next), (o) => o.status === next);
      if (!data) return null;
      applyOrder(data.order);
      if (next === 'ready') printReadySlip(data.order);
      return { order, from: order.status, next };
    }));
    noteChange(done.filter(Boolean));
  };

  const handleAcceptOrder = async (orderId) => {
    const data = await send(orderId, () => acceptOrder(orderId), (o) => o.status !== 'pending');
    if (!data) return;
    applyOrder(data.order);
    toast.success('Order accepted');
  };

  const handleAcceptItem = async (orderId, itemId) => {
    const data = await send(orderId, () => acceptItem(orderId, itemId),
      (o) => (o.items || []).some((i) => i.id === itemId && i.accepted));
    if (!data) return;
    applyOrder(data.order);
    toast.success('Item accepted');
  };

  const handleRejectItemSubmit = async () => {
    if (!rejectItemReason.trim() || !rejectItemModal) return;
    setRejectingItem(true);
    try {
      const { data } = await rejectItem(rejectItemModal.orderId, rejectItemModal.itemId, rejectItemReason.trim());
      setOrders((prev) => {
        if (!KITCHEN_STATUSES.includes(data.order.status)) return prev.filter((o) => o.id !== rejectItemModal.orderId);
        return prev.map((o) => (o.id === rejectItemModal.orderId ? data.order : o));
      });
      toast.success(`"${rejectItemModal.itemName}" rejected — customer notified`);
      setRejectItemModal(null);
      setRejectItemReason('');
    } catch (err) { toast.error(`Couldn't reject item: ${getApiError(err)}`); }
    finally { setRejectingItem(false); }
  };

  const handleRejectOrder = async () => {
    if (!rejectReason.trim() || !rejectModal) return;
    setRejecting(true);
    try {
      const { data } = await rejectOrder(rejectModal.orderId, rejectReason.trim());
      setOrders((prev) => {
        if (!KITCHEN_STATUSES.includes(data.order.status)) return prev.filter((o) => o.id !== rejectModal.orderId);
        return prev.map((o) => o.id === rejectModal.orderId ? data.order : o);
      });
      toast.success('Order rejected');
      setRejectModal(null);
      setRejectReason('');
    } catch (err) { toast.error(`Couldn't reject order: ${getApiError(err)}`); }
    finally { setRejecting(false); }
  };

  const toggleItemSelection = (orderId, itemId) => {
    setSelectedItems((prev) => {
      const s = new Set(prev[orderId] || []);
      s.has(itemId) ? s.delete(itemId) : s.add(itemId);
      return { ...prev, [orderId]: s };
    });
  };

  const handleServeSelected = async (orderId) => {
    const selected = selectedItems[orderId] || new Set();
    if (selected.size === 0) return;
    try {
      const results = await Promise.all(
        Array.from(selected).map((itemId) => updateItemStatus(orderId, itemId, 'served'))
      );
      const last = results[results.length - 1];
      setOrders((prev) => {
        if (!KITCHEN_STATUSES.includes(last.data.order.status)) return prev.filter((o) => o.id !== orderId);
        return prev.map((o) => (o.id === orderId ? last.data.order : o));
      });
      if (autoSlip) printKitchenToken(last.data.order, cafe?.name, Array.from(selected));
      setSelectedItems((prev) => ({ ...prev, [orderId]: new Set() }));
      toast.success(`${selected.size} item${selected.size > 1 ? 's' : ''} served`);
    } catch (err) {
      toast.error('Failed to serve selected items');
    }
  };

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
      setFullscreen(true);
    } else {
      document.exitFullscreen().catch(() => {});
      setFullscreen(false);
    }
  };

  // Group dine-in orders from the same table within TABLE_GROUP_WINDOW_MS.
  const groupByTable = (colOrders) => {
    const result = [];
    const tableGroups = new Map();
    for (const order of colOrders) {
      if (order.order_type === 'dine-in' && order.table_number) {
        const key = order.table_number;
        const orderTs = new Date(order.created_at).getTime();
        if (!tableGroups.has(key)) tableGroups.set(key, []);
        const groups = tableGroups.get(key);
        const last = groups[groups.length - 1];
        const lastTs = last ? Math.max(...last.orders.map((o) => new Date(o.created_at).getTime())) : -Infinity;
        if (last && orderTs - lastTs <= TABLE_GROUP_WINDOW_MS) {
          last.orders.push(order);
        } else {
          const group = { tableKey: key, orders: [order] };
          groups.push(group);
          result.push(group);
        }
      } else {
        result.push({ tableKey: null, orders: [order] });
      }
    }
    return result;
  };

  // When a filter is selected, pin the IDs that currently match so they stay
  // visible even after their status advances. Switching back to 'all' clears the pin.
  const setStatusFilter = useCallback((key) => {
    setStatusFilterRaw(key);
    if (key === 'all') {
      setPinnedIds(null);
    } else {
      const ids = new Set(orders.filter((o) => o.status === key).map((o) => o.id));
      setPinnedIds(ids);
    }
  }, [orders, setStatusFilterRaw]);

  const itemIsVeg    = (item) => item.is_veg === true;
  const itemIsNonVeg = (item) => item.is_veg === false;

  // For unified mode veg filter
  const orderMatchesVeg = (order) => {
    if (vegFilter === 'all') return true;
    const active = (order.items || []).filter((i) => i.item_status !== 'cancelled');
    if (!active.length) return true;
    const hasKnown = active.some((i) => i.is_veg !== undefined && i.is_veg !== null);
    if (!hasKnown) return true; // no is_veg data — show in all filters
    return vegFilter === 'veg' ? active.some(itemIsVeg) : active.some(itemIsNonVeg);
  };

  // Filtered + sorted orders for unified mode.
  // When a status filter is active, we show orders that EITHER currently match
  // OR were pinned (matched when the filter was applied) — so advancing an order
  // from e.g. pending→preparing never removes it from the "Pending" filter view.
  const baseOrders = orders
    .filter((o) => {
      if (statusFilter === 'all') return true;
      if (pinnedIds && pinnedIds.has(o.id)) return true; // pinned — stay visible
      return o.status === statusFilter;
    })
    .sort(rushFirst);

  const filteredOrders = baseOrders.filter(orderMatchesVeg);

  // For split kitchen mode — clone order but keep only relevant items visible
  // (items of the other type are still shown but dimmed; this keeps the card actionable)
  const vegOrders    = baseOrders.filter((o) => {
    const active = (o.items || []).filter(i => i.item_status !== 'cancelled');
    if (!active.length) return true;
    const hasKnown = active.some(i => i.is_veg !== undefined && i.is_veg !== null);
    return !hasKnown || active.some(itemIsVeg);
  });
  const nonVegOrders = baseOrders.filter((o) => {
    const active = (o.items || []).filter(i => i.item_status !== 'cancelled');
    if (!active.length) return true;
    const hasKnown = active.some(i => i.is_veg !== undefined && i.is_veg !== null);
    return !hasKnown || active.some(itemIsNonVeg);
  });

  const byStatus = KITCHEN_STATUSES.reduce((acc, s) => {
    acc[s] = orders.filter((o) => o.status === s).length;
    return acc;
  }, {});

  const STATUS_FILTER_CONFIG = [
    { key: 'all',       label: 'All',      activeBg: 'bg-white text-gray-900 border-white' },
    { key: 'pending',   label: 'New',      activeBg: 'bg-sky-500/20 border-sky-400 text-sky-200' },
    { key: 'confirmed', label: 'Accepted', activeBg: 'bg-blue-500/20 border-blue-400 text-blue-200' },
    { key: 'preparing', label: 'Cooking',  activeBg: 'bg-amber-500/20 border-amber-400 text-amber-200' },
    { key: 'ready',     label: 'Ready',    activeBg: 'bg-emerald-500/20 border-emerald-400 text-emerald-200' },
  ];
  const STATUS_BADGE_BG = { pending:'bg-sky-500', confirmed:'bg-blue-500', preparing:'bg-amber-500', ready:'bg-emerald-500' };

  // Shared card renderer — used by both unified and split panels
  const renderRail = (railOrders) => (
    <TicketRail orders={railOrders} now={now} getNext={kitchenNext}
      station={railStation} density={density} tv={tvMode}
      onBump={railStation ? handleStationBump : handleBump} onItemTap={handleItemTick}
      // Recall undoes order-level bumps; station screens tick items (tap again to undo)
      onRecall={railStation ? undefined : handleRecall} recallCount={recallStack.length} />
  );

  const renderCardFeed = (feedOrders, highlightVeg = null) => {
    if (viewMode === 'rail' || railStation) return renderRail(feedOrders);
    if (feedOrders.length === 0) return (
      <div className="flex flex-col items-center justify-center py-20 text-gray-600">
        <NavIcon name="kitchen" className="w-12 h-12 mb-3 opacity-40" />
        <p className="text-sm text-gray-500">
          {orders.length === 0 ? 'All clear. New orders appear here.' : 'No orders here'}
        </p>
      </div>
    );
    if (viewMode === 'rush') return (
      <div className="p-3 grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))' }}>
        {feedOrders.map((order) => (
          <RushCard key={order.id} order={order} now={now}
            onAdvance={handleAdvance} onItemUpdate={handleItemUpdate} />
        ))}
      </div>
    );

    const cardList = viewMode === 'combined'
      ? groupByTable(feedOrders).map((group) => ({
          key: group.tableKey || group.orders[0].id,
          status: group.orders[0].status,
          node: <CombinedTableCard group={group} status={group.orders[0].status} now={now}
                  onAdvance={handleAdvance} onAdvanceAll={handleAdvanceAll} onItemUpdate={handleItemUpdate} />,
        }))
      : feedOrders.map((order) => ({
          key: order.id,
          status: order.status,
          node: <KDSOrderCard order={order} status={order.status} now={now}
                  selectedItems={selectedItems} onAdvance={handleAdvance}
                  onItemUpdate={handleItemUpdate} onAcceptOrder={handleAcceptOrder}
                  onRejectOrder={(oid) => { setRejectModal({ orderId: oid }); setRejectReason(''); }}
                  onAcceptItem={handleAcceptItem}
                  onRejectItem={(oid, iid, name) => { setRejectItemModal({ orderId: oid, itemId: iid, itemName: name }); setRejectItemReason(''); }}
                  onServeSelected={handleServeSelected}
                  onCancelItem={(oid, iid, name, qty) => { setCancelModal({ orderId: oid, itemId: iid, itemName: name, lineQty: qty || 1, cancelQty: qty || 1 }); setCancelReason(''); }}
                  onToggleItem={toggleItemSelection}
                  prepInput={prepInput} onSetPrepTime={handleSetPrepTime} />,
        }));

    return (
      <div className="p-3 columns-1 sm:columns-2 xl:columns-3 gap-3">
        {cardList.map(({ key, status, node }) => (
          <div key={key} className="break-inside-avoid mb-3">
            <div className="flex items-center gap-1.5 mb-1.5 px-0.5">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-gray-400">
                <span className={`w-2 h-2 rounded-full ${STATUS_BADGE_BG[status] || 'bg-gray-600'}`} />
                {STATUS_FILTER_CONFIG.find(c => c.key === status)?.label || status}
              </span>
            </div>
            {node}
          </div>
        ))}
      </div>
    );
  };

  if (loading) {
    return (
      <div className="h-full bg-gray-950 flex items-center justify-center">
        <p className="text-gray-400 text-lg">Loading kitchen...</p>
      </div>
    );
  }

  // Touch-friendly button base classes — min 44px tap target, no double-tap zoom
  const TB = 'select-none touch-manipulation active:scale-95 transition-transform';

  // ── STATION-LOCKED MODE (/owner/kitchen?station=veg or ?station=nonveg) ──
  // This mode is for a dedicated physical screen: full screen, single-purpose,
  // no UI clutter, auto-fullscreen prompt. Bookmark the URL on the touch display.
  if (stationLock === 'veg' || stationLock === 'nonveg') {
    const isVeg      = stationLock === 'veg';
    const stationOrders = isVeg ? vegOrders : nonVegOrders;
    const headerBg   = isVeg ? 'bg-green-950'         : 'bg-red-950';
    const borderCol  = isVeg ? 'border-green-800'      : 'border-red-900';
    const dotBg      = isVeg ? 'bg-green-500'          : 'bg-red-500';
    const labelColor = isVeg ? 'text-green-200'        : 'text-red-200';
    const countBg    = isVeg ? 'bg-green-800 text-green-100' : 'bg-red-900 text-red-100';
    const stationLabel = isVeg ? 'Veg kitchen' : 'Non-veg kitchen';

    return (
      <div className="h-full bg-gray-950 text-white flex flex-col overflow-hidden">
        {statusBars}
        {/* Station header */}
        <div className={`flex-shrink-0 flex items-center gap-3 px-4 py-3 ${headerBg} border-b ${borderCol}`}>
          <VegMark veg={isVeg} size={18} decorative />
          <h1 className={`font-black text-lg uppercase tracking-wider ${labelColor}`}>{stationLabel}</h1>
          <span className={`ml-2 text-sm font-bold px-2.5 py-1 rounded-full ${countBg}`}>{stationOrders.length} orders</span>
          <span className="hidden md:inline text-xs text-gray-600 ml-1">— {cafe?.name}</span>

          {/* Status filter chips */}
          <div className="flex gap-1.5 overflow-x-auto scrollbar-none ml-auto">
            {STATUS_FILTER_CONFIG.map(({ key, label }) => (
              <button key={key} onClick={() => setStatusFilter(key)} aria-label={label} aria-pressed={statusFilter === key}
                className={`${TB} min-w-[44px] min-h-[40px] px-3 py-2 rounded-xl text-xs font-bold flex-shrink-0 transition-colors flex items-center gap-1.5 ${
                  statusFilter === key
                    ? isVeg ? 'bg-green-700 text-white' : 'bg-red-700 text-white'
                    : 'bg-gray-800/60 text-gray-400'
                }`}>
                <span>{label}</span>
                <span className={`text-[10px] px-1 rounded-full ${STATUS_BADGE_BG[key] ? STATUS_BADGE_BG[key] + ' text-white' : ''}`}>
                  {key !== 'all' ? (byStatus[key] || '') : ''}
                </span>
              </button>
            ))}
          </div>

          <button onClick={() => setSoundEnabled((s) => !s)} aria-label={soundEnabled ? 'Sound on' : 'Sound off'} aria-pressed={soundEnabled}
            className={`${TB} min-w-[44px] min-h-[40px] px-3 py-2 rounded-xl flex-shrink-0 inline-flex items-center justify-center ${soundEnabled ? 'bg-gray-800 text-white' : 'bg-gray-800 text-gray-500'}`}>
            <Icon name={soundEnabled ? 'volume' : 'volumeOff'} className="w-5 h-5" />
          </button>
          <button onClick={toggleFullscreen} aria-label={fullscreen ? 'Exit full screen' : 'Full screen'}
            className={`${TB} min-w-[44px] min-h-[40px] px-3 py-2 rounded-xl bg-gray-800 text-gray-300 flex-shrink-0 inline-flex items-center justify-center`}>
            <Icon name={fullscreen ? 'shrink' : 'expand'} className="w-5 h-5" />
          </button>
        </div>

        {/* Rush banner */}
        {viewMode === 'rush' && (
          <div className="flex-shrink-0 px-4 py-1.5 bg-orange-950/40 border-b border-orange-900/50 flex items-center gap-3">
            <span className="text-orange-300 font-bold text-xs inline-flex items-center gap-1"><Icon name="zap" className="w-3.5 h-3.5" /> Rush view</span>
            <span className="ml-auto text-orange-300 font-bold text-xs">{stationOrders.length} orders</span>
          </div>
        )}

        {/* Card feed */}
        <div className="flex-1 overflow-y-auto overscroll-contain">
          {renderCardFeed(stationOrders)}
        </div>

        {cancelModal && <CancelItemModal cancelModal={cancelModal} setCancelModal={setCancelModal} cancelReason={cancelReason} setCancelReason={setCancelReason} cancelling={cancelling} onSubmit={handleCancelItemSubmit} onClose={() => { setCancelModal(null); setCancelReason(''); }} TB={TB} />}
        {rejectModal && <RejectOrderModal rejectModal={rejectModal} rejectReason={rejectReason} setRejectReason={setRejectReason} rejecting={rejecting} onSubmit={handleRejectOrder} onClose={() => { setRejectModal(null); setRejectReason(''); }} TB={TB} />}
        {rejectItemModal && <RejectItemModal itemName={rejectItemModal.itemName} rejectReason={rejectItemReason} setRejectReason={setRejectItemReason} rejecting={rejectingItem} onSubmit={handleRejectItemSubmit} onClose={() => { setRejectItemModal(null); setRejectItemReason(''); }} TB={TB} />}
      </div>
    );
  }

  // ── NORMAL UNIFIED / SPLIT VIEW ──
  return (
    <div className="h-full bg-gray-950 text-white flex flex-col overflow-hidden">
      {statusBars}

      {/* ── Header ── */}
      {/* Phone: title + quick actions, then the view switch. md+: one row. */}
      <div className="flex flex-col lg:flex-row lg:items-center gap-2 px-3 md:px-5 py-2.5 bg-gray-900 border-b border-gray-800 flex-shrink-0">
        <div className="flex items-center gap-2 min-w-0 lg:mr-auto">
          <NavIcon name="kitchen" className="w-5 h-5 text-gray-400 flex-shrink-0" />
          <h1 className="font-bold text-lg truncate">
            {railStation ? (railStation === 'main' ? 'Main kitchen' : stations.find((st) => st.toLowerCase() === railStation) || railStation) : 'Kitchen'}
          </h1>
          <span className="text-xs bg-gray-800 text-gray-300 px-2 py-0.5 rounded-full font-bold tabular-nums" title="Active orders">{orders.length}</span>
          <span className={`hidden sm:inline-flex items-center gap-1.5 text-xs ${live ? 'text-emerald-400' : 'text-amber-400'}`}>
            <span className={`w-2 h-2 rounded-full ${live ? 'bg-emerald-400' : 'bg-amber-400 animate-pulse'}`} />
            {live ? 'Live' : 'Reconnecting'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 min-w-0">
          {/* View switch: words, not symbols */}
          <div className="flex flex-1 lg:flex-none gap-0.5 bg-gray-800 rounded-xl p-1" role="group" aria-label="Kitchen view">
            {[
              { key: 'rail',       label: 'Lanes',      short: 'Lanes'  },
              { key: 'combined',   label: 'By Table',   short: 'Tables' },
              { key: 'individual', label: 'Individual', short: 'Orders' },
              { key: 'rush',       label: 'Rush',       short: 'Rush'   },
            ].map(({ key, label, short }) => (
              <button key={key} onClick={() => setViewMode(key)} aria-label={`${label} view`} aria-pressed={viewMode === key}
                className={`${TB} flex-1 lg:flex-none min-h-[40px] px-3 rounded-lg text-xs font-bold transition-colors whitespace-nowrap ${
                  viewMode === key
                    ? key === 'rush' ? 'bg-orange-600 text-white' : 'bg-white text-gray-900'
                    : 'text-gray-400 hover:text-gray-200'
                }`}>
                {short}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-1.5 min-w-0 overflow-x-auto scrollbar-none lg:overflow-visible">
          <SoldOutButton dark />

          {/* Station screen picker — only once the café has assigned stations to categories */}
          {stations.length > 0 && (
            <select
              aria-label="Kitchen station"
              value={railStation || ''}
              onChange={(e) => {
                const next = new URLSearchParams(searchParams);
                if (e.target.value) next.set('station', e.target.value); else next.delete('station');
                setSearchParams(next, { replace: true });
              }}
              className="min-h-[44px] max-w-[140px] flex-shrink-0 px-3 rounded-xl text-xs font-bold bg-gray-800 text-gray-200 border-0 focus:ring-2 focus:ring-gray-500"
            >
              <option value="">All stations</option>
              <option value="main">Main kitchen</option>
              {stations.map((st) => <option key={st} value={st.toLowerCase()}>{st}</option>)}
            </select>
          )}

          {viewMode !== 'rail' && !railStation && (
            <button onClick={handleRecall} disabled={!recallStack.length}
              aria-label="Undo last change" title="Undo the last status change"
              className={`${TB} min-w-[44px] min-h-[44px] px-3 rounded-xl text-xs font-bold flex-shrink-0 bg-gray-800 text-gray-200 disabled:opacity-30 inline-flex items-center gap-1.5`}>
              <Icon name="undo" className="w-4 h-4" /> <span className="hidden sm:inline">Undo</span>
            </button>
          )}

          <button onClick={() => setSoundEnabled((s) => !s)} aria-label={soundEnabled ? 'Sound on' : 'Sound off'} aria-pressed={soundEnabled}
            title={soundEnabled ? 'New-order sound is on' : 'New-order sound is off'}
            className={`${TB} min-w-[44px] min-h-[44px] px-3 rounded-xl flex-shrink-0 inline-flex items-center justify-center ${soundEnabled ? 'bg-gray-800 text-white' : 'bg-gray-800 text-gray-500'}`}>
            <Icon name={soundEnabled ? 'volume' : 'volumeOff'} className="w-5 h-5" />
          </button>

          <KitchenMoreMenu items={[
            { key: 'slip', icon: 'printer', label: 'Serving slips', checked: autoSlip, onClick: () => setAutoSlip((v) => !v), keepOpen: true },
            { key: 'split', icon: 'layout', label: 'Veg / non-veg split', checked: kitchenView === 'split', onClick: () => setKitchenView((v) => (v === 'unified' ? 'split' : 'unified')), keepOpen: true },
            (viewMode === 'rail' || railStation) && { key: 'density', icon: 'list', label: 'Compact tickets', checked: density === 'compact', onClick: () => setDensity((d) => (d === 'compact' ? 'comfortable' : 'compact')), keepOpen: true },
            (viewMode === 'rail' || railStation) && { key: 'tv', icon: 'grid', label: 'TV mode (auto-page)', checked: tvMode, onClick: () => setTvMode((v) => !v), keepOpen: true },
            { key: 'd1', divider: true },
            { key: 'refresh', icon: 'refresh', label: refreshing ? 'Refreshing…' : 'Refresh orders', onClick: () => fetchOrders(true), disabled: refreshing },
            { key: 'fs', icon: fullscreen ? 'shrink' : 'expand', label: fullscreen ? 'Exit full screen' : 'Full screen', onClick: toggleFullscreen },
            { key: 'help', icon: 'help', label: 'How it works', onClick: () => setShowHelp(true) },
          ]} />
        </div>
      </div>

      {showHelp && <HowItWorksModal onClose={() => setShowHelp(false)} />}

      {/* ── Filter bar — hidden in split mode (split has its own panel headers) ── */}
      {kitchenView === 'unified' && (
        <div className="flex-shrink-0 bg-gray-900 border-b border-gray-800 px-3 py-2 flex items-center gap-2 overflow-x-auto scrollbar-none">
          {viewMode !== 'rail' && STATUS_FILTER_CONFIG.map(({ key, label, activeBg }) => {
            const count = key === 'all' ? orders.length : byStatus[key] || 0;
            const isActive = statusFilter === key;
            return (
              <button key={key} onClick={() => setStatusFilter(key)} aria-label={`${label} (${count})`} aria-pressed={isActive}
                className={`${TB} flex items-center gap-1.5 min-h-[40px] px-3 py-2 rounded-xl border text-xs font-bold whitespace-nowrap transition-all flex-shrink-0 ${
                  isActive ? activeBg : 'border-transparent text-gray-500 active:bg-gray-800'
                }`}>
                <span>{label}</span>
                {count > 0 && (
                  <span className={`min-w-[20px] h-5 px-1 rounded-full text-[10px] font-bold text-white flex items-center justify-center ${STATUS_BADGE_BG[key] || 'bg-gray-600'}`}>
                    {count}
                  </span>
                )}
              </button>
            );
          })}

          {viewMode !== 'rail' && <div className="w-px h-7 bg-gray-700 flex-shrink-0 mx-1" />}

          {[
            { key: 'all',    label: 'All',        cls: 'bg-gray-600/40 border-gray-500 text-white' },
            { key: 'veg',    label: 'Veg',     cls: 'bg-green-500/20 border-green-500 text-green-300' },
            { key: 'nonveg', label: 'Non-veg', cls: 'bg-red-500/20 border-red-500 text-red-300' },
          ].map(({ key, label, cls }) => (
            <button key={key} onClick={() => setVegFilter(key)} aria-pressed={vegFilter === key}
              className={`${TB} min-h-[40px] px-3 py-2 rounded-xl text-xs font-bold whitespace-nowrap border flex-shrink-0 transition-all inline-flex items-center gap-1.5 ${
                vegFilter === key ? cls : 'border-transparent text-gray-500 active:bg-gray-800'
              }`}>
              {key !== 'all' && <VegMark veg={key === 'veg'} size={12} decorative />}
              {label}
            </button>
          ))}
        </div>
      )}

      {/* ── Rush mode banner ── */}
      {viewMode === 'rush' && (
        <div className="flex-shrink-0 px-4 py-1.5 bg-orange-950/40 border-b border-orange-900/50 flex items-center gap-3">
          <span className="text-orange-300 font-bold text-xs inline-flex items-center gap-1"><Icon name="zap" className="w-3.5 h-3.5" /> Rush view: oldest first</span>
          <span className="ml-auto text-orange-300 font-bold text-xs">{(kitchenView === 'unified' ? filteredOrders : baseOrders).length} shown</span>
        </div>
      )}

      {/* ── SPLIT KITCHEN VIEW ── */}
      {kitchenView === 'split' ? (
        <div className="flex-1 flex overflow-hidden min-h-0">
          {/* Veg panel */}
          <div className="flex-1 flex flex-col min-w-0 border-r-2 border-green-900/60">
            <div className="flex-shrink-0 flex items-center gap-2 px-4 py-3 bg-green-950/50 border-b border-green-900/40">
              <span className="w-3 h-3 rounded-sm bg-green-500 flex-shrink-0" />
              <span className="font-black text-green-300 text-sm uppercase tracking-wider">Veg Kitchen</span>
              <span className="ml-auto bg-green-800 text-green-200 text-xs font-bold px-2 py-0.5 rounded-full">{vegOrders.length}</span>
              <div className="flex gap-1 overflow-x-auto scrollbar-none ml-2">
                {STATUS_FILTER_CONFIG.map(({ key, label }) => (
                  <button key={key} onClick={() => setStatusFilter(key)} aria-pressed={statusFilter === key}
                    className={`${TB} min-w-[36px] min-h-[36px] px-2.5 py-2 rounded-lg text-xs font-bold flex-shrink-0 transition-colors ${
                      statusFilter === key ? key === 'all' ? 'bg-green-700 text-white' : `${STATUS_BADGE_BG[key]} text-white` : 'bg-gray-800/60 text-gray-500'
                    }`}>{label}</button>
                ))}
              </div>
            </div>
            <div className="flex-1 overflow-y-auto overscroll-contain">
              {renderCardFeed(vegOrders)}
            </div>
          </div>

          {/* Non-veg panel */}
          <div className="flex-1 flex flex-col min-w-0">
            <div className="flex-shrink-0 flex items-center gap-2 px-4 py-3 bg-red-950/40 border-b border-red-900/40">
              <span className="w-3 h-3 rounded-sm bg-red-500 flex-shrink-0" />
              <span className="font-black text-red-300 text-sm uppercase tracking-wider">Non-Veg Kitchen</span>
              <span className="ml-auto bg-red-900 text-red-200 text-xs font-bold px-2 py-0.5 rounded-full">{nonVegOrders.length}</span>
              <div className="flex gap-1 overflow-x-auto scrollbar-none ml-2">
                {STATUS_FILTER_CONFIG.map(({ key, label }) => (
                  <button key={key} onClick={() => setStatusFilter(key)} aria-pressed={statusFilter === key}
                    className={`${TB} min-w-[36px] min-h-[36px] px-2.5 py-2 rounded-lg text-xs font-bold flex-shrink-0 transition-colors ${
                      statusFilter === key ? key === 'all' ? 'bg-red-700 text-white' : `${STATUS_BADGE_BG[key]} text-white` : 'bg-gray-800/60 text-gray-500'
                    }`}>{label}</button>
                ))}
              </div>
            </div>
            <div className="flex-1 overflow-y-auto overscroll-contain">
              {renderCardFeed(nonVegOrders)}
            </div>
          </div>
        </div>

      ) : (
        /* ── UNIFIED VIEW ── */
        viewMode === 'rail' || railStation ? (
          <div className="flex-1 min-h-0 flex flex-col">{renderRail(orders.filter(orderMatchesVeg))}</div>
        ) : (
        <div className="flex-1 overflow-y-auto overscroll-contain">
          {filteredOrders.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-gray-600 py-20">
              <NavIcon name="kitchen" className="w-12 h-12 mb-3 opacity-40" />
              <p className="text-sm text-gray-500">
                {orders.length === 0 ? 'All clear. New orders appear here with a chime.' : 'No orders match these filters'}
              </p>
            </div>
          ) : renderCardFeed(filteredOrders)}
        </div>
        )
      )}

      {cancelModal && <CancelItemModal cancelModal={cancelModal} setCancelModal={setCancelModal} cancelReason={cancelReason} setCancelReason={setCancelReason} cancelling={cancelling} onSubmit={handleCancelItemSubmit} onClose={() => { setCancelModal(null); setCancelReason(''); }} TB={TB} />}
      {rejectModal && <RejectOrderModal rejectModal={rejectModal} rejectReason={rejectReason} setRejectReason={setRejectReason} rejecting={rejecting} onSubmit={handleRejectOrder} onClose={() => { setRejectModal(null); setRejectReason(''); }} TB={TB} />}
      {rejectItemModal && <RejectItemModal itemName={rejectItemModal.itemName} rejectReason={rejectItemReason} setRejectReason={setRejectItemReason} rejecting={rejectingItem} onSubmit={handleRejectItemSubmit} onClose={() => { setRejectItemModal(null); setRejectItemReason(''); }} TB={TB} />}
    </div>
  );
}
