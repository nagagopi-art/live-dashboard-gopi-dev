// hatchery pond_transfers.js
import {
    createPondTransferInDB,
    getAllPondTransfersFromDB,
    getPondTransferByIdFromDB,
    updatePondTransferInDB,
    deletePondTransferFromDB,
    getAllPondTransferTanksFromDB,
    getPondTransfersByTankTodayFromDB,
    getPondTransfersByTankFromDB
} from '../../interfaces/db/hatchery/pond_transfers.js';
import { logger } from '../../interfaces/logger.js';

// POND TRANSFERS API ENDPOINTS

// API to create a new pond transfer
export const createPondTransfer = async (request, response) => {
    try {
        const transferData = request.body;
        const {
            pondName,
            transferDate,
            sources
        } = transferData;

        // Validate required fields
        if (!pondName || !transferDate) {
            return response.status(400).json({
                success: false,
                error: "Missing required fields: pondName and transferDate are required"
            });
        }

        // Validate sources if provided
        if (sources && sources.length > 0) {
            for (const source of sources) {
                if (!source.sourceTransferId || !source.sourceTankId || source.quantity === undefined || source.quantity <= 0) {
                    return response.status(400).json({
                        success: false,
                        error: "Each source must have sourceTransferId, sourceTankId, and a positive quantity"
                    });
                }
            }
        }

        const result = await createPondTransferInDB(transferData);

        logger.info(`Pond transfer created successfully`, {
            pondTransferId: result.id,
            pondName: result.pondName,
            transferDate: result.transferDate,
            sourcesCount: result.sources ? result.sources.length : 0
        });

        return response.status(201).json({
            success: true,
            data: result,
            message: "Pond transfer created successfully"
        });

    } catch (error) {
        logger.error('Error creating pond transfer:', error);
        return response.status(500).json({
            success: false,
            error: error.message || "Failed to create pond transfer"
        });
    }
};

// API to get all pond transfers
export const getPondTransfers = async (request, response) => {
    try {
        const { pondName, transferDate, isActive } = request.query;

        const filters = {};
        if (pondName) filters.pondName = pondName;
        if (transferDate) filters.transferDate = transferDate;
        if (isActive !== undefined) {
            // Convert string to boolean - only filter when explicitly provided
            filters.isActive = isActive === 'true' || isActive === true;
        }
        // If isActive is undefined, don't add it to filters (get all transfers)

        const transfers = await getAllPondTransfersFromDB(filters);

        return response.status(200).json(transfers);

    } catch (error) {
        logger.error('Error fetching pond transfers:', error);
        return response.status(500).json({
            success: false,
            error: error.message || "Failed to fetch pond transfers"
        });
    }
};

// API to get pond transfer by ID
export const getPondTransferById = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id || isNaN(id)) {
            return response.status(400).json({
                success: false,
                error: "Valid pond transfer ID is required"
            });
        }

        const transfer = await getPondTransferByIdFromDB(parseInt(id));

        if (!transfer) {
            return response.status(404).json({
                success: false,
                error: "Pond transfer not found"
            });
        }

        return response.status(200).json({
            success: true,
            data: transfer,
            message: "Pond transfer retrieved successfully"
        });

    } catch (error) {
        logger.error('Error fetching pond transfer by ID:', error);
        return response.status(500).json({
            success: false,
            error: error.message || "Failed to fetch pond transfer"
        });
    }
};

// API to update pond transfer
export const updatePondTransfer = async (request, response) => {
    try {
        const { id } = request.params;
        const updateData = request.body;

        if (!id || isNaN(id)) {
            return response.status(400).json({
                success: false,
                error: "Valid pond transfer ID is required"
            });
        }

        // Validate sources if provided
        if (updateData.sources && updateData.sources.length > 0) {
            for (const source of updateData.sources) {
                if (!source.sourceTransferId || !source.sourceTankId || source.quantity === undefined || source.quantity <= 0) {
                    return response.status(400).json({
                        success: false,
                        error: "Each source must have sourceTransferId, sourceTankId, and a positive quantity"
                    });
                }
            }
        }

        const updatedTransfer = await updatePondTransferInDB(parseInt(id), updateData);

        if (!updatedTransfer) {
            return response.status(404).json({
                success: false,
                error: "Pond transfer not found"
            });
        }

        logger.info(`Pond transfer updated successfully`, {
            pondTransferId: updatedTransfer.id,
            updateFields: Object.keys(updateData)
        });

        return response.status(200).json({
            success: true,
            message: "Pond transfer updated successfully",
            data: updatedTransfer
        });

    } catch (error) {
        logger.error('Error updating pond transfer:', error);
        return response.status(500).json({
            success: false,
            error: error.message || "Failed to update pond transfer"
        });
    }
};

// API to delete pond transfer
export const deletePondTransfer = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id || isNaN(id)) {
            return response.status(400).json({
                success: false,
                error: "Valid pond transfer ID is required"
            });
        }

        const deletedTransfer = await deletePondTransferFromDB(parseInt(id));

        if (!deletedTransfer) {
            return response.status(404).json({
                success: false,
                error: "Pond transfer not found"
            });
        }

        logger.info(`Pond transfer deleted successfully`, {
            pondTransferId: deletedTransfer.id,
            pondName: deletedTransfer.pondName
        });

        return response.status(200).json({
            success: true,
            data: deletedTransfer,
            message: "Pond transfer deleted successfully"
        });

    } catch (error) {
        logger.error('Error deleting pond transfer:', error);
        return response.status(500).json({
            success: false,
            error: error.message || "Failed to delete pond transfer"
        });
    }
};

// POND TRANSFER TANKS API ENDPOINTS

// API to get all pond transfer tanks for a specific pond transfer
export const getPondTransferTanks = async (request, response) => {
    try {
        const { pondTransferId } = request.params;

        if (!pondTransferId || isNaN(pondTransferId)) {
            return response.status(400).json({
                success: false,
                error: "Valid pond transfer ID is required"
            });
        }

        const tanks = await getAllPondTransferTanksFromDB(parseInt(pondTransferId));

        return response.status(200).json(tanks);

    } catch (error) {
        logger.error('Error fetching pond transfer tanks:', error);
        return response.status(500).json({
            success: false,
            error: error.message || "Failed to fetch pond transfer tanks"
        });
    }
};

export const getPondTransfersByTankTransferId = async (request, response) => {
    try {
        const { tankTransferId } = request.params;
        if (!tankTransferId || isNaN(tankTransferId)) {
            return response.status(400).json({
                success: false,
                error: "Valid tank transfer ID is required"
            });
        }
        const tanks = await getPondTransfersByTankTodayFromDB(parseInt(tankTransferId));
        return response.status(200).json(tanks);
    } catch (error) {
        logger.error('Error fetching pond transfers by tank transfer ID:', error);
        return response.status(500).json({
            success: false,
            error: error.message || "Failed to fetch pond transfers by tank transfer ID"
        });
    }
};
export const getPondTransfersByTank = async (request, response) => {
    try {
        const tanks = await getPondTransfersByTankFromDB();
        return response.status(200).json(tanks);
    } catch (error) {
        logger.error('Error fetching pond transfers by tank transfer ID:', error);
        return response.status(500).json({
            success: false,
            error: error.message || "Failed to fetch pond transfers by tank transfer ID"
        });
    }
};