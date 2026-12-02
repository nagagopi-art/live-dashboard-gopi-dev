import { logger } from '../../logger.js';
import { pool } from '../db_context.js';

const COLS = `
    id,
    farm_id    AS "farmId",
    name,
    condition,
    value,
    min_value  AS "minValue",
    max_value  AS "maxValue",
    sequence,
    created_at AS "createdAt",
    updated_at AS "updatedAt"
`;

export const createDoRuleToDB = async ({ farmId, name, condition, value = null, minValue = null, maxValue = null, sequence = [] }) => {
    try {
        const sql = `
            INSERT INTO live_aeration.do_rules (farm_id, name, condition, value, min_value, max_value, sequence)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            RETURNING ${COLS}
        `;
        const result = await pool.query(sql, [farmId, name, condition, value, minValue, maxValue, sequence]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getDoRulesFromDB = async (farmId = null) => {
    try {
        let sql = `SELECT ${COLS} FROM live_aeration.do_rules`;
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

export const getDoRuleByIdFromDB = async (id) => {
    try {
        const sql = `SELECT ${COLS} FROM live_aeration.do_rules WHERE id = $1`;
        const result = await pool.query(sql, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateDoRuleToDB = async (id, { farmId, name, condition, value = null, minValue = null, maxValue = null, sequence = [] }) => {
    try {
        const sql = `
            UPDATE live_aeration.do_rules
            SET
                farm_id    = $1,
                name       = $2,
                condition  = $3,
                value      = $4,
                min_value  = $5,
                max_value  = $6,
                sequence   = $7,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $8
            RETURNING ${COLS}
        `;
        const result = await pool.query(sql, [farmId, name, condition, value, minValue, maxValue, sequence, id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const deleteDoRuleFromDB = async (id) => {
    try {
        const sql = `
            DELETE FROM live_aeration.do_rules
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
