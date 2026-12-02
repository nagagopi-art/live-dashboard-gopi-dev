import express from 'express';
import { logger } from '../interfaces/logger.js';
import { getFarmsByUserIdFromDB  , getUserDeviceStatsFromDB } from '../interfaces/db/user-farms.js';

const { Router } = express;
export const userFarmsApiRouter = Router();

const getUserFarms = async (request, response) => {
    try {
        const { userid } = request.query;
        const farms = await getFarmsByUserIdFromDB(userid);

        return response.status(200).send({
            message: "success",
            data: farms
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({
            message: 'Internal server error'
        });
    }
};

const getUserDeviceStats = async (request, response) => {
    try {
        const { name } = request.query;
        const data = await getUserDeviceStatsFromDB({ name: name });

        return response.status(200).send({
            message: "success",
            count: data.length,
            data: data
        });
    } catch (error) {
        console.error("API Error:", error.message);
        response.status(500).send({
            message: 'Internal server error'
        });
    }
};

userFarmsApiRouter.get('/getUserFarms', getUserFarms);
userFarmsApiRouter.get('/getUserDeviceStats', getUserDeviceStats);