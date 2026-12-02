import express from 'express';
import { logger } from '../interfaces/logger.js';
import { upsertPondDailyFeedToDB, getPondDailyFeedFromDB } from '../interfaces/db/pond-daily-feed.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';

const { Router } = express;
export const pondDailyFeedApiRouter = Router();

const upsertPondDailyFeed = async (request, response) => {
    try {
        const records = request.body;

        if (!Array.isArray(records) || records.length === 0) {
            return response.status(400).send({ error: 'Request body must be a non-empty array' });
        }

        const invalid = records.find(r => !r.pondId || !r.date || r.adjustedFeed === undefined || r.adjustedFeed === null);
        if (invalid) {
            return response.status(400).send({ error: 'Each record must have: pondId, date, adjustedFeed' });
        }

        const result = await upsertPondDailyFeedToDB(records);
        return response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send('Internal server error');
    }
};

const getPondDailyFeed = async (request, response) => {
    try {
        const { pondId, farmId, startDate, endDate } = request.query;

        if (!(pondId || farmId) || !startDate || !endDate) {
            return response.status(400).send({ error: 'Missing required fields: (pondId or farmId), startDate, endDate' });
        }

        const result = await getPondDailyFeedFromDB(pondId, farmId, startDate, endDate);
        return response.status(200).send(result || []);
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send('Internal server error');
    }
};

pondDailyFeedApiRouter.post('/upsertPondDailyFeed', authenticateUser, logUserActivity, upsertPondDailyFeed);
pondDailyFeedApiRouter.get('/getPondDailyFeed', getPondDailyFeed);
