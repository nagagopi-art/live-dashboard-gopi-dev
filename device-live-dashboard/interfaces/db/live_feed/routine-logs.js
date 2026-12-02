import { logger } from '../../logger.js';
import { pool } from '../db_context.js';
import { getRoutineTemplateDailyFromDB } from './routine-template-daily.js';

export const logRoutineTemplateDaily = async (routineTemplateDailyId, action, userId, userName) => {
    try {
        if (!routineTemplateDailyId || !action) {
            throw new Error('routineTemplateDailyId, action, userId, and userName are required');
        }

        const routineData = await getRoutineTemplateDailyFromDB(routineTemplateDailyId);
        
        if (!routineData) {
            throw new Error(`Routine template daily with id ${routineTemplateDailyId} not found`);
        }

        const insertQuery = `
            INSERT INTO live_feed.routine_logs 
            (mode, level, pond_id, zone_id, user_id, user_name, date, action, data)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            RETURNING id
        `;

        const result = await pool.query(insertQuery, [
            routineData.mode,
            routineData.level,
            routineData.pondId,
            routineData.zoneId,
            userId ??  '',
            userName ?? 'Admin',
            routineData.routineDate,
            action,
            JSON.stringify(routineData)
        ]);

        logger.info(`Routine log created with id: ${result.rows[0].id} for action: ${action}`);
        
        return result.rows[0].id;
    } catch (error) {
        logger.error(`Error logging routine template daily: ${error.message}`);
        throw error;
    }
};
