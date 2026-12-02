import express from 'express';
import { nanoid } from 'nanoid';
import { createCropNettingToDBPost, getCropDetailsWithHierarchyFromDBPost, getLatestCropDetailsFromDBPost, createCropInDB, updateCropInDB, deleteCropInDB, getCropSummaries, getCropDetailsByCropId } from '../interfaces/db/postgres/crop/crop.js';
import { appendNettingCropNettingImagesToDB, createCropNettingToDB, getCropDetailsWithHierarchyFromDB, getLatestCropDetailsFromDB, getCropsByPondIdFromDB, markCropHarvestedInDB, reactivateLastCropInDB } from '../interfaces/db/crop.js';
import { resolveOpenIomAlarmsByPondToDB } from '../interfaces/db/alarms/monitoring_alarms.js';
import { pushAlarmsToSocket } from '../utils/push-alarms-to-socket.js';
import { formatInTimeZone } from 'date-fns-tz';
import { logger } from '../interfaces/logger.js';
import { createAppuploadedImagesToDB } from '../interfaces/db/app.js';
import { IMAGE_SOURCE, SENSOR_TYPE } from '../enum.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';
import {
    getStocking,
    createStocking,
    updateStocking,
    deleteStocking
} from './crop/stocking.js';
import {
    getHarvest,
    createHarvest,
    updateHarvest,
    deleteHarvest
} from './crop/harvest.js';
import {
    getNetting,
    createNetting,
    updateNetting,
    deleteNetting,
    getAndUpdateWeeklyTCF
} from './crop/netting.js';
const { Router } = express;

export const cropApiRouter = Router();

const HARVEST_CLOSED_SENSOR_TYPES = [SENSOR_TYPE.FEEDER, SENSOR_TYPE.FEEDMON];
const createCropNetting = (async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object') {
            return response.status(400).send('Post body should be of type object');
        }
        let { farmId = '', pondId, date, abw, count, sampleWeight, nettingImgUrl = "", detectedJson = {}, imgUrls = [], survivalRate = 100 } = reqData;
        if (!pondId || !date || !abw || !count || !sampleWeight) {
            return response.status(400).send('missing required fields')
        }
        await Promise.all([
            createCropNettingToDB(pondId, date, abw, count, sampleWeight, nettingImgUrl, detectedJson, imgUrls, survivalRate),
            createAppuploadedImagesToDB(pondId, farmId, nettingImgUrl, IMAGE_SOURCE.NETTING)
        ])
        return response.status(200).send("success");
    } catch (error) {
        logger.error(error.message);
        response.status(400).send("Internal server error");
    }
});

const createCropNettingPostgres = (async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object') {
            return response.status(400).send('Post body should be of type object');
        }
        let { farmId = '', pondId, date, abw, count, sampleWeight, nettingImgUrl = "", detectedJson = {}, imgUrls = [], survivalRate = 100 } = reqData;
        if (!pondId || !date || !abw || !count || !sampleWeight) {
            return response.status(400).send('missing required fields')
        }
        await Promise.all([
            createCropNettingToDBPost(pondId, date, abw, count, sampleWeight, nettingImgUrl, detectedJson, imgUrls, survivalRate),
            createAppuploadedImagesToDB(pondId, farmId, nettingImgUrl, IMAGE_SOURCE.NETTING)
        ])
        return response.status(200).send("success");
    } catch (error) {
        logger.error(error.message);
        response.status(400).send("Internal server error");
    }
});

const appendNettingCropNettingImages = (async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object') {
            return response.status(400).send('Post body should be of type object');
        }
        let { pondId, date, imgUrl } = reqData;
        if (!pondId || !date || !imgUrl) {
            return response.status(400).send('missing required fields pondId,date,imgUrl')
        }
        await appendNettingCropNettingImagesToDB(pondId, date, imgUrl);

        return response.status(200).send("success");
    } catch (error) {
        logger.error(error.message);
        response.status(400).send("Internal server error");
    }
});


