const { body, validationResult } = require('express-validator');
const crypto = require('crypto');
const { razorpay } = require('../services/razorpayClient');
const db = require('../config/database');
const logger = require('../utils/logger');
const growth = require('../services/growth');
const { ok, fail, validationFail } = require('../utils/respond');
const asyncHandler = require('../utils/asyncHandler');
const { applyBestOffer, applyCoupon } = require('./offerController');
const { notify } = require('../services/notificationService');
const { lowStockAlerts } = require('../services/stock');
const { sendToOwners } = require('./pushController');
const { generateOrderToken, hasOrderToken, sentOrderTokens, safeEqual } = require('../utils/orderToken');
const { refundPrepaidOrder, refundOrderItem } = require('../services/refundService');
const { onlineOrderPaymentsEnabled } = require('../utils/platformSettings');
const { geocodeDeliveryAddress } = require('../services/geocodingService');
const { deliveryKm } = require('../services/roadDistance');
const dvDelivery = require('../services/dvDelivery');

// Orders placed before migration 074 have no customer_token — let them
// through so in-flight customers aren't locked out; they age out in a day.
// DineVerse's fee on a paid order, and whether anything is still open between
// the café and DineVerse:
//   • fee taken by Razorpay from an online advance (fee_online) is settled;
//     only the rest is due from the café
//   • rewards DineVerse gave (platform_discount_amount) keep the order open
//     ('cash_due') so they net off the café's balance
//   • fully prepaid the old way (payment_verified, no advance): auto_deducted
//   • DineVerse delivery: the rider's money the café collected (dv_due) is
//     always owed, so the order stays open ('cash_due') until settled
const COMMISSION_SQL = `
  commission_amount = GREATEST(0, COALESCE(platform_fee, 0) + COALESCE(growth_fee, 0) - COALESCE(fee_online, 0)),
  commission_status = CASE
    WHEN COALESCE(dv_due, 0) > 0 THEN 'cash_due'
    WHEN COALESCE(fee_online, 0) > 0 THEN
      CASE WHEN COALESCE(platform_fee, 0) + COALESCE(growth_fee, 0) - COALESCE(fee_online, 0) > 0
             OR COALESCE(platform_discount_amount, 0) > 0 THEN 'cash_due' ELSE 'auto_deducted' END
    WHEN payment_verified THEN 'auto_deducted'
    ELSE 'cash_due' END`;

// Same UPI ID rule as the frontend (utils/upiPay.js)
const UPI_VPA_RE = /^[a-z0-9._-]{2,256}@[a-z][a-z0-9.-]{1,63}$/i;
const canAccessOrder = (req, storedToken) => !storedToken || hasOrderToken(req, storedToken);

const { canonicalTableLabel } = require('../utils/tableLabel');

// Name to record against an action: "Ravi (cashier)" for staff, "Owner" otherwise
async function actorFor(req) {
  if (req.role === 'STAFF' && req.staffId) {
    const r = await db.query('SELECT name FROM cafe_staff WHERE id = $1 AND cafe_id = $2', [req.staffId, req.cafeId]).catch(() => null);
    const name = r?.rows?.[0]?.name || 'Staff';
    return { type: 'staff', id: req.staffId, name: `${name} (${req.staffRole || 'staff'})`.slice(0, 100) };
  }
  return { type: 'owner', id: req.cafeId, name: 'Owner' };
}
// When a counter that was offline syncs: the time the sale really happened.
// Only a sensible past moment is taken (not in the future, at most 3 days
// back); anything else falls back to now.
function offlineTime(v) {
  if (typeof v !== 'string') return null;
  const t = new Date(v);
  const now = Date.now();
  if (Number.isNaN(t.getTime()) || t.getTime() > now + 5 * 60 * 1000 || t.getTime() < now - 3 * 24 * 3600 * 1000) return null;
  return t.toISOString();
}
const offlineRef = (v) => (typeof v === 'string' && /^[A-Z0-9-]{1,40}$/i.test(v) ? v.toUpperCase() : null);
const canVoidServed = (req) => req.role === 'OWNER' || (req.role === 'STAFF' && req.staffRole === 'manager');


// A table's secret QR token → { id, label } (null if unknown/inactive)
async function tableFromQrToken(q, cafeId, token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{32,128}$/i.test(token.trim())) return null;
  const r = await q.query(
    `SELECT t.id, t.label, a.name AS area_name
     FROM cafe_tables t LEFT JOIN areas a ON a.id = t.area_id
     WHERE t.qr_token = $1 AND t.cafe_id = $2 AND t.is_active = true`,
    [token.trim(), cafeId]
  );
  if (!r.rows.length) return null;
  return { id: r.rows[0].id, label: canonicalTableLabel(r.rows[0].label, r.rows[0].area_name) };
}

// ─── Schedule helper ────────────────────────────────────────────
// Returns null (open) or a string reason why orders are blocked.
// opening_hours is the JSONB value from DB; tz is IANA timezone string.
function scheduleBlock(opening_hours, tz) {
  if (!opening_hours) return null; // no schedule set — rely on is_open toggle only

  // Convert UTC now to café local time using Intl
  const localStr = new Date().toLocaleString('en-CA', { timeZone: tz || 'Asia/Kolkata', hourCycle: 'h23' });
  // en-CA gives "YYYY-MM-DD, HH:MM:SS"
  const [, timePart] = localStr.split(', ');
  const [hh, mm] = timePart.split(':').map(Number);
  const nowMins = (hh % 24) * 60 + mm; // % 24: some ICU builds print 24:xx just after midnight

  const dayIndex = new Date().toLocaleDateString('en-US', { timeZone: tz || 'Asia/Kolkata', weekday: 'short' });
  // 'Sun', 'Mon' … → lowercase 3-letter
  const dayKey = dayIndex.slice(0, 3).toLowerCase();
  const daySchedule = opening_hours[dayKey];

  if (!daySchedule) return null; // day not configured — allow
  if (daySchedule.closed) return `Closed today — no orders accepted`;

  const [oh, om] = (daySchedule.open  || '00:00').split(':').map(Number);
  const [ch, cm] = (daySchedule.close || '23:59').split(':').map(Number);
  const openMins  = oh * 60 + om;
  const closeMins = ch * 60 + cm;

  if (nowMins < openMins) {
    const opensAt = daySchedule.open;
    return `Café not open yet — opens at ${opensAt}`;
  }
  if (nowMins >= closeMins) {
    const closedAt = daySchedule.close;
    return `Café is closed for the day — closed at ${closedAt}`;
  }
  return null; // within open window
}


// ─── Public: Customer places an order ─────────────────────────
// Haversine distance in km between two lat/lng points
function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Where a delivery goes and what it costs. GPS coordinates from the customer
// win; otherwise the typed address is geocoded. When the café has a location,
// a delivery location is mandatory — without it the radius check and per-km
// fee used to be silently skipped. Returns { error } or { fee, distanceKm, lat, lng }.
async function resolveDelivery(cafe, body) {
  // DineVerse riders: DineVerse's price list and delivery area, not the café's
  const dv = cafe.delivery_mode === 'dineverse' ? await dvDelivery.config() : null;
  if (dv) {
    if (!cafe.latitude || !cafe.longitude) return { error: 'This café has not set its location yet, so delivery is not available' };
    cafe = { ...cafe, delivery_radius_km: dvDelivery.radiusFor(dv, cafe) };
  }
  const base = parseFloat(cafe.delivery_fee_base) || 0;
  const lat = parseFloat(body.delivery_lat);
  const lng = parseFloat(body.delivery_lng);
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lng) &&
    Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);

  if (!cafe.latitude || !cafe.longitude) {
    // Café hasn't set its location — can't measure distance; flat fee
    return { fee: base, distanceKm: null, lat: hasCoords ? lat : null, lng: hasCoords ? lng : null };
  }

  let point = hasCoords ? { lat, lng } : null;
  let approximate = false;
  if (!point) {
    // Search only around the café: its delivery radius plus a margin, so an
    // address just outside still gets the "only within X km" message
    const g = await geocodeDeliveryAddress({
      address: body.delivery_address, address2: body.delivery_address2,
      city: body.delivery_city, zipcode: body.delivery_zipcode,
    }, { lat: parseFloat(cafe.latitude), lng: parseFloat(cafe.longitude), km: (parseFloat(cafe.delivery_radius_km) || 5) + 5 });
    if (g) { point = { lat: g.latitude, lng: g.longitude }; approximate = g.precision === 'pincode'; }
  }
  if (!point) {
    return { error: "We couldn't find that address on the map. Add your area, city and PIN code, or tap \"Use my current location\"." };
  }

  // The delivery area is a circle on the map (what the café set); the fee
  // follows the road the rider actually takes
  const from = { lat: parseFloat(cafe.latitude), lng: parseFloat(cafe.longitude) };
  const straight = haversineKm(from.lat, from.lng, point.lat, point.lng);
  if (straight > parseFloat(cafe.delivery_radius_km)) {
    // A PIN code area's centre can be kilometres from the street, so never
    // turn someone away on that guess: ask for a clearer address instead
    if (approximate) {
      return { error: "We couldn't find your street on the map. Add your area name (like Deccan or Kothrud), or tap \"Use my current location\"." };
    }
    return { error: `Delivery is only available within ${parseFloat(cafe.delivery_radius_km)} km of this café (you're about ${straight.toFixed(1)} km away)` };
  }
  const perKm = parseFloat(cafe.delivery_fee_per_km) || 0;
  const road = (perKm > 0 || dv) ? await deliveryKm(from, point) : { km: +straight.toFixed(2), byRoad: false };
  // Whole rupees, like every delivery app — '₹24.29' looks like a glitch
  const fee = dv ? dvDelivery.feeFor(dv, road.km) : Math.round(base + perKm * road.km);
  return {
    fee, distanceKm: road.km, byRoad: road.byRoad, approximate, lat: point.lat, lng: point.lng,
    dv: dv ? { handling: dv.handling, platform: dv.platform, first_free: dv.first_free } : null,
  };
}

// ─── Public: delivery fee quote for the cart ──────────────────
// The cart shows this fee before the order is placed, then sends the returned
// lat/lng with the order so createOrder computes the identical fee.
exports.getDeliveryQuote = asyncHandler(async (req, res) => {
  const { slug } = req.params;
  const cafeRes = await db.query(
    `SELECT latitude, longitude,
            COALESCE(delivery_enabled, false)   AS delivery_enabled,
            COALESCE(delivery_radius_km, 5)     AS delivery_radius_km,
            COALESCE(delivery_fee_base, 0)      AS delivery_fee_base,
            COALESCE(delivery_fee_per_km, 0)    AS delivery_fee_per_km,
            COALESCE(delivery_mode, 'self')     AS delivery_mode
     FROM cafes WHERE slug = $1 AND is_active = true`,
    [slug]
  );
  if (cafeRes.rows.length === 0) return fail(res, 'Café not found', 404);
  if (!cafeRes.rows[0].delivery_enabled) return fail(res, 'This café does not offer delivery', 400);

  const r = await resolveDelivery(cafeRes.rows[0], req.body || {});
  if (r.error) return fail(res, r.error, 400);
  // DineVerse riders: handling + platform charge, and whether this signed-in
  // customer's first DineVerse delivery is free
  let dv = null;
  if (r.dv) {
    const free = r.dv.first_free && req.customer && await dvDelivery.isFirstDelivery(db, req.customer.id)
      && await growth.budgetAllows(db, await growth.settings(), r.fee);
    dv = { handling_fee: r.dv.handling, platform_fee: r.dv.platform, fee_waived: free ? r.fee : 0, first_free: !!r.dv.first_free };
  }
  ok(res, { delivery_fee: r.fee, distance_km: r.distanceKm, by_road: !!r.byRoad, approximate: !!r.approximate, delivery_lat: r.lat, delivery_lng: r.lng, dineverse: dv });
});

exports.validateOrder = [
  body('customer_name').trim().notEmpty().withMessage('Your name is required'),
  body('order_type')
    .optional()
    .isIn(['dine-in', 'takeaway', 'delivery']).withMessage('order_type must be dine-in, takeaway, or delivery'),
  body('table_number')
    .if(body('order_type').not().equals('takeaway'))
    .if(body('order_type').not().equals('delivery'))
    .if((_, { req }) => !req.body.table_token) // a table QR scan names the table itself
    .trim().notEmpty().withMessage('Table number is required for dine-in orders'),
  body('customer_phone').optional().trim().isLength({ max: 20 }),
  body('client_order_id').optional().trim().isLength({ max: 64 }),
  body('items').isArray({ min: 1, max: 50 }).withMessage('An order needs 1–50 different items'),
  // IDs are UUIDs: anything else (an object, junk text) would crash the DB query
  body('items.*.menu_item_id').isUUID().withMessage('Invalid item in order'),
  body('items.*.variant_id').optional({ values: 'falsy' }).isUUID().withMessage('Invalid variant selection'),
  body('items.*.selected_modifiers').optional({ values: 'null' }).isArray().withMessage('Invalid add-on selection'),
  // Upper bound stops prank orders (10,000 coffees) flooding the kitchen.
  // toInt so "2" is added as a number, not glued on as text.
  body('items.*.quantity').isInt({ min: 1, max: 100 }).withMessage('Quantity must be between 1 and 100').toInt(),
  body('delivery_address')
    .if(body('order_type').equals('delivery'))
    .trim().notEmpty().withMessage('Delivery address is required'),
  body('delivery_phone')
    .if(body('order_type').equals('delivery'))
    .trim().notEmpty().withMessage('Phone number is required for delivery'),
];

