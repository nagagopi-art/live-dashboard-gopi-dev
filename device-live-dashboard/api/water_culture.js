import express from 'express';
import {
    getWaterCulturesByFarmIdFromDB,
    bulkUpsertWaterCulturesFromDB,
    deactivateWaterCulturesByFarmIdFromDB
} from '../interfaces/db/water_culture.js';
import { logger } from '../interfaces/logger.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';

const { Router } = express;
export const waterCultureApiRouter = Router();

const getWaterCulturesByFarmId = async (request, response) => {
    try {
        const { farmId } = request.params;

        if (!farmId) {
            return response.status(400).json({
                success: false,
                message: 'Farm ID is required'
            });
        }

        const waterCultures = await getWaterCulturesByFarmIdFromDB(farmId);

        response.json(waterCultures);

    } catch (error) {
        logger.error(`Error getting water cultures by farm ID: ${error.message}`);
        response.status(500).json({
            success: false,
            message: 'Failed to retrieve water cultures',
            error: error.message
        });
    }
};

const bulkUpsertWaterCultures = async (request, response) => {
    try {
        const waterCultures = request.body;

        if (!Array.isArray(waterCultures) || waterCultures.length === 0) {
            return response.status(400).json({
                success: false,
                message: 'Request body must be a non-empty array of water culture objects'
            });
        }

        // Validate each water culture record
        for (let i = 0; i < waterCultures.length; i++) {
            const culture = waterCultures[i];
            if (!culture.pondId || !culture.pondName || !culture.farmId) {
                return response.status(400).json({
                    success: false,
                    message: `Record at index ${i}: pondId, pondName, and farmId are required`
                });
            }
        }

        await bulkUpsertWaterCulturesFromDB(waterCultures);

        response.json({
            success: true,
            message: `Successfully processed water culture records`
        });

    } catch (error) {
        logger.error(`Error in bulk upsert water cultures: ${error.message}`);
        response.status(500).json({
            success: false,
            message: 'Failed to upsert water cultures',
            error: error.message
        });
    }
};

const deactivateWaterCulturesByFarmId = async (request, response) => {
    try {
        const { farmId } = request.params;

        if (!farmId) {
            return response.status(400).json({
                success: false,
                message: 'Farm ID is required'
            });
        }

        const result = await deactivateWaterCulturesByFarmIdFromDB(farmId);

        response.json(result);

    } catch (error) {
        logger.error(`Error deactivating water cultures by farm ID: ${error.message}`);
        response.status(500).json({
            success: false,
            message: 'Failed to deactivate water cultures',
            error: error.message
        });
    }
};

// Register all routes
waterCultureApiRouter.get('/farm/:farmId', getWaterCulturesByFarmId);
waterCultureApiRouter.post('/bulkUpsert', authenticateUser, logUserActivity, bulkUpsertWaterCultures);
waterCultureApiRouter.put('/deactivate/farm/:farmId', authenticateUser, logUserActivity, deactivateWaterCulturesByFarmId);

export default waterCultureApiRouter;
