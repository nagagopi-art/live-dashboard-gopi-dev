import { nanoid } from 'nanoid';
import {
    getStockingByCropIdFromDB,
    createStockingInDB,
    updateStockingInDB,
    deleteStockingFromDB
} from '../../interfaces/db/postgres/crop/stocking.js';
import { logger } from '../../interfaces/logger.js';

// GET /stocking?cropId=
export const getStocking = async (request, response) => {
    try {
        const { cropId } = request.query;

        if (!cropId) {
            return response.status(400).json({
                success: false,
                error: "cropId is required"
            });
        }

        const result = await getStockingByCropIdFromDB(cropId);

        response.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

// POST /stocking
export const createStocking = async (request, response) => {
    try {
        const {
            cropId,
            name,
            stockingDate,
            totalTransferredCount,
            totalTransferredWeight,
            averageAbw,
            units,
            isDirectStocking,
            hectares,
            shiftedFromPondId,
            shiftedFromCropId
        } = request.body;

        if (!cropId) {
            return response.status(400).json({
                success: false,
                error: "Missing required field: cropId"
            });
        }

        const id = nanoid();

        const result = await createStockingInDB({
            id,
            cropId,
            name,
            stockingDate,
            totalTransferredCount,
            totalTransferredWeight,
            averageAbw,
            units,
            isDirectStocking,
            hectares,
            shiftedFromPondId,
            shiftedFromCropId
        });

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

// PUT /stocking/:id
export const updateStocking = async (request, response) => {
    try {
        const { id } = request.params;
        const updateFields = request.body;

        if (!id) {
            return response.status(400).json({
                success: false,
                error: "ID is required"
            });
        }

        if (!updateFields || Object.keys(updateFields).length === 0) {
            return response.status(400).json({
                success: false,
                error: "At least one field is required for update"
            });
        }

        const result = await updateStockingInDB(id, updateFields);

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Stocking entry not found"
            });
        }

        response.status(200).json({
            success: true,
            message: "Stocking entry updated successfully",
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

// DELETE /stocking/:id
export const deleteStocking = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id) {
            return response.status(400).json({
                success: false,
                error: "ID is required"
            });
        }

        const result = await deleteStockingFromDB(id);

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Stocking entry not found"
            });
        }

        response.status(200).json({
            success: true,
            message: "Stocking entry deleted successfully",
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