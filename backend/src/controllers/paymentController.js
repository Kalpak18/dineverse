const { razorpay, isConfigured: razorpayConfigured } = require('../services/razorpayClient');
const crypto = require('crypto');
const db = require('../config/database');
const logger = require('../utils/logger');
const { ok, fail } = require('../utils/respond');
const platformCharge = require('../services/platformCharge');
const asyncHandler = require('../utils/asyncHandler');
const cache = require('../utils/cache');
const { getSetting, onlineOrderPaymentsEnabled } = require('../utils/platformSettings');

// ─── Pricing config ───────────────────────────────────────────
// Basic (Essential): ₹499/mo | Premium (Kitchen Pro): ₹999/mo
// Longer commitments: 10% off at 2yr, 11% off at 3yr.
const PLANS = {
  // ── Basic (Essential) tier ───────────────────────────────────
  'basic_1month':  { label: 'Essential · 1 Month',   price_paise:  49900, months:  1, tier: 'basic' },
  'basic_3month':  { label: 'Essential · 3 Months',  price_paise: 149700, months:  3, tier: 'basic' },
  'basic_6month':  { label: 'Essential · 6 Months',  price_paise: 299400, months:  6, tier: 'basic' },
  'basic_1year':   { label: 'Essential · 1 Year',    price_paise: 598800, months: 12, tier: 'basic' },
  'basic_2year':   { label: 'Essential · 2 Years',   price_paise:1077840, months: 24, tier: 'basic' },
  'basic_3year':   { label: 'Essential · 3 Years',   price_paise:1596132, months: 36, tier: 'basic' },
  // ── Premium (Kitchen Pro) tier ──────────────────────────────
  'premium_1month':  { label: 'Kitchen Pro · 1 Month',   price_paise:  99900, months:  1, tier: 'premium' },
  'premium_3month':  { label: 'Kitchen Pro · 3 Months',  price_paise: 299700, months:  3, tier: 'premium' },
  'premium_6month':  { label: 'Kitchen Pro · 6 Months',  price_paise: 599400, months:  6, tier: 'premium' },
  'premium_1year':   { label: 'Kitchen Pro · 1 Year',    price_paise:1198800, months: 12, tier: 'premium' },
  'premium_2year':   { label: 'Kitchen Pro · 2 Years',   price_paise:2157840, months: 24, tier: 'premium' },
  'premium_3year':   { label: 'Kitchen Pro · 3 Years',   price_paise:3192132, months: 36, tier: 'premium' },
  // ── Legacy keys — old payment records still resolve correctly
  '1year':  { label: '1 Year Plan',  price_paise:  598800, months: 12, tier: 'basic' },
  '2year':  { label: '2 Year Plan',  price_paise: 1077840, months: 24, tier: 'basic' },
  '3year':  { label: '3 Year Plan',  price_paise: 1596132, months: 36, tier: 'basic' },
  yearly:   { label: '1 Year Plan',  price_paise:  598800, months: 12, tier: 'basic' },
};


// ─── GET /api/payments/plans ──────────────────────────────────
// Returns available plans + current subscription info
exports.getPlans = asyncHandler(async (req, res) => {
  const result = await db.query(
    'SELECT plan_type, plan_tier, plan_start_date, plan_expiry_date FROM cafes WHERE id = $1',
    [req.cafeId]
  );
  const cafe = result.rows[0];
  const now = new Date();
  const expiry = cafe.plan_expiry_date ? new Date(cafe.plan_expiry_date) : null;
  const isActive = expiry && expiry > now;
  const daysLeft = expiry ? Math.ceil((expiry - now) / (1000 * 60 * 60 * 24)) : 0;

  ok(res, {
    current: {
      plan_type: cafe.plan_type,
      plan_tier: cafe.plan_tier || null,
      plan_expiry_date: cafe.plan_expiry_date,
      is_active: isActive,
      days_left: isActive ? daysLeft : 0,
    },
    plans: Object.entries(PLANS).map(([key, p]) => ({
      key,
      label: p.label,
      price_paise: p.price_paise,
      price_rupees: p.price_paise / 100,
      months: p.months,
    })),
    razorpay_key_id: process.env.RAZORPAY_KEY_ID || process.env.RAZORPAY_TEST_KEY_ID,
  });
});

// ─── POST /api/payments/create-order ─────────────────────────
exports.createOrder = asyncHandler(async (req, res) => {
  const { plan_key = '1year' } = req.body;
  const plan = PLANS[plan_key];
  if (!plan) return fail(res, 'Invalid plan selected');

  // Fetch cafe for receipt
  const cafeRes = await db.query(
    'SELECT name, email FROM cafes WHERE id = $1',
    [req.cafeId]
  );
  const cafe = cafeRes.rows[0];

  // Cancel any stale pending orders for this café so they don't stack up
  await db.query(
    `UPDATE payments SET status = 'cancelled' WHERE cafe_id = $1 AND status = 'pending'`,
    [req.cafeId]
  );

  const rpOrder = await razorpay.orders.create({
    amount: plan.price_paise,
    currency: 'INR',
    receipt: `dv_${req.cafeId.slice(0, 8)}_${Date.now()}`,
    notes: {
      cafe_id: req.cafeId,
      cafe_name: cafe.name,
      plan: plan_key,
    },
  });

  // Persist new pending payment
  await db.query(
    `INSERT INTO payments (cafe_id, razorpay_order_id, amount_paise, plan_type, status)
     VALUES ($1, $2, $3, $4, 'pending')`,
    [req.cafeId, rpOrder.id, plan.price_paise, plan_key]
  );

  logger.info('Razorpay order created: %s for cafe %s', rpOrder.id, req.cafeId);
  ok(res, {
    order_id: rpOrder.id,
    amount: plan.price_paise,
    currency: 'INR',
    cafe_name: cafe.name,
    cafe_email: cafe.email,
    plan_label: plan.label,
    razorpay_key_id: process.env.RAZORPAY_KEY_ID || process.env.RAZORPAY_TEST_KEY_ID,
  });
});

