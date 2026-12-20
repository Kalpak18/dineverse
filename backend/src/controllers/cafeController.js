const db = require('../config/database');
const { ok, fail } = require('../utils/respond');
const asyncHandler = require('../utils/asyncHandler');
const cache = require('../utils/cache');
const { onlineOrderPaymentsEnabled } = require('../utils/platformSettings');

// Customers may pay online only when the platform switch is on AND the café's
// Razorpay Route account is active; otherwise they pay at the counter
const growth = require('../services/growth');
const withPaymentMode = async (cafe) => ({
  ...cafe,
  online_payments: !!cafe.razorpay_route_enabled && await onlineOrderPaymentsEnabled(),
  // App fee + DineVerse offers (admin settings; not part of the café cache)
  growth: await (async () => {
    const s = await growth.settings();
    return growth.publicView(s, await growth.offersOn(db, s));
  })(),
  // DineVerse riders deliver for this café: DineVerse's price list
  dv_delivery: cafe.delivery_mode === 'dineverse' ? await (async () => {
    const d = await require('../services/dvDelivery').config();
    return { base_fee: d.base_fee, base_km: d.base_km, per_km: d.per_km, max_km: d.max_km, handling: d.handling, platform: d.platform, first_free: d.first_free };
  })() : null,
});

// Public: get café by slug (for customer-facing pages)
exports.getCafeBySlug = asyncHandler(async (req, res) => {
  const { slug } = req.params;
  // v2 — bumped after adding commission_rate to the cached payload (migration 064).
  // Ensures already-served customers get the fresh rate immediately, not after the
  // old key's 60s TTL expires.
  const cacheKey = `cafev3:${slug}`;
  const cached = await cache.get(cacheKey);
  if (cached) return ok(res, { cafe: await withPaymentMode(cached) });

  const result = await db.query(
    `SELECT c.id, c.name, c.slug, c.description, c.address, c.phone, c.logo_url, c.cover_image_url,
            c.name_style, c.latitude, c.longitude, c.city, c.is_open,
            c.gst_rate, c.gst_number, c.fssai_number, c.upi_id, c.google_review_url, c.menu_style,
            COALESCE(c.tax_inclusive, false)          AS tax_inclusive,
            COALESCE(c.business_type, 'restaurant')   AS business_type,
            COALESCE(c.country, 'India')              AS country,
            COALESCE(c.currency, 'INR')               AS currency,
            c.opening_hours,
            COALESCE(c.timezone, 'Asia/Kolkata')      AS timezone,
            COALESCE(c.razorpay_route_enabled, false) AS razorpay_route_enabled,
            -- Critical: customer-facing platform charge rate.
            -- Must be exposed so the cart shows the SAME rate the backend will
            -- charge — otherwise the displayed total ≠ the billed total.
            COALESCE(c.commission_rate, 2.00)         AS commission_rate,
            -- Delivery offer: without these the customer app never shows "Delivery"
            COALESCE(c.delivery_enabled, false)       AS delivery_enabled,
            c.delivery_fee_base, c.delivery_fee_per_km, c.delivery_min_order,
            c.delivery_est_mins, c.delivery_radius_km,
            COALESCE(c.delivery_mode, 'self')         AS delivery_mode,
            ROUND(AVG(r.rating)::numeric, 1)          AS avg_rating,
            COUNT(r.id)::int                          AS rating_count
     FROM cafes c
     LEFT JOIN order_ratings r ON r.cafe_id = c.id AND r.hidden = false
     WHERE c.slug = $1 AND c.is_active = true AND c.setup_completed = true
     GROUP BY c.id`,
    [slug]
  );
  if (result.rows.length === 0) return fail(res, 'Café not found', 404);
  await cache.set(cacheKey, result.rows[0], 60_000);
  ok(res, { cafe: await withPaymentMode(result.rows[0]) });
});

// Public: explore cafés by city
exports.exploreCafes = asyncHandler(async (req, res) => {
  const { city } = req.query;
  let whereClause = `WHERE c.is_active = true AND c.setup_completed = true`;
  const params = [];
  if (city && city.trim()) {
    params.push(`%${city.trim()}%`);
    whereClause += ` AND c.city ILIKE $1`;
  }
  const result = await db.query(
    `SELECT c.id, c.name, c.slug, c.description, c.city, c.address,
            c.logo_url, c.cover_image_url, c.latitude, c.longitude
     FROM cafes c
     ${whereClause}
     ORDER BY c.name ASC
     LIMIT 50`,
    params
  );
  ok(res, { cafes: result.rows });
});

