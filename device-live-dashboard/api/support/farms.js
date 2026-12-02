import express from 'express';
import {
    createFarm as createFarmFromDB,
    getFarms as getFarmsFromDB,
    updateFarm as updateFarmFromDB,
    deleteFarm as deleteFarmFromDB,
    getFarmWithGroups as getFarmWithGroupsFromDB,
    getFarmsWithGroups as getFarmsWithGroupsFromDB,
    getFarmsFromNeo4j as getFarmsFromNeo4jFromDB,
    getFarmsFullTreeFromNeo4j as getFarmsFullTreeFromNeo4jFromDB
} from '../../interfaces/db/support/farms.js';
import { logger } from '../../interfaces/logger.js';

const { Router } = express;
export const farmsApiRouter = Router();

const createFarm = async (request, response) => {
    try {
        const farmData = request.body;

        // Basic validation
        if (!farmData.farm_id) {
            return response.status(400).send({ error: 'Missing required field: farm_id' });
        }

        const result = await createFarmFromDB(farmData);
        response.status(200).send({ message: 'Farm created successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while creating farm' });
    }
};

const getFarms = async (request, response) => {
    try {
        const filters = {
            farm_id: request.query.farm_id,
            farm_name: request.query.farm_name
        };

        const result = await getFarmsFromDB(filters);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while fetching farms' });
    }
};

const updateFarm = async (request, response) => {
    try {
        const { farm_id } = request.params;
        const updateData = request.body;

        if (!farm_id) {
            return response.status(400).send({ error: 'Missing required parameter: farm_id' });
        }

        const result = await updateFarmFromDB(farm_id, updateData);
        response.status(200).send({ message: 'Farm updated successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while updating farm' });
    }
};

const deleteFarm = async (request, response) => {
    try {
        const { farm_id } = request.params;

        if (!farm_id) {
            return response.status(400).send({ error: 'Missing required parameter: farm_id' });
        }

        const result = await deleteFarmFromDB(farm_id);
        response.status(200).send({ message: 'Farm deleted successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while deleting farm' });
    }
};

const getFarmWithGroups = async (request, response) => {
    try {
        const { farm_id } = request.params;

        if (!farm_id) {
            return response.status(400).send({ error: 'Missing required parameter: farm_id' });
        }

        const result = await getFarmWithGroupsFromDB(farm_id);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        if (error.message.includes('not found')) {
            return response.status(404).send({ error: error.message });
        }
        response.status(500).send({ error: 'Internal server error while fetching farm with groups' });
    }
};

// GET /api/support/farms/source — this server's own farms from Neo4j, tagged with SERVER_NAME (for sync-farms-all-servers.js).
const getFarmsSource = async (request, response) => {
    try {
        const farms = await getFarmsFromNeo4jFromDB();
        const server_name = process.env.SERVER_NAME;
        response.status(200).send({
            server_name,
            farms: farms.map(farm => ({ ...farm, server_name })),
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while fetching farms source' });
    }
};

// GET /api/support/farms/full-tree-source — this server's full farm->pond->zone->feeder/feedmon
// tree from Neo4j, tagged with SERVER_NAME. Called both locally and remotely by
// api/farm-tree-report.js to build the combined cross-server Excel report.
const getFarmsFullTreeSource = async (request, response) => {
    try {
        const farms = await getFarmsFullTreeFromNeo4jFromDB();
        const server_name = process.env.SERVER_NAME;
        response.status(200).send({ server_name, farms });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while fetching farms full-tree source' });
    }
};

const getFarmsWithGroups = async (request, response) => {
    try {
        const result = await getFarmsWithGroupsFromDB();
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while fetching farms with groups' });
    }
};

farmsApiRouter.post('/createFarm', createFarm);
farmsApiRouter.get('/getFarms', getFarms);
farmsApiRouter.get('/source', getFarmsSource);
farmsApiRouter.get('/full-tree-source', getFarmsFullTreeSource);
farmsApiRouter.get('/getFarmWithGroups/:farm_id', getFarmWithGroups);
farmsApiRouter.get('/getFarmsWithGroups', getFarmsWithGroups);
farmsApiRouter.put('/updateFarm/:farm_id', updateFarm);
farmsApiRouter.delete('/deleteFarm/:farm_id', deleteFarm);
