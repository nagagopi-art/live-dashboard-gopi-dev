import { Router } from 'express';
import { authenticateUser, logUserActivity } from '../auth-platform.js';
import { logger } from '../../interfaces/logger.js';
import {
    createAerationConfigToDB,
    getAerationConfigsFromDB,
    getAerationConfigByIdFromDB,
    updateAerationConfigToDB,
    deleteAerationConfigFromDB,
} from '../../interfaces/db/live_aeration/aeration-configs.js';

export const aerationConfigsApiRouter = Router();

const isValidSequence = (sequence) =>
    Array.isArray(sequence) && sequence.every(item => Number.isInteger(item));

const getAerationConfigs = async (req, res) => {
    try {
        const { farmId } = req.query;
        const result = await getAerationConfigsFromDB(farmId || null);
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

const getAerationConfig = async (req, res) => {
    try {
        const { id } = req.params;
        const result = await getAerationConfigByIdFromDB(id);
        if (!result) return res.status(404).json({ error: 'Aeration config not found' });
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

const createAerationConfig = async (req, res) => {
    try {
        const { farmId, name, sequence = [] } = req.body;
        if (!farmId || !name) {
            return res.status(400).json({ error: 'Missing required fields: farmId, name' });
        }
        if (!isValidSequence(sequence)) {
            return res.status(400).json({ error: 'sequence must be an array of integers' });
        }
        const result = await createAerationConfigToDB({ farmId, name, sequence });
        res.status(201).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

const updateAerationConfig = async (req, res) => {
    try {
        const { id } = req.params;
        const { farmId, name, sequence = [] } = req.body;
        if (!farmId || !name) {
            return res.status(400).json({ error: 'Missing required fields: farmId, name' });
        }
        if (!isValidSequence(sequence)) {
            return res.status(400).json({ error: 'sequence must be an array of integers' });
        }
        const result = await updateAerationConfigToDB(id, { farmId, name, sequence });
        if (!result) return res.status(404).json({ error: 'Aeration config not found' });
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

const deleteAerationConfig = async (req, res) => {
    try {
        const { id } = req.params;
        const result = await deleteAerationConfigFromDB(id);
        if (!result) return res.status(404).json({ error: 'Aeration config not found' });
        res.status(200).json({ message: 'Aeration config deleted', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

aerationConfigsApiRouter.get('/', getAerationConfigs);
aerationConfigsApiRouter.get('/:id', getAerationConfig);
aerationConfigsApiRouter.post('/', authenticateUser, logUserActivity, createAerationConfig);
aerationConfigsApiRouter.put('/:id', authenticateUser, logUserActivity, updateAerationConfig);
aerationConfigsApiRouter.delete('/:id', authenticateUser, logUserActivity, deleteAerationConfig);
