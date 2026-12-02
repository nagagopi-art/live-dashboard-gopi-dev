import { logger } from '../../logger.js';
import { pool } from '../db_context.js';
import { driver } from "../neo4j_context.js";
import { getFeederReadingsByLocationIds } from '../../kv.js';
import { formatInTimeZone } from 'date-fns-tz';
import { updateHydrophoneLocationFeedingConfigV2 } from './hydrophone-location.js';
import { getFarmResetTime } from '../../../workers/cron/process_dialy_routine_templates.js';
import { getSlotDuration } from '../../../utils.js';

const DEFAULT_HYDROPHONE_CONTROLS = {
    controlMode: 'fixed',
    episodeDuration: 5400,
    breakDuration: 600,
    initialCycleSpinDuration: 8,
    initialCycleIntervalDuration: 300,
    cycleThreshold: 10,
    callingThreshold: 10,
    trendDecisionCycles: 5,
    callingSpinDuration: 6,
    callingInterval: 300,
    increasePercentage: 20,
    feedRateDownPercentage: 0,
    feedRateUpPercentage: 0,
    callingFeedRateOffset: 0,
    controlAlgorithm: {
        adjustments: {
            high_positive_slope: { spin_time_adjustment: 0.1, interval_adjustment: -0.1 },
            medium_positive_slope: { spin_time_adjustment: 0.1, interval_adjustment: 0 },
            flat_slope: { spin_time_adjustment: 0.1, interval_adjustment: 0 },
            medium_negative_slope: { spin_time_adjustment: -0.1, interval_adjustment: 0 },
            high_negative_slope: { spin_time_adjustment: -0.1, interval_adjustment: 0.1 }
        },
        constraints: {
            min_spin_time: 5,
            max_spin_time: 12,
            min_cycle_interval: 240,
            max_cycle_interval: 600
        }
    }
};

