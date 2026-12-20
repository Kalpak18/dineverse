const db          = require('../config/database');
const { ok, fail } = require('../utils/respond');
const asyncHandler = require('../utils/asyncHandler');
const { sendRiderInviteEmail } = require('../services/emailService');

// ─── Rider pool ───────────────────────────────────────────────

const isEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e || '');

exports.getRiders = asyncHandler(async (req, res) => {
  const { rows } = await db.query(
    `SELECT id, name, phone, email, is_active, last_seen_at, created_at
     FROM cafe_riders WHERE cafe_id = $1 ORDER BY name`,
    [req.cafeId]
  );
  ok(res, { riders: rows });
});

exports.createRider = asyncHandler(async (req, res) => {
  const { name, phone, email } = req.body;
  if (!name?.trim()) return fail(res, 'Name is required', 400);
  const cleanEmail = email?.trim().toLowerCase() || null;
  if (cleanEmail && !isEmail(cleanEmail)) return fail(res, 'Invalid email address', 400);

  try {
    const { rows } = await db.query(
      `INSERT INTO cafe_riders (cafe_id, name, phone, email)
       VALUES ($1, $2, $3, $4)
       RETURNING id, name, phone, email, is_active`,
      [req.cafeId, name.trim(), phone?.trim() || null, cleanEmail]
    );

    // Send invite email non-blocking — fetch cafe name for the email
    if (cleanEmail) {
      db.query(`SELECT name, owner_name FROM cafes WHERE id = $1`, [req.cafeId])
        .then(({ rows: cafeRows }) => {
          const cafeName  = cafeRows[0]?.name  || 'your café';
          const ownerName = cafeRows[0]?.owner_name || '';
          sendRiderInviteEmail(cleanEmail, name.trim(), cafeName, ownerName).catch(() => {});
        })
        .catch(() => {});
    }

    ok(res, { rider: rows[0] }, 'Rider added');
  } catch (err) {
    if (err.code === '23505') {
      return fail(res, 'A rider with this email already exists', 409);
    }
    throw err;
  }
});

exports.updateRider = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { name, phone, email, is_active } = req.body;
  const cleanEmail = email !== undefined ? (email?.trim().toLowerCase() || null) : undefined;
  if (cleanEmail && !isEmail(cleanEmail)) return fail(res, 'Invalid email address', 400);

  try {
    const { rows } = await db.query(
      `UPDATE cafe_riders SET
         name      = COALESCE($1, name),
         phone     = COALESCE($2, phone),
         email     = CASE WHEN $3::TEXT IS NOT NULL THEN $3::VARCHAR(120) ELSE email END,
         is_active = COALESCE($4, is_active)
       WHERE id = $5 AND cafe_id = $6
       RETURNING id, name, phone, email, is_active`,
      [name?.trim() || null, phone?.trim() || null, cleanEmail !== undefined ? cleanEmail : null, is_active ?? null, id, req.cafeId]
    );
    if (!rows.length) return fail(res, 'Rider not found', 404);
    ok(res, { rider: rows[0] }, 'Rider updated');
  } catch (err) {
    if (err.code === '23505') {
      return fail(res, 'A rider with this email already exists', 409);
    }
    throw err;
  }
});

exports.deleteRider = asyncHandler(async (req, res) => {
  const { id } = req.params;
  await db.query(
    `UPDATE cafe_riders SET is_active = false WHERE id = $1 AND cafe_id = $2`,
    [id, req.cafeId]
  );
  ok(res, {}, 'Rider removed');
});

// ─── Assign rider to order ────────────────────────────────────

