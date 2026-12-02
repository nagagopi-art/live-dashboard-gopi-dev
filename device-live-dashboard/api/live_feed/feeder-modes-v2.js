import express from 'express';
import { logger } from '../../interfaces/logger.js';
import { createFeederModeToDB, getFeederModesFromDB, getFeederModeByIdFromDB, updateFeederModeToDB, deleteFeederModeFromDB } from '../../interfaces/db/live_feed/feeder-modes-v2.js';
import { authenticateUser, logUserActivity } from '../auth-platform.js';

const { Router } = express;
export const feederModesV2ApiRouter = Router();

const getFeederModes = async (request, response) => {
    try {
        const result = await getFeederModesFromDB();
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

const getFeederMode = async (request, response) => {
    try {
        const { id } = request.params;
        if (!id) {
            return response.status(400).send('id is required');
        }
        const result = await getFeederModeByIdFromDB(id);
        if (!result) {
            return response.status(404).send('Feeder mode not found');
        }
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

const createFeederMode = async (request, response) => {
    try {
        const { mode } = request.body;
        if (!mode) {
            return response.status(400).send('mode is required');
        }
        const result = await createFeederModeToDB(mode);
        response.status(201).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

const updateFeederMode = async (request, response) => {
    try {
        const { id } = request.params;
        const { mode } = request.body;
        if (!id || !mode) {
            return response.status(400).send('id and mode are required');
        }
        const result = await updateFeederModeToDB(id, mode);
        if (!result) {
            return response.status(404).send('Feeder mode not found');
        }
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

const deleteFeederMode = async (request, response) => {
    try {
        const { id } = request.params;
        if (!id) {
            return response.status(400).send('id is required');
        }
        const result = await deleteFeederModeFromDB(id);
        if (!result) {
            return response.status(404).send('Feeder mode not found');
        }
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

feederModesV2ApiRouter.get('/', getFeederModes);
feederModesV2ApiRouter.get('/:id', getFeederMode);
feederModesV2ApiRouter.post('/', authenticateUser, logUserActivity, createFeederMode);
feederModesV2ApiRouter.put('/:id', authenticateUser, logUserActivity, updateFeederMode);
feederModesV2ApiRouter.delete('/:id', authenticateUser, logUserActivity, deleteFeederMode);
