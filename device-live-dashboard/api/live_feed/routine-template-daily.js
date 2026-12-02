import express from 'express';
import { logger } from '../../interfaces/logger.js';
import { getRoutineTemplateDailyFromDB, getRoutineTemplateDailyByPondZoneDateFromDB, getRoutineLogsFromDB, deleteRoutineTemplateDailyFromDB, deleteAllRoutineTemplateDailyFromDB, softDeleteRoutineTemplateDailyFromDB, insertRoutineTemplateDaily, createSwitchedModeSingleSlotToDB, createSwitchedModeMultipleSlotsToDB, updateScheduleSlotInDB, updateDailyRoutineTemplateInDB, getTodayDispensedFeed, getActiveFeeders, getActiveHydrophonesWithConfig, getAggregateFeederReadingsModewiseFromDB, getDispensedFeedByDateFromDB, getDispensedFeedWithSessionsByDateFromDB, splitToZoneInDB, hasActiveRoutineTemplateDailyFromDB } from '../../interfaces/db/live_feed/routine-template-daily.js';
import { deleteRoutineTemplateDatesToDB } from '../../interfaces/db/live_feed/routine-template.js';
import { getPondWithZonesAndFeedersFromDBByZone } from '../../interfaces/db/feeder-sensor.js';
import { isTimeOverlapping } from '../../utils.js';
import { authenticateUser, logUserActivity } from '../auth-platform.js';
import { formatInTimeZone } from 'date-fns-tz';
import { subDays, format } from 'date-fns';
import { notifyUpdateConfig } from '../../interfaces/rpc.js';
import { processRoutineTemplateObject, getFarmResetTime, sendFeederDeviceLogs } from '../../workers/cron/process_dialy_routine_templates.js';
import { processRoutineTemplateObjectV2 } from '../../workers/cron/process_dialy_routine_templates_v2.js';
import { convertTZ, diffHydrophoneControls } from '../../utils.js';
import { HYDROPHONE_LOG_ACTION_TYPE, FEEDER_LOG_ACTION_TYPE, ROUTINE_lOG_TYPE } from '../../enum.js'
import { logRoutineTemplateDaily } from '../../interfaces/db/live_feed/routine-logs.js';
const { Router } = express;
export const routineTemplateDailyApiRouter = Router();

const getRoutineTemplateDaily = async (request, response) => {
    try {
        const { id } = request.params;
        if (!id) {
            return response.status(400).send({ success: false, message: 'id is required' });
        }

        const result = await getRoutineTemplateDailyFromDB(id);
        if (!result) {
            return response.status(404).send({ success: false, message: 'Routine template daily not found' });
        }

        response.status(200).send({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error' });
    }
};

const deleteRoutineTemplateDaily = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id) {
            return response.status(400).send({ success: false, message: 'id is required' });
        }

        const result = await deleteRoutineTemplateDailyFromDB(id);
        if (!result) {
            return response.status(404).send({ success: false, message: 'Routine template daily not found' });
        }

        response.status(200).send({
            success: true,
            message: 'Routine template daily and related data deleted successfully',
            deleted: true,
            routineDaily: result
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: "Internal server error" });
    }
};

const deleteAllRoutineTemplateDaily = async (request, response) => {
    try {
        const { deletedCount, deletedRecords } = await deleteAllRoutineTemplateDailyFromDB();

        response.status(200).send({
            success: true,
            message: `All routine template daily and related data deleted successfully. Deleted ${deletedCount} records.`,
            deleted: true,
            deletedCount,
            routinesDaily: deletedRecords
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: "Internal server error" });
    }
};

