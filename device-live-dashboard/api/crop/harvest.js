import { nanoid } from 'nanoid';
import {
    getHarvestByCropIdFromDB,
    createHarvestInDB,
    updateHarvestInDB,
    deleteHarvestInDB
} from '../../interfaces/db/postgres/crop/harvest.js';
import { logger } from '../../interfaces/logger.js';

// GET /harvest?cropId=
export const getHarvest = async (request, response) => {
    try {
        const { cropId } = request.query;

        if (!cropId) {
            return response.status(400).json({
                success: false,
                error: "cropId is required"
            });
        }

        const result = await getHarvestByCropIdFromDB(cropId);
        response.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

// POST /harvest
export const createHarvest = async (request, response) => {
    try {
        const {
            cropId,
            name,
            harvestedType,
            harvestedWeight,
            harvestedShrimp,
            abw,
            fcr,
            survivalRate,
            tcf,
            date,
            createdDateTime,
            attachedVehicle,
            gpsLocation,
            imageId,
            imageUrl,
            remarks,
            sizeVariation
        } = request.body;

        if (!cropId) {
            return response.status(400).json({
                success: false,
                error: "Missing required field: cropId"
            });
        }

        const id = nanoid();

        const result = await createHarvestInDB({
            id,
            cropId,
            name,
            harvestedType,
            harvestedWeight,
            harvestedShrimp,
            abw,
            fcr,
            survivalRate,
            tcf,
            date,
            createdDateTime,
            attachedVehicle,
            gpsLocation,
            imageId,
            imageUrl,
            remarks,
            sizeVariation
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

// PUT /harvest/:id
export const updateHarvest = async (request, response) => {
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

        const result = await updateHarvestInDB(id, updateFields);

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Harvest entry not found"
            });
        }

        response.status(200).json({
            success: true,
            message: "Harvest entry updated successfully",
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

// DELETE /harvest/:id
export const deleteHarvest = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id) {
            return response.status(400).json({
                success: false,
                error: "ID is required"
            });
        }

        const result = await deleteHarvestInDB(id);

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Harvest entry not found"
            });
        }

        response.status(200).json({
            success: true,
            message: "Harvest entry deleted successfully",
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
