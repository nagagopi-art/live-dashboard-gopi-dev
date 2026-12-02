#!/usr/bin/env node

/**
 * One-off backfill: iot.feeder_slot_dispense_readings -> iot.feeder_readings_timewise_agg_sync
 *
 * Replays every historical 'S' (slot-dispense) frame through the same resolution
 * logic as upsertSlotFramesToTimewiseAggSync (interfaces/db/feeder-special-frames.js):
 * drfs.id (live_feed.daily_routine_feeder_slots) IS the device-reported slot_id, so
 * tenant_id/pond_name/mode are resolved by joining on it directly.
 *
 * For each batch, existing iot.feeder_readings_timewise_agg_sync rows for the
 * resolved slot_ids are deleted and replaced wholesale (delete-then-insert),
 * rather than merged via ON CONFLICT.
 *
 * Usage: node scripts/backfill-feeder-slot-readings-to-timewise-agg-sync.js
 */

import 'dotenv/config';
import { logger } from '../interfaces/logger.js';
import { pool } from '../interfaces/db/db_context.js';

const BATCH_SIZE = 5000;

// All raw rows in this id range, LEFT JOINed to their live-feed routine slot (if any).
// Unmatched rows (mode/tenant_id null) still count toward the pagination cursor but
// are not written -- same as the live rollup, which silently skips them.
const fetchBatch = async (lastId) => {
    const sql = `
        WITH batch AS (
            SELECT id, feeder_location_id, slot_id::integer AS slot_id,
                   slot_dispensed_feed, slot_start_time, slot_end_time
            FROM iot.feeder_slot_dispense_readings
            WHERE id > $1
              AND feeder_location_id IS NOT NULL
              AND slot_id ~ '^[0-9]+$'
            ORDER BY id
            LIMIT ${BATCH_SIZE}
        )
        SELECT
            b.id,
            b.feeder_location_id, b.slot_id, b.slot_dispensed_feed AS dispensed_feed,
            drfs.tenant_id, drfs.farm_id, drfs.pond_id, drfs.pond_name, drfs.zone_id, drfs.date,
            rtd.mode,
            CASE WHEN b.slot_start_time > 0 THEN to_timestamp(b.slot_start_time) END AS mode_start_time,
            CASE WHEN b.slot_end_time > 0 THEN to_timestamp(b.slot_end_time) END AS mode_end_time,
            drfs.start_time AS schedule_start_time,
            drfs.end_time   AS schedule_end_time
        FROM batch b
        LEFT JOIN live_feed.daily_routine_feeder_slots drfs ON drfs.id = b.slot_id
        LEFT JOIN live_feed.daily_routine_slots drs ON drfs.routine_slot_id = drs.id
        LEFT JOIN live_feed.routine_template_daily rtd ON drs.routine_template_daily_id = rtd.id
        ORDER BY b.id;
    `;
    const { rows } = await pool.query(sql, [lastId]);
    return rows;
};

// Keep the last occurrence per conflict key (tenant_id, pond_id, feeder_location_id,
// slot_id, date, mode, mode_start_time) -- mirrors feeder_readings_timewise_agg_sync's
// own unique constraint -- so the delete+insert never hits a duplicate key within a batch.
const dedupeByKey = (rows) => {
    const byKey = new Map();
    for (const r of rows) {
        const key = [r.tenant_id, r.pond_id, r.feeder_location_id, r.slot_id, r.date, r.mode, r.mode_start_time].join('|');
        byKey.set(key, r);
    }
    return [...byKey.values()];
};

// pg (node-postgres) has a buffer-writer bug with very large bind-parameter counts
// ("bind message has N parameter formats but 0 parameters") -- so the INSERT is sent
// in small chunks instead of one multi-thousand-parameter statement.
const INSERT_CHUNK_SIZE = 200;

