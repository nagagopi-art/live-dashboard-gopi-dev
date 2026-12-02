import { logger } from '../../logger.js';
import { pool } from '../db_context.js';

export const getCurrentRunningRoutinesFromDB = async (farmId, date) => {
    try {
        const sql = `
            SELECT
                crr.pond_id          AS "pondId",
                crr.farm_id          AS "farmId",
                crr.pond_name        AS "pondName",
                TO_CHAR(crr.date, 'YYYY-MM-DD') AS "date",
                crr.routine_template_daily_id AS "routineTemplateDailyId"
            FROM live_aeration.current_running_routine crr
            WHERE crr.farm_id = $1
              AND crr.date = $2::date
            ORDER BY crr.pond_id
        `;
        const result = await pool.query(sql, [farmId, date]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
