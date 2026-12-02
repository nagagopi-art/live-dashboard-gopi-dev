// seed_quality_check.js
import express from 'express';
const { Router } = express;
import {
    createSeedQualityCheckInDB,
    getAllSeedQualityCheckFromDB,
    getSeedQualityCheckByIdFromDB,
    updateSeedQualityCheckInDB,
    deleteSeedQualityCheckFromDB
} from '../../interfaces/db/hatchery/seed_quality_check.js';
import { logger } from '../../interfaces/logger.js';
import { generateSeedQualityCheckExcelReport } from '../../excel-templates.js';

// API to create a new seed quality check entry
export const createSeedQualityCheck = async (request, response) => {
    try {
        const {
            date, tankId, tankName, tankTransferId, batchId, batchName, farmId, plStage, totalPlCount,
            avgBodyLength, avgBodyWeight, standardDeviation, coefficientVariation,
            imgUrl, jsonUrl
        } = request.body;

        // Validate required fields
        if (!date || !tankId) {
            return response.status(400).json({
                success: false,
                error: "Missing required fields: date, tankId"
            });
        }

        const result = await createSeedQualityCheckInDB(
            date, tankId, tankName, tankTransferId, batchId, batchName, farmId, plStage, totalPlCount,
            avgBodyLength, avgBodyWeight, standardDeviation, coefficientVariation,
            imgUrl, jsonUrl
        );

        response.status(200).json({
            success: true,
            message: "Seed quality check entry created successfully",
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

// API to get all seed quality check entries with filters
export const getSeedQualityCheck = async (request, response) => {
    try {
        const { farmId, startDate, endDate, isTested } = request.query;

        // Validate query parameters
        if (!farmId || !isTested) {
            return response.status(400).json({
                success: false,
                error: "Missing required query parameters: farmId, isTested"
            });
        }

        const result = await getAllSeedQualityCheckFromDB(farmId, isTested, startDate, endDate);

        response.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

// API to get seed quality check entry by ID
export const getSeedQualityCheckById = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id || isNaN(id)) {
            return response.status(400).json({
                success: false,
                error: "Valid ID is required"
            });
        }

        const result = await getSeedQualityCheckByIdFromDB(parseInt(id));

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Seed quality check entry not found"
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

// API to update seed quality check entry
export const updateSeedQualityCheck = async (request, response) => {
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

        const result = await updateSeedQualityCheckInDB(parseInt(id), updateFields);

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Seed quality check entry not found"
            });
        }

        response.status(200).json({
            success: true,
            message: "Seed quality check entry updated successfully"
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

// API to delete seed quality check entry
export const deleteSeedQualityCheck = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id || isNaN(id)) {
            return response.status(400).json({
                success: false,
                error: "Valid ID is required"
            });
        }

        const result = await deleteSeedQualityCheckFromDB(parseInt(id));

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Seed quality check entry not found"
            });
        }

        response.status(200).json({
            success: true,
            message: "Seed quality check entry deleted successfully",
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

// API to export seed quality check entries to Excel
export const exportSeedQualityCheckToExcel = async (request, response) => {
    try {
        const { farmId, startDate, endDate } = request.query;

        // Validate required parameters
        if (!farmId) {
            return response.status(400).json({
                success: false,
                error: "Missing required query parameter: farmId"
            });
        }

        // Get only tested entries (isTested = true)
        const isTested = 'true';
        const result = await getAllSeedQualityCheckFromDB(farmId, isTested, startDate, endDate);

        if (!result || result.length === 0) {
            return response.status(404).json({
                success: false,
                error: "No tested seed quality check entries found for the specified criteria"
            });
        }

        // Extract farm name from first record if available
        const farmName = farmId;

        // Generate and send Excel file
        await generateSeedQualityCheckExcelReport(response, result, farmName);
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};
