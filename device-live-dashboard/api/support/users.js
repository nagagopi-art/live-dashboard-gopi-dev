import express from 'express';
import {
    createUser as createUserFromDB,
    getUsers as getUsersFromDB,
    updateUser as updateUserFromDB,
    deleteUser as deleteUserFromDB
} from '../../interfaces/db/support/users.js';
import { logger } from '../../interfaces/logger.js';

const { Router } = express;
export const usersApiRouter = Router();

const createUser = async (request, response) => {
    try {
        const userData = request.body;

        // Basic validation
        if (!userData.user_nextvue_id) {
            return response.status(400).send({ error: 'Missing required field: user_nextvue_id' });
        }

        const result = await createUserFromDB(userData);
        response.status(200).send({ message: 'User created successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while creating user' });
    }
};

const getUsers = async (request, response) => {
    try {
        const filters = {
            id: request.query.id,
            mobile_number: request.query.mobile_number,
            user_nextvue_id: request.query.user_nextvue_id
        };

        const result = await getUsersFromDB(filters);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while fetching users' });
    }
};

const updateUser = async (request, response) => {
    try {
        const { id } = request.params;
        const updateData = request.body;

        if (!id) {
            return response.status(400).send({ error: 'Missing required parameter: id' });
        }

        const result = await updateUserFromDB(id, updateData);
        response.status(200).send({ message: 'User updated successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while updating user' });
    }
};

const deleteUser = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id) {
            return response.status(400).send({ error: 'Missing required parameter: id' });
        }

        const result = await deleteUserFromDB(id);
        response.status(200).send({ message: 'User deleted successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while deleting user' });
    }
};

usersApiRouter.post('/createUser', createUser);
usersApiRouter.get('/getUsers', getUsers);
usersApiRouter.put('/updateUser/:id', updateUser);
usersApiRouter.delete('/deleteUser/:id', deleteUser);
