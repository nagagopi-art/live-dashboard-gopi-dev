import express from 'express';
import { logger } from '../interfaces/logger.js';
import { getFarmPondsWithZonesAndFeedersFromDB } from '../interfaces/db/feeder-sensor.js';
import { getFarmBoardFromNeo4j } from '../interfaces/db/organizations.js';
import { SENSOR_TYPE } from '../enum.js';

const { Router } = express;
export const farmPondsApiRouter = Router();

const getFarmPonds = async (request, response) => {
    try {
        const { farmId, sensorType = SENSOR_TYPE.FEEDER } = request.query;
        if (!farmId) {
            return response.status(400).send('farmId is required');
        }

        const data = await getFarmPondsWithZonesAndFeedersFromDB(farmId, sensorType);

        return response.status(200).send({
            message: "success",
            data
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send('Internal server error');
    }
};

const getFarmBoard = async (request, response) => {
    try {
        const { farmId } = request.params;

        const board = await getFarmBoardFromNeo4j(farmId);
        if (board === null) {
            return response.status(404).send({ message: 'Farm not found' });
        }

        return response.status(200).send(board);
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ message: 'Internal server error' });
    }
};

// Route
farmPondsApiRouter.get('/getPondDetails', getFarmPonds);
farmPondsApiRouter.get('/:farmId/board', getFarmBoard);
