import { logger } from '../../logger.js';
import { pool } from '../db_context.js';

export const createFeedTemplateToDB = async (tenantId, farmId, templateName, modeId, mode, feedTypeId, resetTime, isFixed = true) => {
    try {
        const sql = `
            INSERT INTO live_feed.feed_templates (tenant_id, farm_id, template_name, mode_id, mode, feed_type_id, reset_time, is_fixed)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            RETURNING *
        `;
        const result = await pool.query(sql, [tenantId, farmId, templateName, modeId, mode, feedTypeId, resetTime, isFixed]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFeedTemplatesFromDB = async (farmId = null, tenantId = null, modeId = null) => {
    try {
        let sql = `
            SELECT * FROM live_feed.feed_templates
        `;
        let params = [];
        let conditions = [];
        if (farmId) {
            conditions.push(`farm_id = $${params.length + 1}`);
            params.push(farmId);
        }
        if (tenantId) {
            conditions.push(`tenant_id = $${params.length + 1}`);
            params.push(tenantId);
        }
        if (modeId) {
            conditions.push(`mode_id = $${params.length + 1}`);
            params.push(modeId);
        }
        if (conditions.length > 0) {
            sql += ` WHERE ${conditions.join(' AND ')}`;
        }
        sql += ` ORDER BY id`;
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFeedTemplatesWithDetailsFromDB = async (farmId = null, modeId = null) => {
    try {
        let sql = `
            SELECT
                t.*,
                COALESCE((
                    SELECT JSON_AGG(jsonb_build_object(
                        'feedRatio', s.feed_ratio,
                        'startTime', s.start_time,
                        'endTime', s.end_time
                    ) ORDER BY CASE WHEN t.reset_time IS NOT NULL AND s.start_time < t.reset_time THEN 1 ELSE 0 END, s.start_time)
                    FROM live_feed.feed_template_slots s
                    WHERE s.feed_template_id = t.id
                ), '[]') AS slots,
                CASE WHEN c.id IS NOT NULL THEN jsonb_build_object(
                    'increasePercentage', c.increase_percentage,
                    'episodeDuration', c.episode_duration,
                    'breakDuration', c.break_duration,
                    'initialCycleSpinDuration', c.initial_cycle_spin_duration,
                    'initialCycleIntervalDuration', c.initial_cycle_interval_duration,
                    'cycleThreshold', c.cycle_threshold,
                    'callingThreshold', c.calling_threshold,
                    'trendDecisionCycles', c.trend_decision_cycles,
                    'callingSpinDuration', c.calling_spin_duration,
                    'callingInterval', c.calling_interval,
                    'controlAlgorithm', c.control_algorithm,
                    'feedRateDownPercentage', c.feed_rate_down_percentage,
                    'feedRateUpPercentage', c.feed_rate_up_percentage,
                    'controlMode', c.control_mode,
                    'callingFeedRateOffset', c.calling_feed_rate_offset
                ) ELSE null END AS controls
            FROM live_feed.feed_templates t
            LEFT JOIN live_feed.hydrophone_controlls c ON t.id = c.feed_template_id
        `;
        let params = [];
        let conditions = [];
        if (farmId) {
            conditions.push(`t.farm_id = $${params.length + 1}`);
            params.push(farmId);
        }
        if (modeId) {
            conditions.push(`t.mode_id = $${params.length + 1}`);
            params.push(modeId);
        }
        if (conditions.length > 0) {
            sql += ` WHERE ${conditions.join(' AND ')}`;
        }
        sql += ` GROUP BY t.id, c.id ORDER BY t.id`;
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFeedTemplateByIdFromDB = async (id) => {
    try {
        const sql = `
            SELECT * FROM live_feed.feed_templates
            WHERE id = $1
        `;
        const result = await pool.query(sql, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateFeedTemplateToDB = async (id, tenantId, farmId, templateName, modeId, mode, feedTypeId, resetTime, isFixed = true) => {
    try {
        const sql = `
            UPDATE live_feed.feed_templates
            SET tenant_id = $1, farm_id = $2, template_name = $3, mode_id = $4, mode = $5, feed_type_id = $6, reset_time = $7, is_fixed = $8, updated_at = CURRENT_TIMESTAMP
            WHERE id = $9
            RETURNING *
        `;
        const result = await pool.query(sql, [tenantId, farmId, templateName, modeId, mode, feedTypeId, resetTime, isFixed, id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFeedTemplateWithDetailsByIdFromDB = async (id) => {
    try {
        const sql = `
            SELECT
                t.*,
                COALESCE((
                    SELECT JSON_AGG(jsonb_build_object(
                        'feedRatio', s.feed_ratio,
                        'startTime', s.start_time,
                        'endTime', s.end_time
                    ) ORDER BY CASE WHEN t.reset_time IS NOT NULL AND s.start_time < t.reset_time THEN 1 ELSE 0 END, s.start_time)
                    FROM live_feed.feed_template_slots s
                    WHERE s.feed_template_id = t.id
                ), '[]') AS slots,
                CASE WHEN c.id IS NOT NULL THEN jsonb_build_object(
                    'increasePercentage', c.increase_percentage,
                    'episodeDuration', c.episode_duration,
                    'breakDuration', c.break_duration,
                    'initialCycleSpinDuration', c.initial_cycle_spin_duration,
                    'initialCycleIntervalDuration', c.initial_cycle_interval_duration,
                    'cycleThreshold', c.cycle_threshold,
                    'callingThreshold', c.calling_threshold,
                    'trendDecisionCycles', c.trend_decision_cycles,
                    'callingSpinDuration', c.calling_spin_duration,
                    'callingInterval', c.calling_interval,
                    'controlAlgorithm', c.control_algorithm,
                    'feedRateDownPercentage', c.feed_rate_down_percentage,
                    'feedRateUpPercentage', c.feed_rate_up_percentage,
                    'controlMode', c.control_mode,
                    'callingFeedRateOffset', c.calling_feed_rate_offset
                ) ELSE null END AS controls
            FROM live_feed.feed_templates t
            LEFT JOIN live_feed.hydrophone_controlls c ON t.id = c.feed_template_id
            WHERE t.id = $1
            GROUP BY t.id, c.id
        `;
        const result = await pool.query(sql, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const deleteFeedTemplateFromDB = async (id, currentDateStr) => {
    const client = await pool.connect();
    try {
        const targetResult = await client.query(
            `SELECT id, parent_template_id FROM live_feed.feed_templates WHERE id = $1`,
            [id]
        );
        if (targetResult.rows.length === 0) return { status: 'not_found' };

        // A version id only deletes that version; a base template id deletes it and all its versions.
        const isVersion = targetResult.rows[0].parent_template_id != null;
        const familyResult = await client.query(
            isVersion
                ? `SELECT id, template_name, version_number FROM live_feed.feed_templates WHERE id = $1`
                : `SELECT id, template_name, version_number FROM live_feed.feed_templates WHERE id = $1 OR parent_template_id = $1`,
            [id]
        );
        const familyIds = familyResult.rows.map(row => row.id);

        const inUseResult = await client.query(
            `SELECT DISTINCT feed_template_id
             FROM live_feed.routine_template
             WHERE feed_template_id = ANY($1::int[]) AND end_date >= $2::date`,
            [familyIds, currentDateStr]
        );
        if (inUseResult.rows.length > 0) {
            const inUseIds = new Set(inUseResult.rows.map(row => row.feed_template_id));
            const inUseTemplates = familyResult.rows.filter(row => inUseIds.has(row.id));
            return { status: 'in_use', templates: inUseTemplates };
        }

        await client.query('BEGIN');
        const deleteResult = await client.query(
            `DELETE FROM live_feed.feed_templates WHERE id = ANY($1::int[]) RETURNING *`,
            [familyIds]
        );
        await client.query('COMMIT');
        return { status: 'deleted', templates: deleteResult.rows };
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const deleteVersionedFeedTemplateFromDB = async (id, currentDateStr) => {
    try {
        const checkSql = `
            SELECT
                ft.parent_template_id AS "parentTemplateId",
                EXISTS(
                    SELECT 1 FROM live_feed.routine_template
                    WHERE feed_template_id = ft.id AND end_date >= $2::date
                ) AS "inUse"
            FROM live_feed.feed_templates ft
            WHERE ft.id = $1
        `;
        const check = await pool.query(checkSql, [id, currentDateStr]);
        if (check.rows.length === 0) return { status: 'not_found' };
        if (!check.rows[0].parentTemplateId) return { status: 'not_a_version' };
        if (check.rows[0].inUse) return { status: 'in_use' };

        const result = await pool.query(
            `DELETE FROM live_feed.feed_templates WHERE id = $1 RETURNING *`,
            [id]
        );
        return { status: 'deleted', template: result.rows[0] };
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const createCompleteFeedTemplateToDB = async (tenantId, farmId, templateName, modeId, mode, feedTypeId, slots, controls, resetTime, isFixed = true) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const templateSql = `
            INSERT INTO live_feed.feed_templates (tenant_id, farm_id, template_name, mode_id, mode, feed_type_id, reset_time, is_fixed)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            RETURNING *
        `;
        const templateResult = await client.query(templateSql, [tenantId, farmId, templateName, modeId, mode, feedTypeId, resetTime, isFixed]);
        const template = templateResult.rows[0];

        let slotsCreated = [];
        if (slots && Array.isArray(slots) && slots.length > 0) {
            const slotValues = slots.map(slot => `(${template.id}, ${slot.feedRatio || null}, ${slot.startTime}, ${slot.endTime})`).join(', ');
            const slotSql = `
                INSERT INTO live_feed.feed_template_slots (feed_template_id, feed_ratio, start_time, end_time)
                VALUES ${slotValues}
                RETURNING *
            `;
            const slotResult = await client.query(slotSql);
            slotsCreated = slotResult.rows.map(row => ({
                feedRatio: row.feed_ratio,
                startTime: row.start_time,
                endTime: row.end_time
            }));
        }

        let controlCreated = null;
        if (controls) {
            const { increasePercentage, episodeDuration, breakDuration, initialCycleSpinDuration, initialCycleIntervalDuration, cycleThreshold, callingThreshold, trendDecisionCycles, callingSpinDuration, callingInterval, controlAlgorithm, feedRateDownPercentage = 0, feedRateUpPercentage = 0, controlMode = 'custom', callingFeedRateOffset = 0 } = controls;
            if (increasePercentage !== undefined && episodeDuration !== undefined && breakDuration !== undefined && initialCycleSpinDuration !== undefined && initialCycleIntervalDuration !== undefined && cycleThreshold !== undefined && callingThreshold !== undefined && trendDecisionCycles !== undefined && callingSpinDuration !== undefined && callingInterval !== undefined && controlAlgorithm) {
                const controlSql = `
                    INSERT INTO live_feed.hydrophone_controlls (feed_template_id, increase_percentage, episode_duration, break_duration, initial_cycle_spin_duration, initial_cycle_interval_duration, cycle_threshold, calling_threshold, trend_decision_cycles, calling_spin_duration, calling_interval, control_algorithm, feed_rate_down_percentage, feed_rate_up_percentage, control_mode, calling_feed_rate_offset)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
                    RETURNING *
                `;
                const controlResult = await client.query(controlSql, [template.id, increasePercentage, episodeDuration, breakDuration, initialCycleSpinDuration, initialCycleIntervalDuration, cycleThreshold, callingThreshold, trendDecisionCycles, callingSpinDuration, callingInterval, JSON.stringify(controlAlgorithm), feedRateDownPercentage, feedRateUpPercentage, controlMode, callingFeedRateOffset]);
                controlCreated = {
                    increasePercentage: controlResult.rows[0].increase_percentage,
                    episodeDuration: controlResult.rows[0].episode_duration,
                    breakDuration: controlResult.rows[0].break_duration,
                    initialCycleSpinDuration: controlResult.rows[0].initial_cycle_spin_duration,
                    initialCycleIntervalDuration: controlResult.rows[0].initial_cycle_interval_duration,
                    cycleThreshold: controlResult.rows[0].cycle_threshold,
                    callingThreshold: controlResult.rows[0].calling_threshold,
                    trendDecisionCycles: controlResult.rows[0].trend_decision_cycles,
                    callingSpinDuration: controlResult.rows[0].calling_spin_duration,
                    callingInterval: controlResult.rows[0].calling_interval,
                    controlAlgorithm: controlResult.rows[0].control_algorithm,
                    feedRateDownPercentage: controlResult.rows[0].feed_rate_down_percentage,
                    feedRateUpPercentage: controlResult.rows[0].feed_rate_up_percentage,
                    controlMode: controlResult.rows[0].control_mode,
                    callingFeedRateOffset: controlResult.rows[0].calling_feed_rate_offset
                };
            }
        }

        await client.query('COMMIT');
        return { template, slots: slotsCreated, controls: controlCreated };
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const updateFeedTemplateNameToDB = async (id, templateName, resetTime) => {
    try {
        const sql = `
            UPDATE live_feed.feed_templates
            SET template_name = $1, reset_time = $2, updated_at = CURRENT_TIMESTAMP
            WHERE id = $3
            RETURNING *
        `;
        const result = await pool.query(sql, [templateName, resetTime, id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateCompleteFeedTemplateToDB = async (id, tenantId, farmId, templateName, modeId, mode, feedTypeId, slots, controls, resetTime, isFixed = true) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const templateSql = `
            UPDATE live_feed.feed_templates
            SET tenant_id = $1, farm_id = $2, template_name = $3, mode_id = $4, mode = $5, feed_type_id = $6, reset_time = $7, is_fixed = $8, updated_at = CURRENT_TIMESTAMP
            WHERE id = $9
            RETURNING *
        `;
        const templateResult = await client.query(templateSql, [tenantId, farmId, templateName, modeId, mode, feedTypeId, resetTime, isFixed, id]);
        const template = templateResult.rows[0];

        if (!template) {
            throw new Error('Feed template not found');
        }

        let slotsUpdated = [];
        if (slots && Array.isArray(slots) && slots.length > 0) {
            const existingSlotsSql = `SELECT id FROM live_feed.feed_template_slots WHERE feed_template_id = $1`;
            const existingSlotsResult = await client.query(existingSlotsSql, [id]);
            const existingSlotIds = new Set(existingSlotsResult.rows.map(row => row.id));

            const incomingSlotIds = new Set(slots.filter(slot => slot.id).map(slot => slot.id));

            const slotsToDelete = [...existingSlotIds].filter(id => !incomingSlotIds.has(id));
            if (slotsToDelete.length > 0) {
                const deleteSlotsSql = `DELETE FROM live_feed.feed_template_slots WHERE id = ANY($1) AND feed_template_id = $2`;
                await client.query(deleteSlotsSql, [slotsToDelete, id]);
            }

            for (const slot of slots) {
                if (slot.id) {
                    const updateSlotSql = `
                        UPDATE live_feed.feed_template_slots
                        SET feed_ratio = $1, start_time = $2, end_time = $3, updated_at = CURRENT_TIMESTAMP
                        WHERE id = $4 AND feed_template_id = $5
                        RETURNING *
                    `;
                    const updateResult = await client.query(updateSlotSql, [slot.feedRatio, slot.startTime, slot.endTime, slot.id, id]);
                    if (updateResult.rows.length > 0) {
                        slotsUpdated.push({
                            id: updateResult.rows[0].id,
                            feedRatio: updateResult.rows[0].feed_ratio,
                            startTime: updateResult.rows[0].start_time,
                            endTime: updateResult.rows[0].end_time
                        });
                    }
                } else {
                    const createSlotSql = `
                        INSERT INTO live_feed.feed_template_slots (feed_template_id, feed_ratio, start_time, end_time)
                        VALUES ($1, $2, $3, $4)
                        RETURNING *
                    `;
                    const createResult = await client.query(createSlotSql, [id, slot.feedRatio, slot.startTime, slot.endTime]);
                    slotsUpdated.push({
                        id: createResult.rows[0].id,
                        feedRatio: createResult.rows[0].feed_ratio,
                        startTime: createResult.rows[0].start_time,
                        endTime: createResult.rows[0].end_time
                    });
                }
            }
        } else {
            const deleteAllSlotsSql = `DELETE FROM live_feed.feed_template_slots WHERE feed_template_id = $1`;
            await client.query(deleteAllSlotsSql, [id]);
        }

        let controlUpdated = null;
        if (controls) {
            const { increasePercentage, episodeDuration, breakDuration, initialCycleSpinDuration, initialCycleIntervalDuration, cycleThreshold, callingThreshold, trendDecisionCycles, callingSpinDuration, callingInterval, controlAlgorithm, feedRateDownPercentage = 0, feedRateUpPercentage = 0, controlMode = 'custom', callingFeedRateOffset = 0 } = controls;

            const checkControlSql = `SELECT id FROM live_feed.hydrophone_controlls WHERE feed_template_id = $1`;
            const checkResult = await client.query(checkControlSql, [id]);

            if (checkResult.rows.length > 0) {
                const updateControlSql = `
                    UPDATE live_feed.hydrophone_controlls
                    SET increase_percentage = $1, episode_duration = $2, break_duration = $3, initial_cycle_spin_duration = $4, initial_cycle_interval_duration = $5, cycle_threshold = $6, calling_threshold = $7, trend_decision_cycles = $8, calling_spin_duration = $9, calling_interval = $10, control_algorithm = $11, feed_rate_down_percentage = $12, feed_rate_up_percentage = $13, control_mode = $14, calling_feed_rate_offset = $15, updated_at = CURRENT_TIMESTAMP
                    WHERE feed_template_id = $16
                    RETURNING *
                `;
                const controlResult = await client.query(updateControlSql, [increasePercentage, episodeDuration, breakDuration, initialCycleSpinDuration, initialCycleIntervalDuration, cycleThreshold, callingThreshold, trendDecisionCycles, callingSpinDuration, callingInterval, JSON.stringify(controlAlgorithm), feedRateDownPercentage, feedRateUpPercentage, controlMode, callingFeedRateOffset, id]);
                controlUpdated = {
                    increasePercentage: controlResult.rows[0].increase_percentage,
                    episodeDuration: controlResult.rows[0].episode_duration,
                    breakDuration: controlResult.rows[0].break_duration,
                    initialCycleSpinDuration: controlResult.rows[0].initial_cycle_spin_duration,
                    initialCycleIntervalDuration: controlResult.rows[0].initial_cycle_interval_duration,
                    cycleThreshold: controlResult.rows[0].cycle_threshold,
                    callingThreshold: controlResult.rows[0].calling_threshold,
                    trendDecisionCycles: controlResult.rows[0].trend_decision_cycles,
                    callingSpinDuration: controlResult.rows[0].calling_spin_duration,
                    callingInterval: controlResult.rows[0].calling_interval,
                    controlAlgorithm: controlResult.rows[0].control_algorithm,
                    feedRateDownPercentage: controlResult.rows[0].feed_rate_down_percentage,
                    feedRateUpPercentage: controlResult.rows[0].feed_rate_up_percentage,
                    controlMode: controlResult.rows[0].control_mode,
                    callingFeedRateOffset: controlResult.rows[0].calling_feed_rate_offset
                };
            } else {
                const createControlSql = `
                    INSERT INTO live_feed.hydrophone_controlls (feed_template_id, increase_percentage, episode_duration, break_duration, initial_cycle_spin_duration, initial_cycle_interval_duration, cycle_threshold, calling_threshold, trend_decision_cycles, calling_spin_duration, calling_interval, control_algorithm, feed_rate_down_percentage, feed_rate_up_percentage, control_mode, calling_feed_rate_offset)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
                    RETURNING *
                `;
                const controlResult = await client.query(createControlSql, [id, increasePercentage, episodeDuration, breakDuration, initialCycleSpinDuration, initialCycleIntervalDuration, cycleThreshold, callingThreshold, trendDecisionCycles, callingSpinDuration, callingInterval, JSON.stringify(controlAlgorithm), feedRateDownPercentage, feedRateUpPercentage, controlMode, callingFeedRateOffset]);
                controlUpdated = {
                    increasePercentage: controlResult.rows[0].increase_percentage,
                    episodeDuration: controlResult.rows[0].episode_duration,
                    breakDuration: controlResult.rows[0].break_duration,
                    initialCycleSpinDuration: controlResult.rows[0].initial_cycle_spin_duration,
                    initialCycleIntervalDuration: controlResult.rows[0].initial_cycle_interval_duration,
                    cycleThreshold: controlResult.rows[0].cycle_threshold,
                    callingThreshold: controlResult.rows[0].calling_threshold,
                    trendDecisionCycles: controlResult.rows[0].trend_decision_cycles,
                    callingSpinDuration: controlResult.rows[0].calling_spin_duration,
                    callingInterval: controlResult.rows[0].calling_interval,
                    controlAlgorithm: controlResult.rows[0].control_algorithm,
                    feedRateDownPercentage: controlResult.rows[0].feed_rate_down_percentage,
                    feedRateUpPercentage: controlResult.rows[0].feed_rate_up_percentage,
                    controlMode: controlResult.rows[0].control_mode,
                    callingFeedRateOffset: controlResult.rows[0].calling_feed_rate_offset
                };
            }
        }

        await client.query('COMMIT');
        return { template, slots: slotsUpdated, controls: controlUpdated };
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};
