import { pool } from '../db_context.js';

export const getHourlyAerationStatsByPondIdsFromDB = async (pondIds, date, tz = 'UTC') => {
    try {
        const sql = `
        WITH aeration AS (
            SELECT
                pond_id,
                hr,
                ROUND(SUM(hp)::numeric, 2)                          AS hp,
                ROUND(LEAST(AVG(uptime) / 3600.0 * 100, 100)::numeric, 2) AS uptime_pct,
                -- Average concurrent aerators running during the hour: total aerator-seconds
                -- divided by the hour. Fractional by nature (2.5 = two full + one half hour).
                ROUND((SUM(uptime) / 3600.0)::numeric, 2)           AS aerators_on,
                COUNT(DISTINCT location_id)::int                    AS aerators_total
            FROM iot.aerator_hourly_aggregations
            WHERE pond_id = ANY($1::varchar[])
              AND date = $2::date
            GROUP BY pond_id, hr
        ),
        do_stats AS (
            SELECT
                pond_id,
                EXTRACT(HOUR FROM epoch_date AT TIME ZONE $3)::int   AS hr,
                ROUND(MAX("do")::numeric, 2)                         AS max_do,
                ROUND(MIN("do")::numeric, 2)                         AS min_do
            FROM iot."do"
            WHERE pond_id = ANY($1::varchar[])
              AND epoch_date >= ($2::date)::timestamptz AT TIME ZONE $3
              AND epoch_date <  ($2::date + interval '1 day')::timestamptz AT TIME ZONE $3
            GROUP BY pond_id, EXTRACT(HOUR FROM epoch_date AT TIME ZONE $3)::int
        )
        SELECT
            a.pond_id    AS "pondId",
            a.hr,
            a.hp,
            a.uptime_pct     AS uptime,
            a.aerators_on    AS "aeratorsOn",
            a.aerators_total AS "aeratorsTotal",
            d.max_do         AS "maxDO",
            d.min_do         AS "minDO"
        FROM aeration a
        LEFT JOIN do_stats d ON a.pond_id = d.pond_id AND a.hr = d.hr
        ORDER BY a.hr, a.pond_id
        `;
        return await pool.query(sql, [pondIds, date, tz]);
    } catch (error) {
        throw error;
    }
}
export const getHourlyAerationStatsByAeratorForPondFromDB = async (pondId, date, hr) => {
    try {
        const sql = `
        SELECT
            location_id AS "locationId",
            ROUND(SUM(hp)::numeric, 2) AS hp,
            LEAST(ROUND((SUM(uptime) / 3600.0 * 100)::numeric, 2), 100) AS uptime_pct,
            ROUND(SUM(uptime)::numeric, 2) AS uptime_seconds
        FROM iot.aerator_hourly_aggregations
        WHERE pond_id = $1::varchar
          AND date = $2::date
          AND hr = $3::int
        GROUP BY location_id
        `;
        return await pool.query(sql, [pondId, date, hr]);
    } catch (error) {
        throw error;
    }
}