// Extra facts for the café card: open now, delivery, price for two (average
// dish × 2, to the nearest ₹50), and the first few menu sections as "cuisines"
const CARD_FIELDS = `
  c.is_open, COALESCE(c.delivery_enabled, false) AS delivery_enabled,
  (SELECT (ROUND(AVG(mi.price) * 2 / 50) * 50)::int FROM menu_items mi
    WHERE mi.cafe_id = c.id AND mi.is_available = true) AS cost_for_two,
  ARRAY(SELECT cat.name FROM categories cat WHERE cat.cafe_id = c.id AND cat.parent_id IS NULL
         ORDER BY cat.display_order, cat.name LIMIT 3) AS cuisines`;

// Search like a food app: a café matches on its name, its city, a dish it
// has on today (e.g. "paneer"), or a menu section ("pizza", "chinese")
const searchMatch = (n) => `(c.name ILIKE $${n} OR c.city ILIKE $${n}
  OR EXISTS (SELECT 1 FROM menu_items mi WHERE mi.cafe_id = c.id AND mi.is_available = true AND mi.name ILIKE $${n})
  OR EXISTS (SELECT 1 FROM categories cat WHERE cat.cafe_id = c.id AND cat.name ILIKE $${n}))`;
// Up to three dishes that matched, for the card ("Paneer Tikka · ₹220")
const matchedDishes = (n) => `(SELECT json_agg(x) FROM (
  SELECT mi.id, mi.name, mi.price, mi.is_veg, mi.image_url FROM menu_items mi
  WHERE mi.cafe_id = c.id AND mi.is_available = true AND mi.name ILIKE $${n}
  ORDER BY mi.display_order, mi.name LIMIT 3) x)`;

// Public: get cafés sorted by distance from a lat/lng point.
// Returns ALL active DineVerse cafés by default so the map can show every pin
// regardless of zoom. Pass `radius` to clamp; pass `q` for case-insensitive
// name/city search; ratings are joined in for the cafe card.
exports.getNearbyCafes = asyncHandler(async (req, res) => {
  const lat = parseFloat(req.query.lat);
  const lng = parseFloat(req.query.lng);
  // No radius cap if not specified (used by map to show all cafes globally).
  // Old behaviour was 30km default; keep clamp 0.5..20000 (basically world-wide).
  const radius = req.query.radius != null
    ? Math.min(20000, Math.max(0.5, parseFloat(req.query.radius)))
    : 20000;
  const q = (req.query.q || '').trim();

  if (isNaN(lat) || isNaN(lng)) return fail(res, 'lat and lng are required', 400);
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return fail(res, 'Invalid coordinates', 400);

  const params = [lat, lng, radius];
  let qClause  = '';
  let dishCol  = 'NULL::json AS matched_dishes';
  if (q) {
    params.push(`%${q}%`);
    qClause = `AND ${searchMatch(params.length)}`;
    dishCol = `${matchedDishes(params.length)} AS matched_dishes`;
  }

  // Main query: cafes with coordinates — sorted by distance
  const result = await db.query(`
    WITH dist AS (
      SELECT c.id, c.name, c.slug, c.description, c.city, c.address,
             c.logo_url, c.cover_image_url, c.latitude, c.longitude, ${CARD_FIELDS}, ${dishCol},
             6371 * acos(LEAST(1.0,
               cos(radians($1)) * cos(radians(c.latitude))
                 * cos(radians(c.longitude) - radians($2))
               + sin(radians($1)) * sin(radians(c.latitude))
             )) AS distance_km
      FROM cafes c
      WHERE c.is_active = true AND c.setup_completed = true
        AND c.latitude IS NOT NULL AND c.longitude IS NOT NULL
        ${qClause}
    ),
    rated AS (
      SELECT cafe_id,
             ROUND(AVG(rating)::numeric, 1) AS avg_rating,
             COUNT(*)::int                  AS rating_count
      FROM order_ratings WHERE hidden = false
      GROUP BY cafe_id
    )
    SELECT d.*,
           COALESCE(r.avg_rating, NULL) AS avg_rating,
           COALESCE(r.rating_count, 0)  AS rating_count
    FROM dist d
    LEFT JOIN rated r ON r.cafe_id = d.id
    WHERE d.distance_km <= $3
    ORDER BY d.distance_km ASC
    LIMIT 500
  `, params);

  let cafes = result.rows;

  // Fallback: cafes with no coordinates (address not geocoded yet).
  // Always include them when there's a text search so they aren't invisible.
  // Append after distance-sorted results so they don't push away nearby cafes.
  if (q) {
    const qParam = `%${q}%`;
    const noLocResult = await db.query(`
      SELECT c.id, c.name, c.slug, c.description, c.city, c.address,
             c.logo_url, c.cover_image_url,
             NULL::float AS latitude, NULL::float AS longitude,
             NULL::float AS distance_km, ${CARD_FIELDS}, ${matchedDishes(1)} AS matched_dishes,
             COALESCE(r.avg_rating, NULL) AS avg_rating,
             COALESCE(r.rating_count, 0)  AS rating_count
      FROM cafes c
      LEFT JOIN (
        SELECT cafe_id,
               ROUND(AVG(rating)::numeric, 1) AS avg_rating,
               COUNT(*)::int                  AS rating_count
        FROM order_ratings WHERE hidden = false GROUP BY cafe_id
      ) r ON r.cafe_id = c.id
      WHERE c.is_active = true AND c.setup_completed = true
        AND (c.latitude IS NULL OR c.longitude IS NULL)
        AND ${searchMatch(1)}
      ORDER BY c.name ASC
      LIMIT 50
    `, [qParam]);

    // Deduplicate (shouldn't overlap but be safe)
    const seenIds = new Set(cafes.map((c) => c.id));
    const extra = noLocResult.rows.filter((c) => !seenIds.has(c.id));
    cafes = [...cafes, ...extra];
  }

  // The DineVerse reward on every card while the pool is open
  const s = await growth.settings();
  const offer = (await growth.offersOn(db, s)) && s.ladder.enabled ? { first_amount: s.ladder.first_amount, first_min: s.ladder.first_min } : null;
  ok(res, { cafes, offer });
});

