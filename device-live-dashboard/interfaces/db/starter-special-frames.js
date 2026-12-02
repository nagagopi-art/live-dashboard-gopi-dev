import { logger } from '../logger.js';
import { pool } from './db_context.js';
import { getSqlTimeZoneFromTimezone } from '../../utils.js';

// Writers/readers for the starter "special frame" tables. See
// migrations/create_starter_special_frame_tables.sql and
// workers/starter-special-frames.js. Rows are split by frameType upstream:
//   'H' -> iot.starter_hour_runtime       (one row per packet; the packet's
//                                          ports[] array is stored whole as jsonb)
//     +   iot.hourly_sessions             (the same ports[], one row per entry)
//   'S' -> iot.starter_aerator_sessions   (one row per packet)

const HOUR_COLUMNS = [
    'device_id', 'starter_location_id', 'farm_id', 'fw_version', 'ss_id',
    'frame_type', 'epoch', 'epoch_date', 'hour_of_day', 'voltage', 'v_ryb',
    'is_history', 'ports'
];

const HOURLY_PORT_COLUMNS = [
    'device_id', 'starter_location_id', 'farm_id', 'fw_version', 'ss_id',
    'frame_type', 'epoch', 'epoch_date', 'hour_of_day', 'voltage', 'is_history',
    'port', 'aerator_location_id', 'run_time'
];

const SESSION_COLUMNS = [
    'device_id', 'starter_location_id', 'farm_id', 'fw_version', 'ss_id',
    'frame_type', 'epoch', 'epoch_date', 'voltage', 'is_history',
    'sframe_reason', 'port', 'aerator_location_id', 'mode', 'port_operated',
    'start_epoch', 'stop_epoch', 'start_date', 'stop_date', 'run_time'
];

// jsonb columns need an explicit cast -- node-postgres sends them as text otherwise.
const JSONB_COLUMNS = new Set(['v_ryb', 'ports']);

const buildBulkInsert = (table, columns, rows) => {
    const params = [];
    const valuePlaceholders = rows.map(row => {
        const rowPlaceholders = columns.map(col => {
            params.push(row[col] === undefined ? null : row[col]);
            return JSONB_COLUMNS.has(col) ? `$${params.length}::jsonb` : `$${params.length}`;
        });
        return `(${rowPlaceholders.join(',')})`;
    });
    const sql = `INSERT INTO ${table} (${columns.join(',')}) VALUES ${valuePlaceholders.join(',')}`;
    return { sql, params };
};

export const insertBulkStarterHourRuntimeToDB = async (rows) => {
    if (!Array.isArray(rows) || rows.length === 0) return;
    try {
        const { sql, params } = buildBulkInsert('iot.starter_hour_runtime', HOUR_COLUMNS, rows);
        await pool.query(sql, params);
    } catch (error) {
        logger.error(`[STARTER-SPECIAL] hour-runtime insert failed: ${error.message}`);
        throw error;
    }
};

export const insertBulkHourlySessionsToDB = async (rows) => {
    if (!Array.isArray(rows) || rows.length === 0) return;
    try {
        const { sql, params } = buildBulkInsert('iot.hourly_sessions', HOURLY_PORT_COLUMNS, rows);
        await pool.query(sql, params);
    } catch (error) {
        logger.error(`[STARTER-SPECIAL] hourly-sessions insert failed: ${error.message}`);
        throw error;
    }
};

export const insertBulkStarterAeratorSessionsToDB = async (rows) => {
    if (!Array.isArray(rows) || rows.length === 0) return;
    try {
        const { sql, params } = buildBulkInsert('iot.starter_aerator_sessions', SESSION_COLUMNS, rows);
        await pool.query(sql, params);
    } catch (error) {
        logger.error(`[STARTER-SPECIAL] aerator-session insert failed: ${error.message}`);
        throw error;
    }
};

