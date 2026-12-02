import { logger } from '../../logger.js';
import { pool } from '../db_context.js';

const DAILY_COLS = `
    rtd.id,
    rtd.routine_template_id   AS "routineTemplateId",
    rtd.farm_id               AS "farmId",
    rtd.pond_id               AS "pondId",
    rtd.pond_name             AS "pondName",
    rtd.template_id           AS "templateId",
    rtd.template_name         AS "templateName",
    TO_CHAR(rtd.date, 'YYYY-MM-DD') AS "date",
    rtd.is_do_based           AS "isDoBased",
    rtd.created_at            AS "createdAt",
    rtd.updated_at            AS "updatedAt"
`;

const SLOTS_AGG = `
    COALESCE(
        (SELECT JSON_AGG(jsonb_build_object(
            'id',               s.id,
            'startTime',        s.start_time,
            'endTime',          s.end_time,
            'mode',             s.mode,
            'sequence',         s.sequence,
            'doRuleIds',        s.do_rule_ids,
            'aerationConfigId', s.aeration_config_id,
            'configSnapshot', CASE WHEN s.mode = 'config' THEN (
                SELECT jsonb_build_object(
                    'id',               cs.id,
                    'aerationConfigId', cs.aeration_config_id,
                    'name',             cs.name,
                    'sequence',         cs.sequence
                )
                FROM live_aeration.routine_daily_slot_config_snapshot cs
                WHERE cs.daily_slot_id = s.id
            ) ELSE NULL END,
            'doRuleSnapshots', CASE WHEN s.mode = 'do_based' THEN (
                SELECT COALESCE(JSON_AGG(jsonb_build_object(
                    'id',         dr.id,
                    'doRuleId',   dr.do_rule_id,
                    'condition',  dr.condition,
                    'value',      dr.value,
                    'minValue',   dr.min_value,
                    'maxValue',   dr.max_value,
                    'sequence',   dr.sequence
                )), '[]'::json)
                FROM live_aeration.routine_daily_slot_do_rule_snapshot dr
                WHERE dr.daily_slot_id = s.id
            ) ELSE NULL END
        ) ORDER BY s.start_time)
        FROM live_aeration.routine_template_daily_slots s
        WHERE s.routine_template_daily_id = rtd.id),
    '[]') AS slots
`;

