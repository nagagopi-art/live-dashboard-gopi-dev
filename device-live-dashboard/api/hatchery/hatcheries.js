import * as hatcheryDB from '../../interfaces/db/hatchery/hatcheries.js';
import { logger } from '../../interfaces/logger.js';

export const getHatcheryHierarchy = async (request, response) => {
    try {
        const result = await hatcheryDB.getAllHatcheriesFromDB();

        // The result already contains the success and data fields
        response.status(200).json(result);
    } catch (error) {
        logger.error(`Error in getHatcheries: ${error.message}`);
        response.status(500).json({
            success: false,
            message: 'Failed to fetch hatcheries'
        });
    }
};

export const createHatcheryHierarchy = async (request, response) => {
    try {
        const { hatcheryName, units } = request.body;

        // Validate required fields
        if (!hatcheryName || !units || typeof units !== 'object') {
            return response.status(400).json({
                success: false,
                message: 'Missing required fields: hatcheryName and units are required'
            });
        }

        // Validate units structure
        for (const [unitName, unitData] of Object.entries(units)) {
            if (!unitData.sections || typeof unitData.sections !== 'object') {
                return response.status(400).json({
                    success: false,
                    message: `Invalid structure: unit '${unitName}' must have sections object`
                });
            }

            for (const [sectionName, tanks] of Object.entries(unitData.sections)) {
                if (!Array.isArray(tanks)) {
                    return response.status(400).json({
                        success: false,
                        message: `Invalid structure: section '${sectionName}' must have tanks as array`
                    });
                }
            }
        }

        const result = await hatcheryDB.createHatcheryHierarchyFromDB({ hatcheryName, units });

        response.status(200).json(result);
    } catch (error) {
        logger.error(`Error creating hatchery hierarchy: ${error.message}`);
        response.status(500).json({
            success: false,
            message: 'Failed to create hatchery hierarchy',
            error: process.env.NODE_ENV === 'development' ? error.message : undefined
        });
    }
};

export const updateTimeLineSessionInCrops = async (request, response) => {
    try {

        const sessionDetails = await hatcheryDB.getHatcherySessionDataFromDB();

        console.log('Session Details fetched for updating timeline sessions:', sessionDetails);

        // Update the session details in the crops table
        for (const session of sessionDetails) {
            const { sessionId, pondId } = session;

            await hatcheryDB.updateCropSessionInDB(sessionId, pondId);
        }

        response.status(200).json({
            success: true,
            message: 'Timeline sessions updated successfully'
        });
    } catch (error) {
        logger.error(`Error updating timeline sessions: ${error.message}`);
        response.status(500).json({
            success: false,
            message: 'Failed to update timeline sessions',
            error: process.env.NODE_ENV === 'development' ? error.message : undefined
        });
    }
};


export const getPondHatcheryTimeline = async (request, response) => {
    try {

        const { sessionId } = request.params;
        console.log('Fetching pond hatchery timeline for sessionId:', sessionId);
        if (!sessionId) {
            return response.status(400).json({
                success: false,
                message: 'Missing required parameter: sessionId'
            });
        }

        const [pondTransferResult, tankTimelineResult] = await Promise.all([
            hatcheryDB.getPondTransferForTimelineFromDB(sessionId),
            hatcheryDB.getTankTimelineFromDB(sessionId)
        ]);

        response.status(200).json({
            success: true,
            data: {
                pondTransfers: pondTransferResult['obj'],
                tankTimeline: tankTimelineResult['result']
            }
        });
    } catch (error) {
        logger.error(`Error fetching pond hatchery timeline: ${error.message}`);
        response.status(500).json({
            success: false,
            message: 'Failed to fetch pond hatchery timeline',
        });
    }
};