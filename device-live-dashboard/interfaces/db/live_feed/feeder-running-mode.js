import { logger } from '../../logger.js';
import { pool } from '../db_context.js';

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
                dhc.calling_feed_rate_offset AS "callingFeedRateOffset",
                zone_rate.current_feed_rate AS "currentFeedRate"
            FROM live_feed.feeder_running_mode frm
            LEFT JOIN live_feed.daily_hydrophone_controlls dhc
                ON dhc.routine_template_daily_id = frm.routine_template_daily_id
            LEFT JOIN LATERAL (
                SELECT ROUND(MAX(drfs.feed_rate)::numeric, 2)::float AS current_feed_rate
                FROM live_feed.daily_routine_slots drs
                JOIN live_feed.daily_routine_feeder_slots drfs ON drfs.routine_slot_id = drs.id
                WHERE drs.routine_template_daily_id = frm.routine_template_daily_id
                    AND drfs.zone_id = frm.zone_id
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
