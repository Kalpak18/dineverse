require('dotenv').config();
const validateEnv = require('./utils/validateEnv');
validateEnv(); // crash early if config is incomplete

// Sentry MUST initialise before express is imported so its auto-instrumentation
// can hook into Express's route layer. No-op if SENTRY_DSN is not set.
const { initSentry, Sentry } = require('./config/sentry');
initSentry();

const express = require('express');
const jwt = require('jsonwebtoken');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const logger = require('./utils/logger');
const db = require('./config/database');
const { apiLimiter, healthLimiter } = require('./middleware/rateLimiter');
const { createRedisAdapter, redisClients } = require('./config/redis');

const compression = require('compression');
const hpp = require('hpp');
const { v4: uuidv4 } = require('uuid');

const sessionCookies = require('./middleware/sessionCookies');
const authRoutes = require('./routes/auth');
const cafeRoutes = require('./routes/cafe');
const menuRoutes = require('./routes/menu');
const orderRoutes = require('./routes/orders');
const uploadRoutes = require('./routes/uploads');
const staffRoutes = require('./routes/staff');
const expenseRoutes = require('./routes/expenses');
const analyticsRoutes = require('./routes/analytics');
const reportRoutes = require('./routes/reports');
const stockRoutes = require('./routes/stock');
const paymentRoutes = require('./routes/payments');
const supportRoutes = require('./routes/support');
const adminRoutes = require('./routes/admin');
const tableRoutes = require('./routes/tables');
const ratingRoutes = require('./routes/ratings');
const offerRoutes = require('./routes/offers');
const reservationRoutes = require('./routes/reservations');
const waitlistRoutes    = require('./routes/waitlist');
const customerRoutes    = require('./routes/customers');
const customerAuthRoutes = require('./routes/customerAuth');
const initReportScheduler = require('./services/reportScheduler');

const app = express();
app.disable('x-powered-by'); // helmet also strips it, but CORS rejections run before helmet
// REQUIRED for Render / Vercel / proxies
app.set('trust proxy', 1);
const server = http.createServer(app);

// ─── CORS ─────────────────────────────────────────────────────
// Supports comma-separated CLIENT_URL for multiple origins
// Allows localhost for development, Vercel for staging, and custom domains for production
const clientUrl = process.env.CLIENT_URL || 'http://localhost:5173,http://localhost:3000';
const allowedOrigins = [...new Set([
  ...clientUrl.split(',').map((o) => o.trim()).filter(Boolean),
  // The customer, business and rider apps (www / business. / rider.)
  ...require('./utils/appUrl').appOrigins(),
])];

// Vercel deployments of THIS project only — any stranger can deploy to
// *.vercel.app. Preview URLs look like dineverse-<hash>-<team>.vercel.app;
// set VERCEL_PREVIEW_SUFFIX (e.g. "-kalpak18s-projects.vercel.app") to allow them.
const vercelPreviewSuffix = process.env.VERCEL_PREVIEW_SUFFIX || '';
const isOwnVercelOrigin = (origin) =>
  origin === 'https://dineverse.vercel.app' ||
  (!!vercelPreviewSuffix && /^https:\/\/dineverse-[a-z0-9-]+\.vercel\.app$/.test(origin) && origin.endsWith(vercelPreviewSuffix));

const corsOptions = {
  origin: (origin, cb) => {
    // Allow requests with no origin (mobile apps, Postman, server-to-server)
    if (!origin) return cb(null, true);

    // Check if origin is in allowed list
    if (allowedOrigins.includes(origin)) return cb(null, true);

    // Allow this project's Vercel production + preview deployments
    if (isOwnVercelOrigin(origin)) return cb(null, true);

    // Block everything else
    cb(new Error(`CORS blocked for origin: ${origin}. Allowed origins: ${allowedOrigins.join(', ')}`));
  },
  credentials: true,
  // Browsers may reuse a permission check for 10 min instead of asking before
  // every request: one round trip to the server saved each time (~0.3 s in India)
  maxAge: 600,
};

