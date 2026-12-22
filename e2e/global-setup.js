// Fresh DB + migrations → API (Razorpay stubbed) → production build → static
// server with the Vercel headers. State for tests/teardown goes to .state.json.
const { spawn, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Pool } = require('pg');

const ROOT = path.join(__dirname, '..');
const BACKEND = path.join(ROOT, 'backend');
const FRONTEND = path.join(ROOT, 'frontend');
const STATE = path.join(__dirname, '.state.json');

async function waitFor(url, label, ms = 60_000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { if ((await fetch(url)).ok) return; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`${label} did not come up at ${url}`);
}

module.exports = async () => {
  const webPort = Number(process.env.E2E_WEB_PORT || 4610);
  const apiPort = Number(process.env.E2E_API_PORT || 4611);
  const apiOrigin = `http://localhost:${apiPort}`;
  const adminUrl = process.env.TEST_PG_URL || 'postgres://localhost/postgres';
  const dbName = 'dineverse_e2e';

  const admin = new Pool({ connectionString: adminUrl });
  await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${dbName}"`);
  await admin.end();
  const dbUrl = Object.assign(new URL(adminUrl), { pathname: `/${dbName}` }).toString();
  execFileSync('node', ['scripts/migrate.js'], { cwd: BACKEND, env: { ...process.env, DATABASE_URL: dbUrl }, stdio: 'ignore' });

  // DineVerse offers are paid from profit only. Give the test month some
  // income (one subscription, ₹50,000) so offers are on, like a live month.
  const seedDb = new Pool({ connectionString: dbUrl });
  const { rows: [payer] } = await seedDb.query(
    `INSERT INTO cafes (name, slug, email, password_hash, setup_completed, is_open)
     VALUES ('Subscriber', 'e2e-subscriber', 'subscriber@t.com', 'x', false, false) RETURNING id`);
  await seedDb.query(
    `INSERT INTO payments (cafe_id, razorpay_order_id, amount_paise, plan_type, status)
     VALUES ($1, 'order_e2e_income', 5000000, 'yearly', 'completed')`, [payer.id]);
  await seedDb.end();

  // E2E_SKIP_BUILD=1 reuses the last e2e build (only valid if nothing rebuilt frontend/dist since)
  if (process.env.E2E_SKIP_BUILD !== '1') {
    // Like production: the app calls the API on its own address (cookies live there)
    const env = { ...process.env, VITE_BACKEND_URL: apiOrigin, VITE_API_URL: `${apiOrigin}/api` };
    // Same steps as `npm run build`: the sitemaps are generated (and git-ignored),
    // so a fresh checkout (CI) has none until this runs. Reads the local test API.
    execFileSync('node', ['scripts/generate-sitemap.js'], { cwd: FRONTEND, stdio: 'ignore', env });
    execFileSync('npx', ['vite', 'build'], { cwd: FRONTEND, stdio: 'ignore', env });
  }

  const jwtSecret = crypto.randomBytes(32).toString('hex');
  const rzpLog = path.join(os.tmpdir(), `dineverse-e2e-rzp-${Date.now()}.log`);
  fs.writeFileSync(rzpLog, '');
  const apiLog = path.join(os.tmpdir(), `dineverse-e2e-api-${Date.now()}.log`);
  // A server left running by an earlier run would answer instead, with old
  // code and another database: stop rather than test the wrong thing
  const portBusy = await new Promise((resolve) => {
    const probe = require('net').createServer().once('error', () => resolve(true))
      .once('listening', () => probe.close(() => resolve(false))).listen(apiPort);
  });
  if (portBusy) throw new Error(`Port ${apiPort} is already in use (a test server left over from an earlier run?). Stop it, or set E2E_API_PORT.`);
  const vapid = require(path.join(BACKEND, 'node_modules', 'web-push')).generateVAPIDKeys();
  const api = spawn('node', ['-r', path.join(BACKEND, 'test', 'razorpayStub.js'), 'src/app.js'], {
    cwd: BACKEND,
    detached: true,
    stdio: ['ignore', fs.openSync(apiLog, 'w'), fs.openSync(apiLog, 'a')],
    env: {
      ...process.env,
      // Photo uploads: links are signed offline with made-up keys; tests answer for S3
      AWS_ACCESS_KEY_ID: 'e2e', AWS_SECRET_ACCESS_KEY: 'e2e', AWS_REGION: 'ap-south-1', S3_BUCKET_NAME: 'cafestation2026', S3_PUBLIC_URL: '',
      NODE_ENV: 'test',
      PORT: String(apiPort),
      DATABASE_URL: dbUrl,
      JWT_SECRET: jwtSecret,
      CLIENT_URL: [`http://localhost:${webPort}`, `http://business.localhost:${webPort}`, `http://rider.localhost:${webPort}`].join(','),
      RAZORPAY_KEY_ID: 'rzp_test_e2e',
      RAZORPAY_KEY_SECRET: 'rzp_e2e_secret',
      RAZORPAY_WEBHOOK_SECRET: 'rzp_e2e_webhook',
      RZP_LOG: rzpLog,
      REDIS_URL: '',
      // Phone alerts: made-up keys, so signing a phone up runs for real
      VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey,
      RESEND_API_KEY: '',
      // business.localhost / rider.localhost are separate "sites" to a browser
      // (business./rider./api.dine-verse.com are one) — see sessionCookies.js
      SESSION_COOKIE_SAMESITE: 'none',
    },
  });
  api.unref();
  const web = spawn('node', [path.join(__dirname, 'serve.js'), String(webPort), apiOrigin], { detached: true, stdio: 'ignore' });
  web.unref();

  await waitFor(`${apiOrigin}/health`, 'API');
  await waitFor(`http://localhost:${webPort}/`, 'web');

  fs.writeFileSync(STATE, JSON.stringify({
    pids: [api.pid, web.pid], adminUrl, dbName, dbUrl, apiOrigin, webOrigin: `http://localhost:${webPort}`,
    jwtSecret, rzpLog, apiLog, rzpSecret: 'rzp_e2e_secret', rzpWebhookSecret: 'rzp_e2e_webhook',
  }, null, 2));
};
