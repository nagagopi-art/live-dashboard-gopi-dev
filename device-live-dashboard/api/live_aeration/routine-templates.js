import { Router } from 'express';
import { authenticateUser, logUserActivity } from '../auth-platform.js';
import { logger } from '../../interfaces/logger.js';
import { formatInTimeZone } from 'date-fns-tz';
import { subDays } from 'date-fns';
import {
    createRoutineTemplateToDB,
    getRoutineTemplatesFromDB,
    getRoutineTemplateByIdFromDB,
    updateRoutineTemplateToDB,
    deleteRoutineTemplateFromDB,
    deleteRoutineTemplateDatesToDB,
} from '../../interfaces/db/live_aeration/routine-templates.js';
import { processSpecificAerationRoutineTemplate } from '../../workers/cron/process_daily_aeration_routine_templates.js';
import { getFarmResetTime } from '../../workers/cron/process_dialy_routine_templates.js';

export const routineTemplatesApiRouter = Router();

const VALID_MODES = ['all_on', 'custom', 'do_based', 'config'];

const isValidTime = (t) => Number.isInteger(t) && t >= 0 && t <= 1440;

const isValidIntArray = (arr) => Array.isArray(arr) && arr.every(Number.isInteger);

const validateSlot = (slot) => {
    if (slot.startTime == null || slot.endTime == null) return 'each slot requires startTime and endTime';
    if (!isValidTime(slot.startTime) || !isValidTime(slot.endTime)) {
        return 'slot startTime and endTime must be integers between 0 and 1440';
    }
    const mode = slot.mode || 'all_on';
    if (!VALID_MODES.includes(mode)) return `slot mode must be one of: ${VALID_MODES.join(', ')}`;

    if (mode === 'all_on') {
        if (slot.sequence?.length || slot.doRuleIds?.length || slot.aerationConfigId != null) {
            return 'all_on slots must not have sequence, doRuleIds, or aerationConfigId';
        }
    }
    if (mode === 'custom') {
        if (!Array.isArray(slot.sequence) || slot.sequence.length === 0) return 'custom mode requires non-empty sequence';
        if (!isValidIntArray(slot.sequence)) return 'sequence must be an array of integers';
        if (slot.doRuleIds?.length || slot.aerationConfigId != null) {
            return 'custom slots must not have doRuleIds or aerationConfigId';
        }
    }
    if (mode === 'do_based') {
        if (!Array.isArray(slot.doRuleIds) || slot.doRuleIds.length === 0) return 'do_based mode requires non-empty doRuleIds';
        if (!isValidIntArray(slot.doRuleIds)) return 'doRuleIds must be an array of integers';
        if (slot.sequence?.length || slot.aerationConfigId != null) {
            return 'do_based slots must not have sequence or aerationConfigId';
        }
    }
    if (mode === 'config') {
        if (slot.aerationConfigId == null) return 'config mode requires aerationConfigId';
        if (slot.sequence?.length || slot.doRuleIds?.length) {
            return 'config slots must not have sequence or doRuleIds';
        }
    }
    return null;
};

const validateSlots = (slots) => {
    if (!Array.isArray(slots)) return 'slots must be an array';
    for (const slot of slots) {
        const err = validateSlot(slot);
        if (err) return err;
    }
    return null;
};

