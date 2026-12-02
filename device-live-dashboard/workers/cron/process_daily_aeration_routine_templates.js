import { logger } from '../../interfaces/logger.js';
import { pool } from '../../interfaces/db/db_context.js';
import { driver } from '../../interfaces/db/neo4j_context.js';
import { formatInTimeZone } from 'date-fns-tz';
import { logRoutineDailyToDB } from '../../interfaces/db/live_aeration/routine-template-daily.js';
import { getStarterDevicesByPondId } from '../../interfaces/db/live_aeration/starter-routine.js';
import { getDASDevicesByPondId } from '../../interfaces/db/das.js';
import { notifyUpdateConfig } from '../../interfaces/rpc.js';
import { sendDeviceLog } from '../../interfaces/device-log-consumer.js';
import { DAS_LOG_ACTION_TYPE, STARTER_LOG_ACTION_TYPE } from '../../enum.js';


const getFarmsByTimezone = async (timezone) => {
    const session = driver.session();
    try {
        const result = await session.run(`
            MATCH (f:Farm)
            WHERE f.timezone = $timezone
            RETURN f.id as farmId, f.name as farmName
        `, { timezone });
        return result.records.map(r => ({
            farmId: r.get('farmId'),
            farmName: r.get('farmName'),
        }));
    } finally {
        await session.close();
    }
};

const getAerationRoutineTemplates = async (farmIds, dateStr) => {
    try {
        const sql = `
            SELECT *
            FROM live_aeration.routine_templates
            WHERE farm_id = ANY($1)
              AND start_date <= $2::date
              AND (end_date IS NULL OR end_date >= $2::date)
        `;
        const result = await pool.query(sql, [farmIds, dateStr]);
        return result.rows;
    } catch (error) {
        logger.error(`[Aeration Cron] Error fetching routine templates: ${error.message}`);
        return [];
    }
};

const getRoutineTemplateSlots = async (routineTemplateId) => {
    try {
        const sql = `
            SELECT * FROM live_aeration.routine_template_slots
            WHERE routine_template_id = $1
            ORDER BY start_time
        `;
        const result = await pool.query(sql, [routineTemplateId]);
        return result.rows;
    } catch (error) {
        logger.error(`[Aeration Cron] Error fetching routine template slots: ${error.message}`);
        return [];
    }
};

const insertRoutineTemplateDaily = async (rt, dateStr) => {
    try {
        const result = await pool.query(
            `INSERT INTO live_aeration.routine_template_daily
                (routine_template_id, farm_id, pond_id, pond_name, template_id, template_name, date, is_do_based)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING *`,
            [
                rt.id,
                rt.farm_id,
                rt.pond_id,
                rt.pond_name,
                rt.template_id || null,
                rt.template_name || null,
                dateStr,
                rt.is_do_based || false,
            ]
        );
        return result.rows[0];
    } catch (error) {
        logger.error(`[Aeration Cron] Error inserting routine_template_daily for rt ${rt.id}: ${error.message}`);
        return null;
    }
};

const createConfigSnapshot = async (client, dailySlotId, aerationConfigId) => {
    const configResult = await client.query(
        `SELECT id, name, sequence FROM live_aeration.aeration_configs WHERE id = $1`,
        [aerationConfigId]
    );
    if (!configResult.rows.length) return;
    const config = configResult.rows[0];
    await client.query(
        `INSERT INTO live_aeration.routine_daily_slot_config_snapshot
            (daily_slot_id, aeration_config_id, name, sequence)
         VALUES ($1, $2, $3, $4)`,
        [dailySlotId, config.id, config.name, config.sequence]
    );
};

const createDoRuleSnapshots = async (client, dailySlotId, doRuleIds) => {
    if (!doRuleIds || !doRuleIds.length) return;
    const rulesResult = await client.query(
        `SELECT id, condition, value, min_value, max_value, sequence
         FROM live_aeration.do_rules
         WHERE id = ANY($1)`,
        [doRuleIds]
    );
    for (const rule of rulesResult.rows) {
        await client.query(
            `INSERT INTO live_aeration.routine_daily_slot_do_rule_snapshot
                (daily_slot_id, do_rule_id, condition, value, min_value, max_value, sequence)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT (daily_slot_id, do_rule_id) DO NOTHING`,
            [dailySlotId, rule.id, rule.condition, rule.value, rule.min_value, rule.max_value, rule.sequence]
        );
    }
};

