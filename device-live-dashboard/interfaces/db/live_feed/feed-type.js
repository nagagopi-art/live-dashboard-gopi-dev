import { logger } from '../../logger.js';
import { pool } from '../db_context.js';

const RETURNING_COLS = `id, farm_id, feed_name, calibration, created_at, updated_at`;

const SELECT_COLS = `id, farm_id, feed_name, calibration, created_at, updated_at`;

export const createFeedTypeToDB = async (farmId, feedName, calibration) => {
    try {
        const sql = `
            INSERT INTO live_feed.feed_type (farm_id, feed_name, calibration)
            VALUES ($1, $2, $3)
            RETURNING ${RETURNING_COLS}
        `;
        const result = await pool.query(sql, [farmId, feedName, calibration]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFeedTypesFromDB = async (farmId = null) => {
    try {
        let sql = `SELECT ${SELECT_COLS} FROM live_feed.feed_type`;
        let params = [];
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

export const getFeedTypeByIdFromDB = async (id) => {
    try {
        const sql = `
            SELECT ${SELECT_COLS} FROM live_feed.feed_type
            WHERE id = $1
        `;
        const result = await pool.query(sql, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateFeedTypeToDB = async (id, farmId, feedName, calibration) => {
    try {
        const sql = `
            UPDATE live_feed.feed_type
            SET farm_id = $1, feed_name = $2, calibration = $3, updated_at = CURRENT_TIMESTAMP
            WHERE id = $4
            RETURNING ${RETURNING_COLS}
        `;
        const result = await pool.query(sql, [farmId, feedName, calibration, id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const deleteFeedTypeFromDB = async (id) => {
    try {
        const sql = `
            DELETE FROM live_feed.feed_type
            WHERE id = $1
            RETURNING ${RETURNING_COLS}
        `;
        const result = await pool.query(sql, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
