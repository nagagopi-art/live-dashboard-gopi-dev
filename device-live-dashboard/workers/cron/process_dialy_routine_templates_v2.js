import 'dotenv/config';
import { driver } from '../../interfaces/db/neo4j_context.js';
import { pool } from '../../interfaces/db/db_context.js';
import { addDays, format } from 'date-fns';
import { formatInTimeZone } from 'date-fns-tz';
import { notifyUpdateConfig } from '../../interfaces/rpc.js';
import { updateHydrophoneLocationFeedingConfigV2 } from '../../interfaces/db/live_feed/hydrophone-location.js';
import { logRoutineTemplateDaily } from '../../interfaces/db/live_feed/routine-logs.js';
import { getSlotDuration } from '../../utils.js';
import { getFeederDetailsByRoutineTemplateDailyId } from '../../interfaces/db/live_feed/routine-template-daily.js';
import { pushDeviceLogToELK } from '../../interfaces/device-log-consumer.js';
import { FEEDER_LOG_ACTION_TYPE, HYDROPHONE_LOG_ACTION_TYPE, ROUTINE_lOG_TYPE } from '../../enum.js';
import { getDeviceHierarchyFromDB } from '../../interfaces/db/device-log.js';

async function sendFeederDeviceLogs(routineTemplateDailyId, userId, userName, actionType = FEEDER_LOG_ACTION_TYPE.ROUTINE_CREATION) {
    try {
        const feederDetails = await getFeederDetailsByRoutineTemplateDailyId(routineTemplateDailyId);
        if (!feederDetails.length) return;

        for (const feeder of feederDetails) {
            const devices = await getDeviceHierarchyFromDB('Feeder', { nodeType: 'FeederLocation', nodeId: feeder.feederLocationId });
            const device = devices[0];
            if (device) {
                await pushDeviceLogToELK({
                    deviceId: device.deviceId,
                    deviceName: device.deviceName,
                    deviceType: 'Feeder',
                    locationId: feeder.feederLocationId,
                    farmId: device.farmId,
                    farmName: device.farmName,
                    pondId: device.pondId,
                    pondName: device.pondName,
                    zoneId: device.zoneId,
                    zoneName: device.zoneName,
                    userId: userId || null,
                    userName: userName || null,
                    action: actionType,
                    rawPacket: {
                        routineTemplateDailyId,
                        mode: feeder.mode,
                        level: feeder.level,
                        feedTemplateId: feeder.feedTemplateId,
                        feedTemplateName: feeder.feedTemplateName,
                        totalFeed: feeder.totalFeed,
                        feedRate: feeder.feedRate,
                        esf: feeder.esf,
                        feedInterval: feeder.feedInterval,
                        feedType: feeder.feedType,
                        date: feeder.date,
                        slots: feeder.slots,
                        controls: feeder.controls
                    }
                });
            }
        }
    } catch (logError) {
        console.log(`[Process Routines V2] - Error sending device logs for routineTemplateDailyId ${routineTemplateDailyId}: ${logError.message}`);
    }
}

async function getFarmsByTimezone(timezone) {
    const session = driver.session();
    try {
        let result = await session.run(`
            MATCH (f:Farm)
            WHERE f.timezone = $timezone
            RETURN f.id as farmId, f.name as farmName, coalesce(f.resetTime,0) as resetTime
        `, { timezone });

        return result.records.map(r => ({
            farmId: r.get('farmId'),
            farmName: r.get('farmName'),
            resetTime: r.get('resetTime')
        }));
    } finally {
        await session.close();
    }
}

async function getFarmResetTime(farmId) {
    const session = driver.session();
    try {
        let result = await session.run(`
            MATCH (f:Farm)
            WHERE f.id = $farmId
            RETURN coalesce(f.resetTime,0) as resetTime
        `, { farmId });

        if (result.records.length === 0) return 0;
        return result.records[0].get('resetTime');
    } finally {
        await session.close();
    }
}

