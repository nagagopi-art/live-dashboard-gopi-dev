// hatchery batches.js
import {
    createHatcheryBatchInDB,
    createHatcheryBatchV2InDB,
    updateHatcheryBatchV2InDB,
    getHatcheryBatchV2ByIdFromDB,
    getBatchBucketSummariesFromDB,
    getAllHatcheryBatchesFromDB,
    getAllHatcheryBatchesWithTanksFromDB,
    getHatcheryBatchByIdFromDB,
    updateHatcheryBatchInDB,
    deleteHatcheryBatchFromDB
} from '../../interfaces/db/hatchery/batches.js';
import { logger } from '../../interfaces/logger.js';
import { generateHatcheryBatchV2ExcelReport } from '../../excel-templates.js';

// API to create a new hatchery batch
export const createHatcheryBatch = async (request, response) => {
    try {
        const { name, quantity, epoch, genetics, epochDate, cycleId, cycleName } = request.body;

        if (!name || quantity === undefined || !epoch || !genetics || !epochDate) {
            return response.status(400).json({
                success: false,
                error: "Missing required fields: name, quantity, epoch, genetics, and epochDate are required"
            });
        }

        const result = await createHatcheryBatchInDB(
            name, quantity, epoch, genetics, epochDate, cycleId, cycleName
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

export const createHatcheryBatchV2 = async (request, response) => {
    try {
        const result = await createHatcheryBatchV2InDB(request.body);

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

// API to update a V2 hatchery batch (partial; buckets replaced if sent)
export const updateHatcheryBatchV2 = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id) {
            return response.status(400).json({
                success: false,
                error: "Valid ID is required"
            });
        }

        if (!request.body || Object.keys(request.body).length === 0) {
            return response.status(400).json({
                success: false,
                error: "At least one field is required for update"
            });
        }

        const result = await updateHatcheryBatchV2InDB(id, request.body);

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Hatchery batch not found"
            });
        }

        response.status(200).json({
            success: true,
            message: "Hatchery batch updated successfully",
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

export const getHatcheryBatchV2ById = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id) {
            return response.status(400).json({
                success: false,
                error: "Valid ID is required"
            });
        }

        const result = await getHatcheryBatchV2ByIdFromDB(id);

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Hatchery batch not found"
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

export const getHatcheryBatchV2Buckets = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id) {
            return response.status(400).json({
                success: false,
                error: "Valid ID is required"
            });
        }

        const buckets = await getBatchBucketSummariesFromDB(id);

        response.status(200).json({
            success: true,
            data: buckets
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

// API to download a V2 batch as the "Nauplii Receiving Details" Excel report
export const downloadHatcheryBatchV2Report = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id) {
            return response.status(400).json({
                success: false,
                error: "Valid ID is required"
            });
        }

        const batch = await getHatcheryBatchV2ByIdFromDB(id);

        if (!batch) {
            return response.status(404).json({
                success: false,
                error: "Hatchery batch not found"
            });
        }

        await generateHatcheryBatchV2ExcelReport(response, batch);
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

// API to get all hatchery batches
export const getHatcheryBatches = async (request, response) => {
    try {
        const { isActive } = request.query;
        const result = await getAllHatcheryBatchesFromDB(isActive);

        response.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

// API to get hatchery batch by ID
export const getHatcheryBatchById = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id) {
            return response.status(400).json({
                success: false,
                error: "Valid ID is required"
            });
        }

        const result = await getHatcheryBatchByIdFromDB(id);

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Hatchery batch not found"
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

// API to update hatchery batch
export const updateHatcheryBatch = async (request, response) => {
    try {
        const { id } = request.params;
        const updateFields = request.body;

        if (!id) {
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

        const result = await updateHatcheryBatchInDB(id, updateFields);

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Hatchery batch not found"
            });
        }

        response.status(200).json({
            success: true,
            message: "Hatchery batch updated successfully",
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

// API to get all hatchery batches with LRT and NRT tank hierarchy
export const getHatcheryBatchesWithTanks = async (request, response) => {
    try {
        const { isActive } = request.query;
        const result = await getAllHatcheryBatchesWithTanksFromDB(isActive);

        response.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

// API to delete hatchery batch
export const deleteHatcheryBatch = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id) {
            return response.status(400).json({
                success: false,
                error: "Valid ID is required"
            });
        }

        const result = await deleteHatcheryBatchFromDB(id);

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Hatchery batch not found"
            });
        }

        response.status(200).json({
            success: true,
            message: "Hatchery batch deleted successfully",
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
