#!/usr/bin/env node

/**
 * One-off backfill: iot.feeder_hour_dispense_readings -> iot.feeder_hourly_mode_feed
 *
 * AF_AX1_FDC ("carrier") feeders push their own hour-bucket mode breakdown in the
 * dispensed_feed_by_mode JSONB array of each 'H' frame (see
 * migrations/create_feeder_special_frame_readings_tables.sql). This replays every
 * historical 'H' frame through the same upsert the live path now does (see
 * upsertHourFramesToHourlyModeFeed in interfaces/db/feeder-special-frames.js), but
 * writes into the staging table iot.feeder_hourly_mode_feed (see
 * migrations/feeder_hourly_mode_feed_device_reported.sql) instead of the live
 * iot.feeder_hourly_mode_feed table. This lets the device-reported totals be compared
 * against the existing session-based rollup computed from iot.feeder_readings
 * (aggregateFeederHourlyModeFeedJob in workers/cron/sensor.js, now disabled from
 * workers/cron.js) before deciding whether to replay this backfill into the live table.
 *
 * Bucketing: the 'H' frame is sent right after the hour it reports on finishes, so
 * epoch_date (and its tz-local hour) lands roughly one hour AFTER the hour being
 * reported -- bucketing straight off epoch_date (e.g. via time_bucket) puts the data in
 * the wrong (next) hour. hour_of_day is a 1-24 count of hours completed since local
 * midnight (24 = the last hour of the day, 23:00-24:00) and is the authoritative source
 * for which hour the frame is about -- see BUCKET_EXPR below and the matching comment
 * on upsertHourFramesToHourlyModeFeed in interfaces/db/feeder-special-frames.js.
 *
 * feeder_location_id is a 21-char nanoid; unprovisioned devices report a 1-char
 * placeholder and are skipped. Rows with an empty dispensed_feed_by_mode (nothing
 * dispensed that hour) or without a valid 1-24 hour_of_day are skipped -- there's
 * nothing (or nothing reliably bucketable) to upsert.
 *
 * Both is_history=0 (live) and is_history=1 (buffered catch-up) frames are included:
 * ~20k hours only ever arrived as a buffered resend, so excluding is_history=1 would
 * leave real gaps. Duplicate resends of the same hour carry identical feed values, so
 * upserting both is idempotent.
 *
 * Defaults to a dry run: it only reports what would change (rows that would be newly
 * inserted vs. updated with a different total_esf vs. left unchanged) without writing
 * anything -- use this to preview the effect of pointing TARGET_TABLE at the live
 * iot.feeder_hourly_mode_feed table before actually replaying history into it. Pass
 * --commit to actually perform the writes.
 *
 * TARGET_TABLE defaults to the iot.feeder_hourly_mode_feed staging table
 * (see migrations/feeder_hourly_mode_feed_device_reported.sql); override with the
 * BACKFILL_TARGET_TABLE env var to point at a different table (e.g. the live table).
 *
 * Usage: node scripts/backfill-feeder-hour-dispense-to-hourly-mode-feed.js [--commit]
 */

import 'dotenv/config';
import { logger } from '../interfaces/logger.js';
import { pool } from '../interfaces/db/db_context.js';

const BATCH_SIZE = 5000;
const TARGET_TABLE = process.env.BACKFILL_TARGET_TABLE || 'iot.feeder_hourly_mode_feed';
const COMMIT = process.argv.includes('--commit');
const DRY_RUN = !COMMIT;

// hour_of_day is 1-24 (24 = the last hour of the day); anything else means the frame
// can't be reliably bucketed and is excluded same as an empty dispensed_feed_by_mode.
const HOUR_OF_DAY_FILTER = 'hour_of_day BETWEEN 1 AND 24';

// Bucket hour is hour_of_day - 1 (0-23). The bucket's calendar day is epoch_date's own
// tz-local day, unless epoch_date's tz-local hour has already rolled past midnight
// relative to that bucket hour (e.g. hour_of_day=24 but epoch_date lands at 00:xx,
// 01:xx, etc. the next day on a delayed/buffered send) -- in which case the bucket
// falls on the previous day. Mirrors upsertHourFramesToHourlyModeFeed in
// interfaces/db/feeder-special-frames.js so both paths agree on the same bucket.
const BUCKET_EXPR = `(
    CASE
        WHEN EXTRACT(HOUR FROM (epoch_date AT TIME ZONE tz))::int >= (hour_of_day - 1)
            THEN date_trunc('day', epoch_date AT TIME ZONE tz)
        ELSE date_trunc('day', epoch_date AT TIME ZONE tz) - interval '1 day'
    END + (hour_of_day - 1) * interval '1 hour'
) AT TIME ZONE tz`;

