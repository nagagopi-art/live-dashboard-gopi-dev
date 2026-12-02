import { logger } from '../../logger.js';
import { pool } from '../db_context.js';

const COLS = `
    id,
    farm_id   AS "farmId",
    name,
    sequence,
    created_at AS "createdAt",
    updated_at AS "updatedAt"
`;

export const createAerationConfigToDB = async ({ farmId, name, sequence = [] }) => {
    try {
        const sql = `
            INSERT INTO live_aeration.aeration_configs (farm_id, name, sequence)
            VALUES ($1, $2, $3)
            RETURNING ${COLS}
        `;
        const result = await pool.query(sql, [farmId, name, sequence]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getAerationConfigsFromDB = async (farmId = null) => {
    try {
        let sql = `SELECT ${COLS} FROM live_aeration.aeration_configs`;
        const params = [];
        if (farmId) {
            sql += ` WHERE farm_id = $1`;
            params.push(farmId);
        }
        sql += ` ORDER BY id`;
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getAerationConfigByIdFromDB = async (id) => {
    try {
        const sql = `SELECT ${COLS} FROM live_aeration.aeration_configs WHERE id = $1`;
        const result = await pool.query(sql, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateAerationConfigToDB = async (id, { farmId, name, sequence = [] }) => {
    try {
        const sql = `
            UPDATE live_aeration.aeration_configs
            SET
                farm_id    = $1,
                name       = $2,
                sequence   = $3,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $4
            RETURNING ${COLS}
        `;
        const result = await pool.query(sql, [farmId, name, sequence, id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const deleteAerationConfigFromDB = async (id) => {
    try {
        const sql = `
            DELETE FROM live_aeration.aeration_configs
            WHERE id = $1
            RETURNING ${COLS}
        `;
        const result = await pool.query(sql, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
