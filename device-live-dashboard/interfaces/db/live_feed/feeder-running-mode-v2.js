import { logger } from '../../logger.js';
import { pool } from '../db_context.js';

// Given a set of feeder location ids and a farm-local routine date, returns the
// subset that has a routine assigned for that date (a live_feed.feeder_running_mode row).
export const getFeederLocationIdsWithRunningModeFromDB = async (feederLocationIds, date) => {
    try {
        if (!feederLocationIds?.length) return [];
        const sql = `
            SELECT DISTINCT feeder_location_id
            FROM live_feed.feeder_running_mode
            WHERE feeder_location_id = ANY($1) AND date = $2
        `;
        const result = await pool.query(sql, [feederLocationIds, date]);
        return result.rows.map(row => row.feeder_location_id);
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Re-syncs live_feed.daily_routine_feeder_slots.is_active for the given feeders on a
// routine date: a feeder slot is active only when its parent daily_routine_slots row is
// active AND the feeder itself is currently active. Called after a feeder location is
// (de)activated so its per-feeder routine slots reflect the new feeder status.
export const syncFeederRoutineSlotsActiveStateFromDB = async (feederLocationIds, date, feederIsActive) => {
    try {
        if (!feederLocationIds?.length) return 0;
        const sql = `
            UPDATE live_feed.daily_routine_feeder_slots drfs
            SET is_active = ($3::boolean AND drs.is_active),
                updated_at = CURRENT_TIMESTAMP
            FROM live_feed.daily_routine_slots drs
            WHERE drfs.routine_slot_id = drs.id
              AND drfs.feeder_location_id = ANY($1)
              AND drfs.date = $2::date
        `;
        const result = await pool.query(sql, [feederLocationIds, date, feederIsActive]);
        return result.rowCount;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFeederRunningModeByZoneFromDB = async (zoneId, date) => {
    try {
        const sql = `
            SELECT DISTINCT ON (zone_id) mode
            FROM live_feed.feeder_running_mode
            WHERE zone_id = $1 AND date = $2
            ORDER BY zone_id, updated_at DESC
        `;
        const result = await pool.query(sql, [zoneId, date]);
        return result.rows[0]?.mode || "";
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Latest running mode per pond scope for a farm routine date: one row per (pond, zone),
// pond-level rows (zone_id NULL) collapse into a single group.
export const getPondRunningModesFromDB = async (farmId, date) => {
    try {
        const sql = `
            SELECT DISTINCT ON (pond_id, COALESCE(zone_id, ''))
                pond_id AS "pondId",
                zone_id AS "zoneId",
                mode
            FROM live_feed.feeder_running_mode
            WHERE farm_id = $1 AND date = $2
            ORDER BY pond_id, COALESCE(zone_id, ''), updated_at DESC
        `;
        const result = await pool.query(sql, [farmId, date]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFeederRunningModesFromDB = async (farmId, date) => {
    try {
        const sql = `
            SELECT DISTINCT ON (frm.zone_id)
                frm.tenant_id AS "tenantId",
                frm.farm_id AS "farmId",
                frm.pond_id AS "pondId",
                frm.zone_id AS "zoneId",
                TO_CHAR(frm.date::date, 'YYYY-MM-DD') AS "date",
                frm.mode,
                frm.routine_template_daily_id AS "routineTemplateDailyId",
                dhc.control_algorithm AS "controlAlgorithm",
                dhc.feed_rate_down_percentage AS "feedRateDownPercentage",
                dhc.feed_rate_up_percentage AS "feedRateUpPercentage",
                dhc.control_mode AS "controlMode",
                dhc.calling_feed_rate_offset AS "callingFeedRateOffset",
                zone_rate.current_feed_rate AS "currentFeedRate",
                zone_rate.current_esf AS "currentEsf",
                zone_rate.current_feed_interval AS "currentFeedInterval",
                COALESCE(zfs.is_pause, false) AS "isPause",
                COALESCE(zfs.is_static_feedrate, false) AS "isStaticFeedrate"
            FROM live_feed.feeder_running_mode frm
            LEFT JOIN live_feed.daily_hydrophone_controlls dhc
                ON dhc.routine_template_daily_id = frm.routine_template_daily_id
            LEFT JOIN live_feed.zone_feeding_status zfs
                ON zfs.zone_id = frm.zone_id AND zfs.date = frm.date
            LEFT JOIN LATERAL (
                -- ESF / feed interval are taken from the same feeder slot that has the max feed rate
                SELECT
                    ROUND(drfs.feed_rate::numeric, 2)::float AS current_feed_rate,
                    drfs.esf AS current_esf,
                    drfs.feed_interval AS current_feed_interval
                FROM live_feed.daily_routine_slots drs
                JOIN live_feed.daily_routine_feeder_slots drfs ON drfs.routine_slot_id = drs.id
                WHERE drs.routine_template_daily_id = frm.routine_template_daily_id
                    AND drfs.zone_id = frm.zone_id
                ORDER BY drfs.feed_rate DESC NULLS LAST
                LIMIT 1
            ) zone_rate ON true
            WHERE frm.farm_id = $1 AND frm.date = $2 AND frm.zone_id IS NOT NULL
            ORDER BY frm.zone_id
        `;
        const result = await pool.query(sql, [farmId, date]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Upserts the zone's pause / static feed rate flags for a routine date; a flag left null keeps its value.
export const upsertZoneFeedingStatusInDB = async (zoneId, date, isPause, isStaticFeedrate) => {
    try {
        const sql = `
            INSERT INTO live_feed.zone_feeding_status AS zfs (zone_id, date, is_pause, is_static_feedrate)
            VALUES ($1, $2, COALESCE($3::boolean, false), COALESCE($4::boolean, false))
            ON CONFLICT (zone_id, date) DO UPDATE SET
                is_pause = COALESCE($3::boolean, zfs.is_pause),
                is_static_feedrate = COALESCE($4::boolean, zfs.is_static_feedrate),
                updated_at = CURRENT_TIMESTAMP
            RETURNING
                zone_id AS "zoneId",
                TO_CHAR(date, 'YYYY-MM-DD') AS "date",
                is_pause AS "isPause",
                is_static_feedrate AS "isStaticFeedrate"
        `;
        const result = await pool.query(sql, [zoneId, date, isPause ?? null, isStaticFeedrate ?? null]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getZoneFeedingStatusFromDB = async (zoneId, date) => {
    try {
        const sql = `
            SELECT is_pause AS "isPause", is_static_feedrate AS "isStaticFeedrate"
            FROM live_feed.zone_feeding_status
            WHERE zone_id = $1 AND date = $2
        `;
        const result = await pool.query(sql, [zoneId, date]);
        return result.rows[0] || { isPause: false, isStaticFeedrate: false };
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
