import { logger } from '../../logger.js';
import { pool } from '../db_context.js';

export const createFeederModeToDB = async (mode) => {
    try {
        const sql = `
            INSERT INTO live_feed.feeder_modes (mode)
            VALUES ($1)
            RETURNING *
        `;
        const result = await pool.query(sql, [mode]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFeederModesFromDB = async () => {
    try {
        const sql = `
            SELECT * FROM live_feed.feeder_modes
            ORDER BY id
        `;
        const result = await pool.query(sql);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFeederModeByIdFromDB = async (id) => {
    try {
        const sql = `
            SELECT * FROM live_feed.feeder_modes
            WHERE id = $1
        `;
        const result = await pool.query(sql, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateFeederModeToDB = async (id, mode) => {
    try {
        const sql = `
            UPDATE live_feed.feeder_modes
            SET mode = $1, updated_at = CURRENT_TIMESTAMP
            WHERE id = $2
            RETURNING *
        `;
        const result = await pool.query(sql, [mode, id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const deleteFeederModeFromDB = async (id) => {
    try {
        const sql = `
            DELETE FROM live_feed.feeder_modes
            WHERE id = $1
            RETURNING *
        `;
        const result = await pool.query(sql, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
