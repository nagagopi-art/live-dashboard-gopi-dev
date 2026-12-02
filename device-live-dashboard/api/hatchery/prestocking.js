// prestocking.js
import express from 'express';
import {
    createPrestockingInDB,
    getAllPrestockingFromDB,
    getPrestockingByIdFromDB,
    updatePrestockingInDB,
    deletePrestockingFromDB
} from '../../interfaces/db/hatchery/prestocking.js';
import { logger } from '../../interfaces/logger.js';

// API to create a new prestocking entry
export const createPrestocking = async (request, response) => {
    try {
        const {
            date, pondId, pondName, farmId, noOfPcsPerHappa,
            countAfter, survivalRate, cycleId, epoch
        } = request.body;

        if (!date || !pondId || !pondName || !farmId || noOfPcsPerHappa === undefined ||
            countAfter === undefined || survivalRate === undefined || !cycleId || !epoch) {
            return response.status(400).json({
                success: false,
                error: "Missing required fields: date, pondId, pondName, farmId, noOfPcsPerHappa, countAfter, survivalRate, cycleId, epoch"
            });
        }

        const result = await createPrestockingInDB(
            date, pondId, pondName, farmId, noOfPcsPerHappa,
            countAfter, survivalRate, cycleId, epoch
        );

        response.status(200).json({
            message: "success",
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

// API to get all prestocking entries with filters
export const getPrestocking = async (request, response) => {
    try {
        const { farmId, pondId } = request.query;

        if (!farmId && !pondId) {
            return response.status(400).json({
                success: false,
                error: "Either farmId or pondId is required"
            });
        }

        const result = await getAllPrestockingFromDB(farmId, pondId);

        response.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

// API to get prestocking entry by ID
export const getPrestockingById = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id || isNaN(id)) {
            return response.status(400).json({
                success: false,
                error: "Valid ID is required"
            });
        }

        const result = await getPrestockingByIdFromDB(parseInt(id));

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Prestocking entry not found"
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

// API to update prestocking entry
export const updatePrestocking = async (request, response) => {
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

        const result = await updatePrestockingInDB(parseInt(id), updateFields);

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Prestocking entry not found"
            });
        }

        response.status(200).json({
            success: true,
            message: "Prestocking entry updated successfully",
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

// API to delete prestocking entry
export const deletePrestocking = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id || isNaN(id)) {
            return response.status(400).json({
                success: false,
                error: "Valid ID is required"
            });
        }

        const result = await deletePrestockingFromDB(parseInt(id));

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Prestocking entry not found"
            });
        }

        response.status(200).json({
            success: true,
            message: "Prestocking entry deleted successfully",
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
