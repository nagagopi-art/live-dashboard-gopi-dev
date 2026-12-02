import express from 'express';
import { logger } from '../interfaces/logger.js';

import {
    getPondWaterColorsFromDB,
    getSludgeColorsFromDB,
    createSludgeChecktrayObservationToDB,
    getSludgeChecktrayObservationsFromDB,
    getSludgeChecktrayObservationByIdFromDB,
    updateSludgeChecktrayObservationToDB,
    deleteSludgeChecktrayObservationFromDB
} from '../interfaces/db/sludge-checktray.js';

const { Router } = express;
export const sludgeChecktrayRouter = Router();

// ==========================================
// VALIDATION FUNCTIONS
// ==========================================

const validateId = (id) => {
    return /^\d+$/.test(String(id)) && Number(id) > 0 && Number.isSafeInteger(Number(id));
};

const validateTextId = (value) => {
    if (typeof value !== 'string' && typeof value !== 'number') {
        return false;
    }

    let text = String(value).trim();
    return text.length > 0 && text.length <= 100;
};

const validateImageUrl = (imageUrl) => {
    if (typeof imageUrl !== 'string' || !imageUrl.trim() || imageUrl.length > 2048) {
        return false;
    }

    try {
        const url = new URL(imageUrl);

        return (
            ['http:', 'https:'].includes(url.protocol) &&
            !!url.hostname &&
            !url.username &&
            !url.password
        );
    } catch (error) {
        return false;
    }
};

const validateComment = (comment) => {
    return typeof comment === 'string' && comment.length <= 1000;
};

const validateObservedAt = (observedAt) => {
    if (observedAt === undefined || observedAt === null || observedAt === '') {
        return true;
    }

    if (typeof observedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(observedAt)) {
        return false;
    }

    return !Number.isNaN(Date.parse(observedAt));
};

const validateDateFilter = (date) => {
    if (date === undefined || date === '') {
        return true;
    }

    if (typeof date !== 'string') {
        return false;
    }

    return !Number.isNaN(Date.parse(date));
};

// ==========================================
// GET POND WATER COLORS
// ==========================================

const getPondWaterColors = async (request, response) => {
    try {
        let result = await getPondWaterColorsFromDB();

        return response.status(200).send(result || []);
    } catch (error) {
        logger.error(error);
        return response.status(500).send({
            "error": "Error while getting pond water colors"
        });
    }
};

// ==========================================
// GET SLUDGE COLORS
// ==========================================

const getSludgeColors = async (request, response) => {
    try {
        let result = await getSludgeColorsFromDB();

        return response.status(200).send(result || []);
    } catch (error) {
        logger.error(error);
        return response.status(500).send({
            "error": "Error while getting sludge colors"
        });
    }
};

// ==========================================
// CREATE SLUDGE CHECK-TRAY OBSERVATION
// FRONTEND SENDS IMAGE URL
// ==========================================

const createObservation = async (request, response) => {
    try {
        const reqData = request.body;

        if (!reqData || typeof reqData !== 'object' || Array.isArray(reqData)) {
            return response.status(400).send({
                "message": "Post body should be of type object"
            });
        }

        let {
            farmId,
            pondId,
            sludgeColorId,
            imageUrl,
            comment = '',
            observedAt
        } = reqData;

        if (!validateTextId(farmId)) {
            return response.status(400).send({
                "message": "Valid farmId is required"
            });
        }

        if (!validateTextId(pondId)) {
            return response.status(400).send({
                "message": "Valid pondId is required"
            });
        }

        if (!validateId(sludgeColorId)) {
            return response.status(400).send({
                "message": "sludgeColorId must be a positive integer"
            });
        }

        if (!validateImageUrl(imageUrl)) {
            return response.status(400).send({
                "message": "Valid HTTP or HTTPS imageUrl is required"
            });
        }

        if (!validateComment(comment)) {
            return response.status(400).send({
                "message": "comment must be a string with maximum 1000 characters"
            });
        }

        if (!validateObservedAt(observedAt)) {
            return response.status(400).send({
                "message": "observedAt must be a valid ISO date-time"
            });
        }

        let result = await createSludgeChecktrayObservationToDB(
            String(farmId).trim(),
            String(pondId).trim(),
            Number(sludgeColorId),
            imageUrl.trim(),
            comment,
            observedAt || null
        );

        return response.status(200).send({
            "statusCode": 200,
            "statusMsg": "success.",
            "data": result
        });

    } catch (error) {
        logger.error(error);
        return response.status(500).send({
            "error": "Error while saving sludge observation"
        });
    }
};

// ==========================================
// GET SLUDGE CHECK-TRAY OBSERVATIONS
// ==========================================

const getObservations = async (request, response) => {
    try {
        let {
            farmId,
            pondId,
            sludgeColorId,
            startDate,
            endDate,
            page = 1,
            limit = 20
        } = request.query;

        if (farmId !== undefined && !validateTextId(farmId)) {
            return response.status(400).send({
                "message": "Invalid farmId"
            });
        }

        if (pondId !== undefined && !validateTextId(pondId)) {
            return response.status(400).send({
                "message": "Invalid pondId"
            });
        }

        if (sludgeColorId !== undefined && !validateId(sludgeColorId)) {
            return response.status(400).send({
                "message": "Invalid sludgeColorId"
            });
        }

        if (!validateDateFilter(startDate) || !validateDateFilter(endDate)) {
            return response.status(400).send({
                "message": "Invalid startDate or endDate"
            });
        }

        if (startDate && endDate && new Date(startDate) > new Date(endDate)) {
            return response.status(400).send({
                "message": "startDate cannot be greater than endDate"
            });
        }

        page = Number(page);
        limit = Number(limit);

        if (!Number.isInteger(page) || page < 1) {
            return response.status(400).send({
                "message": "page must be a positive integer"
            });
        }

        if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
            return response.status(400).send({
                "message": "limit must be between 1 and 100"
            });
        }

        let result = await getSludgeChecktrayObservationsFromDB({
            farmId,
            pondId,
            sludgeColorId,
            startDate,
            endDate,
            page,
            limit
        });

        return response.status(200).send(result || { count: 0, page, limit, data: [] });

    } catch (error) {
        logger.error(error);
        return response.status(500).send({
            "error": "Error while getting sludge observations"
        });
    }
};

