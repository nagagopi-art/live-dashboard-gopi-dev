import express from 'express';
const { Router } = express;
import { logGetConfigToNATS, pushPumpmonDReadingsToNATS } from '../interfaces/nats/publisher.js'
import { broadcastPumpmonDReadingsToSocket } from '../interfaces/socket.js'
import { authenticateUser, logUserActivity } from './auth-platform.js';
export const pumpmonDApiRouter = Router();
import { getAllReadingsFromKV, getPumpmonDReadingFromKV, savePumpmonDRedingToKV } from '../interfaces/kv.js';
import { getPumpmonDConfigFromDB, getPumpmonDSessionsFromDB } from '../interfaces/db/pumpmon-d.js';

const createPumpmonDReadings = async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object') {
            return response.status(400).send('Post body should be of type object');
        }

        if (!reqData.epoch) {
            return response.status(400).send('epoch required');
        }

        const { epoch, deviceId } = reqData;

        const serverEpoch = Math.round(new Date().getTime() / 1000);

        const responseObject = {
            statusCode: 200,
            statusMsg: "success.",
            serverEpoch: serverEpoch
        };

        // Ignore future packets
        if (epoch > serverEpoch) {
            console.log(`Future Packet received from pump : ${deviceId}`);
            return response.status(200).send(responseObject);
        }

        // Process valid/current packets
        await Promise.all([
            broadcastPumpmonDReadingsToSocket(reqData),
            pushPumpmonDReadingsToNATS(reqData),
            savePumpmonDRedingToKV(reqData)
        ]);

        return response.status(200).send(responseObject);

    } catch (error) {
        console.error(error);
        return response.status(400).send("Internal server error");
    }
};

// calibration is stored as a JSON string on the Neo4j node (Neo4j cannot hold
// nested maps as properties) -- expand it back into a real object here.
const parseJsonProp = (value, fallback) => {
    if (value === null || value === undefined || value === '') return fallback;
    if (typeof value === 'object') return value;
    try {
        return JSON.parse(value);
    } catch (error) {
        return fallback;
    }
};

// Totalizers are served from the device's latest reading in Redis KV rather than
// the config payload, so a replaced controller can resume cumulative counts.
const buildTotalizers = (reading, locationId) => {
    if (!reading || typeof reading !== 'object') return null;
    return {
        locationId: reading.locationId ?? locationId ?? '',
        sourceDeviceId: reading.deviceId ?? '',
        lifetimeHours: reading.lifetimeHours ?? 0,
        lifetimeFuelUsed: reading.lifetimeFuelUsed ?? 0,
        lifetimeStartCount: reading.lifetimeStartCount ?? 0,
        lifetimeMileage: reading.lifetimeMileage ?? 0,
        tripHours: reading.tripHours ?? 0,
        tripFuelUsed: reading.tripFuelUsed ?? 0,
        tripStartCount: reading.tripStartCount ?? 0,
        serviceHours: reading.serviceHours ?? 0,
        remainingServiceHours: reading.remainingServiceHours ?? 0,
        maxRpm: reading.maxRpm ?? 0,
        maxTemp: reading.maxTemp ?? 0,
        maxPressure: reading.maxPressure ?? 0
    };
};

const getconfiguration = (async (request, response) => {
    try {
        let { deviceId = '' } = request.query;

        if (!deviceId) {
            return response.status(400).send('deviceId is required')
        }

        let responses = await getPumpmonDConfigFromDB(deviceId);
        let configs = {};
        if (responses.length > 0) {
            const { thresholdsJson, calibrationJson, ...rest } = responses[0].get(0);
            configs = {
                ...rest,
                thresholds: parseJsonProp(thresholdsJson, {}),
                calibration: parseJsonProp(calibrationJson, {})
            };
        }
        await logGetConfigToNATS({ device: "PUMPMON-D-Config", deviceId, ...configs });
        let version = JSON.stringify(configs || {}).hashCode();
        return response.status(200).send({ version, config: configs });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getTotalizers = (async (request, response) => {
    try {
        let { deviceId = '' } = request.query;

        if (!deviceId) {
            return response.status(400).send('deviceId is required')
        }

        let responses = await getPumpmonDConfigFromDB(deviceId);
        let locationId = '';
        if (responses.length > 0) {
            locationId = responses[0].get(0).locationId ?? '';
        }
        const lastReading = await getPumpmonDReadingFromKV(locationId);
        const totalizers = buildTotalizers(lastReading, locationId) ?? {};
        let version = JSON.stringify(totalizers || {}).hashCode();
        return response.status(200).send({ version, totalizers });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});


export const getLatestReadings = (async (request, response) => {
    try {
        const { tenantId } = request.query;
        if (!tenantId) {
            return response.status(400).send({ "error": "Missing required fields tenantId" });
        }
        let result = await getAllReadingsFromKV('pumpmon_d:*:data');
        response.status(200).send(result);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getPumpmonDSessions = (async (request, response) => {
    try {
        const { locationId = '', farmId = '', startDate = '', endDate = '' } = request.query;
        const tz = request.headers.tz || 'Asia/Kolkata';

        if (!locationId && !farmId) {
            return response.status(400).send({ message: 'Provide at least one of: locationId, farmId' });
        }

        if (!startDate || !endDate) {
            return response.status(400).send({ message: 'Missing required query params: startDate, endDate' });
        }

        const rows = await getPumpmonDSessionsFromDB(locationId, startDate, endDate, farmId, tz);
        return response.status(200).send(rows || []);
    } catch (error) {
        console.log(`[PUMPMON-D] getPumpmonDSessions error: ${error.message}`);
        return response.status(400).send("Internal server error");
    }
});

pumpmonDApiRouter.post('/createPumpmonDReadings', authenticateUser, logUserActivity, createPumpmonDReadings);
pumpmonDApiRouter.get('/getconfiguration', getconfiguration);
pumpmonDApiRouter.get('/getTotalizers', getTotalizers);
pumpmonDApiRouter.get('/getLatestReadings', getLatestReadings);
pumpmonDApiRouter.get('/getPumpmonDSessions', getPumpmonDSessions);