async function getRoutineTemplates(farmIds, nextDayStr) {
    const sql = `
        SELECT rt.*,
               COALESCE(JSON_AGG(
                   JSON_BUILD_OBJECT(
                       'id', fts.id,
                       'feed_ratio', fts.feed_ratio,
                       'start_time', fts.start_time,
                       'end_time', fts.end_time
                   )
               ) FILTER (WHERE fts.id IS NOT NULL), '[]'::json) as feed_template_slots
        FROM live_feed.routine_template rt
        JOIN live_feed.feed_templates ft ON rt.feed_template_id = ft.id
        LEFT JOIN live_feed.feed_type ft2 ON ft.feed_type_id = ft2.id
        LEFT JOIN live_feed.feed_template_slots fts ON rt.feed_template_id = fts.feed_template_id
        WHERE rt.farm_id = ANY($1)
        AND rt.start_date <= $2
        AND rt.end_date >= $2
        GROUP BY rt.id, rt.tenant_id, rt.farm_id, rt.pond_id, rt.pond_name, rt.zone_id, rt.zone_name,
                 rt.mode_id, rt.mode, rt.level, rt.feed_template_id, rt.feed_rate, rt.esf, rt.feed_interval,
                 rt.start_date, rt.end_date, rt.created_at, rt.updated_at
    `;
    const result = await pool.query(sql, [farmIds, nextDayStr]);
    return result.rows;
}

async function getRoutineTemplateById(routineTemplateId, dateStr) {
    const sql = `
        SELECT rt.*,
               COALESCE(JSON_AGG(
                   JSON_BUILD_OBJECT(
                       'id', fts.id,
                       'feed_ratio', fts.feed_ratio,
                       'start_time', fts.start_time,
                       'end_time', fts.end_time
                   )
               ) FILTER (WHERE fts.id IS NOT NULL), '[]'::json) as feed_template_slots
        FROM live_feed.routine_template rt
        JOIN live_feed.feed_templates ft ON rt.feed_template_id = ft.id
        LEFT JOIN live_feed.feed_type ft2 ON ft.feed_type_id = ft2.id
        LEFT JOIN live_feed.feed_template_slots fts ON rt.feed_template_id = fts.feed_template_id
        WHERE rt.id = $1
        AND rt.start_date <= $2
        AND rt.end_date >= $2
        GROUP BY rt.id, rt.tenant_id, rt.farm_id, rt.pond_id, rt.pond_name, rt.zone_id, rt.zone_name,
                 rt.mode_id, rt.mode, rt.level, rt.feed_template_id, rt.feed_rate, rt.esf, rt.feed_interval,
                 rt.start_date, rt.end_date, rt.created_at, rt.updated_at
    `;
    const result = await pool.query(sql, [routineTemplateId, dateStr]);
    return result.rows[0] || null;
}

async function insertRoutineTemplateDaily(rt, nextDayStr) {
    const insertSql = `INSERT INTO live_feed.routine_template_daily (routine_template_id, tenant_id, farm_id, pond_id, pond_name, zone_id, zone_name, mode_id, mode, level, feed_template_id, feed_rate, esf, feed_interval, feed_type_id, feed_type, today_dispensed_feed, routine_date)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
    RETURNING id`;
    const result = await pool.query(insertSql, [rt.id, rt.tenant_id, rt.farm_id, rt.pond_id, rt.pond_name, rt.zone_id, rt.zone_name, rt.mode_id, rt.mode, rt.level, rt.feed_template_id, rt.feed_rate, rt.esf, rt.feed_interval, rt.feed_type_id, rt.feed_type, rt.today_dispensed_feed, nextDayStr]);
    const id = result.rows[0].id;

    if (rt.mode === 'hydrophone') {
        if (rt.controls != null) {
            await pool.query(`
                INSERT INTO live_feed.daily_hydrophone_controlls (routine_template_daily_id, increase_percentage, episode_duration, break_duration, initial_cycle_spin_duration, initial_cycle_interval_duration, cycle_threshold, calling_threshold, trend_decision_cycles, calling_spin_duration, calling_interval, control_algorithm, feed_rate_down_percentage, feed_rate_up_percentage, control_mode, calling_feed_rate_offset)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
            `, [id, rt.controls.increasePercentage, rt.controls.episodeDuration, rt.controls.breakDuration, rt.controls.initialCycleSpinDuration, rt.controls.initialCycleIntervalDuration, rt.controls.cycleThreshold, rt.controls.callingThreshold, rt.controls.trendDecisionCycles, rt.controls.callingSpinDuration, rt.controls.callingInterval, rt.controls.controlAlgorithm, rt.controls.feedRateDownPercentage, rt.controls.feedRateUpPercentage, rt.controls.controlMode, rt.controls.callingFeedRateOffset ?? 0]);
        } else {
            await pool.query(`
                INSERT INTO live_feed.daily_hydrophone_controlls (routine_template_daily_id, increase_percentage, episode_duration, break_duration, initial_cycle_spin_duration, initial_cycle_interval_duration, cycle_threshold, calling_threshold, trend_decision_cycles, calling_spin_duration, calling_interval, control_algorithm, feed_rate_down_percentage, feed_rate_up_percentage, control_mode, calling_feed_rate_offset)
                SELECT $1, increase_percentage, episode_duration, break_duration, initial_cycle_spin_duration, initial_cycle_interval_duration, cycle_threshold, calling_threshold, trend_decision_cycles, calling_spin_duration, calling_interval, control_algorithm, feed_rate_down_percentage, feed_rate_up_percentage, control_mode, calling_feed_rate_offset
                FROM live_feed.routine_hydrophone_controlls
                WHERE routine_template_id = $2
            `, [id, rt.id]);
        }
    }

    return id;
}

