/**
 * move-hydrophone-readings-to-response-table.js
 *
 * Moves iot.hydrophone_readings rows (last --months months, for one device or
 * all devices) into
 * iot.hydrophone_response_readings (new table, added in
 * migrations/hydrophone_response_readings.sql): INSERT into the new table,
 * then DELETE the same range from the old table.
 *
 * Reads (getFixedPointsHydrophoneReadingsFromDB / getHydrophoneDataFromDB)
 * already query iot.hydrophone_response_readings, and workers/hydrophone.js
 * no longer writes to the old table. This script moves the remaining recent
 * history into the new table and reclaims the old table's space for that
 * window instead of leaving the data duplicated in both places.
 *
 * Runs one time-range chunk at a time (CHUNK_HOURS) rather than one
 * INSERT/DELETE spanning the whole MONTHS_BACK range — both tables are
 * Timescale hypertables and a single multi-month statement would hold a
 * long-running transaction/lock over a huge row range. Each chunk's INSERT
 * + DELETE run in one transaction, so a chunk is either fully moved or left
 * untouched — never partially moved.
 *
 * ON CONFLICT DO NOTHING on hydrophone_response_readings_unique (deviceid,
 * algo, frequency, timestamp) makes the INSERT idempotent: rows already
 * present in the new table (from dual-write, or a prior partial run) are
 * skipped. The DELETE still removes the full chunk range from the old
 * table regardless, since a row being skipped on insert means it was
 * already in the new table (dual-write covers every row written since
 * 0d96aba5) — so every row in the old table's chunk range is guaranteed to
 * exist in the new table by the time the DELETE runs.
 *
 * Connects through hydrophonePool (HYDROPHONE_PG_HOST), the DB that holds the
 * hydrophone readings.
 *
 * DESTRUCTIVE: deletes rows from iot.hydrophone_readings. Dry run by
 * default (reports row counts per chunk, writes nothing); pass --commit to
 * actually move data. The target must be named explicitly, either
 * --device=<id> or --all, so a missing flag can never mean "every device".
 *
 * Usage:
 *   node scripts/move-hydrophone-readings-to-response-table.js --device=E4:5F:01:56:2A:65            # dry run
 *   node scripts/move-hydrophone-readings-to-response-table.js --device=E4:5F:01:56:2A:65 --commit
 *   node scripts/move-hydrophone-readings-to-response-table.js --all --months=5                      # dry run
 *   node scripts/move-hydrophone-readings-to-response-table.js --all --months=5 --commit
 */

import 'dotenv/config';
import { hydrophonePool as pool } from '../interfaces/db/db_context.js';
import { logger } from '../interfaces/logger.js';

const getArg = (name) => {
    const arg = process.argv.find((a) => a.startsWith(`--${name}=`));
    return arg ? arg.slice(name.length + 3) : undefined;
};

const DEVICE_ID = getArg('device');
const ALL_DEVICES = process.argv.includes('--all');
const MONTHS_BACK = Number(getArg('months') ?? 2);

if (ALL_DEVICES === (DEVICE_ID !== undefined) || DEVICE_ID === '') {
    console.error('Specify exactly one target: --device=<deviceId> or --all');
    process.exit(1);
}
if (!Number.isInteger(MONTHS_BACK) || MONTHS_BACK <= 0) {
    console.error('--months must be a positive whole number');
    process.exit(1);
}

// Small on purpose: at this table's volume (multi-million rows/day), a 24h
// chunk means a single transaction doing a multi-million-row INSERT + DELETE
// -- big WAL burst, long-held locks, and a large batch of dead tuples for
// autovacuum to clean up afterward. 1h keeps each commit's INSERT+DELETE to
// roughly a couple hundred thousand rows.
const CHUNK_HOURS = 12;
// Pause between chunks so the move doesn't run flat-out against a
// production DB -- gives autovacuum/checkpointer/replication room to keep up.
const THROTTLE_MS = 500;
const COMMIT = process.argv.includes('--commit');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const HYDROPHONE_RESPONSE_READINGS_COLUMNS = [
    'deviceid', 'epoch', 'frequency', 'timestamp', 'reading',
    'createdat', 'location_id', 'algo', 'is_history',
];