exports.assignRider = asyncHandler(async (req, res) => {
  const { id: orderId } = req.params;
  const { rider_id, rider_name, rider_phone } = req.body;

  // Validate order belongs to this cafe
  const orderRes = await db.query(
    `SELECT o.id, o.delivery_status, o.dv_delivery, o.rider_id, r.is_self_registered AS dv_rider
       FROM orders o LEFT JOIN cafe_riders r ON r.id = o.rider_id
      WHERE o.id = $1 AND o.cafe_id = $2 AND o.order_type = 'delivery'`,
    [orderId, req.cafeId]
  );
  if (!orderRes.rows.length) return fail(res, 'Delivery order not found', 404);
  const cur = orderRes.rows[0];
  if (cur.dv_rider && ['assigned', 'picked_up', 'out_for_delivery', 'delivered'].includes(cur.delivery_status)) {
    return fail(res, 'A DineVerse rider is already on this order', 409);
  }

  let riderName = rider_name;
  let riderPhone = rider_phone;

  // If assigning from rider pool, look up their details
  if (rider_id) {
    const riderRes = await db.query(
      `SELECT name, phone FROM cafe_riders WHERE id = $1 AND cafe_id = $2 AND is_active = true`,
      [rider_id, req.cafeId]
    );
    if (!riderRes.rows.length) return fail(res, 'Rider not found', 404);
    riderName  = riderRes.rows[0].name;
    riderPhone = riderRes.rows[0].phone;
  }

  if (!riderName?.trim()) return fail(res, 'Rider name is required', 400);

  const { rows } = await db.query(
    `UPDATE orders SET
       rider_id         = $1,
       driver_name      = $2,
       driver_phone     = $3,
       delivery_status  = 'assigned',
       delivery_partner = 'self',
       -- No DineVerse rider came, so the café delivers this one itself and
       -- keeps the delivery money: nothing is owed to DineVerse for a rider
       dv_due    = CASE WHEN dv_delivery THEN 0 ELSE dv_due END,
       rider_pay = CASE WHEN dv_delivery THEN 0 ELSE rider_pay END,
       updated_at       = NOW()
     WHERE id = $4
     RETURNING id, rider_id, driver_name, driver_phone, delivery_status`,
    [rider_id || null, riderName.trim(), riderPhone?.trim() || null, orderId]
  );

  // Broadcast to customer tracking screen
  req.io?.to(`order:${orderId}`).emit('delivery_updated', {
    order_id:        orderId,
    delivery_status: 'assigned',
    driver_name:     riderName,
    driver_phone:    riderPhone || null,
  });

  // Broadcast full order update to owner room
  req.io?.to(`cafe:${req.cafeId}`).emit('order_updated', { id: orderId, ...rows[0] });

  ok(res, { order: rows[0] }, `Rider ${riderName} assigned`);
});

// ─── Owner manually updates delivery status (self-managed) ───

const SELF_STATUS_FLOW = {
  assigned:        'picked_up',
  picked_up:       'out_for_delivery',
  out_for_delivery: 'delivered',
};

exports.updateSelfDeliveryStatus = asyncHandler(async (req, res) => {
  const { id: orderId } = req.params;
  const { status } = req.body;

  const validStatuses = ['assigned', 'picked_up', 'out_for_delivery', 'delivered', 'failed'];
  if (!validStatuses.includes(status)) return fail(res, 'Invalid delivery status', 400);

  // Delivered only with the customer's 4-digit code (same rule as the rider
  // app): proof the food reached them. The café's screens never show the code.
  if (status === 'delivered') {
    const { rows: [o] } = await db.query(
      `SELECT delivery_code FROM orders WHERE id = $1 AND cafe_id = $2 AND order_type = 'delivery'`,
      [orderId, req.cafeId]
    );
    if (!o) return fail(res, 'Delivery order not found', 404);
    const code = String(req.body.delivery_code || '').trim();
    if (o.delivery_code && code !== o.delivery_code) {
      return fail(res, code ? 'That code is wrong. Ask the customer for the 4-digit code on their order screen.'
        : 'Ask the customer for the 4-digit delivery code on their order screen', 400);
    }
  }

  const { rows } = await db.query(
    `UPDATE orders SET
       delivery_status = $1::text,
       delivered_at    = CASE WHEN $1::text = 'delivered' THEN NOW() ELSE delivered_at END,
       updated_at      = NOW()
     WHERE id = $2 AND cafe_id = $3 AND order_type = 'delivery'
     RETURNING id, delivery_status, driver_name, driver_phone, delivered_at`,
    [status, orderId, req.cafeId]
  );
  if (!rows.length) return fail(res, 'Delivery order not found', 404);

  // Delivered and already paid (at the counter or online): the order is done
  if (status === 'delivered') {
    const { rowCount } = await db.query(
      `UPDATE orders SET status = 'paid', updated_at = NOW()
        WHERE id = $1 AND cafe_id = $2 AND status IN ('ready', 'served')
          AND (payment_verified OR (amount_paid > 0 AND amount_paid >= COALESCE(final_amount, total_amount) - 0.004))`,
      [orderId, req.cafeId]
    );
    if (rowCount) {
      await db.query(
        `UPDATE order_items SET item_status = 'served', served_at = COALESCE(served_at, NOW())
          WHERE order_id = $1 AND item_status NOT IN ('cancelled', 'served')`, [orderId]);
      req.io?.to(`order:${orderId}`).emit('order_updated', { id: orderId, status: 'paid' });
      req.io?.to(`cafe:${req.cafeId}`).emit('order_updated', { id: orderId, status: 'paid' });
      require('./orderController').onOrderClosed(req.cafeId, orderId);
    }
  }

  req.io?.to(`order:${orderId}`).emit('delivery_updated', {
    order_id:        orderId,
    delivery_status: status,
    driver_name:     rows[0].driver_name,
    driver_phone:    rows[0].driver_phone,
    delivered_at:    rows[0].delivered_at,
  });
  req.io?.to(`cafe:${req.cafeId}`).emit('order_updated', { id: orderId, delivery_status: status });

  ok(res, { order: rows[0] }, 'Delivery status updated');
});

