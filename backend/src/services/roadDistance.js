// Distance by road for the delivery fee (straight-line distance is usually
// ~30% shorter than the ride, so cafés were under-paid for delivery).
//
// Asks an OSRM routing server (ROUTING_URL; the free public one by default).
// Each answer is remembered for a day in the shared cache, so the fee shown in
// the cart and the fee charged with the order are the same number. If routing
// is slow or down, the straight line is used — never more than the customer
// was shown, never a stuck order.
const cache = require('../utils/cache');
const logger = require('../utils/logger');

const DEFAULT_URL = 'https://router.project-osrm.org';
const DAY_MS = 24 * 60 * 60 * 1000;

function straightKm(a, b) {
  const R = 6371;
  const dLat = (b.lat - a.lat) * Math.PI / 180;
  const dLng = (b.lng - a.lng) * Math.PI / 180;
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function routingUrl() {
  if (process.env.ROUTING_URL !== undefined) return process.env.ROUTING_URL.replace(/\/+$/, '');
  return process.env.NODE_ENV === 'test' ? '' : DEFAULT_URL;   // tests never call the internet
}

const r4 = (x) => Number(x).toFixed(4);   // ~11 m: the same doorstep hits the same entry

// → { km, byRoad } — km rounded to 2 decimals
async function deliveryKm(from, to, { timeoutMs = 2000 } = {}) {
  const straight = straightKm(from, to);
  const base = routingUrl();
  if (!base) return { km: +straight.toFixed(2), byRoad: false };

  const key = `road:${r4(from.lat)},${r4(from.lng)}:${r4(to.lat)},${r4(to.lng)}`;
  try {
    const hit = await cache.get(key);
    if (hit && Number.isFinite(hit.km)) return { km: hit.km, byRoad: !hit.fallback };
  } catch { /* cache down: ask the router */ }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(
      `${base}/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=false&alternatives=false&steps=false`,
      { signal: ctrl.signal, headers: { 'User-Agent': 'DineVerse/1.0 (delivery fee)' } }
    );
    const data = res.ok ? await res.json() : null;
    const meters = data?.code === 'Ok' ? data.routes?.[0]?.distance : null;
    if (!Number.isFinite(meters)) throw new Error(`no route (${res.status} ${data?.code || ''})`);
    // A road is never shorter than the straight line (rounding, map snapping)
    const km = +Math.max(meters / 1000, straight).toFixed(2);
    cache.set(key, { km }, DAY_MS).catch(() => {});
    return { km, byRoad: true };
  } catch (err) {
    logger.warn('Road distance unavailable, using straight line: %s', err.message);
    const km = +straight.toFixed(2);
    // Kept 10 min so the order is charged what the cart just showed
    cache.set(key, { km, fallback: true }, 10 * 60 * 1000).catch(() => {});
    return { km, byRoad: false };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { deliveryKm, straightKm };
