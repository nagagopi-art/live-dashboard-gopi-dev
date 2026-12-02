import express from 'express';
import {
    createTransportAcclimatizationFromDB,
    getTransportAcclimatizationByCropIdFromDB,
    updateTransportAcclimatizationFromDB
} from '../interfaces/db/transport_acclimitization.js';
import { generateTransportAcclimatizationExcelReport } from '../excel-templates.js';
import { logger } from '../interfaces/logger.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';

const { Router } = express;
export const transportAcclimatizationApiRouter = Router();

// Create transport acclimatization
const createTransportAcclimatization = async (request, response) => {
    try {
        const data = request.body;

        // Validate required fields
        if (!data.pondId || !data.pondName || !data.farmId || !data.cropId) {
            return response.status(400).json({
                success: false,
                message: 'pondId, pondName, farmId, and cropId are required'
            });
        }

        if (!data.transport) {
            return response.status(400).json({
                success: false,
                message: 'transport information is required'
            });
        }

        // Validate transport fields
        const { transport } = data;
        if (!transport.shipmentDate) {
            return response.status(400).json({
                success: false,
                message: 'shipmentDate is required in transport'
            });
        }

        // Validate seed shipments if provided
        if (data.seedShipments && Array.isArray(data.seedShipments)) {
            for (let i = 0; i < data.seedShipments.length; i++) {
                const shipment = data.seedShipments[i];
                if (!shipment.tubNumber) {
                    return response.status(400).json({
                        success: false,
                        message: `Seed shipment at index ${i}: tubNumber is required`
                    });
                }
            }
        }

        // Validate acclimatizations if provided
        if (data.acclimatizations && Array.isArray(data.acclimatizations)) {
            for (let i = 0; i < data.acclimatizations.length; i++) {
                const acclimatization = data.acclimatizations[i];
                if (!acclimatization.tubNumber) {
                    return response.status(400).json({
                        success: false,
                        message: `Acclimatization at index ${i}: tubNumber is required`
                    });
                }
            }
        }

        const result = await createTransportAcclimatizationFromDB(data);

        response.status(200).json({
            success: true,
            transportId: result,
            message: 'Transport acclimatization created successfully'
        });

    } catch (error) {
        logger.error(`Error creating transport acclimatization: ${error.message}`);
        response.status(500).json({
            success: false,
            message: 'Failed to create transport acclimatization',
            error: error.message
        });
    }
};

// Get transport acclimatization by crop ID
const getTransportAcclimatizationByCropId = async (request, response) => {
    try {
        const { cropId } = request.query;

        if (!cropId) {
            return response.status(400).json({
                success: false,
                message: 'Crop ID is required'
            });
        }

        const transportAcclimatization = await getTransportAcclimatizationByCropIdFromDB(cropId);

        if (!transportAcclimatization) {
            return response.status(500).json({
                success: false,
                message: 'Transport acclimatization not found for the given crop ID'
            });
        }

        response.json({
            success: true,
            data: transportAcclimatization
        });

    } catch (error) {
        logger.error(`Error getting transport acclimatization by crop ID: ${error.message}`);
        response.status(500).json({
            success: false,
            message: 'Failed to retrieve transport acclimatization',
            error: error.message
        });
    }
};

// Update transport acclimatization
const updateTransportAcclimatization = async (request, response) => {
    try {
        const data = request.body;

        if (!data.id) {
            return response.status(400).json({
                success: false,
                message: 'Transport ID is required (either in URL parameter or request body)'
            });
        }

        // Validate required fields (same as create, but now accepts GET response structure)
        if (!data.pondId || !data.pondName || !data.farmId || !data.cropId) {
            return response.status(400).json({
                success: false,
                message: 'pondId, pondName, farmId, and cropId are required'
            });
        }

        if (!data.transport) {
            return response.status(400).json({
                success: false,
                message: 'transport information is required'
            });
        }

        // Validate transport fields
        const { transport } = data;
        if (!transport.vehicleNumber || !transport.driverId || !transport.shipmentDate) {
            return response.status(400).json({
                success: false,
                message: 'vehicleNumber, driverId, and shipmentDate are required in transport'
            });
        }

        // Validate seed shipments if provided
        if (data.seedShipments && Array.isArray(data.seedShipments)) {
            for (let i = 0; i < data.seedShipments.length; i++) {
                const shipment = data.seedShipments[i];
                if (!shipment.tubNumber || !shipment.plLoaded) {
                    return response.status(400).json({
                        success: false,
                        message: `Seed shipment at index ${i}: tubNumber and plLoaded are required`
                    });
                }
            }
        }

        // Validate acclimatizations if provided
        if (data.acclimatizations && Array.isArray(data.acclimatizations)) {
            for (let i = 0; i < data.acclimatizations.length; i++) {
                const acclimatization = data.acclimatizations[i];
                if (!acclimatization.tubNumber) {
                    return response.status(400).json({
                        success: false,
                        message: `Acclimatization at index ${i}: tubNumber is required`
                    });
                }
            }
        }
        const result = await updateTransportAcclimatizationFromDB(data);

        response.json({
            success: true,
            transportId: result,
            message: 'Transport acclimatization updated successfully'
        });

    } catch (error) {
        logger.error(`Error updating transport acclimatization: ${error.message}`);
        response.status(500).json({
            success: false,
            message: 'Failed to update transport acclimatization',
            error: error.message
        });
    }
};

// Export transport acclimatization to Excel
const exportTransportAcclimatizationToExcel = async (request, response) => {
    try {
        const { cropId } = request.query;

        if (!cropId) {
            return response.status(400).json({
                success: false,
                message: 'Crop ID is required'
            });
        }

        const transportAcclimatization = await getTransportAcclimatizationByCropIdFromDB(cropId);

        if (!transportAcclimatization) {
            return response.status(404).json({
                success: false,
                message: 'Transport acclimatization not found for the given crop ID'
            });
        }

        await generateTransportAcclimatizationExcelReport(response, transportAcclimatization);

    } catch (error) {
        logger.error(`Error exporting transport acclimatization to Excel: ${error.message}`);
        response.status(500).json({
            success: false,
            message: 'Failed to export transport acclimatization to Excel',
            error: error.message
        });
    }
};

// Register routes
transportAcclimatizationApiRouter.post('/', authenticateUser, logUserActivity, createTransportAcclimatization);
transportAcclimatizationApiRouter.get('/', getTransportAcclimatizationByCropId);
transportAcclimatizationApiRouter.put('/', authenticateUser, logUserActivity, updateTransportAcclimatization);
transportAcclimatizationApiRouter.get('/excel', exportTransportAcclimatizationToExcel);

export default transportAcclimatizationApiRouter;