export const getRoutineTemplateDailyFromDB = async (farmId = null, pondId = null, date = null) => {
    try {
        let sql = `SELECT ${DAILY_COLS}, ${SLOTS_AGG} FROM live_aeration.routine_template_daily rtd`;
        const params = [];
        const conditions = [];

        if (farmId) {
            conditions.push(`rtd.farm_id = $${params.length + 1}`);
            params.push(farmId);
        }
        if (pondId) {
            conditions.push(`rtd.pond_id = $${params.length + 1}`);
            params.push(pondId);
        }
        if (date) {
            conditions.push(`rtd.date = $${params.length + 1}::date`);
            params.push(date);
        }

        if (conditions.length > 0) sql += ` WHERE ${conditions.join(' AND ')}`;
        sql += ` ORDER BY rtd.id`;

        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getRoutineTemplateDailyByIdFromDB = async (id) => {
    try {
        const sql = `SELECT ${DAILY_COLS}, ${SLOTS_AGG} FROM live_aeration.routine_template_daily rtd WHERE rtd.id = $1`;
        const result = await pool.query(sql, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Shared inner helper — must be called within an active transaction
const upsertSlotsWithClient = async (client, routineTemplateDailyId, slots = []) => {
    const existingResult = await client.query(
        `SELECT id FROM live_aeration.routine_template_daily_slots WHERE routine_template_daily_id = $1`,
        [routineTemplateDailyId]
    );
    const existingIds = new Set(existingResult.rows.map(r => r.id));
    const incomingIds = new Set(slots.filter(s => s.id).map(s => s.id));

    const toDelete = [...existingIds].filter(sid => !incomingIds.has(sid));
    if (toDelete.length > 0) {
        await client.query(
            `DELETE FROM live_aeration.routine_daily_slot_do_rule_snapshot WHERE daily_slot_id = ANY($1)`,
            [toDelete]
        );
        await client.query(
            `DELETE FROM live_aeration.routine_daily_slot_config_snapshot WHERE daily_slot_id = ANY($1)`,
            [toDelete]
        );
        await client.query(
            `DELETE FROM live_aeration.routine_template_daily_slots WHERE id = ANY($1) AND routine_template_daily_id = $2`,
            [toDelete, routineTemplateDailyId]
        );
    }

    for (const slot of slots) {
        let dailySlotId = null;

        // An id that doesn't belong to this daily (stale/deleted) is treated as a new slot
        if (slot.id && existingIds.has(slot.id)) {
            await client.query(
                `UPDATE live_aeration.routine_template_daily_slots
                 SET start_time = $1, end_time = $2, mode = $3, sequence = $4, do_rule_ids = $5, aeration_config_id = $6
                 WHERE id = $7 AND routine_template_daily_id = $8`,
                [slot.startTime, slot.endTime, slot.mode, slot.sequence || [], slot.doRuleIds || [], slot.aerationConfigId || null, slot.id, routineTemplateDailyId]
            );
            dailySlotId = slot.id;
        } else {
            const inserted = await client.query(
                `INSERT INTO live_aeration.routine_template_daily_slots
                    (routine_template_daily_id, start_time, end_time, mode, sequence, do_rule_ids, aeration_config_id)
                 VALUES ($1, $2, $3, $4, $5, $6, $7)
                 RETURNING id`,
                [routineTemplateDailyId, slot.startTime, slot.endTime, slot.mode || 'all_on', slot.sequence || [], slot.doRuleIds || [], slot.aerationConfigId || null]
            );
            dailySlotId = inserted.rows[0].id;
        }

        if (slot.mode === 'config') {
            const cs = slot.configSnapshot;
            if (cs) {
                if (cs.id) {
                    await client.query(
                        `UPDATE live_aeration.routine_daily_slot_config_snapshot
                         SET aeration_config_id = $1, name = $2, sequence = $3
                         WHERE id = $4 AND daily_slot_id = $5`,
                        [cs.aerationConfigId, cs.name, cs.sequence || [], cs.id, dailySlotId]
                    );
                } else {
                    await client.query(
                        `INSERT INTO live_aeration.routine_daily_slot_config_snapshot
                            (daily_slot_id, aeration_config_id, name, sequence)
                         VALUES ($1, $2, $3, $4)
                         ON CONFLICT (daily_slot_id) DO UPDATE
                         SET aeration_config_id = EXCLUDED.aeration_config_id,
                             name               = EXCLUDED.name,
                             sequence           = EXCLUDED.sequence`,
                        [dailySlotId, cs.aerationConfigId, cs.name, cs.sequence || []]
                    );
                }
            } else {
                await client.query(
                    `DELETE FROM live_aeration.routine_daily_slot_config_snapshot WHERE daily_slot_id = $1`,
                    [dailySlotId]
                );
            }
        }

        if (slot.mode === 'do_based') {
            const incoming = Array.isArray(slot.doRuleSnapshots) ? slot.doRuleSnapshots : [];
            const incomingSnapshotIds = new Set(incoming.filter(r => r.id).map(r => r.id));

            const existingSnaps = await client.query(
                `SELECT id FROM live_aeration.routine_daily_slot_do_rule_snapshot WHERE daily_slot_id = $1`,
                [dailySlotId]
            );
            const existingSnapIds = new Set(existingSnaps.rows.map(r => r.id));
            const toDeleteSnaps = [...existingSnapIds].filter(sid => !incomingSnapshotIds.has(sid));
            if (toDeleteSnaps.length > 0) {
                await client.query(
                    `DELETE FROM live_aeration.routine_daily_slot_do_rule_snapshot WHERE id = ANY($1) AND daily_slot_id = $2`,
                    [toDeleteSnaps, dailySlotId]
                );
            }

            for (const dr of incoming) {
                if (dr.id && existingSnapIds.has(dr.id)) {
                    await client.query(
                        `UPDATE live_aeration.routine_daily_slot_do_rule_snapshot
                         SET do_rule_id = $1, condition = $2, value = $3, min_value = $4, max_value = $5, sequence = $6
                         WHERE id = $7 AND daily_slot_id = $8`,
                        [dr.doRuleId, dr.condition, dr.value ?? null, dr.minValue ?? null, dr.maxValue ?? null, dr.sequence || [], dr.id, dailySlotId]
                    );
                } else {
                    await client.query(
                        `INSERT INTO live_aeration.routine_daily_slot_do_rule_snapshot
                            (daily_slot_id, do_rule_id, condition, value, min_value, max_value, sequence)
                         VALUES ($1, $2, $3, $4, $5, $6, $7)
                         ON CONFLICT (daily_slot_id, do_rule_id) DO UPDATE
                         SET condition = EXCLUDED.condition,
                             value     = EXCLUDED.value,
                             min_value = EXCLUDED.min_value,
                             max_value = EXCLUDED.max_value,
                             sequence  = EXCLUDED.sequence`,
                        [dailySlotId, dr.doRuleId, dr.condition, dr.value ?? null, dr.minValue ?? null, dr.maxValue ?? null, dr.sequence || []]
                    );
                }
            }
        }
    }
};

export const upsertRoutineTemplateDailySlotsFromDB = async (routineTemplateDailyId, slots = []) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await upsertSlotsWithClient(client, routineTemplateDailyId, slots);
        await client.query('COMMIT');
        return await getRoutineTemplateDailyByIdFromDB(routineTemplateDailyId);
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const switchRoutineTemplateDailyModeToDB = async (id, { isDoBased, templateId, templateName, slots = [] }) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const updated = await client.query(
            `UPDATE live_aeration.routine_template_daily
             SET
                is_do_based   = $1,
                template_id   = $2,
                template_name = $3,
                updated_at    = CURRENT_TIMESTAMP
             WHERE id = $4
             RETURNING id`,
            [isDoBased, templateId || null, templateName || null, id]
        );
        if (!updated.rows.length) {
            await client.query('ROLLBACK');
            return null;
        }

        await upsertSlotsWithClient(client, id, slots);

        await client.query('COMMIT');
        return await getRoutineTemplateDailyByIdFromDB(id);
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const logRoutineDailyToDB = async (routineTemplateDailyId, action, userId, userName) => {
    try {
        const daily = await getRoutineTemplateDailyByIdFromDB(routineTemplateDailyId);
        if (!daily) return;
        await pool.query(
            `INSERT INTO live_aeration.routine_logs
                (mode, pond_id, farm_id, user_id, user_name, date, action, data)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
                daily.isDoBased ? 'do_based' : 'schedule',
                daily.pondId,
                daily.farmId,
                userId || 'system',
                userName || 'api',
                daily.date,
                action,
                JSON.stringify(daily),
            ]
        );
    } catch (error) {
        logger.error(`[Aeration] Error logging routine daily ${routineTemplateDailyId}: ${error.message}`);
    }
};