// ==========================================
// GET OBSERVATION BY ID
// ==========================================

const getObservationById = async (request, response) => {
    try {
        let { id } = request.params;

        if (!validateId(id)) {
            return response.status(400).send({
                "message": "Invalid observation id"
            });
        }

        let result = await getSludgeChecktrayObservationByIdFromDB(Number(id));

        if (!result) {
            return response.status(404).send({
                "message": "Observation not found"
            });
        }

        return response.status(200).send(result);

    } catch (error) {
        logger.error(error);
        return response.status(500).send({
            "error": "Error while getting sludge observation"
        });
    }
};

// ==========================================
// UPDATE SLUDGE CHECK-TRAY OBSERVATION
// ==========================================

const updateObservation = async (request, response) => {
    try {
        const reqData = request.body;

        if (!reqData || typeof reqData !== 'object' || Array.isArray(reqData)) {
            return response.status(400).send({
                "message": "Post body should be of type object"
            });
        }

        let { id } = request.params;

        if (!validateId(id)) {
            return response.status(400).send({
                "message": "Invalid observation id"
            });
        }

        const allowedFields = [
            'farmId',
            'pondId',
            'sludgeColorId',
            'imageUrl',
            'comment',
            'observedAt'
        ];

        if (!allowedFields.some(field => Object.prototype.hasOwnProperty.call(reqData, field))) {
            return response.status(400).send({
                "message": "At least one field is required for update"
            });
        }

        let existingObservation = await getSludgeChecktrayObservationByIdFromDB(Number(id));

        if (!existingObservation) {
            return response.status(404).send({
                "message": "Observation not found"
            });
        }

        let {
            farmId,
            pondId,
            sludgeColorId,
            imageUrl,
            comment,
            observedAt
        } = reqData;

        if (farmId !== undefined && !validateTextId(farmId)) {
            return response.status(400).send({
                "message": "Invalid farmId"
            });
        }

        if (pondId !== undefined && !validateTextId(pondId)) {
            return response.status(400).send({
                "message": "Invalid pondId"
            });
        }

        if (sludgeColorId !== undefined && !validateId(sludgeColorId)) {
            return response.status(400).send({
                "message": "sludgeColorId must be a positive integer"
            });
        }

        if (imageUrl !== undefined && !validateImageUrl(imageUrl)) {
            return response.status(400).send({
                "message": "imageUrl must be a valid HTTP or HTTPS URL"
            });
        }

        if (comment !== undefined && !validateComment(comment)) {
            return response.status(400).send({
                "message": "comment must be a string with maximum 1000 characters"
            });
        }

        if (observedAt !== undefined && !validateObservedAt(observedAt)) {
            return response.status(400).send({
                "message": "observedAt must be a valid ISO date-time"
            });
        }

        let result = await updateSludgeChecktrayObservationToDB(
            Number(id),
            farmId !== undefined ? String(farmId).trim() : null,
            pondId !== undefined ? String(pondId).trim() : null,
            sludgeColorId !== undefined ? Number(sludgeColorId) : null,
            imageUrl !== undefined ? imageUrl.trim() : null,
            comment !== undefined ? comment : null,
            observedAt !== undefined ? observedAt : null
        );

        return response.status(200).send({
            "statusCode": 200,
            "statusMsg": "success.",
            "data": result
        });

    } catch (error) {
        logger.error(error);
        return response.status(500).send({
            "error": "Error while updating sludge observation"
        });
    }
};

// ==========================================
// DELETE SLUDGE CHECK-TRAY OBSERVATION
// ==========================================

const deleteObservation = async (request, response) => {
    try {
        let { id } = request.params;

        if (!validateId(id)) {
            return response.status(400).send({
                "message": "Invalid observation id"
            });
        }

        let existingObservation = await getSludgeChecktrayObservationByIdFromDB(Number(id));

        if (!existingObservation) {
            return response.status(404).send({
                "message": "Observation not found"
            });
        }

        await deleteSludgeChecktrayObservationFromDB(Number(id));

        return response.status(200).send({
            "statusCode": 200,
            "statusMsg": "success.",
            "message": "Observation deleted successfully"
        });

    } catch (error) {
        logger.error(error);
        return response.status(500).send({
            "error": "Error while deleting sludge observation"
        });
    }
};

// ==========================================
// API ROUTES
// ==========================================

sludgeChecktrayRouter.get('/pond-water-colors', getPondWaterColors);
sludgeChecktrayRouter.get('/sludge-colors', getSludgeColors);

sludgeChecktrayRouter.post('/observations', createObservation);
sludgeChecktrayRouter.get('/observations', getObservations);
sludgeChecktrayRouter.get('/observations/:id', getObservationById);
sludgeChecktrayRouter.put('/observations/:id', updateObservation);
sludgeChecktrayRouter.delete('/observations/:id', deleteObservation);