// Public: get available tables for a café (no active orders on them)
exports.getAvailableTables = asyncHandler(async (req, res) => {
  const { slug } = req.params;
  const cafeResult = await db.query(
    'SELECT id FROM cafes WHERE slug = $1 AND is_active = true AND setup_completed = true',
    [slug]
  );
  if (cafeResult.rows.length === 0) return fail(res, 'Café not found', 404);
  const cafeId = cafeResult.rows[0].id;

  // Tables that have no order currently in pending/confirmed/preparing/ready/served
  const result = await db.query(
    `SELECT t.id, t.label, a.name AS area_name,
            NOT EXISTS (
              SELECT 1 FROM orders o
              WHERE o.cafe_id = $1
                AND o.table_number = CONCAT(a.name, ' — ', t.label)
                AND o.status IN ('pending','confirmed','preparing','ready','served')
            ) AS is_available
     FROM cafe_tables t
     LEFT JOIN areas a ON t.area_id = a.id
     WHERE t.cafe_id = $1 AND t.is_active = true
     ORDER BY a.name NULLS LAST, t.label`,
    [cafeId]
  );
  ok(res, { tables: result.rows });
});

// Public: get café menu (categories + items) by slug
exports.getCafeMenu = asyncHandler(async (req, res) => {
  const { slug } = req.params;
  const cafeResult = await db.query(
    'SELECT id FROM cafes WHERE slug = $1 AND is_active = true AND setup_completed = true',
    [slug]
  );
  if (cafeResult.rows.length === 0) return fail(res, 'Café not found', 404);

  const cafeId = cafeResult.rows[0].id;
  const cacheKey = `menu:${cafeId}`;
  const cached = await cache.get(cacheKey);
  if (cached) return ok(res, { menu: cached });

  const [categoriesResult, itemsResult] = await Promise.all([
    db.query(
      `SELECT id, name, display_order, parent_id, translations FROM categories
       WHERE cafe_id = $1
       ORDER BY display_order ASC, name ASC`,
      [cafeId]
    ),
    db.query(
      `SELECT id, category_id, name, description, price, image_url, is_veg, is_available, display_order,
              tags, track_stock, stock_quantity, low_stock_threshold, translations, short_code,
              -- Same sources as the add-on lookup: without any, "ADD" adds
              -- instantly instead of waiting on that lookup
              (EXISTS (SELECT 1 FROM item_modifier_groups img JOIN modifier_groups g ON g.id = img.group_id AND g.cafe_id = $1
                        WHERE img.item_id = menu_items.id)
               OR EXISTS (SELECT 1 FROM category_modifier_groups cmg JOIN modifier_groups g ON g.id = cmg.group_id AND g.cafe_id = $1
                          WHERE cmg.category_id = menu_items.category_id)
               OR EXISTS (SELECT 1 FROM item_variants v WHERE v.item_id = menu_items.id AND v.is_available = true)) AS has_options
       FROM menu_items
       WHERE cafe_id = $1 AND is_available = true
       ORDER BY display_order ASC, name ASC`,
      [cafeId]
    ),
  ]);

  const allCats = categoriesResult.rows;
  const topLevel = allCats.filter((c) => !c.parent_id);
  const subMap = {}; // parent_id -> subcategory[]
  allCats.filter((c) => c.parent_id).forEach((c) => {
    if (!subMap[c.parent_id]) subMap[c.parent_id] = [];
    subMap[c.parent_id].push(c);
  });

  const menu = topLevel.map((cat) => {
    const subs = (subMap[cat.id] || []).map((sub) => ({
      ...sub,
      items: itemsResult.rows.filter((item) => item.category_id === sub.id),
    }));
    const directItems = itemsResult.rows.filter((item) => item.category_id === cat.id);
    return { ...cat, subcategories: subs, items: directItems };
  });

  // Items assigned to a subcategory's parent but belonging to an orphaned sub are already covered.
  // Items with no category at all go into Other.
  const categorizedIds = new Set(allCats.map((c) => c.id));
  const uncategorized = itemsResult.rows.filter((item) => !item.category_id || !categorizedIds.has(item.category_id));
  if (uncategorized.length > 0) {
    menu.push({ id: null, name: 'Other', display_order: 999, subcategories: [], items: uncategorized });
  }

  await cache.set(cacheKey, menu, 30_000);
  ok(res, { menu });
});

