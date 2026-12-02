import express from 'express';
const { Router } = express;
import { logGetConfigToNATS, pushApfcReadingsToNATS } from '../interfaces/nats/publisher.js'
import { broadcastApfcReadingsToSocket } from '../interfaces/socket.js'
import { authenticateUser, logUserActivity } from './auth-platform.js';
export const apfcApiRouter = Router();
import { getApfcConfigFromDB } from '../interfaces/db/apfc.js';
import { saveApfcReadingToKV, getAllReadingsFromKV } from '../interfaces/kv.js';

const createApfcReadings = (async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object') {
            return response.status(400).send('Post body should be of type object');
        }

        if (!reqData.epochTime) {
            return response.status(400).send('epochTime required')
        }
        const reading = { ...reqData, epoch: reqData.epochTime };
        await Promise.all([broadcastApfcReadingsToSocket(reading), pushApfcReadingsToNATS(reading), saveApfcReadingToKV(reading)]);
        var serverEpoch = Math.round((new Date()).getTime() / 1000);
        const errInfo = {
            statusCode: 200,
            statusMsg: "success.",
            'serverEpoch': serverEpoch
        }

        return response.status(200).send(errInfo);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getconfiguration = (async (request, response) => {
    try {
        let { deviceId = '' } = request.query;

        if (!deviceId) {
            return response.status(400).send('deviceId is required')
        }

        let responses = await getApfcConfigFromDB(deviceId);
        let configs = {};
        if (responses.length > 0) {
            configs = responses[0].get(0);
        }
        await logGetConfigToNATS({ device: "APFC-Config", deviceId, ...configs });
        let version = JSON.stringify(configs || {}).hashCode();
        return response.status(200).send({ version, config: configs });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getLatestReadings = (async (request, response) => {
    try {
        let result = await getAllReadingsFromKV('apfc:*:data');
        return response.status(200).send(result);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

apfcApiRouter.post('/createApfcReadings', authenticateUser, logUserActivity, createApfcReadings);
apfcApiRouter.get('/getconfiguration', getconfiguration);
apfcApiRouter.get('/getAPFCLatestReadings', getLatestReadings);
