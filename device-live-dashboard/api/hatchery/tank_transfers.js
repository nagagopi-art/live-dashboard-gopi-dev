// hatchery tank_transfers.js
import {
    createTankTransferInDB,
    getAllTankTransfersFromDB,
    getTankTransferByIdFromDB,
    updateTankTransferInDB,
    deleteTankTransferFromDB,
    getTankTransferSourcesFromDB,
    checkIsTankActive
} from '../../interfaces/db/hatchery/tank_transfers.js';
import { logger } from '../../interfaces/logger.js';

// API to create a new tank transfer
export const createTankTransfer = async (request, response) => {
    try {
        const transferData = request.body;
        const {
            tankType,
            tankId,
            tankName,
            quantity,
            stockingDate,
            stockingStage
        } = transferData;

        // Check if tank is active
        const isActive = await checkIsTankActive(tankId);
        if (isActive) {
            return response.status(400).json({
                error: `Tank with ID ${tankId} is Active`
            });
        }

        // Validate required fields
        if (!tankType || !tankId || !tankName || quantity === undefined || !stockingDate || !stockingStage) {
            return response.status(400).json({
                success: false,
                error: "Missing required fields: tankType, tankId, tankName, quantity, stockingDate, and stockingStage are required"
            });
        }

        // Validate tank type
        if (!['LRT', 'NRT'].includes(tankType)) {
            return response.status(400).json({
                success: false,
                error: "tankType must be either 'LRT' or 'NRT'"
            });
        }

        // For LRT transfers, validate batch information
        if (tankType === 'LRT') {
            const { batchId, batchName } = transferData;
            if (!batchId || !batchName) {
                return response.status(400).json({
                    success: false,
                    error: "LRT transfers require batchId and batchName"
                });
            }
        }

        // bucketIndex (which nauplii bucket of the batch was used) is optional, but
        // when supplied must be a non-negative integer.
        const { bucketIndex } = transferData;
        if (bucketIndex !== undefined && bucketIndex !== null &&
            (!Number.isInteger(bucketIndex) || bucketIndex < 0)) {
            return response.status(400).json({
                success: false,
                error: "bucketIndex must be a non-negative integer"
            });
        }

        // For NRT transfers, validate transfers array
        if (tankType === 'NRT') {
            const { sources } = transferData;
            if (!sources || !Array.isArray(sources) || sources.length === 0) {
                return response.status(400).json({
                    success: false,
                    error: "NRT transfers require a transfers array with source tank information"
                });
            }

            // Validate each transfer in the array
            for (const transfer of sources) {
                if (!transfer.sourceTankId || transfer.quantity === undefined || transfer.quantity <= 0) {
                    return response.status(400).json({
                        success: false,
                        error: "Each transfer must have sourceTankId and quantity (quantity must be greater than 0)"
                    });
                }
            }
        }

        const result = await createTankTransferInDB(transferData);

        response.status(201).json({
            success: true,
            message: "Tank transfer created successfully",
            data: result
        });
    } catch (error) {
        logger.error(`Error creating tank transfer: ${error.message}`);
        response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

// API to get all tank transfers
export const getTankTransfers = async (request, response) => {
    try {
        const { isActive, tankType, batchId, tankId } = request.query;

        const filters = {};
        if (isActive !== undefined) filters.isActive = isActive;
        if (tankType) filters.tankType = tankType;
        if (batchId) filters.batchId = batchId;
        if (tankId) filters.tankId = tankId;

        const result = await getAllTankTransfersFromDB(filters);

        response.status(200).json(result);
    } catch (error) {
        logger.error(`Error fetching tank transfers: ${error.message}`);
        response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

// API to get tank transfer by ID
export const getTankTransferById = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id) {
            return response.status(400).json({
                success: false,
                error: "Valid ID is required"
            });
        }

        const result = await getTankTransferByIdFromDB(id);

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Tank transfer not found"
            });
        }

        response.status(200).json({
            success: true,
            data: result
        });
    } catch (error) {
        logger.error(`Error fetching tank transfer by ID: ${error.message}`);
        response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

// API to update tank transfer
export const updateTankTransfer = async (request, response) => {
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


        // Validate tank type if provided
        if (updateFields.tankType && !['LRT', 'NRT'].includes(updateFields.tankType)) {
            return response.status(400).json({
                success: false,
                error: "tankType must be either 'LRT' or 'NRT'"
            });
        }

        // Validate quantity if provided
        if (updateFields.quantity !== undefined && updateFields.quantity < 0) {
            return response.status(400).json({
                success: false,
                error: "quantity must be greater than or equal to 0"
            });
        }

        // Validate sources if provided (for NRT transfers)
        if (updateFields.sources !== undefined) {
            if (!Array.isArray(updateFields.sources)) {
                return response.status(400).json({
                    success: false,
                    error: "sources must be a non-empty array for NRT transfers"
                });
            }
            for (const transfer of updateFields.sources) {
                if (transfer.quantity === undefined || transfer.quantity <= 0) {
                    return response.status(400).json({
                        success: false,
                        error: "Each transfer in sources must have quantity (quantity must be greater than 0)"
                    });
                }
            }
        }

        const result = await updateTankTransferInDB(id, updateFields);

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Tank transfer not found"
            });
        }

        response.status(200).json({
            success: true,
            message: "Tank transfer updated successfully",
            data: result
        });
    } catch (error) {
        logger.error(`Error updating tank transfer: ${error.message}`);
        response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

// API to delete tank transfer
export const deleteTankTransfer = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id) {
            return response.status(400).json({
                success: false,
                error: "Valid ID is required"
            });
        }

        const result = await deleteTankTransferFromDB(id);

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Tank transfer not found"
            });
        }

        response.status(200).json({
            success: true,
            message: "Tank transfer deleted successfully",
            data: result
        });
    } catch (error) {
        logger.error(`Error deleting tank transfer: ${error.message}`);
        response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

// API to get tank transfer sources for a specific tank transfer (for NRT transfers)
export const getTankTransferSources = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id) {
            return response.status(400).json({
                success: false,
                error: "Valid tank transfer ID is required"
            });
        }

        // First check if the tank transfer exists
        const tankTransfer = await getTankTransferByIdFromDB(id);
        if (!tankTransfer) {
            return response.status(404).json({
                success: false,
                error: "Tank transfer not found"
            });
        }

        const sources = await getTankTransferSourcesFromDB(id);

        response.status(200).json(sources);
    } catch (error) {
        logger.error(`Error fetching tank transfer sources: ${error.message}`);
        response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};
