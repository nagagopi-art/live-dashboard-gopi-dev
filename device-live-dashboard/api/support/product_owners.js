import express from 'express';
import {
    createProductOwner as createProductOwnerFromDB,
    getProductOwners as getProductOwnersFromDB,
    updateProductOwner as updateProductOwnerFromDB,
    deleteProductOwner as deleteProductOwnerFromDB
} from '../../interfaces/db/support/product_owners.js';
import { logger } from '../../interfaces/logger.js';

const { Router } = express;
export const productOwnersApiRouter = Router();

const createProductOwner = async (request, response) => {
    try {
        const ownerData = request.body;

        // Basic validation
        if (!ownerData.product_type_id || !ownerData.user_id) {
            return response.status(400).send({ error: 'Missing required fields: product_type_id, user_id' });
        }

        const result = await createProductOwnerFromDB(ownerData);
        response.status(200).send({ message: 'Product owner created successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while creating product owner' });
    }
};

const getProductOwners = async (request, response) => {
    try {
        const filters = {
            id: request.query.id,
            product_type_id: request.query.product_type_id,
            user_id: request.query.user_id
        };

        const result = await getProductOwnersFromDB(filters);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while fetching product owners' });
    }
};

const updateProductOwner = async (request, response) => {
    try {
        const { id } = request.params;
        const updateData = request.body;

        if (!id) {
            return response.status(400).send({ error: 'Missing required parameter: id' });
        }

        const result = await updateProductOwnerFromDB(id, updateData);
        response.status(200).send({ message: 'Product owner updated successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while updating product owner' });
    }
};

const deleteProductOwner = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id) {
            return response.status(400).send({ error: 'Missing required parameter: id' });
        }

        const result = await deleteProductOwnerFromDB(id);
        response.status(200).send({ message: 'Product owner deleted successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while deleting product owner' });
    }
};

productOwnersApiRouter.post('/createProductOwner', createProductOwner);
productOwnersApiRouter.get('/getProductOwners', getProductOwners);
productOwnersApiRouter.put('/updateProductOwner/:id', updateProductOwner);
productOwnersApiRouter.delete('/deleteProductOwner/:id', deleteProductOwner);