// Actual ON runs per aerator for one pond over one local day, for the day-sheet
// "whole day / actual running duration per aerator" timeline.
//
// iot.aerator rows are PERIODIC SAMPLES, not on/off edge events -- so a run is not
// derivable from state transitions alone. Every uptime query in the repo (see
// getAeratorHourlyUptimeFromDB and siblings in interfaces/db/starter.js) attributes
// each sample's state BACKWARD over the gap to the previous sample and discards gaps
// >= 3600s as stale (device was offline, so its state in between is unknown). This
// query does the same, so summed run durations agree with uptime_seconds from
// iot.aerator_hourly_aggregations.
//
// Faulted samples are excluded by the same predicate the aggregations use
// (state AND NOT fault), so a faulted stretch appears as a GAP between runs rather
// than as a run. Segment boundaries land on sample timestamps, so they are precise
// to the device's reporting interval, not to the second.
//
// Expect summed run durations to sit a few hundred seconds ABOVE the same day's
// SUM(uptime) from iot.aerator_hourly_aggregations (measured ~0.7% on a 21-hour day).
// That is expected, not a defect: the hourly aggregation clamps each hour with
// LEAST(..., 3600), whereas this whole-day window has no per-hour ceiling. Use the
// aggregations for headline uptime figures and these segments for the timeline shape,
// and do not "reconcile" the two by clamping here.
// SUPERSEDED by iot.aerator_sessions_bucket (see
// aggregations/aerator-sessions-bucket-view.sql). /stats/daySheetSegments now reads
// that pre-computed table via getAeratorSessionsBucketByPondFromDB.
//
// Kept as a reference implementation and a fallback: it derives ON runs straight
// from raw packets, so it needs no migration and no cron. Note the two disagree by
// design -- this one treats a faulted aerator as NOT running (state AND no fault),
// while the bucket table tracks the switch only and reports faulted time
// separately. Do not reintroduce this as the day-sheet source without accounting
// for that difference.
export const getAeratorSegmentsByPondIdFromDB = async (pondId, date, tz = 'UTC') => {
    try {
        const sql = `
        WITH samples AS (
            SELECT
                location_id,
                epoch_date,
                LAG(epoch_date) OVER (PARTITION BY location_id ORDER BY epoch_date) AS prev_epoch_date,
                state AND NOT (COALESCE(vtg_fault, 0) > 0 OR COALESCE(current_fault, 0) > 0) AS is_on
            FROM iot.aerator
            WHERE pond_id = $1::varchar
              AND epoch_date >= ($2::date)::timestamp AT TIME ZONE $3
              AND epoch_date <  ($2::date + interval '1 day')::timestamp AT TIME ZONE $3
        ),
        intervals AS (
            -- One interval per sample, covering [prev_sample, this_sample).
            -- Gaps >= 1h mean the device was offline; drop them so a run is never
            -- bridged across an outage.
            SELECT location_id, prev_epoch_date AS starts_at, epoch_date AS ends_at, is_on
            FROM samples
            WHERE prev_epoch_date IS NOT NULL
              AND EXTRACT(epoch FROM (epoch_date - prev_epoch_date)) < 3600
        ),
        runs AS (
            -- Island-and-gap: a new run starts wherever is_on flips, or where a
            -- dropped stale gap broke contiguity (starts_at <> previous ends_at).
            SELECT *, SUM(new_run) OVER (PARTITION BY location_id ORDER BY starts_at) AS run_id
            FROM (
                SELECT *,
                    CASE WHEN is_on IS DISTINCT FROM LAG(is_on) OVER (PARTITION BY location_id ORDER BY starts_at)
                           OR starts_at IS DISTINCT FROM LAG(ends_at) OVER (PARTITION BY location_id ORDER BY starts_at)
                         THEN 1 ELSE 0 END AS new_run
                FROM intervals
            ) t
        )
        SELECT
            location_id AS "locationId",
            MIN(starts_at) AS "startsAt",
            MAX(ends_at)   AS "endsAt",
            ROUND(EXTRACT(epoch FROM (MAX(ends_at) - MIN(starts_at)))::numeric, 0) AS "durationSeconds"
        FROM runs
        WHERE is_on = true
        GROUP BY location_id, run_id
        ORDER BY location_id, MIN(starts_at)
        `;
        return await pool.query(sql, [pondId, date, tz]);
    } catch (error) {
        throw error;
    }
}

export const getAerationUptimeHrsByPondIdsFromDB = async (pondIds, date) => {
    try {
        const sql = `
        SELECT
            pond_id                                       AS "pondId",
            ROUND((SUM(uptime) / 3600.0)::numeric, 2)   AS "uptimeHrs",
            ROUND(SUM(hp)::numeric, 2)                   AS hp
        FROM iot.aerator_aggregations
        WHERE pond_id = ANY($1::varchar[])
          AND date = $2::date
        GROUP BY pond_id
        `;
        return await pool.query(sql, [pondIds, date]);
    } catch (error) {
        throw error;
    }
}

