import { Router } from 'express';
import { authenticateUser, logUserActivity } from '../auth-platform.js';
import { logger } from '../../interfaces/logger.js';
import {
    getAerationTemplateSlotsFromDB,
    upsertAerationTemplateSlotsToDB,
} from '../../interfaces/db/live_aeration/aeration-template-slots.js';

export const aerationTemplateSlotsApiRouter = Router();

const isValidTime = (t) => Number.isInteger(t) && t >= 0 && t <= 1440;

const validateSlots = (slots) => {
    if (!Array.isArray(slots)) return 'slots must be an array';
    for (const slot of slots) {
        if (slot.startTime == null || slot.endTime == null) return 'each slot requires startTime and endTime';
        if (!isValidTime(slot.startTime) || !isValidTime(slot.endTime)) {
            return 'startTime and endTime must be integers between 0 and 1440';
        }
    }
    return null;
};

const getAerationTemplateSlots = async (req, res) => {
    try {
        const { templateId } = req.query;
        if (!templateId) return res.status(400).json({ error: 'templateId query param is required' });
        const result = await getAerationTemplateSlotsFromDB(templateId);
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

const upsertAerationTemplateSlots = async (req, res) => {
    try {
        const { templateId, slots } = req.body;
        if (!templateId) return res.status(400).json({ error: 'templateId is required' });
        if (slots == null) return res.status(400).json({ error: 'slots is required' });
        const slotError = validateSlots(slots);
        if (slotError) return res.status(400).json({ error: slotError });
        const result = await upsertAerationTemplateSlotsToDB(templateId, slots);
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

aerationTemplateSlotsApiRouter.get('/', getAerationTemplateSlots);
aerationTemplateSlotsApiRouter.put('/', authenticateUser, logUserActivity, upsertAerationTemplateSlots);
