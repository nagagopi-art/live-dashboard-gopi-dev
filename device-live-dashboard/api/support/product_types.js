import express from 'express';
import {
    createProductType as createProductTypeFromDB,
    getProductTypes as getProductTypesFromDB,
    updateProductType as updateProductTypeFromDB,
    deleteProductType as deleteProductTypeFromDB,
    getProductTypesWithOwners as getProductTypesWithOwnersFromDB,
    createProductTypeWithOwners as createProductTypeWithOwnersFromDB,
    updateProductTypeWithOwners as updateProductTypeWithOwnersFromDB
} from '../../interfaces/db/support/product_types.js';
import { logger } from '../../interfaces/logger.js';

const { Router } = express;
export const productTypesApiRouter = Router();

// Jira board a product type's tickets are created on. 'NONE' = no Jira issue at all.
// Validated on write so a typo can't silently route tickets to a non-existent project.
const VALID_JIRA_BOARDS = ['NXVSW', 'NXVFW', 'NONE'];

const validateJiraBoard = (jira_board) =>
    (jira_board === undefined || VALID_JIRA_BOARDS.includes(jira_board))
        ? null
        : `Invalid jira_board '${jira_board}'. Must be one of: ${VALID_JIRA_BOARDS.join(', ')}`;

const createProductType = async (request, response) => {
    try {
        const typeData = request.body;

        // Basic validation
        if (!typeData.product_type) {
            return response.status(400).send({ error: 'Missing required field: product_type' });
        }

        const boardError = validateJiraBoard(typeData.jira_board);
        if (boardError) {
            return response.status(400).send({ error: boardError });
        }

        const result = await createProductTypeFromDB(typeData);
        response.status(200).send({ message: 'Product type created successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while creating product type' });
    }
};

const getProductTypes = async (request, response) => {
    try {
        const filters = {
            id: request.query.id,
            product_type: request.query.product_type
        };

        const result = await getProductTypesFromDB(filters);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while fetching product types' });
    }
};

const getProductTypesWithOwners = async (request, response) => {
    try {
        const filters = {
            id: request.query.id,
            product_type: request.query.product_type
        };

        const result = await getProductTypesWithOwnersFromDB(filters);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while fetching product types with owners' });
    }
};

const updateProductType = async (request, response) => {
    try {
        const { id } = request.params;
        const updateData = request.body;

        if (!id) {
            return response.status(400).send({ error: 'Missing required parameter: id' });
        }

        const boardError = validateJiraBoard(updateData.jira_board);
        if (boardError) {
            return response.status(400).send({ error: boardError });
        }

        const result = await updateProductTypeFromDB(id, updateData);
        response.status(200).send({ message: 'Product type updated successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while updating product type' });
    }
};

const deleteProductType = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id) {
            return response.status(400).send({ error: 'Missing required parameter: id' });
        }

        const result = await deleteProductTypeFromDB(id);
        response.status(200).send({ message: 'Product type deleted successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while deleting product type' });
    }
};

const createProductTypeWithOwners = async (request, response) => {
    try {
        const data = request.body;

        // Basic validation
        if (!data.product_type || !Array.isArray(data.owners)) {
            return response.status(400).send({ error: 'Missing required fields: product_type (string) and owners (array)' });
        }

        const boardError = validateJiraBoard(data.jira_board);
        if (boardError) {
            return response.status(400).send({ error: boardError });
        }

        const result = await createProductTypeWithOwnersFromDB(data);
        response.status(200).send({ message: 'Product type with owners created successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while creating product type with owners' });
    }
};

const updateProductTypeWithOwners = async (request, response) => {
    try {
        const data = request.body;

        // Basic validation
        if (!data.id || !Array.isArray(data.owners)) {
            return response.status(400).send({ error: 'Missing required fields: id and owners (array)' });
        }

        const boardError = validateJiraBoard(data.jira_board);
        if (boardError) {
            return response.status(400).send({ error: boardError });
        }

        const result = await updateProductTypeWithOwnersFromDB(data);
        response.status(200).send({ message: 'Product type with owners updated successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        if (error.message.includes('not found')) {
            return response.status(404).send({ error: error.message });
        }
        response.status(500).send({ error: 'Internal server error while updating product type with owners' });
    }
};

productTypesApiRouter.post('/createProductType', createProductType);
productTypesApiRouter.get('/getProductTypes', getProductTypes);
productTypesApiRouter.get('/getProductTypesWithOwners', getProductTypesWithOwners);
productTypesApiRouter.put('/updateProductType/:id', updateProductType);
productTypesApiRouter.delete('/deleteProductType/:id', deleteProductType);
productTypesApiRouter.post('/createProductTypeWithOwners', createProductTypeWithOwners);
productTypesApiRouter.put('/updateProductTypeWithOwners', updateProductTypeWithOwners);