// Public: upsell suggestions — items frequently ordered with the given cart items
exports.getUpsellSuggestions = asyncHandler(async (req, res) => {
  const { slug } = req.params;
  const { items } = req.query; // comma-separated menu_item_ids
  if (!items) return ok(res, { suggestions: [] });

  const itemIds = items.split(',').filter(Boolean);
  if (!itemIds.length) return ok(res, { suggestions: [] });

  const cafeResult = await db.query(
    'SELECT id FROM cafes WHERE slug = $1 AND is_active = true',
    [slug]
  );
  if (!cafeResult.rows.length) return ok(res, { suggestions: [] });
  const cafeId = cafeResult.rows[0].id;

  // Co-occurrence: find items ordered in the same order as any cart item,
  // excluding items already in the cart, limited to available + in-stock items
  const result = await db.query(
    `SELECT oi2.menu_item_id AS id,
            mi.name, mi.price, mi.image_url, mi.is_veg,
            mi.track_stock, mi.stock_quantity, mi.low_stock_threshold,
            COUNT(*) AS co_count
     FROM order_items oi1
     JOIN order_items oi2 ON oi1.order_id = oi2.order_id
       AND oi2.menu_item_id != oi1.menu_item_id
       AND oi2.menu_item_id != ALL($2::uuid[])
     JOIN menu_items mi ON oi2.menu_item_id = mi.id
     JOIN orders o ON oi1.order_id = o.id
     WHERE oi1.menu_item_id = ANY($2::uuid[])
       AND mi.cafe_id = $1
       AND mi.is_available = true
       AND (mi.track_stock = false OR mi.stock_quantity IS NULL OR mi.stock_quantity > 0)
       AND o.status != 'cancelled'
     GROUP BY oi2.menu_item_id, mi.name, mi.price, mi.image_url, mi.is_veg,
              mi.track_stock, mi.stock_quantity, mi.low_stock_threshold
     ORDER BY co_count DESC
     LIMIT 4`,
    [cafeId, itemIds]
  );

  ok(res, { suggestions: result.rows });
});

// Owner: toggle café open/closed
exports.toggleCafeOpen = asyncHandler(async (req, res) => {
  const result = await db.query(
    'UPDATE cafes SET is_open = NOT is_open WHERE id = $1 RETURNING is_open, slug',
    [req.cafeId]
  );
  if (result.rows.length === 0) return fail(res, 'Café not found', 404);
  const { is_open, slug } = result.rows[0];
  await Promise.all([cache.del(`cafe:${slug}`), cache.del(`cafev3:${slug}`)]);
  // Broadcast live status to all customers on this café's menu/cart pages
  req.io.to(`menu:${slug}`).emit('cafe_status', { is_open });
  ok(res, { is_open });
});

