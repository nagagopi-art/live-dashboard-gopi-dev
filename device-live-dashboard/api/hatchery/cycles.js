import {
    createCycleInDB,
    getAllCyclesFromDB,
    getCycleByIdFromDB,
    updateCycleInDB,
    deleteCycleFromDB,
} from '../../interfaces/db/hatchery/cycles.js';
import { logger } from '../../interfaces/logger.js';

export const createCycle = async (request, response) => {
    try {
        const { name, year, status } = request.body;

        if (!name || year === undefined) {
            return response.status(400).json({
                success: false,
                error: "Missing required fields: name and year are required"
            });
        }

        const result = await createCycleInDB(name, year, status);
        response.status(200).json({ message: "success", data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({ success: false, error: "Internal server error" });
    }
};

export const getCycles = async (request, response) => {
    try {
        const { year, status } = request.query;
        const result = await getAllCyclesFromDB(year, status);
        response.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({ success: false, error: "Internal server error" });
    }
};

export const getCycleById = async (request, response) => {
    try {
        const { id } = request.params;
        const result = await getCycleByIdFromDB(id);

        if (!result) {
            return response.status(404).json({ success: false, error: "Cycle not found" });
        }

        response.status(200).json({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({ success: false, error: "Internal server error" });
    }
};

export const updateCycle = async (request, response) => {
    try {
        const { id } = request.params;
        const updateFields = request.body;

        if (!updateFields || Object.keys(updateFields).length === 0) {
            return response.status(400).json({
                success: false,
                error: "At least one field is required for update"
            });
        }

        const result = await updateCycleInDB(id, updateFields);

        if (!result) {
            return response.status(404).json({ success: false, error: "Cycle not found" });
        }

        response.status(200).json({
            success: true,
            message: "Cycle updated successfully",
            data: result
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({ success: false, error: "Internal server error" });
    }
};

export const deleteCycle = async (request, response) => {
    try {
        const { id } = request.params;
        const result = await deleteCycleFromDB(id);

        if (!result) {
            return response.status(404).json({ success: false, error: "Cycle not found" });
        }

        response.status(200).json({
            success: true,
            message: "Cycle deleted successfully",
            data: result
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({ success: false, error: "Internal server error" });
    }
};