async function getFeedTemplateSlots(feedTemplateId) {
    const sql = `
        SELECT id, feed_ratio, start_time, end_time
        FROM live_feed.feed_template_slots
        WHERE feed_template_id = $1
    `;
    const result = await pool.query(sql, [feedTemplateId]);
    return result.rows;
}

async function getControlsByIdFromDB(routineTemplateDailyId) {
    try {
        const sql = `SELECT * FROM live_feed.daily_hydrophone_controlls WHERE routine_template_daily_id = $1`;
        const result = await pool.query(sql, [routineTemplateDailyId]);
        if (result.rows.length === 0) {
            return null;
        }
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
            callingFeedRateOffset: row.calling_feed_rate_offset
        };
    } catch (error) {
        console.log(error.message);
        throw error;
    }
}

async function insertFeederRunningModeBulk(rt, feeders, routineTemplateDailyId, nextDayStr) {
    if (feeders.length === 0) return;

    const placeholders = feeders.map((_, i) => {
        const base = i * 9;
        return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9})`;
    }).join(', ');

    const insertFeederModeSql = `
        INSERT INTO live_feed.feeder_running_mode
        (tenant_id, farm_id, pond_id, zone_id, feeder_location_id, routine_template_daily_id, mode_id, mode, date)
        VALUES ${placeholders}
        ON CONFLICT (feeder_location_id, date) DO UPDATE SET
            routine_template_daily_id = EXCLUDED.routine_template_daily_id,
            mode_id = EXCLUDED.mode_id,
            mode = EXCLUDED.mode,
            updated_at = CURRENT_TIMESTAMP
    `;

    const params = feeders.flatMap(feeder => [
        rt.tenant_id,
        rt.farm_id,
        rt.pond_id,
        feeder.zoneId || rt.zone_id,
        feeder.feederLocationId,
        routineTemplateDailyId,
        rt.mode_id,
        rt.mode,
        nextDayStr
    ]);

    await pool.query(insertFeederModeSql, params);
}

async function createDailyRoutineSlots(rt, routineTemplateDailyId, nextDayStr, feeders, resetTime) {
    if (!rt.feed_template_slots || rt.feed_template_slots.length === 0) {
        return;
    }

    const feederSlots = [];

    for (const slot of rt.feed_template_slots) {
        let totalFeed = 0;
        let feedRate = 0;
        let feedInterval = 0;
        let eachFeederTotalFeed = 0;
        let esf = rt.esf || 0;
        let feederCount = feeders.length;

        const totalDailyFeed = rt.today_dispensed_feed;
        if (rt.mode === 'schedule' && rt.esf) {
            totalFeed = totalDailyFeed * (slot.feed_ratio / 100);
            eachFeederTotalFeed = totalFeed / feederCount;
            let slotDispenseCount = Math.ceil(eachFeederTotalFeed / (rt.esf / 1000));
            const slotDurationMinutes = getSlotDuration(slot.start_time, slot.end_time, resetTime);
            feedInterval = Math.round((slotDurationMinutes * 60) / slotDispenseCount);
            feedRate = (3600 / feedInterval) * (rt.esf / 1000);
        } else if (rt.mode === 'schedule' && rt.feed_interval) {
            totalFeed = totalDailyFeed * (slot.feed_ratio / 100);
            eachFeederTotalFeed = totalFeed / feederCount;
            const slotDurationMinutes = getSlotDuration(slot.start_time, slot.end_time, resetTime);
            feedInterval = rt.feed_interval;
            let slotDispenseCount = Math.ceil((slotDurationMinutes * 60) / feedInterval);
            esf = Math.round((eachFeederTotalFeed / slotDispenseCount) * 1000);
            feedRate = (3600 / feedInterval) * (esf / 1000);
        } else {
            totalFeed = totalDailyFeed;
            eachFeederTotalFeed = totalFeed / feederCount;
            feedInterval = rt.feed_interval;
            feedRate = rt.feed_rate;
        }

        const insertSlotSql = `
            INSERT INTO live_feed.daily_routine_slots
            (tenant_id, farm_id, pond_id, zone_id, level, routine_template_daily_id, start_time, end_time, total_feed, feed_rate, esf, feed_interval, feed_ratio, date)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
            RETURNING id
        `;

        const slotResult = await pool.query(insertSlotSql, [
            rt.tenant_id,
            rt.farm_id,
            rt.pond_id,
            rt.zone_id,
            rt.level,
            routineTemplateDailyId,
            slot.start_time,
            slot.end_time,
            totalFeed,
            feedRate,
            esf,
            feedInterval,
            slot.feed_ratio,
            nextDayStr
        ]);

        const routineSlotId = slotResult.rows[0].id;

        for (const feeder of feeders) {
            feederSlots.push({
                tenant_id: rt.tenant_id,
                farm_id: rt.farm_id,
                pond_id: rt.pond_id,
                pond_name: rt.pond_name,
                zone_id: feeder.zoneId,
                feeder_location_id: feeder.feederLocationId,
                routine_slot_id: routineSlotId,
                total_feed: eachFeederTotalFeed,
                esf,
                feed_interval: feedInterval,
                start_time: slot.start_time,
                end_time: slot.end_time,
                feed_type_id: rt.feed_type_id,
                feed_rate: feedRate,
                date: nextDayStr
            });
        }
    }

    if (feederSlots.length > 0) {
        const placeholders = feederSlots.map((_, i) => `($${i * 15 + 1}, $${i * 15 + 2}, $${i * 15 + 3}, $${i * 15 + 4}, $${i * 15 + 5}, $${i * 15 + 6}, $${i * 15 + 7}, $${i * 15 + 8}, $${i * 15 + 9}, $${i * 15 + 10}, $${i * 15 + 11}, $${i * 15 + 12}, $${i * 15 + 13}, $${i * 15 + 14}, $${i * 15 + 15})`).join(', ');
        const sql = `INSERT INTO live_feed.daily_routine_feeder_slots (tenant_id, farm_id, pond_id, pond_name, zone_id, feeder_location_id, routine_slot_id, total_feed, esf, feed_interval, start_time, end_time, feed_type_id, feed_rate, date) VALUES ${placeholders}`;
        const params = feederSlots.flatMap(slot => [
            slot.tenant_id,
            slot.farm_id,
            slot.pond_id,
            slot.pond_name,
            slot.zone_id,
            slot.feeder_location_id,
            slot.routine_slot_id,
            slot.total_feed,
            slot.esf,
            slot.feed_interval,
            slot.start_time,
            slot.end_time,
            slot.feed_type_id,
            slot.feed_rate,
            slot.date
        ]);
        await pool.query(sql, params);
    }

    try {
        await insertFeederRunningModeBulk(rt, feeders, routineTemplateDailyId, nextDayStr);
    } catch (error) {
        console.log(`[Process Routines V2] - Error bulk inserting feeder_running_mode for routineTemplateDailyId ${routineTemplateDailyId}: ${error.message}`);
    }
}

async function getActiveFeeders(pondId, zoneId, level) {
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
}

async function getActiveHydrophones(pondId, zoneId, level) {
    const session = driver.session();
    try {
        let query = '';
        if (level === 'POND') {
            query = `
                MATCH (p:Pond {id: $pondId})-[:POND_CONTAINS]->(z:Zone)-[:ZONE_CONTAINS]->(hpl:HydrophoneLocation)-[:HAS]->(h:Hydrophone)
                RETURN hpl.id as hydrophoneLocationId, hpl.name as hydrophoneLocationName, z.id as zoneId, z.name as zoneName, h.deviceId as deviceId
            `;
        } else {
            query = `
                MATCH (z:Zone {id: $zoneId})-[:ZONE_CONTAINS]->(hpl:HydrophoneLocation)-[:HAS]->(h:Hydrophone)
                RETURN hpl.id as hydrophoneLocationId, hpl.name as hydrophoneLocationName, z.id as zoneId, z.name as zoneName, h.deviceId as deviceId
            `;
        }
        const params = level === 'POND' ? { pondId } : { zoneId };
        const result = await session.run(query, params);
        return result.records.map(record => ({
            hydrophoneLocationId: record.get('hydrophoneLocationId'),
            hydrophoneLocationName: record.get('hydrophoneLocationName'),
            zoneId: record.get('zoneId'),
            zoneName: record.get('zoneName'),
            deviceId: record.get('deviceId')
        }));
    } finally {
        await session.close();
    }
}

async function processDailyFeederRoutineV2(timezone) {
    try {
        const farms = await getFarmsByTimezone(timezone);
        const farmIds = farms.map(f => f.farmId);

        if (farmIds.length === 0) {
            console.log(`[Process Routines V2] - No farms found for timezone ${timezone}`);
            return;
        }

        const nowInTimezone = new Date(formatInTimeZone(new Date(), timezone, 'yyyy-MM-dd HH:mm:ss'));
        const nextDay = addDays(nowInTimezone, 1);
        const nextDayStr = format(nextDay, 'yyyy-MM-dd');


        const routineTemplates = await getRoutineTemplates(farmIds, nextDayStr);

        console.log(`[Process Routines V2] - Found ${routineTemplates.length} routine templates for next day ${nextDayStr} in timezone ${timezone}`);

        const farmResetTimeMap = new Map(farms.map(f => [f.farmId, f.resetTime]));

        for (const rt of routineTemplates) {
            const [routineTemplateDailyId, feeders] = await Promise.all([insertRoutineTemplateDaily(rt, nextDayStr), getActiveFeeders(rt.pond_id, rt.zone_id, rt.level)]);

            if (rt.mode == 'hydrophone') {
                const [hydrophoneControls, hydrophones] = await Promise.all([getControlsByIdFromDB(routineTemplateDailyId), getActiveHydrophones(rt.pond_id, rt.zone_id, rt.level)]);

                const hydrophoneLocationIds = hydrophones.map(h => h.hydrophoneLocationId);
                await updateHydrophoneLocationFeedingConfigV2(hydrophoneLocationIds, hydrophoneControls, rt.user_id, rt.user_name);
            }

            const resetTime = farmResetTimeMap.get(rt.farm_id) || 0;
            await createDailyRoutineSlots(rt, routineTemplateDailyId, nextDayStr, feeders, resetTime);

            await Promise.all([sendFeederDeviceLogs(routineTemplateDailyId, rt.user_id, rt.user_name), logRoutineTemplateDaily(routineTemplateDailyId, ROUTINE_lOG_TYPE.ROUTINE_CREATION, rt.user_id, rt.user_name)]);

            console.log(`[Process Routines V2] - Processed routine_template ${rt.id} for next day, found ${feeders.length} active feeders.`);
        }

        console.log(`[Process Routines V2] - Processed ${routineTemplates.length} routine templates for next day ${nextDayStr} in timezone ${timezone}`);
    } catch (error) {
        console.log(`[Process Routines V2] - Error in processDailyFeederRoutineV2 for timezone ${timezone}: ${error.message}`);
    }
}

async function processSpecificRoutineTemplateV2(routineTemplateId, dateStr) {
    const rt = await getRoutineTemplateById(routineTemplateId, dateStr);
    if (!rt) {
        console.log(`[Process Routines V2] - No routine template found for id ${routineTemplateId} on date ${dateStr}`);
        return;
    }

    const [routineTemplateDailyId, feeders] = await Promise.all([insertRoutineTemplateDaily(rt, dateStr), getActiveFeeders(rt.pond_id, rt.zone_id, rt.level)]);
    let hydrophoneDevices = [];
    const [hydrophoneControls, hydrophones] = await Promise.all([getControlsByIdFromDB(routineTemplateDailyId), getActiveHydrophones(rt.pond_id, rt.zone_id, rt.level)]);

    const hydrophoneLocationIds = hydrophones.map(h => h.hydrophoneLocationId);
    hydrophoneDevices = hydrophones.map(h => h.deviceId);
    if (rt.mode == 'hydrophone') {
        await updateHydrophoneLocationFeedingConfigV2(hydrophoneLocationIds, hydrophoneControls, rt.user_id, rt.user_name);
    }
    const resetTime = await getFarmResetTime(rt.farm_id);
    await createDailyRoutineSlots(rt, routineTemplateDailyId, dateStr, feeders, resetTime);

    console.log(`[Process Routines V2] - Processed specific routine_template ${rt.id} for date ${dateStr}, found ${feeders.length} active feeders.`);

    await Promise.all([sendFeederDeviceLogs(routineTemplateDailyId, rt.user_id, rt.user_name), logRoutineTemplateDaily(routineTemplateDailyId, ROUTINE_lOG_TYPE.ROUTINE_CREATION, rt.user_id, rt.user_name)]);

    const deviceIds = feeders.map(f => f.deviceId);
    if (deviceIds.length > 0 || hydrophoneDevices.length > 0) {
        await Promise.all([notifyUpdateConfig([...deviceIds], 'updateConfig', { deviceType: "Feeder", action: FEEDER_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION }), notifyUpdateConfig([...hydrophoneDevices], 'updateConfig', { deviceType: "Hydrophone", action: HYDROPHONE_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION })]);
    }
}

async function processRoutineTemplateObjectV2(rt, dateStr, logType = ROUTINE_lOG_TYPE.ROUTINE_TEMPLATE_UPDATED) {
    if (!rt) {
        console.log(`[Process Routines] - No routine template object provided`);
        return;
    }

    if (rt.feed_template_id) {
        rt.feed_template_slots = await getFeedTemplateSlots(rt.feed_template_id);
    } else {
        rt.feed_template_slots = [];
    }

    const [routineTemplateDailyId, feeders] = await Promise.all([insertRoutineTemplateDaily(rt, dateStr), getActiveFeeders(rt.pond_id, rt.zone_id, rt.level)]);
    let hydrophoneDevices = [];

    const [hydrophoneControls, hydrophones] = await Promise.all([getControlsByIdFromDB(routineTemplateDailyId), getActiveHydrophones(rt.pond_id, rt.zone_id, rt.level)]);

    const hydrophoneLocationIds = hydrophones.map(h => h.hydrophoneLocationId);
    hydrophoneDevices = hydrophones.map(h => h.deviceId);
    if (rt.mode == 'hydrophone') {
        await updateHydrophoneLocationFeedingConfigV2(hydrophoneLocationIds, hydrophoneControls, rt.user_id, rt.user_name);
    }
    const resetTime = await getFarmResetTime(rt.farm_id);
    await createDailyRoutineSlots(rt, routineTemplateDailyId, dateStr, feeders, resetTime);

    console.log(`[Process Routines] - Processed routine template object for date ${dateStr}, found ${feeders.length} active feeders.`);

    // Fetch feeder details and send device logs
    await Promise.all([sendFeederDeviceLogs(routineTemplateDailyId, rt.user_id, rt.user_name, FEEDER_LOG_ACTION_TYPE.ROUTINE_TEMPLATE_UPDATE), logRoutineTemplateDaily(routineTemplateDailyId, logType, rt.user_id, rt.user_name)]);

    const deviceIds = feeders.map(f => f.deviceId);
    if (deviceIds.length > 0 || hydrophoneDevices.length > 0) {
        await Promise.all([notifyUpdateConfig([...deviceIds], 'updateConfig', { deviceType: "Feeder", action: FEEDER_LOG_ACTION_TYPE.RPC_UPDATE_ROUTINE }), notifyUpdateConfig([...hydrophoneDevices], 'updateConfig', { deviceType: "Hydrophone", action: HYDROPHONE_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION })]);
    }

    return routineTemplateDailyId;
}

export { processDailyFeederRoutineV2, processSpecificRoutineTemplateV2, processRoutineTemplateObjectV2};

// (async () => {
//     try {
//         await processDailyFeederRoutineV2('Asia/Kolkata');
//         console.log('Script execution completed successfully');
//         process.exit(0);
//     } catch (error) {
//         console.error('Script execution failed:', error);
//         process.exit(1);
//     }
// })();