// Bounds the next batch's id range without pulling any row data to JS -- the upsert
// itself runs entirely server-side against that range.
const fetchBatchIdRange = async (lastId) => {
    const sql = `
        SELECT max(id) AS max_id, count(*) AS cnt
        FROM (
            SELECT id
            FROM iot.feeder_hour_dispense_readings
            WHERE id > $1
              AND length(feeder_location_id) = 21
              AND jsonb_array_length(dispensed_feed_by_mode) > 0
              AND ${HOUR_OF_DAY_FILTER}
            ORDER BY id
            LIMIT ${BATCH_SIZE}
        ) s;
    `;
    const { rows } = await pool.query(sql, [lastId]);
    return { maxId: rows[0].max_id, count: Number(rows[0].cnt) };
};

// DISTINCT ON collapses duplicate resends of the same (feeder_location_id, bucket,
// operation_mode) within one batch -- otherwise a single INSERT touching the same
// conflict key twice errors with "ON CONFLICT DO UPDATE command cannot affect row a
// second time". Values are identical for true duplicates, so which copy wins doesn't matter.
const upsertBatch = async (lastId, maxId) => {
    const sql = `
        WITH batch AS (
            SELECT feeder_location_id, pond_id, epoch_date, tz, hour_of_day, dispensed_feed_by_mode
            FROM iot.feeder_hour_dispense_readings
            WHERE id > $1 AND id <= $2
              AND length(feeder_location_id) = 21
              AND jsonb_array_length(dispensed_feed_by_mode) > 0
              AND ${HOUR_OF_DAY_FILTER}
        ),
        expanded AS (
            SELECT
                feeder_location_id,
                pond_id,
                ${BUCKET_EXPR} AS bucket,
                (elem->>'mode')::varchar AS operation_mode,
                (elem->>'feed')::numeric AS total_esf
            FROM batch
            CROSS JOIN LATERAL jsonb_array_elements(dispensed_feed_by_mode) elem
        ),
        deduped AS (
            SELECT DISTINCT ON (feeder_location_id, bucket, operation_mode)
                feeder_location_id, pond_id, bucket, operation_mode, total_esf
            FROM expanded
            ORDER BY feeder_location_id, bucket, operation_mode
        )
        INSERT INTO ${TARGET_TABLE} (feeder_location_id, pond_id, bucket, operation_mode, total_esf)
        SELECT feeder_location_id, pond_id, bucket, operation_mode, total_esf FROM deduped
        ON CONFLICT (feeder_location_id, bucket, operation_mode)
        DO UPDATE SET
            pond_id    = EXCLUDED.pond_id,
            total_esf  = EXCLUDED.total_esf,
            updated_at = now()
        RETURNING 1;
    `;
    const result = await pool.query(sql, [lastId, maxId]);
    return result.rowCount;
};

// Read-only mirror of upsertBatch's batch/expanded/deduped CTEs, but instead of writing,
// LEFT JOINs deduped against TARGET_TABLE's current rows to classify each key as a new
// insert, a value-changing update, or a no-op -- so --dry-run can report the effect of the
// real upsert without touching any data.
const dryRunBatch = async (lastId, maxId) => {
    const sql = `
        WITH batch AS (
            SELECT feeder_location_id, pond_id, epoch_date, tz, hour_of_day, dispensed_feed_by_mode
            FROM iot.feeder_hour_dispense_readings
            WHERE id > $1 AND id <= $2
              AND length(feeder_location_id) = 21
              AND jsonb_array_length(dispensed_feed_by_mode) > 0
              AND ${HOUR_OF_DAY_FILTER}
        ),
        expanded AS (
            SELECT
                feeder_location_id,
                pond_id,
                ${BUCKET_EXPR} AS bucket,
                (elem->>'mode')::varchar AS operation_mode,
                (elem->>'feed')::numeric AS total_esf
            FROM batch
            CROSS JOIN LATERAL jsonb_array_elements(dispensed_feed_by_mode) elem
        ),
        deduped AS (
            SELECT DISTINCT ON (feeder_location_id, bucket, operation_mode)
                feeder_location_id, pond_id, bucket, operation_mode, total_esf
            FROM expanded
            ORDER BY feeder_location_id, bucket, operation_mode
        )
        SELECT
            count(*) FILTER (WHERE existing.feeder_location_id IS NULL) AS would_insert,
            count(*) FILTER (WHERE existing.feeder_location_id IS NOT NULL
                              AND round(existing.total_esf, 2) <> round(deduped.total_esf, 2)) AS would_update,
            count(*) FILTER (WHERE existing.feeder_location_id IS NOT NULL
                              AND round(existing.total_esf, 2) = round(deduped.total_esf, 2)) AS unchanged
        FROM deduped
        LEFT JOIN ${TARGET_TABLE} existing
            ON existing.feeder_location_id = deduped.feeder_location_id
           AND existing.bucket = deduped.bucket
           AND existing.operation_mode = deduped.operation_mode;
    `;
    const { rows } = await pool.query(sql, [lastId, maxId]);
    return {
        wouldInsert: Number(rows[0].would_insert),
        wouldUpdate: Number(rows[0].would_update),
        unchanged: Number(rows[0].unchanged),
    };
};