exports.createOrder = asyncHandler(async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return validationFail(res, errors.array());

  const { slug } = req.params;
  const {
    customer_name, customer_phone, table_number, items, notes,
    order_type = 'dine-in', client_order_id, tip_amount = 0,
    reservation_id,
    // delivery fields
    delivery_address, delivery_address2, delivery_city, delivery_zipcode,
    delivery_phone, delivery_lat, delivery_lng, delivery_instructions,
  } = req.body;
  const tip = Math.max(0, Math.min(parseFloat(tip_amount) || 0, 10000));
  // Entered by staff at the counter (createStaffOrder / addItemsToOrder):
  // { table, partyId, addedTo } — same pricing as a customer order, but the
  // table is the one staff picked and the kitchen gets it already accepted
  const staff = req.staffOrder || null;
  // Dine-in table is provisional (typed by the customer) until resolved from a
  // table QR token below — only then is the order allowed onto a table bill.
  let tableNum = (order_type === 'takeaway' || order_type === 'delivery') ? (order_type === 'delivery' ? 'Delivery' : 'Takeaway') : (table_number || '');
  const isDineIn = order_type !== 'takeaway' && order_type !== 'delivery';

  const client = await db.pool.connect();
  let released = false;
  try {
    await client.query('BEGIN');

    // Verify café exists and is open — scoped by slug; fetch tax config + schedule + email + delivery config
    const cafeResult = await client.query(
      `SELECT id, email, is_open,
              COALESCE(gst_rate, 0)::int     AS gst_rate,
              COALESCE(tax_inclusive, false) AS tax_inclusive,
              opening_hours,
              COALESCE(timezone, 'Asia/Kolkata') AS timezone,
              latitude, longitude,
              COALESCE(delivery_enabled, false)   AS delivery_enabled,
              COALESCE(delivery_radius_km, 5)     AS delivery_radius_km,
              COALESCE(delivery_fee_base, 0)      AS delivery_fee_base,
              COALESCE(delivery_fee_per_km, 0)    AS delivery_fee_per_km,
              COALESCE(delivery_min_order, 0)     AS delivery_min_order,
              COALESCE(delivery_est_mins, 30)     AS delivery_est_mins,
              COALESCE(delivery_mode, 'self')     AS delivery_mode,
              COALESCE(commission_rate, 2)        AS commission_rate,
              upi_id, COALESCE(currency, 'INR')   AS currency,
              COALESCE(razorpay_route_enabled, false) AS route_on
       FROM cafes WHERE slug = $1 AND is_active = true AND setup_completed = true`,
      [slug]
    );
    if (cafeResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return fail(res, 'Café not found', 404);
    }
    const cafe = cafeResult.rows[0];
    if (cafe.is_open === false && !staff) {
      await client.query('ROLLBACK');
      return fail(res, 'This café is currently closed and not accepting orders', 403);
    }
    // Check time-based schedule (only when opening_hours are configured)
    const scheduleReason = staff ? null : scheduleBlock(cafe.opening_hours, cafe.timezone);
    if (scheduleReason) {
      await client.query('ROLLBACK');
      return fail(res, scheduleReason, 403);
    }
    const { id: cafeId, email: cafeEmail, gst_rate, tax_inclusive } = cafe;

    // Delivery-specific validation
    let deliveryFee = 0;
    let dvTerms = null;        // DineVerse riders: { handling, platform, first_free }
    let deliveryLat = null;
    let deliveryLng = null;
    if (order_type === 'delivery') {
      if (!cafe.delivery_enabled) {
        await client.query('ROLLBACK');
        return fail(res, 'This café does not offer delivery', 400);
      }
      const delivery = await resolveDelivery(cafe, req.body);
      if (delivery.error) {
        await client.query('ROLLBACK');
        return fail(res, delivery.error, 400);
      }
      deliveryFee = delivery.fee;
      deliveryLat = delivery.lat;
      deliveryLng = delivery.lng;
      dvTerms = delivery.dv;
    }

    // Validate all items belong to this café and are available — multi-tenant scoped
    const itemIds = items.map((i) => i.menu_item_id);
    const uniqueItemIds = [...new Set(itemIds)];
    const menuResult = await client.query(
      `SELECT id, category_id, name, price, track_stock, stock_quantity FROM menu_items
       WHERE id = ANY($1) AND cafe_id = $2 AND is_available = true
       FOR UPDATE`,
      [uniqueItemIds, cafeId]
    );

    if (menuResult.rows.length !== uniqueItemIds.length) {
      await client.query('ROLLBACK');
      // Name the sold-out dishes so the customer knows what to remove
      const found = new Set(menuResult.rows.map((r) => String(r.id)));
      const missing = uniqueItemIds.filter((mid) => !found.has(String(mid)));
      let names = [];
      try {
        const r = await db.query(
          'SELECT id, name FROM menu_items WHERE id = ANY($1) AND cafe_id = $2', [missing, cafeId]);
        names = r.rows.map((x) => x.name);
      } catch { /* invalid ids — fall through to the generic message */ }
      return names.length
        ? (() => { const m = `Sold out: ${names.join(', ')} — please remove ${names.length > 1 ? 'them' : 'it'} from your cart`;
            return res.status(400).json({ success: false, message: m, error: m, errorCode: 'SOLD_OUT', sold_out_ids: missing }); })()
        : fail(res, 'One or more items are unavailable or invalid');
    }

    const menuMap = {};
    menuResult.rows.forEach((item) => { menuMap[item.id] = item; });
    const quantitiesByItem = items.reduce((acc, item) => {
      acc[item.menu_item_id] = (acc[item.menu_item_id] || 0) + item.quantity;
      return acc;
    }, {});

    // Stock check — reject if any tracked item has insufficient quantity
    for (const [menuItemId, quantity] of Object.entries(quantitiesByItem)) {
      const mi = menuMap[menuItemId];
      if (mi.track_stock && mi.stock_quantity !== null && mi.stock_quantity < quantity) {
        await client.query('ROLLBACK');
        return fail(res, `"${mi.name}" only has ${mi.stock_quantity} left in stock`);
      }
    }

    // Calculate total server-side (never trust client price)
    let total = 0;
    const variantIds = items
      .filter((i) => i.variant_id)
      .map((i) => i.variant_id);

    // One transaction connection runs one query at a time (pg queued these
    // anyway; sending them together is deprecated and breaks in pg 9)
    const inSequence = async (fns) => { const out = []; for (const f of fns) out.push(await f()); return out; };
    const [variantResult, availableVariantsResult, modifierGroupsResult] = await inSequence([
      () => (variantIds.length > 0
        ? client.query(
            `SELECT id, item_id, name, price FROM item_variants
             WHERE id = ANY($1) AND is_available = true`,
            [variantIds]
          )
        : Promise.resolve({ rows: [] })),
      () => client.query(
        `SELECT id, item_id FROM item_variants
         WHERE item_id = ANY($1) AND is_available = true`,
        [uniqueItemIds]
      ),
      () => client.query(
        `WITH effective_groups AS (
           SELECT mi.id AS item_id, cmg.group_id, cmg.sort_order, 0 AS source_rank
           FROM menu_items mi
           JOIN category_modifier_groups cmg ON cmg.category_id = mi.category_id
           WHERE mi.id = ANY($1) AND mi.cafe_id = $2
           UNION ALL
           SELECT img.item_id, img.group_id, img.sort_order, 1 AS source_rank
           FROM item_modifier_groups img
           WHERE img.item_id = ANY($1)
         ),
         deduped AS (
           SELECT DISTINCT ON (item_id, group_id) item_id, group_id, sort_order, source_rank
           FROM effective_groups
           ORDER BY item_id, group_id, source_rank DESC, sort_order
         )
         SELECT d.item_id, g.id AS group_id, g.name AS group_name,
                g.selection_type, g.is_required, g.min_selections, g.max_selections,
                o.id AS option_id, o.name AS option_name, o.price AS option_price
         FROM deduped d
         JOIN modifier_groups g ON g.id = d.group_id AND g.cafe_id = $2
         LEFT JOIN modifier_options o ON o.group_id = g.id AND o.is_available = true
         ORDER BY d.item_id, d.source_rank, d.sort_order, g.sort_order, o.sort_order`,
        [uniqueItemIds, cafeId]
      ),
    ]);

    const variantMap = variantResult.rows.reduce((acc, variant) => {
      acc[variant.id] = variant;
      return acc;
    }, {});
    const variantsByItem = availableVariantsResult.rows.reduce((acc, variant) => {
      acc[variant.item_id] = acc[variant.item_id] || [];
      acc[variant.item_id].push(variant);
      return acc;
    }, {});

    const modifierGroupsByItem = {};
    modifierGroupsResult.rows.forEach((row) => {
      modifierGroupsByItem[row.item_id] = modifierGroupsByItem[row.item_id] || {};
      const group = modifierGroupsByItem[row.item_id][row.group_id] || {
        id: row.group_id,
        name: row.group_name,
        selection_type: row.selection_type,
        is_required: row.is_required,
        min_selections: parseInt(row.min_selections, 10) || 0,
        max_selections: parseInt(row.max_selections, 10) || 1,
        options: {},
      };
      if (row.option_id) {
        group.options[row.option_id] = {
          id: row.option_id,
          name: row.option_name,
          price: parseFloat(row.option_price) || 0,
        };
      }
      modifierGroupsByItem[row.item_id][row.group_id] = group;
    });

    const orderItems = [];
    for (const i of items) {
      const menuItem = menuMap[i.menu_item_id];
      if (!menuItem) {
        await client.query('ROLLBACK');
        return fail(res, 'Invalid item in order', 400);
      }

      let unitPrice = parseFloat(menuItem.price) || 0;
      let variantName = null;
      if (i.variant_id) {
        const variant = variantMap[i.variant_id];
        if (!variant || variant.item_id !== i.menu_item_id) {
          await client.query('ROLLBACK');
          return fail(res, 'Invalid variant selection', 400);
        }
        unitPrice = parseFloat(variant.price) || unitPrice;
        variantName = variant.name;
      } else if ((variantsByItem[i.menu_item_id] || []).length > 0) {
        await client.query('ROLLBACK');
        return fail(res, `Please select a variant for "${menuItem.name}"`, 400);
      }

      const groups = Object.values(modifierGroupsByItem[i.menu_item_id] || {});
      const submittedModifiers = Array.isArray(i.selected_modifiers) ? i.selected_modifiers : [];
      const selectedByGroup = {};
      for (const mod of submittedModifiers) {
        const groupId = mod?.group_id;
        const optionId = mod?.option_id;
        const group = groups.find((g) => g.id === groupId);
        const option = group?.options?.[optionId];
        if (!group || !option) {
          await client.query('ROLLBACK');
          return fail(res, `Invalid or unavailable add-on selected for "${menuItem.name}"`, 400);
        }
        selectedByGroup[groupId] = selectedByGroup[groupId] || [];
        if (!selectedByGroup[groupId].some((selected) => selected.option_id === optionId)) {
          selectedByGroup[groupId].push({
            group_id: group.id,
            group_name: group.name,
            option_id: option.id,
            option_name: option.name,
            price: option.price,
          });
        }
      }

      for (const group of groups) {
        const selections = selectedByGroup[group.id] || [];
        const minSelections = group.is_required || selections.length > 0 ? group.min_selections : 0;
        const maxSelections = group.selection_type === 'single' ? 1 : group.max_selections;
        if (group.is_required && selections.length === 0) {
          await client.query('ROLLBACK');
          return fail(res, `Please select ${group.name} for "${menuItem.name}"`, 400);
        }
        if (selections.length < minSelections) {
          await client.query('ROLLBACK');
          return fail(res, `Please select at least ${minSelections} option(s) for ${group.name}`, 400);
        }
        if (selections.length > maxSelections) {
          await client.query('ROLLBACK');
          return fail(res, `Please select no more than ${maxSelections} option(s) for ${group.name}`, 400);
        }
      }

      const selectedModifiers = groups.flatMap((group) => selectedByGroup[group.id] || []);
      const modifierTotal = selectedModifiers.reduce((sum, mod) => sum + mod.price, 0);
      const subtotal = parseFloat((unitPrice + modifierTotal) * i.quantity).toFixed(2);
      total += parseFloat(subtotal);

      orderItems.push({
        menu_item_id: i.menu_item_id,
        quantity: i.quantity,
        unit_price: unitPrice + modifierTotal,
        item_name: menuItem.name, // never the client-sent name — kitchen + bill show this
        variant_id: i.variant_id || null,
        variant_name: variantName,
        selected_modifiers: selectedModifiers,
        modifier_total: modifierTotal,
      });
    }

    // Delivery minimum is on the item subtotal (before discounts, tax, fees)
    if (order_type === 'delivery' && total < parseFloat(cafe.delivery_min_order || 0)) {
      await client.query('ROLLBACK');
      return fail(res, `Minimum order for delivery is ₹${parseFloat(cafe.delivery_min_order)}`, 400);
    }

    // Apply best active offer or coupon code
    let offerId         = null;
    let platformOfferId = null;
    let offerFundedBy   = null;
    let discountAmount  = 0;
    let finalAmount     = total;

    if (req.body.coupon_code) {
      const result = await applyCoupon(cafeId, req.body.coupon_code, items, total, customer_phone || null, client);
      offerId         = result.offerId;
      platformOfferId = result.platformOfferId;
      offerFundedBy   = result.fundedBy;
      discountAmount  = result.discountAmount;
      finalAmount     = result.finalAmount;
    } else if (!staff?.offline) {
      // Entered on a counter with no internet: the bill was printed there
      // without the automatic offer, so the order must match that bill
      const result = await applyBestOffer(cafeId, items, total, customer_phone || null, client);
      offerId         = result.offerId;
      platformOfferId = result.platformOfferId;
      offerFundedBy   = result.fundedBy;
      discountAmount  = result.discountAmount;
      finalAmount     = result.finalAmount;
    }

    // Free order (staff meal / on the house): no offer, everything discounted
    if (staff?.comp) {
      offerId = null; platformOfferId = null; offerFundedBy = null;
      discountAmount = total; finalAmount = 0;
    }

    if (offerId && typeof offerId === 'string' && !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(offerId)) {
      logger.error('Invalid offerId format, ignoring offer:', offerId);
      offerId = null;
    }

    // ── DineVerse reward ladder (+ old credits): logged-in app customers only,
    // never staff orders. Paid by DineVerse from the offer pool — it joins the
    // platform-funded discount the café's dues already net off, so the café
    // still gets its full price.
    const growthCfg = await growth.settings();
    const firstVisitDiscount = 0;
    let instantDiscount = 0;
    let ladderKey = null;
    let creditsUsed = 0;
    if (req.customer && !staff) {
      const perks = await growth.perksFor(client, growthCfg, { cafeId, account: req.customer, phone: customer_phone });
      const useCredits = req.body.use_credits === true;
      // One offer per order: the café's offer (paid by the café) OR the
      // DineVerse reward, never both. offer_choice: 'dineverse' | 'cafe';
      // without it the bigger saving for the customer wins.
      let withReward = growth.computeDiscounts(growthCfg, perks, total, false);
      if (withReward.reward > 0 && !(await growth.budgetAllows(client, growthCfg, withReward.reward))) {
        withReward = { reward: 0 };
      }
      const choice = req.body.offer_choice;
      const takeReward = withReward.reward > 0 && (
        choice === 'dineverse' || (choice !== 'cafe' && withReward.reward > discountAmount));
      if (takeReward) {
        offerId = null; platformOfferId = null; offerFundedBy = null;
        discountAmount = 0; finalAmount = total;
      }
      const base = Math.max(0, total - discountAmount);
      const d = growth.computeDiscounts(growthCfg, takeReward ? perks : { ...perks, ladder: null }, base, useCredits);
      instantDiscount = d.reward;
      ladderKey = d.rewardKey;
      creditsUsed = d.credits;
    }
    const offerDiscount = discountAmount;
    const platformOfferPart = offerFundedBy === 'platform' ? discountAmount : 0;
    const dvDiscount = firstVisitDiscount + instantDiscount + creditsUsed;
    discountAmount += dvDiscount;
    finalAmount    -= dvDiscount;
    // Café pays the growth fee only when DineVerse brought/kept this customer
    const growthFee = (dvDiscount > 0 || platformOfferPart > 0)
      ? growth.r2(total * growthCfg.growth_fee_pct / 100) : 0;

    // ── Tax calculation ────────────────────────────────────────
    // tax_inclusive = true  → prices already include GST; extract tax from total
    // tax_inclusive = false → prices are pre-tax; add GST on top
    const rate = parseInt(gst_rate || 0);
    let taxAmount = 0;
    let trueTotal = total;         // gross total paid by customer (before discount+tip)
    let trueFinal;                 // final amount after discount + tip

    if (rate > 0) {
      if (tax_inclusive) {
        // GST is baked into item prices — extract: tax = total × rate/(100+rate)
        taxAmount  = parseFloat((total * rate / (100 + rate)).toFixed(2));
        trueFinal  = finalAmount + tip + deliveryFee;
      } else {
        // GST is added on top of item prices
        taxAmount  = parseFloat((total * rate / 100).toFixed(2));
        trueTotal  = total + taxAmount;
        // Discount applies to pre-tax subtotal; tax on discounted base
        const discountedBase = total - discountAmount;
        taxAmount  = parseFloat((discountedBase * rate / 100).toFixed(2));
        trueFinal  = discountedBase + taxAmount + tip + deliveryFee;
      }
    } else {
      trueFinal = finalAmount + tip + deliveryFee;
    }

    // Nothing is charged on a free order, so there is no GST on it
    if (staff?.comp) {
      taxAmount = 0;
      trueTotal = total;
      trueFinal = tip + deliveryFee;
    }

    // App fee — a flat ₹ on app delivery/takeaway, shown on the bill.
    // QR dine-in and staff orders pay none; menu prices are never changed.
    const commissionRate = 0;
    let platformFee = growth.appFeeFor(growthCfg, order_type, !!staff, total);
    // DineVerse riders: a platform charge in place of the app fee, plus a
    // handling charge; a signed-in customer's first DineVerse delivery has a
    // free delivery fee, paid from the offers pool while the budget allows
    let handlingFee = 0;
    let dvFeeWaived = 0;
    if (dvTerms) {
      platformFee = staff ? 0 : dvTerms.platform;
      handlingFee = dvTerms.handling;
      if (!staff && dvTerms.first_free && deliveryFee > 0 && req.customer
          && await dvDelivery.isFirstDelivery(client, req.customer.id)
          && await growth.budgetAllows(client, growthCfg, deliveryFee)) {
        dvFeeWaived = deliveryFee;
      }
    }
    trueFinal = parseFloat((trueFinal + platformFee + handlingFee - dvFeeWaived).toFixed(2));
    // What the café collects for the rider and hands to DineVerse
    const riderPay = dvTerms ? deliveryFee + handlingFee : 0;
    const dvDue = dvTerms ? Math.max(0, deliveryFee - dvFeeWaived) + handlingFee + tip : 0;

    // ── Trust check: the price the customer was shown must equal what we charge.
    // Frontend may pass `client_quoted_total` — the rupee amount on the "Place Order"
    // button. If it disagrees with our computed final by more than ₹1 (rounding),
    // refuse the order with a clear error so the customer can refresh and re-confirm
    // at the correct price. Prevents the "shown ₹306, charged ₹315" trust violation.
    if (req.body.client_quoted_total != null) {
      const quoted = parseFloat(req.body.client_quoted_total);
      if (!Number.isNaN(quoted) && Math.abs(quoted - trueFinal) > 1.0) {
        await client.query('ROLLBACK');
        logger.warn(
          'Order price drift for cafe %s: quoted ₹%s, computed ₹%s (Δ ₹%s)',
          cafeId, quoted.toFixed(2), trueFinal.toFixed(2), (trueFinal - quoted).toFixed(2)
        );
        return fail(
          res,
          `The total changed to ₹${trueFinal.toFixed(2)} (was ₹${quoted.toFixed(2)}) — an offer or price was updated. Check the bill and place the order again.`,
          409, 'PRICE_CHANGED'
        );
      }
    }

    // ── Takeaway advance (counter mode): the customer pays 50% or 100% to the
    // café's own UPI before the kitchen sees the order — no-show orders cost
    // the café nothing. Needs the café's UPI ID; with online payments on, the
    // Razorpay checkout covers this instead.
    let advancePct = null;
    let advanceAmount = null;
    let advanceMode = null;
    if ((order_type === 'takeaway' || dvTerms) && !staff && cafe.currency === 'INR') {
      // Razorpay when the café's payout account is live (confirmed automatically),
      // else the café's own UPI ID (the cashier confirms)
      if (cafe.route_on && await onlineOrderPaymentsEnabled()) advanceMode = 'online';
      else if (UPI_VPA_RE.test(String(cafe.upi_id || '').trim())) advanceMode = 'upi';
    }
    if (dvTerms && !staff && !advanceMode) {
      // The rider never carries the café's cash: no UPI, no DineVerse delivery
      await client.query('ROLLBACK');
      return fail(res, 'This café cannot take delivery orders right now', 400);
    }
    if (advanceMode) {
      advancePct = dvTerms ? 100 : parseInt(req.body.advance_pct, 10);
      if (![50, 100].includes(advancePct)) {
        await client.query('ROLLBACK');
        return fail(res, 'Takeaway needs an advance: choose 50% or full payment', 400);
      }
      advanceAmount = advancePct === 100 ? trueFinal : Math.ceil(trueFinal * advancePct / 100);
    }

    // Verified table: only from the table's secret QR token. Otherwise the
    // typed table is kept for staff but the order is held off table bills.
    let tableId = null;
    let tableVerified = !isDineIn;
    let partyId = null;
    let partySecret = null;
    if (isDineIn) {
      const qrTable = await tableFromQrToken(client, cafeId, req.body.table_token);
      if (qrTable) {
        tableId = qrTable.id;
        tableNum = qrTable.label;
        tableVerified = true;
      }
      if (staff?.table) {
        // Staff chose the table themselves — no QR needed
        tableId = staff.table.id;
        tableNum = staff.table.label;
        tableVerified = staff.table.verified !== false;
      }
      if (staff?.partyId) partyId = staff.partyId; // a round added to an existing order
      // Party = this device's orders, identified by a server-issued secret
      if (!partyId && typeof req.body.party_secret === 'string' && req.body.party_secret) {
        const p = await client.query('SELECT id, secret FROM dining_parties WHERE secret = $1 AND cafe_id = $2', [req.body.party_secret, cafeId]);
        if (p.rows.length) ({ id: partyId, secret: partySecret } = p.rows[0]);
      }
      if (!partyId) {
        const p = await client.query(
          'INSERT INTO dining_parties (cafe_id, secret) VALUES ($1, $2) RETURNING id, secret',
          [cafeId, generateOrderToken()]
        );
        ({ id: partyId, secret: partySecret } = p.rows[0]);
      }
    }

    // Insert order
    const customerToken = generateOrderToken();
    let orderResult;
    try {
      orderResult = await client.query(
        `INSERT INTO orders
           (cafe_id, customer_name, customer_phone, table_number, order_type,
            total_amount, discount_amount, tip_amount, final_amount,
            tax_amount, tax_rate,
            offer_id, platform_offer_id, platform_discount_amount,
            notes, client_order_id,
            delivery_address, delivery_address2, delivery_city, delivery_zipcode,
            delivery_phone, delivery_lat, delivery_lng, delivery_instructions,
            delivery_fee, delivery_status, reservation_id,
            platform_fee, platform_fee_rate, customer_token,
            table_id, table_verified, party_id,
            status, added_to_order_id, source,
            comp_type, comp_note, comp_by, payment_mode)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,
                 $15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,
                 $31,$32,$33,$34,$35,$36,$37,$38,$39,$40)
         RETURNING id, order_number, customer_name, customer_phone, table_number, order_type,
                   status, total_amount, discount_amount, tip_amount, final_amount,
                   tax_amount, tax_rate, notes, created_at,
                   delivery_address, delivery_phone, delivery_fee, delivery_status,
                   reservation_id, platform_fee, platform_fee_rate,
                   platform_offer_id, platform_discount_amount, delivery_code`,
        [cafeId, customer_name, customer_phone || null, tableNum, order_type,
         trueTotal, discountAmount, tip, trueFinal,
         taxAmount, rate,
         offerId || null,
         platformOfferId || null,
         platformOfferPart + dvDiscount,
         notes || null, client_order_id || null,
         order_type === 'delivery' ? (delivery_address || null) : null,
         order_type === 'delivery' ? (delivery_address2 || null) : null,
         order_type === 'delivery' ? (delivery_city || null) : null,
         order_type === 'delivery' ? (delivery_zipcode || null) : null,
         order_type === 'delivery' ? (delivery_phone || null) : null,
         order_type === 'delivery' ? deliveryLat : null,
         order_type === 'delivery' ? deliveryLng : null,
         order_type === 'delivery' ? (delivery_instructions || null) : null,
         deliveryFee || 0,
         order_type === 'delivery' ? 'pending' : null,
         reservation_id ? parseInt(reservation_id) : null,
         platformFee, commissionRate, customerToken,
         tableId, tableVerified, partyId,
         staff ? 'confirmed' : 'pending', staff?.addedTo || null, staff?.demo ? 'demo' : staff ? 'staff' : 'customer',
         staff?.comp?.type || null, staff?.comp?.note || null, staff?.comp?.by || null, staff?.comp ? 'comp' : null]
      );
      if (dvTerms) {
        const { rows: [d] } = await client.query(
          `UPDATE orders SET dv_delivery = TRUE, handling_fee = $2, dv_fee_waived = $3, dv_due = $4, rider_pay = $5
            WHERE id = $1 RETURNING dv_delivery, handling_fee, dv_fee_waived, dv_due, rider_pay`,
          [orderResult.rows[0].id, handlingFee, dvFeeWaived, dvDue, riderPay]);
        Object.assign(orderResult.rows[0], d);
      }
      // Billed offline: keep the printed bill number and the real sale time
      if (staff?.offline && (staff.offlineRef || staff.offlineAt)) {
        const { rows: [t] } = await client.query(
          `UPDATE orders SET offline_ref = $2, offline_at = $3::timestamptz, created_at = COALESCE($3::timestamptz, created_at)
            WHERE id = $1 RETURNING created_at`,
          [orderResult.rows[0].id, staff.offlineRef, staff.offlineAt]);
        orderResult.rows[0].created_at = t.created_at;
      }
    } catch (insertErr) {
      await client.query('ROLLBACK');
      client.release();
      released = true;
      if (insertErr.code === '23505' && insertErr.constraint === 'orders_client_order_id_idx') {
        // Idempotent: return the existing order so the client can resume normally
        const existingResult = await db.query(
          `SELECT o.id, o.customer_token, p.secret AS party_secret
           FROM orders o LEFT JOIN dining_parties p ON p.id = o.party_id
           WHERE o.client_order_id = $1 AND o.cafe_id = $2`,
          [client_order_id, cafeId]
        );
        if (existingResult.rows.length > 0) {
          const { id: existingId, customer_token: existingToken, party_secret: existingParty } = existingResult.rows[0];
          const existing = await getOrderWithItems(existingId);
          return ok(res, { order: { ...existing, customer_token: existingToken }, party_secret: existingParty }, 'Order already placed', 200);
        }
        return fail(res, 'This order has already been placed', 409);
      }
      throw insertErr;
    }
    const order = orderResult.rows[0];
    // Logged-in customer: the order joins their account (history on any phone)
    if (req.customer && !staff) {
      await client.query('UPDATE orders SET customer_account_id = $1 WHERE id = $2', [req.customer.id, order.id]);
    }
    if (advancePct) {
      await client.query(
        `UPDATE orders SET advance_pct = $2, advance_amount = $3, advance_status = 'due', advance_mode = $4 WHERE id = $1`,
        [order.id, advancePct, advanceAmount, advanceMode]
      );
    }
    if (dvDiscount > 0 || growthFee > 0) {
      try {
        await client.query('SAVEPOINT ladder');
        await client.query(
          'UPDATE orders SET first_visit_discount = $2, credits_used = $3, growth_fee = $4, instant_discount = $5, ladder_key = $6 WHERE id = $1',
          [order.id, firstVisitDiscount, creditsUsed, growthFee, instantDiscount, ladderKey]
        );
      } catch (e) {
        // Two orders racing for the same reward: only one gets it
        if (e.code !== '23505') throw e;
        await client.query('ROLLBACK');
        client.release();
        released = true;
        return fail(res, 'Your reward is already on another order — please refresh the cart', 409);
      }
      if (creditsUsed > 0) {
        await client.query(
          `INSERT INTO customer_credits (account_id, order_id, kind, amount) VALUES ($1, $2, 'use', $3)`,
          [req.customer.id, order.id, creditsUsed]
        );
      }
    }

    // Bulk insert order items
    const valuePlaceholders = orderItems
      .map((_, i) => `($1, $${i * 8 + 2}, $${i * 8 + 3}, $${i * 8 + 4}, $${i * 8 + 5}, $${i * 8 + 6}, $${i * 8 + 7}, $${i * 8 + 8}, $${i * 8 + 9})`)
      .join(', ');
    const itemValues = orderItems.flatMap((oi) => [
      oi.menu_item_id,
      oi.quantity,
      oi.unit_price,
      oi.item_name,
      oi.variant_id,
      oi.variant_name,
      JSON.stringify(oi.selected_modifiers),
      oi.modifier_total,
    ]);
    await client.query(
      `INSERT INTO order_items
         (order_id, menu_item_id, quantity, unit_price, item_name,
          variant_id, variant_name, selected_modifiers, modifier_total)
       VALUES ${valuePlaceholders}`,
      [order.id, ...itemValues]
    );

    // Decrement stock and auto-disable sold-out items
    for (const [menuItemId, quantity] of Object.entries(quantitiesByItem)) {
      const mi = menuMap[menuItemId];
      if (mi.track_stock && mi.stock_quantity !== null) {
        const newQty = mi.stock_quantity - quantity;
        await client.query(
          `UPDATE menu_items
           SET stock_quantity = $1,
               is_available   = CASE WHEN $1 <= 0 THEN false ELSE is_available END
           WHERE id = $2`,
          [newQty, menuItemId]
        );
        if (newQty <= 0) {
          req.io?.to(`cafe:${cafeId}`).emit('item_sold_out', { menu_item_id: menuItemId, name: mi.name });
          // Persist + email alert for sold-out (fire-and-forget, outside transaction)
          notify(req.io, cafeId, cafeEmail, {
            type:  'item_sold_out',
            title: `"${mi.name}" is sold out`,
            body:  'Stock hit zero — the item has been hidden from the menu.',
            refId: menuItemId,
            email: true,
          }).catch(() => {});
        }
      }
    }

    // Mark reservation as seated and link it to this order
    if (reservation_id) {
      await client.query(
        `UPDATE reservations
         SET status = 'seated', order_id = $1
         WHERE id = $2 AND cafe_id = $3 AND status IN ('pending', 'confirmed')`,
        [order.id, parseInt(reservation_id), cafeId]
      );
    }

    // Atomic uses_count increment with cap enforcement (still inside transaction).
    // The conditional UPDATE only succeeds if uses_count < max_uses (or max_uses is NULL).
    // If it fails, the offer is over its cap — strip the discount from this order
    // rather than blocking the order outright. Customer keeps their order, no over-redemption.
    if (offerId) {
      const upd = await client.query(
        `UPDATE offers SET uses_count = uses_count + 1
         WHERE id = $1 AND (max_uses IS NULL OR uses_count < max_uses)
         RETURNING id`,
        [offerId]
      );
      if (upd.rows.length === 0) {
        // Cap reached between preview and commit — revert the discount on this order
        await client.query(
          `UPDATE orders SET offer_id = NULL, discount_amount = discount_amount - $1,
                             final_amount = final_amount + $1
           WHERE id = $2`,
          [offerDiscount, order.id]
        );
        offerId = null;
        discountAmount -= offerDiscount;
      } else {
        // Log redemption for per-customer tracking
        await client.query(
          `INSERT INTO offer_redemptions (offer_id, order_id, cafe_id, customer_phone, discount_amount)
           VALUES ($1, $2, $3, $4, $5)`,
          [offerId, order.id, cafeId, customer_phone || null, offerDiscount]
        );
      }
    } else if (platformOfferId) {
      const upd = await client.query(
        `UPDATE platform_offers SET uses_count = uses_count + 1
         WHERE id = $1 AND (max_uses IS NULL OR uses_count < max_uses)
         RETURNING id`,
        [platformOfferId]
      );
      if (upd.rows.length === 0) {
        await client.query(
          `UPDATE orders SET platform_offer_id = NULL, platform_discount_amount = platform_discount_amount - $1,
                             discount_amount = discount_amount - $1,
                             final_amount = final_amount + $1
           WHERE id = $2`,
          [offerDiscount, order.id]
        );
        platformOfferId = null;
        discountAmount -= offerDiscount;
      } else {
        // Log redemption for per-customer tracking
        await client.query(
          `INSERT INTO offer_redemptions (platform_offer_id, order_id, cafe_id, customer_phone, discount_amount)
           VALUES ($1, $2, $3, $4, $5)`,
          [platformOfferId, order.id, cafeId, customer_phone || null, offerDiscount]
        );
      }
    }

    await client.query('COMMIT');
    // Hand the connection back now: the reads below take their own, and
    // holding this one meanwhile starves the pool during a rush
    client.release();
    released = true;

    // Raw materials that just dropped to their alert level
    lowStockAlerts(req.io, cafeId, cafeEmail, order.id);

    // Audit: initial order placement
    db.query(
      `INSERT INTO order_events (order_id, from_status, to_status, actor_type, actor_name)
       VALUES ($1, NULL, 'pending', 'customer', $2)`,
      [order.id, customer_name]
    ).catch(() => {});

    const fullOrder = await getOrderWithItems(order.id);
    if (advancePct) {
      // Waiting for the advance: the café sees it only when the money arrives
      logger.info('Order #%s at %s waits for a %d%% advance', order.order_number, slug, advancePct);
      return ok(res, { order: { ...fullOrder, customer_token: customerToken }, party_secret: partySecret }, 'Pay the advance to send your order', 201);
    }

    // Notify owner — persists in DB so they see it even after reconnect
    const orderLabel = order_type === 'delivery' ? 'Delivery' : order_type === 'takeaway' ? 'Takeaway' : (/^\d+$/.test(String(tableNum)) ? `Table ${tableNum}` : (tableNum || 'Table'));
    const itemCount  = items.reduce((s, i) => s + i.quantity, 0);
    // Real-time: push full order to kitchen display and orders page
    if (req.io) {
      req.io.to(`cafe:${cafeId}`).emit('new_order', fullOrder);
    }

    // Staff placed it themselves (counter / waiter): screens update through
    // the socket above, but nobody needs a "new order" alert or push for it
    if (!staff) {
      notify(req.io, cafeId, cafeEmail, {
        type:  'new_order',
        title: `New order from ${customer_name}`,
        body:  `${orderLabel} · ${itemCount} item${itemCount !== 1 ? 's' : ''} · ₹${fullOrder.final_amount}`,
        refId: fullOrder.id,
      }).catch(() => {});

      // Web Push to owner devices (fire-and-forget, outside transaction)
      sendToOwners(cafeId, {
        kind: 'order', tag: `order-${fullOrder.id}`,
        title: `New Order — ${orderLabel}`,
        body:  `${customer_name} · ${itemCount} item${itemCount !== 1 ? 's' : ''} · ₹${fullOrder.final_amount}`,
        url:   '/owner/orders',
      }).catch(() => {});
    }

    logger.info('Order #%s placed at café %s table %s', order.order_number, slug, table_number);
    // customer_token goes only to the customer — never in socket/owner payloads
    ok(res, { order: { ...fullOrder, customer_token: customerToken }, party_secret: partySecret }, 'Order placed', 201);
  } catch (err) {
    if (!released) await client.query('ROLLBACK');
    throw err; // re-throw — asyncHandler + global error middleware handles response
  } finally {
    if (!released) client.release();
  }
});

