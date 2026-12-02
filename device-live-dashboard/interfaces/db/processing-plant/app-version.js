
import { pool } from '../db_context.js'
import { logger } from '../../logger.js'

export const upsertAppVersionToDB = async (platform, version) => {
    try {
        const sql = `
            INSERT INTO processing_plant.app_versions (
                platform, version
            ) 
            VALUES ($1, $2)
            ON CONFLICT (platform) 
            DO UPDATE SET 
                version = EXCLUDED.version,
                updated_at = CURRENT_TIMESTAMP
            RETURNING *;
        `;
        const result = await pool.query(sql, [platform, version]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getAppVersionFromDB = async (platform) => {
    try {
        const sql = `
            SELECT 
                platform,
                version ,
                created_at AS "createdAt",
                updated_at AS "updatedAt"
            FROM processing_plant.app_versions
            ${platform ? "WHERE platform = $1" : ""};
        `;
        const result = await pool.query(sql, platform ? [platform] : []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