// ─── POST /api/payments/verify ────────────────────────────────
exports.verifyPayment = asyncHandler(async (req, res) => {
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;

  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    return fail(res, 'Missing payment details');
  }

  const secret = process.env.RAZORPAY_KEY_SECRET || process.env.RAZORPAY_TEST_KEY_SECRET;
  if (!secret) return fail(res, 'Payment gateway not configured', 503);

  // Verify HMAC signature
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${razorpay_order_id}|${razorpay_payment_id}`)
    .digest('hex');

  if (expected !== razorpay_signature) {
    logger.warn('Invalid Razorpay signature for order %s', razorpay_order_id);
    return fail(res, 'Payment verification failed — invalid signature', 400);
  }

  // Fetch the pending payment
  const paymentRes = await db.query(
    'SELECT * FROM payments WHERE razorpay_order_id = $1 AND cafe_id = $2',
    [razorpay_order_id, req.cafeId]
  );
  if (paymentRes.rows.length === 0) return fail(res, 'Payment record not found', 404);

  const payment = paymentRes.rows[0];
  if (payment.status === 'completed') {
    return fail(res, 'Payment already processed', 409);
  }

  // Verify the actual amount charged matches what we expect — prevents ₹1 plan activation
  const rzpPayment = await razorpay.payments.fetch(razorpay_payment_id);
  if (parseInt(rzpPayment.amount, 10) !== payment.amount_paise) {
    logger.warn('Amount mismatch for order %s: expected %d paise, got %d', razorpay_order_id, payment.amount_paise, rzpPayment.amount);
    return fail(res, 'Payment amount mismatch', 400);
  }

  const plan = PLANS[payment.plan_type];
  const months = plan ? plan.months : 12;
  const tier   = plan?.tier || 'basic';

  // Calculate new expiry: extend from current expiry if still active, else from today
  const cafeRes = await db.query(
    'SELECT plan_expiry_date FROM cafes WHERE id = $1',
    [req.cafeId]
  );
  const currentExpiry = cafeRes.rows[0]?.plan_expiry_date;
  const base = (currentExpiry && new Date(currentExpiry) > new Date())
    ? new Date(currentExpiry)
    : new Date();

  base.setMonth(base.getMonth() + months);

  // Update payment + cafe plan in one transaction
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE payments SET
         razorpay_payment_id = $1,
         razorpay_signature  = $2,
         status              = 'completed'
       WHERE razorpay_order_id = $3`,
      [razorpay_payment_id, razorpay_signature, razorpay_order_id]
    );
    await client.query(
      `UPDATE cafes SET
         plan_type        = $1,
         plan_tier        = $2,
         plan_start_date  = NOW(),
         plan_expiry_date = $3
       WHERE id = $4`,
      [payment.plan_type, tier, base.toISOString(), req.cafeId]
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  logger.info('Payment verified & plan activated: %s → %s (%s), expires %s',
    req.cafeId, payment.plan_type, tier, base.toISOString());

  ok(res, {
    plan_type: payment.plan_type,
    plan_tier: tier,
    plan_expiry_date: base.toISOString(),
  }, 'Payment verified — subscription activated!');
});

