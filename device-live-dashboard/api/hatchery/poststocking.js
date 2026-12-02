// poststocking.js
import express from 'express';
const { Router } = express;
import {
    createPoststockingInDB,
    getAllPoststockingFromDB,
    getPoststockingByIdFromDB,
    updatePoststockingInDB,
    deletePoststockingFromDB
} from '../../interfaces/db/hatchery/poststocking.js';
import { logger } from '../../interfaces/logger.js';

// API to create a new poststocking entry
export const createPoststocking = async (request, response) => {
    try {
        const {
            date, pondId, pondName, farmId, noOfPcsPerHappa,
            happa1Count, happa2Count, totalCount, survivalRate, cycleId, epoch
        } = request.body;

        if (!date || !pondId || !pondName || !farmId || noOfPcsPerHappa === undefined ||
            happa1Count === undefined || happa2Count === undefined || totalCount === undefined ||
            survivalRate === undefined || !cycleId || !epoch) {
            return response.status(400).json({
                success: false,
                error: "Missing required fields: date, pondId, pondName, farmId, noOfPcsPerHappa, happa1Count, happa2Count, totalCount, survivalRate, cycleId, epoch"
            });
        }

        const result = await createPoststockingInDB(
            date, pondId, pondName, farmId, noOfPcsPerHappa,
            happa1Count, happa2Count, totalCount, survivalRate, cycleId, epoch
        );

        response.status(200).json({
            success: true,
            message: "Poststocking entry created successfully",
            data: result
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

// API to get all poststocking entries with filters
export const getPoststocking = async (request, response) => {
    try {
        const { farmId, pondId } = request.query;

        if (!farmId && !pondId) {
            return response.status(400).json({
                success: false,
                error: "Either farmId or pondId is required"
            });
        }

        const result = await getAllPoststockingFromDB(farmId, pondId);

        response.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

// API to get poststocking entry by ID
export const getPoststockingById = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id || isNaN(id)) {
            return response.status(400).json({
                success: false,
                error: "Valid ID is required"
            });
        }

        const result = await getPoststockingByIdFromDB(parseInt(id));

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Poststocking entry not found"
            });
        }

        response.status(200).json({
            success: true,
            data: result
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

// API to update poststocking entry
export const updatePoststocking = async (request, response) => {
    try {
        const { id } = request.params;
        const updateFields = request.body;

        if (!id || isNaN(id)) {
            return response.status(400).json({
                success: false,
                error: "Valid ID is required"
            });
        }

        // Check if at least one field is provided for update
        if (!updateFields || Object.keys(updateFields).length === 0) {
            return response.status(400).json({
                success: false,
                error: "At least one field is required for update"
            });
        }

        const result = await updatePoststockingInDB(parseInt(id), updateFields);

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Poststocking entry not found"
            });
        }

        response.status(200).json({
            success: true,
            message: "Poststocking entry updated successfully",
            data: result
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

// API to delete poststocking entry
export const deletePoststocking = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id || isNaN(id)) {
            return response.status(400).json({
                success: false,
                error: "Valid ID is required"
            });
        }

        const result = await deletePoststockingFromDB(parseInt(id));

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Poststocking entry not found"
            });
        }

        response.status(200).json({
            success: true,
            message: "Poststocking entry deleted successfully",
            data: result
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