app.use(cors(corsOptions));

// Security headers
app.use(helmet({
  contentSecurityPolicy: false,           // API serves JSON, not HTML — CSP irrelevant here
  crossOriginEmbedderPolicy: false,       // allow Razorpay/S3 cross-origin resources
  hsts: { maxAge: 31536000, includeSubDomains: true, preload: true },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
}));

// ─── Socket.io Setup ──────────────────────────────────────────
const io = new Server(server, {
   cors: {
    origin: (origin, cb) => {
      if (!origin) return cb(null, true);
      if (allowedOrigins.includes(origin)) return cb(null, true);
      if (isOwnVercelOrigin(origin)) return cb(null, true);
      cb(new Error(`Socket CORS blocked: ${origin}`));
    },
    methods: ['GET', 'POST'],
    credentials: true
  },
});

// Redis adapter: shares socket rooms across multiple backend instances.
// If REDIS_URL is not set (local dev / Phase 1), falls back to in-memory.
if (process.env.REDIS_URL) {
  createRedisAdapter(io).catch((err) =>
    logger.warn('Redis adapter failed — falling back to in-memory socket: %s', err.message)
  );
}

// Parse JWT from socket handshake (optional — unauthenticated sockets still connect)
io.use((socket, next) => {
  let token = socket.handshake.auth?.token;
  // Placeholder → the café login cookie sent with the handshake
  if (sessionCookies.isPlaceholder(token)) {
    token = sessionCookies.tokenFrom({ headers: socket.handshake.headers }, token, 'OWNER');
  }
  if (!token) return next();
  try {
    socket.user = jwt.verify(token, process.env.JWT_SECRET);
    next();
  } catch {
    // Invalid token — allow connection but socket.user stays undefined
    next();
  }
});

io.on('connection', (socket) => {
  logger.debug('Socket connected: %s', socket.id);

  // ack (optional): tells the screen it is now in the room, so it can refetch
  // anything that happened before the join took effect
  socket.on('join_cafe', (cafeId, ack) => {
    // The café room carries live orders with customer PII. Require an
    // OWNER/STAFF token for this exact café (or ADMIN) — anonymous sockets
    // and riders (whose tokens also carry cafeId) are refused.
    const u = socket.user;
    const allowed = u && (
      u.role === 'ADMIN' ||
      ((u.role === 'OWNER' || u.role === 'STAFF') && String(u.cafeId) === String(cafeId))
    );
    if (!allowed) {
      logger.debug('Socket %s denied cafe:%s', socket.id, cafeId);
      socket.emit('join_denied', { room: 'cafe' });
      if (typeof ack === 'function') ack({ ok: false });
      return;
    }
    socket.join(`cafe:${cafeId}`);
    logger.debug('Socket %s joined cafe:%s', socket.id, cafeId);
    if (typeof ack === 'function') ack({ ok: true });
  });

  // Customers join this room to receive live café status (open/closed) updates
  socket.on('join_menu', (slug) => {
    socket.join(`menu:${slug}`);
  });

  // Customer tracks their own waitlist position
  socket.on('track_waitlist', (entryId) => {
    socket.join(`waitlist:${entryId}`);
  });

  socket.on('leave_cafe', (cafeId) => {
    socket.leave(`cafe:${cafeId}`);
  });

  // ack (optional): the customer's page re-checks the order once it is in the
  // room, so a status change made during the join isn't missed
  socket.on('track_order', (orderId, ack) => {
    socket.join(`order:${orderId}`);
    if (typeof ack === 'function') ack({ ok: true });
  });

  socket.on('track_reservation', (reservationId) => {
    socket.join(`reservation:${reservationId}`);
  });

  // Only platform admins may join the admin notification room
  socket.on('join_admin', () => {
    if (socket.user?.role !== 'ADMIN') return;
    socket.join('admin_room');
    logger.debug('Socket %s joined admin_room', socket.id);
  });

  socket.on('disconnect', (reason) => {
    // Explicitly leave all rooms so Socket.io frees room-level memory immediately
    // rather than waiting for the GC cycle.
    for (const room of socket.rooms) {
      if (room !== socket.id) socket.leave(room);
    }
    logger.debug('Socket %s disconnected (%s)', socket.id, reason);
  });
});

