import express from 'express';
const { Router } = express;
import { logGetConfigToNATS, pushDASReadingsToNATS, pushDASSpecialFrameToNATS } from '../interfaces/nats/publisher.js'
import { broadcastDASReadingsToSocket } from '../interfaces/socket.js'
import { saveDASReadingToKV, getDASReadingFromKV, getAllReadingsFromKV } from '../interfaces/kv.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';
import { getDASConfigFromDB } from '../interfaces/db/das.js';
import { getDASHourRuntimeFromDB, getDASSessionsFromDB } from '../interfaces/db/das-special-frames.js';
import { getTimezoneOffset } from './feeder-sensor.js';
import { sendDeviceLog } from '../interfaces/device-log-consumer.js';
import { DAS_LOG_ACTION_TYPE } from '../enum.js';
export const dasApiRouter = Router();

const createDASReadings = async (request, response) => {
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
            console.log(`Future Packet received from DAS : ${deviceId}`);
            return response.status(200).send(responseObject);
        }

        // Process valid/current packets
        await Promise.all([
            broadcastDASReadingsToSocket(reqData),
            pushDASReadingsToNATS(reqData),
            saveDASReadingToKV(reqData)
        ]);

        return response.status(200).send(responseObject);

    } catch (error) {
        console.error(error);
        return response.status(400).send("Internal server error");
    }
};

// ---------------------------------------------------------------------------
// Special frames
// ---------------------------------------------------------------------------
// Separate from the periodic readings above. Two packet types, one table each
// (DAS is single-engine, so unlike starter's ports[] both map 1:1 onto a row):
//   frameType 'H' -> hourly engine run-time frame -> iot.das_hour_runtime
//   frameType 'S' -> one completed engine-run session -> iot.das_sessions
//
// Published to the DAS_SPECIAL_FRAMES stream and written by
// workers/das-special-frames.js. No Redis write: these are historical
// records, not a live view.
const createDASSpecialFrames = (async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object' || reqData === null || Array.isArray(reqData)) {
            return response.status(400).send('Post body should be of type object');
        }

        const { deviceId, epoch, frameType } = reqData;

        if (!deviceId || !epoch) {
            return response.status(400).send('Missing required fields, deviceId and epoch');
        }

        if (frameType !== 'H' && frameType !== 'S') {
            return response.status(400).send('Invalid or missing frameType, expected "H" or "S"');
        }

        const serverEpoch = Math.round((new Date()).getTime() / 1000);
        const responseObject = {
            statusCode: 200,
            statusMsg: "success.",
            serverEpoch
        };

        // Ignore future packets rather than letting them poison the time series.
        if (epoch > serverEpoch) {
            console.log(`[DAS-SPECIAL] Future packet received from DAS: ${deviceId}`);
            return response.status(200).send(responseObject);
        }

        await pushDASSpecialFrameToNATS(reqData);

        return response.status(200).send(responseObject);
    } catch (error) {
        console.log(`[DAS-SPECIAL] createDASSpecialFrames error: ${error.message}`);
        return response.status(400).send("Internal server error");
    }
});

// Shared validation for the special-frame GET endpoints.
// Query: locationId, farmId, date OR startDate/endDate  |  Header: tz (IANA zone, optional)
const parseSpecialFrameQuery = (request, response) => {
    const { locationId = '', farmId = '', date = '', startDate = '', endDate = '' } = request.query;
    const tz = request.headers.tz || '';

    if (!locationId && !farmId) {
        response.status(400).send({ message: 'Provide at least one of: locationId, farmId' });
        return null;
    }

    if (!date && !(startDate && endDate)) {
        response.status(400).send({ message: 'Provide either date, or both startDate and endDate' });
        return null;
    }

    return { locationId, farmId, date, startDate, endDate, tz };
};

const getDASHourRuntime = (async (request, response) => {
    try {
        const params = parseSpecialFrameQuery(request, response);
        if (!params) return;

        const result = await getDASHourRuntimeFromDB(params.locationId, params.date, params.farmId, params.tz, params.startDate, params.endDate);
        response.status(200).send(result);
    } catch (error) {
        console.log(`[DAS-SPECIAL] getDASHourRuntime error: ${error.message}`);
        response.status(500).send('Internal server error');
    }
});

const getDASSessions = (async (request, response) => {
    try {
        const params = parseSpecialFrameQuery(request, response);
        if (!params) return;

        const result = await getDASSessionsFromDB(params.locationId, params.date, params.farmId, params.tz, params.startDate, params.endDate);
        response.status(200).send(result);
    } catch (error) {
        console.log(`[DAS-SPECIAL] getDASSessions error: ${error.message}`);
        response.status(500).send('Internal server error');
    }
});

// thresholds/calibration are stored as JSON strings on the Neo4j node
// (Neo4j cannot hold nested maps as properties) -- expand it back into a
// real object here.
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
        lifetimeStartCount: reading.lifetimeStartCount ?? 0
    };
};

const getconfiguration = (async (request, response) => {
    try {
        let { deviceId = '' } = request.query;

        if (!deviceId) {
            return response.status(400).send('deviceId is required')
        }

        let responses = await getDASConfigFromDB(deviceId);
        let configs = {};
        let tz = "";
        if (responses.length > 0) {
            const { thresholdsJson, calibrationJson, ...rest } = responses[0].get(0);
            tz = rest.tz;
            configs = {
                ...rest,
                thresholds: parseJsonProp(thresholdsJson, {}),
                calibration: parseJsonProp(calibrationJson, {})
            };
        }
        const { tzHour, tzMin } = getTimezoneOffset(tz);
        configs.tzHr = tzHour;
        configs.tzMin = tzMin;
        await logGetConfigToNATS({ device: "DAS-Config", deviceId, ...configs });
        let version = JSON.stringify(configs || {}).hashCode();
        const body = { version, config: configs };
        response.status(200).send(body);

        setImmediate(async () => {
            try {
                await sendDeviceLog(deviceId, 'DAS', DAS_LOG_ACTION_TYPE.GET_CONFIGURATION, body);
            } catch (err) {
                console.log(`[DAS][getconfiguration] Error sending device log for ${deviceId}: ${err.message}`);
            }
        });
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

        let responses = await getDASConfigFromDB(deviceId);
        let locationId = '';
        if (responses.length > 0) {
            locationId = responses[0].get(0).locationId ?? '';
        }
        const lastReading = await getDASReadingFromKV(locationId);
        const totalizers = buildTotalizers(lastReading, locationId) ?? {};
        let version = JSON.stringify(totalizers || {}).hashCode();
        return response.status(200).send({ version, totalizers });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

export const getLatestReadings = (async (request, response) => {
    try {
        let result = await getAllReadingsFromKV('das:*:data');
        response.status(200).send(result);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

dasApiRouter.post('/createDASReadings', authenticateUser, logUserActivity, createDASReadings);
dasApiRouter.post('/createDASSpecialFrames', authenticateUser, logUserActivity, createDASSpecialFrames);
dasApiRouter.get('/getconfiguration', getconfiguration);
dasApiRouter.get('/getTotalizers', getTotalizers);
dasApiRouter.get('/getLatestReadings', getLatestReadings);
dasApiRouter.get('/getDASHourRuntime', getDASHourRuntime);
dasApiRouter.get('/getDASSessions', getDASSessions);
