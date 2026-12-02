import { logger } from '../logger.js';
import { pool } from './db_context.js';
import { getSqlTimeZoneFromTimezone } from '../../utils.js';

// Writers for the feeder "special frame" hypertables. See
// migrations/create_feeder_special_frame_readings_tables.sql and
// workers/feeder-special-frames.js. Rows are split by frameType upstream:
//   'H' -> iot.feeder_hour_dispense_readings
//   'S' -> iot.feeder_slot_dispense_readings
//   'O' -> iot.feeder_on_off_readings (migrations/create_feeder_on_off_frame_readings_table.sql)

const HOUR_COLUMNS = [
    'device_id', 'rssi', 'device_type', 'fdc_fw_version', 'epoch', 'epoch_date', 'tz',
    'feeder_location_id', 'pond_id', 'farm_id', 'zone_id', 'frame_type', 'frame_rsn',
    'hour_of_day', 'hour_feed', 'operation_mode', 'dispensed_feed_by_mode', 'schedule_id',
    'tdf_start_feed', 'tdf_end_feed', 'is_reboot', 'today_dispensed_feed', 'today_expected_feed',
    'is_history'
];

const SLOT_COLUMNS = [
    'device_id', 'rssi', 'device_type', 'fdc_fw_version', 'epoch', 'epoch_date', 'tz',
    'feeder_location_id', 'pond_id', 'farm_id', 'zone_id', 'frame_type', 'frame_rsn',
    'slot_id', 'slot_dispensed_feed', 'feed_dispensed', 'slot_start_time', 'slot_end_time',
    'schedule_id', 'tdf_start_feed', 'tdf_end_feed', 'is_reboot', 'today_dispensed_feed',
    'today_expected_feed', 'is_history'
];

