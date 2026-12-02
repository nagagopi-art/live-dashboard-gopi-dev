// Reads/writes iot.feeder_hopper_status_daily -- the durable per-(date,
// feeder) snapshot of whether a feeder's hopper still had feed by the end
// of its farm's feeding day. See migrations/feeder_hopper_status_daily.sql
// for the schema and workers/cron/feeder-hopper-status-daily.js for how rows
// are computed (first iot.feeder_readings row after the farm's scheduled
// last slot of the day, keyed off that reading's feed_dispensed flag).

import { logger } from '../logger.js';
import { pool } from './db_context.js';

// Upserts one row per (report_date, feeder_location_id). Idempotent -- safe
// to re-run for a date that was already saved (e.g. a backfill).
export const upsertFeederHopperStatusDaily = async (rows) => {
    const usable = (rows || []).filter(r => r.reportDate && r.farmId && r.feederLocationId);
    if (usable.length === 0) return 0;

    const cols = [
        'report_date', 'farm_id', 'feeder_location_id', 'pond_id', 'device_id',
        'epoch', 'epoch_date', 'feed_dispensed', 'is_hopper_empty',
    ];
    const values = [];
    const tuples = [];
    let p = 1;
    for (const r of usable) {
        const rowVals = [
            r.reportDate, r.farmId, r.feederLocationId, r.pondId ?? null, r.deviceId ?? null,
            r.epoch ?? null, r.epochDate ?? null,
            r.feedDispensed ?? null, r.isHopperEmpty ?? null,
        ];
        tuples.push('(' + rowVals.map(() => `$${p++}`).join(',') + ')');
        values.push(...rowVals);
    }
    const updateSet = cols
        .filter(c => !['report_date', 'feeder_location_id'].includes(c))
        .map(c => `${c} = EXCLUDED.${c}`).join(', ');

    try {
        const sql = `INSERT INTO iot.feeder_hopper_status_daily (${cols.join(', ')}) VALUES ${tuples.join(', ')}
            ON CONFLICT (report_date, feeder_location_id)
            DO UPDATE SET ${updateSet}, updated_at = CURRENT_TIMESTAMP`;
        await pool.query(sql, values);
        return usable.length;
    } catch (error) {
        logger.error(`upsertFeederHopperStatusDaily failed: ${error.message}`);
        throw error;
    }
};

// Every feeder row in [startDate, endDate] (inclusive), optionally scoped to
// one farm -- for callers that need a lookup by (feederLocationId, date)
// across a date range rather than a single day (e.g.
// getModewiseFeedByZonesAndPonds in api/feeder-sensor.js). report_date is
// cast to text so the driver hands back a plain 'YYYY-MM-DD' string instead
// of a JS Date -- pg's date parser builds that Date at the process's local
// midnight, which shifts the printed/compared value by a day once the
// process's TZ isn't UTC.
export const getFeederHopperStatusDailyRangeFromDB = async (startDate, endDate, farmId) => {
    const conditions = ['report_date >= $1::date', 'report_date <= $2::date'];
    const params = [startDate, endDate];
    if (farmId) {
        params.push(farmId);
        conditions.push(`farm_id = $${params.length}`);
    }

    try {
        const { rows } = await pool.query(`
            SELECT
                report_date::text  AS "reportDate",
                farm_id             AS "farmId",
                feeder_location_id  AS "feederLocationId",
                is_hopper_empty     AS "isHopperEmpty"
            FROM iot.feeder_hopper_status_daily
            WHERE ${conditions.join(' AND ')}
        `, params);
        return rows;
    } catch (error) {
        logger.error(`getFeederHopperStatusDailyRangeFromDB failed: ${error.message}`);
        throw error;
    }
};

// Every feeder row for report_date, optionally scoped to one farm.
export const getFeederHopperStatusDailyFromDB = async (date, farmId) => {
    const conditions = ['report_date = $1::date'];
    const params = [date];
    if (farmId) {
        params.push(farmId);
        conditions.push(`farm_id = $${params.length}`);
    }

    try {
        const { rows } = await pool.query(`
            SELECT
                report_date            AS "reportDate",
                farm_id                 AS "farmId",
                feeder_location_id      AS "feederLocationId",
                pond_id                 AS "pondId",
                device_id               AS "deviceId",
                epoch                   AS "epoch",
                epoch_date              AS "epochDate",
                feed_dispensed          AS "feedDispensed",
                is_hopper_empty         AS "isHopperEmpty",
                updated_at              AS "updatedAt"
            FROM iot.feeder_hopper_status_daily
            WHERE ${conditions.join(' AND ')}
            ORDER BY farm_id, feeder_location_id
        `, params);
        return rows;
    } catch (error) {
        logger.error(`getFeederHopperStatusDailyFromDB failed: ${error.message}`);
        throw error;
    }
};
