import express from 'express';
const { Router } = express;
import { pushPumpmonEReadingsToNATS } from '../interfaces/nats/publisher.js'
import { broadcastWaterPumpingReadingsToSocket } from '../interfaces/socket.js'
import { broadcastPumpmonEReadingsToSocket } from '../interfaces/socket.js'
import { authenticateUser, logUserActivity } from './auth-platform.js';
export const pumpmonEApiRouter = Router();
import { getAllReadingsFromKV, savePumpmonERedingToKV } from '../interfaces/kv.js';

const createPumpmonEReadings = (async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object') {
            return response.status(400).send('Post body should be of type object');
        }

        if (!reqData.epoch) {
            return response.status(400).send('epoch required')
        }
        await Promise.all([broadcastPumpmonEReadingsToSocket(reqData), pushPumpmonEReadingsToNATS(reqData), savePumpmonERedingToKV(reqData)]);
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

export const getLatestReadings = (async (request, response) => {
    try {
        const { tenantId } = request.query;
        if (!tenantId) {
            return response.status(400).send({ "error": "Missing required fields tenantId" });
        }
        let result = await getAllReadingsFromKV('pumpmon_e:*:data');
        response.status(200).send(result);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

pumpmonEApiRouter.post('/createPumpmonEReadings', authenticateUser, logUserActivity, createPumpmonEReadings);
pumpmonEApiRouter.get('/getLatestReadings', getLatestReadings);
