import express from 'express';
const { Router } = express;
import { waterFlowReadingsToNATS } from "../interfaces/nats/publisher.js";
import { broadcastWaterFlowReadingsToSocket } from "../interfaces/socket.js";
import { getFixedPointsWaterFlowReadingsFromDB, getWaterFlowConfigFromDB, getWaterFlowLatestReadingsFromDB, getWaterFlowReadingsFromDB, getWaterFlowSummaryFromDB } from '../interfaces/db/water_flow_mon_sensor.js';
import { getAllReadingsFromKV, saveWaterFlowRedingToKV } from '../interfaces/kv.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';
export const waterFlowApiRouter = Router();

export const createWaterFlowReadings = (async (request, response) => {
    try {
        const { tenantId, farmId, monitoringStationId, deviceId, waterFlowLocationId, epoch } = request.body;

        if (!tenantId || !farmId || !monitoringStationId || !deviceId || !waterFlowLocationId || !epoch) {
            return response.status(400).send({ "error": "Missing required fields tenantId, farmId, monitoringStationId, deviceId, waterFlowLocationId, epoch" });
        }
        await Promise.all([waterFlowReadingsToNATS(request.body), broadcastWaterFlowReadingsToSocket(request.body),saveWaterFlowRedingToKV(request.body)]);
        response.status(200).send({ "message": "success" });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

export const getWaterFlowConfig = (async (request, response) => {
    try {
        const { deviceId } = request.query;
        if (!deviceId) {
            return response.status(400).send({ "error": "Missing required fields deviceId" });
        }
        let result = await getWaterFlowConfigFromDB(deviceId.toUpperCase());
        let config = {};
        if (result.length > 0) {
            const { tenantId = "", farmId = "", waterFlowLocationId = "", waterFlowLocationName = "", waterPumpLocationId = "",waterPumpLocationName="" ,waterPumpingStationId="", waterPumpingStationName=""} = result[0].get(0);
            config.tenantId = tenantId || "";
            config.farmId = farmId || '';
            config.waterFlowLocationId = waterFlowLocationId || '';
            config.waterFlowLocationName = waterFlowLocationName || '';
            config.waterPumpLocationId = waterPumpLocationId || '';
            config.waterPumpLocationName = waterPumpLocationName || '';
            config.waterPumpingStationId = waterPumpingStationId || '';
            config.waterPumpingStationName = waterPumpingStationName || '';
        }

        let version = JSON.stringify(config || {}).hashCode();
        return response.status(200).send({ version, config });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

export const getWaterFlowLatestReadings = (async (request, response) => {
    try {
        const { tenantId } = request.query;
        if (!tenantId) {
            return response.status(400).send({ "error": "Missing required fields tenantId" });
        }
        let result = await getAllReadingsFromKV('waterflow:*:data');//getWaterFlowLatestReadingsFromDB();
        response.status(200).send(result);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const cacheWaterFlowLatestReadings = (async (request, response) => {
    try {
        let result = await getWaterFlowLatestReadingsFromDB();
        for (const reading of result) {
            await saveWaterFlowRedingToKV(reading);
        }
        response.status(200).send("success");
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

export const getWaterFlowReadings = (async (request, response) => {
    try {
        const { tz = "Asia/Kolkata",  waterFlowLocationId, startDate, endDate } = request.query;
        if (!waterFlowLocationId || !startDate || !endDate) {
            return response.status(400).send({ "error": "Missing required fields waterFlowLocationId, startDate, endDate" });
        }
        let result = await getWaterFlowReadingsFromDB(tz, waterFlowLocationId, startDate, endDate);
        response.status(200).send(result);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

export const getWaterFlowSummary = (async (request, response) => {
    try {
        const { tz = "Asia/Kolkata", tenantId, startDate, endDate } = request.query;
        if (!tenantId || !startDate || !endDate) {
            return response.status(400).send({ "error": "Missing required fields tenantId, startDate, endDate" });
        }
        let result = await getWaterFlowSummaryFromDB(tz, tenantId, startDate, endDate);
        response.status(200).send(result);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getFixedPointsWaterFlowReadings = (async (request, response) => {
    try {
        const { tz = "" } = request.headers
        const { waterFlowLocationId, startDate, endDate, points = 100 } = request.query;

        if (!waterFlowLocationId || !startDate || !endDate ) {
            return response.status(400).send({ "error": "Missing required fields waterFlowLocationId, startDate, endDate" });
        }
        const startEpoch = new Date(startDate).getTime() / 1000;
        const endEpoch = new Date(endDate).getTime() / 1000;
        const seconds = endEpoch - startEpoch;
        let bucket = Math.round(seconds / points);
        bucket = bucket > 0 ? bucket : 1;
        let result = await getFixedPointsWaterFlowReadingsFromDB(tz,waterFlowLocationId, startDate, endDate, bucket);
        response.status(200).send(result.rows || []);
    } catch (error) {
        response.status(400).send({ "error": "Error while getting data" });
    }
});



waterFlowApiRouter.post('/createWaterFlowReadings', authenticateUser, logUserActivity, createWaterFlowReadings);
waterFlowApiRouter.get('/getWaterFlowConfig', getWaterFlowConfig);
waterFlowApiRouter.get('/getWaterFlowLatestReadings', getWaterFlowLatestReadings);
waterFlowApiRouter.get('/getWaterFlowReadings', getWaterFlowReadings);
waterFlowApiRouter.get('/getWaterFlowSummary', getWaterFlowSummary);
waterFlowApiRouter.get('/getFixedPointsWaterFlowReadings', getFixedPointsWaterFlowReadings);
waterFlowApiRouter.get('/cacheLatestRecords', cacheWaterFlowLatestReadings);
