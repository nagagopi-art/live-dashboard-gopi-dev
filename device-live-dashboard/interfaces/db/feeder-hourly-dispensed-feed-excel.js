// Data access for the pond-wise hourly dispensed-feed Excel report
// (see api/feeder-hourly-dispensed-feed.js GET /excel and GET /excel-modewise).
//
// Grain: one value per feeder (or per operation_mode) per hour = how much was
// dispensed during that hour, in kg.
//
// Sourced entirely from iot.feeder_hourly_mode_feed (see
// interfaces/db/aggregation_functions/feeder_hourly_mode_feed.js and
// migrations/feeder_hourly_mode_feed.sql) -- a plain table upserted by
// runFeederHourlyModeFeedJob, not a continuous aggregate. Its total_esf is
// already an hourly, per-feeder, per-mode delta (session-scoped, with the
// frame_info IN (4,5) correction already applied and already kg), bucketed
// against the farm's own IANA timezone at write time -- so unlike the
// previous version of this file, no LAG()/counter-delta logic is needed here;
// these queries just group/sum the already-hourly rows.
//
// bucket/rangeStart/rangeEnd here are the same feeding-day-aligned UTC
// instants the caller (interfaces/reports/feeder-hourly-dispensed-feed-report.js)
// resolves from the farm's timezone/resetTime via Neo4j
// (getPondFeederHierarchyFromGraph) -- device/pond identity and hierarchy
// stay Neo4j-sourced; only the kg figures come from Postgres.
import { logger } from '../logger.js';
import { pool } from './db_context.js';

// Hourly dispensed feed per feeder for one pond over [rangeStart, rangeEnd).
// Summed across operation_mode, since the per-feeder report doesn't break
// down by mode.
//
// Deliberately unrounded: the caller sums these into hour and day totals and
// rounds only for display. Rounding here would let the per-cell error
// compound across many feeders x 24 hours.
export const getPondFeederHourlyDispensedFeedFromDB = async (pondId, rangeStart, rangeEnd) => {
    try {
        const sql = `
            SELECT
                feeder_location_id AS "feederLocationId",
                bucket,
                SUM(total_esf)::float8 AS "kg"
            FROM iot.feeder_hourly_mode_feed
            WHERE pond_id = $1
              AND bucket >= $2
              AND bucket <  $3
            GROUP BY feeder_location_id, bucket
            ORDER BY bucket, feeder_location_id
        `;
        const result = await pool.query(sql, [pondId, rangeStart, rangeEnd]);
        return result.rows;
    } catch (error) {
        logger.error(`getPondFeederHourlyDispensedFeedFromDB failed: ${error.message}`);
        throw error;
    }
};

// Same hourly dispensed-feed figures as above, but rolled up per
// operation_mode across the pond's feeders instead of per feeder -- backs the
// modewise variant of the workbook. Same total_esf source as the per-feeder
// query above, so both reports reconcile hour for hour; the only difference
// is how the columns are cut.
export const getPondModeHourlyDispensedFeedFromDB = async (pondId, rangeStart, rangeEnd) => {
    try {
        const sql = `
            SELECT
                bucket,
                COALESCE(NULLIF(operation_mode, ''), '--') AS "operationMode",
                SUM(total_esf)::float8 AS "kg"
            FROM iot.feeder_hourly_mode_feed
            WHERE pond_id = $1
              AND bucket >= $2
              AND bucket <  $3
            GROUP BY bucket, COALESCE(NULLIF(operation_mode, ''), '--')
            ORDER BY bucket, "operationMode"
        `;
        const result = await pool.query(sql, [pondId, rangeStart, rangeEnd]);
        return result.rows;
    } catch (error) {
        logger.error(`getPondModeHourlyDispensedFeedFromDB failed: ${error.message}`);
        throw error;
    }
};