// ─── Staff: enter an order at the counter ───────────────────────
// POST /orders/staff  { order_type, table_id?, customer_name?, customer_phone?, items, notes? }
// Walk-ins, phone orders, a table that orders from the waiter. Priced exactly
// like a customer order (same createOrder), already accepted for the kitchen.
// Runs before validateOrder + createOrder on the route.
exports.prepareStaffOrder = asyncHandler(async (req, res, next) => {
  const { rows: [cafe] } = await db.query('SELECT slug FROM cafes WHERE id = $1', [req.cafeId]);
  if (!cafe) return fail(res, 'Café not found', 404);
  const orderType = ['dine-in', 'takeaway'].includes(req.body.order_type) ? req.body.order_type : 'takeaway';
  const offline = req.body.offline;   // entered while the counter had no internet
  const { offline_ref: rawOfflineRef, offline_at: rawOfflineAt } = req.body;
  const rawComp = req.body.comp;      // { type: 'staff' | 'guest', note? }: a free order
  let table = null;
  if (orderType === 'dine-in') {
    if (!req.body.table_id) return fail(res, 'Choose a table for a dine-in order', 400);
    const { rows: [t] } = await db.query(
      'SELECT id, label FROM cafe_tables WHERE id = $1 AND cafe_id = $2 AND is_active = true', [req.body.table_id, req.cafeId]);
    if (!t) return fail(res, 'Table not found', 404);
    table = { id: t.id, label: canonicalTableLabel(t.label), verified: true };
  }
  req.params.slug = cafe.slug;
  req.body = {
    order_type: orderType,
    customer_name: String(req.body.customer_name || '').trim().slice(0, 100) || (orderType === 'takeaway' ? 'Walk-in' : 'Table guest'),
    customer_phone: req.body.customer_phone || undefined,
    table_number: table?.label,
    items: req.body.items,
    notes: req.body.notes || undefined,
    // retried taps reuse it: the server returns the order it already made
    client_order_id: req.body.client_order_id || undefined,
  };
  const comp = await compFrom(req, res, rawComp);
  if (comp === false) return;
  req.staffOrder = { table, partyId: null, addedTo: null, offline: offline === true, comp,
    offlineRef: offline === true ? offlineRef(rawOfflineRef) : null, offlineAt: offline === true ? offlineTime(rawOfflineAt) : null };
  next();
});

// A free order: staff meal or on the house. Only the owner or a manager.
// Returns the comp details, null for a normal order, or false (already answered).
async function compFrom(req, res, raw) {
  if (raw == null || raw === false) return null;
  if (!['staff', 'guest'].includes(raw?.type)) { fail(res, 'Free order type must be staff or guest', 400); return false; }
  if (req.role !== 'OWNER' && req.staffRole !== 'manager') {
    fail(res, 'Only the owner or a manager can give food free', 403);
    return false;
  }
  let by = 'Owner';
  if (req.staffId) {
    const { rows: [s] } = await db.query('SELECT name FROM cafe_staff WHERE id = $1', [req.staffId]);
    by = s?.name || 'Manager';
  }
  const note = typeof raw.note === 'string' ? raw.note.trim().slice(0, 100) || null : null;
  return { type: raw.type, note, by: String(by).slice(0, 100) };
}

// ─── Staff: add items to an existing order (a new round / KOT) ──
// POST /orders/:id/add-items  { items, notes? }
// The original order is never changed (it may already be paid): the items
// go on a new order for the same table/customer, linked by added_to_order_id,
// so the kitchen gets a new ticket and the bill shows what's still due.
exports.prepareAddItems = asyncHandler(async (req, res, next) => {
  const { rows: [base] } = await db.query(
    `SELECT o.id, o.added_to_order_id, o.order_type, o.status, o.customer_name, o.customer_phone,
            o.table_number, o.table_id, o.table_verified, o.party_id, o.comp_type, o.comp_note, o.comp_by, c.slug
       FROM orders o JOIN cafes c ON c.id = o.cafe_id
      WHERE o.id = $1 AND o.cafe_id = $2`,
    [req.params.id, req.cafeId]
  );
  if (!base) return fail(res, 'Order not found', 404);
  if (base.status === 'cancelled') return fail(res, 'This order was cancelled — start a new order instead', 400);
  if (base.order_type === 'delivery') return fail(res, 'For a delivery, place a new delivery order', 400);
  const offline = req.body.offline === true;
  const { offline_ref: rawOfflineRef, offline_at: rawOfflineAt } = req.body;
  req.params.slug = base.slug;
  req.body = {
    order_type: base.order_type,
    customer_name: base.customer_name,
    customer_phone: base.customer_phone || undefined,
    table_number: base.order_type === 'dine-in' ? base.table_number : undefined,
    items: req.body.items,
    notes: req.body.notes || undefined,
    // retried taps reuse it: the server returns the order it already made
    client_order_id: req.body.client_order_id || undefined,
  };
  req.staffOrder = {
    table: base.order_type === 'dine-in' && base.table_id
      ? { id: base.table_id, label: base.table_number, verified: base.table_verified !== false }
      : null,
    partyId: base.party_id,
    addedTo: base.added_to_order_id || base.id,
    offline,
    offlineRef: offline ? offlineRef(rawOfflineRef) : null,
    offlineAt: offline ? offlineTime(rawOfflineAt) : null,
    // More items on a staff meal / on-the-house order are free too
    comp: base.comp_type ? { type: base.comp_type, note: base.comp_note, by: base.comp_by } : null,
  };
  next();
});

// ─── Staff: take payment at any time ────────────────────────────
// POST /orders/:id/payment  { payment_mode, cash_received?, payment_splits?, bill_total? }
// Records that the customer paid this order's balance. A takeaway can pay
// first and keep cooking; an order that is already Ready/Served is closed
// (status 'paid') in the same step.
exports.recordPayment = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { payment_mode, cash_received, payment_splits } = req.body;
  if (!['cash', 'upi', 'card', 'split'].includes(payment_mode)) return fail(res, 'payment_mode must be cash, upi, card or split', 400);
  let splits = null;
  if (payment_mode === 'split') {
    const ok_ = Array.isArray(payment_splits) && payment_splits.length >= 2 && payment_splits.length <= 20
      && payment_splits.every((p) => ['cash', 'upi', 'card'].includes(p?.mode) && Number(p?.amount) > 0);
    if (!ok_) return fail(res, 'payment_splits must be 2–20 shares, each { amount > 0, mode: cash|upi|card }', 400);
    splits = JSON.stringify(payment_splits.map((p) => ({ amount: Math.round(Number(p.amount) * 100) / 100, mode: p.mode })));
  }
  const cash = cash_received != null && cash_received !== '' ? parseFloat(cash_received) : null;
  if (cash != null && !(cash >= 0)) return fail(res, 'cash_received must be a positive amount', 400);
  const billTotal = parseFloat(req.body.bill_total);

  const r = await applyPayment({
    io: req.io, id, cafeId: req.cafeId, mode: payment_mode, cash, splits,
    billTotal: Number.isFinite(billTotal) && billTotal > 0 ? billTotal : null,
    // A table settled while the counter was offline: the guests have paid
    // and left, so the order closes whatever stage it shows
    close: req.body.close === true,
    // Taken while the counter was offline: when the money actually came in
    paidAt: req.body.offline === true ? offlineTime(req.body.paid_at) : null,
    actorType: req.role === 'STAFF' ? 'staff' : 'owner', actorId: req.staffId || req.cafeId,
  });
  if (r.error) return fail(res, r.error, r.status);
  ok(res, { order: r.order });
});

