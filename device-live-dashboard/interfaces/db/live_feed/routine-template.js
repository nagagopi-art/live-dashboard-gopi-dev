import { logger } from '../../logger.js';
import { pool } from '../db_context.js';

export const createRoutineTemplateToDB = async (tenantId, farmId, pondId, pondName, zoneId, zoneName, modeId, mode, level, feedTemplateId, todayDispensedFeed, feedRate, esf, feedInterval, feedTypeId, feedType, startDate, endDate, userId = null, userName = null) => {
    try {
        const sql = `
            WITH ins AS (
                INSERT INTO live_feed.routine_template (tenant_id, farm_id, pond_id, pond_name, zone_id, zone_name, mode_id, mode, level, feed_template_id, today_dispensed_feed, feed_rate, esf, feed_interval, feed_type_id, feed_type, start_date, end_date, user_id, user_name)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
                RETURNING *
            )
            SELECT id, tenant_id, farm_id, pond_id, pond_name, zone_id, zone_name, mode_id, mode, level,
                feed_template_id, today_dispensed_feed, feed_rate, esf, feed_interval, feed_type_id, feed_type,
                TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date,
                TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date,
                user_id, user_name, created_at, updated_at
            FROM ins
        `;
        const result = await pool.query(sql, [tenantId, farmId, pondId, pondName, zoneId, zoneName, modeId, mode, level, feedTemplateId, todayDispensedFeed, feedRate, esf, feedInterval, feedTypeId, feedType, startDate, endDate, userId, userName]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getRoutineTemplatesFromDB = async (farmId = null, tenantId = null, pondId = null, startDate = null, endDate = null) => {
    try {
        let sql = `
            SELECT
                id,
                tenant_id as "tenantId",
                farm_id as "farmId",
                pond_id as "pondId",
                pond_name as "pondName",
                zone_id as "zoneId",
                zone_name as "zoneName",
                mode_id as "modeId",
                mode,
                level,
                feed_template_id as "feedTemplateId",
                today_dispensed_feed as "todayDispensedFeed",
                feed_rate as "feedRate",
                esf,
                feed_interval as "feedInterval",
                feed_type_id as "feedTypeId",
                feed_type as "feedType",
                TO_CHAR(start_date, 'YYYY-MM-DD') as "startDate",
                TO_CHAR(end_date, 'YYYY-MM-DD') as "endDate",
                user_id as "userId",
                user_name as "userName",
                created_at as "createdAt",
                updated_at as "updatedAt"
            FROM live_feed.routine_template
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
        if (pondId) {
            conditions.push(`pond_id = $${params.length + 1}`);
            params.push(pondId);
        }
        if (startDate && endDate) {
            conditions.push(`start_date <= $${params.length + 1} AND end_date >= $${params.length + 2}`);
            params.push(endDate);
            params.push(startDate);
        } else if (startDate) {
            conditions.push(`end_date >= $${params.length + 1}`);
            params.push(startDate);
        } else if (endDate) {
            conditions.push(`start_date <= $${params.length + 1}`);
            params.push(endDate);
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

export const getRoutineTemplateByIdFromDB = async (id) => {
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
                rt.today_dispensed_feed as "todayDispensedFeed",
                rt.feed_rate as "feedRate",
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
                    ),
                    'controls', (
                        SELECT jsonb_build_object(
                            'id', c.id,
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
                            'callingFeedRateOffset', c.calling_feed_rate_offset
                        )
                        FROM live_feed.hydrophone_controlls c
                        WHERE c.feed_template_id = ft.id
                        LIMIT 1
                    )
                ) AS feed_template
            FROM live_feed.routine_template rt
            LEFT JOIN live_feed.feed_templates ft ON rt.feed_template_id = ft.id
            WHERE rt.id = $1
        `;
        const result = await pool.query(sql, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateRoutineTemplateToDB = async (id, tenantId, farmId, pondId, pondName, zoneId, zoneName, modeId, mode, level, feedTemplateId, todayDispensedFeed, feedRate, esf, feedInterval, feedTypeId, feedType, startDate, endDate, userId = null, userName = null) => {
    try {
        const sql = `
            UPDATE live_feed.routine_template
            SET tenant_id = $1, farm_id = $2, pond_id = $3, pond_name = $4, zone_id = $5, zone_name = $6, mode_id = $7, mode = $8, level = $9, feed_template_id = $10, today_dispensed_feed = $11, feed_rate = $12, esf = $13, feed_interval = $14, feed_type_id = $15, feed_type = $16, start_date = $17, end_date = $18, user_id = $19, user_name = $20, updated_at = CURRENT_TIMESTAMP
            WHERE id = $21
            RETURNING *
        `;
        const result = await pool.query(sql, [tenantId, farmId, pondId, pondName, zoneId, zoneName, modeId, mode, level, feedTemplateId, todayDispensedFeed, feedRate, esf, feedInterval, feedTypeId, feedType, startDate, endDate, userId, userName, id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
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