const buildInsertChunk = (rowsChunk) => {
    const params = [];
    const values = rowsChunk.map(r => {
        params.push(
            r.tenant_id, r.farm_id, r.pond_id, r.pond_name, r.feeder_location_id, '',
            r.dispensed_feed ?? 0, r.dispensed_feed ?? 0, r.date, r.slot_id, r.mode, r.zone_id,
            r.mode_start_time, r.mode_end_time, r.schedule_start_time, r.schedule_end_time,
        );
        const i = params.length - 16;
        return `($${i + 1},$${i + 2},$${i + 3},$${i + 4},$${i + 5},$${i + 6},`
            + `$${i + 7}::double precision,$${i + 8}::double precision,$${i + 9},$${i + 10}::integer,$${i + 11},$${i + 12},`
            + `$${i + 13}::timestamptz,$${i + 14}::timestamptz,$${i + 15},$${i + 16})`;
    }).join(',');

    const sql = `
        INSERT INTO iot.feeder_readings_timewise_agg_sync (
            tenant_id, farm_id, pond_id, pond_name, feeder_location_id, feed_type,
            dispensed_feed, total_feed, date, slot_id, mode, zone_id,
            mode_start_time, mode_end_time, schedule_start_time, schedule_end_time
        ) VALUES ${values}
    `;
    return { sql, params };
};

const replaceBatch = async (matched) => {
    if (matched.length === 0) return 0;

    const slotIds = [...new Set(matched.map(r => r.slot_id))];

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query(
            `DELETE FROM iot.feeder_readings_timewise_agg_sync WHERE slot_id = ANY($1::integer[])`,
            [slotIds]
        );

        let insertedCount = 0;
        for (let i = 0; i < matched.length; i += INSERT_CHUNK_SIZE) {
            const { sql, params } = buildInsertChunk(matched.slice(i, i + INSERT_CHUNK_SIZE));
            const result = await client.query(sql, params);
            insertedCount += result.rowCount;
        }

        await client.query('COMMIT');
        return insertedCount;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
};

const main = async () => {
    let lastId = 0;
    let totalBatches = 0;
    let totalScanned = 0;
    let totalInserted = 0;

    console.log('Starting backfill: iot.feeder_slot_dispense_readings -> iot.feeder_readings_timewise_agg_sync');

    while (true) {
        const rows = await fetchBatch(lastId);
        if (rows.length === 0) break;

        lastId = rows[rows.length - 1].id;
        totalBatches += 1;
        totalScanned += rows.length;

        const matched = dedupeByKey(rows.filter(r => r.mode != null && r.tenant_id != null));
        const insertedCount = await replaceBatch(matched);
        totalInserted += insertedCount;

        console.log(
            `Batch ${totalBatches}: scanned ${rows.length} rows (up to id ${lastId}), `
            + `matched ${matched.length}, inserted ${insertedCount}. `
            + `Running totals -- scanned: ${totalScanned}, inserted: ${totalInserted}`
        );
    }

    console.log(
        `Done. Scanned ${totalScanned} rows across ${totalBatches} batches, `
        + `inserted ${totalInserted} into iot.feeder_readings_timewise_agg_sync.`
    );
};

process.on('uncaughtException', (error) => {
    console.error('Uncaught Exception:', error.message);
    logger.error(`backfill-feeder-slot-readings-to-timewise-agg-sync uncaught exception: ${error.message}`, { error: error.stack });
    process.exit(1);
});

process.on('unhandledRejection', (reason) => {
    console.error('Unhandled Rejection:', reason);
    logger.error(`backfill-feeder-slot-readings-to-timewise-agg-sync unhandled rejection: ${reason}`);
    process.exit(1);
});

// main()
//     .then(() => process.exit(0))
//     .catch((error) => {
//         console.error('Backfill failed:', error.message);
//         logger.error(`backfill-feeder-slot-readings-to-timewise-agg-sync failed: ${error.message}`, { error: error.stack });
//         process.exit(1);
//     });
