/**
 * NotificationCenter — persistent, DB-backed owner alerts.
 *
 * Lifecycle of a notification:
 *  1. Created on backend → persisted in DB → socket fires 'notification'
 *  2. On mount, fetches all unread from DB (catch-up after offline/refresh)
 *  3. Fresh socket events show a toast banner AND appear in the bell panel
 *  4. A notification disappears from the UI in exactly three ways:
 *       a. Owner navigates to the notification's related section (auto-dismiss)
 *       b. Owner clicks "View →" on a toast / panel entry (navigate + dismiss)
 *       c. Owner clicks "Dismiss" on an individual notification
 *     → "Mark all read" in the panel is an explicit bulk-clear option
 *  5. Each dismiss is independent — acting on one notification never removes another.
 */
import { useState, useEffect, useRef, useCallback } from 'react';
import { io } from 'socket.io-client';
import { Bell, CalendarDays, CircleCheck, TriangleExclamationPoint, Clock, Hand, ReceiptIndianRupee as Receipt, Volume2, VolumeX, ChevronRight } from 'lucide-react';
import SOCKET_URL from '../utils/socketUrl';
import { ownerSocketAuth } from '../utils/socketAuth';
import { useNavigate, useLocation } from 'react-router-dom';
import { playNotificationSound } from '../hooks/useSocketIO';
import { getNotifications, markAllRead, markOneRead } from '../services/api';
import { tableName } from '../utils/tableName';
import { fmtToken } from '../utils/formatters';

let globalSocket = null;

const TYPE_CONFIG = {
  new_order:       { icon: Bell,          bg: 'bg-orange-500', border: 'border-orange-600', label: 'New Order',       path: '/owner/orders'       },
  new_reservation: { icon: CalendarDays,  bg: 'bg-blue-600',   border: 'border-blue-700',   label: 'New Reservation', path: '/owner/reservations' },
  order_ready:     { icon: CircleCheck,   bg: 'bg-teal-600',   border: 'border-teal-700',   label: 'Order Ready',     path: '/owner/kitchen'      },
  item_sold_out:   { icon: TriangleExclamationPoint, bg: 'bg-red-600',    border: 'border-red-700',    label: 'Sold Out',        path: '/owner/inventory'    },
  new_waitlist:    { icon: Clock,         bg: 'bg-purple-600', border: 'border-purple-700', label: 'Waitlist Join',   path: '/owner/waitlist'     },
  service_waiter:  { icon: Hand,          bg: 'bg-amber-500',  border: 'border-amber-600',  label: 'Waiter Called',   path: '/owner/waiter'       },
  service_bill:    { icon: Receipt,       bg: 'bg-emerald-600', border: 'border-emerald-700', label: 'Bill Requested', path: '/owner/orders'       },
};

// Pop-ups stay on screen this long, then live on in the bell panel only
const TOAST_MS = { urgent: 12000, normal: 6000 };
const MAX_TOASTS = 3;

// Which notification types to clear when arriving at a route — and to skip
// showing at all while already on that screen (it shows them itself)
const ROUTE_CLEARS = {
  '/owner/orders':       ['new_order', 'order_ready'],
  '/owner/kitchen':      ['new_order', 'order_ready'],
  '/owner/reservations': ['new_reservation'],
  '/owner/inventory':    ['item_sold_out'],
  '/owner/waitlist':     ['new_waitlist'],
};

function requestBrowserNotifPermission() {
  if (!('Notification' in window)) return;
  if (Notification.permission === 'default') Notification.requestPermission();
}

function showBrowserNotif(title, body) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  if (!document.hidden) return;
  try { new Notification(title, { body, icon: '/icons/favicon-96x96.png', tag: title }); } catch {}
}

