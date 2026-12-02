import { logger } from '../../logger.js';
import { pool } from '../db_context.js';

const TEMPLATE_COLS = `
    id,
    farm_id        AS "farmId",
    pond_id        AS "pondId",
    pond_name      AS "pondName",
    template_id    AS "templateId",
    template_name  AS "templateName",
    is_do_based    AS "isDoBased",
    TO_CHAR(start_date, 'YYYY-MM-DD') AS "startDate",
    TO_CHAR(end_date,   'YYYY-MM-DD') AS "endDate",
    user_id        AS "userId",
    user_name      AS "userName",
    created_at     AS "createdAt",
    updated_at     AS "updatedAt"
`;

const SLOTS_AGG = `
    COALESCE(
        (SELECT JSON_AGG(jsonb_build_object(
            'id',                s.id,
            'startTime',         s.start_time,
            'endTime',           s.end_time,
            'mode',              s.mode,
            'sequence',          s.sequence,
            'doRuleIds',         s.do_rule_ids,
            'aerationConfigId',  s.aeration_config_id
        ) ORDER BY s.start_time)
        FROM live_aeration.routine_template_slots s
        WHERE s.routine_template_id = rt.id),
    '[]') AS slots
`;

const insertSlots = async (client, routineTemplateId, slots = []) => {
    for (const slot of slots) {
        await client.query(
            `INSERT INTO live_aeration.routine_template_slots
                (routine_template_id, start_time, end_time, mode, sequence, do_rule_ids, aeration_config_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [
                routineTemplateId,
                slot.startTime,
                slot.endTime,
                slot.mode || 'all_on',
                slot.sequence || [],
                slot.doRuleIds || [],
                slot.aerationConfigId || null,
            ]
        );
    }
};

export const createRoutineTemplateToDB = async ({
    farmId, pondId, pondName,
    templateId = null, templateName = null,
    isDoBased = false,
    startDate, endDate = null,
    userId = null, userName = null,
    slots = [],
}) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const result = await client.query(
            `INSERT INTO live_aeration.routine_templates
                (farm_id, pond_id, pond_name, template_id, template_name, is_do_based, start_date, end_date, user_id, user_name)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             RETURNING ${TEMPLATE_COLS}`,
            [farmId, pondId, pondName, templateId, templateName, isDoBased, startDate, endDate, userId, userName]
        );
        const routine = result.rows[0];

        await insertSlots(client, routine.id, slots);

        await client.query('COMMIT');
        return { ...routine, slots };
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const getRoutineTemplatesFromDB = async (farmId = null, pondId = null, startDate = null, endDate = null) => {
    try {
        let sql = `SELECT ${TEMPLATE_COLS}, ${SLOTS_AGG} FROM live_aeration.routine_templates rt`;
        const params = [];
        const conditions = [];

        if (farmId) {
            conditions.push(`rt.farm_id = $${params.length + 1}`);
            params.push(farmId);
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

        if (conditions.length > 0) sql += ` WHERE ${conditions.join(' AND ')}`;
        sql += ` ORDER BY rt.id`;

        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getRoutineTemplateByIdFromDB = async (id) => {
    try {
        const sql = `SELECT ${TEMPLATE_COLS}, ${SLOTS_AGG} FROM live_aeration.routine_templates rt WHERE rt.id = $1`;
        const result = await pool.query(sql, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateRoutineTemplateToDB = async (id, {
    farmId, pondId, pondName,
    templateId, templateName,
    isDoBased, startDate, endDate,
    userId, userName,
    slots,
}) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const result = await client.query(
            `UPDATE live_aeration.routine_templates
             SET
                farm_id       = COALESCE($1, farm_id),
                pond_id       = COALESCE($2, pond_id),
                pond_name     = COALESCE($3, pond_name),
                template_id   = $4,
                template_name = $5,
                is_do_based   = COALESCE($6, is_do_based),
                start_date    = COALESCE($7, start_date),
                end_date      = $8,
                user_id       = $9,
                user_name     = $10,
                updated_at    = CURRENT_TIMESTAMP
             WHERE id = $11
             RETURNING ${TEMPLATE_COLS}`,
            [farmId, pondId, pondName, templateId, templateName, isDoBased, startDate, endDate, userId, userName, id]
        );

        const routine = result.rows[0];
        if (!routine) {
            await client.query('ROLLBACK');
            return null;
        }

        if (slots !== undefined) {
            const existingResult = await client.query(
                `SELECT id FROM live_aeration.routine_template_slots WHERE routine_template_id = $1`, [id]
            );
            const existingIds = new Set(existingResult.rows.map(r => r.id));
            const incomingIds = new Set((slots || []).filter(s => s.id).map(s => s.id));

            const toDelete = [...existingIds].filter(sid => !incomingIds.has(sid));
            if (toDelete.length > 0) {
                await client.query(
                    `DELETE FROM live_aeration.routine_template_slots WHERE id = ANY($1) AND routine_template_id = $2`,
                    [toDelete, id]
                );
            }

            for (const slot of slots || []) {
                if (slot.id) {
                    await client.query(
                        `UPDATE live_aeration.routine_template_slots
                         SET start_time = $1, end_time = $2, mode = $3, sequence = $4, do_rule_ids = $5, aeration_config_id = $6
                         WHERE id = $7 AND routine_template_id = $8`,
                        [slot.startTime, slot.endTime, slot.mode, slot.sequence || [], slot.doRuleIds || [], slot.aerationConfigId || null, slot.id, id]
                    );
                } else {
                    await client.query(
                        `INSERT INTO live_aeration.routine_template_slots
                            (routine_template_id, start_time, end_time, mode, sequence, do_rule_ids, aeration_config_id)
                         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                        [id, slot.startTime, slot.endTime, slot.mode || 'all_on', slot.sequence || [], slot.doRuleIds || [], slot.aerationConfigId || null]
                    );
                }
            }
        }

        await client.query('COMMIT');
        return routine;
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const deleteRoutineTemplateFromDB = async (id) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query(`DELETE FROM live_aeration.routine_template_slots WHERE routine_template_id = $1`, [id]);
        const result = await client.query(
            `DELETE FROM live_aeration.routine_templates WHERE id = $1 RETURNING ${TEMPLATE_COLS}`, [id]
        );
        await client.query('COMMIT');
        return result.rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const deleteRoutineTemplateDatesToDB = async (id, datesToDelete) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const routineResult = await client.query(
            `SELECT
                farm_id, pond_id, pond_name,
                template_id, template_name,
                is_do_based,
                user_id, user_name,
                TO_CHAR(start_date, 'YYYY-MM-DD') AS "startDate",
                TO_CHAR(end_date,   'YYYY-MM-DD') AS "endDate"
             FROM live_aeration.routine_templates WHERE id = $1`,
            [id]
        );
        if (!routineResult.rows.length) {
            await client.query('ROLLBACK');
            return { success: false, message: 'Routine template not found' };
        }
        const routine = routineResult.rows[0];

        const getDateString = (dateValue) => {
            if (typeof dateValue === 'string') return dateValue.split('T')[0];
            const d = new Date(dateValue);
            return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        };

        const startDate = getDateString(routine.startDate);
        const endDate = routine.endDate ? getDateString(routine.endDate) : startDate;

        // Build all dates in the template range
        const deleteDates = datesToDelete.sort();
        const allDates = [];
        for (let d = new Date(startDate + 'T00:00:00'); d <= new Date(endDate + 'T00:00:00'); d.setDate(d.getDate() + 1)) {
            allDates.push(getDateString(d));
        }

        const remainingDates = allDates.filter(date => !deleteDates.includes(date));

        // All dates deleted — remove template entirely (cascade deletes slots)
        if (remainingDates.length === 0) {
            await client.query(`DELETE FROM live_aeration.routine_template_slots WHERE routine_template_id = $1`, [id]);
            const deleteResult = await client.query(
                `DELETE FROM live_aeration.routine_templates WHERE id = $1 RETURNING ${TEMPLATE_COLS}`, [id]
            );
            await client.query('COMMIT');
            return { success: true, message: 'Routine template deleted successfully', deleted: true, routine: deleteResult.rows[0] };
        }

        // Group remaining dates into consecutive ranges
        const dateRanges = [];
        let rangeStart = remainingDates[0];
        let rangeEnd = remainingDates[0];
        for (let i = 1; i < remainingDates.length; i++) {
            const diffDays = (new Date(remainingDates[i]) - new Date(remainingDates[i - 1])) / (1000 * 60 * 60 * 24);
            if (diffDays === 1) {
                rangeEnd = remainingDates[i];
            } else {
                dateRanges.push({ start: rangeStart, end: rangeEnd });
                rangeStart = remainingDates[i];
                rangeEnd = remainingDates[i];
            }
        }
        dateRanges.push({ start: rangeStart, end: rangeEnd });

        // Fetch existing slots to copy into split segments
        const slotsResult = await client.query(
            `SELECT start_time, end_time, mode, sequence, do_rule_ids, aeration_config_id
             FROM live_aeration.routine_template_slots
             WHERE routine_template_id = $1
             ORDER BY start_time`,
            [id]
        );
        const slots = slotsResult.rows;

        // Update original template to the first remaining range
        const updatedResult = await client.query(
            `UPDATE live_aeration.routine_templates
             SET start_date = $1, end_date = $2, updated_at = CURRENT_TIMESTAMP
             WHERE id = $3
             RETURNING ${TEMPLATE_COLS}`,
            [dateRanges[0].start, dateRanges[0].end, id]
        );

        // Create new templates for each additional range, copying slots
        const createdRoutines = [];
        for (let i = 1; i < dateRanges.length; i++) {
            const range = dateRanges[i];
            const newRoutine = await client.query(
                `INSERT INTO live_aeration.routine_templates
                    (farm_id, pond_id, pond_name, template_id, template_name, is_do_based, start_date, end_date, user_id, user_name)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                 RETURNING ${TEMPLATE_COLS}`,
                [
                    routine.farm_id, routine.pond_id, routine.pond_name,
                    routine.template_id, routine.template_name,
                    routine.is_do_based, range.start, range.end,
                    routine.user_id, routine.user_name,
                ]
            );
            const newId = newRoutine.rows[0].id;
            for (const slot of slots) {
                await client.query(
                    `INSERT INTO live_aeration.routine_template_slots
                        (routine_template_id, start_time, end_time, mode, sequence, do_rule_ids, aeration_config_id)
                     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                    [newId, slot.start_time, slot.end_time, slot.mode, slot.sequence, slot.do_rule_ids, slot.aeration_config_id]
                );
            }
            createdRoutines.push(newRoutine.rows[0]);
        }

        await client.query('COMMIT');
        return {
            success: true,
            message: 'Routine template dates deleted successfully',
            deleted: false,
            updated: updatedResult.rows[0],
            created: createdRoutines,
        };
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        return { success: false, message: error.message || 'Failed to delete routine template dates' };
    } finally {
        client.release();
    }
};
