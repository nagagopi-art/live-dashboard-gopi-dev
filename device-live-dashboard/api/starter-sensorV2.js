import express from 'express';
const { Router } = express;
import { logGetConfigToNATS, pushStarterV2ReadingsToNATS, pushStarterSpecialFrameToNATS } from '../interfaces/nats/publisher.js';
import { broadcastStarterV2ReadingsToSocket } from '../interfaces/socket.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';
import { getStarterV2ConfigFromDB, getStarterV2ReadingsFromDB } from '../interfaces/db/starter-v2.js';
import { getStarterHourRuntimeFromDB, getStarterAeratorSessionsFromDB } from '../interfaces/db/starter-special-frames.js';
import { saveStarterReadingToKV, getStarterReadingFromKV, getAllReadingsFromKV } from '../interfaces/kv.js';
import { getTimezoneOffset } from './feeder-sensor.js';
import { safeParseArray } from '../utils.js';
import { sendDeviceLog } from '../interfaces/device-log-consumer.js';
import { STARTER_LOG_ACTION_TYPE } from '../enum.js';

export const starterV2ApiRouter = Router();

// V2 of the starter APIs. The V1 packet carried parallel arrays
// (aeratorLocationIds[], currents[], onOffStates[] ...); the V2 packet nests one
// object per port under "ports" and adds starter-level fields (totalHp, v_ryb,
// phase_loss, faultCodes ...).
//
// This layer only fans out -- it performs no Postgres writes:
//   NATS  -> STARTER_V2 stream, consumed by workers/starter-v2.js, which writes
//            iot.starter_v2 (one row per packet) and iot.starter_v2_ports
//            (one row per port).
//   Redis -> the starter-level reading ONLY. Port/aerator data is deliberately
//            kept out of KV and lives in its own table instead.
//
// V2 traffic does not touch the V1 tables (iot.aerator / iot.aerator_lr).

// Redis holds the starter-level view only: strip `ports` before caching so the
// aerator data stays out of KV.
const buildStarterReadingForKV = (reqData) => {
    const { ports, ...starterOnly } = reqData;
    return starterOnly;
};

const createStarterReadingsV2 = (async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object' || reqData === null || Array.isArray(reqData)) {
            return response.status(400).send('Post body should be of type object');
        }

        if (!reqData.epoch) {
            return response.status(400).send('epoch required');
        }

        if (!reqData.deviceId) {
            return response.status(400).send('deviceId required');
        }

        if (reqData.ports !== undefined && !Array.isArray(reqData.ports)) {
            return response.status(400).send('ports should be an array');
        }

        const serverEpoch = Math.round((new Date()).getTime() / 1000);

        // Ignore future packets rather than letting them poison the time series.
        if (reqData.epoch > serverEpoch) {
            console.log(`[STARTER-V2] Future packet received from starter: ${reqData.deviceId}`);
            return response.status(200).send({
                statusCode: 200,
                statusMsg: "success.",
                serverEpoch
            });
        }

        await Promise.all([
            broadcastStarterV2ReadingsToSocket(reqData),
            pushStarterV2ReadingsToNATS(reqData),
            saveStarterReadingToKV(buildStarterReadingForKV(reqData))
        ]);

        return response.status(200).send({
            statusCode: 200,
            statusMsg: "success.",
            serverEpoch
        });
    } catch (error) {
        console.log(`[STARTER-V2] createStarterReadingsV2 error: ${error.message}`);
        return response.status(400).send("Internal server error");
    }
});

// Latest reading straight from Redis (key `starter:<locationId>:data`), which the
// create endpoint keeps current. Pass locationId for one starter, or omit it to
// get the latest reading for every starter.
//
// Redis holds the starter-level packet only -- `ports` is stripped before caching
// -- so port/aerator data is not part of this response. Use getStarterHistory for
// the stored packets including ports.
const getStarterLatestReadingsV2 = (async (request, response) => {
    try {
        const { locationId = '' } = request.query;

        if (locationId) {
            const reading = await getStarterReadingFromKV(locationId);
            return response.status(200).send(reading ? [reading] : []);
        }

        const readings = await getAllReadingsFromKV('starter:*:data');
        return response.status(200).send(readings || []);
    } catch (error) {
        console.log(`[STARTER-V2] getStarterLatestReadingsV2 error: ${error.message}`);
        return response.status(400).send("Internal server error");
    }
});