// Marks an order's balance as paid (one transaction, row-locked so two
// devices can't both take the same payment), closes it if it was Ready/Served
// and tells every screen. Shared by Mark Paid and "I've paid by UPI".
// Returns { order } or { error, status }.
async function applyPayment({ io, id, cafeId, mode, cash = null, splits = null, billTotal = null, close = false, paidAt = null, actorType, actorId, note = '' }) {
  const client = await db.pool.connect();
  let released = false;
  try {
    await client.query('BEGIN');
    const { rows: [o] } = await client.query(
      `SELECT status, payment_verified, amount_paid, COALESCE(final_amount, total_amount) AS due_total,
              order_type, delivery_status
         FROM orders WHERE id = $1 AND cafe_id = $2 FOR UPDATE`,
      [id, cafeId]
    );
    if (!o) { await client.query('ROLLBACK'); return { error: 'Order not found', status: 404 }; }
    if (o.status === 'cancelled') { await client.query('ROLLBACK'); return { error: 'This order was cancelled', status: 400 }; }
    const balance = parseFloat(o.due_total) - parseFloat(o.amount_paid);
    if (o.payment_verified || balance <= 0.004) { await client.query('ROLLBACK'); return { error: 'This order is already paid', status: 409 }; }
    // A delivery is finished only once it reaches the customer: paying at the
    // counter before it leaves records the money but keeps the order open
    const awaitingDelivery = o.order_type === 'delivery' && o.delivery_status !== 'delivered';
    const closes = close || (['ready', 'served'].includes(o.status) && !awaitingDelivery);

    await client.query(
      `UPDATE orders SET
          amount_paid  = COALESCE(final_amount, total_amount),
          paid_at      = COALESCE($7::timestamptz, NOW()),
          payment_mode = $2,
          cash_received = $3,
          change_amount = CASE WHEN $3::numeric IS NULL THEN NULL
                               ELSE $3::numeric - COALESCE($4::numeric, COALESCE(final_amount, total_amount) - amount_paid) END,
          payment_splits = COALESCE($5::jsonb, payment_splits),
          -- DineVerse's fee: the café collected the money itself (minus any
          -- part Razorpay already took from an online advance)
          ${COMMISSION_SQL},
          status = CASE WHEN $6 THEN 'paid' ELSE status END,
          updated_at = NOW()
        WHERE id = $1`,
      [id, mode, cash, billTotal, splits, closes, paidAt]
    );
    if (closes) {
      await client.query(
        `UPDATE order_items SET item_status = 'served', served_at = COALESCE(served_at, NOW())
          WHERE order_id = $1 AND item_status NOT IN ('cancelled', 'served')`, [id]);
    }
    await client.query('COMMIT');
    client.release();
    released = true;

    db.query(
      `INSERT INTO order_events (order_id, from_status, to_status, actor_type, actor_id, actor_name)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, o.status, closes ? 'paid' : o.status, actorType, actorId, `payment:${mode}${note ? ` ${note}` : ''}`.slice(0, 100)]
    ).catch(() => {});
    if (closes) onOrderClosed(cafeId, id);

    const fullOrder = await getOrderWithItems(id, cafeId);
    if (io) {
      io.to(`cafe:${cafeId}`).emit('order_updated', fullOrder);
      io.to(`order:${id}`).emit('order_updated', {
        id, status: fullOrder.status, amount_paid: fullOrder.amount_paid, final_amount: fullOrder.final_amount, updated_at: fullOrder.updated_at,
      });
    }
    return { order: fullOrder };
  } catch (err) {
    if (!released) await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    if (!released) client.release();
  }
}
exports.applyPayment = applyPayment;
exports.onOrderClosed = onOrderClosed;

// ─── Takeaway advance ─────────────────────────────────────────
// The cashier saw the customer's advance arrive in the café's UPI app:
// record it and send the order to the kitchen (it was hidden until now).
// Full advance = the order is paid; 50% leaves the rest for pickup.
async function releaseAdvance({ io, id, cafeId, utr, actorType, actorId }) {
  const { rows: [o] } = await db.query(
    `UPDATE orders SET advance_status = 'paid', advance_paid_at = NOW(), advance_utr = $3,
            amount_paid = CASE WHEN advance_pct = 100 THEN amount_paid ELSE advance_amount END,
            updated_at = NOW()
      WHERE id = $1 AND cafe_id = $2 AND advance_status = 'due' AND advance_mode = 'upi' AND status <> 'cancelled'
      RETURNING advance_pct`,
    [id, cafeId, utr || null]
  );
  if (!o) return { error: 'This advance was already handled', status: 409 };
  if (o.advance_pct === 100) {
    const r = await applyPayment({ io: null, id, cafeId, mode: 'upi', actorType, actorId, note: `advance utr:${utr || ''}` });
    if (r.error && r.status !== 409) logger.warn('full advance for %s not recorded as paid: %s', id, r.error);
  }
  return announceAdvance({ io, id, cafeId, how: 'received by UPI', actorType, actorId });
}
exports.releaseAdvance = releaseAdvance;

// The advance arrived (UPI confirmed by the cashier, or Razorpay): the order
// is a real order now — tell the kitchen, the café and the customer.
async function announceAdvance({ io, id, cafeId, how, actorType = 'system', actorId = null }) {
  const { rows: [o] } = await db.query(
    'SELECT advance_pct, advance_amount, customer_name FROM orders WHERE id = $1', [id]);
  db.query(
    `INSERT INTO order_events (order_id, from_status, to_status, actor_type, actor_id, actor_name)
     VALUES ($1, 'pending', 'pending', $2, $3, $4)`,
    [id, actorType, actorId, `advance:${o.advance_pct}% ₹${o.advance_amount} ${how}`.slice(0, 100)]
  ).catch(() => {});

  const fullOrder = await getOrderWithItems(id, cafeId);
  const itemCount = (fullOrder.items || []).reduce((n, i) => n + (i.quantity || 0), 0);
  io?.to(`cafe:${cafeId}`).emit('new_order', fullOrder);
  io?.to(`order:${id}`).emit('order_updated', {
    id, status: fullOrder.status, advance_status: 'paid', amount_paid: fullOrder.amount_paid,
    final_amount: fullOrder.final_amount, updated_at: fullOrder.updated_at,
  });
  const { rows: [c] } = await db.query('SELECT email FROM cafes WHERE id = $1', [cafeId]);
  notify(io, cafeId, c?.email, {
    type: 'new_order',
    title: `New order from ${o.customer_name}`,
    body: `${fullOrder.order_type === 'delivery' ? 'Delivery' : 'Takeaway'} · ${itemCount} item${itemCount !== 1 ? 's' : ''} · advance ₹${o.advance_amount} ${how}`,
    refId: id,
  }).catch(() => {});
  sendToOwners(cafeId, {
    kind: 'order', tag: `order-${id}`,
    title: `New Order — ${fullOrder.order_type === 'delivery' ? 'Delivery' : 'Takeaway'}`,
    body: `${o.customer_name} · advance ₹${o.advance_amount} ${how}`,
    url: '/owner/orders',
  }).catch(() => {});
  return { order: fullOrder };
}

// Takeaway orders whose advance never came (no claim waiting) are cancelled
// after ADVANCE_WAIT_MIN and their stock goes back on the menu.
const ADVANCE_WAIT_MIN = 20;
async function expireUnpaidAdvances(io) {
  const { rows } = await db.query(
    `UPDATE orders o SET status = 'cancelled', cancellation_reason = 'Advance not paid in time', updated_at = NOW()
      WHERE o.advance_status = 'due' AND o.status = 'pending'
        AND o.created_at < NOW() - ($1 || ' minutes')::interval
        AND NOT EXISTS (SELECT 1 FROM service_requests s
                         WHERE s.order_id = o.id AND s.type = 'paid' AND s.status = 'open')
      RETURNING o.id`,
    [String(ADVANCE_WAIT_MIN)]
  );
  for (const { id } of rows) {
    await db.query(
      `UPDATE menu_items mi SET stock_quantity = mi.stock_quantity + oi.quantity, is_available = true
         FROM order_items oi
        WHERE oi.order_id = $1 AND oi.menu_item_id = mi.id AND mi.track_stock = true AND mi.stock_quantity IS NOT NULL`,
      [id]
    );
    io?.to(`order:${id}`).emit('order_updated', { id, status: 'cancelled', cancellation_reason: 'Advance not paid in time' });
  }
  if (rows.length) logger.info('Cancelled %d takeaway orders with no advance', rows.length);
  return rows.length;
}
exports.expireUnpaidAdvances = expireUnpaidAdvances;
exports.getOrderWithItems = (...a) => getOrderWithItems(...a);

// ─── Staff: record a cash refund ─────────────────────────────────
// POST /orders/:id/cash-refund — the customer paid more than the order now
// costs (an item cancelled after paying, or the order cancelled): staff hand
// the difference back and record it here.
exports.recordCashRefund = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { rows: [o] } = await db.query(
    `UPDATE orders SET
        amount_paid = CASE WHEN status = 'cancelled' THEN 0 ELSE LEAST(amount_paid, COALESCE(final_amount, total_amount)) END,
        updated_at = NOW()
      WHERE id = $1 AND cafe_id = $2 AND NOT COALESCE(payment_verified, false)
        AND amount_paid > CASE WHEN status = 'cancelled' THEN 0 ELSE COALESCE(final_amount, total_amount) END
      RETURNING id`,
    [id, req.cafeId]
  );
  if (!o) return fail(res, 'No refund is owed on this order', 409);
  db.query(
    `INSERT INTO order_events (order_id, from_status, to_status, actor_type, actor_id, actor_name)
     SELECT id, status, status, $2, $3, 'cash_refund' FROM orders WHERE id = $1`,
    [id, req.role === 'STAFF' ? 'staff' : 'owner', req.staffId || req.cafeId]
  ).catch(() => {});
  const fullOrder = await getOrderWithItems(id, req.cafeId);
  req.io?.to(`cafe:${req.cafeId}`).emit('order_updated', fullOrder);
  ok(res, { order: fullOrder });
});

// After an order is closed as paid: loyalty points (once — see earnPoints)
function onOrderClosed(cafeId, id) {
  db.query('SELECT customer_phone, final_amount, commission_amount, commission_status, payment_mode FROM orders WHERE id = $1', [id])
    .then(({ rows: [o] }) => {
      if (!o) return;
      logger.info('Order %s paid: ₹%s commission — status=%s mode=%s', id, o.commission_amount, o.commission_status, o.payment_mode);
      require('./loyaltyController').earnPoints(cafeId, id, o.customer_phone, o.final_amount);
      require('../services/growth').earnCashback(id);
    })
    .catch((e) => logger.warn('post-paid hooks failed for order %s: %s', id, e.message));
}

// ─── Owner/Staff: get all orders ──────────────────────────────
exports.getOrders = asyncHandler(async (req, res) => {
  const { status, date, since, until, scope, page = 1 } = req.query;
  // scope=open: the manager's live list — EVERY order not yet paid/cancelled,
  // however old (a capped "latest N" feed let unpaid orders drop off a busy
  // day), plus what finished in the last 18 h for today's view
  const open = scope === 'open';
  const limit  = open ? 1000 : Math.min(parseInt(req.query.limit) || 50, 1000);
  const offset = (Math.max(parseInt(page), 1) - 1) * limit;

  // Takeaway still waiting for its advance: not an order for the café yet
  let whereClause = "WHERE o.cafe_id = $1 AND o.advance_status IS DISTINCT FROM 'due'";
  const params = [req.cafeId];
  let idx = 2;

  if (open)   whereClause += ` AND (o.status NOT IN ('paid', 'cancelled') OR o.updated_at >= NOW() - INTERVAL '18 hours')`;
  if (status) { whereClause += ` AND o.status = $${idx++}`; params.push(status); }
  if (date)   { whereClause += ` AND DATE(o.created_at) = $${idx++}`; params.push(date); }
  if (since && !Number.isNaN(Date.parse(since))) { whereClause += ` AND o.created_at >= $${idx++}`; params.push(new Date(since)); }
  if (until && !Number.isNaN(Date.parse(until))) { whereClause += ` AND o.created_at < $${idx++}`; params.push(new Date(until)); }

  const [countResult, ordersResult] = await Promise.all([
    // revenue: the true total for the filter, even when the page is capped
    db.query(`SELECT COUNT(*), COALESCE(SUM(COALESCE(o.final_amount, o.total_amount)), 0) AS revenue FROM orders o ${whereClause}`, params),
    db.query(
      `SELECT o.id, o.order_number,
              COALESCE(o.daily_order_number, o.order_number) AS daily_order_number,
              o.customer_name, o.customer_phone, o.table_number,
              o.order_type, o.status, o.kitchen_mode, o.accepted,
              o.total_amount, o.tax_amount, o.tax_rate, o.discount_amount,
              o.tip_amount, o.delivery_fee, o.final_amount,
              -- the bill shows the platform charge line; without these its
              -- lines didn't add up to the total
              o.platform_fee, o.platform_fee_rate, o.handling_fee, o.dv_fee_waived, o.dv_delivery,
              o.first_visit_discount, o.instant_discount, o.ladder_key, o.credits_used, o.credits_earned,
              o.advance_pct, o.advance_amount, o.advance_status, o.advance_utr, o.advance_paid_at, o.advance_mode, o.fee_online, o.platform_discount_amount,
              o.payment_verified, o.cancellation_reason, o.cancelled_by, o.cancel_after_served, o.offline_ref, o.offline_at, o.payment_mode, o.cash_received, o.payment_splits, o.comp_type, o.comp_note, o.comp_by,
              o.notes, o.created_at, o.updated_at,
              o.table_id, o.table_verified, o.party_id, o.moved_from_table, o.moved_at,
              o.amount_paid, o.paid_at, o.added_to_order_id, o.source, o.rush_at, o.receipt_prints, o.comp_type,
              -- the delivery panel on the order card (address, rider, progress)
              o.delivery_address, o.delivery_address2, o.delivery_city, o.delivery_phone, o.delivery_instructions,
              o.delivery_status, o.delivery_partner, o.driver_name, o.driver_phone, o.rider_id, o.delivered_at
       FROM orders o ${whereClause}
       ORDER BY o.created_at DESC
       LIMIT $${idx} OFFSET $${idx + 1}`,
      [...params, limit, offset]
    ),
  ]);

  // Batch-fetch all items in one query instead of N individual calls
  const orderIds = ordersResult.rows.map((o) => o.id);
  const itemsResult = orderIds.length > 0
    ? await db.query(
        'SELECT id, order_id, menu_item_id, item_name, quantity, unit_price, subtotal, variant_id, variant_name, selected_modifiers, modifier_total, item_status FROM order_items WHERE order_id = ANY($1)',
        [orderIds]
      )
    : { rows: [] };

  const itemsByOrderId = {};
  for (const item of itemsResult.rows) {
    if (!itemsByOrderId[item.order_id]) itemsByOrderId[item.order_id] = [];
    itemsByOrderId[item.order_id].push(item);
  }
  const orders = ordersResult.rows.map((o) => ({ ...o, items: itemsByOrderId[o.id] || [] }));

  ok(res, {
    orders,
    total: parseInt(countResult.rows[0].count),
    revenue: parseFloat(countResult.rows[0].revenue),
    page: parseInt(page),
    limit,
  });
});

// ─── Owner/Staff: kitchen display feed ────────────────────────
// Every active order (no page limit — on a busy day the generic list's limit
// pushed live orders off the screen), with the item fields the KDS needs.
const KITCHEN_STATUSES = ['pending', 'confirmed', 'preparing', 'ready'];
exports.getKitchenOrders = asyncHandler(async (req, res) => {
  const ordersResult = await db.query(
    `SELECT o.id, o.order_number,
            COALESCE(o.daily_order_number, o.order_number) AS daily_order_number,
            o.customer_name, o.table_number,
            o.order_type, o.status, o.kitchen_mode, o.accepted,
            o.total_amount, o.final_amount, o.payment_verified,
            o.notes, o.created_at, o.updated_at,
            o.table_id, o.table_verified, o.party_id, o.moved_from_table, o.moved_at,
            o.amount_paid, o.paid_at, o.added_to_order_id, o.source, o.rush_at, o.receipt_prints, o.comp_type
     FROM orders o
     WHERE o.cafe_id = $1 AND o.status = ANY($2) AND o.advance_status IS DISTINCT FROM 'due'
     ORDER BY o.created_at ASC
     LIMIT 1000`,
    [req.cafeId, KITCHEN_STATUSES]
  );
  const orderIds = ordersResult.rows.map((o) => o.id);
  const itemsResult = orderIds.length > 0
    ? await db.query(
        `SELECT oi.id, oi.order_id, oi.menu_item_id, oi.item_name, oi.quantity, oi.unit_price, oi.subtotal,
                oi.variant_id, oi.variant_name, oi.selected_modifiers, oi.modifier_total,
                oi.item_status, oi.accepted, oi.cancellation_reason,
                COALESCE(oi.sort_order, 0) AS sort_order,
                oi.preparing_at, oi.ready_at, oi.served_at, oi.cancelled_at,
                oi.prep_started_at, oi.prep_duration_mins,
                mi.is_veg, mi.default_prep_mins,
                COALESCE(NULLIF(cat.station, ''), NULLIF(pcat.station, '')) AS station
         FROM order_items oi
         LEFT JOIN menu_items mi ON mi.id = oi.menu_item_id
         LEFT JOIN categories cat ON cat.id = mi.category_id
         LEFT JOIN categories pcat ON pcat.id = cat.parent_id
         WHERE oi.order_id = ANY($1)
         ORDER BY oi.sort_order ASC, oi.id ASC`,
        [orderIds]
      )
    : { rows: [] };
  const itemsByOrderId = {};
  for (const item of itemsResult.rows) {
    (itemsByOrderId[item.order_id] ||= []).push(item);
  }
  // Stations this café uses, for the KDS station picker
  const stationsResult = await db.query(
    `SELECT DISTINCT station FROM categories
     WHERE cafe_id = $1 AND station IS NOT NULL AND station <> '' ORDER BY station`,
    [req.cafeId]
  );
  ok(res, {
    orders: ordersResult.rows.map((o) => ({ ...o, items: itemsByOrderId[o.id] || [] })),
    stations: stationsResult.rows.map((r) => r.station),
  });
});

// ─── Owner/Staff: get single order ────────────────────────────
exports.getOrderById = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const order = await getOrderWithItems(id, req.cafeId);
  if (!order) return fail(res, 'Order not found', 404);
  ok(res, { order });
});

// ─── Owner/Staff: update order status ─────────────────────────
exports.updateOrderStatus = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { status, cash_received, cancellation_reason, payment_mode, payment_splits } = req.body;

  const validStatuses = ['pending', 'confirmed', 'preparing', 'ready', 'served', 'paid', 'cancelled'];
  if (!validStatuses.includes(status)) return fail(res, 'Invalid status');
  // Taking payment is a cash-handling action — not for kitchen/waiter staff
  if (status === 'paid' && req.role === 'STAFF' && !['manager', 'cashier'].includes(req.staffRole)) {
    return fail(res, 'Not allowed for your role', 403);
  }
  // Cancelling a whole order is the till's call (the Orders screen); kitchen
  // and floor staff cancel single dishes with a reason instead.
  if (status === 'cancelled' && req.role === 'STAFF' && !['manager', 'cashier'].includes(req.staffRole)) {
    return fail(res, 'Ask the counter to cancel the whole order — you can cancel single dishes', 403);
  }
  // Every cancel says why: it is what the owner reads when revenue looks low
  if (status === 'cancelled' && !String(cancellation_reason || '').trim()) {
    return fail(res, 'Give a reason for cancelling this order', 400);
  }
  // Floor staff accept a customer's order and serve food; cooking steps
  // belong to the kitchen
  if (req.role === 'STAFF' && req.staffRole === 'waiter' && !['confirmed', 'served'].includes(status)) {
    return fail(res, 'Not allowed for your role: the kitchen moves orders through cooking', 403);
  }

  // Acquire a per-order advisory lock so concurrent requests for the same order
  // serialize here instead of both passing the transition check simultaneously.
  // hashtext() maps the UUID string to a 32-bit int for pg_try_advisory_xact_lock.
  const client = await db.pool.connect();
  let released = false;
  try {
    await client.query('BEGIN');
    const lockRes = await client.query(
      `SELECT pg_try_advisory_xact_lock(hashtext($1)) AS acquired`, [id]
    );
    if (!lockRes.rows[0].acquired) {
      await client.query('ROLLBACK');
      return fail(res, 'Order is already being updated — please try again', 409);
    }

  // Fetch current status + payment flag + transfer flag to set commission_status correctly
  const currentRow = await client.query(
    `SELECT status, razorpay_transfer_id,
            COALESCE(payment_mode, '') AS payment_mode,
            COALESCE(payment_verified, false) AS online_paid,
            -- paid in full already (online, or at the counter earlier):
            -- "complete" is then allowed from any active state
            (COALESCE(payment_verified, false) OR comp_type IS NOT NULL
              OR (amount_paid > 0 AND amount_paid >= COALESCE(final_amount, total_amount) - 0.004)) AS paid_in_full,
            COALESCE(amount_paid, 0) > 0 AS any_paid,
            -- the food reached the customer at some point (stepping the
            -- order back from Served does not undo that)
            (status = 'served'
              OR EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = orders.id AND oi.served_at IS NOT NULL)
              OR EXISTS (SELECT 1 FROM order_events e WHERE e.order_id = orders.id AND e.to_status = 'served')) AS was_served
     FROM orders WHERE id = $1 AND cafe_id = $2`,
    [id, req.cafeId]
  );
  if (currentRow.rows.length === 0) {
    await client.query('ROLLBACK');
    return fail(res, 'Order not found', 404);
  }
  const { status: currentStatus, paid_in_full: isPrepaid, online_paid: isOnlinePaid,
          razorpay_transfer_id: existingTransferId,
          payment_mode: existingPaymentMode, was_served: wasServed, any_paid: anyPaid } = currentRow.rows[0];

  // Once food was served or money taken, only the manager or owner can void it
  if (status === 'cancelled' && (wasServed || anyPaid) && !canVoidServed(req)) {
    await client.query('ROLLBACK');
    return fail(res, wasServed
      ? 'The food was already served. Only the manager or owner can cancel this order'
      : 'Money was already taken for this order. Only the manager or owner can cancel it', 403);
  }
  const actor = await actorFor(req);

  // Prepaid orders (Razorpay already charged) may be completed from any active state —
  // staff don't need to open the billing modal; they just mark it done.
  const TRANSITIONS = {
    pending:   ['confirmed', 'cancelled', ...(isPrepaid ? ['paid'] : [])],
    confirmed: ['preparing', 'cancelled', ...(isPrepaid ? ['paid'] : [])],
    // One step back = the KDS "Recall" (undo an accidental bump)
    preparing: ['ready',    'cancelled', 'confirmed', ...(isPrepaid ? ['paid'] : [])],
    // Paying at pickup / at the counter: a ready order can be paid without a
    // separate "served" step (takeaway lives in Ready until collected)
    ready:     ['served',   'preparing', 'paid'],
    served:    ['paid',     'ready'],
    paid:      [],
    cancelled: [],
  };
  if (!TRANSITIONS[currentStatus]?.includes(status)) {
    await client.query('ROLLBACK');
    return fail(res, `Cannot move order from "${currentStatus}" to "${status}"`, 400);
  }

  // Build dynamic SET clause
  const setClauses = ['status = $1'];
  const params = [status];
  let idx = 2;

  // "Was the food already made?" — decides whether raw stock goes back
  if (status === 'cancelled' && typeof req.body.food_made === 'boolean') {
    setClauses.push(`cancel_food_made = $${idx++}`);
    params.push(req.body.food_made);
  }
  if (status === 'cancelled' && cancellation_reason) {
    setClauses.push(`cancellation_reason = $${idx++}`);
    params.push(cancellation_reason.trim().slice(0, 500));
  }
  if (status === 'paid' && cash_received != null) {
    // Change is against what was billed: the whole table's bill when the
    // cash covers several orders (bill_total), else this order's final amount
    const billTotal = parseFloat(req.body.bill_total);
    if (Number.isFinite(billTotal) && billTotal > 0) {
      setClauses.push(`cash_received = $${idx++}`, `change_amount = $${idx - 1}::numeric - $${idx++}::numeric`);
      params.push(cash_received, billTotal);
    } else {
      setClauses.push(`cash_received = $${idx++}`, `change_amount = $${idx - 1}::numeric - COALESCE(final_amount, total_amount)`);
      params.push(cash_received);
    }
  }
  const validModes = ['cash', 'upi', 'card', 'online', 'split'];
  if (status === 'paid' && payment_mode && validModes.includes(payment_mode)) {
    setClauses.push(`payment_mode = $${idx++}`);
    params.push(payment_mode);
  } else if (status === 'paid') {
    setClauses.push(`payment_mode = COALESCE(payment_mode, 'cash')`);
  }
  if (status === 'paid') {
    // Closing as paid: whatever was still due is received now
    setClauses.push(
      'amount_paid = GREATEST(amount_paid, COALESCE(final_amount, total_amount))',
      'paid_at = COALESCE(paid_at, NOW())',
    );
  }
  if (status === 'cancelled') {
    setClauses.push(`cancelled_by = $${idx++}`, 'cancelled_at = NOW()', `cancel_after_served = $${idx++}`);
    params.push(actor.name, !!wasServed);
    if (wasServed) {
      // The meal was eaten: cancelling it afterwards does not cancel
      // DineVerse's fee, so the café still owes it
      setClauses.push(
        'commission_amount = GREATEST(0, COALESCE(platform_fee, 0) + COALESCE(growth_fee, 0))',
        "commission_status = 'cash_due'");
    } else {
      // No sale, no platform fee (money already taken is shown as a refund owed)
      setClauses.push('commission_amount = 0', "commission_status = 'pending'");
    }
  }
  if (status === 'paid') {
    // DineVerse's fee is recorded in the same statement as the payment, so a
    // paid order can never be missing it. Prepaid through DineVerse's Razorpay:
    // the platform already holds the fee (Route pays the café only the net).
    // Money the café collected itself (cash/UPI/card at the counter) leaves
    // the fee due from the café.
    setClauses.push(COMMISSION_SQL);
  }
  // Split bill: each share's amount + how it was paid (counter modes only)
  if (status === 'paid' && payment_mode === 'split' && payment_splits !== undefined) {
    const splits = Array.isArray(payment_splits) ? payment_splits : null;
    const valid = splits && splits.length >= 2 && splits.length <= 20 && splits.every((p) =>
      ['cash', 'upi', 'card'].includes(p?.mode) && Number.isFinite(Number(p?.amount)) && Number(p.amount) > 0);
    if (!valid) {
      await client.query('ROLLBACK');
      return fail(res, 'payment_splits must be 2–20 shares, each { amount > 0, mode: cash|upi|card }', 400);
    }
    setClauses.push(`payment_splits = $${idx++}::jsonb`);
    params.push(JSON.stringify(splits.map((p) => ({ amount: Math.round(Number(p.amount) * 100) / 100, mode: p.mode }))));
  }

  params.push(id, req.cafeId);
  const idIdx   = idx++;
  const cafeIdx = idx;

  const result = await client.query(
    `WITH prev AS (SELECT status FROM orders WHERE id = $${idIdx} AND cafe_id = $${cafeIdx})
     UPDATE orders SET ${setClauses.join(', ')}
     WHERE id = $${idIdx} AND cafe_id = $${cafeIdx}
     RETURNING id, order_number,
               COALESCE(daily_order_number, order_number) AS daily_order_number,
               customer_name, table_number, order_type, status,
               total_amount, cash_received, change_amount,
               cancellation_reason, updated_at,
               (SELECT status FROM prev) AS prev_status`,
    params
  );
  if (result.rows.length === 0) {
    await client.query('ROLLBACK');
    return fail(res, 'Order not found', 404);
  }
  const fromStatus = result.rows[0].prev_status;

  // Move items forward with the order (never backwards, never cancelled ones),
  // so a Ready order doesn't still show its items as Pending on the KDS.
  const ITEM_STATUS_FOR = { preparing: 'preparing', ready: 'ready', served: 'served', paid: 'served' };
  const itemStatus = ITEM_STATUS_FOR[status];
  const ORDER_RANK = { pending: 0, confirmed: 1, preparing: 2, ready: 3, served: 4, paid: 5 };
  if (ORDER_RANK[status] < ORDER_RANK[currentStatus]) {
    // Recall: pull items that ran ahead back to the order's new stage
    const back = { confirmed: 'pending', preparing: 'preparing', ready: 'ready' }[status];
    await client.query(
      `UPDATE order_items SET item_status = $1,
         ready_at  = CASE WHEN $1 IN ('pending', 'preparing') THEN NULL ELSE ready_at END,
         served_at = NULL
       WHERE order_id = $2
         AND item_status <> 'cancelled'
         AND array_position(ARRAY['pending','preparing','ready','served']::text[], item_status::text)
           > array_position(ARRAY['pending','preparing','ready','served']::text[], $1::text)`,
      [back, id]
    );
  } else if (itemStatus) {
    await client.query(
      `UPDATE order_items SET
         item_status  = $1,
         preparing_at = COALESCE(preparing_at, NOW()),
         ready_at     = CASE WHEN $1 IN ('ready', 'served') THEN COALESCE(ready_at, NOW()) ELSE ready_at END,
         served_at    = CASE WHEN $1 = 'served' THEN COALESCE(served_at, NOW()) ELSE served_at END
       WHERE order_id = $2
         AND item_status <> 'cancelled'
         AND array_position(ARRAY['pending','preparing','ready','served']::text[], item_status::text)
           < array_position(ARRAY['pending','preparing','ready','served']::text[], $1::text)`,
      [itemStatus, id]
    );
  }

  // Accepting a dine-in order whose table the customer typed (no QR scan)
  // also confirms that table when it names exactly one of the café's tables
  // and nobody else is seated there. Saves a separate tap on every order at
  // cafés that haven't put QR cards on the tables yet.
  if (fromStatus === 'pending' && status === 'confirmed') {
    const { rows: [u] } = await client.query(
      `SELECT order_type, table_number, table_verified FROM orders WHERE id = $1`, [id]);
    if (u && u.order_type === 'dine-in' && u.table_verified === false && u.table_number) {
      const { rows: tables } = await client.query(
        `SELECT t.id, t.label, a.name AS area_name FROM cafe_tables t
           LEFT JOIN areas a ON a.id = t.area_id
          WHERE t.cafe_id = $1 AND t.is_active = true`, [req.cafeId]);
      const want = canonicalTableLabel(u.table_number).toLowerCase();
      const hits = tables.filter((t) => canonicalTableLabel(t.label, t.area_name).toLowerCase() === want
        || canonicalTableLabel(t.label).toLowerCase() === want);
      // Only a free table: if another party is already seated there, a
      // wrong or prank number could land on their bill, so staff confirm it
      // by hand as before
      const busy = hits.length === 1 && (await client.query(
        `SELECT 1 FROM orders
          WHERE cafe_id = $1 AND table_id = $2 AND id <> $3 AND table_verified = true
            AND status NOT IN ('paid', 'cancelled') LIMIT 1`,
        [req.cafeId, hits[0].id, id])).rows.length > 0;
      if (hits.length === 1 && !busy) {
        await moveOrdersToTable(client, req.cafeId, [id],
          { id: hits[0].id, label: canonicalTableLabel(hits[0].label, hits[0].area_name) });
      }
    }
  }

  await client.query('COMMIT');
  // Done with the transaction: hand the connection back before the reads
  // below borrow their own (holding it starves the pool under load)
  client.release();
  released = true;

  // Log the status transition (fire-and-forget)
  db.query(
    `INSERT INTO order_events (order_id, from_status, to_status, actor_type, actor_id, actor_name, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [id, fromStatus, status, actor.type, actor.id, actor.name,
     status === 'cancelled' ? String(cancellation_reason).trim().slice(0, 500) + (wasServed ? ' (after food was served)' : '') : null]
  ).catch((err) => logger.warn('order_events insert failed for order %s: %s', id, err.message));

  const updatedOrder = result.rows[0];
  // Staff screens get the whole order with its items: moving an order also
  // moves its items, and a status-only payload left item ticks stale on the
  // kitchen screen. The customer's room keeps the slim payload (no phone etc.).
  const fullOrder = await getOrderWithItems(id, req.cafeId).catch(() => null);
  const staffOrder = fullOrder ? { ...updatedOrder, ...fullOrder } : updatedOrder;
  if (req.io) {
    req.io.to(`cafe:${req.cafeId}`).emit('order_updated', staffOrder);
    req.io.to(`order:${id}`).emit('order_updated', updatedOrder);
  }

  // Only online payments go back through Razorpay; cash taken at the
  // counter shows as a refund owed for staff to hand back
  if (status === 'cancelled' && isOnlinePaid) {
    refundPrepaidOrder(id, cancellation_reason || 'Cancelled by café');
  }

  if (status === 'paid' && fromStatus !== 'paid') onOrderClosed(req.cafeId, id);

  ok(res, { order: staffOrder });

  } catch (err) {
    if (!released) await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    if (!released) client.release();
  }
});

