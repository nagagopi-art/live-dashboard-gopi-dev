import express from 'express';
import {
    getPondPreparationsByFarmIdFromDB,
    bulkUpsertPondPreparationsFromDB,
    deactivatePondPreparationsByFarmIdFromDB
} from '../interfaces/db/pond_preparation.js';
import { logger } from '../interfaces/logger.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';

const { Router } = express;
export const pondPreparationApiRouter = Router();

const getPondPreparationsByFarmId = async (request, response) => {
    try {
        const { farmId } = request.params;

        if (!farmId) {
            return response.status(400).json({
                success: false,
                message: 'Farm ID is required'
            });
        }

        const pondPreparations = await getPondPreparationsByFarmIdFromDB(farmId);

        response.json(pondPreparations);

    } catch (error) {
        logger.error(`Error getting pond preparations by farm ID: ${error.message}`);
        response.status(500).json({
            success: false,
            message: 'Failed to retrieve pond preparations',
            error: error.message
        });
    }
};

const bulkUpsertPondPreparations = async (request, response) => {
    try {
        const pondPreparations = request.body;

        if (!Array.isArray(pondPreparations) || pondPreparations.length === 0) {
            return response.status(400).json({
                success: false,
                message: 'Request body must be a non-empty array of pond preparation objects'
            });
        }

        // Validate each pond preparation record
        for (let i = 0; i < pondPreparations.length; i++) {
            const prep = pondPreparations[i];
            if (!prep.pondId || !prep.pondName || !prep.farmId) {
                return response.status(400).json({
                    success: false,
                    message: `Record at index ${i}: pondId, pondName, and farmId are required`
                });
            }
        }

        await bulkUpsertPondPreparationsFromDB(pondPreparations);

        response.json({
            success: true,
            message: `Successfully processed pond preparation records`
        });

    } catch (error) {
        logger.error(`Error in bulk upsert pond preparations: ${error.message}`);
        response.status(500).json({
            success: false,
            message: 'Failed to upsert pond preparations',
            error: error.message
        });
    }
};

const deactivatePondPreparationsByFarmId = async (request, response) => {
    try {
        const { farmId } = request.params;

        if (!farmId) {
            return response.status(400).json({
                success: false,
                message: 'Farm ID is required'
            });
        }

        const result = await deactivatePondPreparationsByFarmIdFromDB(farmId);

        response.json(result);

    } catch (error) {
        logger.error(`Error deactivating pond preparations by farm ID: ${error.message}`);
        response.status(500).json({
            success: false,
            message: 'Failed to deactivate pond preparations',
            error: error.message
        });
    }
};

// Register all routes
pondPreparationApiRouter.get('/farm/:farmId', getPondPreparationsByFarmId);
pondPreparationApiRouter.post('/bulkUpsert', authenticateUser, logUserActivity, bulkUpsertPondPreparations);
pondPreparationApiRouter.put('/deactivate/farm/:farmId', authenticateUser, logUserActivity, deactivatePondPreparationsByFarmId);

export default pondPreparationApiRouter;
