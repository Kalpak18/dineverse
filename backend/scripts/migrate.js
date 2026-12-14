/**
 * Runs all SQL migration files in backend/migrations/ in numeric order.
 * Tracks applied migrations in a _migrations table so re-runs are safe.
 *
 * Bootstrap: if _migrations table is new AND tables from the schema already
 * exist, all previous migrations are stamped as applied without re-running.
 *
 * Usage:  node scripts/migrate.js
 */
require('dotenv').config();
const fs   = require('fs');
const path = require('path');
const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // DB_SSL=false for a Postgres on the same machine / private network
  // (the Oracle docker setup) — there is no TLS endpoint to talk to there.
  ssl: process.env.NODE_ENV === 'production' && process.env.DB_SSL !== 'false'
    ? { rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED !== 'false' }
    : false,
});

async function run() {
  const migrationsDir = path.join(__dirname, '../migrations');
  const files = fs.readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const client = await pool.connect();
  // Several backend copies start at once (docker replicas, PM2 cluster, a
  // rolling deploy). Without a lock they'd all apply the same migration and
  // race. The advisory lock makes them queue: the first one migrates, the
  // rest wait, then see every file already applied and skip.
  // Bounded wait (not pg_advisory_lock): behind a transaction-mode pooler
  // (Neon's "-pooler" URL) a session lock can leak onto a pooled connection,
  // and an unbounded wait would then block every future deploy.
  let locked = false;
  for (let i = 0; i < 60 && !locked; i++) {
    const { rows: [r] } = await client.query('SELECT pg_try_advisory_lock(727274001) AS ok');
    locked = r.ok;
    if (!locked) await new Promise((res) => setTimeout(res, 1000));
  }
  if (!locked) console.warn('  ! migration lock not acquired in 60 s — continuing without it');
  try {
    // Create tracking table if it doesn't exist
    const { rowCount } = await client.query(`
      CREATE TABLE IF NOT EXISTS _migrations (
        id        SERIAL PRIMARY KEY,
        filename  VARCHAR(255) UNIQUE NOT NULL,
        run_at    TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    // Bootstrap: if _migrations was just created AND the cafes table already
    // exists, stamp all migration files as applied (they were run manually before).
    const { rows: trackingRows } = await client.query('SELECT COUNT(*) AS c FROM _migrations');
    const isFirstRun = parseInt(trackingRows[0].c, 10) === 0;

    if (isFirstRun) {
      const { rows: cafesExists } = await client.query(`
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'cafes'
      `);
      if (cafesExists.length > 0) {
        console.log('Bootstrap: stamping all existing migrations as applied…');
        for (const file of files) {
          await client.query(
            'INSERT INTO _migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING',
            [file]
          );
          console.log(`  stamp  ${file}`);
        }
        console.log('\nBootstrap complete. Future migrations will run normally.');
        return;
      }
    }

    for (const file of files) {
      const { rows } = await client.query(
        'SELECT 1 FROM _migrations WHERE filename = $1', [file]
      );
      if (rows.length > 0) {
        console.log(`  skip   ${file} (already applied)`);
        continue;
      }

      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO _migrations (filename) VALUES ($1)', [file]);
        await client.query('COMMIT');
        console.log(`  ✓      ${file}`);
      } catch (err) {
        await client.query('ROLLBACK');
        console.error(`  ✗      ${file}: ${err.message}`);
        process.exit(1);
      }
    }
    console.log('\nAll migrations complete.');
  } finally {
    if (locked) await client.query('SELECT pg_advisory_unlock(727274001)').catch(() => {});
    client.release();
    await pool.end();
  }
}

run().catch((err) => {
  console.error('Migration runner failed:', err.message);
  process.exit(1);
});
