import { logger } from '../logger.js';
import { pool } from './db_context.js';
import { driver } from './neo4j_context.js';

// Readers behind the Starter V2 aeration REPORTS tab (api/starter-v2-reports.js).
//
// Sources, all written by the V2 workers:
//   iot.hourly_sessions          -- 'H' frames, run seconds per aerator per hour.
//                                   The uptime / HP-hours / energy numbers come
//                                   from here.
//   iot.starter_aerator_sessions -- 'S' frames, one completed run each. Gives the
//                                   exact ON segments for the pond day sheet.
//   iot.starter_v2               -- periodic packets. fault_codes gives the faults
//                                   (start/end found in Node); packet gaps give offline time.
//   iot.starter_v2_ports         -- amps on the port when a port fault started.
//
// Every query takes the farm-local timezone as a bound parameter and turns the
// YYYY-MM-DD bounds into farm-local midnights, with endDate inclusive.

// epoch_date window for [startDate 00:00, endDate+1 00:00) in the farm's zone.
// `extraHours` widens the upper bound for frames that arrive after the period
// they describe (the hour frame for 23:00 lands just after midnight).
const windowClause = (col, tzIdx, startIdx, endIdx, extraHours = 0) =>
    `${col} >= ($${startIdx}::date::timestamp AT TIME ZONE $${tzIdx})
     AND ${col} < ((($${endIdx}::date + 1)::timestamp + interval '${Number(extraHours)} hour') AT TIME ZONE $${tzIdx})`;

