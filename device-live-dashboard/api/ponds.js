import express from 'express';
import { logger } from '../interfaces/logger.js';
import { getPondBoardFromNeo4j } from '../interfaces/db/organizations.js';

const { Router } = express;
export const pondsApiRouter = Router();

const getPondBoard = async (request, response) => {
    try {
        const { pondId } = request.params;

        const board = await getPondBoardFromNeo4j(pondId);
        if (board === null) {
            return response.status(404).send({ message: 'Pond not found' });
        }

        return response.status(200).send(board);
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ message: 'Internal server error' });
    }
};

// Route
pondsApiRouter.get('/:pondId/board', getPondBoard);