export const getAerationStatsByPondIdsFromDB = async (pondIds, startDate, endDate, tz = 'UTC') => {
    try {
        const sql = `
        WITH aeration AS (
            SELECT
                pond_id,
                date::text,
                ROUND(SUM(hp)::numeric, 2) AS hp,
                ROUND(LEAST(AVG(uptime) / 86400.0 * 100, 100)::numeric, 2) AS uptime_pct,
                -- Raw inputs for the REPORTS summary's avgUptimePct, which mirrors
                -- /stats/hourlyByAerator: SUM(seconds) / reportingAerators / span.
                -- Kept out of the per-pond response shape; the handler consumes them.
                SUM(uptime)                     AS uptime_seconds,
                COUNT(DISTINCT location_id)::int AS aerators_reporting
            FROM iot.aerator_aggregations
            WHERE pond_id = ANY($1::varchar[])
              AND date >= $2::date
              AND date <= $3::date
            GROUP BY pond_id, date
        ),
        do_stats AS (
            SELECT
                pond_id,
                (epoch_date AT TIME ZONE $4)::date       AS date,
                ROUND(MAX("do")::numeric, 2)             AS max_do,
                ROUND(MIN("do")::numeric, 2)             AS min_do
            FROM iot."do"
            WHERE pond_id = ANY($1::varchar[])
              AND epoch_date >= ($2::date)::timestamptz AT TIME ZONE $4
              AND epoch_date <  ($3::date + interval '1 day')::timestamptz AT TIME ZONE $4
            GROUP BY pond_id, (epoch_date AT TIME ZONE $4)::date
        )
        SELECT
            a.pond_id    AS "pondId",
            a.date,
            a.hp,
            a.uptime_pct AS uptime,
            a.uptime_seconds     AS "uptimeSeconds",
            a.aerators_reporting AS "aeratorsReporting",
            d.max_do     AS "maxDO",
            d.min_do     AS "minDO"
        FROM aeration a
        LEFT JOIN do_stats d ON a.pond_id = d.pond_id AND a.date::date = d.date
        ORDER BY a.date, a.pond_id
        `;
        return await pool.query(sql, [pondIds, startDate, endDate, tz]);
    } catch (error) {
        throw error;
    }
}

// DAY SHEET header -> AVG RUN TIME, HP-HOURS and DO NOW for one pond on one
// local day. Same source as /stats/hourly (iot.aerator_hourly_aggregations), so
// the header totals equal the sum of the hour grid shown right below it.
//
// runSeconds is summed per aerator first, then averaged, so "avg run time" is
// per-aerator rather than a pond total. hpHours weights each aerator's run by
// its own hp -- a 3 HP paddle running 2 h is not the same as a 2 HP one.
//
// DO is date-aware: for a past date it is that day's last reading, and for today
// it is the newest reading. Readings older than 8 h are dropped rather than
// served as "now" -- the same staleness window getAllDoStatusFromDB uses.
export const getPondDaySheetTotalsFromDB = async (pondId, date, tz = 'UTC') => {
    try {
        const sql = `
        WITH per_aerator AS (
            SELECT
                location_id,
                SUM(uptime)               AS run_seconds,
                MAX(hp)                   AS hp
            FROM iot.aerator_hourly_aggregations
            WHERE pond_id = $1::varchar
              AND date = $2::date
            GROUP BY location_id
        ),
        totals AS (
            SELECT
                COUNT(*)::int                                              AS reporting_aerators,
                ROUND((AVG(run_seconds) / 3600.0)::numeric, 2)             AS avg_run_hours,
                ROUND(SUM(run_seconds * hp / 3600.0)::numeric, 2)          AS hp_hours
            FROM per_aerator
        ),
        latest_do AS (
            SELECT ROUND("do"::numeric, 2) AS do_now, epoch_date
            FROM iot."do"
            WHERE pond_id = $1::varchar
              AND epoch_date <  ($2::date + interval '1 day')::timestamptz AT TIME ZONE $3
              AND epoch_date >= CURRENT_TIMESTAMP - interval '8 hours'
            ORDER BY epoch_date DESC
            LIMIT 1
        )
        SELECT
            COALESCE(t.reporting_aerators, 0) AS "reportingAerators",
            COALESCE(t.avg_run_hours, 0)      AS "avgRunHours",
            COALESCE(t.hp_hours, 0)           AS "hpHours",
            d.do_now                          AS "doNow",
            d.epoch_date                      AS "doAt"
        FROM totals t
        LEFT JOIN latest_do d ON true
        `;
        const result = await pool.query(sql, [pondId, date, tz]);
        return result.rows[0] || { reportingAerators: 0, avgRunHours: 0, hpHours: 0, doNow: null, doAt: null };
    } catch (error) {
        throw error;
    }
}