// Stored packets from Postgres, with the ports nested back under `ports`.
const getStarterHistory = (async (request, response) => {
    try {
        const { deviceId, limit = 20 } = request.query;
        if (!deviceId) {
            return response.status(400).send('Missing required field deviceId');
        }

        const parsedLimit = Number(limit);
        const safeLimit = Number.isFinite(parsedLimit) && parsedLimit > 0
            ? Math.min(Math.floor(parsedLimit), 1000)
            : 20;

        const responses = await getStarterV2ReadingsFromDB(deviceId, safeLimit);
        return response.status(200).send(responses || []);
    } catch (error) {
        console.log(`[STARTER-V2] getStarterHistory error: ${error.message}`);
        return response.status(400).send("Internal server error");
    }
});

const getconfigurationV2 = (async (request, response) => {
    try {
        const { deviceId } = request.query;

        if (!deviceId) {
            return response.status(400).send('deviceId cant be empty');
        }

        const records = await getStarterV2ConfigFromDB(deviceId);
        const rows = records.map(x => x.get(0));

        let minVoltage = 0, maxVoltage = 0, farmId = '', locationId = '', tz = '';
        const ports = [];

        for (const item of rows) {
            minVoltage = item.minVoltage ?? minVoltage;
            maxVoltage = item.maxVoltage ?? maxVoltage;
            farmId = item.farmId || farmId;
            locationId = item.locationId || locationId;
            tz = item.tz || tz;

            const maxCurrents = safeParseArray(item.maxCurrents);
            const minCurrents = safeParseArray(item.minCurrents);

            // Neo4j returns integer properties as {low, high}; normalise to Number.
            const portNo = Number(item.portNo) || 0;

            ports.push({
                port: portNo,
                aeratorLocationId: item.alId,
                aeratorLocationName: item.alName,
                pondId: item.pndId,
                pondName: item.pondName,
                hp: Number(item.hp) || 0,
                sequenceNumber: Number(item.sequenceNumber) || 0,
                maxCurrent: maxCurrents[portNo - 1] || 0,
                minCurrent: minCurrents[portNo - 1] || 0
            });
        }

        const { tzHour, tzMin } = getTimezoneOffset(tz);

        const version = `${JSON.stringify(ports || [])}+${minVoltage}+${maxVoltage}`.hashCode();
        response.setHeader('version', JSON.stringify(ports || []).hashCode());

        await logGetConfigToNATS({ device: "Starter-V2-Config", deviceId, ports });

        const body = {
            version, deviceId, locationId, farmId,
            minVoltage, maxVoltage, tz, tzHour, tzMin,
            ports
        };
        response.status(200).send(body);

        setImmediate(async () => {
            try {
                await sendDeviceLog(deviceId, 'Starter', STARTER_LOG_ACTION_TYPE.GET_CONFIGURATION, body);
            } catch (err) {
                console.log(`[STARTER-V2][getconfigurationV2] Error sending device log for ${deviceId}: ${err.message}`);
            }
        });
    } catch (error) {
        console.log(`[STARTER-V2] getconfigurationV2 error: ${error.message}`);
        return response.status(400).send("Internal server error");
    }
});


