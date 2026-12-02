import express from 'express';
const { Router } = express;
import { pushWaterLevelSensorReadingToNATS } from "../interfaces/nats/publisher.js";
import { broadcastWaterLevelSensorReadingsToSocket } from "../interfaces/socket.js";
import { getAllReadingsFromKV, saveWaterLevelSensorReadingToKV } from '../interfaces/kv.js';
import { getWaterLevelSensorConfigFromDB, getWaterLevelSensorReadingsFromDB } from '../interfaces/db/water_level_sensor.js';
export const waterLevelSensorApiRouter = Router();

export const createWaterLevelSensorReadings = async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object') {
            return response.status(400).send('Post body should be of type object');
        }

        const { deviceId, epoch, waterlevelLocationId } = reqData;
        if (!deviceId || !epoch || !waterlevelLocationId) {
            return response.status(400).send({ error: 'Missing required fields: deviceId, epoch, waterlevelLocationId' });
        }

        const serverEpoch = Math.round(new Date().getTime() / 1000);
        if (epoch > serverEpoch) {
            console.log(`Future packet received from water level sensor: ${deviceId}`);
            return response.status(200).send({ statusCode: 200, statusMsg: 'success.', serverEpoch });
        }

        response.status(200).send({ statusCode: 200, statusMsg: 'success.', serverEpoch });

        setImmediate(async () => {
            try {
                await Promise.all([
                    pushWaterLevelSensorReadingToNATS(reqData),
                    broadcastWaterLevelSensorReadingsToSocket(reqData),
                    saveWaterLevelSensorReadingToKV(reqData)
                ]);
            } catch (err) {
                console.log(`[createWaterLevelSensorReadings] Error processing packet for ${deviceId}: ${err.message}`);
            }
        });
    } catch (error) {
        response.status(400).send('Internal server error');
    }
};

const getWaterLevelSensorLatestReadings = async (_req, response) => {
    try {
        const result = await getAllReadingsFromKV('waterlevelsensor:*:data');
        return response.status(200).send(result);
    } catch (error) {
        response.status(500).send('Internal server error');
    }
};

const getWaterLevelSensorReadings = async (request, response) => {
    try {
        const { locationId, startDateTime, endDateTime } = request.query;
        if (!locationId || !startDateTime || !endDateTime) {
            return response.status(400).send({ error: 'Missing required fields: locationId, startDateTime, endDateTime' });
        }
        const result = await getWaterLevelSensorReadingsFromDB(locationId, startDateTime, endDateTime);
        return response.status(200).send(result);
    } catch (error) {
        response.status(500).send('Internal server error');
    }
};

const getWaterLevelSensorConfig = async (request, response) => {
    try {
        const { deviceId } = request.query;
        if (!deviceId) {
            return response.status(400).send({ error: 'Missing required field: deviceId' });
        }

        const result = await getWaterLevelSensorConfigFromDB(deviceId.toUpperCase());
        let config = {};
        if (result.length > 0) {
            const row = result[0].get(0);
            config.waterlevelLocationId = row.waterlevelLocationId || '';
            config.reportingIntervalSec = row.reportingIntervalSec != null ? parseFloat(row.reportingIntervalSec) : 0;
            config.rangeMax_m = row.rangeMax_m || 0;
            config.active = row.active ? 1 : 0;
        }

        const version = JSON.stringify(config).hashCode();
        return response.status(200).send({ version, config });
    } catch (error) {
        console.log(error.message);
        response.status(500).send('Internal server error');
    }
};

waterLevelSensorApiRouter.get('/getconfiguration', getWaterLevelSensorConfig);
waterLevelSensorApiRouter.post('/createWaterLevelSensorReadings', createWaterLevelSensorReadings);
waterLevelSensorApiRouter.get('/getWaterLevelSensorLatestReadings', getWaterLevelSensorLatestReadings);
waterLevelSensorApiRouter.get('/getWaterLevelSensorReadings', getWaterLevelSensorReadings);