// Shared by the count, INSERT and DELETE so all three always cover the same rows.
function chunkFilter(chunkStart, chunkEnd) {
    return DEVICE_ID
        ? { where: 'timestamp >= $1 AND timestamp < $2 AND deviceid = $3', params: [chunkStart, chunkEnd, DEVICE_ID] }
        : { where: 'timestamp >= $1 AND timestamp < $2', params: [chunkStart, chunkEnd] };
}

async function countChunk(chunkStart, chunkEnd) {
    const { where, params } = chunkFilter(chunkStart, chunkEnd);
    const { rows } = await pool.query(
        `SELECT count(*)::int AS n
         FROM iot.hydrophone_readings
         WHERE ${where}`,
        params
    );
    return rows[0].n;
}

async function moveChunk(client, chunkStart, chunkEnd) {
    const colList = HYDROPHONE_RESPONSE_READINGS_COLUMNS.join(', ');
    const { where, params } = chunkFilter(chunkStart, chunkEnd);

    await client.query('BEGIN');
    try {
        const insertResult = await client.query(`
            INSERT INTO iot.hydrophone_response_readings (${colList})
            SELECT ${colList}
            FROM iot.hydrophone_readings
            WHERE ${where}
            ON CONFLICT ON CONSTRAINT hydrophone_response_readings_unique DO NOTHING
        `, params);

        const deleteResult = await client.query(`
            DELETE FROM iot.hydrophone_readings
            WHERE ${where}
        `, params);

        await client.query('COMMIT');
        return { inserted: insertResult.rowCount, deleted: deleteResult.rowCount };
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    }
}

async function moveHydrophoneReadings() {
    const rangeEnd = new Date();
    const rangeStart = new Date(rangeEnd);
    rangeStart.setMonth(rangeStart.getMonth() - MONTHS_BACK);

    console.log('=== Hydrophone Readings Move ===');
    console.log(`  DB     : ${process.env.HYDROPHONE_PG_HOST}`);
    console.log(`  Device : ${DEVICE_ID ?? 'ALL'}`);
    console.log(`  Source : iot.hydrophone_readings`);
    console.log(`  Dest   : iot.hydrophone_response_readings`);
    console.log(`  Range  : ${rangeStart.toISOString()} -> ${rangeEnd.toISOString()}`);
    console.log(`  Chunk  : ${CHUNK_HOURS}h`);
    console.log(`  Mode   : ${COMMIT ? 'COMMIT (will insert + delete)' : 'DRY RUN (no writes)'}\n`);

    let chunkStart = rangeStart;
    let chunkNum = 0;
    let totalInserted = 0;
    let totalDeleted = 0;
    let totalSeen = 0;

    const client = COMMIT ? await pool.connect() : null;

    try {
        while (chunkStart < rangeEnd) {
            const chunkEnd = new Date(Math.min(
                chunkStart.getTime() + CHUNK_HOURS * 3600 * 1000,
                rangeEnd.getTime()
            ));
            chunkNum++;

            if (!COMMIT) {
                const n = await countChunk(chunkStart, chunkEnd);
                totalSeen += n;
                console.log(`  [chunk ${chunkNum}] ${chunkStart.toISOString()} -> ${chunkEnd.toISOString()}: ${n} rows would move (total ${totalSeen})`);
            } else {
                const { inserted, deleted } = await moveChunk(client, chunkStart, chunkEnd);
                totalInserted += inserted;
                totalDeleted += deleted;
                console.log(`  [chunk ${chunkNum}] ${chunkStart.toISOString()} -> ${chunkEnd.toISOString()}: ${inserted} inserted, ${deleted} deleted (total inserted ${totalInserted}, deleted ${totalDeleted})`);
                await sleep(THROTTLE_MS);
            }

            chunkStart = chunkEnd;
        }

        if (!COMMIT) {
            console.log(`\n--- DRY RUN, nothing written. ${totalSeen} rows would move. Re-run with --commit to apply. ---`);
        } else {
            console.log(`\n✅ Move complete. Total inserted: ${totalInserted}, total deleted: ${totalDeleted}`);
        }
    } catch (error) {
        logger.error(`Hydrophone readings move failed: ${error.message}`);
        console.error('\n❌ Move failed:', error);
        throw error;
    } finally {
        if (client) client.release();
    }
}

// moveHydrophoneReadings()
//     .then(() => pool.end())
//     .catch(() => pool.end().finally(() => process.exit(1)));
