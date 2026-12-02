import {
    createCategoryType as createCategoryTypeFromDB,
    getCategoryTypes as getCategoryTypesFromDB,
    updateCategoryType as updateCategoryTypeFromDB,
    deleteCategoryType as deleteCategoryTypeFromDB
} from '../../interfaces/db/support/category_types.js';
import { logger } from '../../interfaces/logger.js';

export const createCategoryType = async (request, response) => {
    try {
        const typeData = request.body;

        if (!typeData.name) {
            return response.status(400).send({ error: 'Missing required field: name' });
        }

        const result = await createCategoryTypeFromDB(typeData);
        response.status(200).send({ message: 'Category type created successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while creating category type' });
    }
};

export const getCategoryTypes = async (request, response) => {
    try {
        const filters = {
            id: request.query.id,
            name: request.query.name
        };

        const result = await getCategoryTypesFromDB(filters);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while fetching category types' });
    }
};

export const updateCategoryType = async (request, response) => {
    try {
        const { id } = request.params;
        const updateData = request.body;

        if (!id) {
            return response.status(400).send({ error: 'Missing required parameter: id' });
        }

        const result = await updateCategoryTypeFromDB(id, updateData);
        response.status(200).send({ message: 'Category type updated successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while updating category type' });
    }
};

export const deleteCategoryType = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id) {
            return response.status(400).send({ error: 'Missing required parameter: id' });
        }

        const result = await deleteCategoryTypeFromDB(id);
        response.status(200).send({ message: 'Category type deleted successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while deleting category type' });
    }
};
