import { logger } from '../../logger.js';
import { pool } from '../db_context.js';

export const createHydrophoneControlToDB = async (feedTemplateId, increasePercentage, episodeDuration, breakDuration, initialCycleSpinDuration, initialCycleIntervalDuration, cycleThreshold, callingThreshold, trendDecisionCycles, callingSpinDuration, callingInterval, controlAlgorithm, feedRateDownPercentage = 0, feedRateUpPercentage = 0, controlMode = 'custom', callingFeedRateOffset = 0) => {
    try {
        const sql = `
            INSERT INTO live_feed.hydrophone_controlls (feed_template_id, increase_percentage, episode_duration, break_duration, initial_cycle_spin_duration, initial_cycle_interval_duration, cycle_threshold, calling_threshold, trend_decision_cycles, calling_spin_duration, calling_interval, control_algorithm, feed_rate_down_percentage, feed_rate_up_percentage, control_mode, calling_feed_rate_offset)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
            RETURNING *
        `;
        const result = await pool.query(sql, [feedTemplateId, increasePercentage, episodeDuration, breakDuration, initialCycleSpinDuration, initialCycleIntervalDuration, cycleThreshold, callingThreshold, trendDecisionCycles, callingSpinDuration, callingInterval, JSON.stringify(controlAlgorithm), feedRateDownPercentage, feedRateUpPercentage, controlMode, callingFeedRateOffset]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getHydrophoneControlsFromDB = async (feedTemplateId = null) => {
    try {
        let sql = `
            SELECT * FROM live_feed.hydrophone_controlls
        `;
        let params = [];
        if (feedTemplateId) {
            sql += ` WHERE feed_template_id = $1`;
            params.push(feedTemplateId);
        }
        sql += ` ORDER BY id`;
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getHydrophoneControlByIdFromDB = async (id) => {
    try {
        const sql = `
            SELECT * FROM live_feed.hydrophone_controlls
            WHERE id = $1
        `;
        const result = await pool.query(sql, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateHydrophoneControlToDB = async (id, feedTemplateId, increasePercentage, episodeDuration, breakDuration, initialCycleSpinDuration, initialCycleIntervalDuration, cycleThreshold, callingThreshold, trendDecisionCycles, callingSpinDuration, callingInterval, controlAlgorithm, feedRateDownPercentage = 0, feedRateUpPercentage = 0, controlMode = 'custom', callingFeedRateOffset = 0) => {
    try {
        const sql = `
            UPDATE live_feed.hydrophone_controlls
            SET feed_template_id = $1, increase_percentage = $2, episode_duration = $3, break_duration = $4, initial_cycle_spin_duration = $5, initial_cycle_interval_duration = $6, cycle_threshold = $7, calling_threshold = $8, trend_decision_cycles = $9, calling_spin_duration = $10, calling_interval = $11, control_algorithm = $12, feed_rate_down_percentage = $13, feed_rate_up_percentage = $14, control_mode = $15, calling_feed_rate_offset = $16, updated_at = CURRENT_TIMESTAMP
            WHERE id = $17
            RETURNING *
        `;
        const result = await pool.query(sql, [feedTemplateId, increasePercentage, episodeDuration, breakDuration, initialCycleSpinDuration, initialCycleIntervalDuration, cycleThreshold, callingThreshold, trendDecisionCycles, callingSpinDuration, callingInterval, JSON.stringify(controlAlgorithm), feedRateDownPercentage, feedRateUpPercentage, controlMode, callingFeedRateOffset, id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const deleteHydrophoneControlFromDB = async (id) => {
    try {
        const sql = `
            DELETE FROM live_feed.hydrophone_controlls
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