export default function NotificationCenter({ cafeId }) {
  const [alerts, setAlerts]           = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [panelOpen, setPanelOpen]     = useState(false);
  const [muted, setMuted]             = useState(() => localStorage.getItem('dv_sound') === 'false');
  const navigate  = useNavigate();
  const location  = useLocation();
  const seenIds   = useRef(new Set());
  const seenKeys  = useRef(new Map()); // "type:ref_id" → alert uid (same event arrives twice)
  const pathRef   = useRef(location.pathname);
  pathRef.current = location.pathname;
  const mutedRef  = useRef(muted);
  mutedRef.current = muted;

  const toggleMute = () => {
    setMuted((m) => {
      const next = !m;
      localStorage.setItem('dv_sound', String(!next));
      return next;
    });
  };

  const hasUrgent = alerts.some((a) => a.type === 'new_order' || a.type === 'item_sold_out');

  // ── Load unread from DB on mount ───────────────────────────────────────
  useEffect(() => {
    if (!cafeId) return;
    requestBrowserNotifPermission();
    getNotifications()
      .then(({ data }) => {
        setUnreadCount(data.unread_count || 0);
        const unread = (data.notifications || []).filter((n) => !n.is_read);
        unread.forEach((n) => seenIds.current.add(n.id));
        setAlerts(unread.slice(0, 20).map((n) => dbToAlert(n, false)));
      })
      .catch(() => {});
  }, [cafeId]);

  // ── Socket: live notifications ─────────────────────────────────────────
  useEffect(() => {
    if (!cafeId) return;
    if (!globalSocket) {
      globalSocket = io(SOCKET_URL, {
        auth: ownerSocketAuth, withCredentials: true,
        reconnection: true,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 5000,
        transports: ['polling', 'websocket'],
      });
    }
    const socket = globalSocket;
    socket.emit('join_cafe', cafeId);
    const onConnect = () => socket.emit('join_cafe', cafeId);

    const onNotification = (notif) => {
      if (notif.id && seenIds.current.has(notif.id)) return;
      if (notif.id) seenIds.current.add(notif.id);

      // The server sends each order event twice (a stored notification and a
      // plain live event). Show it once; attach the stored id when it arrives.
      const key = notif.ref_id ? `${notif.type}:${notif.ref_id}` : null;
      if (key && seenKeys.current.has(key)) {
        if (notif.id) {
          const uid = seenKeys.current.get(key);
          setAlerts((prev) => prev.map((a) => (a.uid === uid && !a.dbId ? { ...a, dbId: notif.id } : a)));
          if (uid === null) markOneRead(notif.id).catch(() => {});
        }
        return;
      }

      // Already on the screen that shows these (Orders / Kitchen): no pop-up,
      // that screen has its own alert and chime
      if ((ROUTE_CLEARS[pathRef.current] || []).includes(notif.type)) {
        if (key) seenKeys.current.set(key, null);
        if (notif.id) markOneRead(notif.id).catch(() => {});
        return;
      }

      const alert = dbToAlert(notif, true);
      if (key) seenKeys.current.set(key, alert.uid);
      setAlerts((prev) => [alert, ...prev].slice(0, 20));
      setUnreadCount((c) => c + 1);
      const isUrgent = notif.type === 'new_order' || notif.type === 'item_sold_out';
      setTimeout(() => {
        setAlerts((prev) => prev.map((a) => (a.uid === alert.uid ? { ...a, fresh: false } : a)));
      }, isUrgent ? TOAST_MS.urgent : TOAST_MS.normal);
      if (!mutedRef.current) playNotificationSound();
      showBrowserNotif(notif.title, notif.body || '');
      // Vibrate on mobile for urgent events (new order / sold out)
      if (isUrgent) navigator.vibrate?.([150, 80, 150]);

      if (document.hidden) {
        const prev = document.title;
        document.title = notif.title;
        const restore = () => { document.title = prev; document.removeEventListener('visibilitychange', restore); };
        document.addEventListener('visibilitychange', restore);
      }
    };

    // Legacy socket events for backwards compat
    // Orders staff placed themselves (counter / waiter) need no alert
    const onNewOrder = (order) => (['staff', 'demo'].includes(order?.source) ? null : onNotification({
      id: null, type: 'new_order',
      title: `New order from ${order.customer_name ?? 'customer'}`,
      body: order.order_type === 'takeaway' ? 'Takeaway order' : order.order_type === 'delivery' ? 'Delivery order' : tableName(order.table_number),
      ref_id: order.id,
    }));
    const onOrderUpdated = (order) => {
      if (order.status === 'ready') onNotification({
        id: null, type: 'order_ready',
        title: `Order ${fmtToken(order.daily_order_number ?? order.order_number, order.order_type)} is ready`,
        body: order.order_type === 'takeaway' ? 'Pickup' : order.order_type === 'delivery' ? 'Delivery' : tableName(order.table_number),
        ref_id: order.id,
      });
    };

    // Answered elsewhere (a table call handled on any device): drop those
    // alerts and take the true count from the server
    const onRead = ({ ids } = {}) => {
      const gone = new Set(ids || []);
      setAlerts((prev) => prev.filter((a) => !gone.has(a.dbId)));
      getNotifications().then(({ data }) => setUnreadCount(data.unread_count || 0)).catch(() => {});
    };

    socket.on('connect',       onConnect);
    socket.on('notification',  onNotification);
    socket.on('notifications_read', onRead);
    socket.on('new_order',     onNewOrder);
    socket.on('order_updated', onOrderUpdated);

    const onLogout = () => {
      if (globalSocket) {
        globalSocket.disconnect();
        globalSocket = null;
      }
    };
    window.addEventListener('auth:logout', onLogout);

    return () => {
      socket.off('connect',       onConnect);
      socket.off('notification',  onNotification);
      socket.off('notifications_read', onRead);
      socket.off('new_order',     onNewOrder);
      socket.off('order_updated', onOrderUpdated);
      window.removeEventListener('auth:logout', onLogout);
    };
  }, [cafeId]);

  // ── Auto-dismiss when owner navigates to the related section ───────────
  useEffect(() => {
    const typesToClear = ROUTE_CLEARS[location.pathname];
    if (!typesToClear) return;

    setAlerts((prev) => {
      const toRemove = prev.filter((a) => typesToClear.includes(a.type));
      if (toRemove.length === 0) return prev;
      // Mark each as read in DB
      toRemove.forEach((a) => { if (a.dbId) markOneRead(a.dbId).catch(() => {}); });
      setUnreadCount((c) => Math.max(0, c - toRemove.length));
      return prev.filter((a) => !typesToClear.includes(a.type));
    });
  }, [location.pathname]);

  // ── Per-notification dismiss ────────────────────────────────────────────
  const dismiss = useCallback((alert) => {
    setAlerts((prev) => prev.filter((a) => a.uid !== alert.uid));
    setUnreadCount((c) => Math.max(0, c - 1));
    if (alert.dbId) markOneRead(alert.dbId).catch(() => {});
  }, []);

  // ── Bulk clear ─────────────────────────────────────────────────────────
  const handleMarkAllRead = useCallback(() => {
    setAlerts([]);
    setUnreadCount(0);
    setPanelOpen(false);
    markAllRead().catch(() => {});
  }, []);

  // ── Navigate to section and dismiss that specific notification ──────────
  const goTo = useCallback((alert) => {
    dismiss(alert);
    setPanelOpen(false);
    navigate(TYPE_CONFIG[alert.type]?.path || '/owner/orders');
  }, [dismiss, navigate]);

  return (
    <>
      {/* ── Bell button ── */}
      <button
        onClick={() => setPanelOpen((o) => !o)}
        className="relative p-2 rounded-lg hover:bg-gray-100 transition-colors"
        aria-label="Notifications"
      >
        {hasUrgent && (
          <span className="absolute inset-0 rounded-lg bg-red-400 opacity-0 animate-[urgentPing_1.5s_ease-in-out_infinite]" />
        )}
        <span className={`relative block text-gray-700 ${hasUrgent ? 'animate-[bellShake_0.5s_ease-in-out_2]' : ''}`}><Bell className="w-5 h-5" /></span>
        {unreadCount > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] bg-red-500 text-white text-[10px] font-bold rounded-full flex items-center justify-center px-1">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {/* ── Panel dropdown ── */}
      {panelOpen && (
        <>
          <div className="fixed inset-0 z-[9990]" onClick={() => setPanelOpen(false)} />
          <div className="absolute right-0 top-full mt-2 w-80 bg-white rounded-2xl shadow-2xl border border-gray-200 z-[9991] overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100">
              <span className="font-semibold text-gray-800 text-sm">Notifications</span>
              <div className="flex items-center gap-2">
                <button
                  onClick={toggleMute}
                  title={muted ? 'Sound off — click to enable' : 'Sound on — click to mute'}
                  className={`inline-flex items-center justify-center px-2 py-1 rounded-lg border transition-colors ${muted ? 'bg-gray-100 text-gray-400 border-gray-200' : 'bg-green-50 text-green-700 border-green-200'}`}
                >
                  {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                </button>
                {alerts.length > 0 && (
                  <button onClick={handleMarkAllRead} className="text-xs text-brand-600 hover:underline font-medium">
                    Clear all
                  </button>
                )}
              </div>
            </div>
            <div className="max-h-96 overflow-y-auto divide-y divide-gray-100">
              {alerts.length === 0 ? (
                <p className="text-center text-gray-400 text-sm py-8">No pending notifications</p>
              ) : (
                alerts.map((alert) => {
                  const cfg = TYPE_CONFIG[alert.type] || TYPE_CONFIG.new_order;
                  return (
                    <div key={alert.uid} className="flex items-start gap-3 px-4 py-3 hover:bg-gray-50">
                      <span className={`w-8 h-8 rounded-full ${cfg.bg} text-white flex items-center justify-center flex-shrink-0`}><cfg.icon className="w-4 h-4" /></span>
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-semibold text-gray-800 leading-snug">{alert.title}</p>
                        {alert.body && <p className="text-xs text-gray-500 mt-0.5 leading-snug">{alert.body}</p>}
                        <p className="text-[10px] text-gray-400 mt-1">{alert.age}</p>
                      </div>
                      <div className="flex flex-col gap-1 flex-shrink-0">
                        <button
                          onClick={() => goTo(alert)}
                          className="min-h-[32px] px-2.5 rounded-lg bg-brand-50 text-[11px] text-brand-700 hover:bg-brand-100 font-semibold whitespace-nowrap inline-flex items-center justify-center gap-0.5"
                        >
                          View <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                        <button
                          onClick={() => dismiss(alert)}
                          className="min-h-[32px] px-2.5 rounded-lg border border-gray-200 text-[11px] text-gray-700 hover:bg-gray-50 font-medium"
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </>
      )}

      {/* ── Toast banners (fresh live events only) ── */}
      <div className="fixed top-4 right-4 z-[9999] flex flex-col gap-2 w-80 max-w-[calc(100vw-2rem)] pointer-events-none">
        {alerts.filter((a) => a.fresh).slice(0, MAX_TOASTS).map((alert) => {
          const cfg = TYPE_CONFIG[alert.type] || TYPE_CONFIG.new_order;
          const isUrgent = alert.type === 'new_order' || alert.type === 'item_sold_out';
          return (
            <div
              key={alert.uid}
              className={`${cfg.bg} ${cfg.border} border rounded-xl shadow-2xl text-white overflow-hidden pointer-events-auto cursor-pointer`}
              style={{ animation: 'slideInRight 0.25s ease-out' }}
              onClick={() => goTo(alert)}
            >
              {/* Progress bar — drains over 12s for urgent, 6s otherwise */}
              <div className="h-1.5 bg-white/20 overflow-hidden">
                <div
                  className="h-full bg-white/50"
                  style={{ animation: `drainBar ${(isUrgent ? TOAST_MS.urgent : TOAST_MS.normal) / 1000}s linear forwards` }}
                />
              </div>
              <div className="px-4 py-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2 flex-1 min-w-0">
                    <span className="w-8 h-8 rounded-full bg-white/20 flex items-center justify-center flex-shrink-0"><cfg.icon className="w-4 h-4" /></span>
                    <div className="min-w-0">
                      <p className="text-xs font-bold uppercase tracking-wide opacity-80 mb-0.5">{cfg.label}</p>
                      <p className="text-sm font-semibold leading-snug">{alert.title}</p>
                      {alert.body && <p className="text-xs opacity-80 mt-0.5">{alert.body}</p>}
                      <p className="text-xs opacity-60 mt-1">Tap to view <ChevronRight className="inline-block w-4 h-4 align-[-3px]" aria-hidden="true" /></p>
                    </div>
                  </div>
                  <button
                    onClick={(e) => { e.stopPropagation(); dismiss(alert); }}
                    className="text-white/60 hover:text-white text-lg leading-none flex-shrink-0 mt-0.5"
                    aria-label="Dismiss"
                  >
                    ×
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <style>{`
        @keyframes slideInRight {
          from { transform: translateX(110%); opacity: 0; }
          to   { transform: translateX(0);   opacity: 1; }
        }
        @keyframes urgentPing {
          0%, 100% { opacity: 0; transform: scale(1); }
          50%       { opacity: 0.25; transform: scale(1.15); }
        }
        @keyframes bellShake {
          0%, 100% { transform: rotate(0deg); }
          20%       { transform: rotate(-18deg); }
          40%       { transform: rotate(18deg); }
          60%       { transform: rotate(-12deg); }
          80%       { transform: rotate(12deg); }
        }
        @keyframes drainBar {
          from { width: 100%; }
          to   { width: 0%; }
        }
      `}</style>
    </>
  );
}

// ── Helpers ──────────────────────────────────────────────────────────────────
let uidCounter = 0;

function dbToAlert(n, fresh) {
  const secs = Math.floor((Date.now() - new Date(n.created_at)) / 1000);
  const age  = secs < 60 ? `${secs}s ago`
             : secs < 3600 ? `${Math.floor(secs / 60)}m ago`
             : `${Math.floor(secs / 3600)}h ago`;
  return {
    uid:   ++uidCounter,
    dbId:  n.id || null,
    type:  n.type,
    title: n.title,
    body:  n.body || null,
    refId: n.ref_id || null,
    age,
    fresh,
  };
}
