import express from 'express';
const { Router } = express;
import { getPondBotConfigFromDB } from '../interfaces/db/pond_bot.js';
import { pushPondBotReadingsToNATS } from '../interfaces/nats/publisher.js';
import { broadcastPondBotReadingsToSocket } from '../interfaces/socket.js';
import { getAllReadingsFromKV, getPondBotReadingFromKV, savePondBotReadingToKV } from '../interfaces/kv.js';
export const pondBotApiRouter = Router();

// waypoints/pondBoundary/keepOutPolygons/keepOutCircles/returnPoints/feeding are
// stored as JSON strings on the AquaBot2Location Neo4j node (Neo4j can't hold
// nested maps/arrays as properties) -- expand them back into real objects/arrays here.
const parseJsonProp = (value, fallback) => {
    if (value === null || value === undefined || value === '') return fallback;
    if (typeof value === 'object') return value;
    try {
        return JSON.parse(value);
    } catch (error) {
        return fallback;
    }
};

const getconfiguration = async (request, response) => {
    try {
        const { deviceId = '' } = request.query;
        if (!deviceId) {
            return response.status(400).send('deviceId is required');
        }

        const responses = await getPondBotConfigFromDB(deviceId);
        let config = {
            locationName: '', locationId: '', farmId: '', pondId: '',
            cruiseSpeedMps: 0, routeLengthM: 0, totalDistanceM: 0, estimatedDurationMin: 0, totalFeedKg: 0,
            waypoints: [], pondBoundary: {}, keepOutPolygons: [], keepOutCircles: [], returnPoints: [], feeding: {}
        };
        if (responses.length > 0) {
            const { waypointsJson, pondBoundaryJson, keepOutPolygonsJson, keepOutCirclesJson, returnPointsJson, feedingJson, ...rest } = responses[0].get(0);
            config = {
                ...config,
                ...rest,
                waypoints: parseJsonProp(waypointsJson, []),
                pondBoundary: parseJsonProp(pondBoundaryJson, {}),
                keepOutPolygons: parseJsonProp(keepOutPolygonsJson, []),
                keepOutCircles: parseJsonProp(keepOutCirclesJson, []),
                returnPoints: parseJsonProp(returnPointsJson, []),
                feeding: parseJsonProp(feedingJson, {})
            };
        }

        const version = JSON.stringify(config || {}).hashCode();
        return response.status(200).send({ version, ...config });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
};

const createPondBotReadings = async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object') {
            return response.status(400).send('Post body should be of type object');
        }

        const { deviceId, epoch } = reqData;
        if (!deviceId || !epoch) {
            return response.status(400).send('Missing required fields, deviceId, epoch');
        }

        const serverEpoch = Math.round(new Date().getTime() / 1000);

        const responseObject = {
            statusCode: 200,
            statusMsg: "success.",
            serverEpoch: serverEpoch
        };

        // Ignore future packets
        if (epoch > serverEpoch) {
            console.log(`Future Packet received from pondbot : ${deviceId}`);
            return response.status(200).send(responseObject);
        }

        response.status(200).send(responseObject);

        let dtFromEpoc = new Date(0);
        dtFromEpoc.setSeconds(epoch);
        const epochDate = dtFromEpoc.toISOString();
        const reading = { ...reqData, epochDate };

        setImmediate(async () => {
            try {
                await Promise.all([
                    pushPondBotReadingsToNATS(reading),
                    broadcastPondBotReadingsToSocket(reading),
                    savePondBotReadingToKV(reading)
                ]);
            } catch (err) {
                console.log(`[createPondBotReadings] Error processing reading for ${deviceId}: ${err.message}`);
            }
        });
    } catch (error) {
        console.error(error);
        return response.status(400).send("Internal server error");
    }
};

const getLatestReading = async (request, response) => {
    try {
        const { locationId } = request.query;
        if (!locationId) {
            return response.status(400).send('locationId is required');
        }

        const reading = await getPondBotReadingFromKV(locationId);
        return response.status(200).send(reading || {});
    } catch (error) {
        response.status(400).send("Internal server error");
    }
};

const getLatestReadings = async (request, response) => {
    try {
        const result = await getAllReadingsFromKV('pond_bot:*:data');
        response.status(200).send(result);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
};

pondBotApiRouter.post('/createPondBotReadings', createPondBotReadings);
pondBotApiRouter.get('/getconfiguration', getconfiguration);
pondBotApiRouter.get('/getLatestReading', getLatestReading);
pondBotApiRouter.get('/getLatestReadings', getLatestReadings);
