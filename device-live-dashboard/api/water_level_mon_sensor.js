import express from 'express';
const { Router } = express;
import { waterLevelMonReadingsToNATS } from "../interfaces/nats/publisher.js";
import { broadcastWaterLevelMonReadingsToSocket } from "../interfaces/socket.js";
import { getFixedPointsWaterLevelMonReadingsFromDB, getWaterLevelMonConfigFromDB, getWaterLevelMonLatestReadingsFromDB, getWaterLevelMonReadingsFromDB, getWaterLevelMonSummaryFromDB } from '../interfaces/db/water_level_mon_sensor.js';
import { getAllReadingsFromKV, saveWaterLevelRedingToKV } from '../interfaces/kv.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';
export const waterLevelMonApiRouter = Router();

export const createWaterLevelMonReadings = (async (request, response) => {
    try {
        const { tenantId, farmId, monitoringStationId, deviceId, locationId, epoch } = request.body;

        if (!tenantId || !farmId || !monitoringStationId || !deviceId || !locationId || !epoch) {
            return response.status(400).send({ "error": "Missing required fields tenantId, farmId, monitoringStationId, deviceId, locationId, epoch" });
        }

        await Promise.all([waterLevelMonReadingsToNATS(request.body), broadcastWaterLevelMonReadingsToSocket(request.body),saveWaterLevelRedingToKV(request.body)]);
        response.status(200).send({ "message": "success" });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

export const getWaterLevelMonConfig = (async (request, response) => {
    try {
        const { deviceId } = request.query;
        if (!deviceId) {
            return response.status(400).send({ "error": "Missing required fields deviceId" });
        }
        let result = await getWaterLevelMonConfigFromDB(deviceId.toUpperCase());
        let config = {};
        if (result.length > 0) {
            const { tenantId = "", farmId = "", locationId = "", locationName = "", monitoringStationId, sensorMf, controllerMf, lastMasterMaintenanceDate, lastMaintenanceDate, installationDate } = result[0].get(0);
            config.tenantId = tenantId || "";
            config.farmId = farmId || '';
            config.locationId = locationId || '';
            config.locationName = locationName || '';
            config.monitoringStationId = monitoringStationId || '';
        }

        let version = JSON.stringify(config || {}).hashCode();
        return response.status(200).send({ version, config });

    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

export const getWaterLevelMonLatestReadings = (async (request, response) => {
    try {
        const { tenantId } = request.query;
        if (!tenantId) {
            return response.status(400).send({ "error": "Missing required fields tenantId" });
        }
        let result = await getAllReadingsFromKV('waterlevel:*:data');//getWaterLevelMonLatestReadingsFromDB(tenantId);
        return response.status(200).send(result);

    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const cacheWaterLevelMonLatestReadings = (async (request, response) => {
    try {
        let result = await getWaterLevelMonLatestReadingsFromDB();
        for (const reading of result) {
            await saveWaterLevelRedingToKV(reading);
        }
        response.status(200).send("success");
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

export const getWaterLevelMonReadings = (async (request, response) => {
    try {
        const { tz = "" } = request.headers
        const { locationId, startDate, endDate } = request.query;
        if (!locationId || !startDate || !endDate) {
            return response.status(400).send({ "error": "Missing required fields locationId,startDate,endDate" });
        }
        let result = await getWaterLevelMonReadingsFromDB(tz, locationId, startDate, endDate);
        return response.status(200).send(result);

    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

export const getWaterLevelMonSummary = (async (request, response) => {
    try {
        const { tz = "" } = request.headers
        const { tenanatId, startDate, endDate } = request.query;
        if (!tenanatId || !startDate || !endDate) {
            return response.status(400).send({ "error": "Missing required fields tenanatId,startDate,endDate" });
        }
        let result = await getWaterLevelMonSummaryFromDB(tz, tenanatId, startDate, endDate);
        return response.status(200).send(result);

    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getFixedPointsWaterLevelReadings = (async (request, response) => {
    try {
        const { tz = "" } = request.headers
        const { locationId, startDate, endDate, points = 100 } = request.query;

        if (!locationId || !startDate || !endDate ) {
            return response.status(400).send({ "error": "Missing required fields locationId, startDate, endDate" });
        }
        const startEpoch = new Date(startDate).getTime() / 1000;
        const endEpoch = new Date(endDate).getTime() / 1000;
        const seconds = endEpoch - startEpoch;
        let bucket = Math.round(seconds / points);
        bucket = bucket > 0 ? bucket : 1;
        let result = await getFixedPointsWaterLevelMonReadingsFromDB(tz,locationId, startDate, endDate, bucket);
        response.status(200).send(result.rows || []);
    } catch (error) {
        response.status(400).send({ "error": "Error while getting data" });
    }
});

waterLevelMonApiRouter.post('/createWaterLevelMonReadings', authenticateUser, logUserActivity, createWaterLevelMonReadings);
waterLevelMonApiRouter.get('/getWaterLevelMonConfig', getWaterLevelMonConfig);
waterLevelMonApiRouter.get('/getWaterLevelMonLatestReadings', getWaterLevelMonLatestReadings);
waterLevelMonApiRouter.get('/getWaterLevelMonReadings', getWaterLevelMonReadings);
waterLevelMonApiRouter.get('/getWaterLevelMonSummary', getWaterLevelMonSummary);
waterLevelMonApiRouter.get('/getFixedPointsWaterLevelReadings', getFixedPointsWaterLevelReadings);
waterLevelMonApiRouter.get('/cacheLatestReadings', cacheWaterLevelMonLatestReadings);