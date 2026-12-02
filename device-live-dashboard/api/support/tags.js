import {
    createTag as createTagFromDB,
    getTags as getTagsFromDB,
    updateTag as updateTagFromDB,
    deleteTag as deleteTagFromDB
} from '../../interfaces/db/support/tags.js';
import { logger } from '../../interfaces/logger.js';

export const createTag = async (request, response) => {
    try {
        const tagData = request.body;

        if (!tagData.name) {
            return response.status(400).send({ error: 'Missing required field: name' });
        }

        const result = await createTagFromDB(tagData);
        response.status(200).send({ message: 'Tag created successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        if (error.message.includes('duplicate key')) {
            return response.status(400).send({ error: `Tag '${request.body.name}' already exists` });
        }
        response.status(500).send({ error: 'Internal server error while creating tag' });
    }
};

export const getTags = async (request, response) => {
    try {
        const filters = {
            id: request.query.id,
            name: request.query.name,
            category: request.query.category
        };

        const result = await getTagsFromDB(filters);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while fetching tags' });
    }
};

export const updateTag = async (request, response) => {
    try {
        const { id } = request.params;
        const updateData = request.body;

        if (!id) {
            return response.status(400).send({ error: 'Missing required parameter: id' });
        }

        const result = await updateTagFromDB(id, updateData);
        response.status(200).send({ message: 'Tag updated successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while updating tag' });
    }
};

export const deleteTag = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id) {
            return response.status(400).send({ error: 'Missing required parameter: id' });
        }

        const result = await deleteTagFromDB(id);
        response.status(200).send({ message: 'Tag deleted successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while deleting tag' });
    }
};