const ON_OFF_COLUMNS = [
    'device_id', 'rssi', 'device_type', 'fw_version', 'fdc_fw_version', 'epoch', 'epoch_date', 'tz',
    'feeder_location_id', 'pond_id', 'farm_id', 'zone_id', 'frame_type', 'frame_rsn',
    'current_state', 'previous_state', 'feeder_status', 'prev_feeder_status', 'on_off_by',
    'change_src', 'is_reboot', 'is_history'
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

const upsertHourFramesToHourlyModeFeed = async (rows, db = pool) => {
    const usable = rows.filter(r => {
        if (!r.feeder_location_id || !r.tz) return false;
        const hourOfDay = Number(r.hour_of_day);
        if (!Number.isInteger(hourOfDay) || hourOfDay < 1 || hourOfDay > 24) return false;
        try {
            return JSON.parse(r.dispensed_feed_by_mode || '[]').length > 0;
        } catch {
            return false;
        }
    });
    if (usable.length === 0) return;

    const params = [];
    const values = usable.map(r => {
        params.push(r.feeder_location_id, r.pond_id || '', r.epoch_date, r.tz, Number(r.hour_of_day), r.dispensed_feed_by_mode);
        const i = params.length - 6;
        return `($${i + 1},$${i + 2},$${i + 3}::timestamptz,$${i + 4},$${i + 5}::smallint,$${i + 6}::jsonb)`;
    }).join(',');

    const sql = `
        WITH incoming (feeder_location_id, pond_id, epoch_date, tz, hour_of_day, dispensed_feed_by_mode) AS (
            VALUES ${values}
        ),
        expanded AS (
            SELECT
                feeder_location_id,
                pond_id,
                (
                    CASE
                        WHEN EXTRACT(HOUR FROM (epoch_date AT TIME ZONE tz))::int >= (hour_of_day - 1)
                            THEN date_trunc('day', epoch_date AT TIME ZONE tz)
                        ELSE date_trunc('day', epoch_date AT TIME ZONE tz) - interval '1 day'
                    END + (hour_of_day - 1) * interval '1 hour'
                ) AT TIME ZONE tz AS bucket,
                (elem->>'mode')::varchar AS operation_mode,
                (elem->>'feed')::numeric AS total_esf
            FROM incoming
            CROSS JOIN LATERAL jsonb_array_elements(dispensed_feed_by_mode) elem
        ),
        deduped AS (
            SELECT DISTINCT ON (feeder_location_id, bucket, operation_mode)
                feeder_location_id, pond_id, bucket, operation_mode, total_esf
            FROM expanded
            ORDER BY feeder_location_id, bucket, operation_mode
        )
        INSERT INTO iot.feeder_hourly_mode_feed (feeder_location_id, pond_id, bucket, operation_mode, total_esf)
        SELECT feeder_location_id, pond_id, bucket, operation_mode, total_esf FROM deduped
        ON CONFLICT (feeder_location_id, bucket, operation_mode)
        DO UPDATE SET
            pond_id    = EXCLUDED.pond_id,
            total_esf  = EXCLUDED.total_esf,
            updated_at = now();
    `;
    await db.query(sql, params);
};

export const insertBulkFeederHourDispenseReadingsToDB = async (rows) => {
    if (!Array.isArray(rows) || rows.length === 0) return;
    try {
        const { sql, params } = buildBulkInsert('iot.feeder_hour_dispense_readings', HOUR_COLUMNS, rows);
        await pool.query(sql, params);
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
    try {
        await upsertHourFramesToHourlyModeFeed(rows);
    } catch (error) {
        logger.error(`hour frame hourly-mode-feed rollup failed: ${error.message}`);
    }
};

// drfs.id (live_feed.daily_routine_feeder_slots) IS the slot_id the device reports on
// 'S' frames, so tenant_id/pond_name/mode are resolved by joining on it directly --
// same join getCombinedFeederModeSessionsFromLiveFeedDB (scripts/run-aggregate-feeder-readings-modewise.js)
// uses to attribute iot.feeder_readings rows back to their owning routine.
// Epoch seconds -> ISO timestamp, computed in JS so the query never needs to_timestamp().
const toEpochDate = (epochSeconds) => {
    const n = Number(epochSeconds);
    if (!n || n <= 0) return null;
    const d = new Date(0);
    d.setUTCSeconds(n);
    return d.toISOString();
};

const upsertSlotFramesToTimewiseAggSync = async (rows) => {
    const usable = rows.filter(r => r.feeder_location_id && r.slot_id && Number.isInteger(Number.parseInt(r.slot_id, 10)));
    if (usable.length === 0) return;

    const params = [];
    const values = usable.map(r => {
        const modeStartTime = toEpochDate(r.slot_start_time);
        const modeEndTime = toEpochDate(r.slot_end_time);
        params.push(
            Number.parseInt(r.slot_id, 10), r.feeder_location_id,
            r.slot_dispensed_feed ?? 0, modeStartTime, modeEndTime,
        );
        const i = params.length - 5;
        return `($${i + 1}::integer,$${i + 2},$${i + 3}::double precision,`
            + `$${i + 4}::timestamptz,$${i + 5}::timestamptz)`;
    }).join(',');

    const sql = `
        WITH incoming (slot_id, feeder_location_id, dispensed_feed, mode_start_time, mode_end_time) AS (
            VALUES ${values}
        ),
        resolved AS (
            SELECT
                i.feeder_location_id, i.slot_id, i.dispensed_feed,
                drfs.tenant_id, drfs.farm_id, drfs.pond_id, drfs.pond_name, drfs.zone_id, drfs.date,
                rtd.mode,
                i.mode_start_time,
                i.mode_end_time,
                drfs.start_time AS schedule_start_time,
                drfs.end_time   AS schedule_end_time
            FROM incoming i
            JOIN live_feed.daily_routine_feeder_slots drfs ON drfs.id = i.slot_id
            JOIN live_feed.daily_routine_slots drs ON drfs.routine_slot_id = drs.id
            JOIN live_feed.routine_template_daily rtd ON drs.routine_template_daily_id = rtd.id
        )
        INSERT INTO iot.feeder_readings_timewise_agg_sync (
            tenant_id, farm_id, pond_id, pond_name, feeder_location_id, feed_type,
            dispensed_feed, total_feed, date, slot_id, mode, zone_id,
            mode_start_time, mode_end_time, schedule_start_time, schedule_end_time
        )
        SELECT
            tenant_id, farm_id, pond_id, pond_name, feeder_location_id, '',
            dispensed_feed, dispensed_feed, date, slot_id, mode, zone_id,
            mode_start_time, mode_end_time, schedule_start_time, schedule_end_time
        FROM resolved
        ON CONFLICT ON CONSTRAINT feeder_readings_timewise_agg_sync_unique_time_window
        DO UPDATE SET
            farm_id             = EXCLUDED.farm_id,
            pond_name           = EXCLUDED.pond_name,
            feed_type           = EXCLUDED.feed_type,
            dispensed_feed      = EXCLUDED.dispensed_feed,
            total_feed          = EXCLUDED.total_feed,
            zone_id             = EXCLUDED.zone_id,
            mode_end_time       = EXCLUDED.mode_end_time,
            schedule_start_time = EXCLUDED.schedule_start_time,
            schedule_end_time   = EXCLUDED.schedule_end_time,
            updated_at          = CURRENT_TIMESTAMP;
    `;
    await pool.query(sql, params);
};

export const insertBulkFeederSlotDispenseReadingsToDB = async (rows) => {
    if (!Array.isArray(rows) || rows.length === 0) return;
    try {
        const { sql, params } = buildBulkInsert('iot.feeder_slot_dispense_readings', SLOT_COLUMNS, rows);
        await pool.query(sql, params);
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
    try {
        await upsertSlotFramesToTimewiseAggSync(rows);
    } catch (error) {
        logger.error(`slot frame timewise-agg-sync rollup failed: ${error.message}`);
    }
};

export const insertBulkFeederOnOffReadingsToDB = async (rows) => {
    if (!Array.isArray(rows) || rows.length === 0) return;
    try {
        const { sql, params } = buildBulkInsert('iot.feeder_on_off_readings', ON_OFF_COLUMNS, rows);
        await pool.query(sql, params);
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// One S frame the server built from feeder packets because the device never sent it
// (api/slot-dispensed-vs-sframe.js). Same columns and timewise-agg rollup as device frames, plus
// updated_by = 'server' (device frames take the column default, 'feeder'). Returns the new row's
// id and epoch_date.
export const insertServerSlotDispenseReadingToDB = async (row) => {
    const { sql, params } = buildBulkInsert('iot.feeder_slot_dispense_readings', [...SLOT_COLUMNS, 'updated_by'],
        [{ ...row, updated_by: 'server' }]);
    let inserted;
    try {
        const result = await pool.query(`${sql} RETURNING id, epoch_date`, params);
        inserted = result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
    try {
        await upsertSlotFramesToTimewiseAggSync([row]);
    } catch (error) {
        logger.error(`server slot frame timewise-agg-sync rollup failed: ${error.message}`);
    }
    return inserted;
};

// One H frame the server built from feeder packets because the device never sent it
// (api/hourly-dispensed-vs-hframe.js). Same columns and feeder_hourly_mode_feed rollup as device
// frames, plus updated_by = 'server'. dispensed_feed_by_mode is a JSON string, as the worker passes
// it. Returns the new row's id and epoch_date.
export const insertServerHourDispenseReadingToDB = async (row) => {
    const { sql, params } = buildBulkInsert('iot.feeder_hour_dispense_readings', [...HOUR_COLUMNS, 'updated_by'],
        [{ ...row, updated_by: 'server' }]);
    let inserted;
    try {
        const result = await pool.query(`${sql} RETURNING id, epoch_date`, params);
        inserted = result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
    try {
        await upsertHourFramesToHourlyModeFeed([row]);
    } catch (error) {
        logger.error(`server hour frame hourly-mode-feed rollup failed: ${error.message}`);
    }
    return inserted;
};

// Sets hour_feed and dispensed_feed_by_mode on one stored H frame (marking it updated_by = 'server')
// and upserts the matching iot.feeder_hourly_mode_feed row, in one transaction. tz is the farm's
// timezone, used for the rollup when the frame carries none. Returns the updated frame, or null when
// no H frame matched.
export const updateHourFeedToDB = async ({ frameId, feederLocationId, hourFeed, dispensedFeedByMode, tz }) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await client.query(
            `UPDATE iot.feeder_hour_dispense_readings
             SET hour_feed = $1, dispensed_feed_by_mode = $2::jsonb, updated_by = 'server'
             WHERE id = $3 AND feeder_location_id = $4
             RETURNING id, epoch_date, feeder_location_id, pond_id, tz, hour_of_day, hour_feed,
                       dispensed_feed_by_mode, operation_mode, updated_by`,
            [hourFeed, JSON.stringify(dispensedFeedByMode), frameId, feederLocationId]
        );
        const frame = result.rows[0];
        if (!frame) {
            await client.query('ROLLBACK');
            return null;
        }
        await upsertHourFramesToHourlyModeFeed([{
            ...frame,
            tz: frame.tz || tz,
            dispensed_feed_by_mode: JSON.stringify(frame.dispensed_feed_by_mode || []),
        }], client);
        await client.query('COMMIT');
        return frame;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

// Sets slot_dispensed_feed on one stored S frame (marking it updated_by = 'server') and the same
// feed on its iot.feeder_readings_timewise_agg_sync row, in one transaction. The agg row is the one
// upsertSlotFramesToTimewiseAggSync wrote for this frame: same slot, feeder location and
// mode_start_time = the frame's slot_start_time. When none matches that exactly but the slot has a
// single agg row for this feeder location, that row is updated. Returns the updated frame and agg rows.
export const updateSlotDispensedFeedToDB = async ({ frameId, slotId, feederLocationId, slotDispensedFeed }) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const frameResult = await client.query(
            `UPDATE iot.feeder_slot_dispense_readings
             SET slot_dispensed_feed = $1, updated_by = 'server'
             WHERE id = $2 AND slot_id = $3 AND feeder_location_id = $4
             RETURNING id, epoch_date, slot_id, feeder_location_id, slot_dispensed_feed, slot_start_time, slot_end_time, updated_by`,
            [slotDispensedFeed, frameId, String(slotId), feederLocationId]
        );
        const frame = frameResult.rows[0];
        if (!frame) {
            await client.query('ROLLBACK');
            return { frame: null, aggRows: [] };
        }
        const modeStartTime = toEpochDate(frame.slot_start_time);
        let aggResult = await client.query(
            `UPDATE iot.feeder_readings_timewise_agg_sync
             SET dispensed_feed = $1, total_feed = $1, updated_at = CURRENT_TIMESTAMP
             WHERE slot_id = $2 AND feeder_location_id = $3 AND mode_start_time = $4::timestamptz
             RETURNING slot_id, feeder_location_id, mode, mode_start_time, mode_end_time, dispensed_feed, total_feed`,
            [slotDispensedFeed, slotId, feederLocationId, modeStartTime]
        );
        if (aggResult.rowCount === 0) {
            aggResult = await client.query(
                `UPDATE iot.feeder_readings_timewise_agg_sync
                 SET dispensed_feed = $1, total_feed = $1, updated_at = CURRENT_TIMESTAMP
                 WHERE slot_id = $2 AND feeder_location_id = $3
                   AND (SELECT COUNT(*) FROM iot.feeder_readings_timewise_agg_sync
                        WHERE slot_id = $2 AND feeder_location_id = $3) = 1
                 RETURNING slot_id, feeder_location_id, mode, mode_start_time, mode_end_time, dispensed_feed, total_feed`,
                [slotDispensedFeed, slotId, feederLocationId]
            );
        }
        await client.query('COMMIT');
        return { frame, aggRows: aggResult.rows };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

const buildTimeWindowClause = (tz) => {
    const tzClause = getSqlTimeZoneFromTimezone(tz); // "AT TIME ZONE '<tz>'" | ""
    return tzClause
        ? `epoch_date >= ($2::timestamp ${tzClause}) AND epoch_date < ($3::timestamp ${tzClause})`
        : `epoch_date >= $2::timestamptz AND epoch_date < $3::timestamptz`;
};

export const getFeederHourDispenseFramesFromDB = async (feederLocationId, startTime, endTime, tz = "") => {
    try {
        const sql = `
            SELECT
                device_id               AS "deviceId",
                rssi,
                device_type             AS "deviceType",
                fdc_fw_version          AS "fdcFwVersion",
                epoch,
                epoch_date              AS "epochDate",
                tz,
                feeder_location_id      AS "feederLocationId",
                pond_id                 AS "pondId",
                farm_id                 AS "farmId",
                zone_id                 AS "zoneId",
                frame_type              AS "frameType",
                frame_rsn               AS "frameRsn",
                hour_of_day             AS "hourOfDay",
                hour_feed               AS "hourFeed",
                operation_mode          AS "operationMode",
                dispensed_feed_by_mode  AS "dispensedFeedByMode",
                schedule_id             AS "scheduleId",
                tdf_start_feed          AS "tdfStartFeed",
                tdf_end_feed            AS "tdfEndFeed",
                is_reboot               AS "isReboot",
                today_dispensed_feed    AS "todayDispensedFeed",
                today_expected_feed     AS "todayExpectedFeed",
                is_history              AS "isHistory"
            FROM iot.feeder_hour_dispense_readings
            WHERE feeder_location_id = $1
              AND ${buildTimeWindowClause(tz)}
            ORDER BY epoch_date ASC;
        `;
        const result = await pool.query(sql, [feederLocationId, startTime, endTime]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFeederSlotDispenseFramesFromDB = async (feederLocationId, startTime, endTime, tz = "") => {
    try {
        const sql = `
            SELECT
                device_id               AS "deviceId",
                rssi,
                device_type             AS "deviceType",
                fdc_fw_version          AS "fdcFwVersion",
                epoch,
                epoch_date              AS "epochDate",
                tz,
                feeder_location_id      AS "feederLocationId",
                pond_id                 AS "pondId",
                farm_id                 AS "farmId",
                zone_id                 AS "zoneId",
                frame_type              AS "frameType",
                frame_rsn               AS "frameRsn",
                slot_id                 AS "slotId",
                slot_dispensed_feed     AS "slotDispensedFeed",
                feed_dispensed          AS "feedDispensed",
                slot_start_time         AS "slotStartTime",
                slot_end_time           AS "slotEndTime",
                schedule_id             AS "scheduleId",
                tdf_start_feed          AS "tdfStartFeed",
                tdf_end_feed            AS "tdfEndFeed",
                is_reboot               AS "isReboot",
                today_dispensed_feed    AS "todayDispensedFeed",
                today_expected_feed     AS "todayExpectedFeed",
                is_history              AS "isHistory"
            FROM iot.feeder_slot_dispense_readings
            WHERE feeder_location_id = $1
              AND ${buildTimeWindowClause(tz)}
            ORDER BY epoch_date ASC;
        `;
        const result = await pool.query(sql, [feederLocationId, startTime, endTime]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFeederOnOffFramesFromDB = async (feederLocationId, startTime, endTime, tz = "") => {
    try {
        const sql = `
            SELECT
                device_id               AS "deviceId",
                rssi,
                device_type             AS "deviceType",
                fw_version              AS "fwVersion",
                fdc_fw_version          AS "fdcFwVersion",
                epoch,
                epoch_date              AS "epochDate",
                tz,
                feeder_location_id      AS "feederLocationId",
                pond_id                 AS "pondId",
                farm_id                 AS "farmId",
                zone_id                 AS "zoneId",
                frame_type              AS "frameType",
                frame_rsn               AS "frameRsn",
                current_state           AS "currentState",
                previous_state          AS "previousState",
                feeder_status           AS "feederStatus",
                prev_feeder_status      AS "prevFeederStatus",
                on_off_by               AS "onOffBy",
                change_src              AS "changeSrc",
                is_reboot               AS "isReboot",
                is_history              AS "isHistory"
            FROM iot.feeder_on_off_readings
            WHERE feeder_location_id = $1
              AND ${buildTimeWindowClause(tz)}
            ORDER BY epoch_date ASC;
        `;
        const result = await pool.query(sql, [feederLocationId, startTime, endTime]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