// ─── Platform config CRUD ─────────────────────────────────────

exports.getPlatforms = asyncHandler(async (req, res) => {
  const { rows } = await db.query(
    `SELECT id, platform, display_name, is_active,
            -- never return raw api_key; just whether it's configured
            (api_key IS NOT NULL AND api_key != '') AS has_api_key
     FROM cafe_delivery_platforms WHERE cafe_id = $1 ORDER BY platform`,
    [req.cafeId]
  );
  ok(res, { platforms: rows });
});

exports.savePlatform = asyncHandler(async (req, res) => {
  const { platform, display_name, api_key, api_secret, is_active } = req.body;
  if (!platform) return fail(res, 'platform is required', 400);

  const { rows } = await db.query(
    `INSERT INTO cafe_delivery_platforms (cafe_id, platform, display_name, api_key, api_secret, is_active)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (cafe_id, platform) DO UPDATE SET
       display_name = EXCLUDED.display_name,
       api_key      = COALESCE(EXCLUDED.api_key, cafe_delivery_platforms.api_key),
       api_secret   = COALESCE(EXCLUDED.api_secret, cafe_delivery_platforms.api_secret),
       is_active    = EXCLUDED.is_active
     RETURNING id, platform, display_name, is_active`,
    [req.cafeId, platform, display_name || null, api_key || null, api_secret || null, is_active ?? true]
  );
  ok(res, { platform: rows[0] }, 'Platform saved');
});

exports.deletePlatform = asyncHandler(async (req, res) => {
  await db.query(
    `DELETE FROM cafe_delivery_platforms WHERE id = $1 AND cafe_id = $2`,
    [req.params.id, req.cafeId]
  );
  ok(res, {}, 'Platform removed');
});

// ─── Dispatch to third-party platform ────────────────────────

