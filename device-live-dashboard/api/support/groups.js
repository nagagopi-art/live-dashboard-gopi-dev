import express from 'express';
import {
    createGroup as createGroupFromDB,
    getGroups as getGroupsFromDB,
    updateGroup as updateGroupFromDB,
    deleteGroup as deleteGroupFromDB,
    createMultipleGroups as createMultipleGroupsFromDB,
    deleteGroupsByFarmId as deleteGroupsByFarmIdFromDB,
    upsertGroupsByFarmId as upsertGroupsByFarmIdFromDB
} from '../../interfaces/db/support/groups.js';
import { logger } from '../../interfaces/logger.js';

const { Router } = express;
export const groupsApiRouter = Router();

const createGroup = async (request, response) => {
    try {
        const groupData = request.body;

        // Basic validation
        if (!groupData.group_name || !groupData.farm_id) {
            return response.status(400).send({ error: 'Missing required fields: group_name, farm_id' });
        }

        const result = await createGroupFromDB(groupData);
        response.status(200).send({ message: 'Group created successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while creating group' });
    }
};

const getGroups = async (request, response) => {
    try {
        const filters = {
            id: request.query.id,
            group_chat_id: request.query.group_chat_id,
            farm_id: request.query.farm_id
        };

        const result = await getGroupsFromDB(filters);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while fetching groups' });
    }
};

const updateGroup = async (request, response) => {
    try {
        const { id } = request.params;
        const updateData = request.body;

        if (!id) {
            return response.status(400).send({ error: 'Missing required parameter: id' });
        }

        const result = await updateGroupFromDB(id, updateData);
        response.status(200).send({ message: 'Group updated successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while updating group' });
    }
};

const deleteGroup = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id) {
            return response.status(400).send({ error: 'Missing required parameter: id' });
        }

        const result = await deleteGroupFromDB(id);
        response.status(200).send({ message: 'Group deleted successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while deleting group' });
    }
};

const createMultipleGroups = async (request, response) => {
    try {
        const { farm_id, groups } = request.body;

        // Basic validation
        if (!farm_id) {
            return response.status(400).send({ error: 'Missing required field: farm_id' });
        }
        if (!Array.isArray(groups) || groups.length === 0) {
            return response.status(400).send({ error: 'Missing required field: groups (must be non-empty array)' });
        }

        // Validate each group has required fields
        for (let i = 0; i < groups.length; i++) {
            const group = groups[i];
            if (!group.group_name || !group.group_chat_id) {
                return response.status(400).send({ 
                    error: `Group at index ${i} missing required fields: group_name and group_chat_id` 
                });
            }
        }

        const result = await createMultipleGroupsFromDB(farm_id, groups);
        response.status(200).send({ message: 'Groups created successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while creating multiple groups' });
    }
};

const deleteGroupsByFarmId = async (request, response) => {
    try {
        const { farmId } = request.params;

        if (!farmId) {
            return response.status(400).send({ error: 'Missing required parameter: farmId' });
        }

        const result = await deleteGroupsByFarmIdFromDB(farmId);
        response.status(200).send({ message: 'Groups deleted successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while deleting groups by farmId' });
    }
};

const upsertGroupsByFarmId = async (request, response) => {
    try {
        const { farmId, groups } = request.body;

        if (!farmId) {
            return response.status(400).send({ error: 'Missing required field: farmId' });
        }
        if (!Array.isArray(groups)) {
            return response.status(400).send({ error: 'Missing required field: groups (must be an array)' });
        }

        // Validate each group has required fields
        for (let i = 0; i < groups.length; i++) {
            const group = groups[i];
            if (!group.group_name || !group.group_chat_id) {
                return response.status(400).send({ 
                    error: `Group at index ${i} missing required fields: group_name and group_chat_id` 
                });
            }
        }

        const result = await upsertGroupsByFarmIdFromDB(farmId, groups);
        response.status(200).send({ message: 'Groups upserted successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while upserting groups by farmId' });
    }
};

groupsApiRouter.post('/createGroup', createGroup);
groupsApiRouter.post('/createMultipleGroups', createMultipleGroups);
groupsApiRouter.get('/getGroups', getGroups);
groupsApiRouter.put('/updateMultipleGroups', upsertGroupsByFarmId);
groupsApiRouter.delete('/deleteGroup/:id', deleteGroup);
groupsApiRouter.delete('/deleteGroups/:farmId', deleteGroupsByFarmId);
