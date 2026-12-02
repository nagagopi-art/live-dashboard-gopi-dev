import express from 'express';
import { logger } from '../../interfaces/logger.js';
import {
    getRoutineTemplateDailyFromDB,
    getRoutineTemplateDailyByPondZoneDateFromDB,
    getRoutineTemplateDailyByDateRangeFromDB,
    getFeedTemplatesByPondDateFromDB,
    getRoutineLogsFromDB,
    deleteRoutineTemplateDailyFromDB,
    softDeleteRoutineTemplateDailyFromDB,
    insertRoutineTemplateDaily,
    createSwitchedModeSingleSlotToDB,
    createSwitchedModeMultipleSlotsToDB,
    updateScheduleSlotInDB,
    updateScheduleSlotsInDB,
    updateScheduleSlotsV2InDB,
    updateDailyRoutineTemplateInDB,
    updateDailyRoutineTemplateV2InDB,
    getTodayDispensedFeed,
    getActiveFeeders,
    getActiveHydrophonesWithConfig,
    getAggregateFeederReadingsModewiseFromDB,
    getDispensedFeedByDateFromDB,
    getDispensedFeedWithSessionsByDateFromDB,
    splitToZoneInDB,
    setFeederConfigToZoneInDB,
    getFarmResetTimeAndTimezoneByZoneFromDB,
    setHydrophoneControlsToZoneInDB,
    hasActiveRoutineTemplateDailyFromDB
} from '../../interfaces/db/live_feed/routine-template-daily-v2.js';
import { upsertZoneFeedingStatusInDB } from '../../interfaces/db/live_feed/feeder-running-mode-v2.js';
import { getPondWithZonesAndFeedersFromDBByZone } from '../../interfaces/db/feeder-sensor.js';
import { isTimeOverlapping } from '../../utils.js';
import { authenticateUser, logUserActivity } from '../auth-platform.js';
import { subDays, format } from 'date-fns';
import { notifyUpdateConfig } from '../../interfaces/rpc.js';
import { processRoutineTemplateObject, getFarmResetTime, sendFeederDeviceLogs } from '../../workers/cron/process_dialy_routine_templates.js';
import { processRoutineTemplateObjectV2 } from '../../workers/cron/process_dialy_routine_templates_v2.js';
import { convertTZ, diffHydrophoneControls } from '../../utils.js';
import { HYDROPHONE_LOG_ACTION_TYPE, FEEDER_LOG_ACTION_TYPE, ROUTINE_lOG_TYPE } from '../../enum.js';
import { logRoutineTemplateDaily } from '../../interfaces/db/live_feed/routine-logs.js';
import { getRoutineTemplateByPondZoneLevelDateFromDB, createRoutineTemplateWithControlsToDB, deleteRoutineTemplateDatesToDB } from '../../interfaces/db/live_feed/routine-template-v2.js';

const { Router } = express;
export const routineTemplateDailyV2ApiRouter = Router();

// ── GET /:id ──────────────────────────────────────────────────────────────────

