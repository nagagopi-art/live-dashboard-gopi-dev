import { Router } from 'express';
import { authenticateUser, logUserActivity } from '../auth-platform.js';
import { logger } from '../../interfaces/logger.js';
import {
    createAerationTemplateToDB,    
    getAerationTemplatesWithSlotsFromDB,
    getAerationTemplateWithSlotsByIdFromDB,
    updateAerationTemplateToDB,    
    deleteAerationTemplateToDB,
} from '../../interfaces/db/live_aeration/aeration-templates.js';

export const aerationTemplatesApiRouter = Router();

const isValidTime = (t) => Number.isInteger(t) && t >= 0 && t <= 1440;

const validateSlots = (slots) => {
    if (!Array.isArray(slots)) return 'slots must be an array';
    for (const slot of slots) {
        if (slot.startTime == null || slot.endTime == null) return 'each slot requires startTime and endTime';
        if (!isValidTime(slot.startTime) || !isValidTime(slot.endTime)) {
            return 'slot startTime and endTime must be integers between 0 and 1440';
        }
    }
    return null;
};

const getAerationTemplates = async (req, res) => {
    try {
        const { farmId } = req.query;
        const result = await getAerationTemplatesWithSlotsFromDB(farmId || null);
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

const getAerationTemplate = async (req, res) => {
    try {
        const { id } = req.params;
        const result =  await getAerationTemplateWithSlotsByIdFromDB(id);
        if (!result) return res.status(404).json({ error: 'Aeration template not found' });
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

const createAerationTemplate = async (req, res) => {
    try {
        const { farmId, name, slots } = req.body;
        if (!farmId || !name) {
            return res.status(400).json({ error: 'Missing required fields: farmId, name' });
        }
        const result = await createAerationTemplateToDB({ farmId, name });
        res.status(201).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

const updateAerationTemplate = async (req, res) => {
    try {
        const { id } = req.params;
        const { farmId, name, slots } = req.body;
        if (!farmId || !name) {
            return res.status(400).json({ error: 'Missing required fields: farmId, name' });
        }
        const result = await updateAerationTemplateToDB(id, { farmId, name });
        if (!result) return res.status(404).json({ error: 'Aeration template not found' });
        res.status(200).json(result);
    } catch (error) {
        if (error.message === 'Aeration template not found') {
            return res.status(404).json({ error: error.message });
        }
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

const deleteAerationTemplate = async (req, res) => {
    try {
        const { id } = req.params;
        const result = await deleteAerationTemplateToDB(id);
        if (!result) return res.status(404).json({ error: 'Aeration template not found' });
        res.status(200).json({ message: 'Aeration template deleted', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

aerationTemplatesApiRouter.get('/', getAerationTemplates);
aerationTemplatesApiRouter.get('/:id', getAerationTemplate);
aerationTemplatesApiRouter.post('/', authenticateUser, logUserActivity, createAerationTemplate);
aerationTemplatesApiRouter.put('/:id', authenticateUser, logUserActivity, updateAerationTemplate);
aerationTemplatesApiRouter.delete('/:id', authenticateUser, logUserActivity, deleteAerationTemplate);
