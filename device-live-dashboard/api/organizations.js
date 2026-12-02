import express from 'express';
import { logger } from '../interfaces/logger.js';
import { getOrganizationsFromNeo4j, getOrganizationFarmsFromNeo4j } from '../interfaces/db/organizations.js';

const { Router } = express;
export const organizationsApiRouter = Router();

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;

const parsePositiveInt = (value, fallback) => {
    if (value === undefined || value === '') return fallback;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 1) return null;
    return parsed;
};

const getOrganizations = async (request, response) => {
    try {
        const page = parsePositiveInt(request.query.page, 1);
        const pageSize = parsePositiveInt(request.query.pageSize, DEFAULT_PAGE_SIZE);

        if (page === null) {
            return response.status(400).send({ message: 'page must be a positive integer' });
        }
        if (pageSize === null || pageSize > MAX_PAGE_SIZE) {
            return response.status(400).send({ message: `pageSize must be a positive integer up to ${MAX_PAGE_SIZE}` });
        }

        const { total, data } = await getOrganizationsFromNeo4j(page, pageSize);

        return response.status(200).send({
            data,
            page,
            pageSize,
            total,
            totalPages: Math.ceil(total / pageSize),
        });
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ message: 'Internal server error' });
    }
};

const getOrganizationFarms = async (request, response) => {
    try {
        const { organizationId } = request.params;

        const farms = await getOrganizationFarmsFromNeo4j(organizationId);
        if (farms === null) {
            return response.status(404).send({ message: 'Organization not found' });
        }

        return response.status(200).send({
            data: farms,
            total: farms.length,
        });
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ message: 'Internal server error' });
    }
};

// Routes
organizationsApiRouter.get('/', getOrganizations);
organizationsApiRouter.get('/:organizationId/farms', getOrganizationFarms);