const main = async () => {
    let lastId = 0;
    let totalBatches = 0;
    let totalScanned = 0;
    let totalUpserted = 0;
    let totalWouldInsert = 0;
    let totalWouldUpdate = 0;
    let totalUnchanged = 0;

    console.log(
        DRY_RUN
            ? `Starting DRY RUN backfill: iot.feeder_hour_dispense_readings -> ${TARGET_TABLE} (no writes; pass --commit to write)`
            : `Starting backfill (--commit): iot.feeder_hour_dispense_readings -> ${TARGET_TABLE}`
    );

    while (true) {
        const { maxId, count } = await fetchBatchIdRange(lastId);
        if (count === 0) break;

        totalBatches += 1;
        totalScanned += count;

        if (DRY_RUN) {
            const { wouldInsert, wouldUpdate, unchanged } = await dryRunBatch(lastId, maxId);
            totalWouldInsert += wouldInsert;
            totalWouldUpdate += wouldUpdate;
            totalUnchanged += unchanged;

            console.log(
                `Batch ${totalBatches}: scanned ${count} rows (id ${lastId + 1} -> ${maxId}), `
                + `would insert ${wouldInsert}, would update ${wouldUpdate}, unchanged ${unchanged}. `
                + `Running totals -- scanned: ${totalScanned}, would insert: ${totalWouldInsert}, `
                + `would update: ${totalWouldUpdate}, unchanged: ${totalUnchanged}`
            );
        } else {
            const upsertedCount = await upsertBatch(lastId, maxId);
            totalUpserted += upsertedCount;

            console.log(
                `Batch ${totalBatches}: scanned ${count} rows (id ${lastId + 1} -> ${maxId}), `
                + `upserted ${upsertedCount}. Running totals -- scanned: ${totalScanned}, upserted: ${totalUpserted}`
            );
        }

        lastId = maxId;
    }

    if (DRY_RUN) {
        console.log(
            `Dry run done. Scanned ${totalScanned} rows across ${totalBatches} batches against ${TARGET_TABLE} -- `
            + `would insert: ${totalWouldInsert}, would update: ${totalWouldUpdate}, unchanged: ${totalUnchanged}. `
            + `Nothing was written.`
        );
    } else {
        console.log(
            `Done. Scanned ${totalScanned} rows across ${totalBatches} batches, `
            + `upserted ${totalUpserted} into ${TARGET_TABLE}.`
        );
    }
};

process.on('uncaughtException', (error) => {
    console.error('Uncaught Exception:', error.message);
    logger.error(`backfill-feeder-hour-dispense-to-hourly-mode-feed uncaught exception: ${error.message}`, { error: error.stack });
    process.exit(1);
});

process.on('unhandledRejection', (reason) => {
    console.error('Unhandled Rejection:', reason);
    logger.error(`backfill-feeder-hour-dispense-to-hourly-mode-feed unhandled rejection: ${reason}`);
    process.exit(1);
});

// main()
//     .then(() => process.exit(0))
//     .catch((error) => {
//         console.error('Backfill failed:', error.message);
//         logger.error(`backfill-feeder-hour-dispense-to-hourly-mode-feed failed: ${error.message}`, { error: error.stack });
//         process.exit(1);
//     });
