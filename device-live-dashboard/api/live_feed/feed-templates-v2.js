import express from 'express';
import { logger } from '../../interfaces/logger.js';
import { getFeedTemplatesWithDetailsFromDB, getFeedTemplateWithDetailsByIdFromDB, updateFeedTemplateToDB, deleteFeedTemplateFromDB, deleteVersionedFeedTemplateFromDB, createCompleteFeedTemplateToDB, updateCompleteFeedTemplateToDB, updateFeedTemplateNameToDB } from '../../interfaces/db/live_feed/feed-templates-v2.js';
import { createFeedTemplateSlotToDB, getFeedTemplateSlotsFromDB, getFeedTemplateSlotByIdFromDB, updateFeedTemplateSlotToDB, deleteFeedTemplateSlotFromDB } from '../../interfaces/db/live_feed/feed-template-slots.js';
import { createHydrophoneControlToDB, getHydrophoneControlsFromDB, getHydrophoneControlByIdFromDB, updateHydrophoneControlToDB, deleteHydrophoneControlFromDB } from '../../interfaces/db/live_feed/hydrophone-controlls-v2.js';
import { authenticateUser, logUserActivity } from '../auth-platform.js';
import { convertTZ } from '../../utils.js';
import { format } from 'date-fns';

const { Router } = express;
export const feedTemplatesV2ApiRouter = Router();