// ─── Middleware ────────────────────────────────────────────────
// Gzip/Brotli — compress all JSON responses ≥ 1 KB (~60–70% size reduction)
app.use(compression({ threshold: 1024 }));

// Razorpay webhook needs the raw body buffer for HMAC verification.
// UrbanPiper webhook needs rawBody attached for HMAC verification (falls back to JSON stringify otherwise).
// Both must be registered BEFORE the global express.json() parser.
app.use('/api/payments/webhook', express.raw({ type: 'application/json' }));
app.use('/api/aggregator/urbanpiper/order', (req, res, next) => {
  express.raw({ type: '*/*' })(req, res, (err) => {
    if (err) return next(err);
    req.rawBody = req.body;
    next();
  });
});
app.use(express.json({ limit: '1mb' }));

// Stamp every request with a unique ID — appears in logs and response header
// so you can correlate a user-reported error with a specific log line
app.use((req, res, next) => {
  req.id = req.headers['x-request-id'] || uuidv4();
  res.setHeader('X-Request-ID', req.id);
  // Attach request id + auth context to the active Sentry scope so any
  // captured exception during this request carries those tags.
  if (process.env.SENTRY_DSN) {
    Sentry.getCurrentScope().setTag('request_id', req.id);
  }
  next();
});

// Prevent HTTP Parameter Pollution — e.g. ?id=1&id=2 would produce an array
// which can cause unexpected behavior in controllers expecting a string
app.use(hpp());

// HTTP request logging — emit as JSON in production so log search tools can
// filter by request_id / status / route directly. Skip 2xx/3xx noise.
if (process.env.NODE_ENV !== 'test') {
  morgan.token('id', (req) => req.id || '-');
  const isProd = process.env.NODE_ENV === 'production';
  const fmt = isProd
    ? (tokens, req, res) => JSON.stringify({
        type: 'http_access',
        timestamp: new Date().toISOString(),
        method: tokens.method(req, res),
        url: tokens.url(req, res),
        status: Number(tokens.status(req, res)),
        response_time_ms: Number(tokens['response-time'](req, res)),
        request_id: tokens.id(req, res),
      })
    : '[:date[clf]] :method :url :status :response-time ms (rid=:id)';
  app.use(morgan(fmt, {
    skip: (_req, res) => res.statusCode < 400, // only log errors in production
  }));
}

// Attach io to every request so controllers can emit events
app.use((req, _res, next) => {
  req.io = io;
  next();
});

// Global rate limiter (per-route overrides for auth are in routes/auth.js)
app.use('/api', apiLimiter);

// Logins as httpOnly cookies (see middleware/sessionCookies.js)
app.use('/api', sessionCookies.sessionCookies);
app.post('/api/session/adopt', sessionCookies.adopt);
app.post('/api/session/logout', sessionCookies.logout);

