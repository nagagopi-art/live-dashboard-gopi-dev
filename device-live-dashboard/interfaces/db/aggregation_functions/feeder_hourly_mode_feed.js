import { logger } from "../../logger.js";
import { pool } from "../db_context.js";

// Computes iot.feeder_hourly_mode_feed -- see migrations/feeder_hourly_mode_feed.sql for the
// table definition and the "2. iot.feeder_hourly_mode_feed" section of
// aggregations/feeder-hourly-dispensed-feed-view.sql for the full spec and why this can't be a
// timescaledb continuous aggregate (needs LAG/FIRST_VALUE window functions).
//
// Sessions are bucket-scoped: partitioning by (feeder_location_id, bucket) means the first
// packet of every hour bucket always starts a new session (LAG is NULL there), so a run of
// same-mode packets spanning an hour boundary is naturally split into one segment per hour,
// each priced from its own first/last packet in that hour -- rather than carrying a single
// session's first-packet frame_info/today_dispensed_feed across the boundary.
//
// Bucketing is timezone-aware: time_bucket(interval, ts, timezone) buckets against local
// wall-clock hours in that IANA zone rather than UTC. Plain UTC bucketing only happens to
// line up with local hours for whole-hour-offset farms (e.g. Asia/Riyadh, UTC+3); for
// fractional-offset zones like Asia/Kolkata (UTC+5:30) a UTC hour bucket straddles two local
// hours, so the timezone must be passed explicitly and the query run once per farm timezone
// (see aggregateFeederHourlyModeFeedJob in workers/cron/sensor.js, looping over
// utils.js's FARM_TIMEZONES) with that zone's farm_ids (iot.feeder_readings.farm_id, from
// getFarmsByTimezone in interfaces/db/device.js).
//
// startDate/endDate (optional): backfill window override. When omitted (the regular hourly
// cron call), the query defaults to its normal trailing-3-day recompute. Pass explicit
// timestamptz-parseable bounds to reprocess an arbitrary historical range instead -- see
// backfillFeederHourlyModeFeedJob in workers/cron/sensor.js, which chunks a multi-month
// backfill into per-day calls so each iot.feeder_readings scan stays bounded to the
// hypertable's day-sized chunks.
export const runFeederHourlyModeFeedJob = async (timezone, farmIds, startDate = null, endDate = null) => {
    try {
        const sql = `
            WITH ordered AS (
                SELECT
                    feeder_location_id,
                    pond_id,
                    epoch_date,
                    time_bucket('1 hour', epoch_date, $2)  AS bucket,
                    COALESCE(operation_mode, '')        AS operation_mode,
                    frame_info,
                    today_dispensed_feed,
                    dispensed_spin_feed
                FROM iot.feeder_readings
                WHERE feeder_location_id IS NOT NULL
                  AND farm_id = ANY($1::varchar[])
                  AND epoch_date >= COALESCE($3::timestamptz, now() - INTERVAL '3 days')
                  AND epoch_date <  COALESCE($4::timestamptz, time_bucket('1 hour', now(), $2))
            ),
            with_breaks AS (
                SELECT o.*,
                    CASE
                        WHEN LAG(operation_mode) OVER (
                                PARTITION BY feeder_location_id, bucket
                                ORDER BY epoch_date
                             ) IS DISTINCT FROM operation_mode
                        THEN 1 ELSE 0
                    END AS session_break
                FROM ordered o
            ),
            sessions AS (
                SELECT wb.*,
                    SUM(session_break) OVER (
                        PARTITION BY feeder_location_id, bucket
                        ORDER BY epoch_date
                    ) AS session_num
                FROM with_breaks wb
            ),
            with_first AS (
                SELECT s.*,
                    FIRST_VALUE(frame_info) OVER (
                        PARTITION BY feeder_location_id, bucket, session_num
                        ORDER BY epoch_date
                    ) AS first_frame_info,
                    FIRST_VALUE(dispensed_spin_feed) OVER (
                        PARTITION BY feeder_location_id, bucket, session_num
                        ORDER BY epoch_date
                    ) AS first_dispensed_spin_feed
                FROM sessions s
            ),
            session_totals AS (
                SELECT
                    feeder_location_id,
                    pond_id,
                    bucket,
                    operation_mode,
                    session_num,
                    COALESCE(MAX(today_dispensed_feed), 0) -
                    CASE
                        WHEN MIN(today_dispensed_feed) = 0 THEN
                            0
                        WHEN MAX(first_frame_info) IN (4, 5) THEN
                            MIN(today_dispensed_feed)
                            - ROUND((MAX(first_dispensed_spin_feed) / 1000.0)::numeric, 2)
                        ELSE
                            MIN(today_dispensed_feed)
                    END           AS session_esf
                FROM with_first
                GROUP BY feeder_location_id, pond_id, bucket, operation_mode, session_num
            )
            INSERT INTO iot.feeder_hourly_mode_feed
                (feeder_location_id, pond_id, bucket, operation_mode, total_esf)
            SELECT
                feeder_location_id,
                pond_id,
                bucket,
                operation_mode,
                SUM(session_esf)           AS total_esf
            FROM session_totals
            GROUP BY feeder_location_id, pond_id, bucket, operation_mode
            ON CONFLICT (feeder_location_id, bucket, operation_mode)
            DO UPDATE SET
                pond_id      = EXCLUDED.pond_id,
                total_esf    = EXCLUDED.total_esf,
                updated_at   = now();
        `;

        await pool.query(sql, [farmIds, timezone, startDate, endDate]);
        return true;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