// ─── Owner: dashboard stats ───────────────────────────────────
exports.getDashboardStats = asyncHandler(async (req, res) => {
  const [todayStats, statusCounts, topItems, recentOrders, setup] = await Promise.all([
    db.query(
      `SELECT
         COUNT(*) FILTER (WHERE status != 'cancelled') AS total_orders,
         COALESCE(SUM(final_amount - COALESCE(platform_fee,0) + COALESCE(platform_discount_amount,0)) FILTER (WHERE status = 'paid'), 0) AS total_revenue
       FROM orders
       WHERE cafe_id = $1 AND DATE(created_at) = CURRENT_DATE AND advance_status IS DISTINCT FROM 'due'`,
      [req.cafeId]
    ),
    db.query(
      `SELECT status, COUNT(*) AS count FROM orders
       WHERE cafe_id = $1 AND DATE(created_at) = CURRENT_DATE AND advance_status IS DISTINCT FROM 'due' GROUP BY status`,
      [req.cafeId]
    ),
    db.query(
      `SELECT oi.item_name, SUM(oi.quantity) AS total_qty, SUM(oi.subtotal) AS total_revenue
       FROM order_items oi JOIN orders o ON oi.order_id = o.id
       WHERE o.cafe_id = $1 AND o.created_at >= NOW() - INTERVAL '7 days' AND o.status = 'paid'
       GROUP BY oi.item_name ORDER BY total_qty DESC LIMIT 5`,
      [req.cafeId]
    ),
    db.query(
      `SELECT id, order_number,
            COALESCE(daily_order_number, order_number) AS daily_order_number,
            customer_name, table_number, order_type, status, total_amount, final_amount, created_at
       FROM orders WHERE cafe_id = $1 AND advance_status IS DISTINCT FROM 'due' ORDER BY created_at DESC LIMIT 10`,
      [req.cafeId]
    ),
    // For the dashboard's setup checklist and Open/Closed badge
    db.query(
      `SELECT c.is_open,
              (SELECT COUNT(*) FROM menu_items m WHERE m.cafe_id = c.id)::int  AS total_items,
              (SELECT COUNT(*) FROM cafe_tables t WHERE t.cafe_id = c.id)::int AS total_tables
       FROM cafes c WHERE c.id = $1`,
      [req.cafeId]
    ),
  ]);

  const s = setup.rows[0] || {};
  ok(res, {
    cafe_is_open: s.is_open ?? null,
    total_items: s.total_items ?? 0,
    total_tables: s.total_tables ?? 0,
    today: todayStats.rows[0],
    statusBreakdown: statusCounts.rows,
    topItems: topItems.rows,
    recentOrders: recentOrders.rows,
  });
});

// ─── Public: Customer checks their order status (for polling) ─
exports.getOrderStatus = asyncHandler(async (req, res) => {
  const { slug, id } = req.params;
  const result = await db.query(
    `SELECT o.id, o.order_number,
            COALESCE(o.daily_order_number, o.order_number) AS daily_order_number,
            o.status, o.order_type, o.customer_name, o.table_number, o.updated_at,
            o.total_amount, o.tax_amount, o.tax_rate, o.discount_amount,
            o.tip_amount, o.delivery_fee, o.final_amount, o.cancellation_reason,
            o.platform_fee, o.platform_fee_rate, o.handling_fee, o.dv_fee_waived, o.dv_delivery,
            o.first_visit_discount, o.instant_discount, o.ladder_key, o.credits_used, o.credits_earned,
              o.advance_pct, o.advance_amount, o.advance_status, o.advance_utr, o.advance_paid_at, o.advance_mode, o.fee_online,
            o.delivery_status, o.delivery_address, o.delivery_lat, o.delivery_lng,
            o.driver_name, o.driver_phone, o.driver_lat, o.driver_lng,
            o.driver_updated_at, o.delivered_at, o.delivery_failed_reason, o.delivery_code,
            o.customer_token, o.refund_status, o.table_verified, o.payment_verified, o.amount_paid,
            c.latitude AS cafe_lat, c.longitude AS cafe_lng, c.name AS cafe_name
     FROM orders o
     JOIN cafes c ON o.cafe_id = c.id
     WHERE o.id = $1 AND c.slug = $2`,
    [id, slug]
  );
  if (result.rows.length === 0) return fail(res, 'Order not found', 404);
  const { customer_token, ...order } = result.rows[0];
  if (!canAccessOrder(req, customer_token)) return fail(res, 'Order not found', 404);
  // Items too: an order opened on another phone (from the customer's account) has none stored
  const { rows: items } = await db.query(
    `SELECT id, menu_item_id, item_name, quantity, unit_price, subtotal, variant_id, variant_name,
            selected_modifiers, modifier_total, item_status, cancellation_reason
     FROM order_items WHERE order_id = $1`,
    [order.id]
  );
  order.items = items;
  ok(res, { order });
});

// ─── Public: Driver updates their GPS location ─────────────────
// URL is shared by owner to driver — token authenticates without login
exports.updateDriverLocation = asyncHandler(async (req, res) => {
  const { orderId, token } = req.params;
  const { lat, lng } = req.body;
  if (!lat || !lng) return fail(res, 'lat and lng are required', 400);

  const parsed = { lat: parseFloat(lat), lng: parseFloat(lng) };
  if (isNaN(parsed.lat) || isNaN(parsed.lng)) return fail(res, 'Invalid coordinates', 400);

  const result = await db.query(
    `UPDATE orders
     SET driver_lat = $1, driver_lng = $2, driver_updated_at = NOW()
     WHERE id = $3 AND delivery_token = $4 AND order_type = 'delivery'
     RETURNING id, driver_lat, driver_lng, driver_updated_at, delivery_status`,
    [parsed.lat, parsed.lng, orderId, token]
  );

  if (result.rows.length === 0) return fail(res, 'Invalid tracking link', 403);

  // Broadcast live driver position to customer tracking screen
  req.io?.to(`order:${orderId}`).emit('driver_location', {
    order_id: orderId,
    lat:      parsed.lat,
    lng:      parsed.lng,
    updated_at: result.rows[0].driver_updated_at,
  });

  ok(res, { updated: true });
});

// ─── Public: Get order info for driver tracking page ───────────
exports.getDriverOrderInfo = asyncHandler(async (req, res) => {
  const { orderId, token } = req.params;
  const result = await db.query(
    `SELECT o.id, o.customer_name, o.delivery_address, o.delivery_status,
            o.delivery_lat, o.delivery_lng,
            c.name AS cafe_name, c.address AS cafe_address,
            c.latitude AS cafe_lat, c.longitude AS cafe_lng
     FROM orders o
     JOIN cafes c ON o.cafe_id = c.id
     WHERE o.id = $1 AND o.delivery_token = $2 AND o.order_type = 'delivery'`,
    [orderId, token]
  );
  if (result.rows.length === 0) return fail(res, 'Invalid tracking link', 403);
  ok(res, { order: result.rows[0] });
});