const PLATFORM_DISPATCHERS = {
  dunzo: async (order, config) => {
    const res = await fetch('https://api.dunzo.in/api/v1/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${config.api_key}` },
      body: JSON.stringify({
        reference_id: order.id,
        pickup_details:  { lat: order.cafe_lat,     lng: order.cafe_lng,     address: order.cafe_address },
        drop_details:    { lat: order.delivery_lat,  lng: order.delivery_lng,  address: order.delivery_address },
        request_type:    'pickup and drop',
      }),
    });
    if (!res.ok) throw new Error(`Dunzo API error: ${res.status}`);
    const data = await res.json();
    return { partner_order_id: data.task_id || data.id };
  },

  porter: async (order, config) => {
    const res = await fetch('https://papi.porter.in/v1/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': config.api_key },
      body: JSON.stringify({
        request_info: { merchant_order_id: order.id, client: { name: order.cafe_name, contact_number: order.cafe_phone } },
        pickup_details: { lat: String(order.cafe_lat), lng: String(order.cafe_lng), address: { apartment_address: order.cafe_address } },
        drop_details:   { lat: String(order.delivery_lat), lng: String(order.delivery_lng), address: { apartment_address: order.delivery_address } },
      }),
    });
    if (!res.ok) throw new Error(`Porter API error: ${res.status}`);
    const data = await res.json();
    return { partner_order_id: data.order_id };
  },

  shadowfax: async (order, config) => {
    const res = await fetch('https://logistics.shadowfax.in/api/v1/order/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Token ${config.api_key}` },
      body: JSON.stringify({
        client_order_id: order.id,
        pickup: { name: order.cafe_name, phone: order.cafe_phone, latitude: order.cafe_lat, longitude: order.cafe_lng, address: order.cafe_address },
        drop:   { name: order.customer_name, phone: order.delivery_phone, latitude: order.delivery_lat, longitude: order.delivery_lng, address: order.delivery_address },
        order_amount: parseFloat(order.final_amount),
      }),
    });
    if (!res.ok) throw new Error(`Shadowfax API error: ${res.status}`);
    const data = await res.json();
    return { partner_order_id: data.order_id || data.sf_order_id };
  },

  wefast: async (order, config) => {
    const res = await fetch('https://fleet.wefast.com/api/we-connect/v2/order/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${config.api_key}` },
      body: JSON.stringify({
        merchant_order_id: order.id,
        from: { address: order.cafe_address, lat: order.cafe_lat, lon: order.cafe_lng, name: order.cafe_name, phone: order.cafe_phone },
        to:   { address: order.delivery_address, lat: order.delivery_lat, lon: order.delivery_lng, name: order.customer_name, phone: order.delivery_phone },
        amount_to_collect: 0,
      }),
    });
    if (!res.ok) throw new Error(`Wefast API error: ${res.status}`);
    const data = await res.json();
    return { partner_order_id: data.order_id };
  },
};

exports.dispatchToPartform = asyncHandler(async (req, res) => {
  const { id: orderId } = req.params;
  const { platform } = req.body;
  if (!platform) return fail(res, 'platform is required', 400);

  // Fetch order + cafe details
  const orderRes = await db.query(
    `SELECT o.id, o.delivery_status, o.delivery_address, o.delivery_phone,
            o.delivery_lat, o.delivery_lng, o.final_amount, o.customer_name,
            c.latitude AS cafe_lat, c.longitude AS cafe_lng,
            c.address AS cafe_address, c.phone AS cafe_phone, c.name AS cafe_name
     FROM orders o JOIN cafes c ON o.cafe_id = c.id
     WHERE o.id = $1 AND o.cafe_id = $2 AND o.order_type = 'delivery'`,
    [orderId, req.cafeId]
  );
  if (!orderRes.rows.length) return fail(res, 'Delivery order not found', 404);
  const order = orderRes.rows[0];

  if (order.delivery_status && !['pending', null].includes(order.delivery_status)) {
    return fail(res, 'Delivery is already in progress', 409);
  }

  // Fetch platform config
  const platformRes = await db.query(
    `SELECT api_key, api_secret, display_name FROM cafe_delivery_platforms
     WHERE cafe_id = $1 AND platform = $2 AND is_active = true`,
    [req.cafeId, platform]
  );
  if (!platformRes.rows.length) return fail(res, `${platform} is not configured`, 400);
  const config = platformRes.rows[0];
  if (!config.api_key) return fail(res, `${platform} API key is not set`, 400);

  // Call the platform dispatcher
  const dispatcher = PLATFORM_DISPATCHERS[platform];
  if (!dispatcher) return fail(res, `Dispatcher for ${platform} not implemented`, 501);

  const { partner_order_id } = await dispatcher(order, config);

  // Save partner order ID and set status to pending
  const { rows } = await db.query(
    `UPDATE orders SET
       delivery_status           = 'pending',
       delivery_partner          = $1,
       delivery_partner_order_id = $2,
       updated_at                = NOW()
     WHERE id = $3
     RETURNING id, delivery_status, delivery_partner, delivery_partner_order_id`,
    [platform, partner_order_id || null, orderId]
  );

  req.io?.to(`cafe:${req.cafeId}`).emit('order_updated', { id: orderId, delivery_status: 'pending', delivery_partner: platform });

  ok(res, { order: rows[0] }, `Dispatched to ${config.display_name || platform}`);
});