// ---------------------------------------------------------------------------
// Special frames
// ---------------------------------------------------------------------------
// Separate from the periodic readings above. Two packet types, one table each:
//   frameType 'H' -> hourly run-time frame, nests ports[] -> iot.starter_hour_runtime
//   frameType 'S' -> one completed aerator run (flat) -> iot.starter_aerator_sessions
//
// Published to the STARTER_SPECIAL_FRAMES stream and written by
// workers/starter-special-frames.js. No Redis write: these are historical
// records, not a live view.
const createStarterFrames = (async (request, response) => {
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

        if (frameType === 'H' && reqData.ports !== undefined && !Array.isArray(reqData.ports)) {
            return response.status(400).send('ports should be an array');
        }

        const serverEpoch = Math.round((new Date()).getTime() / 1000);
        const responseObject = {
            statusCode: 200,
            statusMsg: "success.",
            serverEpoch
        };

        // Ignore future packets rather than letting them poison the time series.
        if (epoch > serverEpoch) {
            console.log(`[STARTER-SPECIAL] Future packet received from starter: ${deviceId}`);
            return response.status(200).send(responseObject);
        }

        await pushStarterSpecialFrameToNATS(reqData);

        return response.status(200).send(responseObject);
    } catch (error) {
        console.log(`[STARTER-SPECIAL] createStarterFrames error: ${error.message}`);
        return response.status(400).send("Internal server error");
    }
});

// Shared validation for the special-frame GET endpoints.
// Scope: locationId and/or farmId -- at least one is required. Passing both
// narrows to that starter within that farm.
// Time window: either a single `date`, or a `startDate`/`endDate` range (both
// YYYY-MM-DD). One of the two forms is required -- these are hypertables
// partitioned on epoch_date, so an unbounded query would scan every chunk. Whole
// calendar days either way, with endDate inclusive.
const parseSpecialFrameQuery = (request, response) => {
    const { locationId = '', farmId = '', date = '', startDate = '', endDate = '' } = request.query;
    // Optional `tz` header (IANA zone, e.g. Asia/Kolkata): when present, the day
    // boundaries are farm-local wall-clock times instead of UTC.
    const tz = request.headers.tz || '';

    if (!locationId && !farmId) {
        response.status(400).send({ message: 'Provide at least one of: locationId, farmId' });
        return null;
    }

    if (!date && !(startDate && endDate)) {
        response.status(400).send({ message: 'Provide either date, or both startDate and endDate (YYYY-MM-DD)' });
        return null;
    }

    // `date` wins when both forms are sent, so the request stays unambiguous.
    return { locationId, farmId, date, startDate, endDate, tz };
};

const getStarterHourRuntime = (async (request, response) => {
    try {
        const params = parseSpecialFrameQuery(request, response);
        if (!params) return;
        const rows = await getStarterHourRuntimeFromDB(params.locationId, params.date, params.farmId, params.tz, params.startDate, params.endDate);
        return response.status(200).send(rows || []);
    } catch (error) {
        console.log(`[STARTER-SPECIAL] getStarterHourRuntime error: ${error.message}`);
        return response.status(400).send("Internal server error");
    }
});

const getStarterAeratorSessions = (async (request, response) => {
    try {
        const params = parseSpecialFrameQuery(request, response);
        if (!params) return;
        const rows = await getStarterAeratorSessionsFromDB(params.locationId, params.date, params.farmId, params.tz, params.startDate, params.endDate);
        return response.status(200).send(rows || []);
    } catch (error) {
        console.log(`[STARTER-SPECIAL] getStarterAeratorSessions error: ${error.message}`);
        return response.status(400).send("Internal server error");
    }
});

starterV2ApiRouter.post('/createStarterReadingsV2', authenticateUser, logUserActivity, createStarterReadingsV2);
starterV2ApiRouter.get('/getconfigurationV2', getconfigurationV2);
starterV2ApiRouter.get('/getStarterLatestReadingsV2', getStarterLatestReadingsV2);
starterV2ApiRouter.get('/getStarterHistory', getStarterHistory);
starterV2ApiRouter.post('/createStarterFrames', authenticateUser, logUserActivity, createStarterFrames);
starterV2ApiRouter.get('/getStarterHourRuntime', getStarterHourRuntime);
starterV2ApiRouter.get('/getStarterAeratorSessions', getStarterAeratorSessions);