// Owner/manager: opening hours + timezone only (PATCH /auth/me is owner-only
// because it covers every café setting).
exports.updateSchedule = asyncHandler(async (req, res) => {
  const { opening_hours, timezone } = req.body;
  if (opening_hours != null && (typeof opening_hours !== 'object' || Array.isArray(opening_hours))) {
    return fail(res, 'opening_hours must be an object', 400);
  }
  if (timezone != null) {
    try { new Intl.DateTimeFormat('en', { timeZone: timezone }); } catch { return fail(res, 'Invalid timezone', 400); }
  }
  const result = await db.query(
    `UPDATE cafes
     SET opening_hours = COALESCE($1::jsonb, opening_hours),
         timezone      = COALESCE($2, timezone)
     WHERE id = $3
     RETURNING id, slug, opening_hours, timezone`,
    [opening_hours ? JSON.stringify(opening_hours) : null, timezone || null, req.cafeId]
  );
  if (result.rows.length === 0) return fail(res, 'Café not found', 404);
  await Promise.all([cache.del(`cafe:${result.rows[0].slug}`), cache.del(`cafev3:${result.rows[0].slug}`)]);
  const { slug, ...cafe } = result.rows[0];
  ok(res, { cafe }, 'Schedule saved');
});

// PATCH /cafes/review-link { google_review_url } — printed as a QR on paid receipts.
// Only Google links (g.page / maps / search.google / google.com) — a receipt QR
// pointing anywhere else could be abused.
const REVIEW_RE = /^https:\/\/(g\.page|maps\.app\.goo\.gl|goo\.gl\/maps|search\.google\.com|(www\.)?google\.[a-z.]{2,6}\/maps|maps\.google\.[a-z.]{2,6}|(www\.)?google\.[a-z.]{2,6}\/search)(\/|\?|$)/i;
exports.updateReviewLink = asyncHandler(async (req, res) => {
  const raw = String(req.body?.google_review_url ?? '').trim();
  if (raw && (raw.length > 300 || !REVIEW_RE.test(raw))) {
    return fail(res, 'Paste your Google review link (it starts with https://g.page/ or https://search.google.com/local/writereview…)', 400);
  }
  const { rows: [c] } = await db.query(
    'UPDATE cafes SET google_review_url = $2 WHERE id = $1 RETURNING slug, google_review_url',
    [req.cafeId, raw || null]);
  if (!c) return fail(res, 'Café not found', 404);
  await Promise.all([cache.del(`cafe:${c.slug}`), cache.del(`cafev3:${c.slug}`)]).catch(() => {});
  ok(res, { google_review_url: c.google_review_url });
});

// PATCH /cafes/menu-style { preset, layout, accent } — the look of the customer menu.
// Keep these lists in step with frontend/src/menuStyles/presets.js.
const MENU_PRESETS = ['classic', 'minimal', 'paper', 'noir', 'pastel', 'sage', 'terracotta'];
const MENU_LAYOUTS = ['list', 'grid', 'card'];
exports.updateMenuStyle = asyncHandler(async (req, res) => {
  // No layout = use the style's own (each style has a natural layout)
  const { preset = 'classic', layout = null, accent = null } = req.body || {};
  if (!MENU_PRESETS.includes(preset)) return fail(res, 'Unknown menu style', 400);
  if (layout !== null && layout !== '' && !MENU_LAYOUTS.includes(layout)) return fail(res, 'Unknown layout', 400);
  if (accent !== null && accent !== '' && !/^#[0-9a-f]{6}$/i.test(String(accent))) {
    return fail(res, 'Accent colour must look like #a1b2c3', 400);
  }
  const style = { preset, ...(layout ? { layout } : {}), ...(accent ? { accent: String(accent).toLowerCase() } : {}) };
  const { rows: [c] } = await db.query(
    'UPDATE cafes SET menu_style = $2::jsonb WHERE id = $1 RETURNING slug, menu_style',
    [req.cafeId, JSON.stringify(style)]);
  if (!c) return fail(res, 'Café not found', 404);
  await Promise.all([cache.del(`cafe:${c.slug}`), cache.del(`cafev3:${c.slug}`)]).catch(() => {});
  ok(res, { menu_style: c.menu_style });
});