// ─── Public: Customer cancels their own order (pending only) ──
exports.customerCancelOrder = asyncHandler(async (req, res) => {
  const { slug, id } = req.params;
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');

    const { customer_name, customer_phone } = req.body;

    // Lock the row and verify the caller is the actual customer
    const result = await client.query(
      `SELECT o.id, o.status, o.cafe_id, o.customer_name, o.customer_phone, o.customer_token
       FROM orders o
       JOIN cafes c ON o.cafe_id = c.id
       WHERE o.id = $1 AND c.slug = $2
       FOR UPDATE`,
      [id, slug]
    );

    if (result.rows.length === 0) {
      await client.query('ROLLBACK');
      return fail(res, 'Order not found', 404);
    }

    const order = result.rows[0];
    if (order.customer_token && !hasOrderToken(req, order.customer_token)) {
      await client.query('ROLLBACK');
      return fail(res, 'Order not found', 404);
    }
    // Legacy orders (no token): only verify identity when the order has stored customer info.
    // If the DB has a name, the sent name must match; same for phone.
    // If neither is stored (anonymous order), allow cancel without check.
    const hasStoredName  = !!order.customer_name?.trim();
    const hasStoredPhone = !!order.customer_phone?.trim();
    if (!order.customer_token && (hasStoredName || hasStoredPhone)) {
      const nameMatch  = hasStoredName  && customer_name  && order.customer_name.trim().toLowerCase() === customer_name.trim().toLowerCase();
      const phoneMatch = hasStoredPhone && customer_phone && order.customer_phone.trim() === customer_phone.trim();
      if (!nameMatch && !phoneMatch) {
        await client.query('ROLLBACK');
        return fail(res, 'Order not found', 404);
      }
    }

    if (order.status !== 'pending') {
      await client.query('ROLLBACK');
      return fail(res, 'Order can only be cancelled while it is still pending', 400);
    }

    const updated = await client.query(
      `UPDATE orders SET status = 'cancelled'
       WHERE id = $1
       RETURNING id, order_number,
                 COALESCE(daily_order_number, order_number) AS daily_order_number,
                 customer_name, table_number, status, total_amount, updated_at`,
      [id]
    );

    // Restore stock for tracked items in this order
    await client.query(
      `UPDATE menu_items mi
       SET stock_quantity = mi.stock_quantity + oi.quantity,
           is_available   = true
       FROM order_items oi
       WHERE oi.order_id = $1
         AND oi.menu_item_id = mi.id
         AND mi.track_stock = true
         AND mi.stock_quantity IS NOT NULL`,
      [id]
    );

    // Audit log — inside the same transaction so it only persists if update succeeds
    await client.query(
      `INSERT INTO order_events (order_id, from_status, to_status, actor_type, actor_name)
       VALUES ($1, 'pending', 'cancelled', 'customer', $2)`,
      [id, order.customer_name || 'Customer']
    );

    await client.query('COMMIT');

    const updatedOrder = updated.rows[0];
    if (req.io) {
      req.io.to(`cafe:${order.cafe_id}`).emit('order_updated', updatedOrder);
      req.io.to(`order:${id}`).emit('order_updated', updatedOrder);
    }

    refundPrepaidOrder(id, 'Cancelled by customer');
    logger.info('Order #%s cancelled by customer', updatedOrder.order_number);
    ok(res, { order: updatedOrder }, 'Order cancelled');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err; // re-throw — asyncHandler + global error middleware handles response
  } finally {
    client.release();
  }
});

// ─── Public: Combined bill for a table (all active orders) ────
exports.getTableBill = asyncHandler(async (req, res) => {
  const { slug, tableNumber } = req.params;

  const cafeResult = await db.query(
    `SELECT id, name, gst_rate, gst_number FROM cafes WHERE slug = $1 AND is_active = true`,
    [slug]
  );
  if (cafeResult.rows.length === 0) return fail(res, 'Café not found', 404);
  const { id: cafeId, name: cafeName, gst_rate, gst_number } = cafeResult.rows[0];

  const ordersResult = await db.query(
    `SELECT id, order_number,
            COALESCE(daily_order_number, order_number) AS daily_order_number,
            status, total_amount, discount_amount, tip_amount, final_amount,
            notes, created_at, customer_name, customer_token
     FROM orders
     WHERE cafe_id = $1
       AND table_number = $2
       AND table_verified = true  -- unconfirmed orders never reach a table bill
       AND status NOT IN ('cancelled', 'paid')
     ORDER BY created_at ASC`,
    [cafeId, tableNumber]
  );

  if (ordersResult.rows.length === 0) {
    return ok(res, { orders: [], combined_total: 0, cafe_name: cafeName });
  }

  // Caller must hold the token of at least one order at this table —
  // otherwise anyone could enumerate tables and harvest order IDs.
  const tokens = sentOrderTokens(req);
  const anyOrderHasToken = ordersResult.rows.some((o) => o.customer_token);
  if (anyOrderHasToken) {
    const holdsOne = ordersResult.rows.some(
      (o) => o.customer_token && tokens.some((t) => safeEqual(t, o.customer_token))
    );
    if (!holdsOne) return fail(res, 'Table bill not found', 404);
  }

  // Legacy (all orders pre-token): require a matching customer_name
  const { customer_name } = req.query;
  const anyOrderHasName = ordersResult.rows.some((o) => !!o.customer_name?.trim());
  if (!anyOrderHasToken && anyOrderHasName) {
    if (!customer_name?.trim()) return fail(res, 'customer_name is required to view this bill', 400);
    const nameMatch = ordersResult.rows.some(
      (o) => o.customer_name && o.customer_name.trim().toLowerCase() === customer_name.trim().toLowerCase()
    );
    if (!nameMatch) return fail(res, 'Table bill not found', 404);
  }

  const orderIds = ordersResult.rows.map((o) => o.id);
  const itemsResult = await db.query(
    'SELECT order_id, item_name, quantity, unit_price, subtotal FROM order_items WHERE order_id = ANY($1)',
    [orderIds]
  );

  const itemsByOrder = {};
  for (const item of itemsResult.rows) {
    if (!itemsByOrder[item.order_id]) itemsByOrder[item.order_id] = [];
    itemsByOrder[item.order_id].push(item);
  }

  const orders = ordersResult.rows.map(({ customer_token, customer_name: _name, ...o }) => ({ ...o, items: itemsByOrder[o.id] || [] }));
  const combinedTotal = orders.reduce((sum, o) => sum + parseFloat(o.final_amount || o.total_amount), 0);
  const combinedTip   = orders.reduce((sum, o) => sum + parseFloat(o.tip_amount || 0), 0);

  ok(res, {
    cafe_name:      cafeName,
    table_number:   tableNumber,
    orders,
    combined_total: parseFloat(combinedTotal.toFixed(2)),
    combined_tip:   parseFloat(combinedTip.toFixed(2)),
    gst_rate:       parseInt(gst_rate || 0),
    gst_number:     gst_number || null,
  });
});

// ─── Helper ───────────────────────────────────────────────────
async function getOrderWithItems(orderId, cafeId = null) {
  const params = [orderId];
  const cafeFilter = cafeId ? ' AND o.cafe_id = $2' : '';
  if (cafeId) params.push(cafeId);

  const [orderResult, itemsResult] = await Promise.all([
    db.query(
      `SELECT o.id, o.order_number,
              COALESCE(o.daily_order_number, o.order_number) AS daily_order_number,
              o.customer_name, o.customer_phone, o.table_number,
              o.order_type, o.status,
              o.total_amount, o.tax_amount, o.tax_rate, o.discount_amount,
              o.tip_amount, o.delivery_fee, o.final_amount,
              o.platform_fee, o.platform_fee_rate, o.handling_fee, o.dv_fee_waived, o.dv_delivery,
              o.first_visit_discount, o.instant_discount, o.ladder_key, o.credits_used, o.credits_earned,
              o.advance_pct, o.advance_amount, o.advance_status, o.advance_utr, o.advance_paid_at, o.advance_mode, o.fee_online,
              o.payment_verified, o.cancellation_reason, o.payment_mode, o.cash_received, o.payment_splits, o.comp_type, o.comp_note, o.comp_by,
              o.notes, o.created_at, o.updated_at,
              o.delivery_address, o.delivery_address2, o.delivery_city, o.delivery_zipcode,
              o.delivery_phone, o.delivery_instructions, o.delivery_status,
              o.driver_name, o.driver_phone, o.delivered_at, o.delivery_failed_reason,
              o.kitchen_mode, o.accepted,
              o.table_id, o.table_verified, o.party_id, o.moved_from_table, o.moved_at,
              o.amount_paid, o.paid_at, o.added_to_order_id, o.source, o.rush_at, o.receipt_prints, o.change_amount
       FROM orders o WHERE o.id = $1${cafeFilter}`,
      params
    ),
    db.query(
      `SELECT oi.id, oi.menu_item_id, oi.item_name, oi.quantity, oi.unit_price, oi.subtotal,
              oi.variant_id, oi.variant_name, oi.selected_modifiers, oi.modifier_total,
              oi.item_status, oi.accepted, oi.cancellation_reason,
              COALESCE(oi.sort_order, 0) AS sort_order,
              oi.preparing_at, oi.ready_at, oi.served_at, oi.cancelled_at,
              oi.prep_started_at, oi.prep_duration_mins,
              mi.is_veg, mi.default_prep_mins,
              COALESCE(NULLIF(cat.station, ''), NULLIF(pcat.station, '')) AS station
       FROM order_items oi
       LEFT JOIN menu_items mi ON mi.id = oi.menu_item_id
       LEFT JOIN categories cat ON cat.id = mi.category_id
       LEFT JOIN categories pcat ON pcat.id = cat.parent_id
       WHERE oi.order_id = $1
       ORDER BY oi.sort_order ASC, oi.id ASC`,
      [orderId]
    ),
  ]);

  if (orderResult.rows.length === 0) return null;
  return { ...orderResult.rows[0], items: itemsResult.rows };
}

// ─── Public: Create Razorpay order for food payment ───────────
exports.createOrderPayment = asyncHandler(async (req, res) => {
  const { slug, id } = req.params;
  // Counter-only mode: no new online payments (verify still settles any
  // checkout that was already open when the switch was turned off)
  if (!(await onlineOrderPaymentsEnabled())) {
    return fail(res, 'Online payment is not available — please pay at the counter', 403);
  }

  // Fetch the order, verify it belongs to this slug and is payable
  const result = await db.query(
    `SELECT o.id, o.status, o.final_amount, o.total_amount, o.payment_verified,
            o.payment_order_id, o.platform_fee, o.platform_discount_amount,
            o.customer_name, o.order_number, o.customer_token,
            o.advance_status, o.advance_mode, o.advance_amount,
            COALESCE(o.daily_order_number, o.order_number) AS daily_order_number,
            c.name AS cafe_name, c.email AS cafe_email,
            c.logo_url AS cafe_logo_url, c.currency AS cafe_currency,
            c.razorpay_account_id, c.razorpay_route_enabled
     FROM orders o
     JOIN cafes c ON o.cafe_id = c.id
     WHERE o.id = $1 AND c.slug = $2`,
    [id, slug]
  );

  if (result.rows.length === 0) return fail(res, 'Order not found', 404);
  const order = result.rows[0];
  if (!canAccessOrder(req, order.customer_token)) return fail(res, 'Order not found', 404);

  if (order.payment_verified) return fail(res, 'Order already paid', 409);
  if (['cancelled', 'paid'].includes(order.status)) {
    return fail(res, 'Cannot process payment for this order', 400);
  }

  // Takeaway advance: pay just the advance now (the order reaches the café
  // only when this payment succeeds)
  const isAdvance = order.advance_status === 'due' && order.advance_mode === 'online';
  if (order.advance_status === 'due' && !isAdvance) return fail(res, 'Pay the advance by UPI to the café', 400);
  // Advance already taken online: the rest is collected at pickup, never a
  // second online charge for the whole bill
  if (order.advance_status === 'paid') return fail(res, 'Advance paid — pay the rest at the counter', 409);
  const payRupees = isAdvance ? parseFloat(order.advance_amount) : parseFloat(order.final_amount || order.total_amount);
  const amountPaise = Math.round(payRupees * 100);
  if (amountPaise <= 0) return fail(res, 'Invalid order amount', 400);

  // Idempotency: if a Razorpay order already exists for this order (e.g. customer retrying
  // after a network drop during verify), reuse it rather than creating a duplicate.
  // Razorpay orders are single-use — a captured order can't be paid again anyway, so
  // returning the existing order_id is safe and prevents double-charge scenarios.
  if (order.payment_order_id) {
    try {
      const existingRpOrder = await razorpay.orders.fetch(order.payment_order_id);
      if (existingRpOrder.status === 'created') {
        // Still open — give the same order back so the customer completes it
        return ok(res, {
          razorpay_order_id:   existingRpOrder.id,
          amount:              amountPaise,
          currency:            order.cafe_currency || 'INR',
          cafe_name:           order.cafe_name,
          cafe_logo_url:       order.cafe_logo_url || null,
          customer_name:       order.customer_name,
          daily_order_number:  order.daily_order_number,
          route_enabled:       false,
          key_id: process.env.RAZORPAY_KEY_ID || process.env.RAZORPAY_TEST_KEY_ID,
        });
      }
      // Paid/expired on Razorpay but not verified here — let a new order be created below
    } catch (fetchErr) {
      logger.warn('Could not fetch existing Razorpay order %s for reuse: %s', order.payment_order_id, fetchErr.message);
      // Fall through and create a fresh order
    }
  }

  // Build Razorpay Route transfer using the actual stored commission, not a
  // hardcoded percentage. Café gets (final_amount − platform_fee + platform_discount_amount):
  //   • final_amount = customer's bill (incl. platform fee already added on top)
  //   • platform_fee = DineVerse's commission for this order (configurable per café)
  //   • platform_discount_amount = DineVerse-funded discount (refund to café for absorbed promo)
  const routeTransfers = [];
  if (order.razorpay_route_enabled && order.razorpay_account_id) {
    const platformFee     = parseFloat(order.platform_fee || 0);
    // Advance: the café gets the advance minus DineVerse's app fee; rewards
    // DineVerse owes are settled on the café's balance (a transfer can't be
    // more than this payment)
    const platformCredit  = isAdvance ? 0 : parseFloat(order.platform_discount_amount || 0);
    const cafeShareRupees = Math.max(0, Math.min(payRupees, payRupees - platformFee + platformCredit));
    const cafeSharePaise  = Math.floor(cafeShareRupees * 100);
    // Minimum Razorpay transfer is ₹1 (100 paise); skip routing for tiny orders
    if (cafeSharePaise >= 100) {
      routeTransfers.push({
        account:  order.razorpay_account_id,
        amount:   cafeSharePaise,
        currency: 'INR',
        on_hold:  0,
        notes: {
          cafe_slug:  slug,
          order_id:   id,
          type:       isAdvance ? 'takeaway_advance' : 'food_order_payout',
          platform_fee_inr:    platformFee.toFixed(2),
          platform_credit_inr: platformCredit.toFixed(2),
        },
      });
    }
  }

  const rpOrder = await razorpay.orders.create({
    amount:   amountPaise,
    currency: 'INR',
    receipt:  `ord_${id.slice(0, 8)}_${Date.now()}`,
    notes: {
      order_id:   id,
      cafe_slug:  slug,
      cafe_name:  order.cafe_name,
      daily_num:  order.daily_order_number,
    },
    ...(routeTransfers.length > 0 && { transfers: routeTransfers }),
  });

  // Store Razorpay order id so we can verify later
  await db.query(
    'UPDATE orders SET payment_order_id = $1 WHERE id = $2',
    [rpOrder.id, id]
  );

  ok(res, {
    razorpay_order_id:   rpOrder.id,
    amount:              amountPaise,
    currency:            order.cafe_currency || 'INR',
    cafe_name:           order.cafe_name,
    cafe_logo_url:       order.cafe_logo_url || null,
    customer_name:       order.customer_name,
    daily_order_number:  order.daily_order_number,
    route_enabled:       routeTransfers.length > 0,
    key_id: process.env.RAZORPAY_KEY_ID || process.env.RAZORPAY_TEST_KEY_ID,
  });
});

// ─── Public: Verify payment + mark order paid ─────────────────
// Settle a captured Razorpay payment against its food order. Shared by the
// customer's verify call and the Razorpay webhook (the safety net when the
// customer's phone drops off after paying), so both apply the same checks.
// Locate the order by { id, slug } (verify) or { razorpayOrderId } (webhook).
// Returns { code, httpStatus, message, order? }.
const SETTLE = {
  not_found:         [404, 'Order not found'],
  already_paid:      [409, 'Already paid'],
  order_mismatch:    [400, 'Order ID mismatch'],
  cancelled:         [409, 'This order was cancelled, so your payment is being refunded automatically.'],
  amount_mismatch:   [400, 'Payment amount mismatch — your payment will be refunded automatically.'],
  unavailable:       [503, 'Payment verification temporarily unavailable. Please try again in a moment.'],
  paid:              [200, 'Payment successful!'],
};
const settleResult = (code, order) => ({ code, httpStatus: SETTLE[code][0], message: SETTLE[code][1], order });

