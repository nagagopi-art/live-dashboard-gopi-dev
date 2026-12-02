import express from 'express';
import { logger } from '../../interfaces/logger.js';
import { createFeedTypeToDB, getFeedTypesFromDB, updateFeedTypeToDB, deleteFeedTypeFromDB } from '../../interfaces/db/live_feed/feed-type-v2.js';
import { authenticateUser, logUserActivity } from '../auth-platform.js';

const { Router } = express;
export const feedTypesV2ApiRouter = Router();

const getFeedTypesByFarm = async (request, response) => {
    try {
        const { farmId } = request.params;
        if (!farmId) {
            return response.status(400).send('farmId is required');
        }
        const result = await getFeedTypesFromDB(farmId);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

const createFeedType = async (request, response) => {
    try {
        const { farmId, feedName, calibration } = request.body;
        if (!farmId || !feedName) {
            return response.status(400).send('farmId and feedName are required');
        }
        const result = await createFeedTypeToDB(farmId, feedName, calibration);
        response.status(201).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

const updateFeedType = async (request, response) => {
    try {
        const { id } = request.params;
        const { farmId, feedName, calibration } = request.body;
        if (!id || !farmId || !feedName) {
            return response.status(400).send('id, farmId and feedName are required');
        }
        const result = await updateFeedTypeToDB(id, farmId, feedName, calibration);
        if (!result) {
            return response.status(404).send('Feed type not found');
        }
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

const deleteFeedType = async (request, response) => {
    try {
        const { id } = request.params;
        if (!id) {
            return response.status(400).send('id is required');
        }
        const result = await deleteFeedTypeFromDB(id);
        if (!result) {
            return response.status(404).send('Feed type not found');
        }
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

feedTypesV2ApiRouter.get('/:farmId', getFeedTypesByFarm);
feedTypesV2ApiRouter.post('/', authenticateUser, logUserActivity, createFeedType);
feedTypesV2ApiRouter.put('/:id', authenticateUser, logUserActivity, updateFeedType);
feedTypesV2ApiRouter.delete('/:id', authenticateUser, logUserActivity, deleteFeedType);