// ─── Routes ───────────────────────────────────────────────────
app.use('/api/auth', authRoutes);
app.use('/api/cafes', cafeRoutes);
app.use('/api/menu', menuRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/uploads', uploadRoutes);
app.use('/api/staff', staffRoutes);
app.use('/api/expenses', expenseRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/stock', stockRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/support', supportRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/tables', tableRoutes);
app.use('/api/ratings', ratingRoutes);
app.use('/api/offers', offerRoutes);
app.use('/api/reservations', reservationRoutes);
app.use('/api/waitlist',       waitlistRoutes);
app.use('/api/customers',      customerRoutes);
app.use('/api/customer-auth',  customerAuthRoutes);
app.use('/api/notifications',  require('./routes/notifications'));
app.use('/api/delivery',       require('./routes/delivery'));
app.use('/api/rider',          require('./routes/rider'));
app.use('/api/testimonials',   require('./routes/testimonials'));
app.use('/api/push',           require('./routes/push'));
app.use('/api/aggregator',     require('./routes/aggregator'));
app.use('/api/modifiers',      require('./routes/modifiers'));
app.use('/api/shifts',         require('./routes/shifts'));
app.use('/api/loyalty',        require('./routes/loyalty'));
app.use('/api/accessories',    require('./routes/accessories'));

// Root + health check — Render/load balancers + uptime monitors hit both
app.get('/', (_req, res) => res.json({ status: 'ok' }));
// /health is liveness only and never touches Postgres. Render polls it every
// ~30s; a DB query here keeps Neon's compute awake 24/7 and burns the quota.
// /health/ready adds the DB check — point external uptime monitors at it with
// a sparse interval. Error details go to logs, never the public response.
async function healthHandler(req, res) {
  const deep = req.path === '/health/ready';
  const start = Date.now();
  const checks = { db: deep ? 'ok' : 'skipped', redis: 'ok', migrations: 'ok' };
  let httpStatus = 200;

  // DB liveness — fast single-row query, should be <20ms on warm pool
  if (deep) {
    // A hung database must fail the check fast (monitors time out ~30 s),
    // not hang it — 5 s is far above a healthy query and covers a Neon wake-up
    const dbStart = Date.now();
    let timer;
    try {
      await Promise.race([
        db.query('SELECT 1'),
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('db health timeout (5s)')), 5000); }),
      ]);
      checks.db_ms = Date.now() - dbStart;
    } catch (err) {
      logger.error('health_db_failed', { error: err.message });
      checks.db = 'error';
      httpStatus = 503;
    } finally {
      clearTimeout(timer);
    }
  }

  // Redis liveness — ping pub client if adapter is active
  try {
    const { redisClients } = require('./config/redis');
    if (redisClients.pub) {
      // Never wait on a down Redis: the ping would sit in ioredis's offline
      // queue and hang the health check (→ the platform kills a healthy app).
      if (redisClients.pub.status !== 'ready') throw new Error(`redis ${redisClients.pub.status}`);
      let t;
      await Promise.race([
        redisClients.pub.ping(),
        new Promise((_, rej) => { t = setTimeout(() => rej(new Error('redis ping timeout (1s)')), 1000); }),
      ]).finally(() => clearTimeout(t));
    } else {
      checks.redis = 'not_configured';
    }
  } catch (err) {
    logger.warn('health_redis_failed', { error: err.message });
    checks.redis = 'error';
    // Redis failure degrades real-time but doesn't kill the app — warn only
  }

  // Migration status — set by scripts/startup.js. If migrations failed,
  // app still serves but /health reports degraded so monitors page on-call.
  const mig = global.__dineverse_migration_status;
  if (mig) {
    if (mig.state === 'failed') {
      checks.migrations = 'failed';
      httpStatus = 503;
    } else if (mig.state === 'running') {
      checks.migrations = 'running';
    } else {
      checks.migrations = mig.state;
    }
  } else {
    checks.migrations = 'not_tracked';
  }

  res.status(httpStatus).json({
    status: httpStatus === 200 ? 'ok' : 'degraded',
    uptime_s: Math.floor(process.uptime()),
    latency_ms: Date.now() - start,
    checks,
    timestamp: new Date().toISOString(),
  });
}
app.get('/health', healthLimiter, healthHandler);
app.get('/health/ready', healthLimiter, healthHandler);

// 404 handler for unknown API routes
app.use((_req, res) => res.status(404).json({ success: false, message: 'Route not found' }));

// Sentry's Express error handler — must be registered AFTER all routes
// but BEFORE our custom handler so it captures every unhandled error.
// In Sentry SDK v8 this is wired via setupExpressErrorHandler.
if (process.env.SENTRY_DSN) {
  Sentry.setupExpressErrorHandler(app);
}