const getCropFullDetails = (async (request, response) => {
    try {
        const { isActive } = request.query;

        // 1. Validation
        if (isActive === undefined || isActive === null) {
            return response.status(400).send("Missing required query parameter: isActive");
        }

        let isActiveBoolean;
        if (isActive === 'true') {
            isActiveBoolean = true;
        } else if (isActive === 'false') {
            isActiveBoolean = false;
        } else {
            return response.status(400).send("Invalid value for isActive. Use 'true' or 'false'.");
        }

        const dataList = await getCropDetailsWithHierarchyFromDB(isActiveBoolean);

        return response.status(200).send(dataList);

    } catch (error) {
        console.error("API Error:", error);
        return response.status(500).send("Internal server error");
    }
});


const getCropFullDetailsPostgres = (async (request, response) => {
    try {
        const { isActive } = request.query;

        // 1. Validation
        if (isActive === undefined || isActive === null) {
            return response.status(400).send("Missing required query parameter: isActive");
        }

        let isActiveBoolean;
        if (isActive === 'true') {
            isActiveBoolean = true;
        } else if (isActive === 'false') {
            isActiveBoolean = false;
        } else {
            return response.status(400).send("Invalid value for isActive. Use 'true' or 'false'.");
        }

        const dataList = await getCropDetailsWithHierarchyFromDBPost(isActiveBoolean);

        return response.status(200).send(dataList);

    } catch (error) {
        console.error("API Error:", error);
        return response.status(500).send("Internal server error");
    }
});

const getLatestCropDetails = (async (request, response) => {
    try {
        const { isActive } = request.query;

        // 1. Validation
        if (isActive === undefined || isActive === null) {
            return response.status(400).send("Missing required query parameter: isActive");
        }

        let isActiveBoolean;
        if (isActive === 'true') {
            isActiveBoolean = true;
        } else if (isActive === 'false') {
            isActiveBoolean = false;
        } else {
            return response.status(400).send("Invalid value for isActive. Use 'true' or 'false'.");
        }

        const dataList = await getLatestCropDetailsFromDB(isActiveBoolean);

        return response.status(200).send(dataList);

    } catch (error) {
        console.error("API Error:", error);
        return response.status(500).send("Internal server error");
    }
});


const getLatestCropDetailsPostgres = (async (request, response) => {
    try {
        const { isActive } = request.query;

        // 1. Validation
        if (isActive === undefined || isActive === null) {
            return response.status(400).send("Missing required query parameter: isActive");
        }

        let isActiveBoolean;
        if (isActive === 'true') {
            isActiveBoolean = true;
        } else if (isActive === 'false') {
            isActiveBoolean = false;
        } else {
            return response.status(400).send("Invalid value for isActive. Use 'true' or 'false'.");
        }

        const dataList = await getLatestCropDetailsFromDBPost(isActiveBoolean);

        return response.status(200).send(dataList);

    } catch (error) {
        console.error("API Error:", error);
        return response.status(500).send("Internal server error");
    }
});