// Farm -> sector -> pond -> aerator, with the starter location driving each
// aerator. Same chain as getAeratorHpAndSeqByDeviceIdFromDB, walked from the farm.
export const getStarterV2ReportHierarchyFromDB = async (farmId, sectorId = '') => {
    const session = driver.session();
    try {
        const query = `
          MATCH (f:Farm {id: $farmId})-[:FARM_CONTAINS]->(sec:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
                -[:POND_CONTAINS]->(:Aerators)-[:AERATORS_CONTAINS]->(al:AeratorLocation)
                <-[:OPERATES]-(sl:StarterLocation)
          WHERE $sectorId = '' OR sec.id = $sectorId
          OPTIONAL MATCH (sl)-[:HAS]->(s:Starter)
          RETURN {
            farmName: f.name, tz: coalesce(f.timezone, ''),
            sectorId: sec.id, sectorName: sec.name,
            pondId: p.id, pondName: p.name,
            alId: al.id, alName: al.name, hp: coalesce(al.hp, 0), port: al.port,
            sequenceNumber: coalesce(al.sequenceNumber, 0),
            starterLocationId: sl.id, starterName: s.name, deviceId: s.deviceId
          } AS row
        `;
        const result = await session.run(query, { farmId, sectorId: sectorId || '' });
        return result.records.map(r => r.get('row'));
    } catch (error) {
        logger.error(`[STARTER-V2-REPORTS] hierarchy query failed: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

// Starter locations that sent anything (a periodic packet or an hour frame) in
// the window. Aerators on any other starter are left out of the report rather
// than counted as 0% -- that covers V1 starters and dead/unconfigured ones.
export const getStarterV2ReportingStartersFromDB = async (farmId, tz, startDate, endDate) => {
    try {
        const sql = `
            SELECT location_id AS "starterLocationId"
            FROM iot.starter_v2
            WHERE farm_id = $1 AND ${windowClause('epoch_date', 2, 3, 4)}
            GROUP BY location_id
            UNION
            SELECT starter_location_id
            FROM iot.hourly_sessions
            WHERE farm_id = $1 AND ${windowClause('epoch_date', 2, 3, 4, 2)}
            GROUP BY starter_location_id;
        `;
        const result = await pool.query(sql, [farmId, tz, startDate, endDate]);
        return result.rows.map(r => r.starterLocationId).filter(Boolean);
    } catch (error) {
        logger.error(`[STARTER-V2-REPORTS] reporting-starters query failed: ${error.message}`);
        throw error;
    }
};

// Farm-local hours in which each starter sent at least one periodic packet. Used
// to tell "aerator ran 0s" apart from "starter sent nothing" for an hour, now that
// run time comes from the session frames (which only exist when something ran).
export const getStarterV2ReportedHoursFromDB = async (farmId, tz, startDate, endDate) => {
    try {
        const sql = `
            SELECT location_id                                           AS "starterLocationId",
                   to_char(epoch_date AT TIME ZONE $2, 'YYYY-MM-DD')     AS "day",
                   EXTRACT(HOUR FROM epoch_date AT TIME ZONE $2)::int    AS "hour"
            FROM iot.starter_v2
            WHERE farm_id = $1 AND ${windowClause('epoch_date', 2, 3, 4)}
            GROUP BY 1, 2, 3;
        `;
        const result = await pool.query(sql, [farmId, tz, startDate, endDate]);
        return result.rows || [];
    } catch (error) {
        logger.error(`[STARTER-V2-REPORTS] reported-hours query failed: ${error.message}`);
        throw error;
    }
};

// Run seconds per aerator per farm-local hour, from the 'H' frames.
// NOT used by the reports any more -- they take ON time from the session frames
// (see buildRunIndex in api/starter-v2-reports.js). The H frames under-count: a
// starter reboot mid-hour resets the hour counter, a lost frame drops the whole
// hour, and the frames follow the starter's clock rather than the farm's timezone.
//
// A frame is stamped ON the hour and reports the hour that just ENDED: the frame
// with epoch 12:00:00 (hour_of_day 12) carries the run time of 11:00-12:00 --
// checked against the 'S' session frames, whose stop times line up with it. So a
// frame is bucketed to (epoch - 1 hour), which also moves the 00:00 frame to 23:00
// of the previous day. Resends / history replays of the same hour are collapsed
// with MAX, and a single hour is capped at 3600s.
export const getStarterV2HourlyRunFromDB = async (farmId, tz, startDate, endDate) => {
    try {
        const sql = `
            WITH raw AS (
                SELECT aerator_location_id, starter_location_id, hour_of_day, run_time,
                       epoch_date AT TIME ZONE $2 AS local_ts
                FROM iot.hourly_sessions
                WHERE farm_id = $1
                  AND aerator_location_id <> ''
                  AND ${windowClause('epoch_date', 2, 3, 4, 2)}
            ), bucketed AS (
                SELECT aerator_location_id, starter_location_id,
                       EXTRACT(HOUR FROM local_ts - interval '1 hour')::int AS hr,
                       (local_ts - interval '1 hour')::date AS day,
                       GREATEST(COALESCE(run_time, 0), 0) AS run_time
                FROM raw
            )
            SELECT aerator_location_id      AS "aeratorLocationId",
                   starter_location_id      AS "starterLocationId",
                   to_char(day, 'YYYY-MM-DD') AS "day",
                   hr                       AS "hour",
                   LEAST(MAX(run_time), 3600)::int AS "runSec"
            FROM bucketed
            WHERE day BETWEEN $3::date AND $4::date
              AND hr BETWEEN 0 AND 23
            GROUP BY aerator_location_id, starter_location_id, day, hr;
        `;
        const result = await pool.query(sql, [farmId, tz, startDate, endDate]);
        return result.rows || [];
    } catch (error) {
        logger.error(`[STARTER-V2-REPORTS] hourly-run query failed: ${error.message}`);
        throw error;
    }
};

// Starter packets with their fault_codes map, for the fault logic in Node
// (api/starter-v2-reports.js -> buildFaultIntervals). Plain rows only, in time
// order per starter; the start/end detection happens in Node.
export const getStarterV2FaultPacketsFromDB = async (farmId, tz, startDate, endDate, starterLocationIds = null) => {
    try {
        const params = [farmId, tz, startDate, endDate];
        let locFilter = '';
        if (Array.isArray(starterLocationIds)) {
            params.push(starterLocationIds);
            locFilter = `AND location_id = ANY($${params.length})`;
        }
        const sql = `
            SELECT location_id AS "starterLocationId",
                   device_id   AS "deviceId",
                   epoch_date  AS "at",
                   voltage,
                   fault_codes AS "faultCodes"
            FROM iot.starter_v2
            WHERE farm_id = $1
              AND ${windowClause('epoch_date', 2, 3, 4)}
              ${locFilter}
            ORDER BY location_id, epoch_date;
        `;
        const result = await pool.query(sql, params);
        return result.rows || [];
    } catch (error) {
        logger.error(`[STARTER-V2-REPORTS] fault-packets query failed: ${error.message}`);
        throw error;
    }
};

// Port current at given (starter, packet time, port) points -- the amps shown on
// a fault row. `points` is [{ starterLocationId, at, port }].
export const getStarterV2PortCurrentsFromDB = async (points) => {
    if (!Array.isArray(points) || points.length === 0) return [];
    try {
        const sql = `
            SELECT p.starter_location_id AS "starterLocationId",
                   p.epoch_date          AS "at",
                   p.port,
                   p.current
            FROM iot.starter_v2_ports p
            JOIN UNNEST($1::varchar[], $2::timestamptz[], $3::int[]) AS k(loc, at, port)
              ON p.starter_location_id = k.loc AND p.epoch_date = k.at AND p.port = k.port
            WHERE p.epoch_date >= $4::timestamptz AND p.epoch_date <= $5::timestamptz;
        `;
        const times = points.map(x => new Date(x.at).getTime());
        const result = await pool.query(sql, [
            points.map(x => x.starterLocationId),
            points.map(x => x.at),
            points.map(x => x.port),
            new Date(Math.min(...times)).toISOString(),
            new Date(Math.max(...times)).toISOString()
        ]);
        return result.rows || [];
    } catch (error) {
        logger.error(`[STARTER-V2-REPORTS] port-current query failed: ${error.message}`);
        throw error;
    }
};

// Completed aerator runs ('S' frames) overlapping the window. The frame is sent
// when the run ends, so the epoch_date window is widened by a day to catch runs
// that started inside it and finished after. Resends of one run are collapsed on
// (aerator, start_epoch).
export const getStarterV2SessionsFromDB = async (farmId, tz, startDate, endDate, aeratorLocationIds = null) => {
    try {
        const params = [farmId, tz, startDate, endDate];
        let alFilter = '';
        if (Array.isArray(aeratorLocationIds)) {
            params.push(aeratorLocationIds);
            alFilter = `AND aerator_location_id = ANY($${params.length})`;
        }
        const sql = `
            SELECT DISTINCT ON (aerator_location_id, start_epoch)
                   aerator_location_id AS "aeratorLocationId",
                   starter_location_id AS "starterLocationId",
                   device_id           AS "deviceId",
                   port, mode,
                   port_operated       AS "portOperated",
                   sframe_reason       AS "sframeReason",
                   start_date          AS "startAt",
                   stop_date           AS "stopAt",
                   run_time            AS "runTime",
                   voltage
            FROM iot.starter_aerator_sessions
            WHERE farm_id = $1
              AND ${windowClause('epoch_date', 2, 3, 4, 24)}
              AND start_date IS NOT NULL AND stop_date IS NOT NULL
              AND start_date < (($4::date + 1)::timestamp AT TIME ZONE $2)
              AND stop_date  > ($3::date::timestamp AT TIME ZONE $2)
              ${alFilter}
            ORDER BY aerator_location_id, start_epoch, run_time DESC NULLS LAST;
        `;
        const result = await pool.query(sql, params);
        return result.rows || [];
    } catch (error) {
        logger.error(`[STARTER-V2-REPORTS] sessions query failed: ${error.message}`);
        throw error;
    }
};

// Periodic-packet coverage for the given starters: the gaps longer than
// `gapMinutes`, plus each starter's first and last packet so the caller can add
// the leading/trailing gaps against the day bounds.
export const getStarterV2PacketGapsFromDB = async (farmId, tz, startDate, endDate, starterLocationIds, gapMinutes) => {
    try {
        const sql = `
            WITH pk AS (
                SELECT location_id, epoch_date,
                       LEAD(epoch_date) OVER (PARTITION BY location_id ORDER BY epoch_date) AS next_at
                FROM iot.starter_v2
                WHERE farm_id = $1
                  AND ${windowClause('epoch_date', 2, 3, 4)}
                  AND location_id = ANY($5)
            )
            SELECT location_id AS "starterLocationId",
                   MIN(epoch_date) AS "firstAt",
                   MAX(epoch_date) AS "lastAt",
                   COALESCE(
                       JSONB_AGG(JSONB_BUILD_OBJECT('from', epoch_date, 'to', next_at) ORDER BY epoch_date)
                           FILTER (WHERE next_at - epoch_date > make_interval(mins => $6::int)),
                       '[]'::jsonb
                   ) AS "gaps"
            FROM pk
            GROUP BY location_id;
        `;
        const result = await pool.query(sql, [farmId, tz, startDate, endDate, starterLocationIds, gapMinutes]);
        return result.rows || [];
    } catch (error) {
        logger.error(`[STARTER-V2-REPORTS] packet-gap query failed: ${error.message}`);
        throw error;
    }
};