// ─── POST /api/payments/webhook ──────────────────────────────
// Called by Razorpay servers — no auth middleware, raw body required.
// Verifies X-Razorpay-Signature and activates subscription on payment.captured.
exports.webhookHandler = asyncHandler(async (req, res) => {
  const signature = req.headers['x-razorpay-signature'];
  const secret    = process.env.RAZORPAY_WEBHOOK_SECRET;

  if (!secret) {
    logger.warn('RAZORPAY_WEBHOOK_SECRET not set — webhook ignored');
    return res.status(200).json({ ok: true }); // 200 so Razorpay doesn't retry
  }

  // req.body is a Buffer here (express.raw registered before express.json in app.js)
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body));

  const expected = crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest('hex');

  if (!signature || expected !== signature) {
    logger.warn('Razorpay webhook: invalid signature');
    return res.status(400).json({ success: false, message: 'Invalid signature' });
  }

  let event;
  try {
    event = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return res.status(400).json({ success: false, message: 'Invalid JSON payload' });
  }

  // Only act on successful payment capture
  if (event.event !== 'payment.captured') {
    return res.status(200).json({ ok: true, ignored: event.event });
  }

  const payment = event.payload?.payment?.entity;
  if (!payment) return res.status(200).json({ ok: true });

  const razorpay_order_id   = payment.order_id;
  const razorpay_payment_id = payment.id;
  const notes               = payment.notes || {};

  if (!razorpay_order_id) {
    logger.warn('Webhook payment.captured missing order_id');
    return res.status(200).json({ ok: true });
  }

  // ── Commission payment safety net ────────────────────────────
  // If the owner dismissed the Razorpay modal before calling /commission/verify
  // (or the verify API call failed due to network), the webhook auto-settles.
  if (notes.type === 'commission_payment') {
    let cafeId;
    try {
      // Trust only the server-created order's notes, never the payment's
      cafeId = await commissionOrderCafeId(razorpay_order_id);
      if (!cafeId) {
        logger.warn('Webhook: payment %s claims commission but order %s is not one', razorpay_payment_id, razorpay_order_id);
        return res.status(200).json({ ok: true, ignored: 'not_commission_order' });
      }
      const owedPaise = await commissionOwedPaise(cafeId);
      if (parseInt(payment.amount, 10) < owedPaise) {
        logger.warn('Webhook commission underpaid: cafe %s paid %s < owed %s', cafeId, payment.amount, owedPaise);
        return res.status(200).json({ ok: true, ignored: 'underpaid' });
      }
      // Idempotency: skip if this payment_id was already used to settle commission
      const already = await db.query(
        `SELECT 1 FROM orders
         WHERE cafe_id = $1 AND commission_payment_id = $2 LIMIT 1`,
        [cafeId, razorpay_payment_id]
      );
      if (already.rows.length > 0) {
        logger.info('Webhook commission already settled for payment %s — skipping', razorpay_payment_id);
        return res.status(200).json({ ok: true, already: true });
      }
      const updated = await db.query(
        `UPDATE orders
         SET commission_status       = 'collected',
             commission_collected_at = NOW(),
             commission_payment_id   = $2
         WHERE cafe_id = $1
           AND commission_status = 'cash_due'
           AND (status = 'paid' OR (status = 'cancelled' AND cancel_after_served))
         RETURNING id`,
        [cafeId, razorpay_payment_id]
      );
      await db.query(
        `UPDATE orders SET commission_collected_at = NOW() WHERE cafe_id = $1 AND status = 'paid'
            AND commission_status = 'auto_deducted' AND commission_collected_at IS NULL AND COALESCE(platform_discount_amount, 0) > 0`,
        [cafeId]);
      await platformCharge.settleDue(db, cafeId);
      logger.info('Webhook commission settled: cafe %s payment %s, %d orders',
        cafeId, razorpay_payment_id, updated.rows.length);
    } catch (err) {
      logger.error('Webhook commission settlement failed: cafe %s: %s', cafeId, err.message);
      return res.status(500).json({ success: false, message: 'DB error' });
    }
    return res.status(200).json({ ok: true });
  }

  // ── Food order safety net ────────────────────────────────────
  // If the customer's phone dropped off after paying, /pay/verify never ran.
  // Settle the order here with the same checks (idempotent: already paid → no-op).
  try {
    const food = await require('./orderController').settleFoodPayment({
      razorpayOrderId: razorpay_order_id, paymentId: razorpay_payment_id, io: req.io,
    });
    if (food.code !== 'not_found') {
      if (food.code === 'unavailable') return res.status(500).json({ success: false }); // Razorpay retries
      return res.status(200).json({ ok: true, food: food.code });
    }
  } catch (err) {
    logger.error('Webhook food settlement failed for %s: %s', razorpay_order_id, err.message);
    return res.status(500).json({ success: false });
  }

  // ── Subscription / legacy payment record ─────────────────────
  const paymentRes = await db.query(
    'SELECT * FROM payments WHERE razorpay_order_id = $1',
    [razorpay_order_id]
  );

  if (paymentRes.rows.length === 0) {
    logger.warn('Webhook: no payment record for order %s', razorpay_order_id);
    return res.status(200).json({ ok: true }); // 200 so Razorpay doesn't keep retrying
  }

  const record = paymentRes.rows[0];

  if (record.status === 'completed') {
    // Already processed (e.g. via verifyPayment after checkout) — idempotent
    return res.status(200).json({ ok: true, already: true });
  }

  const plan   = PLANS[record.plan_type];
  const months = plan ? plan.months : 12;
  const tier   = plan?.tier || 'basic';

  // Extend from current expiry if still active, else from today
  const cafeRes = await db.query(
    'SELECT plan_expiry_date FROM cafes WHERE id = $1',
    [record.cafe_id]
  );
  const currentExpiry = cafeRes.rows[0]?.plan_expiry_date;
  const base = (currentExpiry && new Date(currentExpiry) > new Date())
    ? new Date(currentExpiry)
    : new Date();
  base.setMonth(base.getMonth() + months);

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE payments SET
         razorpay_payment_id = $1,
         status              = 'completed'
       WHERE razorpay_order_id = $2`,
      [razorpay_payment_id, razorpay_order_id]
    );
    await client.query(
      `UPDATE cafes SET
         plan_type        = $1,
         plan_tier        = $2,
         plan_start_date  = NOW(),
         plan_expiry_date = $3
       WHERE id = $4`,
      [record.plan_type, tier, base.toISOString(), record.cafe_id]
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    logger.error('Webhook DB error for order %s: %s', razorpay_order_id, err.message);
    // Return 500 so Razorpay retries
    return res.status(500).json({ success: false, message: 'DB error' });
  } finally {
    client.release();
  }

  logger.info('Webhook activated subscription: cafe %s → %s, expires %s',
    record.cafe_id, record.plan_type, base.toISOString());

  res.status(200).json({ ok: true });
});

// ─── GET /api/payments/history ────────────────────────────────
exports.getHistory = asyncHandler(async (req, res) => {
  const result = await db.query(
    `SELECT id, razorpay_order_id, razorpay_payment_id,
            amount_paise, plan_type, status, created_at
     FROM payments WHERE cafe_id = $1 ORDER BY created_at DESC`,
    [req.cafeId]
  );
  ok(res, { payments: result.rows });
});

// ─── GET /api/payments/route/status ───────────────────────────
exports.getRouteStatus = asyncHandler(async (req, res) => {
  const result = await db.query(
    `SELECT razorpay_account_id, razorpay_account_status, razorpay_route_enabled
     FROM cafes WHERE id = $1`,
    [req.cafeId]
  );
  const cafe = result.rows[0];
  ok(res, {
    account_id:     cafe.razorpay_account_id || null,
    status:         cafe.razorpay_account_status || 'not_connected',
    route_enabled:  cafe.razorpay_route_enabled || false,
    // false = counter-only mode; the owner app hides payout onboarding
    available:      await onlineOrderPaymentsEnabled(),
  });
});

// ─── POST /api/payments/route/connect ─────────────────────────
// Creates a Razorpay linked account with minimal info.
// Razorpay then emails the café owner a hosted onboarding link where
// they enter their own bank details, PAN, and complete KYC directly
// on Razorpay's platform — we never see or store any sensitive data.
exports.connectRoute = asyncHandler(async (req, res) => {
  const {
    legal_business_name,
    business_type = 'proprietorship',
    contact_name,
  } = req.body;

  if (!legal_business_name || !contact_name) {
    return fail(res, 'legal_business_name and contact_name are required', 400);
  }
  if (!(await onlineOrderPaymentsEnabled())) {
    return fail(res, 'Online payments are not open yet — customers pay at the counter for now', 403);
  }

  const cafeRes = await db.query(
    `SELECT id, name, email, phone, address, city, state, pincode,
            razorpay_account_id
     FROM cafes WHERE id = $1`,
    [req.cafeId]
  );
  const cafe = cafeRes.rows[0];
  if (!cafe) return fail(res, 'Café not found', 404);

  if (cafe.razorpay_account_id) {
    return fail(res, 'A payout account is already registered for this café', 409);
  }

  const keyId     = process.env.RAZORPAY_KEY_ID || process.env.RAZORPAY_TEST_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET || process.env.RAZORPAY_TEST_KEY_SECRET;
  if (!keyId || !keySecret) return fail(res, 'Payment gateway not configured', 503);

  const phone = (cafe.phone || '9999999999').replace(/\D/g, '').slice(-10);

  // Create linked account — Razorpay emails the owner a hosted KYC link
  // so they fill in bank details, PAN, etc. directly on Razorpay's platform.
  let account;
  try {
    account = await razorpay.accounts.create({
      email:               cafe.email,
      type:                'route',
      legal_business_name,
      business_type,
      contact_name,
      phone:               { primary: phone },
      profile: {
        category:    'food_and_beverage',
        subcategory: 'restaurant',
        addresses: {
          registered: {
            street1:     cafe.address || '1 Main Street',
            city:        cafe.city    || 'Mumbai',
            state:       cafe.state   || 'Maharashtra',
            postal_code: String(cafe.pincode || '400001'),
            country:     'IN',
          },
        },
      },
    });
  } catch (err) {
    logger.error('Razorpay account create failed for cafe %s: %s', req.cafeId, err.message);
    return fail(res, err.error?.description || 'Failed to create payout account', 502);
  }

  await db.query(
    `UPDATE cafes
     SET razorpay_account_id = $1, razorpay_account_status = 'pending', razorpay_route_enabled = false
     WHERE id = $2`,
    [account.id, req.cafeId]
  );

  logger.info('Razorpay Route account created: %s for cafe %s', account.id, req.cafeId);
  ok(res, {
    account_id: account.id,
    status:     'pending',
  }, 'Payout account registered! Check your email to complete KYC on Razorpay.');
});

// ─── POST /api/payments/route/enable ──────────────────────────
// Manually enable Route for a café (called after KYC is confirmed).
// In production this should be triggered by a Razorpay webhook.
exports.enableRoute = asyncHandler(async (req, res) => {
  const { account_id } = req.body;

  // Verify the account belongs to this café
  const result = await db.query(
    'SELECT razorpay_account_id FROM cafes WHERE id = $1',
    [req.cafeId]
  );
  if (!result.rows[0]?.razorpay_account_id) {
    return fail(res, 'No Razorpay account connected', 400);
  }
  if (account_id && result.rows[0].razorpay_account_id !== account_id) {
    return fail(res, 'Account ID mismatch', 400);
  }

  const updated = await db.query(
    `UPDATE cafes SET razorpay_account_status = 'active', razorpay_route_enabled = true
     WHERE id = $1 RETURNING slug`,
    [req.cafeId]
  );
  // Bust the public café cache so razorpay_route_enabled is immediately visible
  if (updated.rows[0]?.slug) await cache.del(`cafev3:${updated.rows[0].slug}`);

  ok(res, { route_enabled: true }, 'Payout routing activated!');
});

// ─── GET /api/payments/commission ─────────────────────────────
// Returns the owner's net revenue view — GMV minus commission — broken down
// by payment method so the owner clearly sees what they actually receive.
//
// Online orders  → commission auto-deducted via Razorpay transfer at payment time.
//                  Owner's net was already deposited to their bank account.
// Cash/UPI/Card  → owner collected the full amount; commission is "cash_due"
//                  and must be remitted to DineVerse.
exports.getCommissionSummary = asyncHandler(async (req, res) => {
  const cafeId = req.cafeId; // each outlet has its own balance

  const [cafeRes, summaryRes, monthlyRes, recentRes] = await Promise.all([
    // Café commission rate
    db.query('SELECT commission_rate FROM cafes WHERE id = $1', [cafeId]),

    // All-time + this-month totals split by online vs cash
    db.query(
      `SELECT
        -- Totals (all time) — net_revenue adds platform_discount_amount back since DineVerse covers it
        COALESCE(SUM(final_amount), 0)                                              AS total_gmv,
        COALESCE(SUM(commission_amount), 0)                                         AS total_commission,
        COALESCE(SUM(final_amount - commission_amount + COALESCE(platform_discount_amount,0)), 0) AS total_net_revenue,
        COUNT(*)                                                                    AS total_paid_orders,

        -- This month
        COALESCE(SUM(final_amount)       FILTER (WHERE created_at >= DATE_TRUNC('month', NOW())), 0) AS month_gmv,
        COALESCE(SUM(commission_amount)  FILTER (WHERE created_at >= DATE_TRUNC('month', NOW())), 0) AS month_commission,
        COALESCE(SUM(final_amount - commission_amount + COALESCE(platform_discount_amount,0)) FILTER (WHERE created_at >= DATE_TRUNC('month', NOW())), 0) AS month_net_revenue,
        COUNT(*)               FILTER (WHERE created_at >= DATE_TRUNC('month', NOW()))               AS month_paid_orders,

        -- Online (auto-deducted) — money already in café's bank account
        COALESCE(SUM(final_amount - commission_amount) FILTER (WHERE commission_status = 'auto_deducted'), 0) AS online_net_received,
        COALESCE(SUM(commission_amount)                FILTER (WHERE commission_status = 'auto_deducted'), 0) AS online_commission_auto,
        -- Platform credit on online orders — DineVerse owes owner this amount on top of the Razorpay-split amount
        COALESCE(SUM(platform_discount_amount)         FILTER (WHERE commission_status = 'auto_deducted'), 0) AS online_platform_credit,

        -- Cash/UPI/Card — café holds full amount, commission is owed to DineVerse
        COALESCE(SUM(final_amount)       FILTER (WHERE commission_status = 'cash_due'), 0) AS cash_gmv_held,
        COALESCE(SUM(commission_amount)  FILTER (WHERE commission_status = 'cash_due'), 0) AS cash_commission_owed,
        -- the part of it from before this month (older fee rules included)
        COALESCE(SUM(commission_amount)  FILTER (WHERE commission_status = 'cash_due' AND created_at < DATE_TRUNC('month', NOW())), 0) AS cash_owed_earlier,
        COALESCE(SUM(final_amount - commission_amount) FILTER (WHERE commission_status = 'cash_due'), 0) AS cash_net_yours,

        -- Platform-funded discount credits (DineVerse absorbed these costs — net against cash owed)
        COALESCE(SUM(platform_discount_amount) FILTER (WHERE commission_status = 'cash_due'), 0) AS platform_discount_credit

       FROM orders
       WHERE cafe_id = $1 AND status = 'paid'`,
      [cafeId]
    ),

    // Monthly breakdown
    db.query(
      `SELECT DATE_TRUNC('month', created_at)                                  AS month,
              COUNT(*)                                                           AS paid_orders,
              COALESCE(SUM(final_amount), 0)                                    AS gmv,
              COALESCE(SUM(commission_amount), 0)                               AS commission,
              COALESCE(SUM(final_amount - commission_amount + COALESCE(platform_discount_amount,0)), 0) AS net_revenue,
              COALESCE(SUM(commission_amount) FILTER (WHERE commission_status = 'cash_due'), 0) AS cash_commission_owed,
              COALESCE(SUM(platform_discount_amount) FILTER (WHERE commission_status = 'cash_due'), 0) AS platform_discount_credit,
              COALESCE(SUM(commission_amount) FILTER (WHERE commission_status = 'auto_deducted'), 0) AS online_commission_deducted
       FROM orders
       WHERE cafe_id = $1 AND status = 'paid'
       GROUP BY DATE_TRUNC('month', created_at)
       ORDER BY month DESC LIMIT 12`,
      [cafeId]
    ),

    // Recent 20 paid orders
    db.query(
      `SELECT id, daily_order_number, order_type, payment_mode,
              final_amount, commission_amount,
              (final_amount - commission_amount) AS net_amount,
              commission_status, created_at
       FROM orders
       WHERE cafe_id = $1 AND status = 'paid'
       ORDER BY created_at DESC LIMIT 20`,
      [cafeId]
    ),
  ]);

  const rate           = parseFloat(cafeRes.rows[0]?.commission_rate ?? 2);
  const s              = summaryRes.rows[0];
  const cashGross      = parseFloat(s.cash_commission_owed);
  const cashCredit     = parseFloat(s.platform_discount_credit);
  const onlineCredit   = parseFloat(s.online_platform_credit);
  const totalCredit    = cashCredit + onlineCredit;
  // Net flow:
  //   cashGross - cashCredit   > 0 → owner remits this to DineVerse
  //   cashGross - cashCredit   < 0 → DineVerse owes owner the difference (covered by platform-funded discounts)
  //   plus any onlineCredit (DineVerse always owes for online platform offers, since Razorpay already split)
  // Platform charge (after the free months) for finished months
  const charge = await platformCharge.summary(db, cafeId);
  // The one balance both sides see (same maths as the admin screen)
  const bal = await require('../services/balance').balanceOf(db, cafeId);
  const netSettlement      = bal ? bal.net : cashGross - cashCredit - onlineCredit + charge.due;
  const { rows: history } = await db.query(
    `SELECT id, settled_at, net_amount::float AS net, method, payment_reference, notes, orders_count,
            cafe_proof_key, admin_proof_key
       FROM commission_settlements WHERE cafe_id = $1 ORDER BY settled_at DESC NULLS LAST LIMIT 36`, [cafeId]);
  const proofs = require('../services/paymentProofs');
  for (const h of history) {
    h.cafe_proof_url = await proofs.viewUrl(h.cafe_proof_key);
    h.admin_proof_url = await proofs.viewUrl(h.admin_proof_key);
    delete h.cafe_proof_key; delete h.admin_proof_key;
  }
  if (bal?.pending_claim?.proof_key) bal.pending_claim.proof_url = await proofs.viewUrl(bal.pending_claim.proof_key);
  const owedToDineverse    = Math.max(0, netSettlement);
  const dineVerseOwesOwner = Math.max(0, -netSettlement);

  const g = await require('../services/growth').settings();
  ok(res, {
    commission_rate: rate,
    // Current model: flat app fee on app delivery/takeaway; growth fee only on
    // bills where a DineVerse offer brought the customer
    fees: g.fees,
    growth_fee_pct: g.growth_fee_pct,
    platform_charge: charge,
    balance: bal,                 // { fees_held, rewards, charges, net, pending_claim, upi_id }
    history,                      // cleared balances, newest first
    // Signed balance: + you pay DineVerse, − DineVerse pays you
    net_balance: Math.round(netSettlement * 100) / 100,

    // ── All-time ──
    total_gmv:          parseFloat(s.total_gmv),
    total_commission:   parseFloat(s.total_commission),
    total_net_revenue:  parseFloat(s.total_net_revenue),
    total_paid_orders:  parseInt(s.total_paid_orders),

    // ── This month ──
    month_gmv:          parseFloat(s.month_gmv),
    month_commission:   parseFloat(s.month_commission),
    month_net_revenue:  parseFloat(s.month_net_revenue),
    month_paid_orders:  parseInt(s.month_paid_orders),

    // ── Online (already in your bank) ──
    online_net_received:      parseFloat(s.online_net_received),
    online_commission_auto:   parseFloat(s.online_commission_auto),
    online_platform_credit:   onlineCredit,         // DineVerse owes owner this for online platform-funded orders

    // ── Cash/UPI/Card (you hold full amount, commission owed to DineVerse) ──
    cash_gmv_held:             parseFloat(s.cash_gmv_held),
    cash_commission_owed:      owedToDineverse,        // net amount owner must remit (clamped at 0)
    cash_commission_gross:     cashGross,              // raw commission before any credit
    platform_discount_credit:  cashCredit,             // cash-stream platform-funded discount credit
    total_platform_credit:     totalCredit,            // cash + online combined
    dineverse_owes_owner:      dineVerseOwesOwner,     // > 0 when credit exceeds cash commission owed
    cash_net_yours:            parseFloat(s.cash_net_yours),
    cash_owed_earlier:         parseFloat(s.cash_owed_earlier),
    // Below this, nothing to pay now: it rolls into the month-end settlement
    small_settle_below:        100,
    // Customers paying online at all (off: everything is paid at the counter)
    online_orders:             await onlineOrderPaymentsEnabled(),

    // ── How to remit ──
    remit: {
      online:  razorpayConfigured(),                       // "Pay via Razorpay" button
      details: await getSetting('remittance', null),        // UPI / bank set by admin
    },

    // ── Monthly + recent ──
    monthly_breakdown: monthlyRes.rows.map((r) => ({
      month:                        r.month,
      paid_orders:                  parseInt(r.paid_orders),
      gmv:                          parseFloat(r.gmv),
      commission:                   parseFloat(r.commission),
      net_revenue:                  parseFloat(r.net_revenue),
      cash_commission_owed:         parseFloat(r.cash_commission_owed),
      platform_discount_credit:     parseFloat(r.platform_discount_credit || 0),
      online_commission_deducted:   parseFloat(r.online_commission_deducted),
    })),
    recent_orders: recentRes.rows.map((o) => ({
      ...o,
      final_amount:      parseFloat(o.final_amount),
      commission_amount: parseFloat(o.commission_amount),
      net_amount:        parseFloat(o.net_amount),
    })),
  });
});

// ─── POST /api/payments/commission/pay ────────────────────────
// Creates a Razorpay order for the café owner to pay their outstanding
// cash commission to DineVerse.
exports.createCommissionPayment = asyncHandler(async (req, res) => {
  const cafeId = req.cafeId; // each outlet has its own balance

  const amountOwed = (await commissionOwedPaise(cafeId)) / 100;
  if (amountOwed < 1) {
    return fail(res, 'Nothing to pay — your DineVerse balance is clear.', 400);
  }

  const amountPaise = Math.round(amountOwed * 100);

  const cafeRes = await db.query('SELECT name FROM cafes WHERE id = $1', [cafeId]);
  const cafeName = cafeRes.rows[0]?.name || 'Unknown Café';

  const order = await razorpay.orders.create({
    amount:   amountPaise,
    currency: 'INR',
    receipt:  `comm_${cafeId.slice(0, 8)}_${Date.now()}`,
    notes: {
      type:       'commission_payment',
      cafe_id:    cafeId,
      cafe_name:  cafeName,
      amount_inr: amountOwed.toFixed(2),
    },
  });

  ok(res, {
    orderId:     order.id,
    amount:      amountOwed,
    amountPaise,
    currency:    'INR',
    cafeName,
    keyId: process.env.RAZORPAY_KEY_ID || process.env.RAZORPAY_TEST_KEY_ID,
  });
});

// Amount (paise) a café currently owes in cash commission.
async function commissionOwedPaise(cafeId) {
  // Same balance both screens show (fees held + platform charge − rewards credited)
  const b = await require('../services/balance').balanceOf(db, cafeId);
  return Math.round(Math.max(0, b ? b.net : 0) * 100);
}

// The Razorpay *order* notes are set server-side in createCommissionPayment;
// payment notes come from the browser checkout and must not be trusted.
// Returns the café id the commission order was created for, or null.
async function commissionOrderCafeId(razorpayOrderId) {
  const rpOrder = await razorpay.orders.fetch(razorpayOrderId);
  return rpOrder?.notes?.type === 'commission_payment' && rpOrder.notes.cafe_id ? rpOrder.notes.cafe_id : null;
}

// ─── POST /api/payments/commission/verify ─────────────────────
// Verifies the HMAC signature from Razorpay and marks all pending
// cash_due orders for this café as collected.
exports.verifyCommissionPayment = asyncHandler(async (req, res) => {
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;
  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    return fail(res, 'Missing payment fields', 400);
  }

  const secret = process.env.RAZORPAY_KEY_SECRET || process.env.RAZORPAY_TEST_KEY_SECRET;
  const body   = `${razorpay_order_id}|${razorpay_payment_id}`;
  const expectedSig = crypto.createHmac('sha256', secret).update(body).digest('hex');

  const sigBuf = Buffer.from(razorpay_signature, 'hex');
  const expBuf = Buffer.from(expectedSig, 'hex');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return fail(res, 'Invalid payment signature', 400);
  }

  const cafeId = req.cafeId; // each outlet has its own balance

  // Verify the actual Razorpay payment amount matches what's owed.
  // Without this, a forged client could pay a token amount with a valid signature
  // and have all orders marked settled.
  let rzpPayment;
  try {
    rzpPayment = await razorpay.payments.fetch(razorpay_payment_id);
  } catch (err) {
    logger.error('Razorpay payments.fetch failed in verifyCommissionPayment', err);
    return fail(res, 'Could not verify payment with Razorpay. Please contact support.', 503);
  }
  if (rzpPayment.status !== 'captured' && rzpPayment.status !== 'authorized') {
    return fail(res, `Payment not captured (status: ${rzpPayment.status})`, 400);
  }
  // The payment must belong to a commission order created for THIS café —
  // otherwise a food payment (or another café's commission) could settle it.
  if (rzpPayment.order_id !== razorpay_order_id) {
    return fail(res, 'Invalid payment', 400);
  }
  let orderCafeId;
  try {
    orderCafeId = await commissionOrderCafeId(razorpay_order_id);
  } catch (err) {
    logger.error('Razorpay orders.fetch failed in verifyCommissionPayment: %s', err.message);
    return fail(res, 'Could not verify payment with Razorpay. Please contact support.', 503);
  }
  if (orderCafeId !== cafeId) {
    logger.warn('Commission verify: order %s is not a commission order for café %s', razorpay_order_id, cafeId);
    return fail(res, 'This payment is not a commission payment', 400);
  }
  // Re-compute owed amount and confirm the payment covers it (in paise)
  const owedPaise = await commissionOwedPaise(cafeId);
  if (parseInt(rzpPayment.amount, 10) < owedPaise) {
    return fail(res, 'Payment amount does not cover the commission balance', 400);
  }

  // Idempotency: if this payment_id already settled commission, return success without double-applying
  const already = await db.query(
    `SELECT 1 FROM orders WHERE cafe_id = $1 AND commission_payment_id = $2 LIMIT 1`,
    [cafeId, razorpay_payment_id]
  );
  if (already.rows.length > 0) {
    logger.info('Commission already settled for payment %s — idempotent return', razorpay_payment_id);
    return ok(res, { settled_orders: 0, payment_id: razorpay_payment_id }, 'Commission already recorded');
  }

  const updated = await db.query(
    `UPDATE orders
     SET commission_status        = 'collected',
         commission_collected_at  = NOW(),
         commission_payment_id    = $2
     WHERE cafe_id = $1
       AND commission_status = 'cash_due'
       AND (status = 'paid' OR (status = 'cancelled' AND cancel_after_served))
     RETURNING id`,
    [cafeId, razorpay_payment_id]
  );

  await db.query(
    `UPDATE orders SET commission_collected_at = NOW() WHERE cafe_id = $1 AND status = 'paid'
        AND commission_status = 'auto_deducted' AND commission_collected_at IS NULL AND COALESCE(platform_discount_amount, 0) > 0`,
    [cafeId]);
  await platformCharge.settleDue(db, cafeId);
  logger.info(
    'Commission payment verified for café %s: payment %s, %d orders settled',
    cafeId, razorpay_payment_id, updated.rows.length
  );

  ok(res, {
    settled_orders: updated.rows.length,
    payment_id:     razorpay_payment_id,
  }, 'Commission payment recorded — thank you!');
});

// ─── POST /api/payments/commission/proof-upload ───────────────
// Screenshot of the café's payment to DineVerse (optional)
exports.presignCommissionProof = asyncHandler(async (req, res) => {
  const cafeId = req.cafeId; // each outlet has its own balance
  const r = await require('../services/paymentProofs').presignUpload(cafeId, req.body.contentType, Number(req.body.size));
  if (r.error) return fail(res, r.error, r.status || 400);
  ok(res, r);
});

// ─── POST /api/payments/commission/notify ─────────────────────
// Owner paid the platform fee by UPI / bank transfer: tell the DineVerse
// team (as a support ticket) so they can confirm it and mark it collected.
exports.notifyCommissionPayment = asyncHandler(async (req, res) => {
  const cafeId = req.cafeId; // each outlet has its own balance
  const amount = parseFloat(req.body.amount);
  const reference = String(req.body.reference || '').trim().slice(0, 100);
  const method = ['upi', 'bank', 'cash', 'other'].includes(req.body.method) ? req.body.method : 'upi';
  if (!(amount > 0) || amount > 1e7) return fail(res, 'Enter the amount you paid');
  if (reference.length < 4) return fail(res, 'Enter the UPI / bank reference number (UTR)');

  const { rows: [cafe] } = await db.query('SELECT name, email FROM cafes WHERE id = $1', [cafeId]);
  const owed = (await commissionOwedPaise(cafeId)) / 100;
  // One open "I've paid" at a time: a new one replaces the old
  await db.query(`UPDATE balance_claims SET status = 'rejected', resolved_at = NOW() WHERE cafe_id = $1 AND status = 'pending'`, [cafeId]);
  const proofKey = req.body.proof_key || null;
  if (proofKey && !require('../services/paymentProofs').validKey(cafeId, proofKey)) return fail(res, 'Upload the screenshot again');
  const { rows: [claim] } = await db.query(
    `INSERT INTO balance_claims (cafe_id, amount, reference, method, proof_key) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [cafeId, amount.toFixed(2), reference, method, proofKey]);
  if (req.io) req.io.to('admin_room').emit('balance_claim', { ...claim, cafe_name: cafe.name });
  const { rows: [ticket] } = await db.query(
    `INSERT INTO support_tickets (cafe_id, cafe_name, cafe_email, subject, message)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, subject, status, created_at`,
    [cafeId, cafe.name, cafe.email,
     `Platform fee paid: ₹${amount.toFixed(2)} (${method.toUpperCase()})`,
     `${cafe.name} reports paying ₹${amount.toFixed(2)} by ${method.toUpperCase()}.\n` +
     `Reference / UTR: ${reference}\n` +
     `Outstanding when reported: ₹${owed.toFixed(2)}\n\n` +
     'Check the payment arrived, then use Admin → Revenue → Mark Collected with this reference.'],
  );
  if (req.io) req.io.to('admin_room').emit('new_ticket', ticket);
  logger.info('Commission payment reported: cafe %s ₹%s ref %s', cafeId, amount.toFixed(2), reference);
  ok(res, { ticket }, 'Thanks! We will confirm your payment shortly.', 201);
});