const createDailySlots = async (rt, dailyId) => {
    const slots = await getRoutineTemplateSlots(rt.id);
    if (!slots.length) return;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        for (const slot of slots) {
            const slotResult = await client.query(
                `INSERT INTO live_aeration.routine_template_daily_slots
                    (routine_template_daily_id, start_time, end_time, mode, sequence, do_rule_ids, aeration_config_id)
                 VALUES ($1, $2, $3, $4, $5, $6, $7)
                 RETURNING *`,
                [
                    dailyId,
                    slot.start_time,
                    slot.end_time,
                    slot.mode,
                    slot.sequence || [],
                    slot.do_rule_ids || [],
                    slot.aeration_config_id || null,
                ]
            );
            const dailySlot = slotResult.rows[0];

            if (slot.mode === 'config' && slot.aeration_config_id) {
                await createConfigSnapshot(client, dailySlot.id, slot.aeration_config_id);
            }

            if (slot.mode === 'do_based' && slot.do_rule_ids && slot.do_rule_ids.length) {
                await createDoRuleSnapshots(client, dailySlot.id, slot.do_rule_ids);
            }
        }

        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(`[Aeration Cron] Error creating daily slots for dailyId ${dailyId}: ${error.message}`);
    } finally {
        client.release();
    }
};

const upsertCurrentRunningRoutine = async (rt, dailyId, dateStr) => {
    try {
        await pool.query(
            `INSERT INTO live_aeration.current_running_routine
                (pond_id, farm_id, pond_name, date, routine_template_daily_id)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (pond_id, date) DO UPDATE SET
                routine_template_daily_id = EXCLUDED.routine_template_daily_id,
                farm_id                   = EXCLUDED.farm_id,
                pond_name                 = EXCLUDED.pond_name,
                updated_at                = CURRENT_TIMESTAMP`,
            [rt.pond_id, rt.farm_id, rt.pond_name, dateStr, dailyId]
        );
    } catch (error) {
        logger.error(`[Aeration Cron] Error upserting current_running_routine for pond ${rt.pond_id}: ${error.message}`);
    }
};


export const notifyStarterDevicesForPond = async (pondId) => {
    try {
        const deviceIds = await getStarterDevicesByPondId(pondId);
        if (deviceIds.length > 0) {
            await notifyUpdateConfig(deviceIds, 'updateRoutine', { deviceType: "Starter", action: STARTER_LOG_ACTION_TYPE.RPC_UPDATE_ROUTINE });
        }
    } catch (error) {
        logger.error(`[Aeration] notifyStarterDevicesForPond failed for pond ${pondId}: ${error.message}`);
    }
};

export const notifyDASDevicesForPond = async (pondId) => {
    try {
        const deviceIds = await getDASDevicesByPondId(pondId);
        if (deviceIds.length > 0) {
            await notifyUpdateConfig(deviceIds, 'updateRoutine', { deviceType: "DAS", action: DAS_LOG_ACTION_TYPE.RPC_UPDATE_ROUTINE });
        }
    } catch (error) {
        logger.error(`[Aeration] notifyDASDevicesForPond failed for pond ${pondId}: ${error.message}`);
    }
};

// Push a per-device ELK log for a routine change on every DAS under the pond.
export const logDASRoutineChange = async (pondId, action, payload, userId, userName) => {
    try {
        const deviceIds = await getDASDevicesByPondId(pondId);
        for (const deviceId of deviceIds) {
            await sendDeviceLog(deviceId, 'DAS', action, payload, userId, userName);
        }
    } catch (error) {
        logger.error(`[Aeration] logDASRoutineChange failed for pond ${pondId}: ${error.message}`);
    }
};