export const getRoutineTemplateDailyFromDB = async (id) => {
    try {
        const query = `
            SELECT
                rtd.id,
                rtd.routine_template_id AS "routineTemplateId",
                rtd.tenant_id AS "tenantId",
                rtd.farm_id AS "farmId",
                rtd.pond_id AS "pondId",
                rtd.pond_name AS "pondName",
                rtd.zone_id AS "zoneId",
                rtd.zone_name AS "zoneName",
                rtd.mode_id AS "modeId",
                rtd.mode,
                rtd.level,
                rtd.feed_template_id AS "feedTemplateId",
                ft.template_name AS "feedTemplateName",
                ft.reset_time AS "resetTime",
                ft.is_fixed AS "isFixed",
                ROUND(rtd.feed_rate::numeric, 2) AS "feedRate",
                rtd.esf,
                rtd.feed_interval AS "feedInterval",
                rtd.feed_type_id AS "feedTypeId",
                rtd.feed_type AS "feedType",
                ROUND(rtd.today_dispensed_feed::numeric, 2) AS "todayDispensedFeed",
                TO_CHAR(rtd.routine_date, 'YYYY-MM-DD') AS "routineDate",
                rtd.created_at AS "createdAt",
                rtd.updated_at AS "updatedAt",
                rtd.is_active AS "isActive",
                (
                    SELECT json_agg(
                        json_build_object(
                            'startTime', start_time,
                            'endTime', end_time,
                            'slotId', id,
                            'totalFeed', ROUND(total_feed::numeric, 2),
                            'esf', esf,
                            'feedRate', ROUND(feed_rate::numeric, 2),
                            'feedInterval', feed_interval,
                            'feedRatio', feed_ratio,
                            'date', TO_CHAR(date, 'YYYY-MM-DD'),
                            'isActive', is_active
                        ) ORDER BY start_time
                    )
                    FROM live_feed.daily_routine_slots
                    WHERE routine_template_daily_id = rtd.id
                ) AS slots,
                CASE WHEN dhc.id IS NOT NULL THEN json_build_object(
                    'increasePercentage', dhc.increase_percentage,
                    'episodeDuration', dhc.episode_duration,
                    'breakDuration', dhc.break_duration,
                    'initialCycleSpinDuration', dhc.initial_cycle_spin_duration,
                    'initialCycleIntervalDuration', dhc.initial_cycle_interval_duration,
                    'cycleThreshold', dhc.cycle_threshold,
                    'callingThreshold', dhc.calling_threshold,
                    'trendDecisionCycles', dhc.trend_decision_cycles,
                    'callingSpinDuration', dhc.calling_spin_duration,
                    'callingInterval', dhc.calling_interval,
                    'controlAlgorithm', dhc.control_algorithm,
                    'feedRateDownPercentage', dhc.feed_rate_down_percentage,
                    'feedRateUpPercentage', dhc.feed_rate_up_percentage,
                    'controlMode', dhc.control_mode,
                    'callingFeedRateOffset', dhc.calling_feed_rate_offset
                ) ELSE NULL END AS controls
            FROM live_feed.routine_template_daily rtd
            LEFT JOIN live_feed.feed_templates ft ON rtd.feed_template_id = ft.id
            LEFT JOIN live_feed.daily_hydrophone_controlls dhc ON dhc.routine_template_daily_id = rtd.id
            WHERE rtd.id = $1
        `;
        const result = await pool.query(query, [id]);
        if (result.rows.length === 0) {
            return null;
        }
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const deleteRoutineTemplateDailyFromDB = async (id) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        await client.query(`
            DELETE FROM live_feed.daily_routine_feeder_slots
            WHERE routine_slot_id IN (
                SELECT id FROM live_feed.daily_routine_slots
                WHERE routine_template_daily_id = $1
            )
        `, [id]);

        await client.query(`
            DELETE FROM live_feed.daily_routine_slots
            WHERE routine_template_daily_id = $1
        `, [id]);

        await client.query(`
            DELETE FROM live_feed.feeder_running_mode
            WHERE routine_template_daily_id = $1
        `, [id]);

        await client.query(`
            DELETE FROM live_feed.daily_hydrophone_controlls
            WHERE routine_template_daily_id = $1
        `, [id]);

        const result = await client.query(`
            DELETE FROM live_feed.routine_template_daily
            WHERE id = $1
            RETURNING *
        `, [id]);

        if (result.rowCount === 0) {
            await client.query('ROLLBACK');
            return null;
        }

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

export const deleteAllRoutineTemplateDailyFromDB = async () => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const countResult = await client.query('SELECT COUNT(*) as count FROM live_feed.routine_template_daily');
        const initialCount = parseInt(countResult.rows[0].count);

        await client.query(`
            DELETE FROM live_feed.daily_routine_feeder_slots
            WHERE routine_slot_id IN (
                SELECT id FROM live_feed.daily_routine_slots
                WHERE routine_template_daily_id IN (
                    SELECT id FROM live_feed.routine_template_daily
                )
            )
        `);

        await client.query(`
            DELETE FROM live_feed.daily_routine_slots
            WHERE routine_template_daily_id IN (
                SELECT id FROM live_feed.routine_template_daily
            )
        `);

        await client.query(`
            DELETE FROM live_feed.feeder_running_mode
            WHERE routine_template_daily_id IN (
                SELECT id FROM live_feed.routine_template_daily
            )
        `);

        await client.query(`
            DELETE FROM live_feed.daily_hydrophone_controlls
            WHERE routine_template_daily_id IN (
                SELECT id FROM live_feed.routine_template_daily
            )
        `);

        const result = await client.query(`
            DELETE FROM live_feed.routine_template_daily
            RETURNING *
        `);

        await client.query('COMMIT');
        return { deletedCount: initialCount, deletedRecords: result.rows };
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const softDeleteRoutineTemplateDailyFromDB = async (id) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const fetchResult = await client.query(`
            SELECT id, pond_id AS "pondId", zone_id AS "zoneId", level,
                routine_template_id AS "routineTemplateId", TO_CHAR(routine_date, 'YYYY-MM-DD') AS "routineDate"
            FROM live_feed.routine_template_daily
            WHERE id = $1
        `, [id]);

        if (fetchResult.rowCount === 0) {
            await client.query('ROLLBACK');
            return null;
        }

        await client.query(`
            UPDATE live_feed.routine_template_daily
            SET is_soft_deleted = true, routine_template_id = NULL, updated_at = NOW()
            WHERE id = $1
        `, [id]);

        await client.query(`
            DELETE FROM live_feed.feeder_running_mode
            WHERE routine_template_daily_id = $1
        `, [id]);

        await client.query('COMMIT');
        return fetchResult.rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const insertRoutineTemplateDaily = async (rt, dateStr) => {
    try {
        const insertSql = `INSERT INTO live_feed.routine_template_daily (routine_template_id, tenant_id, farm_id, pond_id, pond_name, zone_id, zone_name, mode_id, mode, level, feed_template_id, feed_rate, esf, feed_interval, feed_type_id, feed_type, today_dispensed_feed, routine_date)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
        RETURNING id`;
        const result = await pool.query(insertSql, [rt.routineTemplateId || null, rt.tenantId, rt.farmId, rt.pondId, rt.pondName, rt.zoneId, rt.zoneName, rt.modeId, rt.mode, rt.level, rt.feedTemplateId, rt.feedRate, rt.esf, rt.feedInterval, rt.feedTypeId, rt.feedType, rt.todayDispensedFeed, dateStr]);
        const id = result.rows[0].id;

        if (rt.mode === 'hydrophone') {
            if (rt.controls != null) {
                await pool.query(`
                INSERT INTO live_feed.daily_hydrophone_controlls (routine_template_daily_id, increase_percentage, episode_duration, break_duration, initial_cycle_spin_duration, initial_cycle_interval_duration, cycle_threshold, calling_threshold, trend_decision_cycles, calling_spin_duration, calling_interval, control_algorithm, feed_rate_down_percentage, feed_rate_up_percentage, control_mode, calling_feed_rate_offset)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
            `, [id, rt.controls.increasePercentage, rt.controls.episodeDuration, rt.controls.breakDuration, rt.controls.initialCycleSpinDuration, rt.controls.initialCycleIntervalDuration, rt.controls.cycleThreshold, rt.controls.callingThreshold, rt.controls.trendDecisionCycles, rt.controls.callingSpinDuration, rt.controls.callingInterval, rt.controls.controlAlgorithm, rt.controls.feedRateDownPercentage, rt.controls.feedRateUpPercentage, rt.controls.controlMode, rt.controls.callingFeedRateOffset ?? 0]);
            } else if (rt.feedTemplateId != null) {
                await pool.query(`
                INSERT INTO live_feed.daily_hydrophone_controlls (routine_template_daily_id, increase_percentage, episode_duration, break_duration, initial_cycle_spin_duration, initial_cycle_interval_duration, cycle_threshold, calling_threshold, trend_decision_cycles, calling_spin_duration, calling_interval, control_algorithm, feed_rate_down_percentage, feed_rate_up_percentage, control_mode, calling_feed_rate_offset)
                SELECT $1, increase_percentage, episode_duration, break_duration, initial_cycle_spin_duration, initial_cycle_interval_duration, cycle_threshold, calling_threshold, trend_decision_cycles, calling_spin_duration, calling_interval, control_algorithm, feed_rate_down_percentage, feed_rate_up_percentage, control_mode, calling_feed_rate_offset
                FROM live_feed.hydrophone_controlls
                WHERE feed_template_id = $2
            `, [id, rt.feedTemplateId]);
            }
        }

        return id;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export async function getActiveHydrophonesWithConfig(pondId, zoneId, level) {
    const session = driver.session();
    try {
        let query = '';
        if (level === 'POND') {
            query = `
                MATCH (p:Pond {id: $pondId})-[:POND_CONTAINS]->(z:Zone)-[:ZONE_CONTAINS]->(hpl:HydrophoneLocation)-[:HAS]->(h:Hydrophone)
                RETURN hpl.id as hydrophoneLocationId, hpl.name as hydrophoneLocationName, z.id as zoneId, z.name as zoneName, h.deviceId as deviceId, hpl.feedingconfigV2 as config
            `;
        } else {
            query = `
                MATCH (z:Zone {id: $zoneId})-[:ZONE_CONTAINS]->(hpl:HydrophoneLocation)-[:HAS]->(h:Hydrophone)
                RETURN hpl.id as hydrophoneLocationId, hpl.name as hydrophoneLocationName, z.id as zoneId, z.name as zoneName, h.deviceId as deviceId, hpl.feedingconfigV2 as config
            `;
        }
        const params = level === 'POND' ? { pondId } : { zoneId };
        const result = await session.run(query, params);
        return result.records.map(record => ({
            hydrophoneLocationId: record.get('hydrophoneLocationId'),
            hydrophoneLocationName: record.get('hydrophoneLocationName'),
            zoneId: record.get('zoneId'),
            zoneName: record.get('zoneName'),
            deviceId: record.get('deviceId'),
            config: record.get('config') ? JSON.parse(record.get('config')) : null
        }));
    } finally {
        await session.close();
    }
}

export const createSwitchedModeSingleSlotToDB = async (rt, routineTemplateDailyId, slot, feeders, currentDateStr, userId, userName) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const feederCount = feeders.length;
        const totalFeed = rt.todayDispensedFeed;
        const eachFeederTotalFeed = totalFeed / feederCount;
        const feedInterval = rt.feedInterval;
        const feedRate = rt.feedRate;

        const hydrophones = await getActiveHydrophonesWithConfig(rt.pondId, rt.zoneId, rt.level);
        let hydrophoneDevices = hydrophones.map(h => h.deviceId);

        if (rt.mode == 'hydrophone') {
            const hydrophoneLocationIds = hydrophones.map(h => h.hydrophoneLocationId);
            if (hydrophones.length > 0) {
                await updateHydrophoneLocationFeedingConfigV2(hydrophoneLocationIds, hydrophones[0].config || DEFAULT_HYDROPHONE_CONTROLS, userId, userName);
            }
            const config = hydrophones.length > 0 ? (hydrophones[0].config || {}) : {};
            if (Object.keys(config).length > 0) {
                await client.query(`
                    INSERT INTO live_feed.daily_hydrophone_controlls (routine_template_daily_id, increase_percentage, episode_duration, break_duration, initial_cycle_spin_duration, initial_cycle_interval_duration, cycle_threshold, calling_threshold, trend_decision_cycles, calling_spin_duration, calling_interval, control_algorithm, feed_rate_down_percentage, feed_rate_up_percentage, control_mode, calling_feed_rate_offset)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
                    ON CONFLICT (routine_template_daily_id) DO UPDATE SET
                        increase_percentage = EXCLUDED.increase_percentage,
                        episode_duration = EXCLUDED.episode_duration,
                        break_duration = EXCLUDED.break_duration,
                        initial_cycle_spin_duration = EXCLUDED.initial_cycle_spin_duration,
                        initial_cycle_interval_duration = EXCLUDED.initial_cycle_interval_duration,
                        cycle_threshold = EXCLUDED.cycle_threshold,
                        calling_threshold = EXCLUDED.calling_threshold,
                        trend_decision_cycles = EXCLUDED.trend_decision_cycles,
                        calling_spin_duration = EXCLUDED.calling_spin_duration,
                        calling_interval = EXCLUDED.calling_interval,
                        control_algorithm = EXCLUDED.control_algorithm,
                        feed_rate_down_percentage = EXCLUDED.feed_rate_down_percentage,
                        feed_rate_up_percentage = EXCLUDED.feed_rate_up_percentage,
                        control_mode = EXCLUDED.control_mode,
                        calling_feed_rate_offset = EXCLUDED.calling_feed_rate_offset,
                        updated_at = NOW()
                `, [
                    routineTemplateDailyId,
                    config.increasePercentage ?? 0,
                    config.episodeDuration ?? 0,
                    config.breakDuration ?? 0,
                    config.initialCycleSpinDuration ?? 0,
                    config.initialCycleIntervalDuration ?? 0,
                    config.cycleThreshold ?? 0,
                    config.callingThreshold ?? 0,
                    config.trendDecisionCycles ?? 0,
                    config.callingSpinDuration ?? 0,
                    config.callingInterval ?? 0,
                    config.controlAlgorithm ? (typeof config.controlAlgorithm === 'string' ? config.controlAlgorithm : JSON.stringify(config.controlAlgorithm)) : '{}',
                    config.feedRateDownPercentage ?? 0,
                    config.feedRateUpPercentage ?? 0,
                    config.controlMode ?? 'custom',
                    config.callingFeedRateOffset ?? 0
                ]);
            }
        }

        const insertSlotSql = `
            INSERT INTO live_feed.daily_routine_slots
            (tenant_id, farm_id, pond_id, zone_id, level, routine_template_daily_id, start_time, end_time, total_feed, feed_rate, esf, feed_interval, feed_ratio, date)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
            RETURNING id
        `;

        const slotResult = await client.query(insertSlotSql, [
            rt.tenantId, rt.farmId, rt.pondId, rt.zoneId, rt.level,
            routineTemplateDailyId, slot.startTime, slot.endTime,
            totalFeed, feedRate, rt.esf || 0, feedInterval,
            Math.round(slot.feedRatio || 100), currentDateStr
        ]);

        const routineSlotId = slotResult.rows[0].id;

        const feederSlots = feeders.map(feeder => ({
            tenant_id: rt.tenantId, farm_id: rt.farmId, pond_id: rt.pondId, pond_name: rt.pondName,
            zone_id: feeder.zoneId, feeder_location_id: feeder.feederLocationId,
            routine_slot_id: routineSlotId, total_feed: eachFeederTotalFeed,
            esf: rt.esf || 0, feed_interval: feedInterval,
            start_time: slot.startTime, end_time: slot.endTime,
            feed_type_id: rt.feedTypeId, feed_rate: feedRate, date: currentDateStr
        }));

        if (feederSlots.length > 0) {
            const placeholders = feederSlots.map((_, i) => `($${i * 15 + 1}, $${i * 15 + 2}, $${i * 15 + 3}, $${i * 15 + 4}, $${i * 15 + 5}, $${i * 15 + 6}, $${i * 15 + 7}, $${i * 15 + 8}, $${i * 15 + 9}, $${i * 15 + 10}, $${i * 15 + 11}, $${i * 15 + 12}, $${i * 15 + 13}, $${i * 15 + 14}, $${i * 15 + 15})`).join(', ');
            const sql = `INSERT INTO live_feed.daily_routine_feeder_slots (tenant_id, farm_id, pond_id, pond_name, zone_id, feeder_location_id, routine_slot_id, total_feed, esf, feed_interval, start_time, end_time, feed_type_id, feed_rate, date) VALUES ${placeholders}`;
            const params = feederSlots.flatMap(fs => [
                fs.tenant_id, fs.farm_id, fs.pond_id, fs.pond_name, fs.zone_id,
                fs.feeder_location_id, fs.routine_slot_id, fs.total_feed, fs.esf,
                fs.feed_interval, fs.start_time, fs.end_time, fs.feed_type_id, fs.feed_rate, fs.date
            ]);
            await client.query(sql, params);
        }

        if (feeders.length > 0) {
            const feederModePlaceholders = feeders.map((_, i) => `($${i * 9 + 1},$${i * 9 + 2},$${i * 9 + 3},$${i * 9 + 4},$${i * 9 + 5},$${i * 9 + 6},$${i * 9 + 7},$${i * 9 + 8},$${i * 9 + 9})`).join(',');
            const feederModeParams = feeders.flatMap(feeder => [
                rt.tenantId, rt.farmId, rt.pondId,
                feeder.zoneId || rt.zoneId || null, feeder.feederLocationId,
                routineTemplateDailyId, rt.modeId, rt.mode, currentDateStr
            ]);
            await client.query(`
                INSERT INTO live_feed.feeder_running_mode
                (tenant_id, farm_id, pond_id, zone_id, feeder_location_id, routine_template_daily_id, mode_id, mode, date)
                VALUES ${feederModePlaceholders}
                ON CONFLICT (feeder_location_id, date) DO UPDATE SET
                    routine_template_daily_id = EXCLUDED.routine_template_daily_id,
                    mode_id = EXCLUDED.mode_id,
                    mode = EXCLUDED.mode,
                    updated_at = CURRENT_TIMESTAMP
            `, feederModeParams);
        }

        await client.query('COMMIT');
        return { routineSlotId, hydrophoneDevices };
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const createSwitchedModeMultipleSlotsToDB = async (rt, routineTemplateDailyId, slots, feeders, currentDateStr, userId, userName) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const feederCount = feeders.length;
        const isScheduleMode = rt.mode === 'schedule';

        const hydrophones = await getActiveHydrophonesWithConfig(rt.pondId, rt.zoneId, rt.level);
        let hydrophoneDevices = hydrophones.map(h => h.deviceId);

        if (rt.mode == 'hydrophone') {
            const hydrophoneLocationIds = hydrophones.map(h => h.hydrophoneLocationId);
            if (hydrophones.length > 0) {
                await updateHydrophoneLocationFeedingConfigV2(hydrophoneLocationIds, hydrophones[0].config || DEFAULT_HYDROPHONE_CONTROLS, userId, userName);
            }
            const config = hydrophones.length > 0 ? (hydrophones[0].config || {}) : {};
            if (Object.keys(config).length > 0) {
                await client.query(`
                    INSERT INTO live_feed.daily_hydrophone_controlls (routine_template_daily_id, increase_percentage, episode_duration, break_duration, initial_cycle_spin_duration, initial_cycle_interval_duration, cycle_threshold, calling_threshold, trend_decision_cycles, calling_spin_duration, calling_interval, control_algorithm, feed_rate_down_percentage, feed_rate_up_percentage, control_mode, calling_feed_rate_offset)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
                    ON CONFLICT (routine_template_daily_id) DO UPDATE SET
                        increase_percentage = EXCLUDED.increase_percentage,
                        episode_duration = EXCLUDED.episode_duration,
                        break_duration = EXCLUDED.break_duration,
                        initial_cycle_spin_duration = EXCLUDED.initial_cycle_spin_duration,
                        initial_cycle_interval_duration = EXCLUDED.initial_cycle_interval_duration,
                        cycle_threshold = EXCLUDED.cycle_threshold,
                        calling_threshold = EXCLUDED.calling_threshold,
                        trend_decision_cycles = EXCLUDED.trend_decision_cycles,
                        calling_spin_duration = EXCLUDED.calling_spin_duration,
                        calling_interval = EXCLUDED.calling_interval,
                        control_algorithm = EXCLUDED.control_algorithm,
                        feed_rate_down_percentage = EXCLUDED.feed_rate_down_percentage,
                        feed_rate_up_percentage = EXCLUDED.feed_rate_up_percentage,
                        control_mode = EXCLUDED.control_mode,
                        calling_feed_rate_offset = EXCLUDED.calling_feed_rate_offset,
                        updated_at = NOW()
                `, [
                    routineTemplateDailyId,
                    config.increasePercentage ?? 0,
                    config.episodeDuration ?? 0,
                    config.breakDuration ?? 0,
                    config.initialCycleSpinDuration ?? 0,
                    config.initialCycleIntervalDuration ?? 0,
                    config.cycleThreshold ?? 0,
                    config.callingThreshold ?? 0,
                    config.trendDecisionCycles ?? 0,
                    config.callingSpinDuration ?? 0,
                    config.callingInterval ?? 0,
                    config.controlAlgorithm ? (typeof config.controlAlgorithm === 'string' ? config.controlAlgorithm : JSON.stringify(config.controlAlgorithm)) : '{}',
                    config.feedRateDownPercentage ?? 0,
                    config.feedRateUpPercentage ?? 0,
                    config.controlMode ?? 'custom',
                    config.callingFeedRateOffset ?? 0
                ]);
            }
        }

        const insertSlotSql = `
            INSERT INTO live_feed.daily_routine_slots
            (tenant_id, farm_id, pond_id, zone_id, level, routine_template_daily_id, start_time, end_time, total_feed, feed_rate, esf, feed_interval, feed_ratio, date)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
            RETURNING id
        `;

        for (const slot of slots) {
            const slotTotalFeed = isScheduleMode ? (slot.totalFeed ?? 0) : rt.todayDispensedFeed;
            const slotFeedRate = isScheduleMode ? (slot.feedRate ?? 0) : rt.feedRate;
            const slotFeedInterval = isScheduleMode ? (slot.feedInterval ?? 0) : rt.feedInterval;
            const slotEsf = isScheduleMode ? (slot.esf ?? rt.esf ?? 0) : (rt.esf || 0);
            const slotFeedRatio = Math.round(slot.feedRatio ?? 100);
            const eachFeederTotalFeed = feederCount > 0 ? slotTotalFeed / feederCount : 0;

            const slotResult = await client.query(insertSlotSql, [
                rt.tenantId, rt.farmId, rt.pondId, rt.zoneId, rt.level,
                routineTemplateDailyId, slot.startTime, slot.endTime,
                slotTotalFeed, slotFeedRate, slotEsf, slotFeedInterval, slotFeedRatio, currentDateStr
            ]);

            const routineSlotId = slotResult.rows[0].id;

            const feederSlots = feeders.map(feeder => ({
                tenant_id: rt.tenantId, farm_id: rt.farmId, pond_id: rt.pondId, pond_name: rt.pondName,
                zone_id: feeder.zoneId, feeder_location_id: feeder.feederLocationId,
                routine_slot_id: routineSlotId, total_feed: eachFeederTotalFeed,
                esf: slotEsf, feed_interval: slotFeedInterval,
                start_time: slot.startTime, end_time: slot.endTime,
                feed_type_id: rt.feedTypeId, feed_rate: slotFeedRate, date: currentDateStr
            }));

            if (feederSlots.length > 0) {
                const placeholders = feederSlots.map((_, i) => `($${i * 15 + 1}, $${i * 15 + 2}, $${i * 15 + 3}, $${i * 15 + 4}, $${i * 15 + 5}, $${i * 15 + 6}, $${i * 15 + 7}, $${i * 15 + 8}, $${i * 15 + 9}, $${i * 15 + 10}, $${i * 15 + 11}, $${i * 15 + 12}, $${i * 15 + 13}, $${i * 15 + 14}, $${i * 15 + 15})`).join(', ');
                const sql = `INSERT INTO live_feed.daily_routine_feeder_slots (tenant_id, farm_id, pond_id, pond_name, zone_id, feeder_location_id, routine_slot_id, total_feed, esf, feed_interval, start_time, end_time, feed_type_id, feed_rate, date) VALUES ${placeholders}`;
                const params = feederSlots.flatMap(fs => [
                    fs.tenant_id, fs.farm_id, fs.pond_id, fs.pond_name, fs.zone_id,
                    fs.feeder_location_id, fs.routine_slot_id, fs.total_feed, fs.esf,
                    fs.feed_interval, fs.start_time, fs.end_time, fs.feed_type_id, fs.feed_rate, fs.date
                ]);
                await client.query(sql, params);
            }
        }

        if (feeders.length > 0) {
            const feederModePlaceholders = feeders.map((_, i) => `($${i * 9 + 1},$${i * 9 + 2},$${i * 9 + 3},$${i * 9 + 4},$${i * 9 + 5},$${i * 9 + 6},$${i * 9 + 7},$${i * 9 + 8},$${i * 9 + 9})`).join(',');
            const feederModeParams = feeders.flatMap(feeder => [
                rt.tenantId, rt.farmId, rt.pondId,
                feeder.zoneId || rt.zoneId || null, feeder.feederLocationId,
                routineTemplateDailyId, rt.modeId, rt.mode, currentDateStr
            ]);
            await client.query(`
                INSERT INTO live_feed.feeder_running_mode
                (tenant_id, farm_id, pond_id, zone_id, feeder_location_id, routine_template_daily_id, mode_id, mode, date)
                VALUES ${feederModePlaceholders}
                ON CONFLICT (feeder_location_id, date) DO UPDATE SET
                    routine_template_daily_id = EXCLUDED.routine_template_daily_id,
                    mode_id = EXCLUDED.mode_id,
                    mode = EXCLUDED.mode,
                    updated_at = CURRENT_TIMESTAMP
            `, feederModeParams);
        }

        await client.query('COMMIT');
        return { hydrophoneDevices };
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

// Copy the given columns from routine_template_daily to its parent routine_template (if linked)
async function syncRoutineTemplateFromDaily(client, routineTemplateDailyId, columns) {
    const setClauses = columns.map(c => `${c} = rtd.${c}`).join(', ');
    await client.query(`
        UPDATE live_feed.routine_template rt
        SET ${setClauses}, updated_at = CURRENT_TIMESTAMP
        FROM live_feed.routine_template_daily rtd
        WHERE rtd.id = $1 AND rtd.routine_template_id IS NOT NULL AND rt.id = rtd.routine_template_id
    `, [routineTemplateDailyId]);
}

async function createFeedTemplateVersion(client, rtdSnapshot, controls, routineTemplateDailyId) {
    const { feedTemplateId, routineTemplateId } = rtdSnapshot;
    if (!feedTemplateId || !routineTemplateDailyId) return null;

    const ftResult = await client.query(`
        SELECT id, tenant_id, farm_id, template_name, mode_id, mode,
               feed_type_id, reset_time, parent_template_id, version_number, is_fixed
        FROM live_feed.feed_templates
        WHERE id = $1
    `, [feedTemplateId]);

    if (ftResult.rows.length === 0) return null;
    const ft = ftResult.rows[0];

    const rootId = ft.parent_template_id ?? feedTemplateId;
    let rootTemplateName = ft.template_name;
    if (ft.parent_template_id) {
        const rootResult = await client.query(
            `SELECT template_name FROM live_feed.feed_templates WHERE id = $1`,
            [rootId]
        );
        if (rootResult.rows.length > 0) rootTemplateName = rootResult.rows[0].template_name;
    }

    const versionResult = await client.query(`
        SELECT COALESCE(MAX(version_number), 1) + 1 AS next_version
        FROM live_feed.feed_templates
        WHERE id = $1 OR parent_template_id = $1
    `, [rootId]);
    const nextVersion = versionResult.rows[0].next_version;

    const newTemplateName = `${rootTemplateName} v${nextVersion}`;
    const insertResult = await client.query(`
        INSERT INTO live_feed.feed_templates
            (tenant_id, farm_id, template_name, mode_id, mode, feed_type_id, reset_time, parent_template_id, version_number, is_fixed)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        RETURNING id
    `, [ft.tenant_id, ft.farm_id, newTemplateName, ft.mode_id, ft.mode, ft.feed_type_id, ft.reset_time, rootId, nextVersion, ft.is_fixed]);
    const newTemplateId = insertResult.rows[0].id;

    await client.query(`
        INSERT INTO live_feed.feed_template_slots (feed_template_id, feed_ratio, start_time, end_time)
        SELECT $1, feed_ratio, start_time, end_time
        FROM live_feed.feed_template_slots
        WHERE feed_template_id = $2
    `, [newTemplateId, rootId]);

    await client.query(`
        INSERT INTO live_feed.hydrophone_controlls
            (feed_template_id, increase_percentage, episode_duration, break_duration,
             initial_cycle_spin_duration, initial_cycle_interval_duration,
             cycle_threshold, calling_threshold, trend_decision_cycles,
             calling_spin_duration, calling_interval, control_algorithm,
             feed_rate_down_percentage, feed_rate_up_percentage, control_mode, calling_feed_rate_offset)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
    `, [
        newTemplateId,
        controls.increasePercentage,
        controls.episodeDuration,
        controls.breakDuration,
        controls.initialCycleSpinDuration,
        controls.initialCycleIntervalDuration,
        controls.cycleThreshold,
        controls.callingThreshold,
        controls.trendDecisionCycles,
        controls.callingSpinDuration,
        controls.callingInterval,
        typeof controls.controlAlgorithm === 'string'
            ? controls.controlAlgorithm
            : JSON.stringify(controls.controlAlgorithm ?? {}),
        controls.feedRateDownPercentage ?? 0,
        controls.feedRateUpPercentage ?? 0,
        controls.controlMode ?? 'custom',
        controls.callingFeedRateOffset ?? 0
    ]);

    await client.query(`
        UPDATE live_feed.routine_template_daily
        SET feed_template_id = $1, updated_at = CURRENT_TIMESTAMP
        WHERE id = $2
    `, [newTemplateId, routineTemplateDailyId]);

    if (routineTemplateId) {
        await client.query(`
            UPDATE live_feed.routine_template
            SET feed_template_id = $1, updated_at = CURRENT_TIMESTAMP
            WHERE id = $2
        `, [newTemplateId, routineTemplateId]);
    }

    return newTemplateId;
}

async function getHydrophoneControlsByRoutineTemplateDailyId(routineTemplateDailyId) {
    const sql = `SELECT * FROM live_feed.daily_hydrophone_controlls WHERE routine_template_daily_id = $1`;
    const result = await pool.query(sql, [routineTemplateDailyId]);
    if (result.rows.length === 0) return null;
    const row = result.rows[0];
    return {
        increasePercentage: row.increase_percentage,
        episodeDuration: row.episode_duration,
        breakDuration: row.break_duration,
        initialCycleSpinDuration: row.initial_cycle_spin_duration,
        initialCycleIntervalDuration: row.initial_cycle_interval_duration,
        cycleThreshold: row.cycle_threshold,
        callingThreshold: row.calling_threshold,
        trendDecisionCycles: row.trend_decision_cycles,
        callingSpinDuration: row.calling_spin_duration,
        callingInterval: row.calling_interval,
        controlAlgorithm: row.control_algorithm,
        feedRateDownPercentage: row.feed_rate_down_percentage,
        feedRateUpPercentage: row.feed_rate_up_percentage,
        controlMode: row.control_mode,
        callingFeedRateOffset: row.calling_feed_rate_offset
    };
}

export const updateDailyRoutineTemplateInDB = async (routineTemplateDailyId, updates, slots, pondId, zoneId, level, farmId, userId, userName) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const { feedRate, esf, feedInterval, todayDispensedFeed, controls, hydrophoneControlsVersionChange, rtdSnapshot, feedTypeId, feedType } = updates;

        const [rtResult, feeders] = await Promise.all([
            client.query(`
                UPDATE live_feed.routine_template_daily
                SET feed_rate = $1, esf = $2, feed_interval = $3, today_dispensed_feed = $4,
                    feed_type_id = $5, feed_type = $6, updated_at = CURRENT_TIMESTAMP
                WHERE id = $7
                RETURNING mode
            `, [feedRate, esf, feedInterval, todayDispensedFeed, feedTypeId ?? null, feedType ?? null, routineTemplateDailyId]),
            getActiveFeeders(pondId, zoneId, level)
        ]);

        if (rtResult.rows.length === 0) throw new Error('Routine template daily not found');
        if (feeders.length === 0) throw new Error('No active feeders found');

        await syncRoutineTemplateFromDaily(client, routineTemplateDailyId, ['feed_rate', 'esf', 'feed_interval', 'today_dispensed_feed', 'feed_type_id', 'feed_type']);

        const rt = rtResult.rows[0];
        const feederCount = feeders.length;
        const activeFeederLocationIds = feeders.map(f => f.feederLocationId);

        for (const slot of slots) {
            const { slotId, startTime, endTime, feedRatio, isActive } = slot;

            let totalFeed, calculatedFeedRate, calculatedFeedInterval, eachFeederTotalFeed, calculatedEsf = esf || 0;

            if (rt.mode === 'schedule' && esf) {
                totalFeed = todayDispensedFeed * ((feedRatio || 100) / 100);
                eachFeederTotalFeed = totalFeed / feederCount;
                const slotDispenseCount = Math.ceil(eachFeederTotalFeed / (esf / 1000));
                const resetTime = await getFarmResetTime(farmId);
                const slotDurationMinutes = getSlotDuration(startTime, endTime, resetTime);
                calculatedFeedInterval = Math.round((slotDurationMinutes * 60) / slotDispenseCount);
                calculatedFeedRate = (3600 / calculatedFeedInterval) * (esf / 1000);
            } else if (rt.mode === 'schedule' && feedInterval) {
                totalFeed = todayDispensedFeed * ((feedRatio || 100) / 100);
                eachFeederTotalFeed = totalFeed / feederCount;
                const resetTime = await getFarmResetTime(farmId);
                const slotDurationMinutes = getSlotDuration(startTime, endTime, resetTime);
                calculatedFeedInterval = feedInterval;
                const slotDispenseCount = Math.ceil((slotDurationMinutes * 60) / calculatedFeedInterval);
                calculatedEsf = Math.round((eachFeederTotalFeed / slotDispenseCount) * 1000);
                calculatedFeedRate = (3600 / calculatedFeedInterval) * (calculatedEsf / 1000);
            } else {
                totalFeed = todayDispensedFeed;
                eachFeederTotalFeed = totalFeed / feederCount;
                calculatedFeedInterval = feedInterval;
                calculatedFeedRate = feedRate;
            }

            await client.query(`
                UPDATE live_feed.daily_routine_slots
                SET start_time = $1, end_time = $2, total_feed = $3, feed_rate = $4, esf = $5,
                    feed_interval = $6, feed_ratio = $7, is_active = $8, updated_at = CURRENT_TIMESTAMP
                WHERE id = $9 AND routine_template_daily_id = $10
            `, [startTime, endTime, totalFeed, calculatedFeedRate, calculatedEsf, calculatedFeedInterval, Math.round(feedRatio || 100), isActive, slotId, routineTemplateDailyId]);

            await client.query(`
                UPDATE live_feed.daily_routine_feeder_slots
                SET total_feed = $1, start_time = $4, end_time = $5,
                    -- hydrophone mode: keep the feeder slot's existing esf / feed_interval / feed_rate
                    esf = CASE WHEN $11::boolean THEN esf ELSE $2 END,
                    feed_interval = CASE WHEN $11::boolean THEN feed_interval ELSE $3 END,
                    feed_rate = CASE WHEN $11::boolean THEN feed_rate ELSE $6 END,
                    feed_type_id = $7,
                    is_active = ($8::boolean AND feeder_location_id = ANY($9::varchar[])),
                    updated_at = CURRENT_TIMESTAMP
                WHERE routine_slot_id = $10
            `, [eachFeederTotalFeed, calculatedEsf, calculatedFeedInterval, startTime, endTime, calculatedFeedRate, feedTypeId ?? null, isActive, activeFeederLocationIds, slotId, rt.mode === 'hydrophone']);
        }

        if (controls && Object.keys(controls).length > 0 && rt.mode === 'hydrophone' && hydrophoneControlsVersionChange) {
            const columnMap = {
                increasePercentage: 'increase_percentage',
                episodeDuration: 'episode_duration',
                breakDuration: 'break_duration',
                initialCycleSpinDuration: 'initial_cycle_spin_duration',
                initialCycleIntervalDuration: 'initial_cycle_interval_duration',
                cycleThreshold: 'cycle_threshold',
                callingThreshold: 'calling_threshold',
                trendDecisionCycles: 'trend_decision_cycles',
                callingSpinDuration: 'calling_spin_duration',
                callingInterval: 'calling_interval',
                controlAlgorithm: 'control_algorithm',
                feedRateDownPercentage: 'feed_rate_down_percentage',
                feedRateUpPercentage: 'feed_rate_up_percentage',
                controlMode: 'control_mode',
                callingFeedRateOffset: 'calling_feed_rate_offset'
            };

            const setClauses = [];
            const params = [routineTemplateDailyId];
            let paramIndex = 2;

            for (const [key, value] of Object.entries(controls)) {
                const columnName = columnMap[key];
                if (columnName) {
                    setClauses.push(`${columnName} = $${paramIndex}`);
                    params.push(value);
                    paramIndex++;
                }
            }

            if (setClauses.length > 0) {
                await client.query(`
                    UPDATE live_feed.daily_hydrophone_controlls
                    SET ${setClauses.join(', ')}, updated_at = CURRENT_TIMESTAMP
                    WHERE routine_template_daily_id = $1
                `, params);
            }
        }

        // Stopped creating feed template versions on hydrophone controls version change
        // if (hydrophoneControlsVersionChange && rtdSnapshot) {
        //     await createFeedTemplateVersion(client, rtdSnapshot, controls, routineTemplateDailyId);
        // }

        await client.query('COMMIT');

        let hydrophoneDevices = [];
        const hydrophones = await getActiveHydrophonesWithConfig(pondId, zoneId, level);
        hydrophoneDevices = hydrophones.map(h => h.deviceId);
        if (rt.mode === 'hydrophone' && controls && Object.keys(controls).length > 0 && hydrophoneControlsVersionChange) {
            try {
                const updatedControls = await getHydrophoneControlsByRoutineTemplateDailyId(routineTemplateDailyId);
                const hydrophoneLocationIds = hydrophones.map(h => h.hydrophoneLocationId);
                if (hydrophoneLocationIds.length > 0 && updatedControls) {
                    await updateHydrophoneLocationFeedingConfigV2(hydrophoneLocationIds, updatedControls, userId, userName);
                }
            } catch (error) {
                logger.error(`Error updating Neo4j feedingconfigV2: ${error.message}`);
            }
        }

        return { routineTemplateDailyId, feeders, hydrophoneDevices };
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

// Same as updateDailyRoutineTemplateInDB, but slots without a slotId are INSERTed as brand-new
// slots (feed/esf/feedRate/feedInterval calculated the same way) instead of being rejected.
export const updateDailyRoutineTemplateV2InDB = async (routineTemplateDailyId, updates, slots, pondId, zoneId, level, farmId, userId, userName) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const { feedRate, esf, feedInterval, todayDispensedFeed, controls, hydrophoneControlsVersionChange, rtdSnapshot, feedTypeId, feedType } = updates;

        const [rtResult, feeders] = await Promise.all([
            client.query(`
                UPDATE live_feed.routine_template_daily
                SET feed_rate = $1, esf = $2, feed_interval = $3, today_dispensed_feed = $4,
                    feed_type_id = $5, feed_type = $6, updated_at = CURRENT_TIMESTAMP
                WHERE id = $7
                RETURNING mode, tenant_id, pond_name, TO_CHAR(routine_date, 'YYYY-MM-DD') AS routine_date
            `, [feedRate, esf, feedInterval, todayDispensedFeed, feedTypeId ?? null, feedType ?? null, routineTemplateDailyId]),
            getActiveFeeders(pondId, zoneId, level)
        ]);

        if (rtResult.rows.length === 0) throw new Error('Routine template daily not found');
        if (feeders.length === 0) throw new Error('No active feeders found');

        await syncRoutineTemplateFromDaily(client, routineTemplateDailyId, ['feed_rate', 'esf', 'feed_interval', 'today_dispensed_feed', 'feed_type_id', 'feed_type']);

        const rt = rtResult.rows[0];
        const tenantId = rt.tenant_id;
        const pondName = rt.pond_name;
        const routineDate = rt.routine_date;
        const feederCount = feeders.length;
        const activeFeederLocationIds = feeders.map(f => f.feederLocationId);

        const calculateSlotFeed = async (startTime, endTime, feedRatio) => {
            let totalFeed, calculatedFeedRate, calculatedFeedInterval, eachFeederTotalFeed, calculatedEsf = esf || 0;

            if (rt.mode === 'schedule' && esf) {
                totalFeed = todayDispensedFeed * ((feedRatio || 100) / 100);
                eachFeederTotalFeed = totalFeed / feederCount;
                const slotDispenseCount = Math.ceil(eachFeederTotalFeed / (esf / 1000));
                const resetTime = await getFarmResetTime(farmId);
                const slotDurationMinutes = getSlotDuration(startTime, endTime, resetTime);
                calculatedFeedInterval = Math.round((slotDurationMinutes * 60) / slotDispenseCount);
                calculatedFeedRate = (3600 / calculatedFeedInterval) * (esf / 1000);
            } else if (rt.mode === 'schedule' && feedInterval) {
                totalFeed = todayDispensedFeed * ((feedRatio || 100) / 100);
                eachFeederTotalFeed = totalFeed / feederCount;
                const resetTime = await getFarmResetTime(farmId);
                const slotDurationMinutes = getSlotDuration(startTime, endTime, resetTime);
                calculatedFeedInterval = feedInterval;
                const slotDispenseCount = Math.ceil((slotDurationMinutes * 60) / calculatedFeedInterval);
                calculatedEsf = Math.round((eachFeederTotalFeed / slotDispenseCount) * 1000);
                calculatedFeedRate = (3600 / calculatedFeedInterval) * (calculatedEsf / 1000);
            } else {
                totalFeed = todayDispensedFeed;
                eachFeederTotalFeed = totalFeed / feederCount;
                calculatedFeedInterval = feedInterval;
                calculatedFeedRate = feedRate;
            }

            return { totalFeed, calculatedFeedRate, calculatedFeedInterval, calculatedEsf, eachFeederTotalFeed };
        };

        const existingSlots = slots.filter(s => s.slotId);
        const newSlots = slots.filter(s => !s.slotId);

        for (const slot of existingSlots) {
            const { slotId, startTime, endTime, feedRatio, isActive } = slot;
            const { totalFeed, calculatedFeedRate, calculatedFeedInterval, calculatedEsf, eachFeederTotalFeed } =
                await calculateSlotFeed(startTime, endTime, feedRatio);

            await client.query(`
                UPDATE live_feed.daily_routine_slots
                SET start_time = $1, end_time = $2, total_feed = $3, feed_rate = $4, esf = $5,
                    feed_interval = $6, feed_ratio = $7, is_active = $8, updated_at = CURRENT_TIMESTAMP
                WHERE id = $9 AND routine_template_daily_id = $10
            `, [startTime, endTime, totalFeed, calculatedFeedRate, calculatedEsf, calculatedFeedInterval, Math.round(feedRatio || 100), isActive, slotId, routineTemplateDailyId]);

            await client.query(`
                UPDATE live_feed.daily_routine_feeder_slots
                SET total_feed = $1, start_time = $4, end_time = $5,
                    -- hydrophone mode: keep the feeder slot's existing esf / feed_interval / feed_rate
                    esf = CASE WHEN $11::boolean THEN esf ELSE $2 END,
                    feed_interval = CASE WHEN $11::boolean THEN feed_interval ELSE $3 END,
                    feed_rate = CASE WHEN $11::boolean THEN feed_rate ELSE $6 END,
                    feed_type_id = $7,
                    is_active = ($8::boolean AND feeder_location_id = ANY($9::varchar[])),
                    updated_at = CURRENT_TIMESTAMP
                WHERE routine_slot_id = $10
            `, [eachFeederTotalFeed, calculatedEsf, calculatedFeedInterval, startTime, endTime, calculatedFeedRate, feedTypeId ?? null, isActive, activeFeederLocationIds, slotId, rt.mode === 'hydrophone']);
        }

        const newSlotIds = [];
        for (const slot of newSlots) {
            const { startTime, endTime, feedRatio, isActive = true } = slot;
            const { totalFeed, calculatedFeedRate, calculatedFeedInterval, calculatedEsf, eachFeederTotalFeed } =
                await calculateSlotFeed(startTime, endTime, feedRatio);

            const insertSlotResult = await client.query(`
                INSERT INTO live_feed.daily_routine_slots
                (tenant_id, farm_id, pond_id, zone_id, level, routine_template_daily_id, start_time, end_time, total_feed, feed_rate, esf, feed_interval, feed_ratio, is_active, date)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
                RETURNING id
            `, [tenantId, farmId, pondId, zoneId, level, routineTemplateDailyId, startTime, endTime, totalFeed, calculatedFeedRate, calculatedEsf, calculatedFeedInterval, Math.round(feedRatio || 100), isActive, routineDate]);

            const newSlotId = insertSlotResult.rows[0].id;
            newSlotIds.push(newSlotId);

            const feederSlotsData = feeders.map(feeder => ({
                tenant_id: tenantId, farm_id: farmId, pond_id: pondId, pond_name: pondName,
                zone_id: feeder.zoneId, feeder_location_id: feeder.feederLocationId,
                routine_slot_id: newSlotId, total_feed: eachFeederTotalFeed,
                esf: calculatedEsf, feed_interval: calculatedFeedInterval,
                start_time: startTime, end_time: endTime,
                feed_type_id: feedTypeId ?? null, feed_rate: calculatedFeedRate,
                is_active: isActive, date: routineDate
            }));

            if (feederSlotsData.length > 0) {
                const placeholders = feederSlotsData.map((_, i) => `($${i * 16 + 1}, $${i * 16 + 2}, $${i * 16 + 3}, $${i * 16 + 4}, $${i * 16 + 5}, $${i * 16 + 6}, $${i * 16 + 7}, $${i * 16 + 8}, $${i * 16 + 9}, $${i * 16 + 10}, $${i * 16 + 11}, $${i * 16 + 12}, $${i * 16 + 13}, $${i * 16 + 14}, $${i * 16 + 15}, $${i * 16 + 16})`).join(', ');
                const sql = `INSERT INTO live_feed.daily_routine_feeder_slots (tenant_id, farm_id, pond_id, pond_name, zone_id, feeder_location_id, routine_slot_id, total_feed, esf, feed_interval, start_time, end_time, feed_type_id, feed_rate, is_active, date) VALUES ${placeholders}`;
                const params = feederSlotsData.flatMap(fs => [
                    fs.tenant_id, fs.farm_id, fs.pond_id, fs.pond_name, fs.zone_id,
                    fs.feeder_location_id, fs.routine_slot_id, fs.total_feed, fs.esf,
                    fs.feed_interval, fs.start_time, fs.end_time, fs.feed_type_id, fs.feed_rate, fs.is_active, fs.date
                ]);
                await client.query(sql, params);
            }
        }

        if (controls && Object.keys(controls).length > 0 && rt.mode === 'hydrophone' && hydrophoneControlsVersionChange) {
            const columnMap = {
                increasePercentage: 'increase_percentage',
                episodeDuration: 'episode_duration',
                breakDuration: 'break_duration',
                initialCycleSpinDuration: 'initial_cycle_spin_duration',
                initialCycleIntervalDuration: 'initial_cycle_interval_duration',
                cycleThreshold: 'cycle_threshold',
                callingThreshold: 'calling_threshold',
                trendDecisionCycles: 'trend_decision_cycles',
                callingSpinDuration: 'calling_spin_duration',
                callingInterval: 'calling_interval',
                controlAlgorithm: 'control_algorithm',
                feedRateDownPercentage: 'feed_rate_down_percentage',
                feedRateUpPercentage: 'feed_rate_up_percentage',
                controlMode: 'control_mode',
                callingFeedRateOffset: 'calling_feed_rate_offset'
            };

            const setClauses = [];
            const params = [routineTemplateDailyId];
            let paramIndex = 2;

            for (const [key, value] of Object.entries(controls)) {
                const columnName = columnMap[key];
                if (columnName) {
                    setClauses.push(`${columnName} = $${paramIndex}`);
                    params.push(value);
                    paramIndex++;
                }
            }

            if (setClauses.length > 0) {
                await client.query(`
                    UPDATE live_feed.daily_hydrophone_controlls
                    SET ${setClauses.join(', ')}, updated_at = CURRENT_TIMESTAMP
                    WHERE routine_template_daily_id = $1
                `, params);
            }
        }

        // Stopped creating feed template versions on hydrophone controls version change
        // if (hydrophoneControlsVersionChange && rtdSnapshot) {
        //     await createFeedTemplateVersion(client, rtdSnapshot, controls, routineTemplateDailyId);
        // }

        await client.query('COMMIT');

        let hydrophoneDevices = [];
        const hydrophones = await getActiveHydrophonesWithConfig(pondId, zoneId, level);
        hydrophoneDevices = hydrophones.map(h => h.deviceId);
        if (rt.mode === 'hydrophone' && controls && Object.keys(controls).length > 0 && hydrophoneControlsVersionChange) {
            try {
                const updatedControls = await getHydrophoneControlsByRoutineTemplateDailyId(routineTemplateDailyId);
                const hydrophoneLocationIds = hydrophones.map(h => h.hydrophoneLocationId);
                if (hydrophoneLocationIds.length > 0 && updatedControls) {
                    await updateHydrophoneLocationFeedingConfigV2(hydrophoneLocationIds, updatedControls, userId, userName);
                }
            } catch (error) {
                logger.error(`Error updating Neo4j feedingconfigV2: ${error.message}`);
            }
        }

        return { routineTemplateDailyId, feeders, hydrophoneDevices, newSlotIds };
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const updateScheduleSlotInDB = async (slotId, updates) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const result = await client.query(`
            SELECT
                drs.routine_template_daily_id,
                rtd.pond_id,
                rtd.zone_id,
                rtd.level
            FROM live_feed.daily_routine_slots drs
            JOIN live_feed.routine_template_daily rtd ON drs.routine_template_daily_id = rtd.id
            WHERE drs.id = $1
        `, [slotId]);

        if (result.rows.length === 0) throw new Error('Slot not found');
        const { routine_template_daily_id: routineTemplateDailyId, pond_id, zone_id, level } = result.rows[0];

        const feeders = await getActiveFeeders(pond_id, zone_id, level);
        if (feeders.length === 0) throw new Error('No active feeders found');

        const { startTime, endTime, isActive, totalFeed, esf, feedRate, feedInterval, feedTypeId, feedType } = updates;
        const eachFeederTotalFeed = totalFeed / feeders.length;
        const activeFeederLocationIds = feeders.map(f => f.feederLocationId);

        await client.query(`
            UPDATE live_feed.daily_routine_slots
            SET start_time = $1, end_time = $2, is_active = $3, total_feed = $4, esf = $5, feed_rate = $6, feed_interval = $7, updated_at = CURRENT_TIMESTAMP
            WHERE id = $8
        `, [startTime, endTime, isActive, totalFeed, esf, feedRate, feedInterval, slotId]);

        await client.query(`
            UPDATE live_feed.daily_routine_feeder_slots
            SET total_feed = $1, esf = $2, feed_interval = $3, start_time = $4, end_time = $5, feed_rate = $6,
                feed_type_id = $7,
                is_active = ($8::boolean AND feeder_location_id = ANY($9::varchar[])),
                updated_at = CURRENT_TIMESTAMP
            WHERE routine_slot_id = $10
        `, [eachFeederTotalFeed, esf, feedInterval, startTime, endTime, feedRate, feedTypeId ?? null, isActive, activeFeederLocationIds, slotId]);

        await client.query(`
            WITH slot_sum AS (
                SELECT SUM(total_feed) AS today_dispensed_feed
                FROM live_feed.daily_routine_slots
                WHERE routine_template_daily_id = $1
            )
            UPDATE live_feed.routine_template_daily
            SET today_dispensed_feed = slot_sum.today_dispensed_feed,
                feed_type_id = $2, feed_type = $3, updated_at = CURRENT_TIMESTAMP
            FROM slot_sum
            WHERE id = $1
        `, [routineTemplateDailyId, feedTypeId ?? null, feedType ?? null]);

        await syncRoutineTemplateFromDaily(client, routineTemplateDailyId, ['today_dispensed_feed', 'feed_type_id', 'feed_type']);

        await client.query('COMMIT');
        return { slotId, feedInterval, feedRate, feeders, routineTemplateDailyId };
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const updateScheduleSlotsInDB = async (slots) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const slotIds = slots.map(s => s.slotId);
        const slotMetaResult = await client.query(`
            SELECT
                drs.id AS slot_id,
                drs.routine_template_daily_id,
                rtd.pond_id,
                rtd.zone_id,
                rtd.level
            FROM live_feed.daily_routine_slots drs
            JOIN live_feed.routine_template_daily rtd ON drs.routine_template_daily_id = rtd.id
            WHERE drs.id = ANY($1::int[])
        `, [slotIds]);

        if (slotMetaResult.rows.length !== slots.length) {
            const foundIds = new Set(slotMetaResult.rows.map(r => String(r.slot_id)));
            const missing = slotIds.filter(id => !foundIds.has(String(id)));
            throw new Error(`Slot(s) not found: ${missing.join(', ')}`);
        }

        // All slots must belong to a single routine_template_daily
        const uniqueRtdIds = [...new Set(slotMetaResult.rows.map(r => String(r.routine_template_daily_id)))];
        if (uniqueRtdIds.length > 1) {
            throw new Error('All slots must belong to the same routine template daily');
        }

        const { routine_template_daily_id: routineTemplateDailyId, pond_id, zone_id, level } = slotMetaResult.rows[0];

        const feeders = await getActiveFeeders(pond_id, zone_id, level);
        if (feeders.length === 0) throw new Error('No active feeders found');
        const activeFeederLocationIds = feeders.map(f => f.feederLocationId);
        const feederCount = feeders.length;

        // Column-oriented arrays for set-based batch updates
        const ids = [], startTimes = [], endTimes = [], isActives = [], totalFeeds = [],
              esfs = [], feedRates = [], feedIntervals = [], feedTypeIds = [], eachFeederTotalFeeds = [];
        let feedTypeId = null, feedType = null;
        for (const s of slots) {
            ids.push(s.slotId);
            startTimes.push(s.startTime);
            endTimes.push(s.endTime);
            isActives.push(s.isActive);
            totalFeeds.push(s.totalFeed);
            esfs.push(s.esf);
            feedRates.push(s.feedRate);
            feedIntervals.push(s.feedInterval);
            feedTypeIds.push(s.feedTypeId ?? null);
            eachFeederTotalFeeds.push(s.totalFeed / feederCount);
            feedTypeId = s.feedTypeId ?? feedTypeId;
            feedType = s.feedType ?? feedType;
        }

        await client.query(`
            UPDATE live_feed.daily_routine_slots AS d
            SET start_time = v.start_time, end_time = v.end_time, is_active = v.is_active,
                total_feed = v.total_feed, esf = v.esf, feed_rate = v.feed_rate,
                feed_interval = v.feed_interval, updated_at = CURRENT_TIMESTAMP
            FROM unnest($1::int[], $2::int[], $3::int[], $4::boolean[], $5::float8[], $6::int[], $7::float8[], $8::int[])
                 AS v(id, start_time, end_time, is_active, total_feed, esf, feed_rate, feed_interval)
            WHERE d.id = v.id
        `, [ids, startTimes, endTimes, isActives, totalFeeds, esfs, feedRates, feedIntervals]);

        await client.query(`
            UPDATE live_feed.daily_routine_feeder_slots AS f
            SET total_feed = v.total_feed, esf = v.esf, feed_interval = v.feed_interval,
                start_time = v.start_time, end_time = v.end_time, feed_rate = v.feed_rate,
                feed_type_id = v.feed_type_id,
                is_active = (v.is_active AND f.feeder_location_id = ANY($10::varchar[])),
                updated_at = CURRENT_TIMESTAMP
            FROM unnest($1::int[], $2::float8[], $3::int[], $4::int[], $5::int[], $6::int[], $7::float8[], $8::int[], $9::boolean[])
                 AS v(routine_slot_id, total_feed, esf, feed_interval, start_time, end_time, feed_rate, feed_type_id, is_active)
            WHERE f.routine_slot_id = v.routine_slot_id
        `, [ids, eachFeederTotalFeeds, esfs, feedIntervals, startTimes, endTimes, feedRates, feedTypeIds, isActives, activeFeederLocationIds]);

        await client.query(`
            WITH slot_sum AS (
                SELECT SUM(total_feed) AS today_dispensed_feed
                FROM live_feed.daily_routine_slots
                WHERE routine_template_daily_id = $1
            )
            UPDATE live_feed.routine_template_daily
            SET today_dispensed_feed = slot_sum.today_dispensed_feed,
                feed_type_id = $2, feed_type = $3, updated_at = CURRENT_TIMESTAMP
            FROM slot_sum
            WHERE id = $1
        `, [routineTemplateDailyId, feedTypeId, feedType]);

        await syncRoutineTemplateFromDaily(client, routineTemplateDailyId, ['today_dispensed_feed', 'feed_type_id', 'feed_type']);

        await client.query('COMMIT');
        return { routineTemplateDailyId, feeders };
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const updateScheduleSlotsV2InDB = async (slots) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const existingSlots = slots.filter(s => s.slotId);
        const newSlots = slots.filter(s => !s.slotId);

        if (existingSlots.length === 0) {
            throw new Error('At least one slot must have a valid slotId');
        }

        const slotIds = existingSlots.map(s => s.slotId);
        const slotMetaResult = await client.query(`
            SELECT
                drs.id AS slot_id,
                drs.routine_template_daily_id,
                rtd.tenant_id,
                rtd.farm_id,
                rtd.pond_id,
                rtd.pond_name,
                rtd.zone_id,
                rtd.level,
                TO_CHAR(rtd.routine_date, 'YYYY-MM-DD') AS routine_date
            FROM live_feed.daily_routine_slots drs
            JOIN live_feed.routine_template_daily rtd ON drs.routine_template_daily_id = rtd.id
            WHERE drs.id = ANY($1::int[])
        `, [slotIds]);

        if (slotMetaResult.rows.length !== existingSlots.length) {
            const foundIds = new Set(slotMetaResult.rows.map(r => String(r.slot_id)));
            const missing = slotIds.filter(id => !foundIds.has(String(id)));
            throw new Error(`Slot(s) not found: ${missing.join(', ')}`);
        }

        // All slots must belong to a single routine_template_daily
        const uniqueRtdIds = [...new Set(slotMetaResult.rows.map(r => String(r.routine_template_daily_id)))];
        if (uniqueRtdIds.length > 1) {
            throw new Error('All slots must belong to the same routine template daily');
        }

        const {
            routine_template_daily_id: routineTemplateDailyId,
            tenant_id: tenantId,
            farm_id: farmId,
            pond_id: pondId,
            pond_name: pondName,
            zone_id: zoneId,
            level,
            routine_date: routineDate
        } = slotMetaResult.rows[0];

        const feeders = await getActiveFeeders(pondId, zoneId, level);
        if (feeders.length === 0) throw new Error('No active feeders found');
        const activeFeederLocationIds = feeders.map(f => f.feederLocationId);
        const feederCount = feeders.length;

        // Column-oriented arrays for set-based batch updates
        const ids = [], startTimes = [], endTimes = [], isActives = [], totalFeeds = [],
              esfs = [], feedRates = [], feedIntervals = [], feedTypeIds = [], eachFeederTotalFeeds = [];
        let feedTypeId = null, feedType = null;
        for (const s of existingSlots) {
            ids.push(s.slotId);
            startTimes.push(s.startTime);
            endTimes.push(s.endTime);
            isActives.push(s.isActive);
            totalFeeds.push(s.totalFeed);
            esfs.push(s.esf);
            feedRates.push(s.feedRate);
            feedIntervals.push(s.feedInterval);
            feedTypeIds.push(s.feedTypeId ?? null);
            eachFeederTotalFeeds.push(s.totalFeed / feederCount);
            feedTypeId = s.feedTypeId ?? feedTypeId;
            feedType = s.feedType ?? feedType;
        }

        if (ids.length > 0) {
            await client.query(`
                UPDATE live_feed.daily_routine_slots AS d
                SET start_time = v.start_time, end_time = v.end_time, is_active = v.is_active,
                    total_feed = v.total_feed, esf = v.esf, feed_rate = v.feed_rate,
                    feed_interval = v.feed_interval, updated_at = CURRENT_TIMESTAMP
                FROM unnest($1::int[], $2::int[], $3::int[], $4::boolean[], $5::float8[], $6::int[], $7::float8[], $8::int[])
                     AS v(id, start_time, end_time, is_active, total_feed, esf, feed_rate, feed_interval)
                WHERE d.id = v.id
            `, [ids, startTimes, endTimes, isActives, totalFeeds, esfs, feedRates, feedIntervals]);

            await client.query(`
                UPDATE live_feed.daily_routine_feeder_slots AS f
                SET total_feed = v.total_feed, esf = v.esf, feed_interval = v.feed_interval,
                    start_time = v.start_time, end_time = v.end_time, feed_rate = v.feed_rate,
                    feed_type_id = v.feed_type_id,
                    is_active = (v.is_active AND f.feeder_location_id = ANY($10::varchar[])),
                    updated_at = CURRENT_TIMESTAMP
                FROM unnest($1::int[], $2::float8[], $3::int[], $4::int[], $5::int[], $6::int[], $7::float8[], $8::int[], $9::boolean[])
                     AS v(routine_slot_id, total_feed, esf, feed_interval, start_time, end_time, feed_rate, feed_type_id, is_active)
                WHERE f.routine_slot_id = v.routine_slot_id
            `, [ids, eachFeederTotalFeeds, esfs, feedIntervals, startTimes, endTimes, feedRates, feedTypeIds, isActives, activeFeederLocationIds]);
        }

        const newSlotIds = [];
        for (const s of newSlots) {
            const slotIsActive = s.isActive ?? true;
            const eachFeederTotalFeed = feederCount > 0 ? s.totalFeed / feederCount : 0;

            const insertSlotResult = await client.query(`
                INSERT INTO live_feed.daily_routine_slots
                (tenant_id, farm_id, pond_id, zone_id, level, routine_template_daily_id, start_time, end_time, total_feed, feed_rate, esf, feed_interval, is_active, date)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
                RETURNING id
            `, [tenantId, farmId, pondId, zoneId, level, routineTemplateDailyId, s.startTime, s.endTime, s.totalFeed, s.feedRate, s.esf, s.feedInterval, slotIsActive, routineDate]);

            const newSlotId = insertSlotResult.rows[0].id;
            newSlotIds.push(newSlotId);

            const feederSlotsData = feeders.map(feeder => ({
                tenant_id: tenantId, farm_id: farmId, pond_id: pondId, pond_name: pondName,
                zone_id: feeder.zoneId, feeder_location_id: feeder.feederLocationId,
                routine_slot_id: newSlotId, total_feed: eachFeederTotalFeed,
                esf: s.esf, feed_interval: s.feedInterval,
                start_time: s.startTime, end_time: s.endTime,
                feed_type_id: s.feedTypeId ?? null, feed_rate: s.feedRate,
                is_active: slotIsActive, date: routineDate
            }));

            if (feederSlotsData.length > 0) {
                const placeholders = feederSlotsData.map((_, i) => `($${i * 16 + 1}, $${i * 16 + 2}, $${i * 16 + 3}, $${i * 16 + 4}, $${i * 16 + 5}, $${i * 16 + 6}, $${i * 16 + 7}, $${i * 16 + 8}, $${i * 16 + 9}, $${i * 16 + 10}, $${i * 16 + 11}, $${i * 16 + 12}, $${i * 16 + 13}, $${i * 16 + 14}, $${i * 16 + 15}, $${i * 16 + 16})`).join(', ');
                const sql = `INSERT INTO live_feed.daily_routine_feeder_slots (tenant_id, farm_id, pond_id, pond_name, zone_id, feeder_location_id, routine_slot_id, total_feed, esf, feed_interval, start_time, end_time, feed_type_id, feed_rate, is_active, date) VALUES ${placeholders}`;
                const params = feederSlotsData.flatMap(fs => [
                    fs.tenant_id, fs.farm_id, fs.pond_id, fs.pond_name, fs.zone_id,
                    fs.feeder_location_id, fs.routine_slot_id, fs.total_feed, fs.esf,
                    fs.feed_interval, fs.start_time, fs.end_time, fs.feed_type_id, fs.feed_rate, fs.is_active, fs.date
                ]);
                await client.query(sql, params);
            }

            feedTypeId = s.feedTypeId ?? feedTypeId;
            feedType = s.feedType ?? feedType;
        }

        await client.query(`
            WITH slot_sum AS (
                SELECT SUM(total_feed) AS today_dispensed_feed
                FROM live_feed.daily_routine_slots
                WHERE routine_template_daily_id = $1
            )
            UPDATE live_feed.routine_template_daily
            SET today_dispensed_feed = slot_sum.today_dispensed_feed,
                feed_type_id = $2, feed_type = $3, updated_at = CURRENT_TIMESTAMP
            FROM slot_sum
            WHERE id = $1
        `, [routineTemplateDailyId, feedTypeId, feedType]);

        await syncRoutineTemplateFromDaily(client, routineTemplateDailyId, ['today_dispensed_feed', 'feed_type_id', 'feed_type']);

        await client.query('COMMIT');
        return { routineTemplateDailyId, feeders, newSlotIds };
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const getActiveFeeders = async (pondId, zoneId, level) => {
    const session = driver.session();
    try {
        let query = '';
        if (level === 'POND') {
            query = `
                MATCH (p:Pond {id: $pondId})-[:POND_CONTAINS]->(fl:FeederLocation)-[:HAS]->(fd:Feeder)
                WHERE fl.status IS NULL OR fl.status <> 'Inactive'
                RETURN fl.id as feederLocationId, fl.name as feederLocationName, null as zoneId, null as zoneName, fd.deviceId as deviceId
                UNION
                MATCH (p:Pond {id: $pondId})-[:POND_CONTAINS]->(z:Zone)-[:ZONE_CONTAINS]->(fl:FeederLocation)-[:HAS]->(fd:Feeder)
                WHERE fl.status IS NULL OR fl.status <> 'Inactive'
                RETURN fl.id as feederLocationId, fl.name as feederLocationName, z.id as zoneId, z.name as zoneName, fd.deviceId as deviceId
            `;
        } else {
            query = `
                MATCH (z:Zone {id: $zoneId})-[:ZONE_CONTAINS]->(fl:FeederLocation)-[:HAS]->(fd:Feeder)
                WHERE fl.status IS NULL OR fl.status <> 'Inactive'
                RETURN fl.id as feederLocationId, fl.name as feederLocationName, z.id as zoneId, z.name as zoneName, fd.deviceId as deviceId
            `;
        }
        const params = level === 'POND' ? { pondId } : { zoneId };
        const result = await session.run(query, params);
        return result.records.map(record => ({
            feederLocationId: record.get('feederLocationId'),
            feederLocationName: record.get('feederLocationName'),
            zoneId: record.get('zoneId'),
            zoneName: record.get('zoneName'),
            deviceId: record.get('deviceId')
        }));
    } finally {
        await session.close();
    }
};

export const getTodayDispensedFeed = async (pondId, zoneId, level, timezone) => {
    try {
        const activeFeeders = await getActiveFeeders(pondId, zoneId, level);
        if (!activeFeeders || activeFeeders.length === 0) return 0;

        const feederLocationIds = activeFeeders.map(f => f.feederLocationId);
        const latestReadings = await getFeederReadingsByLocationIds(feederLocationIds);
        const today = formatInTimeZone(new Date(), timezone, 'yyyy-MM-dd');

        const readingsMap = new Map();
        latestReadings.forEach(reading => {
            if (reading.feederLocationId && reading.epoch) {
                const readingDate = formatInTimeZone(new Date(reading.epoch * 1000), timezone, 'yyyy-MM-dd');
                if (readingDate === today) {
                    const existing = readingsMap.get(reading.feederLocationId);
                    if (!existing || reading.epoch > existing.epoch) {
                        readingsMap.set(reading.feederLocationId, reading);
                    }
                }
            }
        });

        let totalDispensedFeed = 0;
        for (const reading of readingsMap.values()) {
            totalDispensedFeed += reading.todayDispensedFeed || 0;
        }
        return Math.round(totalDispensedFeed * 100) / 100;
    } catch (error) {
        logger.error('Error fetching today dispensed feed:', error);
        throw error;
    }
};

export const getHydrophoneSchedulesForDayAndFeederFromLiveFeedDB = async (date, zoneId) => {
    try {
        const sql = `
            SELECT
                    frm.routine_template_daily_id  AS "scheduleId",
                    drfs.total_feed as "tf",
                    frm.date AS "date",
                    drfs.feed_rate  AS "fr",
                    rtd.is_active AS "isActive",
                    drfs.esf,
                    drfs.feed_interval AS "fi",
                    drfs.feed_start_time AS "feedStartTime",
                    drfs.feed_end_time AS "feedStopTime",
                    drfs.zone_id AS "zoneId",
                    drfs.episode_time AS "episodeTime",
                    drfs.break_time AS "breakTime"
                FROM live_feed.feeder_running_mode frm
                join live_feed.routine_template_daily rtd on rtd.id = frm.routine_template_daily_id
                join live_feed.daily_routine_slots drs on drs.routine_template_daily_id  = frm.routine_template_daily_id
                join live_feed.daily_routine_feeder_slots drfs on drfs.routine_slot_id = drs.id and drfs.feeder_location_id = frm.feeder_location_id
             WHERE frm.date = '${date}' AND frm.zone_id = '${zoneId}' AND frm.mode = 'hydrophone' AND rtd.is_active = true;

            select DISTINCT ON (drs.start_time, drs.end_time)
                drfs.id AS "fsid",
                drfs.start_time AS "st",
                drfs.end_time AS "et",
                drs.is_active AS "isSlotAct"
            FROM live_feed.daily_routine_feeder_slots drfs
            JOIN live_feed.daily_routine_slots drs ON drfs.routine_slot_id = drs.id
            WHERE drfs.zone_id  = '${zoneId}' AND drs.routine_template_daily_id in (SELECT routine_template_daily_id FROM live_feed.feeder_running_mode WHERE zone_id  = '${zoneId}' AND date = '${date}' AND mode = 'hydrophone');
        `;
        let result = await pool.query(sql, []);
        return result;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getHydrophoneSlotsForDayAndFeederFromLiveFeedDB = async (date, zoneId) => {
    try {
        const sql = `
            SELECT
                    rtd.feed_start_time AS "feedStartTime",
                    rtd.feed_end_time AS "feedStopTime"
                FROM live_feed.feeder_running_mode frm
                join live_feed.routine_template_daily rtd on rtd.id = frm.routine_template_daily_id
                join live_feed.daily_routine_slots drs on drs.routine_template_daily_id  = frm.routine_template_daily_id
                join live_feed.daily_routine_feeder_slots drfs on drfs.routine_slot_id = drs.id
             WHERE frm.date = '${date}' AND frm.zone_id = '${zoneId}' AND frm.mode = 'hydrophone' AND rtd.is_active = true;

            select DISTINCT ON (drs.start_time, drs.end_time)
                drfs.start_time AS "st",
                drfs.end_time AS "et",
                drs.is_active AS "isSlotAct"
            FROM live_feed.daily_routine_feeder_slots drfs
            JOIN live_feed.daily_routine_slots drs ON drfs.routine_slot_id = drs.id
            WHERE drfs.zone_id  = '${zoneId}' AND drs.routine_template_daily_id in (SELECT routine_template_daily_id FROM live_feed.feeder_running_mode WHERE zone_id  = '${zoneId}' AND date = '${date}' AND mode = 'hydrophone');
        `;
        let result = await pool.query(sql, []);
        return result;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getDispensedFeedByDateFromDB = async (farmId, date) => {
    try {
        const sql = `
        WITH rtd_base AS (
            SELECT
                rtd.id AS rtd_id,
                rtd.pond_id,
                rtd.pond_name,
                rtd.zone_id,
                rtd.zone_name,
                rtd.level,
                rtd.today_dispensed_feed,
                rtd.updated_at
            FROM live_feed.routine_template_daily rtd
            WHERE rtd.farm_id = $1
                AND rtd.routine_date = $2::date
        ),
        feeder_count_per_zone AS (
            SELECT
                drs.routine_template_daily_id AS rtd_id,
                drfs.zone_id,
                drfs.pond_id,
                COUNT(DISTINCT drfs.feeder_location_id) AS feeder_count
            FROM live_feed.daily_routine_feeder_slots drfs
            JOIN live_feed.daily_routine_slots drs ON drfs.routine_slot_id = drs.id
            JOIN rtd_base rb ON drs.routine_template_daily_id = rb.rtd_id AND rb.level = 'POND'
            WHERE drfs.zone_id IS NOT NULL
            GROUP BY drs.routine_template_daily_id, drfs.zone_id, drfs.pond_id
        ),
        total_feeders_per_rtd AS (
            SELECT
                rtd_id,
                SUM(feeder_count) AS total_feeder_count
            FROM feeder_count_per_zone
            GROUP BY rtd_id
        ),
        rtd_zone_mapped AS (
            SELECT
                rb.rtd_id, rb.pond_id, rb.pond_name, rb.zone_id, rb.zone_name,
                rb.today_dispensed_feed, rb.updated_at
            FROM rtd_base rb
            WHERE rb.level = 'ZONE' AND rb.zone_id IS NOT NULL
            UNION ALL
            SELECT
                rb.rtd_id, rb.pond_id, rb.pond_name, fcp.zone_id, NULL AS zone_name,
                CASE
                    WHEN tf.total_feeder_count > 0
                    THEN ROUND((rb.today_dispensed_feed * fcp.feeder_count::numeric / tf.total_feeder_count)::numeric, 2)
                    ELSE 0
                END AS today_dispensed_feed,
                rb.updated_at
            FROM rtd_base rb
            JOIN feeder_count_per_zone fcp ON fcp.rtd_id = rb.rtd_id
            JOIN total_feeders_per_rtd tf ON tf.rtd_id = rb.rtd_id
            WHERE rb.level = 'POND'
        ),
        last_rtd_per_zone AS (
            SELECT DISTINCT ON (zone_id, pond_id)
                zone_id, pond_id, pond_name, zone_name, today_dispensed_feed
            FROM rtd_zone_mapped
            ORDER BY zone_id, pond_id, updated_at DESC
        ),
        -- A slot's dispensed feed is the slot_dispensed_feed of its latest packet,
        -- read straight from that one packet.
        session_level AS (
            SELECT
                drfs.zone_id, drfs.pond_id, drfs.id AS slot_id, rtd.mode,
                COALESCE(lp.slot_dispensed_feed, 0) AS dispensed_feed
            FROM live_feed.daily_routine_feeder_slots drfs
            JOIN live_feed.daily_routine_slots drs
                ON drfs.routine_slot_id = drs.id
            JOIN live_feed.routine_template_daily rtd
                ON drs.routine_template_daily_id = rtd.id
            CROSS JOIN LATERAL (
                SELECT fr.slot_dispensed_feed
                FROM iot.feeder_readings fr
                WHERE fr.feeder_slot_id = drfs.id
                    AND fr.operation_mode = rtd.mode
                    AND fr.pond_id = drfs.pond_id
                    AND fr.epoch_date >= $2::date - interval '2 days'
                    AND fr.epoch_date <= $2::date + interval '2 days'
                ORDER BY fr.epoch_date DESC
                LIMIT 1
            ) lp
            WHERE drfs.farm_id = $1
                AND drfs.date = $2::date
        ),
        zone_dispensed AS (
            SELECT
                zone_id, pond_id,
                COALESCE(SUM(dispensed_feed), 0) AS dispensed_feed
            FROM session_level
            GROUP BY zone_id, pond_id
        ),
        zone_dispensed_modewise AS (
            SELECT
                zone_id, pond_id,
                COALESCE(json_agg(json_build_object('mode', mode, 'dispensedFeed', dispensed_feed_per_mode)), '[]'::json) AS modewise
            FROM (
                SELECT
                    zone_id, pond_id, mode,
                    COALESCE(SUM(dispensed_feed), 0) AS dispensed_feed_per_mode
                FROM session_level
                GROUP BY zone_id, pond_id, mode
            ) sub
            GROUP BY zone_id, pond_id
        )
        SELECT
            lr.zone_id AS "zoneId",
            lr.pond_id AS "pondId",
            ROUND(lr.today_dispensed_feed::numeric, 2) AS "todayDispensedFeed",
            COALESCE(zd.dispensed_feed, 0) AS "dispensedFeed",
            COALESCE(zdm.modewise, '[]'::json) AS "modewise"
        FROM last_rtd_per_zone lr
        LEFT JOIN zone_dispensed zd
            ON lr.zone_id IS NOT DISTINCT FROM zd.zone_id
            AND lr.pond_id = zd.pond_id
        LEFT JOIN zone_dispensed_modewise zdm
            ON lr.zone_id IS NOT DISTINCT FROM zdm.zone_id
            AND lr.pond_id = zdm.pond_id
        ORDER BY lr.pond_id, lr.zone_id;
        `;
        let result = await pool.query(sql, [farmId, date]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getDispensedFeedWithSessionsByDateFromDB = async (farmId, date) => {
    try {
        const sql = `
        WITH rtd_base AS (
            SELECT
                rtd.id AS rtd_id,
                rtd.pond_id,
                rtd.pond_name,
                rtd.zone_id,
                rtd.zone_name,
                rtd.level,
                rtd.today_dispensed_feed,
                rtd.updated_at
            FROM live_feed.routine_template_daily rtd
            WHERE rtd.farm_id = $1
                AND rtd.routine_date = $2::date
        ),
        feeder_count_per_zone AS (
            SELECT
                drs.routine_template_daily_id AS rtd_id,
                drfs.zone_id,
                drfs.pond_id,
                COUNT(DISTINCT drfs.feeder_location_id) AS feeder_count
            FROM live_feed.daily_routine_feeder_slots drfs
            JOIN live_feed.daily_routine_slots drs ON drfs.routine_slot_id = drs.id
            JOIN rtd_base rb ON drs.routine_template_daily_id = rb.rtd_id AND rb.level = 'POND'
            WHERE drfs.zone_id IS NOT NULL
            GROUP BY drs.routine_template_daily_id, drfs.zone_id, drfs.pond_id
        ),
        total_feeders_per_rtd AS (
            SELECT rtd_id, SUM(feeder_count) AS total_feeder_count
            FROM feeder_count_per_zone
            GROUP BY rtd_id
        ),
        rtd_zone_mapped AS (
            SELECT rb.rtd_id, rb.pond_id, rb.pond_name, rb.zone_id, rb.zone_name,
                rb.today_dispensed_feed, rb.updated_at
            FROM rtd_base rb
            WHERE rb.level = 'ZONE' AND rb.zone_id IS NOT NULL
            UNION ALL
            SELECT rb.rtd_id, rb.pond_id, rb.pond_name, fcp.zone_id, NULL AS zone_name,
                CASE
                    WHEN tf.total_feeder_count > 0
                    THEN ROUND((rb.today_dispensed_feed * fcp.feeder_count::numeric / tf.total_feeder_count)::numeric, 2)
                    ELSE 0
                END AS today_dispensed_feed,
                rb.updated_at
            FROM rtd_base rb
            JOIN feeder_count_per_zone fcp ON fcp.rtd_id = rb.rtd_id
            JOIN total_feeders_per_rtd tf ON tf.rtd_id = rb.rtd_id
            WHERE rb.level = 'POND'
        ),
        last_rtd_per_zone AS (
            SELECT DISTINCT ON (zone_id, pond_id)
                zone_id, pond_id, pond_name, zone_name, today_dispensed_feed
            FROM rtd_zone_mapped
            ORDER BY zone_id, pond_id, updated_at DESC
        ),
        feeder_base AS (
            SELECT
                drfs.id AS slot_id,
                drfs.tenant_id, drfs.farm_id, drfs.pond_id, drfs.pond_name,
                fr.feeder_location_id,
                drfs.date, drfs.total_feed, drfs.zone_id,
                drfs.start_time, drfs.end_time,
                fr.epoch_date, fr.today_dispensed_feed, fr.dispensed_spin_feed,
                rtd.mode
            FROM live_feed.daily_routine_feeder_slots drfs
            JOIN live_feed.daily_routine_slots drs
                ON drfs.routine_slot_id = drs.id
            JOIN live_feed.routine_template_daily rtd
                ON drs.routine_template_daily_id = rtd.id
            JOIN iot.feeder_readings fr
                ON fr.feeder_slot_id = drfs.id
                AND fr.operation_mode = rtd.mode
                AND fr.frame_info IN (4, 5)
                AND fr.pond_id = drfs.pond_id
            WHERE drfs.farm_id = $1
                AND drfs.date = $2::date
                AND fr.epoch_date >= $2::date - interval '2 days'
                AND fr.epoch_date <= $2::date + interval '2 days'
        ),
        ordered AS (
            SELECT *
            FROM feeder_base
            ORDER BY feeder_location_id, epoch_date
        ),
        feeder_with_breaks AS (
            SELECT fb.*,
                case
	                WHEN LAG(mode) OVER (
                            PARTITION BY fb.feeder_location_id, fb.slot_id
                            ORDER BY fb.epoch_date
                        ) IS NULL THEN 0
                    WHEN LAG(mode) OVER (
                            PARTITION BY fb.feeder_location_id, fb.slot_id
                            ORDER BY fb.epoch_date
                        ) IS DISTINCT FROM fb.mode
                    THEN 1 ELSE 0
                END AS session_break
            FROM ordered fb
        ),
        feeder_sessions AS (
            SELECT fwb.*,
                SUM(session_break) OVER (
                    PARTITION BY fwb.feeder_location_id, fwb.slot_id
                    ORDER BY fwb.epoch_date
                ) AS session_num
            FROM feeder_with_breaks fwb
        ),
        with_first_spin AS (
            SELECT fs.*,
                FIRST_VALUE(dispensed_spin_feed) OVER (
                    PARTITION BY feeder_location_id, session_num, slot_id
                    ORDER BY epoch_date
                ) AS first_spin_feed
            FROM feeder_sessions fs
        ),
        session_level AS (
            SELECT
                slot_id, tenant_id, farm_id, pond_id, pond_name,
                feeder_location_id, date, mode, zone_id,
                session_num,
                COALESCE(MAX(today_dispensed_feed),0) -
                CASE
                    WHEN MIN(today_dispensed_feed)=0 THEN 0
                    ELSE MIN(today_dispensed_feed) - ROUND((MAX(first_spin_feed)/1000)::numeric, 2)
                END AS dispensed_feed,
                MIN(epoch_date) AS mode_start_time,
                MAX(epoch_date) AS mode_end_time,
                MIN(start_time) AS schedule_start_time,
                MAX(end_time) AS schedule_end_time
            FROM with_first_spin
            GROUP BY slot_id, tenant_id, farm_id, pond_id, pond_name,
                    feeder_location_id, date, zone_id, mode, session_num
        ),
        zone_dispensed AS (
            SELECT zone_id, pond_id, COALESCE(SUM(dispensed_feed), 0) AS dispensed_feed
            FROM session_level
            GROUP BY zone_id, pond_id
        ),
        zone_dispensed_modewise AS (
            SELECT zone_id, pond_id,
                COALESCE(json_agg(json_build_object('mode', mode, 'dispensedFeed', dispensed_feed_per_mode)), '[]'::json) AS modewise
            FROM (
                SELECT zone_id, pond_id, mode, COALESCE(SUM(dispensed_feed), 0) AS dispensed_feed_per_mode
                FROM session_level
                GROUP BY zone_id, pond_id, mode
            ) sub
            GROUP BY zone_id, pond_id
        )
        SELECT
            lr.zone_id AS "zoneId",
            lr.pond_id AS "pondId",
            lr.zone_name AS "zoneName",
            lr.pond_name AS "pondName",
            ROUND(lr.today_dispensed_feed::numeric, 2) AS "todayDispensedFeed",
            COALESCE(MAX(zd.dispensed_feed), 0) AS "dispensedFeed",
            COALESCE(MAX(zdm.modewise::text)::json, '[]'::json) AS "modewise",
            COALESCE(
                json_agg(
                    json_build_object(
                        'feederLocationId', sl.feeder_location_id,
                        'mode', sl.mode,
                        'modeStartTime', to_char(sl.mode_start_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                        'modeEndTime', to_char(sl.mode_end_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                        'dispensedFeed', sl.dispensed_feed
                    )
                ) FILTER (WHERE sl.feeder_location_id IS NOT NULL),
                '[]'::json
            ) AS "feederSessions"
        FROM last_rtd_per_zone lr
        LEFT JOIN session_level sl
            ON lr.zone_id IS NOT DISTINCT FROM sl.zone_id
            AND lr.pond_id = sl.pond_id
        LEFT JOIN zone_dispensed zd
            ON lr.zone_id IS NOT DISTINCT FROM zd.zone_id
            AND lr.pond_id = zd.pond_id
        LEFT JOIN zone_dispensed_modewise zdm
            ON lr.zone_id IS NOT DISTINCT FROM zdm.zone_id
            AND lr.pond_id = zdm.pond_id
        GROUP BY lr.zone_id, lr.pond_id, lr.zone_name, lr.pond_name, lr.today_dispensed_feed
        ORDER BY lr.pond_id, lr.zone_id;
        `;
        const result = await pool.query(sql, [farmId, date]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getAggregateFeederReadingsModewiseFromDB = async (routineTemplateDailyId) => {
    try {
        const sql = `
        -- Each feeder slot's dispensed feed comes from iot.feeder_readings_timewise_agg_sync.
        -- Only a feeder slot the sync hasn't written yet falls back to the slot_dispensed_feed
        -- of its latest packet in iot.feeder_readings; slot_id here is the routine slot (drs.id).
        WITH feeder_slots AS (
            SELECT
                drs.id AS routine_slot_id,
                drfs.id AS feeder_slot_id,
                drfs.pond_id, drfs.feeder_location_id, drfs.date,
                rtd.mode
            FROM live_feed.daily_routine_feeder_slots drfs
            JOIN live_feed.daily_routine_slots drs
                ON drfs.routine_slot_id = drs.id
            JOIN live_feed.routine_template_daily rtd
                ON drs.routine_template_daily_id = rtd.id
            WHERE rtd.id = $1
        ),
        synced AS (
            SELECT fs.feeder_slot_id, SUM(frta.dispensed_feed) AS dispensed_feed
            FROM feeder_slots fs
            JOIN iot.feeder_readings_timewise_agg_sync frta
                ON frta.pond_id = fs.pond_id
                AND frta.date = fs.date
                AND frta.slot_id = fs.feeder_slot_id
                AND frta.feeder_location_id = fs.feeder_location_id
            GROUP BY fs.feeder_slot_id
        ),
        session_level AS (
            SELECT
                fs.routine_slot_id AS slot_id,
                COALESCE(sy.dispensed_feed, lp.slot_dispensed_feed, 0) AS dispensed_feed
            FROM feeder_slots fs
            LEFT JOIN synced sy
                ON sy.feeder_slot_id = fs.feeder_slot_id
            -- Packets are only read for feeder slots missing from the sync.
            LEFT JOIN LATERAL (
                SELECT TRUE AS found, fr.slot_dispensed_feed
                FROM iot.feeder_readings fr
                WHERE sy.feeder_slot_id IS NULL
                    AND fr.feeder_slot_id = fs.feeder_slot_id
                    AND fr.operation_mode = fs.mode
                    AND fr.pond_id = fs.pond_id
                    AND fr.epoch_date >= CURRENT_DATE - interval '1 days'
                    AND fr.epoch_date <= CURRENT_DATE + interval '1 days'
                ORDER BY fr.epoch_date DESC
                LIMIT 1
            ) lp ON TRUE
            WHERE sy.feeder_slot_id IS NOT NULL OR lp.found
        )
        SELECT
            slot_id AS "slotId",
            COALESCE(SUM(dispensed_feed), 0) AS "dispensedFeed"
        FROM session_level
        GROUP BY slot_id
        ORDER BY slot_id;
        `;
        const result = await pool.query(sql, [routineTemplateDailyId]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const splitToZoneInDB = async (routineTemplateDailyId) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const rtdResult = await client.query(`
            SELECT * FROM live_feed.routine_template_daily WHERE id = $1
        `, [routineTemplateDailyId]);

        if (rtdResult.rows.length === 0) throw new Error('Routine template daily not found');

        const rtd = rtdResult.rows[0];

        if (rtd.level !== 'POND') throw new Error('Only pond-level routine template daily can be split to zones');

        const session = driver.session();
        let zones;
        try {
            const neoResult = await session.run(`
                MATCH (p:Pond {id: $pondId})-[:POND_CONTAINS]->(z:Zone)
                RETURN z.id as zoneId, z.name as zoneName
            `, { pondId: rtd.pond_id });
            zones = neoResult.records.map(record => ({
                zoneId: record.get('zoneId'),
                zoneName: record.get('zoneName')
            }));
        } finally {
            await session.close();
        }

        if (zones.length === 0) throw new Error('No zones found for this pond');

        const slotsResult = await client.query(`
            SELECT * FROM live_feed.daily_routine_slots
            WHERE routine_template_daily_id = $1
            ORDER BY start_time
        `, [routineTemplateDailyId]);
        const pondSlots = slotsResult.rows;

        const feederSlotsResult = await client.query(`
            SELECT drfs.zone_id,
                CASE
                    WHEN rtd.mode IN ('hydrophone', 'checktray')
                    THEN SUM(drfs.total_feed) / NULLIF(COUNT(DISTINCT drs.id), 0)
                    ELSE SUM(drfs.total_feed)
                END AS zone_total_feed
            FROM live_feed.daily_routine_feeder_slots drfs
            JOIN live_feed.daily_routine_slots drs ON drfs.routine_slot_id = drs.id
            JOIN live_feed.routine_template_daily rtd ON rtd.id = drs.routine_template_daily_id
            WHERE drs.routine_template_daily_id = $1
            GROUP BY drfs.zone_id, rtd.mode
        `, [routineTemplateDailyId]);
        const zoneTdfMap = new Map();
        for (const row of feederSlotsResult.rows) {
            zoneTdfMap.set(row.zone_id, Math.round((parseFloat(row.zone_total_feed) || 0) * 100) / 100);
        }

        const perSlotFeederResult = await client.query(`
            SELECT drfs.zone_id, drfs.routine_slot_id, SUM(drfs.total_feed) AS slot_zone_total_feed
            FROM live_feed.daily_routine_feeder_slots drfs
            JOIN live_feed.daily_routine_slots drs ON drfs.routine_slot_id = drs.id
            WHERE drs.routine_template_daily_id = $1
            GROUP BY drfs.zone_id, drfs.routine_slot_id
        `, [routineTemplateDailyId]);
        const perSlotZoneFeedMap = new Map();
        for (const row of perSlotFeederResult.rows) {
            if (!perSlotZoneFeedMap.has(row.zone_id)) {
                perSlotZoneFeedMap.set(row.zone_id, new Map());
            }
            perSlotZoneFeedMap.get(row.zone_id).set(row.routine_slot_id, parseFloat(row.slot_zone_total_feed) || 0);
        }

        const createdZoneRtdIds = [];
        const allFeederDeviceIds = [];
        const allHydrophoneDeviceIds = [];

        for (const zone of zones) {
            const [zoneFeeders, zoneHydrophones] = await Promise.all([
                getActiveFeeders(rtd.pond_id, zone.zoneId, 'ZONE'),
                getActiveHydrophonesWithConfig(rtd.pond_id, zone.zoneId, 'ZONE')
            ]);
            allFeederDeviceIds.push(...zoneFeeders.map(f => f.deviceId));
            allHydrophoneDeviceIds.push(...zoneHydrophones.map(h => h.deviceId));
            const zoneTdf = zoneTdfMap.get(zone.zoneId) || 0;

            const insertRtdResult = await client.query(`
                INSERT INTO live_feed.routine_template_daily
                (routine_template_id, tenant_id, farm_id, pond_id, pond_name, zone_id, zone_name, mode_id, mode, level, feed_template_id, feed_rate, esf, feed_interval, feed_type_id, feed_type, today_dispensed_feed, routine_date)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'ZONE', $10, $11, $12, $13, $14, $15, $16, $17)
                RETURNING id
            `, [
                rtd.routine_template_id, rtd.tenant_id, rtd.farm_id, rtd.pond_id, rtd.pond_name,
                zone.zoneId, zone.zoneName, rtd.mode_id, rtd.mode,
                rtd.feed_template_id, rtd.feed_rate, rtd.esf, rtd.feed_interval,
                rtd.feed_type_id, rtd.feed_type, zoneTdf, rtd.routine_date
            ]);
            const newRtdId = insertRtdResult.rows[0].id;
            createdZoneRtdIds.push({ zoneId: zone.zoneId, zoneName: zone.zoneName, routineTemplateDailyId: newRtdId, todayDispensedFeed: zoneTdf });

            if (rtd.mode === 'hydrophone') {
                await client.query(`
                    INSERT INTO live_feed.daily_hydrophone_controlls (routine_template_daily_id, increase_percentage, episode_duration, break_duration, initial_cycle_spin_duration, initial_cycle_interval_duration, cycle_threshold, calling_threshold, trend_decision_cycles, calling_spin_duration, calling_interval, control_algorithm, feed_rate_down_percentage, feed_rate_up_percentage, control_mode, calling_feed_rate_offset)
                    SELECT $1, increase_percentage, episode_duration, break_duration, initial_cycle_spin_duration, initial_cycle_interval_duration, cycle_threshold, calling_threshold, trend_decision_cycles, calling_spin_duration, calling_interval, control_algorithm, feed_rate_down_percentage, feed_rate_up_percentage, control_mode, calling_feed_rate_offset
                    FROM live_feed.daily_hydrophone_controlls
                    WHERE routine_template_daily_id = $2
                `, [newRtdId, routineTemplateDailyId]);
            }

            const slotZoneFeedMap = perSlotZoneFeedMap.get(zone.zoneId) || new Map();

            for (const pondSlot of pondSlots) {
                const slotTotalFeed = slotZoneFeedMap.get(pondSlot.id) || 0;

                const insertSlotResult = await client.query(`
                    INSERT INTO live_feed.daily_routine_slots
                    (tenant_id, farm_id, pond_id, zone_id, level, routine_template_daily_id, start_time, end_time, total_feed, feed_rate, esf, feed_interval, feed_ratio, date, is_active)
                    VALUES ($1, $2, $3, $4, 'ZONE', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
                    RETURNING id
                `, [
                    rtd.tenant_id, rtd.farm_id, rtd.pond_id, zone.zoneId,
                    newRtdId, pondSlot.start_time, pondSlot.end_time,
                    slotTotalFeed, pondSlot.feed_rate, pondSlot.esf, pondSlot.feed_interval,
                    pondSlot.feed_ratio, pondSlot.date, pondSlot.is_active
                ]);
                const newSlotId = insertSlotResult.rows[0].id;

                await client.query(`
                    INSERT INTO live_feed.daily_routine_feeder_slots
                    (tenant_id, farm_id, pond_id, pond_name, zone_id, feeder_location_id, routine_slot_id, total_feed, esf, feed_interval, start_time, end_time, feed_type_id, feed_rate, date, is_active)
                    SELECT tenant_id, farm_id, pond_id, pond_name, zone_id, feeder_location_id, $1, total_feed, esf, feed_interval, start_time, end_time, feed_type_id, feed_rate, date, is_active
                    FROM live_feed.daily_routine_feeder_slots
                    WHERE routine_slot_id = $2 AND zone_id = $3
                `, [newSlotId, pondSlot.id, zone.zoneId]);
            }

            await client.query(`
                UPDATE live_feed.feeder_running_mode
                SET routine_template_daily_id = $1, updated_at = CURRENT_TIMESTAMP
                WHERE routine_template_daily_id = $2 AND zone_id = $3
            `, [newRtdId, routineTemplateDailyId, zone.zoneId]);
        }

        await client.query('COMMIT');
        return { zones: createdZoneRtdIds, feederDeviceIds: allFeederDeviceIds, hydrophoneDeviceIds: allHydrophoneDeviceIds };
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const getFeederDetailsByRoutineTemplateDailyId = async (routineTemplateDailyId) => {
    try {
        const query = `
            SELECT
                rtd.farm_id AS "farmId",
                rtd.pond_id AS "pondId",
                rtd.pond_name AS "pondName",
                COALESCE(drfs.zone_id, rtd.zone_id) AS "zoneId",
                rtd.zone_name AS "zoneName",
                rtd.mode,
                rtd.level,
                rtd.feed_template_id AS "feedTemplateId",
                ft.template_name AS "feedTemplateName",
                drfs.feeder_location_id AS "feederLocationId",
                TO_CHAR(rtd.routine_date, 'YYYY-MM-DD') AS "date",
                ROUND(rtd.feed_rate::numeric, 2) AS "feedRate",
                rtd.esf,
                rtd.feed_interval AS "feedInterval",
                rtd.feed_type AS "feedType",
                CASE WHEN dhc.id IS NOT NULL THEN json_build_object(
                    'increasePercentage', dhc.increase_percentage,
                    'episodeDuration', dhc.episode_duration,
                    'breakDuration', dhc.break_duration,
                    'initialCycleSpinDuration', dhc.initial_cycle_spin_duration,
                    'initialCycleIntervalDuration', dhc.initial_cycle_interval_duration,
                    'cycleThreshold', dhc.cycle_threshold,
                    'callingThreshold', dhc.calling_threshold,
                    'trendDecisionCycles', dhc.trend_decision_cycles,
                    'callingSpinDuration', dhc.calling_spin_duration,
                    'callingInterval', dhc.calling_interval,
                    'controlAlgorithm', dhc.control_algorithm,
                    'feedRateDownPercentage', dhc.feed_rate_down_percentage,
                    'feedRateUpPercentage', dhc.feed_rate_up_percentage,
                    'controlMode', dhc.control_mode,
                    'callingFeedRateOffset', dhc.calling_feed_rate_offset
                ) ELSE NULL END AS controls,
                ROUND(rtd.today_dispensed_feed::numeric, 2) AS "todayDispensedFeed",
                CASE
                    WHEN rtd.mode = 'schedule' THEN
                        ROUND(COALESCE(feeder_total.feeder_total_feed, 0)::numeric, 2)
                    ELSE
                        ROUND((rtd.today_dispensed_feed / NULLIF(feeder_count.cnt, 0))::numeric, 2)
                END AS "totalFeederFeed",
                COALESCE(
                    json_agg(
                        json_build_object(
                            'slotId', drs.id,
                            'startTime', drs.start_time,
                            'endTime', drs.end_time,
                            'totalFeed', ROUND(drfs.total_feed::numeric, 2),
                            'esf', drfs.esf,
                            'feedRate', ROUND(drfs.feed_rate::numeric, 2),
                            'feedInterval', drfs.feed_interval,
                            'feedRatio', drs.feed_ratio,
                            'isActive', drs.is_active,
                            'date', TO_CHAR(drfs.date, 'YYYY-MM-DD')
                        ) ORDER BY drs.start_time
                    ) FILTER (WHERE drs.id IS NOT NULL),
                    '[]'::json
                ) AS slots
            FROM live_feed.routine_template_daily rtd
            LEFT JOIN live_feed.feed_templates ft ON rtd.feed_template_id = ft.id
            LEFT JOIN live_feed.daily_routine_slots drs ON drs.routine_template_daily_id = rtd.id
            LEFT JOIN live_feed.daily_routine_feeder_slots drfs ON drfs.routine_slot_id = drs.id
            LEFT JOIN live_feed.daily_hydrophone_controlls dhc ON dhc.routine_template_daily_id = rtd.id
            LEFT JOIN LATERAL (
                SELECT SUM(drfs2.total_feed) AS feeder_total_feed
                FROM live_feed.daily_routine_feeder_slots drfs2
                JOIN live_feed.daily_routine_slots drs2 ON drfs2.routine_slot_id = drs2.id
                WHERE drs2.routine_template_daily_id = rtd.id
                    AND drfs2.feeder_location_id = drfs.feeder_location_id
            ) feeder_total ON true
            LEFT JOIN LATERAL (
                SELECT COUNT(DISTINCT drfs3.feeder_location_id) AS cnt
                FROM live_feed.daily_routine_feeder_slots drfs3
                JOIN live_feed.daily_routine_slots drs3 ON drfs3.routine_slot_id = drs3.id
                WHERE drs3.routine_template_daily_id = rtd.id
            ) feeder_count ON true
            WHERE rtd.id = $1
            GROUP BY rtd.id, rtd.farm_id, rtd.pond_id, rtd.pond_name, rtd.zone_id, rtd.zone_name,
                     rtd.mode, rtd.level, rtd.feed_template_id, ft.template_name,
                     drfs.feeder_location_id, rtd.routine_date, rtd.feed_rate, rtd.esf,
                     rtd.feed_interval, rtd.feed_type, rtd.today_dispensed_feed,
                     feeder_total.feeder_total_feed, feeder_count.cnt, drfs.zone_id, dhc.id,
                     dhc.increase_percentage, dhc.episode_duration, dhc.break_duration,
                     dhc.initial_cycle_spin_duration, dhc.initial_cycle_interval_duration,
                     dhc.cycle_threshold, dhc.calling_threshold, dhc.trend_decision_cycles,
                     dhc.calling_spin_duration, dhc.calling_interval, dhc.control_algorithm,
                     dhc.feed_rate_down_percentage, dhc.feed_rate_up_percentage, dhc.control_mode,
                     dhc.calling_feed_rate_offset
            ORDER BY drfs.feeder_location_id
        `;
        const result = await pool.query(query, [routineTemplateDailyId]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getRoutineTemplateDailyByPondZoneDateFromDB = async (pondId, zoneId, date) => {
    try {
        const query = `
            SELECT
                rtd.id,
                rtd.tenant_id AS "tenantId",
                rtd.farm_id AS "farmId",
                rtd.pond_id AS "pondId",
                rtd.pond_name AS "pondName",
                rtd.zone_id AS "zoneId",
                rtd.zone_name AS "zoneName",
                rtd.mode,
                rtd.level,
                ft.template_name AS "feedTemplateName",
                ROUND(rtd.feed_rate::numeric, 2) AS "feedRate",
                rtd.esf,
                rtd.feed_interval AS "feedInterval",
                rtd.feed_type_id AS "feedTypeId",
                rtd.feed_type AS "feedType",
                ROUND(rtd.today_dispensed_feed::numeric, 2) AS "todayDispensedFeed",
                TO_CHAR(rtd.routine_date, 'YYYY-MM-DD') AS "routineDate",
                rtd.created_at AS "createdAt",
                (
                    SELECT json_agg(
                        json_build_object(
                            'slotId', id,
                            'startTime', start_time,
                            'endTime', end_time,
                            'totalFeed', ROUND(total_feed::numeric, 2),
                            'esf', esf,
                            'feedRate', ROUND(feed_rate::numeric, 2),
                            'feedInterval', feed_interval,
                            'feedRatio', feed_ratio,
                            'date', TO_CHAR(date, 'YYYY-MM-DD'),
                            'isActive', is_active
                        ) ORDER BY start_time
                    )
                    FROM live_feed.daily_routine_slots
                    WHERE routine_template_daily_id = rtd.id
                ) AS slots
            FROM live_feed.routine_template_daily rtd
            LEFT JOIN live_feed.feed_templates ft ON rtd.feed_template_id = ft.id
            WHERE rtd.pond_id = $1
                AND ($2::text IS NULL OR rtd.zone_id = $2 OR rtd.zone_id IS NULL)
                AND rtd.routine_date = $3::date
            ORDER BY rtd.created_at
        `;
        const result = await pool.query(query, [pondId, zoneId || null, date]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Hydrophone control changes repoint routine_template_daily.feed_template_id to a new
// template version in place, so earlier versions used that day exist only in routine_logs snapshots.
export const getFeedTemplatesByPondDateFromDB = async (pondId, date) => {
    try {
        const query = `
            WITH template_usage AS (
                SELECT
                    (rl.data->>'feedTemplateId')::int AS feed_template_id,
                    (rl.data->>'id')::int AS routine_template_daily_id,
                    rl.data->>'feedTemplateName' AS template_name,
                    rl.created_at AS seen_at
                FROM live_feed.routine_logs rl
                WHERE rl.pond_id = $1
                    AND rl.date = $2::date
                    AND rl.data->>'feedTemplateId' IS NOT NULL
                UNION ALL
                SELECT rtd.feed_template_id, rtd.id, NULL, rtd.updated_at
                FROM live_feed.routine_template_daily rtd
                WHERE rtd.pond_id = $1
                    AND rtd.routine_date = $2::date
                    AND rtd.feed_template_id IS NOT NULL
            )
            SELECT
                tu.feed_template_id AS "templateId",
                COALESCE(ft.template_name, MAX(tu.template_name)) AS name,
                tu.routine_template_daily_id AS "routineTemplateDailyId",
                ft.created_at AS "createdAt",
                MIN(tu.seen_at) AS "usedAt"
            FROM template_usage tu
            LEFT JOIN live_feed.feed_templates ft ON ft.id = tu.feed_template_id
            GROUP BY tu.feed_template_id, tu.routine_template_daily_id, ft.id
            ORDER BY MIN(tu.seen_at)
        `;
        const result = await pool.query(query, [pondId, date]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getRoutineLogsFromDB = async (pondId, zoneId, date) => {
    try {
        const hasZone = zoneId && zoneId !== '';
        const query = `
            SELECT
                rl.id,
                rl.pond_id AS "pondId",
                rl.zone_id AS "zoneId",
                rl.mode,
                rl.level,
                rl.action,
                rl.user_id as "userId",
                rl.user_name as "userName",
                TO_CHAR(rl.date, 'YYYY-MM-DD') AS "date",
                rl.data,
                rl.created_at AS "createdAt"
            FROM live_feed.routine_logs rl
            WHERE rl.pond_id = $1
                ${hasZone ? 'AND (rl.zone_id = $2 OR rl.zone_id is NULL)' : ''}
                AND rl.date = ${hasZone ? '$3' : '$2'}::date
            ORDER BY rl.created_at
        `;
        const params = hasZone ? [pondId, zoneId, date] : [pondId, date];
        const result = await pool.query(query, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getRoutineTemplateDailyByDateRangeFromDB = async (pondId, zoneId, startDate, endDate) => {
    try {
        const hasZone = zoneId && zoneId !== '';
        const query = `
            SELECT
                rtd.id,
                rtd.pond_id AS "pondId",
                rtd.zone_id AS "zoneId",
                rtd.mode,
                rtd.level,
                rtd.feed_type AS "feedType",
                ROUND(rtd.today_dispensed_feed::numeric, 2) AS "todayDispensedFeed",
                TO_CHAR(rtd.routine_date, 'YYYY-MM-DD') AS "routineDate",
                rtd.created_at AS "createdAt",
                ul."userId",
                ul."userName"
            FROM live_feed.routine_template_daily rtd
            LEFT JOIN LATERAL (
                SELECT rl.user_id AS "userId", rl.user_name AS "userName"
                FROM live_feed.routine_logs rl
                WHERE rl.data->>'id' = rtd.id::text
                ORDER BY rl.created_at ASC
                LIMIT 1
            ) ul ON true
            WHERE rtd.pond_id = $1
                ${hasZone ? 'AND (rtd.zone_id = $2 OR rtd.zone_id IS NULL)' : ''}
                AND rtd.created_at BETWEEN ${hasZone ? '$3' : '$2'}::timestamptz AND ${hasZone ? '$4' : '$3'}::timestamptz
            ORDER BY rtd.created_at
        `;
        const params = hasZone ? [pondId, zoneId, startDate, endDate] : [pondId, startDate, endDate];
        const result = await pool.query(query, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const hasActiveRoutineTemplateDailyFromDB = async (pondId, zoneId, level, date) => {
    try {
        const scopeFilter = level === 'POND' ? 'pond_id = $1' : 'zone_id = $1';
        const result = await pool.query(`
            SELECT 1 FROM live_feed.routine_template_daily
            WHERE ${scopeFilter} AND routine_date = $2::date
                AND is_active = true AND is_soft_deleted = false
            LIMIT 1
        `, [level === 'POND' ? pondId : zoneId, date]);
        return result.rowCount > 0;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getFarmResetTimeAndTimezoneByZoneFromDB = async (zoneId) => {
    const session = driver.session();
    try {
        const result = await session.run(`
            MATCH (f:Farm)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(:Pond)-[:POND_CONTAINS]->(z:Zone)
            WHERE z.id = $zoneId
            RETURN coalesce(f.resetTime, 0) AS resetTime, f.timezone AS timezone
            LIMIT 1
        `, { zoneId });
        if (!result.records.length) return { resetTime: 0, timezone: null };
        return { resetTime: result.records[0].get('resetTime'), timezone: result.records[0].get('timezone') };
    } finally {
        await session.close();
    }
};

export const setFeederConfigToZoneInDB = async (zoneId, date, esf, fi, fr) => {
    const query = `
        UPDATE live_feed.daily_routine_feeder_slots drfs SET
            esf = COALESCE($3, drfs.esf),
            feed_interval = COALESCE($4, drfs.feed_interval),
            feed_rate = COALESCE($5, drfs.feed_rate)
        WHERE drfs.zone_id = $1 AND drfs.routine_slot_id IN (
            SELECT DISTINCT drs.id FROM live_feed.daily_routine_slots drs
            JOIN live_feed.routine_template_daily rtd ON drs.routine_template_daily_id = rtd.id
            JOIN live_feed.feeder_running_mode frm ON frm.routine_template_daily_id = rtd.id
            WHERE frm.mode = 'hydrophone' AND frm.zone_id = $1 AND frm.date = $2
        )
    `;
    const result = await pool.query(query, [zoneId, date, esf ?? null, fi ?? null, fr ?? null]);
    return result.rowCount;
};

// Merges controls into feedingconfigV2 of the zone's active HydrophoneLocations.
// Returns the updated location count and the hydrophone deviceIds on those locations.
export const setHydrophoneControlsToZoneInDB = async (zoneId, controls) => {
    const session = driver.session();
    try {
        const current = await session.run(`
            MATCH (z:Zone)-[:ZONE_CONTAINS]->(hpl:HydrophoneLocation)
            WHERE z.id = $zoneId AND (hpl.status IS NULL OR hpl.status <> 'Inactive')
            OPTIONAL MATCH (hpl)-[:HAS]->(hp:Hydrophone)
            RETURN hpl.id AS id, hpl.feedingconfigV2 AS config, collect(hp.deviceId) AS deviceIds
        `, { zoneId });
        const deviceIds = current.records.flatMap(record => record.get('deviceIds')).filter(Boolean);
        const rows = current.records.map(record => {
            let existing = {};
            try { existing = JSON.parse(record.get('config') || '{}'); } catch { existing = {}; }
            return { id: record.get('id'), config: JSON.stringify({ ...existing, ...controls }) };
        });
        if (!rows.length) return { updated: 0, deviceIds: [] };

        const result = await session.run(`
            UNWIND $rows AS row
            MATCH (hpl:HydrophoneLocation { id: row.id })
            SET hpl.feedingconfigV2 = row.config
            RETURN count(hpl) AS updated
        `, { rows });
        return { updated: result.records[0].get('updated').toNumber(), deviceIds };
    } finally {
        await session.close();
    }
};
