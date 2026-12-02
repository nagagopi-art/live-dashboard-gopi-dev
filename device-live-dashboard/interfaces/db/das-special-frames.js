import { logger } from '../logger.js';
import { pool } from './db_context.js';
import { getSqlTimeZoneFromTimezone } from '../../utils.js';

// Writers/readers for the DAS "special frame" tables. See
// migrations/create_das_special_frame_readings_tables.sql and
// workers/das-special-frames.js. Rows are split by frameType upstream:
//   'H' -> iot.das_hour_runtime  (one row per packet -- DAS is single-engine,
//                                 so unlike starter's ports[] there is no fan-out)
//   'S' -> iot.das_sessions      (one row per packet)
// and, when the DAS is linked to an AeratorLocation, the aerator side:
//   'H' -> iot.das_aerator_hourly_sessions
//   'S' -> iot.das_aerator_sessions
// (see migrations/create_das_aerator_special_frame_tables.sql)

const HOUR_COLUMNS = [
    'device_id', 'location_id', 'farm_id', 'pond_id', 'fw_version', 'ssid', 'bssid',
    'rssi', 'frame_type', 'epoch', 'epoch_date', 'tz_hr', 'tz_min', 'is_history',
    'backup_sequence', 'remaining_to_cloud',
    'hour_of_day', 'run_time', 'mode', 'engine_state'
];

const SESSION_COLUMNS = [
    'device_id', 'location_id', 'farm_id', 'pond_id', 'fw_version', 'frame_type',
    'epoch', 'epoch_date', 'tz_hr', 'tz_min', 'is_history',
    'backup_sequence', 'remaining_to_cloud',
    'mode', 'fault_status', 'engine_status', 'start_epoch', 'stop_epoch',
    'start_date', 'stop_date', 'run_time'
];

// aerator_location_id = AeratorLocation.id, das_location_id = DASLocation.id
const AERATOR_HOUR_COLUMNS = [
    'device_id', 'aerator_location_id', 'das_location_id', 'farm_id', 'pond_id', 'fw_version',
    'frame_type', 'epoch', 'epoch_date', 'tz_hr', 'tz_min', 'is_history',
    'hour_of_day', 'run_time', 'mode', 'engine_state'
];

const AERATOR_SESSION_COLUMNS = [
    'device_id', 'aerator_location_id', 'das_location_id', 'farm_id', 'pond_id', 'fw_version',
    'frame_type', 'epoch', 'epoch_date', 'tz_hr', 'tz_min', 'is_history',
    'mode', 'fault_status', 'engine_status', 'start_epoch', 'stop_epoch',
    'start_date', 'stop_date', 'run_time'
];

const buildBulkInsert = (table, columns, rows) => {
    const params = [];
    const valuePlaceholders = rows.map(row => {
        const rowPlaceholders = columns.map(col => {
            params.push(row[col] === undefined ? null : row[col]);
            return `$${params.length}`;
        });
        return `(${rowPlaceholders.join(',')})`;
    });
    const sql = `INSERT INTO ${table} (${columns.join(',')}) VALUES ${valuePlaceholders.join(',')}`;
    return { sql, params };
};

export const insertBulkDASHourRuntimeToDB = async (rows) => {
    if (!Array.isArray(rows) || rows.length === 0) return;
    try {
        const { sql, params } = buildBulkInsert('iot.das_hour_runtime', HOUR_COLUMNS, rows);
        await pool.query(sql, params);
    } catch (error) {
        logger.error(`[DAS-SPECIAL] hour-runtime insert failed: ${error.message}`);
        throw error;
    }
};

export const insertBulkDASSessionsToDB = async (rows) => {
    if (!Array.isArray(rows) || rows.length === 0) return;
    try {
        const { sql, params } = buildBulkInsert('iot.das_sessions', SESSION_COLUMNS, rows);
        await pool.query(sql, params);
    } catch (error) {
        logger.error(`[DAS-SPECIAL] session insert failed: ${error.message}`);
        throw error;
    }
};

export const insertBulkDASAeratorHourlySessionsToDB = async (rows) => {
    if (!Array.isArray(rows) || rows.length === 0) return;
    try {
        const { sql, params } = buildBulkInsert('iot.das_aerator_hourly_sessions', AERATOR_HOUR_COLUMNS, rows);
        await pool.query(sql, params);
    } catch (error) {
        logger.error(`[DAS-SPECIAL] aerator hourly-sessions insert failed: ${error.message}`);
        throw error;
    }
};

