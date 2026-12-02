import { logger } from '../../logger.js';
import { pool } from '../db_context.js';

const mapControls = (row) => ({
    id: row.id,
    increasePercentage: row.increase_percentage,
    episodeDuration: row.episode_duration,
    breakDuration: row.break_duration,
    initialCycleSpinDuration: row.initial_cycle_spin_duration,
    initialCycleIntervalDuration: row.initial_cycle_interval_duration,
    cycleThreshold: row.cycle_threshold,
    callingThreshold: row.calling_threshold,
    callingSpinDuration: row.calling_spin_duration,
    callingInterval: row.calling_interval,
    controlAlgorithm: row.control_algorithm,
    trendDecisionCycles: row.trend_decision_cycles,
    feedRateDownPercentage: row.feed_rate_down_percentage,
    feedRateUpPercentage: row.feed_rate_up_percentage,
    controlMode: row.control_mode,
    callingFeedRateOffset: row.calling_feed_rate_offset,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
});

export const createRoutineTemplateWithControlsToDB = async (tenantId, farmId, pondId, pondName, zoneId, zoneName, modeId, mode, level, feedTemplateId, todayDispensedFeed, feedRate, esf, feedInterval, feedTypeId, feedType, startDate, endDate, userId = null, userName = null, controls = null) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const templateSql = `
            WITH ins AS (
                INSERT INTO live_feed.routine_template (tenant_id, farm_id, pond_id, pond_name, zone_id, zone_name, mode_id, mode, level, feed_template_id, today_dispensed_feed, feed_rate, esf, feed_interval, feed_type_id, feed_type, start_date, end_date, user_id, user_name)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
                RETURNING *
            )
            SELECT id, tenant_id, farm_id, pond_id, pond_name, zone_id, zone_name, mode_id, mode, level,
                feed_template_id, ROUND(today_dispensed_feed::numeric, 2) AS today_dispensed_feed, feed_rate, esf, feed_interval, feed_type_id, feed_type,
                TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date,
                TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date,
                user_id, user_name, created_at, updated_at
            FROM ins
        `;
        const templateResult = await client.query(templateSql, [tenantId, farmId, pondId, pondName, zoneId, zoneName, modeId, mode, level, feedTemplateId, todayDispensedFeed, feedRate, esf, feedInterval, feedTypeId, feedType, startDate, endDate, userId, userName]);
        const template = templateResult.rows[0];

        let controlsCreated = {};
        if (controls) {
            const { increasePercentage, episodeDuration, breakDuration, initialCycleSpinDuration, initialCycleIntervalDuration, cycleThreshold, callingThreshold, callingSpinDuration, callingInterval, controlAlgorithm, trendDecisionCycles = 5, feedRateDownPercentage = 0, feedRateUpPercentage = 0, controlMode = 'custom', callingFeedRateOffset = 0 } = controls;
            const controlSql = `
                INSERT INTO live_feed.routine_hydrophone_controlls (routine_template_id, increase_percentage, episode_duration, break_duration, initial_cycle_spin_duration, initial_cycle_interval_duration, cycle_threshold, calling_threshold, calling_spin_duration, calling_interval, control_algorithm, trend_decision_cycles, feed_rate_down_percentage, feed_rate_up_percentage, control_mode, calling_feed_rate_offset)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
                RETURNING *
            `;
            const controlResult = await client.query(controlSql, [template.id, increasePercentage, episodeDuration, breakDuration, initialCycleSpinDuration, initialCycleIntervalDuration, cycleThreshold, callingThreshold, callingSpinDuration, callingInterval, JSON.stringify(controlAlgorithm), trendDecisionCycles, feedRateDownPercentage, feedRateUpPercentage, controlMode, callingFeedRateOffset]);
            controlsCreated = mapControls(controlResult.rows[0]);
        }

        await client.query('COMMIT');
        return { ...template, controls: controlsCreated };
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const getRoutineTemplatesWithControlsFromDB = async (farmId = null, tenantId = null, pondId = null, startDate = null, endDate = null) => {
    try {
        let sql = `
            SELECT
                rt.id,
                rt.tenant_id as "tenantId",
                rt.farm_id as "farmId",
                rt.pond_id as "pondId",
                rt.pond_name as "pondName",
                rt.zone_id as "zoneId",
                rt.zone_name as "zoneName",
                rt.mode_id as "modeId",
                rt.mode,
                rt.level,
                rt.feed_template_id as "feedTemplateId",
                ROUND(rt.today_dispensed_feed::numeric, 2) as "todayDispensedFeed",
                ROUND(rt.feed_rate::numeric, 2) as "feedRate",
                rt.esf,
                rt.feed_interval as "feedInterval",
                rt.feed_type_id as "feedTypeId",
                rt.feed_type as "feedType",
                TO_CHAR(rt.start_date, 'YYYY-MM-DD') as "startDate",
                TO_CHAR(rt.end_date, 'YYYY-MM-DD') as "endDate",
                rt.user_id as "userId",
                rt.user_name as "userName",
                rt.created_at as "createdAt",
                rt.updated_at as "updatedAt"
            FROM live_feed.routine_template rt
        `;
        let params = [];
        let conditions = [];
        if (farmId) {
            conditions.push(`rt.farm_id = $${params.length + 1}`);
            params.push(farmId);
        }
        if (tenantId) {
            conditions.push(`rt.tenant_id = $${params.length + 1}`);
            params.push(tenantId);
        }
        if (pondId) {
            conditions.push(`rt.pond_id = $${params.length + 1}`);
            params.push(pondId);
        }
        if (startDate && endDate) {
            conditions.push(`rt.start_date <= $${params.length + 1} AND rt.end_date >= $${params.length + 2}`);
            params.push(endDate);
            params.push(startDate);
        } else if (startDate) {
            conditions.push(`rt.end_date >= $${params.length + 1}`);
            params.push(startDate);
        } else if (endDate) {
            conditions.push(`rt.start_date <= $${params.length + 1}`);
            params.push(endDate);
        }
        if (conditions.length > 0) {
            sql += ` WHERE ${conditions.join(' AND ')}`;
        }
        sql += ` ORDER BY rt.id`;
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getRoutineTemplateWithControlsByIdFromDB = async (id) => {
    try {
        const sql = `
            SELECT
                rt.id,
                rt.tenant_id as "tenantId",
                rt.farm_id as "farmId",
                rt.pond_id as "pondId",
                rt.pond_name as "pondName",
                rt.zone_id as "zoneId",
                rt.zone_name as "zoneName",
                rt.mode_id as "modeId",
                rt.mode,
                rt.level,
                rt.feed_template_id as "feedTemplateId",
                ROUND(rt.today_dispensed_feed::numeric, 2) as "todayDispensedFeed",
                ROUND(rt.feed_rate::numeric, 2) as "feedRate",
                rt.esf,
                rt.feed_interval as "feedInterval",
                rt.feed_type_id as "feedTypeId",
                rt.feed_type as "feedType",
                TO_CHAR(rt.start_date, 'YYYY-MM-DD') as "startDate",
                TO_CHAR(rt.end_date, 'YYYY-MM-DD') as "endDate",
                rt.user_id as "userId",
                rt.user_name as "userName",
                rt.created_at as "createdAt",
                rt.updated_at as "updatedAt",
                jsonb_build_object(
                    'id', ft.id,
                    'tenantId', ft.tenant_id,
                    'farmId', ft.farm_id,
                    'templateName', ft.template_name,
                    'modeId', ft.mode_id,
                    'mode', ft.mode,
                    'feedTypeId', ft.feed_type_id,
                    'resetTime', ft.reset_time,
                    'isFixed', ft.is_fixed,
                    'createdAt', ft.created_at,
                    'updatedAt', ft.updated_at,
                    'slots', COALESCE(
                        (SELECT JSON_AGG(jsonb_build_object(
                            'id', s.id,
                            'feedRatio', s.feed_ratio,
                            'startTime', s.start_time,
                            'endTime', s.end_time
                        ))
                        FROM live_feed.feed_template_slots s
                        WHERE s.feed_template_id = ft.id), '[]'
                    )
                ) AS feed_template,
                CASE WHEN rhc.id IS NOT NULL THEN jsonb_build_object(
                    'id', rhc.id,
                    'increasePercentage', rhc.increase_percentage,
                    'episodeDuration', rhc.episode_duration,
                    'breakDuration', rhc.break_duration,
                    'initialCycleSpinDuration', rhc.initial_cycle_spin_duration,
                    'initialCycleIntervalDuration', rhc.initial_cycle_interval_duration,
                    'cycleThreshold', rhc.cycle_threshold,
                    'callingThreshold', rhc.calling_threshold,
                    'callingSpinDuration', rhc.calling_spin_duration,
                    'callingInterval', rhc.calling_interval,
                    'controlAlgorithm', rhc.control_algorithm,
                    'trendDecisionCycles', rhc.trend_decision_cycles,
                    'feedRateDownPercentage', rhc.feed_rate_down_percentage,
                    'feedRateUpPercentage', rhc.feed_rate_up_percentage,
                    'controlMode', rhc.control_mode,
                    'callingFeedRateOffset', rhc.calling_feed_rate_offset
                ) ELSE '{}'::jsonb END AS controls
            FROM live_feed.routine_template rt
            LEFT JOIN live_feed.feed_templates ft ON rt.feed_template_id = ft.id
            LEFT JOIN live_feed.routine_hydrophone_controlls rhc ON rt.id = rhc.routine_template_id
            WHERE rt.id = $1
        `;
        const result = await pool.query(sql, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateRoutineTemplateWithControlsToDB = async (id, tenantId, farmId, pondId, pondName, zoneId, zoneName, modeId, mode, level, feedTemplateId, todayDispensedFeed, feedRate, esf, feedInterval, feedTypeId, feedType, startDate, endDate, userId = null, userName = null, controls = null) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const templateSql = `
            UPDATE live_feed.routine_template
            SET tenant_id = $1, farm_id = $2, pond_id = $3, pond_name = $4, zone_id = $5, zone_name = $6, mode_id = $7, mode = $8, level = $9, feed_template_id = $10, today_dispensed_feed = $11, feed_rate = $12, esf = $13, feed_interval = $14, feed_type_id = $15, feed_type = $16, start_date = $17, end_date = $18, user_id = $19, user_name = $20, updated_at = CURRENT_TIMESTAMP
            WHERE id = $21
            RETURNING *
        `;
        const templateResult = await client.query(templateSql, [tenantId, farmId, pondId, pondName, zoneId, zoneName, modeId, mode, level, feedTemplateId, todayDispensedFeed, feedRate, esf, feedInterval, feedTypeId, feedType, startDate, endDate, userId, userName, id]);
        const template = templateResult.rows[0];

        if (!template) {
            await client.query('ROLLBACK');
            return null;
        }

        let controlsResult = {};
        if (controls) {
            const { increasePercentage, episodeDuration, breakDuration, initialCycleSpinDuration, initialCycleIntervalDuration, cycleThreshold, callingThreshold, callingSpinDuration, callingInterval, controlAlgorithm, trendDecisionCycles = 5, feedRateDownPercentage = 0, feedRateUpPercentage = 0, controlMode = 'custom', callingFeedRateOffset = 0 } = controls;

            const checkSql = `SELECT id FROM live_feed.routine_hydrophone_controlls WHERE routine_template_id = $1`;
            const checkResult = await client.query(checkSql, [id]);

            let controlRow;
            if (checkResult.rows.length > 0) {
                const updateControlSql = `
                    UPDATE live_feed.routine_hydrophone_controlls
                    SET increase_percentage = $1, episode_duration = $2, break_duration = $3, initial_cycle_spin_duration = $4, initial_cycle_interval_duration = $5, cycle_threshold = $6, calling_threshold = $7, calling_spin_duration = $8, calling_interval = $9, control_algorithm = $10, trend_decision_cycles = $11, feed_rate_down_percentage = $12, feed_rate_up_percentage = $13, control_mode = $14, calling_feed_rate_offset = $15, updated_at = CURRENT_TIMESTAMP
                    WHERE routine_template_id = $16
                    RETURNING *
                `;
                const updated = await client.query(updateControlSql, [increasePercentage, episodeDuration, breakDuration, initialCycleSpinDuration, initialCycleIntervalDuration, cycleThreshold, callingThreshold, callingSpinDuration, callingInterval, JSON.stringify(controlAlgorithm), trendDecisionCycles, feedRateDownPercentage, feedRateUpPercentage, controlMode, callingFeedRateOffset, id]);
                controlRow = updated.rows[0];
            } else {
                const insertControlSql = `
                    INSERT INTO live_feed.routine_hydrophone_controlls (routine_template_id, increase_percentage, episode_duration, break_duration, initial_cycle_spin_duration, initial_cycle_interval_duration, cycle_threshold, calling_threshold, calling_spin_duration, calling_interval, control_algorithm, trend_decision_cycles, feed_rate_down_percentage, feed_rate_up_percentage, control_mode, calling_feed_rate_offset)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
                    RETURNING *
                `;
                const inserted = await client.query(insertControlSql, [id, increasePercentage, episodeDuration, breakDuration, initialCycleSpinDuration, initialCycleIntervalDuration, cycleThreshold, callingThreshold, callingSpinDuration, callingInterval, JSON.stringify(controlAlgorithm), trendDecisionCycles, feedRateDownPercentage, feedRateUpPercentage, controlMode, callingFeedRateOffset]);
                controlRow = inserted.rows[0];
            }
            controlsResult = mapControls(controlRow);
        } else {
            const existing = await client.query(
                `SELECT * FROM live_feed.routine_hydrophone_controlls WHERE routine_template_id = $1 LIMIT 1`,
                [id]
            );
            if (existing.rows.length > 0) controlsResult = mapControls(existing.rows[0]);
        }

        await client.query('COMMIT');
        return { ...template, controls: controlsResult };
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const checkConflictingRoutineTemplateFromDB = async (pondId, zoneId, startDate, endDate) => {
    try {
        const isPondLevel = !zoneId;
        let sql;
        let params;

        if (isPondLevel) {
            // Pond-level: conflict with any existing template for this pond (pond or zone level)
            sql = `
                SELECT id, pond_name, zone_id, zone_name,
                    TO_CHAR(start_date, 'YYYY-MM-DD') as start_date,
                    TO_CHAR(end_date, 'YYYY-MM-DD') as end_date
                FROM live_feed.routine_template
                WHERE pond_id = $1
                  AND (
                      $2 BETWEEN start_date AND end_date
                      OR $3 BETWEEN start_date AND end_date
                      OR start_date BETWEEN $2 AND $3
                  )
                LIMIT 1
            `;
            params = [pondId, startDate, endDate];
        } else {
            // Zone-level: conflict with pond-level or same zone templates for this pond
            sql = `
                SELECT id, pond_name, zone_id, zone_name,
                    TO_CHAR(start_date, 'YYYY-MM-DD') as start_date,
                    TO_CHAR(end_date, 'YYYY-MM-DD') as end_date
                FROM live_feed.routine_template
                WHERE pond_id = $1
                  AND (zone_id IS NULL OR zone_id = $2)
                  AND (
                      $3 BETWEEN start_date AND end_date
                      OR $4 BETWEEN start_date AND end_date
                      OR start_date BETWEEN $3 AND $4
                  )
                LIMIT 1
            `;
            params = [pondId, zoneId, startDate, endDate];
        }

        const result = await pool.query(sql, params);
        return result.rows[0] || null;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getRoutineTemplateByPondZoneLevelDateFromDB = async (pondId, zoneId, level, date) => {
    try {
        const sql = `
            SELECT id, pond_id, zone_id, level,
                TO_CHAR(start_date, 'YYYY-MM-DD') as start_date,
                TO_CHAR(end_date, 'YYYY-MM-DD') as end_date
            FROM live_feed.routine_template
            WHERE pond_id = $1
              AND zone_id IS NOT DISTINCT FROM $2
              AND level = $3
              AND $4::date BETWEEN start_date AND end_date
            ORDER BY created_at DESC
            LIMIT 1
        `;
        const result = await pool.query(sql, [pondId, zoneId || null, level, date]);
        return result.rows[0] || null;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const deleteRoutineTemplateFromDB = async (id) => {
    try {
        const sql = `
            DELETE FROM live_feed.routine_template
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

export const deleteRoutineTemplateDatesToDB = async (id, datesToDelete) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const getRoutineSql = `SELECT * FROM live_feed.routine_template WHERE id = $1`;
        const routineResult = await client.query(getRoutineSql, [id]);

        if (!routineResult.rows.length) {
            await client.query('ROLLBACK');
            return { success: false, message: 'Routine template not found' };
        }

        const routine = routineResult.rows[0];

        const controlsResult = await client.query(
            `SELECT * FROM live_feed.routine_hydrophone_controlls WHERE routine_template_id = $1 LIMIT 1`,
            [id]
        );
        const existingControls = controlsResult.rows[0] || null;

        const getDateString = (dateValue) => {
            if (typeof dateValue === 'string') return dateValue.split('T')[0];
            const d = new Date(dateValue);
            return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        };

        const startDate = getDateString(routine.start_date);
        const endDate = getDateString(routine.end_date);

        const deleteDates = datesToDelete.sort();
        const allDates = [];
        const start = new Date(startDate + 'T00:00:00');
        const end = new Date(endDate + 'T00:00:00');

        for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
            allDates.push(getDateString(d));
        }

        const remainingDates = allDates.filter(date => !deleteDates.includes(date));

        if (remainingDates.length === 0) {
            if (existingControls) {
                await client.query(
                    `DELETE FROM live_feed.routine_hydrophone_controlls WHERE routine_template_id = $1`,
                    [id]
                );
            }
            const deleteResult = await client.query(
                `DELETE FROM live_feed.routine_template WHERE id = $1 RETURNING *`,
                [id]
            );
            await client.query('COMMIT');
            return {
                success: true,
                message: 'Routine template deleted successfully',
                deleted: true,
                routine: deleteResult.rows[0]
            };
        }

        const dateRanges = [];
        let rangeStart = remainingDates[0];
        let rangeEnd = remainingDates[0];

        for (let i = 1; i < remainingDates.length; i++) {
            const prevDate = new Date(remainingDates[i - 1]);
            const currDate = new Date(remainingDates[i]);
            const diffDays = (currDate - prevDate) / (1000 * 60 * 60 * 24);
            if (diffDays === 1) {
                rangeEnd = remainingDates[i];
            } else {
                dateRanges.push({ start: rangeStart, end: rangeEnd });
                rangeStart = remainingDates[i];
                rangeEnd = remainingDates[i];
            }
        }
        dateRanges.push({ start: rangeStart, end: rangeEnd });

        // Update original template with first range — controls stay attached to the same id
        const updatedResult = await client.query(`
            UPDATE live_feed.routine_template
            SET start_date = $1, end_date = $2, updated_at = CURRENT_TIMESTAMP
            WHERE id = $3
            RETURNING *
        `, [dateRanges[0].start, dateRanges[0].end, id]);

        const createdRoutines = [];
        for (let i = 1; i < dateRanges.length; i++) {
            const range = dateRanges[i];
            const newRoutine = await client.query(`
                INSERT INTO live_feed.routine_template (
                    tenant_id, farm_id, pond_id, pond_name, zone_id, zone_name,
                    mode_id, mode, level, feed_template_id, today_dispensed_feed,
                    feed_rate, esf, feed_interval, feed_type_id, feed_type,
                    start_date, end_date, user_id, user_name
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
                RETURNING *
            `, [
                routine.tenant_id, routine.farm_id, routine.pond_id, routine.pond_name,
                routine.zone_id, routine.zone_name, routine.mode_id, routine.mode,
                routine.level, routine.feed_template_id, routine.today_dispensed_feed,
                routine.feed_rate, routine.esf, routine.feed_interval,
                routine.feed_type_id, routine.feed_type,
                range.start, range.end,
                routine.user_id, routine.user_name
            ]);
            const newTemplate = newRoutine.rows[0];

            if (existingControls) {
                await client.query(`
                    INSERT INTO live_feed.routine_hydrophone_controlls (
                        routine_template_id, increase_percentage, episode_duration, break_duration,
                        initial_cycle_spin_duration, initial_cycle_interval_duration, cycle_threshold,
                        calling_threshold, calling_spin_duration, calling_interval, control_algorithm,
                        trend_decision_cycles, feed_rate_down_percentage, feed_rate_up_percentage, control_mode,
                        calling_feed_rate_offset
                    )
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
                `, [
                    newTemplate.id,
                    existingControls.increase_percentage,
                    existingControls.episode_duration,
                    existingControls.break_duration,
                    existingControls.initial_cycle_spin_duration,
                    existingControls.initial_cycle_interval_duration,
                    existingControls.cycle_threshold,
                    existingControls.calling_threshold,
                    existingControls.calling_spin_duration,
                    existingControls.calling_interval,
                    existingControls.control_algorithm,
                    existingControls.trend_decision_cycles,
                    existingControls.feed_rate_down_percentage,
                    existingControls.feed_rate_up_percentage,
                    existingControls.control_mode,
                    existingControls.calling_feed_rate_offset
                ]);
            }

            createdRoutines.push(newTemplate);
        }

        await client.query('COMMIT');

        const formatRoutineResponse = (routine) => ({
            ...routine,
            startDate: getDateString(routine.start_date),
            endDate: getDateString(routine.end_date)
        });

        return {
            success: true,
            message: 'Routine template dates deleted successfully',
            deleted: false,
            updated: formatRoutineResponse(updatedResult.rows[0]),
            created: createdRoutines.map(formatRoutineResponse)
        };
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        return {
            success: false,
            message: error.message || 'Failed to delete routine template dates'
        };
    } finally {
        client.release();
    }
};

