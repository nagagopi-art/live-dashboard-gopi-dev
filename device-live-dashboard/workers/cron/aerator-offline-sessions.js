import 'dotenv/config';
import { pool } from "../../interfaces/db/db_context.js";
import { logger } from "../../interfaces/logger.js";

// Recomputes iot.aerator_sessions from iot.aerator_activity_15min.
// See aggregations/aerator-offline-sessions-view.sql for the view, table and function.
export const computeAeratorSessionsJob = async () => {
    try {
        await pool.query(`SELECT iot.compute_aerator_sessions('1 day')`);
        console.log('Aerator sessions computed successfully...');
    } catch (error) {
        logger.error(error);
    }
};
