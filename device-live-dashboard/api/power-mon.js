import express from 'express';
const { Router } = express;
import { logGetConfigToNATS, pushPowerMonReadingsToNATS } from '../interfaces/nats/publisher.js'
import { broadcastPowerMonReadingsToSocket } from '../interfaces/socket.js'
import { authenticateUser, logUserActivity } from './auth-platform.js';
export const powerMonApiRouter = Router();
import fetch from 'node-fetch';
import { format, getLocalISOString, safeParseArray } from '../utils.js';
import { getLatestPowerMonReadingsFromDB, getPowerMonConfigFromDB } from '../interfaces/db/power-mon.js';
import { getAllReadingsFromKV, savePowerMonRedingToKV } from '../interfaces/kv.js';

const createPowerMonReadings = async (request, response) => {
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
            console.log(`Future Packet received from feeder : ${deviceId}`);
            return response.status(200).send(responseObject);
        }

        // Process only valid/current packets
        await Promise.all([
            broadcastPowerMonReadingsToSocket(reqData),
            pushPowerMonReadingsToNATS(reqData),
            savePowerMonRedingToKV(reqData)
        ]);

        return response.status(200).send(responseObject);

    } catch (error) {
        console.error(error);
        return response.status(400).send("Internal server error");
    }
};

const getconfiguration = (async (request, response) => {
    try {
        let { deviceId = '' } = request.query;

        if (!deviceId) {
            return response.status(400).send('deviceId is required')
        }

        let responses = await getPowerMonConfigFromDB(deviceId);
        let configs = {};
        if (responses.length > 0) {
            configs = responses[0].get(0);
        }
        await logGetConfigToNATS({ device: "PowerMon-Config", deviceId, ...configs });
        let version = JSON.stringify(configs || {}).hashCode();
        return response.status(200).send({ version, config: configs });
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
        let result = await getAllReadingsFromKV('powermon:*:data');  //getLatestPowerMonReadingsFromDB(tenantId);
        response.status(200).send(result);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const cachePowerMonLatestReadings = (async (request, response) => {
    try {
        let result = await getLatestPowerMonReadingsFromDB();
        for (const reading of result) {
            await savePowerMonRedingToKV(reading);
        }result
        response.status(200).send("success");
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});
powerMonApiRouter.post('/createPowerMonReadings', authenticateUser, logUserActivity, createPowerMonReadings);
powerMonApiRouter.get('/getconfiguration', getconfiguration);
powerMonApiRouter.get('/getLatestReadings', getLatestReadings);
powerMonApiRouter.get('/cacheLatestRecords', cachePowerMonLatestReadings);
