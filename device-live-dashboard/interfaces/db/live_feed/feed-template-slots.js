import { logger } from '../../logger.js';
import { pool } from '../db_context.js';

export const createFeedTemplateSlotToDB = async (feedTemplateId, feedRatio, startTime, endTime) => {
    try {
        const sql = `
            INSERT INTO live_feed.feed_template_slots (feed_template_id, feed_ratio, start_time, end_time)
            VALUES ($1, $2, $3, $4)
            RETURNING *
        `;
        const result = await pool.query(sql, [feedTemplateId, feedRatio, startTime, endTime]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFeedTemplateSlotsFromDB = async (feedTemplateId = null) => {
    try {
        let sql = `
            SELECT s.* FROM live_feed.feed_template_slots s
            LEFT JOIN live_feed.feed_templates t ON s.feed_template_id = t.id
        `;
        let params = [];
        if (feedTemplateId) {
            sql += ` WHERE s.feed_template_id = $1`;
            params.push(feedTemplateId);
        }
        sql += ` ORDER BY CASE WHEN t.reset_time IS NOT NULL AND s.start_time < t.reset_time THEN 1 ELSE 0 END, s.start_time`;
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFeedTemplateSlotByIdFromDB = async (id) => {
    try {
        const sql = `
            SELECT * FROM live_feed.feed_template_slots
            WHERE id = $1
        `;
        const result = await pool.query(sql, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateFeedTemplateSlotToDB = async (id, feedTemplateId, feedRatio, startTime, endTime) => {
    try {
        const sql = `
            UPDATE live_feed.feed_template_slots
            SET feed_template_id = $1, feed_ratio = $2, start_time = $3, end_time = $4, updated_at = CURRENT_TIMESTAMP
            WHERE id = $5
            RETURNING *
        `;
        const result = await pool.query(sql, [feedTemplateId, feedRatio, startTime, endTime, id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const deleteFeedTemplateSlotFromDB = async (id) => {
    try {
        const sql = `
            DELETE FROM live_feed.feed_template_slots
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
