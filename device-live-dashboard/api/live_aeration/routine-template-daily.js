import { Router } from 'express';
import { authenticateUser, logUserActivity } from '../auth-platform.js';
import { logger } from '../../interfaces/logger.js';
import {
    getRoutineTemplateDailyFromDB,
    getRoutineTemplateDailyByIdFromDB,
    upsertRoutineTemplateDailySlotsFromDB,
    switchRoutineTemplateDailyModeToDB,
    logRoutineDailyToDB,
} from '../../interfaces/db/live_aeration/routine-template-daily.js';
import { notifyStarterDevicesForPond, notifyDASDevicesForPond, logDASRoutineChange } from '../../workers/cron/process_daily_aeration_routine_templates.js';
import { getStarterDevicesByPondId } from '../../interfaces/db/live_aeration/starter-routine.js';
import { sendDeviceLog } from '../../interfaces/device-log-consumer.js';
import { DAS_LOG_ACTION_TYPE, STARTER_LOG_ACTION_TYPE } from '../../enum.js';

export const routineTemplateDailyApiRouter = Router();

// Push a per-device ELK log for a routine-config change on every Starter under the pond.
const logStarterRoutineChange = async (pondId, action, payload, userId, userName) => {
    try {
        const deviceIds = await getStarterDevicesByPondId(pondId);
        for (const deviceId of deviceIds) {
            await sendDeviceLog(deviceId, 'Starter', action, payload, userId, userName);
        }
    } catch (err) {
        logger.error(`[routine-template-daily] Error sending device log for pond ${pondId}: ${err.message}`);
    }
};

const VALID_MODES = ['all_on', 'custom', 'do_based', 'config'];

const isValidIntArray = (arr) => Array.isArray(arr) && arr.every(Number.isInteger);
const isValidTime = (t) => Number.isInteger(t) && t >= 0 && t <= 1440;

const validateSlot = (slot) => {
    if (slot.startTime == null || slot.endTime == null) return 'each slot requires startTime and endTime';
    if (!isValidTime(slot.startTime) || !isValidTime(slot.endTime)) {
        return 'slot startTime and endTime must be integers between 0 and 1440';
    }
    const mode = slot.mode || 'all_on';
    if (!VALID_MODES.includes(mode)) return `slot mode must be one of: ${VALID_MODES.join(', ')}`;
    if (mode === 'custom') {
        if (!Array.isArray(slot.sequence) || slot.sequence.length === 0) return 'custom mode requires non-empty sequence';
        if (!isValidIntArray(slot.sequence)) return 'sequence must be an array of integers';
    }
    if (mode === 'do_based') {
        if (!Array.isArray(slot.doRuleIds) || slot.doRuleIds.length === 0) return 'do_based mode requires non-empty doRuleIds';
        if (!isValidIntArray(slot.doRuleIds)) return 'doRuleIds must be an array of integers';
    }
    if (mode === 'config') {
        if (slot.aerationConfigId == null) return 'config mode requires aerationConfigId';
    }
    return null;
};

const getRoutineTemplateDailies = async (req, res) => {
    try {
        const { farmId, pondId, date } = req.query;
        const result = await getRoutineTemplateDailyFromDB(farmId || null, pondId || null, date || null);
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

const getRoutineTemplateDailyById = async (req, res) => {
    try {
        const { id } = req.params;
        const result = await getRoutineTemplateDailyByIdFromDB(id);
        if (!result) return res.status(404).json({ error: 'Routine template daily not found' });
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

const upsertRoutineTemplateDailySlots = async (req, res) => {
    try {
        const { id } = req.params;
        const { slots } = req.body;

        if (!Array.isArray(slots)) return res.status(400).json({ error: 'slots must be an array' });

        for (const slot of slots) {
            const err = validateSlot(slot);
            if (err) return res.status(400).json({ error: err });
        }

        const result = await upsertRoutineTemplateDailySlotsFromDB(id, slots);
        if (!result) return res.status(404).json({ error: 'Routine template daily not found' });
        res.status(200).json(result);
        const userId = req.user?.userId || null;
        const userName = req.user?.userName || null;
        setImmediate(async () => {
            await notifyStarterDevicesForPond(result.pondId);
            await notifyDASDevicesForPond(result.pondId);
            await logRoutineDailyToDB(id, 'ROUTINE_UPDATED', userId, userName);
            await logStarterRoutineChange(result.pondId, STARTER_LOG_ACTION_TYPE.ROUTINE_UPDATED, { dailyId: id, pondId: result.pondId, slots }, userId, userName);
            await logDASRoutineChange(result.pondId, DAS_LOG_ACTION_TYPE.ROUTINE_UPDATED, { dailyId: id, pondId: result.pondId, slots }, userId, userName);
        });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

const switchRoutineTemplateDailyMode = async (req, res) => {
    try {
        const { id } = req.params;
        const { isDoBased, templateId, templateName, slots } = req.body;

        if (isDoBased === undefined) return res.status(400).json({ error: 'isDoBased is required' });
        if (!Array.isArray(slots)) return res.status(400).json({ error: 'slots must be an array' });

        for (const slot of slots) {
            const err = validateSlot(slot);
            if (err) return res.status(400).json({ error: err });
        }

        const result = await switchRoutineTemplateDailyModeToDB(id, { isDoBased, templateId, templateName, slots });
        if (!result) return res.status(404).json({ error: 'Routine template daily not found' });
        res.status(200).json(result);
        const userId = req.user?.userId || null;
        const userName = req.user?.userName || null;
        setImmediate(async () => {
            await notifyStarterDevicesForPond(result.pondId);
            await notifyDASDevicesForPond(result.pondId);
            await logRoutineDailyToDB(id, 'MODE_SWITCHED', userId, userName);
            await logStarterRoutineChange(result.pondId, STARTER_LOG_ACTION_TYPE.MODE_SWITCH, { dailyId: id, pondId: result.pondId, isDoBased, templateId, templateName, slots }, userId, userName);
            await logDASRoutineChange(result.pondId, DAS_LOG_ACTION_TYPE.MODE_SWITCH, { dailyId: id, pondId: result.pondId, isDoBased, templateId, templateName, slots }, userId, userName);
        });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

routineTemplateDailyApiRouter.get('/', getRoutineTemplateDailies);
routineTemplateDailyApiRouter.get('/:id', getRoutineTemplateDailyById);
routineTemplateDailyApiRouter.put('/:id/slots', authenticateUser, logUserActivity, upsertRoutineTemplateDailySlots);
routineTemplateDailyApiRouter.put('/:id/switch-mode', authenticateUser, logUserActivity, switchRoutineTemplateDailyMode);
