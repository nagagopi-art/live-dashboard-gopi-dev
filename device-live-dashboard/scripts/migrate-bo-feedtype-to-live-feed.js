/**
 * migrate-bo-feedtype-to-live-feed.js
 *
 * Transfers data from bo.feed_type → live_feed.feed_type within the same
 * database, preserving the original id (PK).
 *
 * Column mapping:
 *   bo.feed_type.id          → live_feed.feed_type.id
 *   bo.feed_type.farm_id     → live_feed.feed_type.farm_id
 *   bo.feed_type."name"      → live_feed.feed_type.feed_name
 *   bo.feed_type.calibration → live_feed.feed_type.calibration
 *   bo.feed_type.created_at  → live_feed.feed_type.created_at
 *
 * Requires: PG_USER, PG_PASSWORD, PG_HOST, PG_PORT, PG_DATABASE in .env
 *
 * Usage (all farms):
 *   node scripts/migrate-bo-feedtype-to-live-feed.js
 *
 * Usage (one farm):
 *   FARM_ID=<farmId> node scripts/migrate-bo-feedtype-to-live-feed.js
 */

import 'dotenv/config';
import Pool from 'pg-pool';

const BATCH_SIZE = 500;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
async function fetchRows(client, query, params = []) {
    const { rows } = await client.query(query, params);
    return rows;
}

async function batchUpsert(client, rows, upsertFn, label) {
    if (!rows.length) {
        console.log(`  [${label}] No rows found — skipping.`);
        return 0;
    }
    let total = 0;
    for (let i = 0; i < rows.length; i += BATCH_SIZE) {
        const batch = rows.slice(i, i + BATCH_SIZE);
        await upsertFn(client, batch);
        total += batch.length;
        process.stdout.write(`\r  [${label}] ${total}/${rows.length} rows upserted...`);
    }
    console.log(`\r  [${label}] ✓ Done — ${rows.length} rows total.         `);
    return rows.length;
}

// ---------------------------------------------------------------------------
// Clear live_feed.feed_type and reset sequence to zero
// ---------------------------------------------------------------------------
async function clearTable(client) {
    await client.query(`SET session_replication_role = 'replica'`);
    await client.query(`TRUNCATE live_feed.feed_type RESTART IDENTITY`);
    await client.query(`SET session_replication_role = 'origin'`);
    console.log('  [clear] ✓ live_feed.feed_type truncated and sequence reset to 0.');
}

// ---------------------------------------------------------------------------
// bo.feed_type → live_feed.feed_type
// ---------------------------------------------------------------------------
async function migrateFeedType(client, farmId) {
    const selectQuery = farmId
        ? `SELECT id, farm_id, "name" AS feed_name, calibration, created_at
           FROM bo.feed_type
           WHERE farm_id = $1 AND farm_id IS NOT NULL
           ORDER BY id`
        : `SELECT id, farm_id, "name" AS feed_name, calibration, created_at
           FROM bo.feed_type
           WHERE farm_id IS NOT NULL
           ORDER BY id`;

    const rows = await fetchRows(client, selectQuery, farmId ? [farmId] : []);

    return batchUpsert(client, rows, async (c, batch) => {
        for (const r of batch) {
            await c.query(`
                INSERT INTO live_feed.feed_type
                    (id, farm_id, feed_name, calibration, created_at, updated_at)
                VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP)
                ON CONFLICT (id) DO UPDATE SET
                    farm_id     = EXCLUDED.farm_id,
                    feed_name   = EXCLUDED.feed_name,
                    calibration = EXCLUDED.calibration,
                    updated_at  = CURRENT_TIMESTAMP
            `, [r.id, r.farm_id, r.feed_name, r.calibration, r.created_at]);
        }
    }, 'feed_type');
}

// ---------------------------------------------------------------------------
// Reset id sequence so future INSERTs don't collide with migrated rows
// ---------------------------------------------------------------------------
async function resetSequence(client) {
    await client.query(`
        SELECT setval(
            pg_get_serial_sequence('live_feed.feed_type', 'id'),
            COALESCE((SELECT MAX(id) FROM live_feed.feed_type), 0)
        )
    `);
    console.log('  [sequence] ✓ live_feed.feed_type id sequence reset.');
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function run() {
    const FARM_ID = null;

    console.log('=== bo.feed_type → live_feed.feed_type migration ===');
    console.log(`FARM_ID : ${FARM_ID || '(all farms)'}`);
    console.log('');

    const pool = new Pool({
        user:     process.env.PG_USER,
        password: process.env.PG_PASSWORD,
        host:     process.env.PG_HOST,
        port:     parseInt(process.env.PG_PORT || '5432'),
        database: process.env.PG_DATABASE,
        ssl:      false,
    });

    const client = await pool.connect();

    try {
        console.log('Step 1/3: Clearing live_feed.feed_type...');
        // await clearTable(client);

        console.log('Step 2/3: Migrating bo.feed_type → live_feed.feed_type...');
        const count = await migrateFeedType(client, FARM_ID);

        if (count > 0) {
            console.log('Step 3/3: Resetting id sequence...');
            await resetSequence(client);
        } else {
            console.log('Step 3/3: No rows migrated — sequence reset skipped.');
        }

        console.log('\n✅ Migration completed successfully!');
    } finally {
        client.release();
        await pool.end();
    }
}

// run().catch(err => {
//     console.error('\n❌ Migration failed:', err.message);
//     console.error(err);
//     process.exit(1);
// });