async function settleFoodPayment({ id, slug, razorpayOrderId, paymentId, io }) {
  const payClient = await db.pool.connect();
  let released = false;
  let updatedOrder;
  let customerPhone;
  let order;
  try {
    await payClient.query('BEGIN');
    // Lock the order row — verify and webhook can race; only one settles
    const result = id
      ? await payClient.query(
          `SELECT o.id, o.status, o.payment_order_id, o.payment_verified, o.cafe_id, o.final_amount,
                  o.advance_status, o.advance_mode, o.advance_amount, o.advance_pct, o.platform_fee
           FROM orders o JOIN cafes c ON o.cafe_id = c.id
           WHERE o.id = $1 AND c.slug = $2 FOR UPDATE OF o`,
          [id, slug])
      : await payClient.query(
          `SELECT id, status, payment_order_id, payment_verified, cafe_id, final_amount,
                  advance_status, advance_mode, advance_amount, advance_pct, platform_fee
           FROM orders WHERE payment_order_id = $1 FOR UPDATE`,
          [razorpayOrderId]);
    if (result.rows.length === 0) { await payClient.query('ROLLBACK'); return settleResult('not_found'); }
    order = result.rows[0];

    if (order.payment_verified || (order.advance_mode === 'online' && order.advance_status === 'paid')) {
      await payClient.query('ROLLBACK'); return settleResult('already_paid');
    }
    const isAdvance = order.advance_mode === 'online' && order.advance_status === 'due';
    if (razorpayOrderId && order.payment_order_id !== razorpayOrderId) {
      await payClient.query('ROLLBACK');
      return settleResult('order_mismatch');
    }
    // Cancelled while the customer was paying: record the payment but do NOT
    // revive the order — refund it.
    if (order.status === 'cancelled') {
      await payClient.query(
        `UPDATE orders SET payment_id = $1, payment_verified = true, payment_mode = 'online', updated_at = NOW(),
                           final_amount = CASE WHEN $3 THEN advance_amount ELSE final_amount END
         WHERE id = $2`,
        [paymentId, order.id, isAdvance]
      );
      await payClient.query('COMMIT');
      refundPrepaidOrder(order.id, 'Paid after cancellation');
      logger.warn('Payment %s arrived for cancelled order %s — refunding', paymentId, order.id);
      return settleResult('cancelled');
    }

    // The amount actually charged must equal the order total
    try {
      const rzpPayment = await razorpay.payments.fetch(paymentId);
      const expectedPaise = Math.round(parseFloat(isAdvance ? order.advance_amount : order.final_amount) * 100);
      if (rzpPayment.order_id && rzpPayment.order_id !== order.payment_order_id) {
        await payClient.query('ROLLBACK');
        return settleResult('order_mismatch');
      }
      if (parseInt(rzpPayment.amount, 10) !== expectedPaise) {
        logger.warn('Amount mismatch for food order %s: expected %d paise, got %d', order.id, expectedPaise, rzpPayment.amount);
        await payClient.query('ROLLBACK');
        razorpay.payments.refund(paymentId, { amount: rzpPayment.amount }).catch((refundErr) =>
          logger.error('Auto-refund failed for payment %s on order %s: %s', paymentId, order.id, refundErr.message)
        );
        return settleResult('amount_mismatch');
      }
    } catch (fetchErr) {
      logger.warn('Could not fetch payment %s for amount check on food order %s: %s', paymentId, order.id, fetchErr.message);
      await payClient.query('ROLLBACK');
      return settleResult('unavailable');
    }

    if (isAdvance) {
      // Advance paid: the café's share went by Route minus DineVerse's fee.
      // Full advance = the order is paid; half leaves the rest for pickup.
      const full = Number(order.advance_pct) === 100;
      await payClient.query(
        `UPDATE orders SET advance_status = 'paid', advance_paid_at = NOW(), payment_id = $1,
                amount_paid = advance_amount, fee_online = LEAST(COALESCE(platform_fee, 0), advance_amount),
                payment_verified = $3, paid_at = CASE WHEN $3 THEN NOW() ELSE paid_at END,
                payment_mode = CASE WHEN $3 THEN 'online' ELSE payment_mode END,
                updated_at = NOW()
          WHERE id = $2`,
        [paymentId, order.id, full]
      );
      if (full) await payClient.query(`UPDATE orders SET ${COMMISSION_SQL} WHERE id = $1`, [order.id]);
      await payClient.query('COMMIT');
      payClient.release();
      released = true;
      const r = await announceAdvance({ io, id: order.id, cafeId: order.cafe_id, how: 'paid online' });
      logger.info('Takeaway advance paid online: order %s payment %s', order.id, paymentId);
      return settleResult('paid', r.order);
    }

    // Mark paid. payment_mode='online' in the same transaction so commission
    // tracking treats it as auto-deducted. Only a pending order moves to
    // confirmed — paying must never pull an order the kitchen has already
    // started back to 'confirmed'.
    const updated = await payClient.query(
      `UPDATE orders
       SET status = CASE WHEN status = 'pending' THEN 'confirmed' ELSE status END,
           payment_id = $1, payment_verified = true,
           amount_paid = COALESCE(final_amount, total_amount), paid_at = NOW(),
           payment_mode = 'online', updated_at = NOW()
       WHERE id = $2
       RETURNING id, order_number,
                 COALESCE(daily_order_number, order_number) AS daily_order_number,
                 customer_name, customer_phone, table_number, order_type, status,
                 total_amount, final_amount, platform_fee, platform_discount_amount,
                 payment_verified, updated_at`,
      [paymentId, order.id]
    );
    // customer_phone is for loyalty only — never broadcast it to socket rooms
    ({ customer_phone: customerPhone, ...updatedOrder } = updated.rows[0]);
    await payClient.query('COMMIT');
  } catch (err) {
    if (!released) await payClient.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    if (!released) payClient.release();
  }

  const orderId = order.id;
  const cafeId = order.cafe_id;
  if (order.status === 'pending') {
    db.query(
      `INSERT INTO order_events (order_id, from_status, to_status, actor_type, actor_name)
       VALUES ($1, 'pending', 'confirmed', 'system', 'Razorpay — prepaid')`,
      [orderId]
    ).catch((err) => logger.warn('order_events insert failed for payment %s: %s', orderId, err.message));
  }

  // Razorpay Route: the café's share is attached as a transfer when the
  // Razorpay order is created (createOrderPayment), so Razorpay pays it out on
  // capture. Do NOT create another transfer here — that would pay the café
  // twice. Just record the transfer id for reconciliation (fire-and-forget).
  razorpay.payments.fetchTransfer(paymentId)
    .then(async (t) => {
      const transferId = t?.items?.[0]?.id;
      if (transferId) {
        await db.query('UPDATE orders SET razorpay_transfer_id = $1 WHERE id = $2', [transferId, orderId]);
        logger.info('Razorpay Route transfer %s recorded for order %s', transferId, orderId);
      }
    })
    .catch((err) => logger.warn('Could not fetch Route transfer for payment %s: %s', paymentId, err.message));

  require('./loyaltyController').earnPoints(cafeId, orderId, customerPhone || null, updatedOrder.final_amount);
  require('../services/growth').earnCashback(orderId);

  if (io) {
    io.to(`cafe:${cafeId}`).emit('order_updated', updatedOrder);
    io.to(`order:${orderId}`).emit('order_updated', updatedOrder);
  }
  logger.info('Food payment settled: order %s payment %s', orderId, paymentId);
  return settleResult('paid', updatedOrder);
}
exports.settleFoodPayment = settleFoodPayment;

exports.verifyOrderPayment = asyncHandler(async (req, res) => {
  const { slug, id } = req.params;
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;

  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    return fail(res, 'Missing payment fields', 400);
  }

  // Verify HMAC signature
  const secret = process.env.RAZORPAY_KEY_SECRET || process.env.RAZORPAY_TEST_KEY_SECRET;
  if (!secret) return fail(res, 'Payment gateway not configured', 503);

  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${razorpay_order_id}|${razorpay_payment_id}`)
    .digest('hex');

  if (expected !== razorpay_signature) {
    logger.warn('Invalid Razorpay signature for food order %s', id);
    return fail(res, 'Payment verification failed', 400);
  }

  const r = await settleFoodPayment({ id, slug, razorpayOrderId: razorpay_order_id, paymentId: razorpay_payment_id, io: req.io });
  if (r.code !== 'paid') return fail(res, r.message, r.httpStatus);
  ok(res, { order: r.order }, r.message);
});

// ─── Owner/Staff: set kitchen mode (combined | individual) ────
exports.setKitchenMode = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { mode } = req.body;
  if (!['combined', 'individual'].includes(mode)) return fail(res, 'Invalid kitchen mode');

  const orderCheck = await db.query(
    'SELECT id, status FROM orders WHERE id = $1 AND cafe_id = $2',
    [id, req.cafeId]
  );
  if (orderCheck.rows.length === 0) return fail(res, 'Order not found', 404);
  if (['paid', 'cancelled'].includes(orderCheck.rows[0].status))
    return fail(res, 'Cannot change mode on a completed order');

  await db.query(
    'UPDATE orders SET kitchen_mode = $1, updated_at = NOW() WHERE id = $2',
    [mode, id]
  );

  // Switching to individual keeps the kitchen's progress (it used to reset
  // every item to pending, wiping what was already cooking or ready). Items of
  // an order the kitchen already accepted count as accepted; a still-pending
  // order waits for per-item accept/reject.
  if (mode === 'individual') {
    await db.query(
      `UPDATE order_items SET accepted = (SELECT status <> 'pending' FROM orders WHERE id = $1)
       WHERE order_id = $1 AND item_status <> 'cancelled'`,
      [id]
    );
  }

  const fullOrder = await getOrderWithItems(id, req.cafeId);
  if (req.io) {
    req.io.to(`cafe:${req.cafeId}`).emit('order_updated', fullOrder);
  }
  ok(res, { order: fullOrder });
});

// ─── Owner/Staff: update a single item's status (individual mode) ─
exports.updateItemStatus = asyncHandler(async (req, res) => {
  const { id, itemId } = req.params;
  const { status } = req.body;

  const validStatuses = ['pending', 'preparing', 'ready', 'served'];
  if (!validStatuses.includes(status)) return fail(res, 'Invalid item status');

  const orderCheck = await db.query(
    'SELECT id, kitchen_mode, status FROM orders WHERE id = $1 AND cafe_id = $2',
    [id, req.cafeId]
  );
  if (orderCheck.rows.length === 0) return fail(res, 'Order not found', 404);
  const order = orderCheck.rows[0];
  // Items can be ticked in either kitchen mode — order-level advances cascade
  // to items (updateOrderStatus), so both stay in sync.
  if (['paid', 'cancelled'].includes(order.status)) return fail(res, 'Order is already completed');

  // Fetch current item status to enforce forward-only transitions
  const currentItem = await db.query(
    'SELECT item_status FROM order_items WHERE id = $1 AND order_id = $2',
    [itemId, id]
  );
  if (currentItem.rows.length === 0) return fail(res, 'Item not found', 404);
  const currentStatus = currentItem.rows[0].item_status;
  const ALLOWED_TRANSITIONS = {
    pending:   ['preparing'],
    preparing: ['ready', 'pending'],
    ready:     ['served', 'preparing'],
    served:    [],
  };
  if (!(ALLOWED_TRANSITIONS[currentStatus] || []).includes(status)) {
    return fail(res, `Cannot change item status from '${currentStatus}' to '${status}'`, 400);
  }

  // Set the relevant timestamp column alongside item_status
  const tsMap = { preparing: 'preparing_at', ready: 'ready_at', served: 'served_at' };
  const tsCol = tsMap[status];
  // Starting to cook starts the ETA timer from the item's default prep time,
  // so the kitchen isn't prompted for every item (it can still override).
  const prepClause = status === 'preparing'
    ? `, prep_started_at = NOW(),
         prep_duration_mins = COALESCE(prep_duration_mins,
           (SELECT default_prep_mins FROM menu_items WHERE id = order_items.menu_item_id))`
    : '';
  const itemResult = await db.query(
    `UPDATE order_items SET item_status = $1${tsCol ? `, ${tsCol} = NOW()` : ''}${prepClause}
     WHERE id = $2 AND order_id = $3 RETURNING id`,
    [status, itemId, id]
  );
  if (itemResult.rows.length === 0) return fail(res, 'Item not found', 404);

  // Emit item-level status update to customer tracking the order
  if (req.io) {
    req.io.to(`order:${id}`).emit('item_status_update', {
      orderId: id, itemId, status, timestamp: new Date().toISOString(),
    });
  }

  // Auto-advance order status based on all item statuses
  const allItems = await db.query(
    'SELECT item_status FROM order_items WHERE order_id = $1',
    [id]
  );
  const statuses = allItems.rows.map((r) => r.item_status);
  // Treat cancelled items as "done" so they don't block order progression
  const allServed        = statuses.every((s) => s === 'served' || s === 'cancelled');
  const allReadyOrServed = statuses.every((s) => ['ready', 'served', 'cancelled'].includes(s));
  const anyActive        = statuses.some((s) => !['pending', 'cancelled'].includes(s));

  let newOrderStatus = order.status;
  if (allServed) newOrderStatus = 'served';
  else if (allReadyOrServed) newOrderStatus = 'ready';
  else if (anyActive && ['pending', 'confirmed'].includes(order.status)) newOrderStatus = 'preparing';

  if (newOrderStatus !== order.status) {
    await db.query(
      'UPDATE orders SET status = $1, updated_at = NOW() WHERE id = $2',
      [newOrderStatus, id]
    );
    db.query(
      `INSERT INTO order_events (order_id, from_status, to_status, actor_type, actor_id, actor_name)
       VALUES ($1, $2, $3, 'system', $4, 'Auto (KOT)')`,
      [id, order.status, newOrderStatus, req.cafeId]
    ).catch(() => {});
  }

  const fullOrder = await getOrderWithItems(id, req.cafeId);
  if (req.io) {
    req.io.to(`cafe:${req.cafeId}`).emit('order_updated', fullOrder);
    req.io.to(`order:${id}`).emit('order_updated', fullOrder);
  }
  ok(res, { order: fullOrder });
});

// ─── Owner/Staff: set prep time for a single item ─────────────────────────────
// Called when kitchen taps "Start cooking" on an item and enters duration.
// Sets prep_started_at = NOW() and prep_duration_mins = <input>.
// Broadcasts order_updated so KDS, cashier orders, and customer tracking all update.
exports.setItemPrepTime = asyncHandler(async (req, res) => {
  const { id, itemId } = req.params;
  const { prep_duration_mins } = req.body;

  const mins = parseInt(prep_duration_mins, 10);
  if (!mins || mins < 1 || mins > 300) return fail(res, 'prep_duration_mins must be 1–300', 400);

  const orderCheck = await db.query(
    'SELECT id, status FROM orders WHERE id = $1 AND cafe_id = $2',
    [id, req.cafeId]
  );
  if (orderCheck.rows.length === 0) return fail(res, 'Order not found', 404);
  if (['paid', 'cancelled'].includes(orderCheck.rows[0].status)) return fail(res, 'Order is already completed');

  const itemResult = await db.query(
    `UPDATE order_items
     SET prep_started_at = NOW(), prep_duration_mins = $1
     WHERE id = $2 AND order_id = $3
     RETURNING id, prep_started_at, prep_duration_mins`,
    [mins, itemId, id]
  );
  if (itemResult.rows.length === 0) return fail(res, 'Item not found', 404);

  const fullOrder = await getOrderWithItems(id, req.cafeId);
  if (req.io) {
    req.io.to(`cafe:${req.cafeId}`).emit('order_updated', fullOrder);
    req.io.to(`order:${id}`).emit('order_updated', fullOrder);
  }
  ok(res, { order: fullOrder });
});

// Accept entire order (kitchen staff accepts all items)
exports.acceptOrder = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { cafeId } = req;

  const order = await db.query(
    'SELECT * FROM orders WHERE id = $1 AND cafe_id = $2',
    [id, cafeId]
  );
  if (order.rows.length === 0) return fail(res, 'Order not found', 404);

  const orderData = order.rows[0];
  if (orderData.kitchen_mode !== 'individual') return fail(res, 'Order acceptance only available in individual mode', 400);
  if (orderData.accepted) return fail(res, 'Order already accepted', 400);

  await db.query(
    'UPDATE orders SET accepted = true, acceptance_time = NOW(), updated_at = NOW() WHERE id = $1',
    [id]
  );
  await db.query('UPDATE order_items SET accepted = true WHERE order_id = $1', [id]);
  await db.query(
    `INSERT INTO order_events (order_id, from_status, to_status, actor_type, actor_id, actor_name)
     VALUES ($1, $2, $3, 'staff', $4, $5)`,
    [id, orderData.status, orderData.status, req.staffId || req.cafeId, 'Staff']
  );

  const fullOrder = await getOrderWithItems(id, cafeId);
  if (req.io) {
    req.io.to(`cafe:${cafeId}`).emit('order_updated', fullOrder);
    req.io.to(`order:${id}`).emit('order_updated', fullOrder);
  }
  ok(res, { order: fullOrder });
});

// After an item is cancelled/rejected: if nothing is left the order is
// cancelled and whatever was prepaid is refunded; otherwise a prepaid order
// gets that item refunded. (Both refunds are no-ops for unpaid orders.)
// Re-price an order from the items still on it, exactly as createOrder priced
// it (tax inclusive/exclusive → discount → tip + delivery → platform fee).
// Without this a cancelled or rejected item stayed on the customer's bill.
// Prepaid orders are left as charged: their money is returned by refunds.
async function recalcOrderTotals(orderId) {
  const { rows: [o] } = await db.query(
    `SELECT total_amount, discount_amount, tip_amount, delivery_fee, tax_rate, platform_fee_rate, platform_fee,
            platform_discount_amount, payment_verified, status,
            (SELECT COALESCE(SUM(subtotal), 0) FROM order_items WHERE order_id = $1) AS all_items,
            (SELECT COALESCE(SUM(subtotal), 0) FROM order_items WHERE order_id = $1 AND item_status <> 'cancelled') AS live_items
     FROM orders WHERE id = $1`,
    [orderId]
  );
  if (!o || o.payment_verified || ['paid', 'cancelled'].includes(o.status)) return;
  const r2 = (n) => parseFloat(Number(n).toFixed(2));
  const live = parseFloat(o.live_items);
  if (live <= 0) return; // nothing left — the order is cancelled instead
  const rate = parseInt(o.tax_rate || 0, 10);
  // Prices included GST if the stored total equals the item sum
  const inclusive = rate > 0 && Math.abs(parseFloat(o.total_amount) - parseFloat(o.all_items)) < 0.01;
  const discount = Math.min(parseFloat(o.discount_amount || 0), live);
  const extras = parseFloat(o.tip_amount || 0) + parseFloat(o.delivery_fee || 0);

  let totalAmount = live;
  let taxAmount = 0;
  let final;
  if (rate > 0 && inclusive) {
    taxAmount = r2(live * rate / (100 + rate));
    final = live - discount + extras;
  } else if (rate > 0) {
    totalAmount = live + r2(live * rate / 100);
    taxAmount = r2((live - discount) * rate / 100);
    final = live - discount + taxAmount + extras;
  } else {
    final = live - discount + extras;
  }
  // Old orders: % of the bill. App orders now: a flat fee that doesn't change.
  const platformFee = parseFloat(o.platform_fee_rate || 0) > 0
    ? r2(final * parseFloat(o.platform_fee_rate) / 100)
    : r2(parseFloat(o.platform_fee || 0));
  final = r2(final + platformFee);

  await db.query(
    `UPDATE orders
        SET total_amount = $2, discount_amount = $3, tax_amount = $4, platform_fee = $5, final_amount = $6,
            platform_discount_amount = LEAST(COALESCE(platform_discount_amount, 0), $3), updated_at = NOW()
      WHERE id = $1 AND status NOT IN ('paid', 'cancelled') AND NOT COALESCE(payment_verified, false)`,
    [orderId, r2(totalAmount), r2(discount), taxAmount, platformFee, final]
  );
}

async function settleItemRemoval(orderId, itemId, reason) {
  await recalcOrderTotals(orderId);
  const left = await db.query(
    `SELECT COUNT(*)::int AS n FROM order_items WHERE order_id = $1 AND item_status <> 'cancelled'`,
    [orderId]
  );
  if (left.rows[0].n === 0) {
    await db.query(
      `UPDATE orders SET status = 'cancelled',
         cancellation_reason = COALESCE(cancellation_reason, 'All items unavailable'), updated_at = NOW()
       WHERE id = $1 AND status NOT IN ('paid', 'cancelled')`,
      [orderId]
    );
    refundPrepaidOrder(orderId, reason);
  } else {
    refundOrderItem(orderId, itemId, reason);
  }
}

// Reject entire order (kitchen staff rejects all items)
exports.rejectOrder = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { reason } = req.body;
  const { cafeId } = req;

  if (!reason?.trim()) return fail(res, 'Rejection reason is required', 400);

  const order = await db.query(
    'SELECT * FROM orders WHERE id = $1 AND cafe_id = $2',
    [id, cafeId]
  );
  if (order.rows.length === 0) return fail(res, 'Order not found', 404);

  const orderData = order.rows[0];
  if (orderData.kitchen_mode !== 'individual') return fail(res, 'Order rejection only available in individual mode', 400);
  if (orderData.accepted) return fail(res, 'Cannot reject an already accepted order', 400);

  await db.query(
    "UPDATE orders SET status = 'cancelled', updated_at = NOW() WHERE id = $1",
    [id]
  );
  await db.query(
    'UPDATE order_items SET item_status = $1, cancellation_reason = $2 WHERE order_id = $3',
    ['cancelled', reason, id]
  );
  await db.query(
    `INSERT INTO order_events (order_id, from_status, to_status, actor_type, actor_id, actor_name)
     VALUES ($1, $2, $3, 'staff', $4, $5)`,
    [id, orderData.status, 'cancelled', req.staffId || req.cafeId, 'Staff']
  );
  refundPrepaidOrder(id, `Rejected: ${reason.trim()}`);

  const fullOrder = await getOrderWithItems(id, cafeId);
  if (req.io) {
    req.io.to(`cafe:${cafeId}`).emit('order_updated', fullOrder);
    req.io.to(`order:${id}`).emit('order_updated', fullOrder);
  }
  ok(res, { order: fullOrder });
});

// Accept individual item
exports.acceptItem = asyncHandler(async (req, res) => {
  const { id, itemId } = req.params;
  const { cafeId } = req;

  const order = await db.query(
    'SELECT * FROM orders WHERE id = $1 AND cafe_id = $2',
    [id, cafeId]
  );
  if (order.rows.length === 0) return fail(res, 'Order not found', 404);

  const orderData = order.rows[0];
  if (orderData.kitchen_mode !== 'individual') return fail(res, 'Item acceptance only available in individual mode', 400);

  const item = await db.query(
    'SELECT * FROM order_items WHERE id = $1 AND order_id = $2',
    [itemId, id]
  );
  if (item.rows.length === 0) return fail(res, 'Item not found', 404);
  if (item.rows[0].accepted) return fail(res, 'Item already accepted', 400);

  await db.query('UPDATE order_items SET accepted = true WHERE id = $1', [itemId]);
  await db.query(
    `INSERT INTO order_events (order_id, from_status, to_status, actor_type, actor_id, actor_name)
     VALUES ($1, $2, $3, 'staff', $4, $5)`,
    [id, orderData.status, orderData.status, req.staffId || req.cafeId, 'Staff']
  );

  const fullOrder = await getOrderWithItems(id, cafeId);
  if (req.io) {
    req.io.to(`cafe:${cafeId}`).emit('order_updated', fullOrder);
    req.io.to(`order:${id}`).emit('order_updated', fullOrder);
  }
  ok(res, { order: fullOrder });
});

// Reject individual item
exports.rejectItem = asyncHandler(async (req, res) => {
  const { id, itemId } = req.params;
  const { reason } = req.body;
  const { cafeId } = req;

  if (!reason?.trim()) return fail(res, 'Rejection reason is required', 400);

  const order = await db.query(
    'SELECT * FROM orders WHERE id = $1 AND cafe_id = $2',
    [id, cafeId]
  );
  if (order.rows.length === 0) return fail(res, 'Order not found', 404);

  const orderData = order.rows[0];
  if (orderData.kitchen_mode !== 'individual') return fail(res, 'Item rejection only available in individual mode', 400);
  if (['paid', 'cancelled'].includes(orderData.status)) return fail(res, 'Order is already completed');

  const item = await db.query(
    'SELECT * FROM order_items WHERE id = $1 AND order_id = $2',
    [itemId, id]
  );
  if (item.rows.length === 0) return fail(res, 'Item not found', 404);
  if (item.rows[0].accepted) return fail(res, 'Cannot reject an already accepted item', 400);
  if (item.rows[0].item_status === 'cancelled') return fail(res, 'Item already cancelled', 400);

  await db.query(
    'UPDATE order_items SET item_status = $1, cancellation_reason = $2, cancelled_at = NOW() WHERE id = $3',
    ['cancelled', reason, itemId]
  );
  await settleItemRemoval(id, itemId, `Rejected: ${reason.trim()}`);
  await db.query(
    `INSERT INTO order_events (order_id, from_status, to_status, actor_type, actor_id, actor_name)
     VALUES ($1, $2, $3, 'staff', $4, $5)`,
    [id, orderData.status, orderData.status, req.staffId || req.cafeId, 'Staff']
  );

  const fullOrder = await getOrderWithItems(id, cafeId);
  if (req.io) {
    req.io.to(`cafe:${cafeId}`).emit('order_updated', fullOrder);
    req.io.to(`order:${id}`).emit('order_updated', fullOrder);
  }
  ok(res, { order: fullOrder });
});

// Columns copied when a line is split (not the id or the computed subtotal)
let itemCopyCols = null;
async function orderItemCopyColumns(client) {
  if (itemCopyCols) return itemCopyCols;
  const { rows } = await client.query(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'order_items'
        AND column_name <> 'id' AND is_generated = 'NEVER' ORDER BY ordinal_position`);
  itemCopyCols = rows.map((r) => r.column_name);
  return itemCopyCols;
}

