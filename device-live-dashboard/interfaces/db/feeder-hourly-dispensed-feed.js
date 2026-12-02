// Reads iot.feeder_hourly_mode_feed -- the single hourly, modewise dispensed-feed
// rollup table (see migrations/feeder_hourly_mode_feed.sql for the table definition
// and interfaces/db/aggregation_functions/feeder_hourly_mode_feed.js for the
// session-based query that upserts it) -- backing both the /feeder and /pond JSON
// endpoints in api/feeder-hourly-dispensed-feed.js. It carries pond_id alongside
// feeder_location_id, so pond-scoped queries can filter directly without joining
// back to a device/pond lookup table.
//
// total_esf is already derived from today_dispensed_feed (see
// runFeederHourlyModeFeedJob), which is already kg, so it's only rounded here,
// never divided.
import { logger } from '../logger.js';
import { pool } from './db_context.js';

// Feeder-level: one row per feeder_location_id/bucket/operation_mode for the
// pond. The caller (getFeederHourlyDispensedFeed in
// api/feeder-hourly-dispensed-feed.js) folds these into one row per
// feeder/bucket with a nested modes array.
export const getFeederHourlyDispensedFeedByPondFromDB = async (pondId, startDate, endDate) => {
    try {
        const sql = `
            SELECT
                feeder_location_id             AS "feederLocationId",
                pond_id                        AS "pondId",
                bucket,
                operation_mode                 AS "operationMode",
                ROUND(total_esf::numeric, 2)   AS "totalEsf"
            FROM iot.feeder_hourly_mode_feed
            WHERE pond_id = $1
              AND bucket >= $2
              AND bucket <= $3
            ORDER BY feeder_location_id, bucket, operation_mode
        `;
        const result = await pool.query(sql, [pondId, startDate, endDate]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Pond-level totals BY operation_mode, summed across the pond's feeders. The
// caller (getPondHourlyDispensedFeed) derives pond-wide totals per bucket by
// summing these mode rows, so a single query/table covers both the totals and
// the modewise breakdown.
export const getPondHourlyDispensedFeedByModeFromDB = async (pondId, startDate, endDate) => {
    try {
        const sql = `
            SELECT
                pond_id           AS "pondId",
                bucket,
                operation_mode    AS "operationMode",
                ROUND(SUM(total_esf)::numeric, 2) AS "totalEsf"
            FROM iot.feeder_hourly_mode_feed
            WHERE pond_id = $1
              AND bucket >= $2
              AND bucket <= $3
            GROUP BY pond_id, bucket, operation_mode
            ORDER BY bucket, operation_mode
        `;
        const result = await pool.query(sql, [pondId, startDate, endDate]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// One row per feeder/farm day/mode for the /v2 feed endpoints in api/feeder-sensor.js.
// A farm day D runs from D @ resetTime (minutes past local midnight) to (D+1) @ resetTime,
// so an hour bucket is labelled by its local start minus resetTime. Buckets are hourly, so
// a resetTime that isn't on the hour puts the straddling hour wholly in the day it starts in.
// Every operation_mode is kept, so the /v2 endpoints agree on a pond's total.
export const getDailyFeederModeFeedFromHourlyDB = async (pondIds, timezone, resetTime, startDate, endDate) => {
    try {
        if (!pondIds || pondIds.length === 0) return [];
        const sql = `
            SELECT
                pond_id            AS "pondId",
                feeder_location_id AS "feederLocationId",
                cast(((bucket AT TIME ZONE $2::text) - make_interval(mins => $3::int))::date AS varchar) AS "date",
                operation_mode     AS "mode",
                SUM(total_esf)     AS "totalDispensed"
            FROM iot.feeder_hourly_mode_feed
            WHERE pond_id = ANY($1::varchar[])
              AND bucket >= (($4::date + make_interval(mins => $3::int)) AT TIME ZONE $2::text)
              AND bucket <  ((($5::date + 1) + make_interval(mins => $3::int)) AT TIME ZONE $2::text)
            GROUP BY 1, 2, 3, 4
        `;
        const result = await pool.query(sql, [pondIds, timezone, Number(resetTime), startDate, endDate]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Farm-entered feed (upsertManualFeedToTimewiseAggSync, upsertTruckFeedToTimewiseAggSyncForArray)
// is only stored in the sync table, as rows with no feeder, and never reaches the hourly table.
export const getEnteredFeedFromSyncDB = async (farmId = "", pondId = "", startDate, endDate) => {
    try {
        const sql = `
            SELECT
                pond_id AS "pondId",
                pond_name AS "pondName",
                cast(date as varchar) AS "date",
                mode,
                SUM(dispensed_feed) AS "totalDispensed"
            FROM iot.feeder_readings_timewise_agg_sync
            WHERE (
                CASE
                    WHEN $1::text != '' THEN pond_id = $1::text
                    ELSE farm_id = $2::text
                END
            )
            AND date >= $3::date
            AND date <= $4::date
            AND mode IN ('manual', 'truckFeed')
            AND COALESCE(feeder_location_id, '') = ''
            GROUP BY pond_id, pond_name, date, mode
        `;
        const result = await pool.query(sql, [pondId, farmId, startDate, endDate]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
