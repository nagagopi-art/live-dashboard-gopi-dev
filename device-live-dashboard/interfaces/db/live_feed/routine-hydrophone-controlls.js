import { logger } from '../../logger.js';
import { pool } from '../db_context.js';

export const createRoutineHydrophoneControlToDB = async (routineTemplateId, increasePercentage, episodeDuration, breakDuration, initialCycleSpinDuration, initialCycleIntervalDuration, cycleThreshold, callingThreshold, callingSpinDuration, callingInterval, controlAlgorithm, trendDecisionCycles = 5, feedRateDownPercentage = 0, feedRateUpPercentage = 0, callingFeedRateOffset = 0) => {
    try {
        const sql = `
            INSERT INTO live_feed.routine_hydrophone_controlls (routine_template_id, increase_percentage, episode_duration, break_duration, initial_cycle_spin_duration, initial_cycle_interval_duration, cycle_threshold, calling_threshold, calling_spin_duration, calling_interval, control_algorithm, trend_decision_cycles, feed_rate_down_percentage, feed_rate_up_percentage, calling_feed_rate_offset)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
            RETURNING *
        `;
        const result = await pool.query(sql, [routineTemplateId, increasePercentage, episodeDuration, breakDuration, initialCycleSpinDuration, initialCycleIntervalDuration, cycleThreshold, callingThreshold, callingSpinDuration, callingInterval, JSON.stringify(controlAlgorithm), trendDecisionCycles, feedRateDownPercentage, feedRateUpPercentage, callingFeedRateOffset]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getRoutineHydrophoneControlByRoutineTemplateIdFromDB = async (routineTemplateId) => {
    try {
        const sql = `
            SELECT * FROM live_feed.routine_hydrophone_controlls
            WHERE routine_template_id = $1
            LIMIT 1
        `;
        const result = await pool.query(sql, [routineTemplateId]);
        return result.rows[0] || null;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateRoutineHydrophoneControlToDB = async (routineTemplateId, increasePercentage, episodeDuration, breakDuration, initialCycleSpinDuration, initialCycleIntervalDuration, cycleThreshold, callingThreshold, callingSpinDuration, callingInterval, controlAlgorithm, trendDecisionCycles = 5, feedRateDownPercentage = 0, feedRateUpPercentage = 0, callingFeedRateOffset = 0) => {
    try {
        const sql = `
            UPDATE live_feed.routine_hydrophone_controlls
            SET increase_percentage = $1, episode_duration = $2, break_duration = $3, initial_cycle_spin_duration = $4, initial_cycle_interval_duration = $5, cycle_threshold = $6, calling_threshold = $7, calling_spin_duration = $8, calling_interval = $9, control_algorithm = $10, trend_decision_cycles = $11, feed_rate_down_percentage = $12, feed_rate_up_percentage = $13, calling_feed_rate_offset = $14, updated_at = CURRENT_TIMESTAMP
            WHERE routine_template_id = $15
            RETURNING *
        `;
        const result = await pool.query(sql, [increasePercentage, episodeDuration, breakDuration, initialCycleSpinDuration, initialCycleIntervalDuration, cycleThreshold, callingThreshold, callingSpinDuration, callingInterval, JSON.stringify(controlAlgorithm), trendDecisionCycles, feedRateDownPercentage, feedRateUpPercentage, callingFeedRateOffset, routineTemplateId]);
        return result.rows[0] || null;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const deleteRoutineHydrophoneControlToDB = async (routineTemplateId) => {
    try {
        const sql = `
            DELETE FROM live_feed.routine_hydrophone_controlls
            WHERE routine_template_id = $1
            RETURNING *
        `;
        const result = await pool.query(sql, [routineTemplateId]);
        return result.rows[0] || null;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