// ─── Who delivers: own riders or DineVerse riders (never both) ──
// GET  /api/delivery/mode → current mode, DineVerse rates, riders nearby
// PUT  /api/delivery/mode { delivery_enabled, delivery_mode: 'self' | 'dineverse' }
const dvDelivery = require('../services/dvDelivery');
const UPI_RE = /^[a-z0-9._-]{2,256}@[a-z][a-z0-9.-]{1,63}$/i;

async function modeView(cafeId) {
  const { rows: [c] } = await db.query(
    `SELECT COALESCE(delivery_enabled, false) AS delivery_enabled, COALESCE(delivery_mode, 'self') AS delivery_mode,
            latitude, longitude, upi_id, COALESCE(delivery_radius_km, 5) AS delivery_radius_km
       FROM cafes WHERE id = $1`, [cafeId]);
  const cfg = await dvDelivery.config();
  return {
    c,
    view: {
      delivery_enabled: c.delivery_enabled,
      delivery_mode: c.delivery_mode,
      dineverse: {
        rates: { base_fee: cfg.base_fee, base_km: cfg.base_km, per_km: cfg.per_km, max_km: cfg.max_km, handling: cfg.handling, platform: cfg.platform },
        radius_km: dvDelivery.radiusFor(cfg, c),
        riders_nearby: await dvDelivery.ridersNear(db, c),
        has_location: !!(c.latitude && c.longitude),
        has_upi: UPI_RE.test(String(c.upi_id || '').trim()),
      },
    },
  };
}

exports.getDeliveryMode = asyncHandler(async (req, res) => {
  ok(res, (await modeView(req.cafeId)).view);
});

exports.setDeliveryMode = asyncHandler(async (req, res) => {
  const enabled = req.body.delivery_enabled;
  const mode = req.body.delivery_mode;
  if (typeof enabled !== 'boolean') return fail(res, 'delivery_enabled (true/false) is required', 400);
  if (enabled && !['self', 'dineverse'].includes(mode)) return fail(res, 'Choose own riders or DineVerse riders', 400);
  const { c, view } = await modeView(req.cafeId);
  const nextMode = enabled ? mode : c.delivery_mode;

  // Never switch who delivers while deliveries are on the road
  if (nextMode !== c.delivery_mode || enabled !== c.delivery_enabled) {
    const { rows: [a] } = await db.query(
      `SELECT COUNT(*)::int AS n FROM orders
        WHERE cafe_id = $1 AND order_type = 'delivery' AND status <> 'cancelled'
          AND delivery_status IN ('pending', 'assigned', 'picked_up', 'out_for_delivery')
          AND created_at > NOW() - INTERVAL '1 day'`, [req.cafeId]);
    if (a.n > 0 && nextMode !== c.delivery_mode) {
      return fail(res, `Finish the ${a.n} active ${a.n === 1 ? 'delivery' : 'deliveries'} first, then switch`, 409);
    }
  }
  if (enabled && mode === 'dineverse') {
    const d = view.dineverse;
    if (!d.has_location) return fail(res, 'Set your café location on the map first (Profile → Location)', 422);
    if (!d.has_upi) return fail(res, 'Add your UPI ID first (Tax & Billing): customers pay before a DineVerse rider is sent', 422);
    if (d.riders_nearby === 0) return fail(res, 'No DineVerse riders near you yet. We will let you know when riders join your area.', 422);
  }
  await db.query('UPDATE cafes SET delivery_enabled = $2, delivery_mode = $3 WHERE id = $1', [req.cafeId, enabled, nextMode]);
  ok(res, (await modeView(req.cafeId)).view, enabled ? (mode === 'dineverse' ? 'DineVerse riders will deliver your orders' : 'Your own riders will deliver') : 'Delivery turned off');
});