const createCrop = async (request, response) => {
    try {
        const {
            name,
            pondId,
            pondName,
            sectorId,
            sectorName,
            farmId,
            farmName,
            geneticCode,
            geneticName,
            batchNumber,
            laboratory,
            status,
            previousCropStatus,
            harvestRequested,
            hatcherySessionId,
            endedOn
        } = request.body;

        if (!name) {
            return response.status(400).json({
                success: false,
                error: "Missing required field: name"
            });
        }

        const id = nanoid();

        const result = await createCropInDB({
            id,
            name,
            pondId,
            pondName,
            sectorId,
            sectorName,
            farmId,
            farmName,
            geneticCode,
            geneticName,
            batchNumber,
            laboratory,
            status,
            previousCropStatus,
            harvestRequested,
            hatcherySessionId,
            endedOn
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

const updateCrop = async (request, response) => {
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

        const result = await updateCropInDB(id, updateFields);

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Crop not found"
            });
        }

        response.status(200).json({
            success: true,
            message: "Crop updated successfully",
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

const deleteCrop = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id) {
            return response.status(400).json({
                success: false,
                error: "ID is required"
            });
        }

        const result = await deleteCropInDB(id);

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Crop not found"
            });
        }

        response.status(200).json({
            success: true,
            message: "Crop and all related records deleted successfully",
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

const getCropsSummary = async (request, response) => {
    try {
        const { farmId, sectorId, pondId, status, include } = request.query;

        if (!farmId && !sectorId && !pondId) {
            return response.status(400).json({
                success: false,
                error: "At least one of farmId, sectorId or pondId is required"
            });
        }

        let statuses;
        if (status) {
            statuses = String(status)
                .split(',')
                .map(s => s.trim().toUpperCase())
                .filter(Boolean);
        }

        const ALLOWED_INCLUDES = ['stockings', 'harvests', 'nettings', 'shiftings'];
        let includes;
        if (include) {
            const requested = String(include)
                .split(',')
                .map(s => s.trim().toLowerCase())
                .filter(Boolean);
            const invalid = requested.filter(s => !ALLOWED_INCLUDES.includes(s));
            if (invalid.length > 0) {
                return response.status(400).json({
                    success: false,
                    error: `Invalid include value(s): ${invalid.join(', ')}. Allowed: ${ALLOWED_INCLUDES.join(', ')}`
                });
            }
            includes = [...new Set(requested)];
        }

        const data = await getCropSummaries({ farmId, sectorId, pondId, statuses, includes });
        return response.status(200).json(data);
    } catch (error) {
        logger.error(error.message);
        return response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

const getCropByIdHandler = async (request, response) => {
    try {
        const { cropId } = request.query;

        if (!cropId) {
            return response.status(400).json({
                success: false,
                error: "cropId is required"
            });
        }

        const data = await getCropDetailsByCropId(cropId);

        if (!data) {
            return response.status(404).json({
                success: false,
                error: "Crop not found"
            });
        }

        return response.status(200).json(data);
    } catch (error) {
        logger.error(error.message);
        return response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

const getPondCrops = async (request, response) => {
    try {
        const { pondId, status = "ACTIVE,HARVESTED" } = request.query;

        if (!pondId) {
            return response.status(400).json({
                success: false,
                error: "pondId is required"
            });
        }

        let statuses;
        if (status) {
            statuses = String(status)
                .split(',')
                .map(s => s.trim().toUpperCase())
                .filter(Boolean);
        }

        const data = await getCropsByPondIdFromDB(pondId, statuses);

        if (!data) {
            return response.status(404).json({
                success: false,
                error: "Pond not found"
            });
        }

        return response.status(200).json({
            ...data,
            totalCrops: data.crops.length
        });
    } catch (error) {
        logger.error(error.message);
        return response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

// POST /markHarvest { cropId }: sets the Crop node's status HARVESTED / markedStatus ACTIVE and
// closes every open feeder and feedmon alarm on its pond (resolved_by = 'crop_harvest').
const markHarvest = async (request, response) => {
    try {
        const { cropId } = request.body;
        if (!cropId) {
            return response.status(400).json({ success: false, error: "cropId is required" });
        }

        const harvested = await markCropHarvestedInDB(cropId);
        if (!harvested) {
            return response.status(404).json({ success: false, error: "Crop not found" });
        }

        let closedAlarms = [];
        if (harvested.pondId) {
            const resolvedAt = new Date();
            closedAlarms = await resolveOpenIomAlarmsByPondToDB({
                pondId: harvested.pondId,
                sensorTypes: HARVEST_CLOSED_SENSOR_TYPES,
                resolvedAt: resolvedAt.toISOString(),
                resolvedDate: formatInTimeZone(resolvedAt, harvested.timezone || 'UTC', 'yyyy-MM-dd'),
                resolvedBy: 'Crop Harvest'
            });
            setImmediate(() => pushAlarmsToSocket(closedAlarms));
        }

        logger.info(`markHarvest crop ${cropId} pond ${harvested.pondId}: closed ${closedAlarms.length} alarms`);
        return response.status(200).json({
            success: true,
            crop: harvested.crop,
            pondId: harvested.pondId,
            pondName: harvested.pondName,
            closedAlarmCount: closedAlarms.length,
            closedAlarms: closedAlarms.map(a => ({ id: a.id, sensorType: a.sensorType, sensorLocationName: a.sensorLocationName, category: a.category, subCategory: a.subCategory }))
        });
    } catch (error) {
        logger.error(error.message);
        return response.status(500).json({ success: false, error: "Internal server error" });
    }
};

// PUT /reactivateLastCrop?pondId=&deleteFullHarvest=true|false: sets the pond's latest crop back to
// ACTIVE (removing markedStatus) when it is HARVESTED, and deletes its Full harvest entries when
// deleteFullHarvest=true (default false). If the latest crop is not HARVESTED it is left unchanged.
const reactivateLastCrop = async (request, response) => {
    try {
        const { pondId } = request.query;
        const deleteFullHarvest = String(request.query.deleteFullHarvest).toLowerCase() === 'true';
        if (!pondId) {
            return response.status(400).json({ success: false, error: "pondId is required" });
        }

        const result = await reactivateLastCropInDB(pondId, deleteFullHarvest);
        if (!result) {
            return response.status(404).json({ success: false, error: "No crop found for pond" });
        }
        if (!result.reactivated) {
            return response.status(409).json({
                success: false,
                error: result.previousStatus === 'ACTIVE' ? "Crop is active" : `Latest crop is ${result.previousStatus}, not HARVESTED`,
                crop: result.crop,
                pondId,
                pondName: result.pondName
            });
        }

        logger.info(`reactivateLastCrop pond ${pondId}: crop ${result.crop.id} HARVESTED -> ACTIVE, full harvests ${result.fullHarvests.length}, deleted ${result.deletedHarvestCount}`);
        return response.status(200).json({
            success: true,
            crop: result.crop,
            pondId,
            pondName: result.pondName,
            fullHarvestCount: result.fullHarvests.length,
            fullHarvestsDeleted: deleteFullHarvest,
            deletedHarvestCount: result.deletedHarvestCount,
            fullHarvests: result.fullHarvests
        });
    } catch (error) {
        logger.error(error.message);
        return response.status(500).json({ success: false, error: "Internal server error" });
    }
};

// Add routes
cropApiRouter.post('/markHarvest', authenticateUser, logUserActivity, markHarvest);
cropApiRouter.put('/reactivateLastCrop', authenticateUser, logUserActivity, reactivateLastCrop);
cropApiRouter.get('/getCropsSummary', getCropsSummary);
cropApiRouter.get('/getPondCrops', getPondCrops);
cropApiRouter.get('/getCropDetailsById', getCropByIdHandler);
cropApiRouter.post('/createCropNetting', authenticateUser, logUserActivity, createCropNetting);
cropApiRouter.post('/createCropNettingPostgres', authenticateUser, logUserActivity, createCropNettingPostgres);
cropApiRouter.post('/appendNettingCropNettingImages', authenticateUser, logUserActivity, appendNettingCropNettingImages);
cropApiRouter.get('/getCropFullDetails', getCropFullDetails);
cropApiRouter.get('/getCropFullDetailsPostgres', getCropFullDetailsPostgres);
cropApiRouter.get('/getLatestCropDetails', getLatestCropDetails);
cropApiRouter.get('/getLatestCropDetailsPostgres', getLatestCropDetailsPostgres);

cropApiRouter.post('/crop', authenticateUser, logUserActivity, createCrop);
cropApiRouter.put('/crop/:id', authenticateUser, logUserActivity, updateCrop);
cropApiRouter.delete('/crop/:id', authenticateUser, logUserActivity, deleteCrop);

// STOCKING ROUTES
cropApiRouter.get('/stocking', getStocking);
cropApiRouter.post('/stocking', authenticateUser, logUserActivity, createStocking);
cropApiRouter.put('/stocking/:id', authenticateUser, logUserActivity, updateStocking);
cropApiRouter.delete('/stocking/:id', authenticateUser, logUserActivity, deleteStocking);

// HARVEST ROUTES
cropApiRouter.get('/harvest', getHarvest);
cropApiRouter.post('/harvest', authenticateUser, logUserActivity, createHarvest);
cropApiRouter.put('/harvest/:id', authenticateUser, logUserActivity, updateHarvest);
cropApiRouter.delete('/harvest/:id', authenticateUser, logUserActivity, deleteHarvest);

// NETTING ROUTES
cropApiRouter.get('/netting', getNetting);
cropApiRouter.get('/getAndUpdateWeeklyTCF', getAndUpdateWeeklyTCF);
cropApiRouter.post('/netting', authenticateUser, logUserActivity, createNetting);
cropApiRouter.put('/netting/:id', authenticateUser, logUserActivity, updateNetting);
cropApiRouter.delete('/netting/:id', authenticateUser, logUserActivity, deleteNetting);
