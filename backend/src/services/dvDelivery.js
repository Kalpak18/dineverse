// DineVerse delivery: the price of a delivery by a DineVerse rider, and who
// gets what. Settings: platform_settings key 'dv_delivery' (admin-editable).
//
//   Customer pays  delivery fee  ₹15 up to 2 km, then ₹5 per started km (max 7 km)
//                  handling      ₹3
//                  platform      ₹6   (replaces the ₹12 delivery app fee)
//   Rider earns    delivery fee + handling + tip (paid by DineVerse)
//   DineVerse      the platform charge
//   First DineVerse delivery of a signed-in customer: delivery fee free, paid
//   from the offers pool (only while the monthly budget allows).
const { getSetting, clearSetting } = require('../utils/platformSettings');

const DEFAULTS = {
  base_fee: 15, base_km: 2, per_km: 5, max_km: 7,
  handling: 3, platform: 6,
  first_free: true,
  search_mins: 3, alert_mins: 8,
};

const num = (v, d) => (Number.isFinite(parseFloat(v)) ? parseFloat(v) : d);
const pos = (v, d) => Math.max(0, num(v, d));

function normalise(s = {}) {
  return {
    base_fee: pos(s.base_fee, DEFAULTS.base_fee),
    base_km: pos(s.base_km, DEFAULTS.base_km),
    per_km: pos(s.per_km, DEFAULTS.per_km),
    max_km: Math.min(30, Math.max(1, num(s.max_km, DEFAULTS.max_km))),
    handling: pos(s.handling, DEFAULTS.handling),
    platform: pos(s.platform, DEFAULTS.platform),
    first_free: s.first_free !== false,
    search_mins: Math.min(30, Math.max(1, num(s.search_mins, DEFAULTS.search_mins))),
    alert_mins: Math.min(60, Math.max(2, num(s.alert_mins, DEFAULTS.alert_mins))),
  };
}

async function config() {
  return normalise((await getSetting('dv_delivery', DEFAULTS)) || DEFAULTS);
}

// Delivery fee for a trip of `km` (by road when known): whole rupees
function feeFor(cfg, km) {
  const extra = Math.max(0, Math.ceil((Number(km) || 0) - cfg.base_km - 1e-9));
  return Math.round(cfg.base_fee + cfg.per_km * extra);
}

// The café's delivery area under DineVerse riders: its own radius, at most max_km
const radiusFor = (cfg, cafe) => Math.min(parseFloat(cafe.delivery_radius_km) || cfg.max_km, cfg.max_km);

// First DineVerse delivery for this customer account? (none before that wasn't cancelled)
async function isFirstDelivery(q, accountId) {
  if (!accountId) return false;
  const { rows } = await q.query(
    `SELECT 1 FROM orders WHERE customer_account_id = $1 AND dv_delivery AND status <> 'cancelled' LIMIT 1`,
    [accountId]);
  return rows.length === 0;
}

// Approved DineVerse riders whose area covers the café (to allow the switch)
async function ridersNear(q, cafe) {
  if (!cafe.latitude || !cafe.longitude) return 0;
  const { rows: [r] } = await q.query(
    `SELECT COUNT(*)::int AS n FROM cafe_riders
      WHERE is_self_registered AND is_active AND registration_status = 'active'
        AND base_lat IS NOT NULL AND base_lng IS NOT NULL
        AND 6371 * 2 * ASIN(SQRT(
              POWER(SIN((RADIANS($1) - RADIANS(base_lat::FLOAT)) / 2), 2) +
              COS(RADIANS($1)) * COS(RADIANS(base_lat::FLOAT)) *
              POWER(SIN((RADIANS($2) - RADIANS(base_lng::FLOAT)) / 2), 2)
            )) <= LEAST(COALESCE(service_radius_km, 10), 10) + 5`,
    [parseFloat(cafe.latitude), parseFloat(cafe.longitude)]);
  return r.n;
}

module.exports = { DEFAULTS, normalise, config, feeFor, radiusFor, isFirstDelivery, ridersNear, clear: () => clearSetting('dv_delivery') };

// DineVerse deliveries nobody has taken `alert_mins` after the café accepted
// (and the customer paid): tell the café once, so it can deliver this one
// itself or call the customer. Run every minute by app.js.
async function alertUntaken(io) {
  const db = require('../config/database');
  const logger = require('../utils/logger');
  const cfg = await config();
  const { rows } = await db.query(
    `UPDATE orders o SET dv_alerted_at = NOW()
      FROM cafes c
     WHERE c.id = o.cafe_id AND o.dv_delivery AND o.rider_id IS NULL AND o.delivery_status = 'pending'
       AND o.status IN ('confirmed', 'preparing', 'ready') AND o.dv_alerted_at IS NULL
       AND COALESCE(o.advance_paid_at, o.created_at) < NOW() - make_interval(mins => $1::int)
       AND o.created_at > NOW() - INTERVAL '1 day'
     RETURNING o.id, o.cafe_id, c.email, COALESCE(o.daily_order_number, o.order_number) AS num`,
    [Math.round(cfg.alert_mins)]);
  if (!rows.length) return;
  const { notify } = require('./notificationService');
  const { sendToOwners } = require('../controllers/pushController');
  for (const o of rows) {
    logger.warn('DineVerse delivery %s (cafe %s): no rider after %d min', o.id, o.cafe_id, cfg.alert_mins);
    io?.to(`cafe:${o.cafe_id}`).emit('order_updated', { id: o.id, dv_no_rider: true });
    const msg = { title: `No DineVerse rider yet for order ${o.num}`, body: 'Deliver it with your own staff, or call the customer. We are still looking.' };
    notify(io, o.cafe_id, o.email, { type: 'delivery', ...msg, refId: o.id }).catch(() => {});
    sendToOwners(o.cafe_id, { kind: 'order', tag: `dv-${o.id}`, ...msg, url: '/owner/orders' }).catch(() => {});
  }
}
module.exports.alertUntaken = alertUntaken;