// Cancels `qty` of a line that has more: a new cancelled line takes that
// many (and its share of the stock already taken), the original keeps the
// rest. Stock comes back for the cancelled part unless the food was made
// (same rule as a whole-line cancel). Returns the new line's id.
async function cancelPartOfLine(orderId, itemId, qty, reason, foodMade, orderStatus) {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [it] } = await client.query(
      `SELECT quantity, item_status FROM order_items
        WHERE id = $1 AND order_id = $2 AND item_status <> 'cancelled' FOR UPDATE`, [itemId, orderId]);
    if (!it || qty >= it.quantity) { await client.query('ROLLBACK'); return null; }
    const cols = await orderItemCopyColumns(client);
    const set = { quantity: '$3::smallint', item_status: "'cancelled'", cancellation_reason: '$4',
      cancelled_at: 'NOW()', cancel_food_made: '$5::boolean' };
    const pick = cols.map((c) => set[c] || `"${c}"`);
    const { rows: [n] } = await client.query(
      `INSERT INTO order_items (${cols.map((c) => `"${c}"`).join(', ')})
       SELECT ${pick.join(', ')} FROM order_items WHERE id = $1 AND order_id = $2
       RETURNING id`, [itemId, orderId, qty, reason, foodMade]);
    await client.query('UPDATE order_items SET quantity = quantity - $2 WHERE id = $1', [itemId, qty]);
    // Move the cancelled share of what this line took out of stock onto the
    // new line (ingredient totals don't change)
    await client.query(
      `WITH out_now AS (
         SELECT cafe_id, ingredient_id, -SUM(change) AS qty FROM stock_moves
          WHERE order_item_id = $1 AND reason IN ('sale', 'return')
          GROUP BY cafe_id, ingredient_id HAVING SUM(change) < 0
       )
       INSERT INTO stock_moves (cafe_id, ingredient_id, change, reason, order_id, order_item_id)
       SELECT cafe_id, ingredient_id, ROUND(qty * $3::numeric / $4::numeric, 3), 'return', $5::uuid, $1::uuid FROM out_now
       UNION ALL
       SELECT cafe_id, ingredient_id, -ROUND(qty * $3::numeric / $4::numeric, 3), 'sale', $5::uuid, $2::uuid FROM out_now`,
      [itemId, n.id, qty, it.quantity, orderId]);
    const cooked = foodMade === true || (foodMade == null && (
      ['preparing', 'ready', 'served'].includes(it.item_status) || ['preparing', 'ready', 'served', 'paid'].includes(orderStatus)));
    if (!cooked) await client.query('SELECT dv_stock_give_back($1, $2)', [orderId, n.id]);
    await client.query('COMMIT');
    return n.id;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// ─── Kitchen: cancel an item after acceptance (item unavailable) ─
exports.cancelItem = asyncHandler(async (req, res) => {
  const { id, itemId } = req.params;
  const { reason } = req.body;
  const { cafeId } = req;

  if (!reason?.trim()) return fail(res, 'Cancellation reason is required', 400);

  const orderCheck = await db.query(
    'SELECT id, status FROM orders WHERE id = $1 AND cafe_id = $2',
    [id, cafeId]
  );
  if (orderCheck.rows.length === 0) return fail(res, 'Order not found', 404);
  if (['paid', 'cancelled'].includes(orderCheck.rows[0].status)) return fail(res, 'Order is already completed');

  const foodMade = typeof req.body.food_made === 'boolean' ? req.body.food_made : null;
  const qty = req.body.quantity == null ? null : parseInt(req.body.quantity, 10);
  if (qty != null && !(qty >= 1)) return fail(res, 'quantity must be 1 or more', 400);

  // Only some of a line (one of two chais): split it, so the kept part stays
  // on the bill and the cancelled part is struck out on its own line
  let cancelledId = itemId;
  let itemResult;
  const { rows: [line] } = await db.query(
    `SELECT quantity, item_name, item_status, served_at FROM order_items WHERE id = $1 AND order_id = $2 AND item_status != 'cancelled'`, [itemId, id]);
  if (!line) return fail(res, 'Item not found or already cancelled', 404);
  if ((line.item_status === 'served' || line.served_at) && !canVoidServed(req)) {
    return fail(res, 'This dish was already served. Only the manager or owner can take it off the bill', 403);
  }
  const actor = await actorFor(req);
  if (qty != null && qty < line.quantity) {
    cancelledId = await cancelPartOfLine(id, itemId, qty, reason.trim(), foodMade, orderCheck.rows[0].status);
    if (!cancelledId) return fail(res, 'Item not found or already cancelled', 404);
    itemResult = await db.query('SELECT id, item_name FROM order_items WHERE id = $1', [cancelledId]);
  } else {
    itemResult = await db.query(
      `UPDATE order_items
       SET item_status = 'cancelled', cancellation_reason = $1, cancelled_at = NOW(), cancel_food_made = $4
       WHERE id = $2 AND order_id = $3 AND item_status != 'cancelled'
       RETURNING id, item_name`,
      [reason.trim(), itemId, id, foodMade]
    );
    if (itemResult.rows.length === 0) return fail(res, 'Item not found or already cancelled', 404);
  }

  await db.query('UPDATE order_items SET cancelled_by = $1 WHERE id = $2', [actor.name, cancelledId]);
  db.query(
    `INSERT INTO order_events (order_id, from_status, to_status, actor_type, actor_id, actor_name, note)
     VALUES ($1, $2, $2, $3, $4, $5, $6)`,
    [id, orderCheck.rows[0].status, actor.type, actor.id, actor.name,
     `Dish cancelled: ${qty != null && qty < line.quantity ? qty : line.quantity} x ${line.item_name}: ${reason.trim()}`.slice(0, 500)]
  ).catch((err) => logger.warn('order_events insert failed for item cancel %s: %s', id, err.message));

  // Whole order void if nothing is left; refunds for prepaid orders
  await settleItemRemoval(id, cancelledId, reason.trim());

  const fullOrder = await getOrderWithItems(id, cafeId);
  if (req.io) {
    req.io.to(`cafe:${cafeId}`).emit('order_updated', fullOrder);
    req.io.to(`order:${id}`).emit('order_updated', fullOrder);
    req.io.to(`order:${id}`).emit('item_cancelled', {
      orderId: id,
      itemId: cancelledId,
      itemName: itemResult.rows[0].item_name,
      reason: reason.trim(),
    });
  }
  ok(res, { order: fullOrder });
});

// ─── Kitchen: update sort_order for items (course sequencing) ──
exports.reorderItems = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { items } = req.body; // [{ id, sort_order }]
  const { cafeId } = req;

  if (!Array.isArray(items) || items.length === 0) return fail(res, 'items array required', 400);

  const orderCheck = await db.query(
    'SELECT id FROM orders WHERE id = $1 AND cafe_id = $2',
    [id, cafeId]
  );
  if (orderCheck.rows.length === 0) return fail(res, 'Order not found', 404);

  for (const item of items) {
    await db.query(
      'UPDATE order_items SET sort_order = $1 WHERE id = $2 AND order_id = $3',
      [item.sort_order, item.id, id]
    );
  }

  const fullOrder = await getOrderWithItems(id, cafeId);
  if (req.io) {
    req.io.to(`cafe:${cafeId}`).emit('order_updated', fullOrder);
  }
  ok(res, { order: fullOrder });
});

// ─── Kitchen: generate KOT slip for currently-ready items ──────
exports.generateKot = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { cafeId } = req;

  const orderCheck = await db.query(
    'SELECT id, table_number, customer_name, kitchen_mode FROM orders WHERE id = $1 AND cafe_id = $2',
    [id, cafeId]
  );
  if (orderCheck.rows.length === 0) return fail(res, 'Order not found', 404);
  const order = orderCheck.rows[0];

  // Combined mode: print all non-cancelled items (no "ready" requirement)
  // Individual mode: only 'ready' items not already in a previous slip
  let readyItems;
  if (order.kitchen_mode === 'combined') {
    readyItems = await db.query(
      `SELECT oi.id, oi.item_name, oi.quantity, oi.variant_name, oi.selected_modifiers
       FROM order_items oi
       WHERE oi.order_id = $1 AND oi.item_status != 'cancelled'
       ORDER BY oi.sort_order ASC, oi.id ASC`,
      [id]
    );
  } else {
    readyItems = await db.query(
      `SELECT oi.id, oi.item_name, oi.quantity, oi.variant_name, oi.selected_modifiers
       FROM order_items oi
       WHERE oi.order_id = $1
         AND oi.item_status = 'ready'
         AND oi.id NOT IN (
           SELECT (elem->>'id')::uuid
           FROM kot_slips k, jsonb_array_elements(k.items) AS elem
           WHERE k.order_id = $1
         )
       ORDER BY oi.sort_order ASC, oi.id ASC`,
      [id]
    );
  }

  if (readyItems.rows.length === 0) return fail(res, 'No items to print KOT for', 400);

  const slipCount = await db.query(
    'SELECT COALESCE(MAX(slip_number), 0) AS max_slip FROM kot_slips WHERE order_id = $1',
    [id]
  );
  const slipNumber = slipCount.rows[0].max_slip + 1;

  const slip = await db.query(
    `INSERT INTO kot_slips (cafe_id, order_id, slip_number, table_number, customer_name, items, printed_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, NOW())
     RETURNING *`,
    [cafeId, id, slipNumber, order.table_number, order.customer_name, JSON.stringify(readyItems.rows)]
  );

  ok(res, { kot: slip.rows[0] });
});

// ─── Kitchen: get KOT history for an order (for reprint) ───────
exports.getKotHistory = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { cafeId } = req;

  const orderCheck = await db.query('SELECT id FROM orders WHERE id = $1 AND cafe_id = $2', [id, cafeId]);
  if (orderCheck.rows.length === 0) return fail(res, 'Order not found', 404);

  const slips = await db.query(
    'SELECT * FROM kot_slips WHERE order_id = $1 ORDER BY slip_number ASC',
    [id]
  );
  ok(res, { slips: slips.rows });
});

// ─── Owner: send bill reminder to customer for a table ─────────
exports.remindBill = asyncHandler(async (req, res) => {
  const { tableNumber } = req.params;
  const { cafeId } = req;

  // Find all served (unpaid) orders on this table
  const result = await db.query(
    `SELECT id FROM orders
     WHERE cafe_id = $1 AND table_number = $2
       AND table_verified = true
       AND status IN ('served', 'ready', 'preparing', 'confirmed')
     ORDER BY created_at ASC`,
    [cafeId, tableNumber]
  );

  if (result.rows.length === 0) return fail(res, 'No active orders for this table', 404);

  // Emit bill_reminder socket event to each order's customer room
  result.rows.forEach(({ id }) => {
    req.io.to(`order:${id}`).emit('bill_reminder', { table_number: tableNumber });
  });

  ok(res, { notified: result.rows.length }, 'Reminder sent');
});

// ─── Table moves / confirmation ───────────────────────────────
// Moves the given open dine-in orders to a table, marks them verified and
// records where they came from (the KDS shows "Table 6 → 9" for a while).
async function moveOrdersToTable(client, cafeId, orderIds, table) {
  const r = await client.query(
    `UPDATE orders SET
       moved_from_table = CASE WHEN table_number IS DISTINCT FROM $3 THEN table_number ELSE moved_from_table END,
       moved_at         = CASE WHEN table_number IS DISTINCT FROM $3 THEN NOW() ELSE moved_at END,
       table_number     = $3,
       table_id         = $4,
       table_verified   = true,
       updated_at       = NOW()
     WHERE cafe_id = $1 AND id = ANY($2)
       AND order_type NOT IN ('takeaway', 'delivery')
       AND status NOT IN ('paid', 'cancelled')
     RETURNING id`,
    [cafeId, orderIds, table.label, table.id]
  );
  return r.rows.map((x) => x.id);
}

// Sends the new table id too: the live Tables view places orders by table_id
function emitTableChange(req, cafeId, ids, table) {
  if (!req.io) return;
  for (const id of ids) {
    const payload = { id, table_number: table.label, table_id: table.id, table_verified: true };
    req.io.to(`cafe:${cafeId}`).emit('order_updated', payload);
    req.io.to(`order:${id}`).emit('order_updated', payload);
  }
}

// Staff: confirm an order's table or move it (the whole party by default).
// body: { table_id }  — staff choose from the café's own tables.
exports.setOrderTable = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { table_id, scope = 'party' } = req.body;
  if (!table_id) return fail(res, 'table_id is required', 400);

  const t = await db.query(
    `SELECT t.id, t.label, a.name AS area_name FROM cafe_tables t
     LEFT JOIN areas a ON a.id = t.area_id
     WHERE t.id = $1 AND t.cafe_id = $2 AND t.is_active = true`,
    [table_id, req.cafeId]
  );
  if (!t.rows.length) return fail(res, 'Table not found', 404);
  const table = { id: t.rows[0].id, label: canonicalTableLabel(t.rows[0].label, t.rows[0].area_name) };

  const o = await db.query('SELECT id, party_id FROM orders WHERE id = $1 AND cafe_id = $2', [id, req.cafeId]);
  if (!o.rows.length) return fail(res, 'Order not found', 404);
  let orderIds = [id];
  if (scope === 'party' && o.rows[0].party_id) {
    const p = await db.query(
      `SELECT id FROM orders WHERE cafe_id = $1 AND party_id = $2 AND status NOT IN ('paid', 'cancelled')`,
      [req.cafeId, o.rows[0].party_id]
    );
    orderIds = p.rows.map((r) => r.id);
  }

  const moved = await moveOrdersToTable(db, req.cafeId, orderIds, table);
  if (!moved.length) return fail(res, 'Only open dine-in orders can be moved', 400);
  emitTableChange(req, req.cafeId, moved, table);
  logger.info('Staff %s set table %s for orders %s', req.staffId || req.cafeId, table.label, moved.join(','));
  ok(res, { table_number: table.label, order_ids: moved });
});

// Customer: "I moved to this table". Needs BOTH proofs — the order secrets
// (X-Order-Tokens, held only by the device that placed them) and the new
// table's QR token (only obtainable by scanning the QR on that table).
// Moves only those orders; nobody else's.
exports.customerMoveTable = asyncHandler(async (req, res) => {
  const { slug } = req.params;
  const cafeRes = await db.query('SELECT id FROM cafes WHERE slug = $1 AND is_active = true', [slug]);
  if (!cafeRes.rows.length) return fail(res, 'Café not found', 404);
  const cafeId = cafeRes.rows[0].id;

  const table = await tableFromQrToken(db, cafeId, req.body.table_token);
  if (!table) return fail(res, 'Please scan the QR code on your new table', 400);

  const tokens = sentOrderTokens(req);
  if (!tokens.length) return fail(res, 'No orders to move', 400);
  const mine = await db.query(
    `SELECT id FROM orders
     WHERE cafe_id = $1 AND customer_token = ANY($2)
       AND order_type NOT IN ('takeaway', 'delivery') AND status NOT IN ('paid', 'cancelled')`,
    [cafeId, tokens]
  );
  if (!mine.rows.length) return fail(res, 'No open orders to move', 404);

  const moved = await moveOrdersToTable(db, cafeId, mine.rows.map((r) => r.id), table);
  emitTableChange(req, cafeId, moved, table);
  logger.info('Customer moved orders %s to %s', moved.join(','), table.label);
  ok(res, { table_number: table.label, order_ids: moved }, `Moved to ${table.label}`);
});

// Public: which table does this QR token belong to? (label only)
exports.getTableByToken = asyncHandler(async (req, res) => {
  const cafeRes = await db.query('SELECT id FROM cafes WHERE slug = $1 AND is_active = true', [req.params.slug]);
  if (!cafeRes.rows.length) return fail(res, 'Café not found', 404);
  const table = await tableFromQrToken(db, cafeRes.rows[0].id, req.params.token);
  if (!table) return fail(res, 'Unknown table QR code', 404);
  ok(res, { table_number: table.label });
});


// The order's activity log for the owner/manager: every status change and
// cancel, who did it and when
exports.getOrderEvents = asyncHandler(async (req, res) => {
  const { rows } = await db.query(
    `SELECT e.from_status, e.to_status, e.actor_type, e.actor_name, e.note, e.created_at
       FROM order_events e JOIN orders o ON o.id = e.order_id
      WHERE e.order_id = $1 AND o.cafe_id = $2
      ORDER BY e.created_at ASC LIMIT 200`,
    [req.params.id, req.cafeId]);
  ok(res, { events: rows });
});