const getRoutineTemplates = async (req, res) => {
    try {
        const { farmId, pondId, startDate, endDate } = req.query;
        const result = await getRoutineTemplatesFromDB(farmId || null, pondId || null, startDate || null, endDate || null);
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

const getRoutineTemplate = async (req, res) => {
    try {
        const { id } = req.params;
        const result = await getRoutineTemplateByIdFromDB(id);
        if (!result) return res.status(404).json({ error: 'Routine template not found' });
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

const createRoutineTemplate = async (req, res) => {
    try {
        const { tz } = req.headers;
        const {
            farmId, ponds,
            templateId = null, templateName = null,
            isDoBased = false,
            startDate, endDate = null,
            slots = [],
        } = req.body;

        const userId = req.user?.userId || null;
        const userName = req.user?.userName || null;

        if (!farmId || !ponds || typeof ponds !== 'object' || !startDate) {
            return res.status(400).json({ error: 'Missing required fields: farmId, ponds, startDate' });
        }

        const pondEntries = Object.entries(ponds);
        if (pondEntries.length === 0) {
            return res.status(400).json({ error: 'ponds must contain at least one entry' });
        }

        if (isDoBased && slots.length === 0) {
            return res.status(400).json({ error: 'isDoBased=true requires at least one do_based slot' });
        }

        const slotError = validateSlots(slots);
        if (slotError) return res.status(400).json({ error: slotError });

        if (isDoBased) {
            const hasNonDoBased = slots.some(s => s.mode !== 'do_based');
            if (hasNonDoBased) return res.status(400).json({ error: 'isDoBased=true requires all slots to use do_based mode' });
        }

        const results = await Promise.all(
            pondEntries.map(([pondId, pondName]) =>
                createRoutineTemplateToDB({
                    farmId, pondId, pondName,
                    templateId, templateName,
                    isDoBased, startDate, endDate,
                    userId, userName, slots,
                })
            )
        );

        res.status(201).json(results);

        // Asynchronously process each new routine if the current date is within its range
        setImmediate(async () => {
            try {
                const timezone = tz || 'UTC';
                const now = new Date();
                const timeStr = formatInTimeZone(now, timezone, 'HH:mm');
                const [hours, minutes] = timeStr.split(':').map(Number);
                const minutesOfDay = hours * 60 + minutes;
                // Before the farm's resetTime the routine day is still the previous date
                const resetTime = 720;
                const effectiveDate = minutesOfDay < resetTime ? subDays(now, 1) : now;
                const currentDateStr = formatInTimeZone(effectiveDate, timezone, 'yyyy-MM-dd');

                for (const result of results) {
                    const startDateStr = result.startDate;
                    const endDateStr = result.endDate;
                if (currentDateStr >= startDateStr && currentDateStr <= endDateStr) {
                    await processSpecificAerationRoutineTemplate(result.id, currentDateStr);
                // 705 = 11:45, when processDailyAerationRoutine cron runs; templates created after it are missed by the cron
                } else if (currentDateStr < startDateStr && currentDateStr <= endDateStr && minutesOfDay >= 705) {
                    await processSpecificAerationRoutineTemplate(result.id, startDateStr);
                }
                }
            } catch (error) {
                logger.error('Error in async processing after routine template creation: ' + error.message);
            }
        });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

const updateRoutineTemplate = async (req, res) => {
    try {
        const { id } = req.params;
        const {
            farmId, pondId, pondName,
            templateId, templateName,
            isDoBased, startDate, endDate,
            userId, userName,
            slots,
        } = req.body;

        if (slots !== undefined) {
            const slotError = validateSlots(slots);
            if (slotError) return res.status(400).json({ error: slotError });
        }

        const result = await updateRoutineTemplateToDB(id, {
            farmId, pondId, pondName,
            templateId, templateName,
            isDoBased, startDate, endDate,
            userId, userName, slots,
        });
        if (!result) return res.status(404).json({ error: 'Routine template not found' });
        const full = await getRoutineTemplateByIdFromDB(id);
        res.status(200).json(full);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

const deleteRoutineTemplate = async (req, res) => {
    try {
        const { id } = req.params;
        const { dates } = req.body;

        if (!dates || !Array.isArray(dates) || dates.length === 0) {
            const result = await deleteRoutineTemplateFromDB(id);
            if (!result) return res.status(404).json({ error: 'Routine template not found' });
            return res.status(200).json({ success: true, message: 'Routine template deleted successfully', deleted: true, routine: result });
        }

        const result = await deleteRoutineTemplateDatesToDB(id, dates);
        if (!result.success) {
            return res.status(result.message === 'Routine template not found' ? 404 : 400).json(result);
        }
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

routineTemplatesApiRouter.get('/', getRoutineTemplates);
routineTemplatesApiRouter.get('/:id', getRoutineTemplate);
routineTemplatesApiRouter.post('/', authenticateUser, logUserActivity, createRoutineTemplate);
routineTemplatesApiRouter.put('/:id', authenticateUser, logUserActivity, updateRoutineTemplate);
routineTemplatesApiRouter.delete('/:id', authenticateUser, logUserActivity, deleteRoutineTemplate);
