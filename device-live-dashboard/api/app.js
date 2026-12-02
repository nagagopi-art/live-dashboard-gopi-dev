import express from 'express';
import { createNetworkLogToDB, getLatestNetworlogsFromDB } from '../interfaces/db/device.js';
import { format } from '../utils.js';
import { getAppuploadedImagesFromDB, getAppVersionFromDB, upsertAppVersionToDB } from '../interfaces/db/app.js';
import { logger } from '../interfaces/logger.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';
const { Router } = express;
export const appApiRouter = Router();

// ...existing code...

const upsertAppVersion = async (request, response) => {
    try {
        const { platform, version } = request.body;

        if (!platform || !version) {
            return response.status(400).send({
                error: 'Missing required fields: platform and version'
            });
        }

        if (!['android', 'ios','web'].includes(platform.toLowerCase())) {
            return response.status(400).send({
                error: 'Platform must be either "android" or "ios"'
            });
        }

        const result = await upsertAppVersionToDB(
            platform.toLowerCase(), 
            version 
        );
        
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send('Internal server error');
    }
};

const getAppVersion = async (request, response) => {
    try {
        const { platform } = request.query;
        
        if (platform && !['android', 'ios'].includes(platform.toLowerCase())) {
            return response.status(400).send({
                error: 'Platform must be either "android" or "ios"'
            });
        }

        const result = await getAppVersionFromDB(platform?.toLowerCase());
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send('Internal server error');
    }
};

const getAppUploadedImages = async (request, response) => {
    try {
        const { pondId,farmId,imageSource="" ,startDate="",endDate="" } = request.query;
        
        if (!(pondId || farmId)|| !imageSource || !startDate || !endDate) {
            return response.status(400).send({
                error: 'pondId or  farmId are required and imageSource is required and startDate and endDate are required'
            });
        }

        const result = await getAppuploadedImagesFromDB(pondId,farmId,imageSource,startDate,endDate);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send('Internal server error');
    }
};


// Add routes
appApiRouter.post('/upsertAppVersion', authenticateUser, logUserActivity, upsertAppVersion);
appApiRouter.get('/getAppVersion', getAppVersion); 
appApiRouter.get('/getAppUploadedImages', getAppUploadedImages); 