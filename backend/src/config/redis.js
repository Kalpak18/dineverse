// Redis configuration for:
//  1. Socket.io adapter (multi-instance room sharing)
//  2. Rate limiter store (shared counters across instances)
//
// If REDIS_URL is not set the app runs fine in single-instance mode
// (local dev, Phase 1 deployment). Set REDIS_URL in production to enable
// horizontal scaling.

const Redis = require('ioredis');
const { createAdapter } = require('@socket.io/redis-adapter');
const logger = require('../utils/logger');

// Upstash (rediss://) needs TLS; a Redis on the same server / private network
// doesn't speak it. TLS stays on by default; set REDIS_TLS=false to turn it off.
function redisTls() {
  return process.env.REDIS_TLS === 'false' ? {} : { tls: {} };
}

// Module-level references updated by createRedisAdapter so graceful shutdown can close them
const redisClients = { pub: null, sub: null };

// Attaches the Redis adapter to a Socket.io Server instance.
// Also stores clients in redisClients so app.js can close them on shutdown.
async function createRedisAdapter(io) {
  if (!process.env.REDIS_URL) return;

  const opts = {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    lazyConnect: true,
    ...redisTls(),
    // Reconnect forever. Giving up left copies unable to pass live order
    // updates to each other after any Redis outage longer than ~1.5 min.
    retryStrategy: (times) => Math.min(times * 300, 5000),
  };

  const pub = new Redis(process.env.REDIS_URL, opts);
  const sub = pub.duplicate();

  pub.on('error', (err) => logger.error('Redis pub error: %s', err.message));
  sub.on('error', (err) => logger.error('Redis sub error: %s', err.message));

  // Attach first, connect in the background. ioredis queues the adapter's
  // SUBSCRIBE until Redis answers and re-subscribes after every reconnect.
  // (Awaiting connect() here meant a copy that booted while Redis was briefly
  // down — e.g. right after a server reboot — used in-memory rooms for good,
  // and its customers silently stopped getting live order updates.)
  io.adapter(createAdapter(pub, sub));

  // Store for graceful shutdown + health checks
  redisClients.pub = pub;
  redisClients.sub = sub;

  pub.on('ready', () => logger.info('Socket.io Redis adapter connected'));
  pub.connect().catch(() => {}); // keeps retrying via retryStrategy
  sub.connect().catch(() => {});
}

module.exports = { createRedisAdapter, redisClients, redisTls };
