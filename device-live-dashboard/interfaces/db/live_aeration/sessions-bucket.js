import { pool } from '../db_context.js';
import { driver } from '../neo4j_context.js';
import { logger } from '../../logger.js';

// Farm ids grouped by farm timezone, for the aerator session-bucket cron.
//
// Returns [{ tz, farmIds }]. The cron needs the farm list, not just the
// timezone: iot.compute_aerator_sessions_bucket clips sessions to a local day,
// so running it for a timezone without restricting the farms would attribute
// every farm's runs to a foreign day window and write one duplicate set of
// segments per configured timezone.
//
// Read from the graph rather than the FARM_TIMEZONES constant in utils.js so a
// farm added in a new timezone is picked up without a code change. Farms with no
// timezone set fall back to UTC, matching the rest of the codebase.
export const getFarmsByTimezoneFromDB = async () => {
    const session = driver.session();
    try {
        const result = await session.run(
            `MATCH (f:Farm)
             WITH coalesce(f.timezone, 'UTC') AS tz, f.id AS farmId
             WHERE tz <> '' AND farmId IS NOT NULL
             RETURN tz, collect(DISTINCT farmId) AS farmIds
             ORDER BY tz`
        );
        return result.records.map(r => ({
            tz: r.get('tz'),
            farmIds: r.get('farmIds'),
        }));
    } catch (error) {
        logger.error(`Error in getFarmsByTimezoneFromDB: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

// Per-farm timezone lookup, for callers that need to resolve one farm rather
// than iterate every timezone.
export const getFarmTimezoneByFarmIdFromDB = async (farmId) => {
    const session = driver.session();
    try {
        const result = await session.run(
            `MATCH (f:Farm {id: $farmId})
             RETURN coalesce(f.timezone, 'UTC') AS tz
             LIMIT 1`,
            { farmId }
        );
        if (result.records.length === 0) return null;
        return result.records[0].get('tz') || 'UTC';
    } catch (error) {
        logger.error(`Error in getFarmTimezoneByFarmIdFromDB: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

// ON sessions for one pond on one local day, ordered for a timeline render.
// Feeds the day sheet: each row is a bar, so the API needs no gap-filling.
export const getAeratorSessionsBucketByPondFromDB = async (pondId, date) => {
    try {
        const sql = `
            SELECT
                location_id                      AS "locationId",
                pond_id                          AS "pondId",
                farm_id                          AS "farmId",
                date,
                timezone,
                started_at                       AS "startedAt",
                ended_at                         AS "endedAt",
                started_epoch                    AS "startedEpoch",
                ended_epoch                      AS "endedEpoch",
                duration_seconds                 AS "durationSeconds",
                fault_seconds                    AS "faultSeconds",
                is_ongoing                       AS "isOngoing",
                is_split                         AS "isSplit",
                hp
            FROM iot.aerator_sessions_bucket
            WHERE pond_id = $1::varchar
              AND date = $2::date
            ORDER BY location_id, started_at
        `;
        const result = await pool.query(sql, [pondId, date]);
        return result.rows;
    } catch (error) {
        throw error;
    }
};

// Per-aerator daily totals: run time, session count and faulted seconds.
// duration_seconds includes faulted time (a session tracks the switch only), so
// subtract faultSeconds to match iot.aerator_hourly_aggregations.
export const getAeratorSessionTotalsByPondFromDB = async (pondId, date) => {
    try {
        const sql = `
            SELECT
                location_id                                   AS "locationId",
                COUNT(*)::int                                 AS starts,
                COALESCE(SUM(duration_seconds), 0)::int8      AS "runSeconds",
                COALESCE(SUM(fault_seconds), 0)::int8         AS "faultSeconds",
                MAX(hp)                                       AS hp,
                BOOL_OR(is_ongoing)                           AS "isOngoing"
            FROM iot.aerator_sessions_bucket
            WHERE pond_id = $1::varchar
              AND date = $2::date
            GROUP BY location_id
            ORDER BY location_id
        `;
        const result = await pool.query(sql, [pondId, date]);
        return result.rows;
    } catch (error) {
        throw error;
    }
};

// ON runs per aerator clipped to ONE local hour, for the hour-detail timeline.
//
// Same rows as getAeratorSessionsBucketByPondFromDB, intersected with the hour
// window so the frontend can position a bar inside the hour instead of only
// knowing a total. offsetSeconds/durationSeconds are relative to the start of
// the hour (0..3600), which is what a bar needs: left = offset/3600, width =
// duration/3600.
//
// The hour boundary is derived from each row's own `timezone` column, not the
// host TZ or a passed-in tz: `date` is already the farm-local day the cron
// bucketed by, so hour `hr` of that day only means something in that timezone.
//
// A session spanning the hour is clipped at both ends, so isClippedStart /
// isClippedEnd tell the UI the run continues outside this hour (draw a flush
// edge rather than a rounded cap).
export const getAeratorHourSegmentsByPondFromDB = async (pondId, date, hr) => {
    try {
        const sql = `
            WITH src AS (
                SELECT
                    location_id,
                    started_at,
                    -- An ongoing run has no ended_at; treat it as running up to
                    -- now so the current hour renders a partial bar.
                    COALESCE(ended_at, now()) AS ended_at,
                    is_ongoing,
                    hp,
                    (date::timestamp AT TIME ZONE timezone)
                        + make_interval(hours => $3::int)          AS hour_start,
                    (date::timestamp AT TIME ZONE timezone)
                        + make_interval(hours => $3::int + 1)      AS hour_end
                FROM iot.aerator_sessions_bucket
                WHERE pond_id = $1::varchar
                  AND date = $2::date
            )
            SELECT
                location_id                                        AS "locationId",
                GREATEST(started_at, hour_start)                   AS "startsAt",
                LEAST(ended_at, hour_end)                          AS "endsAt",
                ROUND(EXTRACT(epoch FROM (
                    GREATEST(started_at, hour_start) - hour_start
                )))::int                                           AS "offsetSeconds",
                ROUND(EXTRACT(epoch FROM (
                    LEAST(ended_at, hour_end) - GREATEST(started_at, hour_start)
                )))::int                                           AS "durationSeconds",
                (started_at < hour_start)                          AS "isClippedStart",
                (ended_at > hour_end)                              AS "isClippedEnd",
                (is_ongoing AND ended_at <= hour_end)              AS "isOngoing",
                hp
            FROM src
            -- Strict overlap: a run that merely touches a boundary is not in
            -- this hour.
            WHERE started_at < hour_end
              AND ended_at   > hour_start
            ORDER BY location_id, "startsAt"
        `;
        const result = await pool.query(sql, [pondId, date, hr]);
        return result.rows;
    } catch (error) {
        throw error;
    }
};