export const insertBulkDASAeratorSessionsToDB = async (rows) => {
    if (!Array.isArray(rows) || rows.length === 0) return;
    try {
        const { sql, params } = buildBulkInsert('iot.das_aerator_sessions', AERATOR_SESSION_COLUMNS, rows);
        await pool.query(sql, params);
    } catch (error) {
        logger.error(`[DAS-SPECIAL] aerator session insert failed: ${error.message}`);
        throw error;
    }
};

// Callers pass either a single `date`, or a `startDate`/`endDate` range -- both
// as plain dates (YYYY-MM-DD) -- plus an optional farm timezone in the `tz`
// header. Either way the window is whole calendar days: from the start of the
// first day to the start of the day AFTER the last, so the end date is inclusive.
// With a tz those boundaries are farm-local wall-clock; without one they are
// absolute (UTC).
const buildDayWindowClause = (tz, date, startDate, endDate, nextIdx) => {
    const tzClause = getSqlTimeZoneFromTimezone(tz); // "AT TIME ZONE '<tz>'" | ""
    const day = (idx) => `date_trunc('day', $${idx}::timestamp)`;
    const nextDay = (idx) => `(date_trunc('day', $${idx}::timestamp) + interval '1 day')`;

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

const buildScopeClause = (locationId, farmId) => {
    const clauses = [];
    const params = [];
    if (locationId) {
        params.push(locationId);
        clauses.push(`location_id = $${params.length}`);
    }
    if (farmId) {
        params.push(farmId);
        clauses.push(`farm_id = $${params.length}`);
    }
    return { clause: clauses.join(' AND '), params };
};

export const getDASHourRuntimeFromDB = async (locationId, date, farmId = '', tz = '', startDate = '', endDate = '') => {
    try {
        const { clause, params } = buildScopeClause(locationId, farmId);
        const { clause: timeClause, values: timeValues } =
            buildDayWindowClause(tz, date, startDate, endDate, params.length + 1);
        const sql = `
            SELECT
                device_id            AS "deviceId",
                location_id          AS "locationId",
                farm_id              AS "farmId",
                pond_id              AS "pondId",
                fw_version           AS "fwVersion",
                ssid,
                bssid,
                rssi,
                frame_type           AS "frameType",
                epoch,
                epoch_date           AS "epochDate",
                tz_hr                AS "tzHr",
                tz_min               AS "tzMin",
                is_history           AS "isHistory",
                backup_sequence      AS "backupSequence",
                remaining_to_cloud   AS "remainingToCloud",
                hour_of_day          AS "hourOfDay",
                run_time             AS "runTime",
                mode,
                engine_state         AS "engineState"
            FROM iot.das_hour_runtime
            WHERE ${clause}
              AND ${timeClause}
            ORDER BY epoch_date ASC;
        `;
        const result = await pool.query(sql, [...params, ...timeValues]);
        return result.rows || [];
    } catch (error) {
        logger.error(`[DAS-SPECIAL] hour-runtime query failed: ${error.message}`);
        throw error;
    }
};

export const getDASSessionsFromDB = async (locationId, date, farmId = '', tz = '', startDate = '', endDate = '') => {
    try {
        const { clause, params } = buildScopeClause(locationId, farmId);
        const { clause: timeClause, values: timeValues } =
            buildDayWindowClause(tz, date, startDate, endDate, params.length + 1);
        const sql = `
            SELECT
                device_id       AS "deviceId",
                location_id     AS "locationId",
                farm_id         AS "farmId",
                pond_id         AS "pondId",
                fw_version      AS "fwVersion",
                frame_type      AS "frameType",
                epoch,
                epoch_date      AS "epochDate",
                tz_hr           AS "tzHr",
                tz_min          AS "tzMin",
                is_history      AS "isHistory",
                backup_sequence AS "backupSequence",
                remaining_to_cloud AS "remainingToCloud",
                mode,
                fault_status    AS "faultStatus",
                engine_status   AS "engineStatus",
                start_epoch     AS "startEpoch",
                stop_epoch      AS "stopEpoch",
                start_date      AS "startDate",
                stop_date       AS "stopDate",
                run_time        AS "runTime"
            FROM iot.das_sessions
            WHERE ${clause}
              AND ${timeClause}
            ORDER BY epoch_date ASC;
        `;
        const result = await pool.query(sql, [...params, ...timeValues]);
        return result.rows || [];
    } catch (error) {
        logger.error(`[DAS-SPECIAL] session query failed: ${error.message}`);
        throw error;
    }
};