const processRoutineTemplate = async (rt, dateStr, source = 'cron') => {
    // Insert the daily record
    const daily = await insertRoutineTemplateDaily(rt, dateStr);
    if (!daily) return null;

    // Copy slots + create snapshots
    await createDailySlots(rt, daily.id);

    // Upsert current running routine for the pond
    await upsertCurrentRunningRoutine(rt, daily.id, dateStr);

    // Notify starter and DAS devices to pick up the new routine
    await notifyStarterDevicesForPond(rt.pond_id);
    await notifyDASDevicesForPond(rt.pond_id);

    // Audit log
    await logRoutineDailyToDB(daily.id, 'ROUTINE_CREATION', rt.user_id, rt.user_name || source);

    // Per-device ELK log for the plan creation on every Starter under the pond.
    try {
        const deviceIds = await getStarterDevicesByPondId(rt.pond_id);
        for (const deviceId of deviceIds) {
            await sendDeviceLog(deviceId, 'Starter', STARTER_LOG_ACTION_TYPE.ROUTINE_CREATION,
                { dailyId: daily.id, pondId: rt.pond_id, date: dateStr, source }, rt.user_id || null, rt.user_name || source);
        }
    } catch (err) {
        logger.error(`[Aeration ${source}] Error sending ROUTINE_CREATION device log for pond ${rt.pond_id}: ${err.message}`);
    }
    await logDASRoutineChange(rt.pond_id, DAS_LOG_ACTION_TYPE.ROUTINE_CREATION,
        { dailyId: daily.id, pondId: rt.pond_id, date: dateStr, source }, rt.user_id || null, rt.user_name || source);

    logger.info(`[Aeration ${source}] Processed routine ${rt.id} for pond ${rt.pond_id} on ${dateStr}`);
    return daily;
};

export const processDailyAerationRoutine = async (timezone) => {
    try {
        const farms = await getFarmsByTimezone(timezone);
        if (!farms.length) return;

        const farmIds = farms.map(f => f.farmId);
        const dateStr = formatInTimeZone(new Date(), timezone, 'yyyy-MM-dd');

        logger.info(`[Aeration Cron] Processing ${farms.length} farms for ${dateStr} (${timezone})`);

        const routineTemplates = await getAerationRoutineTemplates(farmIds, dateStr);
        if (!routineTemplates.length) {
            logger.info(`[Aeration Cron] No routine templates found for ${dateStr}`);
            return;
        }

        for (const rt of routineTemplates) {
            try {
                // Skip if a daily already exists for this template + date
                const existing = await pool.query(
                    `SELECT id FROM live_aeration.routine_template_daily
                     WHERE routine_template_id = $1 AND date = $2::date`,
                    [rt.id, dateStr]
                );
                if (existing.rows.length > 0) continue;

                await processRoutineTemplate(rt, dateStr, 'cron');
            } catch (err) {
                logger.error(`[Aeration Cron] Error processing routine ${rt.id}: ${err.message}`);
            }
        }
    } catch (error) {
        logger.error(`[Aeration Cron] Error: ${error.message}`);
    }
};

export const processAerationRoutineTemplateObject = async (rt, dateStr) => {
    try {
        const pondId = rt.pond_id || rt.pondId;

        // Normalize to snake_case for internal helpers
        const normalized = {
            id: rt.id,
            farm_id: rt.farm_id || rt.farmId,
            pond_id: pondId,
            pond_name: rt.pond_name || rt.pondName,
            template_id: rt.template_id || rt.templateId || null,
            template_name: rt.template_name || rt.templateName || null,
            is_do_based: rt.is_do_based ?? rt.isDoBased ?? false,
            user_id: rt.user_id || rt.userId || null,
            user_name: rt.user_name || rt.userName || null,
        };

        // If a daily already exists, skip — existing plan is preserved
        const existing = await pool.query(
            `SELECT id FROM live_aeration.routine_template_daily
             WHERE routine_template_id = $1 AND date = $2::date`,
            [normalized.id, dateStr]
        );
        if (existing.rows.length > 0) {
            return { success: true, daily: existing.rows[0], skipped: true };
        }

        const daily = await processRoutineTemplate(normalized, dateStr, 'api');
        if (!daily) return { success: false, message: 'Failed to create daily routine' };

        return { success: true, daily };
    } catch (error) {
        logger.error(`[Aeration API] Error processing routine object: ${error.message}`);
        throw error;
    }
};

export const processSpecificAerationRoutineTemplate = async (routineTemplateId, dateStr) => {
    try {
        const result = await pool.query(
            `SELECT * FROM live_aeration.routine_templates WHERE id = $1`,
            [routineTemplateId]
        );
        if (!result.rows.length) {
            logger.warn(`[Aeration API] Routine template ${routineTemplateId} not found`);
            return;
        }

        await processAerationRoutineTemplateObject(result.rows[0], dateStr);

        logger.info(`[Aeration API] Processed specific routine ${routineTemplateId} for ${dateStr}`);
    } catch (error) {
        logger.error(`[Aeration API] Error processing specific routine ${routineTemplateId}: ${error.message}`);
    }
};