// Global error handler — catches anything forwarded via next(err)
app.use((err, req, res, _next) => {
  // A malformed id in the address (e.g. /orders/abc) reaches Postgres as a
  // bad uuid / number: that is "not found", not a server fault
  if (err && (err.code === '22P02' || err.code === '22003') && !res.headersSent) {
    return res.status(404).json({ success: false, message: 'Not found', request_id: req.id });
  }
  logger.error('Unhandled error [%s]: %s', req.id || '-', err.stack || err.message);
  const status = err.status || err.statusCode || 500;
  // Don't leak internal error messages to clients for 5xx
  const message = status < 500 ? err.message : 'Internal server error';
  res.status(status).json({ success: false, message, request_id: req.id });
});

// ─── Start Server ─────────────────────────────────────────────
const PORT = process.env.PORT || 5000;

// Start listening immediately so Render's health check passes fast.
// DB is verified async after bind — requests that need the DB will
// naturally fail with a 503 during the brief warm-up window.
server.listen(PORT, () => {
  logger.info('DineVerse backend running on port %d [%s]', PORT, process.env.NODE_ENV || 'development');

  // Verify DB reachability after server is already accepting connections
  db.query('SELECT 1')
    .then(() => {
      logger.info('Database connected successfully');
      // In PM2 cluster mode NODE_APP_INSTANCE is set per worker (0, 1, 2…).
      // Only the first worker (index 0) runs scheduled jobs — prevents N cron duplicates.
      const instanceId = parseInt(process.env.NODE_APP_INSTANCE ?? '0', 10);
      if (process.env.INSTANCE_ROLE !== 'worker' && instanceId === 0) {
        initReportScheduler();
        // Takeaway orders whose advance never came: cancel, stock back
        const { expireUnpaidAdvances } = require('./controllers/orderController');
        setInterval(() => expireUnpaidAdvances(io).catch((e) => logger.warn('advance expiry failed: %s', e.message)),
          parseInt(process.env.ADVANCE_SWEEP_MS, 10) || 2 * 60 * 1000).unref();
        // DineVerse deliveries no rider has taken yet: alert the café
        const { alertUntaken } = require('./services/dvDelivery');
        setInterval(() => alertUntaken(io).catch((e) => logger.warn('dv rider alert failed: %s', e.message)),
          parseInt(process.env.DV_SWEEP_MS, 10) || 60 * 1000).unref();
      }
    })
    .catch((err) => {
      logger.error('Database connection failed: %s', err.message);
      // Don't exit — Neon reconnects on next query; log and keep serving
    });
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    logger.error('Port %d is already in use. Kill the existing process and restart.', PORT);
    process.exit(1);
  } else {
    throw err;
  }
});

// ─── Graceful Shutdown ────────────────────────────────────────
const gracefulShutdown = (signal) => {
  logger.info('%s received — shutting down gracefully', signal);
  // Drop realtime connections now: open WebSockets kept server.close() waiting
  // (up to the 30 s timeout) while KDS screens stayed attached to this dying
  // instance during a deploy and missed new orders. A transport close makes
  // clients reconnect at once — to the new instance — and refetch.
  // (Not io.disconnectSockets(): a server-initiated disconnect stops clients
  // from auto-reconnecting.)
  io.engine.close();
  server.closeIdleConnections?.();
  server.close(async () => {
    try {
      await db.pool.end();

     // Close Redis connections if exist
     if (redisClients.pub) await redisClients.pub.quit();
     if (redisClients.sub) await redisClients.sub.quit();
      logger.info('Database pool closed. Goodbye.');
    } catch (e) {
      logger.error('Error closing DB pool: %s', e.message);
    }
    process.exit(0);
  });
  // Force-kill if shutdown takes more than 30 s
  setTimeout(() => {
    logger.error('Forced shutdown after timeout');
    process.exit(1);
  }, 30000).unref();
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT',  () => gracefulShutdown('SIGINT'));

// ─── Safety nets ──────────────────────────────────────────────
process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled Promise Rejection: %s', reason?.stack || reason);
  process.exit(1);
});

process.on('uncaughtException', (err) => {
  logger.error('Uncaught Exception: %s', err.stack || err.message);
  process.exit(1);
});

module.exports = { app, server, io };
