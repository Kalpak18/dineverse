const db = require('../config/database');
const { ok, fail } = require('../utils/respond');
const asyncHandler = require('../utils/asyncHandler');
const { hasOrderToken } = require('../utils/orderToken');

// Review name shown publicly: first name + last initial ("Asha K.")
const publicName = (name) => {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'Guest';
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.` : parts[0];
};

// ─── Public: Customer submits a rating ────────────────────────
// Only the person who placed the order (its secret token, or their account)
// can review it, and only once it is paid — so every review is a real visit.
exports.submitRating = asyncHandler(async (req, res) => {
  const { slug, id: orderId } = req.params;
  const rating = parseInt(req.body?.rating, 10);
  const comment = String(req.body?.comment || '').trim().slice(0, 600);
  if (!(rating >= 1 && rating <= 5)) return fail(res, 'Rating must be between 1 and 5');

  const orderResult = await db.query(
    `SELECT o.id, o.cafe_id, o.customer_token, o.customer_account_id, o.customer_name, o.order_type
     FROM orders o
     JOIN cafes c ON o.cafe_id = c.id
     WHERE o.id = $1 AND c.slug = $2 AND o.status = 'paid'`,
    [orderId, slug]
  );
  const o = orderResult.rows[0];
  const own = o && ((o.customer_token && hasOrderToken(req, o.customer_token))
    || (req.customer && o.customer_account_id === req.customer.id));
  if (!own) return fail(res, 'Order not found or not yet paid', 404);

  const result = await db.query(
    `INSERT INTO order_ratings (order_id, cafe_id, rating, comment, customer_name, order_type)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (order_id) DO UPDATE SET rating = $3, comment = $4
     RETURNING id, rating, comment, created_at`,
    [orderId, o.cafe_id, rating, comment || null, publicName(o.customer_name), o.order_type]
  );
  require('../utils/cache').del(`cafev3:${slug}`).catch(() => {});
  ok(res, { rating: result.rows[0] }, 'Thank you for your feedback!', 201);
});

// ─── Public: GET /cafes/:slug/reviews?sort=recent|top|low&page= ──
// Summary (average, count, 1–5 breakdown) + reviews, newest first by default.
exports.getPublicReviews = asyncHandler(async (req, res) => {
  const { rows: [cafe] } = await db.query(
    'SELECT id, name, logo_url, cover_image_url, city FROM cafes WHERE slug = $1 AND is_active = true', [req.params.slug]);
  if (!cafe) return fail(res, 'Café not found', 404);
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = 20;
  const order = { top: 'rating DESC, created_at DESC', low: 'rating ASC, created_at DESC' }[req.query.sort]
    || 'created_at DESC';
  const withText = req.query.with_text === '1' ? "AND COALESCE(comment, '') <> ''" : '';
  const [summary, list] = await Promise.all([
    db.query(
      `SELECT ROUND(AVG(rating)::numeric, 1) AS average, COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE rating = 5)::int AS s5, COUNT(*) FILTER (WHERE rating = 4)::int AS s4,
              COUNT(*) FILTER (WHERE rating = 3)::int AS s3, COUNT(*) FILTER (WHERE rating = 2)::int AS s2,
              COUNT(*) FILTER (WHERE rating = 1)::int AS s1,
              COUNT(*) FILTER (WHERE COALESCE(comment, '') <> '')::int AS with_text
         FROM order_ratings WHERE cafe_id = $1 AND hidden = false`, [cafe.id]),
    db.query(
      `SELECT id, rating, comment, created_at, COALESCE(customer_name, 'Guest') AS name, order_type, reply, replied_at
         FROM order_ratings WHERE cafe_id = $1 AND hidden = false ${withText}
        ORDER BY ${order} LIMIT $2 OFFSET $3`, [cafe.id, limit, (page - 1) * limit]),
  ]);
  const sm = summary.rows[0];
  ok(res, {
    cafe: { name: cafe.name, logo_url: cafe.logo_url, cover_image_url: cafe.cover_image_url, city: cafe.city },
    summary: {
      average: sm.average != null ? parseFloat(sm.average) : null, total: sm.total, with_text: sm.with_text,
      breakdown: { 5: sm.s5, 4: sm.s4, 3: sm.s3, 2: sm.s2, 1: sm.s1 },
    },
    reviews: list.rows,
    page, has_more: list.rows.length === limit,
  });
});

// ─── Owner: POST /ratings/:id/reply { reply } ──────────────────
// The café answers a review publicly (once; can be edited, or cleared with '')
exports.replyToRating = asyncHandler(async (req, res) => {
  const reply = String(req.body?.reply || '').trim().slice(0, 600);
  const { rows: [r] } = await db.query(
    `UPDATE order_ratings SET reply = $3, replied_at = CASE WHEN $3::text IS NULL THEN NULL ELSE NOW() END
      WHERE id = $1 AND cafe_id = $2 RETURNING id, reply, replied_at`,
    [req.params.id, req.cafeId, reply || null]
  );
  if (!r) return fail(res, 'Review not found', 404);
  ok(res, { rating: r }, reply ? 'Reply posted' : 'Reply removed');
});

// ─── Owner: get all ratings for this café ────────────────────
exports.getRatings = asyncHandler(async (req, res) => {
  const { page = 1, limit = 30 } = req.query;
  const offset = (page - 1) * limit;

  const [countRes, ratingsRes, summaryRes] = await Promise.all([
    db.query('SELECT COUNT(*) FROM order_ratings WHERE cafe_id = $1', [req.cafeId]),
    db.query(
      `SELECT r.id, r.rating, r.comment, r.created_at, r.reply, r.replied_at,
              o.order_number,
              COALESCE(o.daily_order_number, o.order_number) AS daily_order_number,
              o.customer_name, o.table_number, o.order_type
       FROM order_ratings r
       JOIN orders o ON r.order_id = o.id
       WHERE r.cafe_id = $1
       ORDER BY r.created_at DESC
       LIMIT $2 OFFSET $3`,
      [req.cafeId, limit, offset]
    ),
    db.query(
      `SELECT
         ROUND(AVG(rating)::numeric, 1) AS average,
         COUNT(*) AS total,
         COUNT(*) FILTER (WHERE rating = 5) AS five_star,
         COUNT(*) FILTER (WHERE rating = 4) AS four_star,
         COUNT(*) FILTER (WHERE rating = 3) AS three_star,
         COUNT(*) FILTER (WHERE rating = 2) AS two_star,
         COUNT(*) FILTER (WHERE rating = 1) AS one_star
       FROM order_ratings WHERE cafe_id = $1`,
      [req.cafeId]
    ),
  ]);

  ok(res, {
    ratings: ratingsRes.rows,
    summary: summaryRes.rows[0],
    total: parseInt(countRes.rows[0].count),
    page: parseInt(page),
  });
});