const getRoutineTemplateDaily = async (request, response) => {
    try {
        const { id } = request.params;
        if (!id) return response.status(400).send({ success: false, message: 'id is required' });

        const result = await getRoutineTemplateDailyFromDB(id);
        if (!result) return response.status(404).send({ success: false, message: 'Routine template daily not found' });

        response.status(200).send({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error' });
    }
};

// ── DELETE /:id ───────────────────────────────────────────────────────────────

const deleteRoutineTemplateDaily = async (request, response) => {
    try {
        const { id } = request.params;
        if (!id) return response.status(400).send({ success: false, message: 'id is required' });

        const result = await deleteRoutineTemplateDailyFromDB(id);
        if (!result) return response.status(404).send({ success: false, message: 'Routine template daily not found' });

        response.status(200).send({ success: true, deleted: true, routineDaily: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error' });
    }
};

// ── DELETE /:id/soft-delete ───────────────────────────────────────────────────

const softDeleteRoutineTemplateDaily = async (request, response) => {
    try {
        const { id } = request.params;
        if (!id) return response.status(400).send({ success: false, message: 'id is required' });

        const userId = request.user?.userId || null;
        const userName = request.user?.userName || null;

        const rtd = await softDeleteRoutineTemplateDailyFromDB(id);
        if (!rtd) return response.status(404).send({ success: false, message: 'Routine template daily not found' });

        // Drop only this day from the routine_template: trims/splits a multi-day plan, deletes a single-day one
        if (rtd.routineTemplateId) {
            await deleteRoutineTemplateDatesToDB(rtd.routineTemplateId, [rtd.routineDate]);
        }

        response.status(200).send({ success: true, id: rtd.id });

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
                    await notifyUpdateConfig(feederDeviceIds, 'updateConfig', { deviceType: 'Feeder', action: FEEDER_LOG_ACTION_TYPE.RPC_UPDATE_ROUTINE });
                }
                const hydrophoneDeviceIds = hydrophones.map(h => h.deviceId);
                if (hydrophoneDeviceIds.length > 0) {
                    await notifyUpdateConfig(hydrophoneDeviceIds, 'updateConfig', { deviceType: 'Hydrophone', action: HYDROPHONE_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION });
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

// ── POST /switchMode ──────────────────────────────────────────────────────────

const switchMode = async (request, response) => {
    try {
        const { tz } = request.headers;
        const { tenantId, farmId, pondId, pondName, zoneId, zoneName, modeId, mode, level,
                todayDispensedFeed, feedRate, esf, feedInterval, feedTypeId, feedType, slot, controls } = request.body;

        if (!tenantId || !farmId || !pondId || !modeId || !mode || !todayDispensedFeed || !level || !slot) {
            return response.status(400).send({ success: false, message: 'tenantId, farmId, pondId, modeId, mode, todayDispensedFeed, level, slot are required' });
        }

        const userId = request.user?.userId || null;
        const userName = request.user?.userName || null;
        const resetTime = await getFarmResetTime(farmId);
        const nowInTimezone = tz ? convertTZ(new Date(), tz) : new Date();
        const currentMinutes = nowInTimezone.getHours() * 60 + nowInTimezone.getMinutes();
        const effectiveDate = currentMinutes < resetTime ? subDays(nowInTimezone, 1) : nowInTimezone;
        const currentDateStr = format(effectiveDate, 'yyyy-MM-dd');

        const rt = { routineTemplateId: null, tenantId, farmId, pondId, pondName, zoneId, zoneName,
                     modeId, mode, level, feedTemplateId: null, feedRate, esf, feedInterval,
                     feedTypeId, feedType, todayDispensedFeed, controls };

        const [routineTemplateDailyId, feeders] = await Promise.all([
            insertRoutineTemplateDaily(rt, currentDateStr),
            getActiveFeeders(pondId, zoneId, level)
        ]);

        response.status(201).send({ success: true, routineTemplateDailyId, routineDate: currentDateStr });

        setImmediate(async () => {
            try {
                if (!slot?.startTime || !slot?.endTime) {
                    logger.error('Invalid slot data provided for switch mode');
                    return;
                }
                const { hydrophoneDevices } = await createSwitchedModeSingleSlotToDB(rt, routineTemplateDailyId, slot, feeders, currentDateStr, userId, userName);
                await Promise.all([
                    sendFeederDeviceLogs(routineTemplateDailyId, userId, userName, FEEDER_LOG_ACTION_TYPE.MODE_SWITCH),
                    logRoutineTemplateDaily(routineTemplateDailyId, ROUTINE_lOG_TYPE.MODE_SWITCH, userId, userName)
                ]);
                const deviceIds = feeders.map(f => f.deviceId);
                if (deviceIds.length > 0) await notifyUpdateConfig(deviceIds, 'updateConfig', { deviceType: 'Feeder', action: FEEDER_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION });
                if (hydrophoneDevices?.length > 0) await notifyUpdateConfig(hydrophoneDevices, 'updateConfig', { deviceType: 'Hydrophone', action: HYDROPHONE_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION });
            } catch (error) {
                logger.error('Error in async processing while mode switch: ' + error.message);
            }
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error' });
    }
};

// ── POST /switchModeWithSlots ─────────────────────────────────────────────────

const switchModeWithSlots = async (request, response) => {
    try {
        const { tz } = request.headers;
        const { tenantId, farmId, pondId, pondName, zoneId, zoneName, modeId, mode, level,
                todayDispensedFeed, feedRate, esf, feedInterval, feedTypeId, feedType, slots } = request.body;

        if (!tenantId || !farmId || !pondId || !modeId || !mode || !todayDispensedFeed || !level || !Array.isArray(slots) || slots.length === 0) {
            return response.status(400).send({ success: false, message: 'tenantId, farmId, pondId, modeId, mode, todayDispensedFeed, level, slots (array) are required' });
        }
        for (const slot of slots) {
            if (!slot.startTime || !slot.endTime) {
                return response.status(400).send({ success: false, message: 'Each slot must have startTime and endTime' });
            }
        }

        const userId = request.user?.userId || null;
        const userName = request.user?.userName || null;
        const resetTime = await getFarmResetTime(farmId);
        const nowInTimezone = tz ? convertTZ(new Date(), tz) : new Date();
        const currentMinutes = nowInTimezone.getHours() * 60 + nowInTimezone.getMinutes();
        const effectiveDate = currentMinutes < resetTime ? subDays(nowInTimezone, 1) : nowInTimezone;
        const currentDateStr = format(effectiveDate, 'yyyy-MM-dd');

        const rt = { routineTemplateId: null, tenantId, farmId, pondId, pondName, zoneId, zoneName,
                     modeId, mode, level, feedTemplateId: null, feedRate, esf, feedInterval,
                     feedTypeId, feedType, todayDispensedFeed };

        const [routineTemplateDailyId, feeders] = await Promise.all([
            insertRoutineTemplateDaily(rt, currentDateStr),
            getActiveFeeders(pondId, zoneId, level)
        ]);

        response.status(201).send({ success: true, routineTemplateDailyId, routineDate: currentDateStr });

        setImmediate(async () => {
            try {
                const { hydrophoneDevices } = await createSwitchedModeMultipleSlotsToDB(rt, routineTemplateDailyId, slots, feeders, currentDateStr, userId, userName);
                await Promise.all([
                    sendFeederDeviceLogs(routineTemplateDailyId, userId, userName, FEEDER_LOG_ACTION_TYPE.MODE_SWITCH),
                    logRoutineTemplateDaily(routineTemplateDailyId, ROUTINE_lOG_TYPE.MODE_SWITCH, userId, userName)
                ]);
                const deviceIds = feeders.map(f => f.deviceId);
                if (deviceIds.length > 0) await notifyUpdateConfig(deviceIds, 'updateConfig', { deviceType: 'Feeder', action: FEEDER_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION });
                if (hydrophoneDevices?.length > 0) await notifyUpdateConfig(hydrophoneDevices, 'updateConfig', { deviceType: 'Hydrophone', action: HYDROPHONE_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION });
            } catch (error) {
                logger.error('Error in async processing while mode switch with slots: ' + error.message);
            }
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error' });
    }
};

// ── PUT /updateDailyRoutineTemplate ──────────────────────────────────────────

const updateDailyRoutineTemplate = async (request, response) => {
    try {
        const { id, feedRate, esf, feedInterval, todayDispensedFeed, slots, farmId, pondId,
                zoneId, level, controls, feedTypeId, feedType } = request.body;

        if (!id || !todayDispensedFeed || !Array.isArray(slots) || slots.length === 0 || !farmId || !pondId || !level) {
            return response.status(400).send({ success: false, message: 'id, todayDispensedFeed, slots (array), farmId, pondId, level are required' });
        }
        for (const slot of slots) {
            if (!slot.slotId || slot.startTime === undefined || slot.endTime === undefined || slot.isActive === undefined) {
                return response.status(400).send({ success: false, message: 'Each slot must have slotId, startTime, endTime, isActive' });
            }
        }

        const userId = request.user?.userId || null;
        const userName = request.user?.userName || null;

        let hydrophoneControlsVersionChange = false;
        let rtdSnapshot = null;
        if (controls && Object.keys(controls).length > 0) {
            const existing = await getRoutineTemplateDailyFromDB(id);
            if (existing?.mode === 'hydrophone' && existing.controls) {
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

        response.status(200).send({ success: true, routineTemplateDailyId: result.routineTemplateDailyId });

        setImmediate(async () => {
            try {
                await Promise.all([
                    sendFeederDeviceLogs(result.routineTemplateDailyId, userId, userName, FEEDER_LOG_ACTION_TYPE.ROUTINE_UPDATED),
                    logRoutineTemplateDaily(result.routineTemplateDailyId, ROUTINE_lOG_TYPE.ROUTINE_UPDATED, userId, userName)
                ]);
                const deviceIds = (result.feeders || []).map(f => f.deviceId);
                if (deviceIds.length > 0) await notifyUpdateConfig(deviceIds, 'updateConfig', { deviceType: 'Feeder', action: FEEDER_LOG_ACTION_TYPE.RPC_UPDATE_ROUTINE });
                const hydrophoneDevices = result.hydrophoneDevices || [];
                if (hydrophoneDevices.length > 0) await notifyUpdateConfig(hydrophoneDevices, 'updateConfig', { deviceType: 'Hydrophone', action: HYDROPHONE_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION });
            } catch (error) {
                logger.error('Error in async notification: ' + error.message);
            }
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error: ' + error.message });
    }
};

// ── PUT /updateDailyRoutineTemplate/v2 ───────────────────────────────────────
// Same as updateDailyRoutineTemplate, but slots without a slotId are added as brand-new
// slots instead of being rejected — existing slots (with slotId) are still updated in place.

const updateDailyRoutineTemplateV2 = async (request, response) => {
    try {
        const { id, feedRate, esf, feedInterval, todayDispensedFeed, slots, farmId, pondId,
                zoneId, level, controls, feedTypeId, feedType } = request.body;

        if (!id || !todayDispensedFeed || !Array.isArray(slots) || slots.length === 0 || !farmId || !pondId || !level) {
            return response.status(400).send({ success: false, message: 'id, todayDispensedFeed, slots (array), farmId, pondId, level are required' });
        }
        for (const slot of slots) {
            if (slot.startTime === undefined || slot.endTime === undefined || slot.isActive === undefined) {
                return response.status(400).send({ success: false, message: 'Each slot must have startTime, endTime, isActive' });
            }
        }

        const userId = request.user?.userId || null;
        const userName = request.user?.userName || null;

        let hydrophoneControlsVersionChange = false;
        let rtdSnapshot = null;
        if (controls && Object.keys(controls).length > 0) {
            const existing = await getRoutineTemplateDailyFromDB(id);
            if (existing?.mode === 'hydrophone' && existing.controls) {
                const { hasChanges, changes } = diffHydrophoneControls(controls, existing.controls);
                if (hasChanges) {
                    hydrophoneControlsVersionChange = true;
                    rtdSnapshot = existing;
                    logger.info(`Hydrophone controls changed for routineTemplateDailyId ${id}: ${JSON.stringify(changes)}`);
                }
            }
        }

        const updates = { feedRate, esf, feedInterval, todayDispensedFeed, controls, hydrophoneControlsVersionChange, rtdSnapshot, feedTypeId, feedType };
        const result = await updateDailyRoutineTemplateV2InDB(id, updates, slots, pondId, zoneId, level, farmId, userId, userName);

        response.status(200).send({ success: true, routineTemplateDailyId: result.routineTemplateDailyId, newSlotIds: result.newSlotIds });

        setImmediate(async () => {
            try {
                await Promise.all([
                    sendFeederDeviceLogs(result.routineTemplateDailyId, userId, userName, FEEDER_LOG_ACTION_TYPE.ROUTINE_UPDATED),
                    logRoutineTemplateDaily(result.routineTemplateDailyId, ROUTINE_lOG_TYPE.ROUTINE_UPDATED, userId, userName)
                ]);
                const deviceIds = (result.feeders || []).map(f => f.deviceId);
                if (deviceIds.length > 0) await notifyUpdateConfig(deviceIds, 'updateConfig', { deviceType: 'Feeder', action: FEEDER_LOG_ACTION_TYPE.RPC_UPDATE_ROUTINE });
                const hydrophoneDevices = result.hydrophoneDevices || [];
                if (hydrophoneDevices.length > 0) await notifyUpdateConfig(hydrophoneDevices, 'updateConfig', { deviceType: 'Hydrophone', action: HYDROPHONE_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION });
            } catch (error) {
                logger.error('Error in async notification: ' + error.message);
            }
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error: ' + error.message });
    }
};

// ── PUT /updateScheduleSlot ───────────────────────────────────────────────────

const updateScheduleSlot = async (request, response) => {
    try {
        const { slotId, startTime, endTime, isActive, totalFeed, esf, feedRate, feedInterval, feedTypeId, feedType } = request.body;

        if (!slotId || startTime === undefined || endTime === undefined || isActive === undefined ||
            totalFeed === undefined || esf === undefined || feedRate == undefined || feedInterval == undefined) {
            return response.status(400).send({ success: false, message: 'slotId, startTime, endTime, isActive, totalFeed, esf, feedRate, feedInterval are required' });
        }

        const userId = request.user?.userId || null;
        const userName = request.user?.userName || null;

        const result = await updateScheduleSlotInDB(slotId, { startTime, endTime, isActive, totalFeed, esf, feedRate, feedInterval, feedTypeId, feedType });

        response.status(200).send({ success: true });

        setImmediate(async () => {
            try {
                await Promise.all([
                    sendFeederDeviceLogs(result.routineTemplateDailyId, userId, userName, FEEDER_LOG_ACTION_TYPE.SCHEDULE_SLOTS_UPDATED),
                    logRoutineTemplateDaily(result.routineTemplateDailyId, ROUTINE_lOG_TYPE.SCHEDULE_SLOTS_UPDATED, userId, userName)
                ]);
                const deviceIds = (result.feeders || []).map(f => f.deviceId);
                if (deviceIds.length > 0) await notifyUpdateConfig(deviceIds, 'updateConfig', { deviceType: 'Feeder', action: FEEDER_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION });
            } catch (error) {
                logger.error('Error in async notification: ' + error.message);
            }
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error: ' + error.message });
    }
};

// ── PUT /updateScheduleSlots ─────────────────────────────────────────────────

const updateScheduleSlots = async (request, response) => {
    try {
        const slots = request.body;

        if (!Array.isArray(slots) || slots.length === 0) {
            return response.status(400).send({ success: false, message: 'Request body must be a non-empty array of slots' });
        }
        for (const slot of slots) {
            if (!slot.slotId || slot.startTime === undefined || slot.endTime === undefined || slot.isActive === undefined ||
                slot.totalFeed === undefined || slot.esf === undefined || slot.feedRate == undefined || slot.feedInterval == undefined) {
                return response.status(400).send({ success: false, message: 'Each slot must have slotId, startTime, endTime, isActive, totalFeed, esf, feedRate, feedInterval' });
            }
        }

        const userId = request.user?.userId || null;
        const userName = request.user?.userName || null;

        const result = await updateScheduleSlotsInDB(slots);

        response.status(200).send({ success: true });

        setImmediate(async () => {
            try {
                await Promise.all([
                    sendFeederDeviceLogs(result.routineTemplateDailyId, userId, userName, FEEDER_LOG_ACTION_TYPE.SCHEDULE_SLOTS_UPDATED),
                    logRoutineTemplateDaily(result.routineTemplateDailyId, ROUTINE_lOG_TYPE.SCHEDULE_SLOTS_UPDATED, userId, userName)
                ]);
                const deviceIds = (result.feeders || []).map(f => f.deviceId);
                if (deviceIds.length > 0) await notifyUpdateConfig(deviceIds, 'updateConfig', { deviceType: 'Feeder', action: FEEDER_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION });
            } catch (error) {
                logger.error('Error in async notification: ' + error.message);
            }
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error: ' + error.message });
    }
};

// ── PUT /updateScheduleSlots/v2 ───────────────────────────────────────────────

const updateScheduleSlotsV2 = async (request, response) => {
    try {
        const slots = request.body;

        if (!Array.isArray(slots) || slots.length === 0) {
            return response.status(400).send({ success: false, message: 'Request body must be a non-empty array of slots' });
        }
        for (const slot of slots) {
            if (slot.startTime === undefined || slot.endTime === undefined || slot.isActive === undefined ||
                slot.totalFeed === undefined || slot.esf === undefined || slot.feedRate == undefined || slot.feedInterval == undefined ) {
                return response.status(400).send({ success: false, message: 'Each slot must have startTime, endTime, isActive, totalFeed, esf, feedRate, feedInterval' });
            }
        }
        if (!slots.some(slot => slot.slotId)) {
            return response.status(400).send({ success: false, message: 'At least one slot must have a valid slotId' });
        }

        const userId = request.user?.userId || null;
        const userName = request.user?.userName || null;

        const result = await updateScheduleSlotsV2InDB(slots);

        response.status(200).send({ success: true, newSlotIds: result.newSlotIds });

        setImmediate(async () => {
            try {
                await Promise.all([
                    sendFeederDeviceLogs(result.routineTemplateDailyId, userId, userName, FEEDER_LOG_ACTION_TYPE.SCHEDULE_SLOTS_UPDATED),
                    logRoutineTemplateDaily(result.routineTemplateDailyId, ROUTINE_lOG_TYPE.SCHEDULE_SLOTS_UPDATED, userId, userName)
                ]);
                const deviceIds = (result.feeders || []).map(f => f.deviceId);
                if (deviceIds.length > 0) await notifyUpdateConfig(deviceIds, 'updateConfig', { deviceType: 'Feeder', action: FEEDER_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION });
            } catch (error) {
                logger.error('Error in async notification: ' + error.message);
            }
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error: ' + error.message });
    }
};

// ── POST /processRoutineChange ────────────────────────────────────────────────
const processRoutineChange = async (request, response) => {
    try {
        const { tz } = request.headers;
        const { tenantId, farmId, pondId, pondName, zoneId, zoneName, modeId, mode, level,
                feedTemplateId, todayDispensedFeed, feedRate, esf, feedInterval, feedTypeId, feedType, controls } = request.body;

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
            tenant_id: tenantId, farm_id: farmId, pond_id: pondId, pond_name: pondName,
            zone_id: zoneId, zone_name: zoneName, mode_id: modeId, mode, level,
            feed_template_id: feedTemplateId, today_dispensed_feed: todayDispensedFeed,
            feed_rate: feedRate, esf, feed_interval: feedInterval,
            feed_type_id: feedTypeId, feed_type: feedType,
            user_id: userId, user_name: userName, controls
        };

        // Ensure a routine_template covers this date for pond/zone/level; if not, create a single-day one
        const [existingTemplate, hasActiveDaily] = await Promise.all([
            getRoutineTemplateByPondZoneLevelDateFromDB(pondId, zoneId, level, currentDateStr),
            hasActiveRoutineTemplateDailyFromDB(pondId, zoneId, level, currentDateStr)
        ]);
        // New template or no active daily routine for this pond/zone → this is a creation, not an update
        const logType = !existingTemplate || !hasActiveDaily ? ROUTINE_lOG_TYPE.ROUTINE_CREATION : ROUTINE_lOG_TYPE.ROUTINE_TEMPLATE_UPDATED;
        let routineTemplate = existingTemplate;
        if (!routineTemplate) {
            routineTemplate = await createRoutineTemplateWithControlsToDB(tenantId, farmId, pondId, pondName, zoneId, zoneName, modeId, mode, level,
                feedTemplateId, todayDispensedFeed, feedRate, esf, feedInterval, feedTypeId, feedType,
                currentDateStr, currentDateStr, userId, userName, mode === 'hydrophone' ? controls : null);
            logger.info(`Created routine_template ${routineTemplate.id} for pond ${pondId}, zone ${zoneId}, level ${level} on ${currentDateStr}`);
        }
        rt.id = routineTemplate.id;

        const routineTemplateDailyId = await processRoutineTemplateObjectV2(rt, currentDateStr, logType);
        response.status(201).send({ success: true, routineTemplateDailyId, routineDate: currentDateStr });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error' });
    }
};

// ── POST /splitToZone/:id ────────────────────────────────────────────────────

const splitToZone = async (request, response) => {
    try {
        const { id } = request.params;
        if (!id) return response.status(400).send({ success: false, message: 'routine_template_daily_id is required' });

        const userId = request.user?.userId || null;
        const userName = request.user?.userName || null;

        const result = await splitToZoneInDB(parseInt(id));
        response.status(201).send({ success: true, zones: result.zones });

        setImmediate(async () => {
            try {
                const zones = result.zones || [];
                const feederDeviceIds = result.feederDeviceIds || [];
                const hydrophoneDeviceIds = result.hydrophoneDeviceIds || [];
                await Promise.all(zones.map(zone => Promise.all([
                    sendFeederDeviceLogs(zone.routineTemplateDailyId, userId, userName, FEEDER_LOG_ACTION_TYPE.ZONE_SPLIT),
                    logRoutineTemplateDaily(zone.routineTemplateDailyId, ROUTINE_lOG_TYPE.ZONE_SPLIT, userId, userName)
                ])));
                if (feederDeviceIds.length > 0) await notifyUpdateConfig(feederDeviceIds, 'updateConfig', { deviceType: 'Feeder', action: FEEDER_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION });
                if (hydrophoneDeviceIds.length > 0) await notifyUpdateConfig(hydrophoneDeviceIds, 'updateConfig', { deviceType: 'Hydrophone', action: HYDROPHONE_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION });
            } catch (error) {
                logger.error('Error in async notification after splitToZone: ' + error.message);
            }
        });
    } catch (error) {
        logger.error(error.message);
        if (error.message === 'Routine template daily not found') return response.status(404).send({ success: false, message: error.message });
        if (error.message === 'Only pond-level routine template daily can be split to zones' || error.message === 'No zones found for this pond') {
            return response.status(400).send({ success: false, message: error.message });
        }
        response.status(500).send({ success: false, message: 'Internal server error' });
    }
};

// ── GET /getByPondZoneDate ────────────────────────────────────────────────────

const getByPondZoneDate = async (request, response) => {
    try {
        const { pondId, zoneId, date } = request.query;
        if (!pondId || !date) return response.status(400).send({ success: false, message: 'pondId and date are required' });

        const result = await getRoutineTemplateDailyByPondZoneDateFromDB(pondId, zoneId, date);
        response.status(200).send({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error' });
    }
};

// ── GET /getByPondZoneDateRange ───────────────────────────────────────────────

const getByPondZoneDateRange = async (request, response) => {
    try {
        const { pondId, zoneId, startDate, endDate } = request.query;
        if (!pondId || !startDate || !endDate) {
            return response.status(400).send({ success: false, message: 'pondId, startDate and endDate are required' });
        }

        const result = await getRoutineTemplateDailyByDateRangeFromDB(pondId, zoneId, startDate, endDate);
        response.status(200).send({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error' });
    }
};

// ── GET /getFeedTemplatesByPondDate ───────────────────────────────────────────

const getFeedTemplatesByPondDate = async (request, response) => {
    try {
        const { pondId, date } = request.query;
        if (!pondId || !date) return response.status(400).send({ success: false, message: 'pondId and date are required' });

        const result = await getFeedTemplatesByPondDateFromDB(pondId, date);
        response.status(200).send({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error' });
    }
};

// ── GET /getRoutineLogs ───────────────────────────────────────────────────────

const getRoutineLogs = async (request, response) => {
    try {
        const { pondId, zoneId, date } = request.query;
        if (!pondId || !date) return response.status(400).send({ success: false, message: 'pondId and date are required' });

        const result = await getRoutineLogsFromDB(pondId, zoneId, date);
        response.status(200).send({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error' });
    }
};

// ── GET /todayDispensedFeed ───────────────────────────────────────────────────

const todayDispensedFeed = async (request, response) => {
    try {
        const { pondId, zoneId, level, timezone = 'Asia/Kolkata' } = request.query;
        if (!pondId || !level) return response.status(400).send({ success: false, message: 'pondId and level are required' });

        const result = await getTodayDispensedFeed(pondId, zoneId, level, timezone);
        response.status(200).send({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error' });
    }
};

// ── GET /getRoutineDispensedFeed ──────────────────────────────────────────────

const getRoutineDispensedFeed = async (request, response) => {
    try {
        const { routineTemplateDailyId } = request.query;
        if (!routineTemplateDailyId) return response.status(400).send({ success: false, message: 'routineTemplateDailyId is required' });

        const result = await getAggregateFeederReadingsModewiseFromDB(routineTemplateDailyId);
        response.status(200).send({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error' });
    }
};

// ── GET /getDispensedFeedByDate ───────────────────────────────────────────────

const getDispensedFeedByDate = async (request, response) => {
    try {
        const { tz } = request.headers;
        const { farmId } = request.query;
        if (!farmId) return response.status(400).send({ success: false, message: 'farmId is required' });

        let date = tz ? convertTZ(new Date(), tz) : new Date();
        const farmResetTime = await getFarmResetTime(farmId);
        if (date.getHours() * 60 + date.getMinutes() < farmResetTime) date.setDate(date.getDate() - 1);

        const result = await getDispensedFeedByDateFromDB(farmId, format(date, 'yyyy-MM-dd'));
        response.status(200).send({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error' });
    }
};

// ── GET /getDispensedFeedByDate/v2 ────────────────────────────────────────────

const getDispensedFeedByDateV2 = async (request, response) => {
    try {
        const { tz } = request.headers;
        const { farmId } = request.query;
        if (!farmId) return response.status(400).send({ success: false, message: 'farmId is required' });

        let date = tz ? convertTZ(new Date(), tz) : new Date();
        const farmResetTime = await getFarmResetTime(farmId);
        if (date.getHours() * 60 + date.getMinutes() < farmResetTime) date.setDate(date.getDate() - 1);
        const dateStr = format(date, 'yyyy-MM-dd');

        const [zoneRows, pondStructureResult] = await Promise.all([
            getDispensedFeedWithSessionsByDateFromDB(farmId, dateStr),
            getPondWithZonesAndFeedersFromDBByZone(farmId)
        ]);

        const feederPrimaryMap = {};
        pondStructureResult.forEach(record => {
            record.get(0).zones.forEach(zone => {
                zone.feederLocations.forEach(feeder => { feederPrimaryMap[feeder.id] = feeder.isPrimary; });
            });
        });

        const data = zoneRows.map(row => {
            const primaryRows = (row.feederSessions || [])
                .filter(s => feederPrimaryMap[s.feederLocationId])
                .sort((a, b) => new Date(a.modeStartTime) - new Date(b.modeStartTime));

            const feedByModes = primaryRows.map(primary => {
                let totalFeed = 0;
                (row.feederSessions || []).forEach(s => {
                    if (s.mode === primary.mode && isTimeOverlapping(primary, s)) {
                        totalFeed += parseFloat(s.dispensedFeed) || 0;
                    }
                });
                return { mode: primary.mode, startTime: primary.modeStartTime, endTime: primary.modeEndTime, dispensedFeed: parseFloat(totalFeed.toFixed(2)) };
            });

            return { zoneId: row.zoneId, pondId: row.pondId, todayDispensedFeed: row.todayDispensedFeed, dispensedFeed: row.dispensedFeed, modewise: row.modewise, feedByModes };
        });

        response.status(200).send({ success: true, data });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error' });
    }
};

// ── POST /setFeederConfigToZone ───────────────────────────────────────────────
// Updates esf / feed_interval / feed_rate of the zone's hydrophone-mode feeder slots for the current
// farm day (from the zone's farm resetTime and timezone), and merges controls into the zone's
// HydrophoneLocation feedingconfigV2 in neo4j. Fields left out of the body keep their current value.

const setFeederConfigToZone = async (request, response) => {
    try {
        const { zoneId, esf, fi, fr, controls } = request.body || {};
        if (!zoneId) return response.status(400).send({ success: false, message: 'zoneId is required' });
        const hasFeedConfig = esf != null || fi != null || fr != null;
        const hasControls = controls && typeof controls === 'object' && !Array.isArray(controls) && Object.keys(controls).length > 0;
        if (!hasFeedConfig && !hasControls) {
            return response.status(400).send({ success: false, message: 'At least one of esf, fi, fr, controls is required' });
        }

        let updatedRows = 0;
        if (hasFeedConfig) {
            const { resetTime, timezone } = await getFarmResetTimeAndTimezoneByZoneFromDB(zoneId);
            const nowInTimezone = timezone ? convertTZ(new Date(), timezone) : new Date();
            const currentMinutes = nowInTimezone.getHours() * 60 + nowInTimezone.getMinutes();
            const effectiveDate = currentMinutes < resetTime ? subDays(nowInTimezone, 1) : nowInTimezone;
            const currentDateStr = format(effectiveDate, 'yyyy-MM-dd');
            updatedRows = await setFeederConfigToZoneInDB(zoneId, currentDateStr, esf, fi, fr);
        }
        let updatedHydrophoneLocations = 0;
        if (hasControls) {
            const { updated, deviceIds } = await setHydrophoneControlsToZoneInDB(zoneId, controls);
            updatedHydrophoneLocations = updated;
            if (deviceIds.length > 0) {
                await notifyUpdateConfig(deviceIds, 'updateConfig', { deviceType: 'Hydrophone', action: HYDROPHONE_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION });
            }
        }

        response.status(200).send({ success: true, updatedRows, updatedHydrophoneLocations });
    } catch (error) {
        response.status(500).send({ success: false, message: 'Internal server error' });
    }
};

// ── PUT /zoneFeedingStatus ────────────────────────────────────────────────────
// Sets isPause / isStaticFeedrate for the zone on its farm's current routine day
// (from the zone's farm resetTime and timezone). A flag left out keeps its current value.

const updateZoneFeedingStatus = async (request, response) => {
    try {
        const { zoneId, isPause, isStaticFeedrate } = request.body || {};
        if (!zoneId) return response.status(400).send({ success: false, message: 'zoneId is required' });
        if (isPause == null && isStaticFeedrate == null) {
            return response.status(400).send({ success: false, message: 'At least one of isPause, isStaticFeedrate is required' });
        }
        if ((isPause != null && typeof isPause !== 'boolean') || (isStaticFeedrate != null && typeof isStaticFeedrate !== 'boolean')) {
            return response.status(400).send({ success: false, message: 'isPause and isStaticFeedrate must be boolean' });
        }

        const { resetTime, timezone } = await getFarmResetTimeAndTimezoneByZoneFromDB(zoneId);
        const nowInTimezone = timezone ? convertTZ(new Date(), timezone) : new Date();
        const currentMinutes = nowInTimezone.getHours() * 60 + nowInTimezone.getMinutes();
        const effectiveDate = currentMinutes < resetTime ? subDays(nowInTimezone, 1) : nowInTimezone;
        const currentDateStr = format(effectiveDate, 'yyyy-MM-dd');

        const data = await upsertZoneFeedingStatusInDB(zoneId, currentDateStr, isPause, isStaticFeedrate);
        response.status(200).send({ success: true, data });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ success: false, message: 'Internal server error' });
    }
};

// ── Routes ────────────────────────────────────────────────────────────────────

routineTemplateDailyV2ApiRouter.get('/getDispensedFeedByDate/v2', getDispensedFeedByDateV2);
routineTemplateDailyV2ApiRouter.get('/getDispensedFeedByDate', getDispensedFeedByDate);
routineTemplateDailyV2ApiRouter.get('/getByPondZoneDate', getByPondZoneDate);
routineTemplateDailyV2ApiRouter.get('/getByPondZoneDateRange', getByPondZoneDateRange);
routineTemplateDailyV2ApiRouter.get('/getFeedTemplatesByPondDate', getFeedTemplatesByPondDate);
routineTemplateDailyV2ApiRouter.get('/getRoutineLogs', getRoutineLogs);
routineTemplateDailyV2ApiRouter.get('/todayDispensedFeed', todayDispensedFeed);
routineTemplateDailyV2ApiRouter.get('/getRoutineDispensedFeed', getRoutineDispensedFeed);
routineTemplateDailyV2ApiRouter.get('/:id', getRoutineTemplateDaily);
routineTemplateDailyV2ApiRouter.delete('/:id/soft-delete', authenticateUser, logUserActivity, softDeleteRoutineTemplateDaily);
routineTemplateDailyV2ApiRouter.delete('/:id', authenticateUser, logUserActivity, deleteRoutineTemplateDaily);
routineTemplateDailyV2ApiRouter.post('/processRoutineChange', authenticateUser, logUserActivity, processRoutineChange);
routineTemplateDailyV2ApiRouter.post('/switchModeWithSlots', authenticateUser, logUserActivity, switchModeWithSlots);
routineTemplateDailyV2ApiRouter.post('/switchMode', authenticateUser, logUserActivity, switchMode);
routineTemplateDailyV2ApiRouter.post('/setFeederConfigToZone', authenticateUser, setFeederConfigToZone);
routineTemplateDailyV2ApiRouter.post('/splitToZone/:id',authenticateUser, logUserActivity, splitToZone);
routineTemplateDailyV2ApiRouter.put('/updateDailyRoutineTemplate/v2', authenticateUser, logUserActivity, updateDailyRoutineTemplateV2);
routineTemplateDailyV2ApiRouter.put('/updateDailyRoutineTemplate', authenticateUser, logUserActivity, updateDailyRoutineTemplate);
routineTemplateDailyV2ApiRouter.put('/updateScheduleSlot', authenticateUser, logUserActivity, updateScheduleSlot);
routineTemplateDailyV2ApiRouter.put('/updateScheduleSlots', authenticateUser, logUserActivity, updateScheduleSlots);
routineTemplateDailyV2ApiRouter.put('/zoneFeedingStatus', authenticateUser, logUserActivity, updateZoneFeedingStatus);
routineTemplateDailyV2ApiRouter.put('/updateScheduleSlots/v2',authenticateUser, logUserActivity, updateScheduleSlotsV2);
