// water_parameters.js
import express from 'express';
const { Router } = express;
import { createWaterParameterInDB, getAllWaterParametersFromDB } from '../interfaces/db/water_parameters.js'; // Adjust the path as necessary
import { logger } from '../interfaces/logger.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';

export const waterParametersApiRouter = Router();

// API to create a new water parameter entry
export const createWaterParameter = async (request, response) => {
    try {
        const {
            alkalinity = 0.0, salinity = 0.0, nitrate = 0, potassium = 0, magnesium = 0, ammonia = 0, calcium = 0, sodium = 0, hardness = 0, do: _do = 0.0, ph = 0.0,
            farmId = '', pondId = '', pondName = '', imgUrls = '', epoch = 0
        } = request.body;

        if (!epoch) {
            return response.status(400).send({ "error": "Missing required field epoch" });
        }
        let dtFromEpoc = new Date(0);
        dtFromEpoc.setSeconds(epoch);
        let epochDate = dtFromEpoc.toISOString();

        const result = await createWaterParameterInDB(
            alkalinity, salinity, nitrate, potassium, magnesium, ammonia, calcium, sodium, hardness, _do, ph,
            farmId, pondId, pondName, imgUrls, epoch, epochDate
        );
        response.status(200).send({ "message": "success" });
    } catch (error) {
        response.status(500).send("Internal server error");
    }
};

// API to get all water parameter entries
export const getWaterParameters = async (request, response) => {
    try {
        const { tz = "Asia/Kolkata",   farmId, pondId,startDate, endDate } = request.query;
        if (!(farmId || pondId) || !startDate || !endDate) {
            return response.status(400).send({ "error": "Missing required fields waterParameters, farmId or pondId, startDate, endDate" });
        }
        const result = await getAllWaterParametersFromDB(tz,farmId,pondId, startDate, endDate);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send("Internal server error");
    }
};

waterParametersApiRouter.post('/createWaterParameter', authenticateUser, logUserActivity, createWaterParameter);
waterParametersApiRouter.get('/getWaterParameters', getWaterParameters);

export default waterParametersApiRouter;