const softDeleteRoutineTemplateDaily = async (request, response) => {
    try {
        const { id } = request.params;
        if (!id) {
            return response.status(400).send({ success: false, message: 'id is required' });
        }

        const userId = request.user?.userId || null;
        const userName = request.user?.userName || null;

        const rtd = await softDeleteRoutineTemplateDailyFromDB(id);
        if (!rtd) {
            return response.status(404).send({ success: false, message: 'Routine template daily not found' });
        }

        // Drop only this day from the routine_template: trims/splits a multi-day plan, deletes a single-day one
        if (rtd.routineTemplateId) {
            await deleteRoutineTemplateDatesToDB(rtd.routineTemplateId, [rtd.routineDate]);
        }

        response.status(200).send({
            success: true,
            message: 'Routine template daily soft deleted successfully',
            id: rtd.id
        });

        setImmediate(async () => {
            try {
                const [feeders, hydrophones] = await Promise.all([
                    getActiveFeeders(rtd.pondId, rtd.zoneId, rtd.level),
                    getActiveHydrophonesWithConfig(rtd.pondId, rtd.zoneId, rtd.level)
                ]);

                await Promise.all([
                    sendFeederDeviceLogs(id, userId, userName, FEEDER_LOG_ACTION_TYPE.ROUTINE_DELETED),
                    logRoutineTemplateDaily(id, ROUTINE_lOG_TYPE.ROUTINE_DELETED, userId, userName)
                ]);

                const feederDeviceIds = feeders.map(f => f.deviceId);
                if (feederDeviceIds.length > 0) {
                    await notifyUpdateConfig(feederDeviceIds, 'updateConfig', { deviceType: "Feeder", action: FEEDER_LOG_ACTION_TYPE.RPC_UPDATE_ROUTINE });
                }

                const hydrophoneDeviceIds = hydrophones.map(h => h.deviceId);
                if (hydrophoneDeviceIds.length > 0) {
                    await notifyUpdateConfig(hydrophoneDeviceIds, 'updateConfig', { deviceType: "Hydrophone", action: HYDROPHONE_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION });
                }
            } catch (error) {
                logger.error('Error in async processing while soft deleting routine: ' + error.message);
            }
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error' });
    }
};

const switchMode = async (request, response) => {
    try {
        const { tz } = request.headers;
        const { tenantId, farmId, pondId, pondName, zoneId, zoneName, modeId, mode, level, todayDispensedFeed, feedRate, esf, feedInterval, feedTypeId, feedType, slot } = request.body;
        if (!tenantId || !farmId || !pondId || !modeId || !mode || !todayDispensedFeed || !level || !slot) {
            return response.status(400).send('tenantId, farmId, pondId, modeId, mode, todayDispensedFeed, level, slot are required');
        }

        
        const userId = request.user?.userId || null;
        const userName = request.user?.userName || null;


        const resetTime = await getFarmResetTime(farmId);



        // Get current date in the specified timezone, adjusted for farm reset time
        const nowInTimezone = tz ? convertTZ(new Date(), tz) : new Date();
        const currentMinutes = nowInTimezone.getHours() * 60 + nowInTimezone.getMinutes();
        const effectiveDate = currentMinutes < resetTime ? subDays(nowInTimezone, 1) : nowInTimezone;
        const currentDateStr = format(effectiveDate, 'yyyy-MM-dd');

        // Create routine template daily object
        const rt = {
            routineTemplateId: null, // No associated template for switched mode
            tenantId,
            farmId,
            pondId,
            pondName,
            zoneId,
            zoneName,
            modeId,
            mode,
            level,
            feedTemplateId: null, // Can be added later if needed
            feedRate,
            esf,
            feedInterval,
            feedTypeId,
            feedType,
            todayDispensedFeed
        };

        // Create the routine_template_daily entry
        const [routineTemplateDailyId, feeders] = await Promise.all([insertRoutineTemplateDaily(rt, currentDateStr), getActiveFeeders(pondId, zoneId, level)]);

        response.status(201).send({
            success: true,
            message: 'Routine template daily created successfully for switched mode',
            routineTemplateDailyId,
            routineDate: currentDateStr
        });

        setImmediate(async () => {
            try {
                const slot = request.body.slot;
                if (!slot || !slot.startTime || !slot.endTime) {
                    logger.error('Invalid slot data provided for switch mode');
                    return;
                }

                const { hydrophoneDevices } = await createSwitchedModeSingleSlotToDB(rt, routineTemplateDailyId, slot, feeders, currentDateStr, userId, userName);

                logger.info(`Successfully created single slot for switched mode routine ${routineTemplateDailyId}`);

                await Promise.all([sendFeederDeviceLogs(routineTemplateDailyId, userId, userName, FEEDER_LOG_ACTION_TYPE.MODE_SWITCH), logRoutineTemplateDaily(routineTemplateDailyId, ROUTINE_lOG_TYPE.MODE_SWITCH, userId, userName,)]);

                // Notify update config for all feeder devices
                const deviceIds = feeders.map(f => f.deviceId);
                if (deviceIds.length > 0) {
                    await notifyUpdateConfig(deviceIds, 'updateConfig', { deviceType: "Feeder", action: FEEDER_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION });
                }

                // Notify update config for all hydrophone devices
                if (hydrophoneDevices && hydrophoneDevices.length > 0) {
                    await notifyUpdateConfig(hydrophoneDevices, 'updateConfig', { deviceType: "Hydrophone", action: HYDROPHONE_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION });
                }
            } catch (error) {
                logger.error('Error in async processing while mode switch: ' + error.message);
            }
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: "Internal server error" });
    }
};

const switchModeWithSlots = async (request, response) => {
    try {
        const { tz } = request.headers;
        const { tenantId, farmId, pondId, pondName, zoneId, zoneName, modeId, mode, level, todayDispensedFeed, feedRate, esf, feedInterval, feedTypeId, feedType, slots } = request.body;
        if (!tenantId || !farmId || !pondId || !modeId || !mode || !todayDispensedFeed || !level || !Array.isArray(slots) || slots.length === 0) {
            return response.status(400).send('tenantId, farmId, pondId, modeId, mode, todayDispensedFeed, level, slots (array) are required');
        }

        for (const slot of slots) {
            if (!slot.startTime || !slot.endTime) {
                return response.status(400).send('Each slot must have startTime and endTime');
            }
        }

        const userId = request.user?.userId || null;
        const userName = request.user?.userName || null;

        const resetTime = await getFarmResetTime(farmId);

        const nowInTimezone = tz ? convertTZ(new Date(), tz) : new Date();
        const currentMinutes = nowInTimezone.getHours() * 60 + nowInTimezone.getMinutes();
        const effectiveDate = currentMinutes < resetTime ? subDays(nowInTimezone, 1) : nowInTimezone;
        const currentDateStr = format(effectiveDate, 'yyyy-MM-dd');

        const rt = {
            routineTemplateId: null,
            tenantId,
            farmId,
            pondId,
            pondName,
            zoneId,
            zoneName,
            modeId,
            mode,
            level,
            feedTemplateId: null,
            feedRate,
            esf,
            feedInterval,
            feedTypeId,
            feedType,
            todayDispensedFeed
        };

        const [routineTemplateDailyId, feeders] = await Promise.all([insertRoutineTemplateDaily(rt, currentDateStr), getActiveFeeders(pondId, zoneId, level)]);

        response.status(201).send({
            success: true,
            message: 'Routine template daily created successfully for switched mode',
            routineTemplateDailyId,
            routineDate: currentDateStr
        });

        setImmediate(async () => {
            try {
                const { hydrophoneDevices } = await createSwitchedModeMultipleSlotsToDB(rt, routineTemplateDailyId, slots, feeders, currentDateStr, userId, userName);

                logger.info(`Successfully created ${slots.length} slots for switched mode routine ${routineTemplateDailyId}`);

                await Promise.all([sendFeederDeviceLogs(routineTemplateDailyId, userId, userName, FEEDER_LOG_ACTION_TYPE.MODE_SWITCH), logRoutineTemplateDaily(routineTemplateDailyId, ROUTINE_lOG_TYPE.MODE_SWITCH, userId, userName)]);

                const deviceIds = feeders.map(f => f.deviceId);
                if (deviceIds.length > 0) {
                    await notifyUpdateConfig(deviceIds, 'updateConfig', { deviceType: "Feeder", action: FEEDER_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION });
                }

                if (hydrophoneDevices && hydrophoneDevices.length > 0) {
                    await notifyUpdateConfig(hydrophoneDevices, 'updateConfig', { deviceType: "Hydrophone", action: HYDROPHONE_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION });
                }
            } catch (error) {
                logger.error('Error in async processing while mode switch with slots: ' + error.message);
            }
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: "Internal server error" });
    }
};

const updateDailyRoutineTemplate = async (request, response) => {
    try {
        const { id, feedRate, esf, feedInterval, todayDispensedFeed, slots, farmId, pondId, zoneId, level, controls, feedTypeId, feedType } = request.body;
        if (!id || !todayDispensedFeed || !Array.isArray(slots) || slots.length === 0 || !farmId || !pondId || !level) {
            return response.status(400).send({ success: false, message: 'id, todayDispensedFeed, slots (array), farmId, pondId, zoneId, level are required' });
        }

        
        const userId = request.user?.userId || null;
        const userName = request.user?.userName || null;

        // Validate each slot has slotId
        for (const slot of slots) {
            if (!slot.slotId || slot.startTime === undefined || slot.endTime === undefined || slot.isActive === undefined) {
                return response.status(400).send({ success: false, message: 'Each slot must have slotId, startTime, endTime, isActive' });
            }
        }

        let hydrophoneControlsVersionChange = false;
        let rtdSnapshot = null;
        if (controls && Object.keys(controls).length > 0) {
            const existing = await getRoutineTemplateDailyFromDB(id);
            if (existing && existing.mode === 'hydrophone' && existing.controls) {
                const { hasChanges, changes } = diffHydrophoneControls(controls, existing.controls);
                if (hasChanges) {
                    hydrophoneControlsVersionChange = true;
                    rtdSnapshot = existing;
                    logger.info(`Hydrophone controls changed for routineTemplateDailyId ${id}: ${JSON.stringify(changes)}`);
                }
            }
        }

        const updates = { feedRate, esf, feedInterval, todayDispensedFeed, controls, hydrophoneControlsVersionChange, rtdSnapshot, feedTypeId, feedType };
        const result = await updateDailyRoutineTemplateInDB(id, updates, slots, pondId, zoneId, level, farmId, userId, userName);

        const hydrophoneDevices = result.hydrophoneDevices || [];

        response.status(200).send({
            success: true,
            message: 'Daily routine template updated successfully',
            routineTemplateDailyId: result.routineTemplateDailyId
        });

        setImmediate(async () => {
            try {

                await Promise.all([sendFeederDeviceLogs(result.routineTemplateDailyId, userId, userName, FEEDER_LOG_ACTION_TYPE.ROUTINE_UPDATED), logRoutineTemplateDaily(result.routineTemplateDailyId, ROUTINE_lOG_TYPE.ROUTINE_UPDATED, userId, userName,)]);
                // Get deviceIds from feeders
                const deviceIds = (result.feeders || []).map(f => f.deviceId);
                if (deviceIds.length > 0) {
                    await notifyUpdateConfig(deviceIds, 'updateConfig', { deviceType: "Feeder", action: FEEDER_LOG_ACTION_TYPE.RPC_UPDATE_ROUTINE });
                }

                // Notify update config for hydrophone devices
                if (hydrophoneDevices.length > 0) {
                    await notifyUpdateConfig(hydrophoneDevices, 'updateConfig', { deviceType: "Hydrophone", action: HYDROPHONE_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION });
                }
            } catch (error) {
                logger.error('Error in async notification: ' + error.message);
            }
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error : ' + error.message });
    }
};

const updateScheduleSlot = async (request, response) => {
    try {
        const { slotId, startTime, endTime, isActive, totalFeed, esf, feedRate, feedInterval, feedTypeId, feedType } = request.body;
        if (!slotId || startTime === undefined || endTime === undefined || isActive === undefined || totalFeed === undefined || esf === undefined || feedRate == undefined || feedInterval == undefined) {
            return response.status(400).send({ success: false, message: 'slotId, startTime, endTime, isActive, totalFeed, esf, feedRate, feedInterval are required' });
        }

        const userId = request.user?.userId || null;
        const userName = request.user?.userName || null;

        const result = await updateScheduleSlotInDB(slotId, { startTime, endTime, isActive, totalFeed, esf, feedRate, feedInterval, feedTypeId, feedType });

        response.status(200).send({
            success: true,
            message: 'Schedule slot updated successfully',
        });

        // Notify update config asynchronously
        setImmediate(async () => {
            try {

                await Promise.all([sendFeederDeviceLogs(result.routineTemplateDailyId, userId, userName, FEEDER_LOG_ACTION_TYPE.SCHEDULE_SLOTS_UPDATED), logRoutineTemplateDaily(result.routineTemplateDailyId, ROUTINE_lOG_TYPE.SCHEDULE_SLOTS_UPDATED, userId, userName,)]);
                // Get deviceIds from feeders
                const deviceIds = (result.feeders || []).map(f => f.deviceId);
                if (deviceIds.length > 0) {
                    // TODO
                    await notifyUpdateConfig(deviceIds, 'updateConfig', { deviceType: "Feeder", action: FEEDER_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION });
                }
            } catch (error) {
                logger.error('Error in async notification: ' + error.message);
            }
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error : ' + error.message });
    }
};

const todayDispensedFeed = async (request, response) => {
    try {
        const { pondId, zoneId, level, timezone = 'Asia/Kolkata' } = request.query;
        if (!pondId || !level) {
            return response.status(400).send({ success: false, message: 'pondId, level are required' });
        }
        const result = await getTodayDispensedFeed(pondId, zoneId, level, timezone);
        return response.status(200).send({ success: true, message: 'Today dispensed feed retrieved successfully', result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error : ' + error.message });
    }
};

// API to get aggregate feeder readings modewise by routineTemplateDailyId
const getRoutineDispensedFeed = async (request, response) => {
    try {
        const { routineTemplateDailyId } = request.query;

        if (!routineTemplateDailyId) {
            return response.status(400).send({ error: 'Missing required field routineTemplateDailyId' });
        }

        const result = await getAggregateFeederReadingsModewiseFromDB(routineTemplateDailyId);
        response.status(200).send({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, error: 'Internal server error' });
    }
};

// API to get dispensed feed by date
const getDispensedFeedByDate = async (request, response) => {
    try {
        const { tz } = request.headers;
        const { farmId } = request.query;

        if (!farmId) {
            return response.status(400).send({ error: 'Missing required field farmId' });
        }

        let date = tz ? convertTZ(new Date(), tz) : new Date();
        const currentMinutes = date.getHours() * 60 + date.getMinutes();
        const farmResetTime = await getFarmResetTime(farmId);
        if (currentMinutes < farmResetTime) {
            date.setDate(date.getDate() - 1);
        }
        let dateStr = format(date, "yyyy-MM-dd");

        const result = await getDispensedFeedByDateFromDB(farmId, dateStr);
        response.status(200).send({ success: true, data: result });
    } catch (error) {
        console.log(error.message);
        response.status(500).send({ success: false, error: error.message });
    }
};

const processRoutineObject = async (request, response) => {
    try {
        const { tz } = request.headers;
        const { tenantId, farmId, pondId, pondName, zoneId, zoneName, modeId, mode, level, feedTemplateId, todayDispensedFeed, feedRate, esf, feedInterval, feedTypeId, feedType } = request.body;
        if (!tenantId || !farmId || !pondId || !modeId || !mode) {
            return response.status(400).send({ success: false, message: 'tenantId, farmId, pondId, modeId, mode are required' });
        }

        const resetTime = await getFarmResetTime(farmId);

        const nowInTimezone = tz ? convertTZ(new Date(), tz) : new Date();
        const currentMinutes = nowInTimezone.getHours() * 60 + nowInTimezone.getMinutes();
        const effectiveDate = currentMinutes < resetTime ? subDays(nowInTimezone, 1) : nowInTimezone;
        const currentDateStr = format(effectiveDate, 'yyyy-MM-dd');

        const userId = request.user?.userId || null;
        const userName = request.user?.userName || null;

        const rt = {
            tenant_id: tenantId,
            farm_id: farmId,
            pond_id: pondId,
            pond_name: pondName,
            zone_id: zoneId,
            zone_name: zoneName,
            mode_id: modeId,
            mode,
            level,
            feed_template_id: feedTemplateId,
            today_dispensed_feed: todayDispensedFeed,
            feed_rate: feedRate,
            esf,
            feed_interval: feedInterval,
            feed_type_id: feedTypeId,
            feed_type: feedType,
            user_id: userId,
            user_name: userName
        };

        // No active daily routine for this pond/zone → this is a creation, not an update
        const hasActiveDaily = await hasActiveRoutineTemplateDailyFromDB(pondId, zoneId, level, currentDateStr);
        const logType = hasActiveDaily ? ROUTINE_lOG_TYPE.ROUTINE_TEMPLATE_UPDATED : ROUTINE_lOG_TYPE.ROUTINE_CREATION;

        const routineTemplateDailyId = await processRoutineTemplateObject(rt, currentDateStr, logType);
        response.status(201).send({ success: true, message: 'Routine template processed successfully', routineTemplateDailyId, routineDate: currentDateStr });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error' });
    }
};

const processRoutineObjectV2 = async (request, response) => {
    try {
        const { tz } = request.headers;
        const { tenantId, farmId, pondId, pondName, zoneId, zoneName, modeId, mode, level, feedTemplateId, todayDispensedFeed, feedRate, esf, feedInterval, feedTypeId, feedType, controls } = request.body;
        if (!tenantId || !farmId || !pondId || !modeId || !mode) {
            return response.status(400).send({ success: false, message: 'tenantId, farmId, pondId, modeId, mode are required' });
        }

        const resetTime = await getFarmResetTime(farmId);

        const nowInTimezone = tz ? convertTZ(new Date(), tz) : new Date();
        const currentMinutes = nowInTimezone.getHours() * 60 + nowInTimezone.getMinutes();
        const effectiveDate = currentMinutes < resetTime ? subDays(nowInTimezone, 1) : nowInTimezone;
        const currentDateStr = format(effectiveDate, 'yyyy-MM-dd');

        const userId = request.user?.userId || null;
        const userName = request.user?.userName || null;

        const rt = {
            tenant_id: tenantId,
            farm_id: farmId,
            pond_id: pondId,
            pond_name: pondName,
            zone_id: zoneId,
            zone_name: zoneName,
            mode_id: modeId,
            mode,
            level,
            feed_template_id: feedTemplateId,
            today_dispensed_feed: todayDispensedFeed,
            feed_rate: feedRate,
            esf,
            feed_interval: feedInterval,
            feed_type_id: feedTypeId,
            feed_type: feedType,
            user_id: userId,
            user_name: userName,
            controls: controls
        };

        // No active daily routine for this pond/zone → this is a creation, not an update
        const hasActiveDaily = await hasActiveRoutineTemplateDailyFromDB(pondId, zoneId, level, currentDateStr);
        const logType = hasActiveDaily ? ROUTINE_lOG_TYPE.ROUTINE_TEMPLATE_UPDATED : ROUTINE_lOG_TYPE.ROUTINE_CREATION;

        const routineTemplateDailyId = await processRoutineTemplateObjectV2(rt, currentDateStr, logType);
        response.status(201).send({ success: true, message: 'Routine template processed successfully', routineTemplateDailyId, routineDate: currentDateStr });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error' });
    }
};

const splitToZone = async (request, response) => {
    try {
        const { id } = request.params;
        if (!id) {
            return response.status(400).send({ success: false, message: 'routine_template_daily_id is required' });
        }

        const userId = request.user?.userId || null;
        const userName = request.user?.userName || null;

        const result = await splitToZoneInDB(parseInt(id));
        response.status(201).send({
            success: true,
            message: 'Routine template daily split to zones successfully',
            zones: result.zones
        });

        setImmediate(async () => {
            try {
                const zones = result.zones || [];
                const feederDeviceIds = result.feederDeviceIds || [];
                const hydrophoneDeviceIds = result.hydrophoneDeviceIds || [];

                await Promise.all(zones.map(zone => Promise.all([
                    sendFeederDeviceLogs(zone.routineTemplateDailyId, userId, userName, FEEDER_LOG_ACTION_TYPE.ZONE_SPLIT),
                    logRoutineTemplateDaily(zone.routineTemplateDailyId, ROUTINE_lOG_TYPE.ZONE_SPLIT, userId, userName)
                ])));

                if (feederDeviceIds.length > 0) {
                    await notifyUpdateConfig(feederDeviceIds, 'updateConfig', { deviceType: "Feeder", action: FEEDER_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION });
                }
                if (hydrophoneDeviceIds.length > 0) {
                    await notifyUpdateConfig(hydrophoneDeviceIds, 'updateConfig', { deviceType: "Hydrophone", action: HYDROPHONE_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION });
                }
            } catch (error) {
                logger.error('Error in async notification after splitToZone: ' + error.message);
            }
        });
    } catch (error) {
        logger.error(error.message);
        if (error.message === 'Routine template daily not found') {
            return response.status(404).send({ success: false, message: error.message });
        }
        if (error.message === 'Only pond-level routine template daily can be split to zones' || error.message === 'No zones found for this pond') {
            return response.status(400).send({ success: false, message: error.message });
        }
        response.status(500).send({ success: false, message: 'Internal server error' });
    }
};

const getRoutineTemplateDailyByPondZoneDate = async (request, response) => {
    try {
        const { pondId, zoneId, date } = request.query;
        if (!pondId || !date) {
            return response.status(400).send({ success: false, message: 'pondId and date are required' });
        }

        const result = await getRoutineTemplateDailyByPondZoneDateFromDB(pondId, zoneId, date);
        response.status(200).send({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error' });
    }
};

const getRoutineLogs = async (request, response) => {
    try {
        const { pondId, zoneId, date } = request.query;
        if (!pondId || !date) {
            return response.status(400).send({ success: false, message: 'pondId and date are required' });
        }

        const result = await getRoutineLogsFromDB(pondId, zoneId, date);
        response.status(200).send({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error' });
    }
};

const getDispensedFeedByDateV2 = async (request, response) => {
    try {
        const { tz } = request.headers;
        const { farmId } = request.query;

        if (!farmId) {
            return response.status(400).send({ error: 'Missing required field farmId' });
        }

        let date = tz ? convertTZ(new Date(), tz) : new Date();
        const currentMinutes = date.getHours() * 60 + date.getMinutes();
        const farmResetTime = await getFarmResetTime(farmId);
        if (currentMinutes < farmResetTime) {
            date.setDate(date.getDate() - 1);
        }
        const dateStr = format(date, "yyyy-MM-dd");

        const [zoneRows, pondStructureResult] = await Promise.all([
            getDispensedFeedWithSessionsByDateFromDB(farmId, dateStr),
            getPondWithZonesAndFeedersFromDBByZone(farmId)
        ]);

        // Build feeder -> isPrimary map from Neo4j
        const feederPrimaryMap = {};
        pondStructureResult.forEach(record => {
            const pond = record.get(0);
            pond.zones.forEach(zone => {
                zone.feederLocations.forEach(feeder => {
                    feederPrimaryMap[feeder.id] = feeder.isPrimary;
                });
            });
        });

        // Build feedByModes per zone using primary feeder timelines
        const data = zoneRows.map(row => {
            const sessions = row.feederSessions || [];

            const primaryRows = sessions
                .filter(s => feederPrimaryMap[s.feederLocationId])
                .sort((a, b) => new Date(a.modeStartTime) - new Date(b.modeStartTime));

            const feedByModes = primaryRows.map(primary => {
                let totalFeed = 0;
                sessions.forEach(s => {
                    if (s.mode === primary.mode && isTimeOverlapping(primary, s)) {
                        totalFeed += parseFloat(s.dispensedFeed) || 0;
                    }
                });
                return {
                    mode: primary.mode,
                    startTime: primary.modeStartTime,
                    endTime: primary.modeEndTime,
                    dispensedFeed: parseFloat(totalFeed.toFixed(2))
                };
            });

            return {
                zoneId: row.zoneId,
                pondId: row.pondId,
                todayDispensedFeed: row.todayDispensedFeed,
                dispensedFeed: row.dispensedFeed,
                modewise: row.modewise,
                feedByModes
            };
        });

        response.status(200).send({ success: true, data });
    } catch (error) {
        console.log(error.message);
        response.status(500).send({ success: false, error: error.message });
    }
};

routineTemplateDailyApiRouter.get('/getDispensedFeedByDate', getDispensedFeedByDate);
routineTemplateDailyApiRouter.get('/getDispensedFeedByDate/v2', getDispensedFeedByDateV2);
routineTemplateDailyApiRouter.get('/getByPondZoneDate', getRoutineTemplateDailyByPondZoneDate);
routineTemplateDailyApiRouter.get('/getRoutineLogs', getRoutineLogs);
routineTemplateDailyApiRouter.get('/todayDispensedFeed', todayDispensedFeed);
routineTemplateDailyApiRouter.get('/getRoutineDispensedFeed', getRoutineDispensedFeed);
routineTemplateDailyApiRouter.get('/:id', getRoutineTemplateDaily);
routineTemplateDailyApiRouter.delete('/all', authenticateUser, logUserActivity, deleteAllRoutineTemplateDaily);
routineTemplateDailyApiRouter.delete('/:id/soft-delete', authenticateUser, logUserActivity, softDeleteRoutineTemplateDaily);
routineTemplateDailyApiRouter.delete('/:id', authenticateUser, logUserActivity, deleteRoutineTemplateDaily);
routineTemplateDailyApiRouter.post('/processRoutineChange', authenticateUser, logUserActivity, processRoutineObject);
routineTemplateDailyApiRouter.post('/processRoutineChange/v2', authenticateUser, logUserActivity, processRoutineObjectV2);
routineTemplateDailyApiRouter.post('/switchMode', authenticateUser, logUserActivity, switchMode);
routineTemplateDailyApiRouter.post('/switchModeWithSlots', authenticateUser, logUserActivity, switchModeWithSlots);
routineTemplateDailyApiRouter.post('/splitToZone/:id', authenticateUser, logUserActivity, splitToZone);
routineTemplateDailyApiRouter.put('/updateDailyRoutineTemplate', authenticateUser, logUserActivity, updateDailyRoutineTemplate);
routineTemplateDailyApiRouter.put('/updateScheduleSlot', authenticateUser, logUserActivity, updateScheduleSlot);