// Feed Templates
const getFeedTemplates = async (request, response) => {
    try {
        const { farmId, modeId } = request.query;
        const result = await getFeedTemplatesWithDetailsFromDB(farmId, modeId);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

const getFeedTemplate = async (request, response) => {
    try {
        const { id } = request.params;
        if (!id) {
            return response.status(400).send('id is required');
        }
        const result = await getFeedTemplateWithDetailsByIdFromDB(id);
        if (!result) {
            return response.status(404).send('Feed template not found');
        }
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

const createFeedTemplate = async (request, response) => {
    try {
        const { tenantId, farmId, templateName, modeId, mode, feedTypeId, slots, controls, resetTime, isFixed } = request.body;
        if (!tenantId || !farmId || !templateName || !modeId || !mode) {
            return response.status(400).send('tenantId, farmId, templateName, modeId, mode are required');
        }
        const result = await createCompleteFeedTemplateToDB(tenantId, farmId, templateName, modeId, mode, feedTypeId, slots, controls, resetTime, isFixed ?? true);
        response.status(201).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

const updateFeedTemplate = async (request, response) => {
    try {
        const { id } = request.params;
        const { tenantId, farmId, templateName, modeId, mode, feedTypeId, slots, controls, resetTime, isFixed } = request.body;
        if (!id || !tenantId || !farmId || !templateName || !modeId || !mode) {
            return response.status(400).send('id, tenantId, farmId, templateName, modeId, mode are required');
        }
        const result = await updateCompleteFeedTemplateToDB(id, tenantId, farmId, templateName, modeId, mode, feedTypeId, slots, controls, resetTime, isFixed ?? true);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

const updateFeedTemplateName = async (request, response) => {
    try {
        const { id } = request.params;
        const { templateName, resetTime } = request.body;
        if (!id || !templateName) {
            return response.status(400).send('id and templateName are required');
        }
        const result = await updateFeedTemplateNameToDB(id, templateName, resetTime);
        if (!result) {
            return response.status(404).send('Feed template not found');
        }
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

const deleteFeedTemplate = async (request, response) => {
    try {
        const { id } = request.params;
        const { tz } = request.headers;
        if (!id) {
            return response.status(400).send('id is required');
        }

        const currentDateStr = format(tz ? convertTZ(new Date(), tz) : new Date(), 'yyyy-MM-dd');
        const result = await deleteFeedTemplateFromDB(id, currentDateStr);
        if (result.status === 'not_found') return response.status(404).send({ error: 'Feed template not found' });
        if (result.status === 'in_use') return response.status(409).send({ error: 'Template is used in routine templates with future dates', templates: result.templates });

        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

const deleteVersionedFeedTemplate = async (request, response) => {
    try {
        const { id } = request.params;
        const { tz } = request.headers;
        if (!id) return response.status(400).send({ error: 'id is required' });

        const currentDateStr = format(tz ? convertTZ(new Date(), tz) : new Date(), 'yyyy-MM-dd');
        const result = await deleteVersionedFeedTemplateFromDB(id, currentDateStr);
        if (result.status === 'not_found') return response.status(404).send({ error: 'Feed template not found' });
        if (result.status === 'not_a_version') return response.status(400).send({ error: 'Template does not have a parent template' });
        if (result.status === 'in_use') return response.status(409).send({ error: 'Template is used in routine templates with future dates' });

        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

// Feed Template Slots
const getFeedTemplateSlots = async (request, response) => {
    try {
        const { feedTemplateId } = request.query;
        const result = await getFeedTemplateSlotsFromDB(feedTemplateId);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

const getFeedTemplateSlot = async (request, response) => {
    try {
        const { id } = request.params;
        if (!id) {
            return response.status(400).send('id is required');
        }
        const result = await getFeedTemplateSlotByIdFromDB(id);
        if (!result) {
            return response.status(404).send('Feed template slot not found');
        }
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

const createFeedTemplateSlot = async (request, response) => {
    try {
        const { feedTemplateId, feedRatio, startTime, endTime } = request.body;
        if (!feedTemplateId || feedRatio === undefined || startTime === undefined || endTime === undefined) {
            return response.status(400).send('feedTemplateId, feedRatio, startTime, endTime are required');
        }
        const result = await createFeedTemplateSlotToDB(feedTemplateId, feedRatio, startTime, endTime);
        response.status(201).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

const updateFeedTemplateSlot = async (request, response) => {
    try {
        const { id } = request.params;
        const { feedTemplateId, feedRatio, startTime, endTime } = request.body;
        if (!id || !feedTemplateId || feedRatio === undefined || startTime === undefined || endTime === undefined) {
            return response.status(400).send('id, feedTemplateId, feedRatio, startTime, endTime are required');
        }
        const result = await updateFeedTemplateSlotToDB(id, feedTemplateId, feedRatio, startTime, endTime);
        if (!result) {
            return response.status(404).send('Feed template slot not found');
        }
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

const deleteFeedTemplateSlot = async (request, response) => {
    try {
        const { id } = request.params;
        if (!id) {
            return response.status(400).send('id is required');
        }
        const result = await deleteFeedTemplateSlotFromDB(id);
        if (!result) {
            return response.status(404).send('Feed template slot not found');
        }
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

// Hydrophone Controls
const getHydrophoneControls = async (request, response) => {
    try {
        const { feedTemplateId } = request.query;
        const result = await getHydrophoneControlsFromDB(feedTemplateId);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

const getHydrophoneControl = async (request, response) => {
    try {
        const { id } = request.params;
        if (!id) {
            return response.status(400).send('id is required');
        }
        const result = await getHydrophoneControlByIdFromDB(id);
        if (!result) {
            return response.status(404).send('Hydrophone control not found');
        }
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

const createHydrophoneControl = async (request, response) => {
    try {
        const { feedTemplateId, increasePercentage, episodeDuration, breakDuration, initialCycleSpinDuration, initialCycleIntervalDuration, cycleThreshold, callingThreshold, trendDecisionCycles, callingSpinDuration, callingInterval, controlAlgorithm, feedRateDownPercentage, feedRateUpPercentage, controlMode, callingFeedRateOffset } = request.body;
        if (!feedTemplateId || increasePercentage === undefined || episodeDuration === undefined || breakDuration === undefined || initialCycleSpinDuration === undefined || initialCycleIntervalDuration === undefined || cycleThreshold === undefined || callingThreshold === undefined || trendDecisionCycles === undefined || callingSpinDuration === undefined || callingInterval === undefined || !controlAlgorithm) {
            return response.status(400).send('All fields are required');
        }
        const result = await createHydrophoneControlToDB(feedTemplateId, increasePercentage, episodeDuration, breakDuration, initialCycleSpinDuration, initialCycleIntervalDuration, cycleThreshold, callingThreshold, trendDecisionCycles, callingSpinDuration, callingInterval, controlAlgorithm, feedRateDownPercentage ?? 0, feedRateUpPercentage ?? 0, controlMode ?? 'custom', callingFeedRateOffset ?? 0);
        response.status(201).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

const updateHydrophoneControl = async (request, response) => {
    try {
        const { id } = request.params;
        const { feedTemplateId, increasePercentage, episodeDuration, breakDuration, initialCycleSpinDuration, initialCycleIntervalDuration, cycleThreshold, callingThreshold, trendDecisionCycles, callingSpinDuration, callingInterval, controlAlgorithm, feedRateDownPercentage, feedRateUpPercentage, controlMode, callingFeedRateOffset } = request.body;
        if (!id || !feedTemplateId || increasePercentage === undefined || episodeDuration === undefined || breakDuration === undefined || initialCycleSpinDuration === undefined || initialCycleIntervalDuration === undefined || cycleThreshold === undefined || callingThreshold === undefined || trendDecisionCycles === undefined || callingSpinDuration === undefined || callingInterval === undefined || !controlAlgorithm) {
            return response.status(400).send('id and all fields are required');
        }
        const result = await updateHydrophoneControlToDB(id, feedTemplateId, increasePercentage, episodeDuration, breakDuration, initialCycleSpinDuration, initialCycleIntervalDuration, cycleThreshold, callingThreshold, trendDecisionCycles, callingSpinDuration, callingInterval, controlAlgorithm, feedRateDownPercentage ?? 0, feedRateUpPercentage ?? 0, controlMode ?? 'custom', callingFeedRateOffset ?? 0);
        if (!result) {
            return response.status(404).send('Hydrophone control not found');
        }
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

const deleteHydrophoneControl = async (request, response) => {
    try {
        const { id } = request.params;
        if (!id) {
            return response.status(400).send('id is required');
        }
        const result = await deleteHydrophoneControlFromDB(id);
        if (!result) {
            return response.status(404).send('Hydrophone control not found');
        }
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

feedTemplatesV2ApiRouter.get('/templates', getFeedTemplates);
feedTemplatesV2ApiRouter.get('/templates/:id', getFeedTemplate);
feedTemplatesV2ApiRouter.post('/templates', authenticateUser, logUserActivity, createFeedTemplate);
feedTemplatesV2ApiRouter.put('/templates/:id', authenticateUser, logUserActivity, updateFeedTemplate);
feedTemplatesV2ApiRouter.delete('/templates/:id', authenticateUser, logUserActivity, deleteFeedTemplate);
feedTemplatesV2ApiRouter.delete('/templates/:id/version', authenticateUser, logUserActivity, deleteVersionedFeedTemplate);
feedTemplatesV2ApiRouter.put('/templates/:id/name', authenticateUser, logUserActivity, updateFeedTemplateName);

feedTemplatesV2ApiRouter.get('/slots', getFeedTemplateSlots);
feedTemplatesV2ApiRouter.get('/slots/:id', getFeedTemplateSlot);
feedTemplatesV2ApiRouter.post('/slots', authenticateUser, logUserActivity, createFeedTemplateSlot);
feedTemplatesV2ApiRouter.put('/slots/:id', authenticateUser, logUserActivity, updateFeedTemplateSlot);
feedTemplatesV2ApiRouter.delete('/slots/:id', authenticateUser, logUserActivity, deleteFeedTemplateSlot);

feedTemplatesV2ApiRouter.get('/hydrophone-controls', getHydrophoneControls);
feedTemplatesV2ApiRouter.get('/hydrophone-controls/:id', getHydrophoneControl);
feedTemplatesV2ApiRouter.post('/hydrophone-controls', authenticateUser, logUserActivity, createHydrophoneControl);
feedTemplatesV2ApiRouter.put('/hydrophone-controls/:id', authenticateUser, logUserActivity, updateHydrophoneControl);
feedTemplatesV2ApiRouter.delete('/hydrophone-controls/:id', authenticateUser, logUserActivity, deleteHydrophoneControl);
