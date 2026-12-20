import { useEffect, useRef, useState } from 'react';
import { playTune } from '../utils/orderTunes';
import { io } from 'socket.io-client';
import SOCKET_URL from '../utils/socketUrl';
import { ownerSocketAuth } from '../utils/socketAuth';

// Singleton AudioContext — browsers limit simultaneous contexts; reuse avoids leaks
let audioCtx = null;
function getAudioContext() {
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window['webkitAudioContext'])();
  }
  return audioCtx;
}

// Browsers keep sound off until someone taps the page. Screens that must not
// miss an order (kitchen) show a "tap to turn on sound" prompt until then.
export function soundIsLocked() {
  try { return getAudioContext().state !== 'running'; } catch { return false; }
}
export function unlockSound() {
  try { return getAudioContext().resume(); } catch { return Promise.resolve(); }
}

/**
 * useSocketIO — persistent Socket.io connection hook
 * Handles auto-reconnection, room management, and event listeners.
 * One socket per mounted component; it is disconnected on unmount (or when
 * cafeId changes) so navigating between owner pages doesn't pile up sockets.
 * onReconnect runs after every (re)join of the café room; return its fetch
 * promise so live events arriving meanwhile are applied after it.
 * Returns { connected } so a screen can warn when it isn't receiving live updates.
 */
export function useSocketIO(cafeId, onNewOrder, onOrderUpdated, onNewReservation, { onReconnect, events } = {}) {
  const socketRef = useRef(null);
  const [connected, setConnected] = useState(true);
  const onNewOrderRef = useRef(onNewOrder);
  const onOrderUpdatedRef = useRef(onOrderUpdated);
  const onNewReservationRef = useRef(onNewReservation);

  onNewOrderRef.current = onNewOrder;
  onOrderUpdatedRef.current = onOrderUpdated;
  onNewReservationRef.current = onNewReservation;
  const onReconnectRef = useRef(onReconnect);
  onReconnectRef.current = onReconnect;
  // Extra events { name: handler } — e.g. service_request on the waiter screen
  const eventsRef = useRef(events);
  eventsRef.current = events;

  useEffect(() => {
    if (!cafeId) return;

    if (!socketRef.current) {
      socketRef.current = io(SOCKET_URL, {
        auth: ownerSocketAuth, withCredentials: true,
        reconnection: true,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 5000,
        reconnectionAttempts: Infinity, // owner runs this all day; never give up
        transports: ['polling', 'websocket'], // polling first (reliable through Render proxy), upgrades to ws
      });
    }

    const socket = socketRef.current;

    // Once the server confirms the join, let the page refetch: orders placed
    // after its first load but before the join took effect (or while the
    // socket was down) never reach this screen as events. Events arriving
    // during that refetch are held and applied after it, so the refetched
    // list can't wipe them out.
    let catchingUp = false;
    let held = [];
    const deliver = (fn) => (payload) => {
      if (catchingUp) held.push(() => fn(payload));
      else fn(payload);
    };
    const join = () => socket.emit('join_cafe', cafeId, (res) => {
      if (!res?.ok || !onReconnectRef.current) return;
      catchingUp = true;
      Promise.resolve()
        .then(() => onReconnectRef.current())
        .catch(() => {})
        .finally(() => {
          catchingUp = false;
          const queued = held;
          held = [];
          queued.forEach((apply) => apply());
        });
    });
    if (socket.connected) join(); // otherwise the connect handler joins

    const handleNewOrder = deliver((order) => {
      playNotificationSound();
      if (onNewOrderRef.current) onNewOrderRef.current(order);
    });

    const handleOrderUpdated = deliver((updated) => {
      if (onOrderUpdatedRef.current) onOrderUpdatedRef.current(updated);
    });

    const handleNewReservation = deliver((reservation) => {
      if (onNewReservationRef.current) onNewReservationRef.current(reservation);
    });

    const handleConnect = () => { setConnected(true); join(); }; // first connect and every reconnect
    const handleDisconnect = () => setConnected(false);

    const handleConnectError = (error) => {
      setConnected(false);
      console.error('Socket connection error:', error);
    };

    socket.on('new_order', handleNewOrder);
    socket.on('order_updated', handleOrderUpdated);
    socket.on('new_reservation', handleNewReservation);
    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('connect_error', handleConnectError);
    const extraNames = Object.keys(eventsRef.current || {});
    const extraHandlers = extraNames.map((name) => {
      const h = deliver((payload) => eventsRef.current?.[name]?.(payload));
      socket.on(name, h);
      return [name, h];
    });

    return () => {
      socket.off('new_order', handleNewOrder);
      socket.off('order_updated', handleOrderUpdated);
      socket.off('new_reservation', handleNewReservation);
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('connect_error', handleConnectError);
      extraHandlers.forEach(([name, h]) => socket.off(name, h));
      socket.disconnect(); // also leaves every room server-side
      socketRef.current = null;
    };
  }, [cafeId]);

  return { connected };
}

export { SOUND_TUNES } from '../utils/orderTunes';

const TUNE_KEY = 'dv_sound_tune';
// Single on/off preference for every new-order sound (bell menu + KDS toggle)
export const SOUND_PREF_KEY = 'dv_sound';
let lastPlayedAt = 0;

// Several listeners hear the same new order (page hook, notification bell(s),
// KDS); the debounce makes that one sound. preview bypasses mute + debounce
// for the tune picker in Profile.
export function playNotificationSound(tuneId, { preview = false } = {}) {
  if (!preview) {
    if (localStorage.getItem(SOUND_PREF_KEY) === 'false') return;
    if (Date.now() - lastPlayedAt < 1500) return;
    lastPlayedAt = Date.now();
  }
  try {
    const ctx = getAudioContext();
    const id = tuneId || localStorage.getItem(TUNE_KEY) || 'classic';
    const doPlay = () => playTune(ctx, id);
    if (ctx.state === 'suspended') ctx.resume().then(doPlay).catch(() => {});
    else doPlay();
    if (!preview) startRinging(id);
  } catch (err) {
    console.warn('Could not play notification sound:', err);
  }
}

// "Keep ringing until someone looks": the tune repeats every 5 s, for up to
// a minute, until anyone touches the screen or presses a key
export const RING_PREF_KEY = 'dv_sound_repeat';
let ringTimer = null;
export function stopRinging() {
  if (ringTimer) { clearInterval(ringTimer); ringTimer = null; }
  window.removeEventListener('pointerdown', stopRinging, true);
  window.removeEventListener('keydown', stopRinging, true);
}
function startRinging(id) {
  if (localStorage.getItem(RING_PREF_KEY) !== 'true' || ringTimer) return;
  const until = Date.now() + 60000;
  ringTimer = setInterval(() => {
    if (Date.now() > until) return stopRinging();
    try { playTune(getAudioContext(), id); } catch { stopRinging(); }
  }, 5000);
  window.addEventListener('pointerdown', stopRinging, true);
  window.addEventListener('keydown', stopRinging, true);
}
