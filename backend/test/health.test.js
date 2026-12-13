// /health is liveness only (never wakes the database); /health/ready checks it.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });

test('/health does not touch the database', async () => {
  const r = await fetch(`${srv.base}/health`);
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.checks.db, 'skipped');
});

test('/health/ready checks the database and reports its latency', async () => {
  const r = await fetch(`${srv.base}/health/ready`);
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.status, 'ok');
  assert.equal(body.checks.db, 'ok');
  assert.equal(typeof body.checks.db_ms, 'number');
});
