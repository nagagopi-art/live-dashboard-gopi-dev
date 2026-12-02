import { pool } from '../db_context.js';
import { logger } from '../../logger.js';

const COLS = `
    id,
    TO_CHAR(date, 'YYYY-MM-DD') AS "date",
    tank_id AS "tankId",
    tank_name AS "tankName",
    quantity,
    sample_weight_1 AS "sampleWeight1",
    sample_weight_2 AS "sampleWeight2",
    created_at AS "createdAt",
    updated_at AS "updatedAt"
`;

export const createPopCountInDB = async (data) => {
    try {
        const { date, tankId, tankName, quantity, sampleWeight1, sampleWeight2 } = data;
        const result = await pool.query(`
            INSERT INTO hatchery.pop_count (date, tank_id, tank_name, quantity, sample_weight_1, sample_weight_2)
            VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING ${COLS}
        `, [date, tankId, tankName, quantity, sampleWeight1 ?? null, sampleWeight2 ?? null]);
        return result.rows[0];
    } catch (error) {
        logger.error(`createPopCountInDB: ${error.message}`);
        throw error;
    }
};

export const getPopCountFromDB = async ({ tankId, date, limit, offset } = {}) => {
    try {
        const params = [];
        const conditions = [];
        if (tankId !== undefined) conditions.push(`tank_id = $${params.push(tankId)}`);
        if (date) conditions.push(`date = $${params.push(date)}`);
        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const paginate = limit !== undefined && offset !== undefined;
        const base = `SELECT ${COLS} FROM hatchery.pop_count ${where} ORDER BY date DESC, created_at DESC`;
        if (paginate) {
            const dataParams = [...params, limit, offset];
            const [countRes, dataRes] = await Promise.all([
                pool.query(`SELECT COUNT(*) FROM hatchery.pop_count ${where}`, params),
                pool.query(`${base} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, dataParams),
            ]);
            return { total: parseInt(countRes.rows[0].count), data: dataRes.rows };
        }
        const dataRes = await pool.query(base, params);
        return dataRes.rows;
    } catch (error) {
        logger.error(`getPopCountFromDB: ${error.message}`);
        throw error;
    }
};

export const getPopCountByIdFromDB = async (id) => {
    try {
        const result = await pool.query(
            `SELECT ${COLS} FROM hatchery.pop_count WHERE id = $1`,
            [id]
        );
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`getPopCountByIdFromDB: ${error.message}`);
        throw error;
    }
};

export const updatePopCountInDB = async (id, data) => {
    try {
        const fieldMap = {
            date: 'date',
            tankId: 'tank_id',
            tankName: 'tank_name',
            quantity: 'quantity',
            sampleWeight1: 'sample_weight_1',
            sampleWeight2: 'sample_weight_2',
        };
        const setClauses = [];
        const values = [];
        let idx = 1;
        for (const [key, col] of Object.entries(fieldMap)) {
            if (data[key] !== undefined) {
                setClauses.push(`${col} = $${idx++}`);
                values.push(data[key]);
            }
        }
        if (setClauses.length === 0) return null;
        values.push(id);
        const result = await pool.query(`
            UPDATE hatchery.pop_count
            SET ${setClauses.join(', ')}, updated_at = now()
            WHERE id = $${idx}
            RETURNING ${COLS}
        `, values);
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`updatePopCountInDB: ${error.message}`);
        throw error;
    }
};

export const deletePopCountFromDB = async (id) => {
    try {
        const result = await pool.query(
            `DELETE FROM hatchery.pop_count WHERE id = $1 RETURNING id, tank_id AS "tankId", date`,
            [id]
        );
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`deletePopCountFromDB: ${error.message}`);
        throw error;
    }
};