// Callers pass either a single `date`, or a `startDate`/`endDate` range -- both
// as plain dates (YYYY-MM-DD) -- plus an optional farm timezone in the `tz`
// header. Either way the window is whole calendar days: from the start of the
// first day to the start of the day AFTER the last, so the end date is inclusive.
// With a tz those boundaries are farm-local wall-clock; without one they are
// absolute (UTC).
//
// A full timestamp still works: date_trunc snaps it to its own day.
//
// Returns the clause plus the bound values to append to the query params -- one
// value for a single day, two for a range.
const buildDayWindowClause = (tz, date, startDate, endDate, nextIdx) => {
    const tzClause = getSqlTimeZoneFromTimezone(tz); // "AT TIME ZONE '<tz>'" | ""
    const day = (idx) => `date_trunc('day', $${idx}::timestamp)`;
    const nextDay = (idx) => `(date_trunc('day', $${idx}::timestamp) + interval '1 day')`;

    // Single day: one param serves as both bounds.
    if (date) {
        const lower = day(nextIdx);
        const upper = nextDay(nextIdx);
        const clause = tzClause
            ? `epoch_date >= (${lower} ${tzClause}) AND epoch_date < (${upper} ${tzClause})`
            : `epoch_date >= ${lower}::timestamptz AND epoch_date < ${upper}::timestamptz`;
        return { clause, values: [date] };
    }

    const lower = day(nextIdx);
    const upper = nextDay(nextIdx + 1);
    const clause = tzClause
        ? `epoch_date >= (${lower} ${tzClause}) AND epoch_date < (${upper} ${tzClause})`
        : `epoch_date >= ${lower}::timestamptz AND epoch_date < ${upper}::timestamptz`;
    return { clause, values: [startDate, endDate] };
};

const buildScopeClause = (starterLocationId, farmId) => {
    const clauses = [];
    const params = [];
    if (starterLocationId) {
        params.push(starterLocationId);
        clauses.push(`starter_location_id = $${params.length}`);
    }
    if (farmId) {
        params.push(farmId);
        clauses.push(`farm_id = $${params.length}`);
    }
    return { clause: clauses.join(' AND '), params };
};

export const getStarterHourRuntimeFromDB = async (starterLocationId, date, farmId = '', tz = '', startDate = '', endDate = '') => {
    try {
        const { clause, params } = buildScopeClause(starterLocationId, farmId);
        const { clause: timeClause, values: timeValues } =
            buildDayWindowClause(tz, date, startDate, endDate, params.length + 1);
        const sql = `
            SELECT
                device_id           AS "deviceId",
                starter_location_id AS "locationId",
                farm_id             AS "farmId",
                fw_version          AS "fwVersion",
                ss_id               AS "ssId",
                frame_type          AS "frameType",
                epoch,
                epoch_date          AS "epochDate",
                hour_of_day         AS "hourOfDay",
                voltage,
                v_ryb               AS "v_ryb",
                is_history          AS "isHistory",
                ports
            FROM iot.starter_hour_runtime
            WHERE ${clause}
              AND ${timeClause}
            ORDER BY epoch_date ASC;
        `;
        const result = await pool.query(sql, [...params, ...timeValues]);
        return result.rows || [];
    } catch (error) {
        logger.error(`[STARTER-SPECIAL] hour-runtime query failed: ${error.message}`);
        throw error;
    }
};

export const getStarterAeratorSessionsFromDB = async (starterLocationId, date, farmId = '', tz = '', startDate = '', endDate = '') => {
    try {
        const { clause, params } = buildScopeClause(starterLocationId, farmId);
        const { clause: timeClause, values: timeValues } =
            buildDayWindowClause(tz, date, startDate, endDate, params.length + 1);
        const sql = `
            SELECT
                device_id           AS "deviceId",
                starter_location_id AS "locationId",
                farm_id             AS "farmId",
                fw_version          AS "fwVersion",
                ss_id               AS "ssId",
                frame_type          AS "frameType",
                epoch,
                epoch_date          AS "epochDate",
                voltage,
                is_history          AS "isHistory",
                sframe_reason       AS "sframeReason",
                port,
                aerator_location_id AS "aeratorLocationId",
                mode,
                port_operated       AS "portOperated",
                start_epoch         AS "startEpoch",
                stop_epoch          AS "stopEpoch",
                start_date          AS "startDate",
                stop_date           AS "stopDate",
                run_time            AS "runTime"
            FROM iot.starter_aerator_sessions
            WHERE ${clause}
              AND ${timeClause}
            ORDER BY epoch_date ASC;
        `;
        const result = await pool.query(sql, [...params, ...timeValues]);
        return result.rows || [];
    } catch (error) {
        logger.error(`[STARTER-SPECIAL] aerator-session query failed: ${error.message}`);
        throw error;
    }
};
