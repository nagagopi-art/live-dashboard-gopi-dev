import express from 'express';
const { Router } = express;
import { authenticateUser, logUserActivity } from '../auth-platform.js';
import {
    createCarrierRouteToDB,
    getCarrierRoutesFromDB,
    getLatestCarrierRouteFromDB,
    getCarrierRouteByIdFromDB,
    updateCarrierRouteToDB,
    deleteCarrierRouteToDB
} from '../../interfaces/db/carrier/routes.js';
import { getCarrierDeviceIdsByPondFromDB } from '../../interfaces/db/carrier/carrier.js';
import { notifyUpdateConfig } from '../../interfaces/rpc.js';
import { logger } from '../../interfaces/logger.js';
export const carrierRoutesApiRouter = Router();

// Tells the pond's Carrier boats to re-fetch /getconfiguration after a route
// save. Failures are only logged -- the route is already saved.
const notifyPondCarriers = async (pondId) => {
    try {
        const deviceIds = await getCarrierDeviceIdsByPondFromDB(pondId);
        if (deviceIds.length > 0) await notifyUpdateConfig(deviceIds, 'updateConfig');
    } catch (error) {
        logger.error(`notifyPondCarriers(${pondId}) failed: ${error.message}`);
    }
};

// Carrier route templates: a named, reusable ordered list of {lat, lng}
// waypoints for the Carrier boat/robot, scoped to a farm + pond + payload
// type (e.g. "Feeder"). version is a hash of the route content, and the
// scope's most recently saved route is the one devices get -- see
// migrations/carrier_routes_drop_active_hash_version.sql and interfaces/db/carrier/routes.js.
const isValidRoute = (route) => Array.isArray(route) && route.length > 0 &&
    route.every(p => p && typeof p === 'object' && p.lat !== undefined && p.lng !== undefined);

const createCarrierRoute = async (request, response) => {
    try {
        const { farmId, pondId, route } = request.body;
        const payloadType = request.body.payloadType || 'Feeder';
        const name = request.body.name || 'default';
        if (!farmId || !pondId) {
            return response.status(400).json({ error: 'Missing required fields: farmId, pondId' });
        }
        if (!isValidRoute(route)) {
            return response.status(400).json({ error: 'route must be a non-empty array of {lat, lng} points' });
        }
        const result = await createCarrierRouteToDB({ farmId, pondId, payloadType, name, route });
        await notifyPondCarriers(result.pondId);
        return response.status(201).json(result);
    } catch (error) {
        console.error(error);
        return response.status(500).json({ error: 'Internal server error' });
    }
};

const getCarrierRoutes = async (request, response) => {
    try {
        const { farmId, pondId, payloadType } = request.query;
        const result = await getCarrierRoutesFromDB(farmId || null, pondId || null, payloadType || null);
        return response.status(200).json(result);
    } catch (error) {
        console.error(error);
        return response.status(500).json({ error: 'Internal server error' });
    }
};

// The most recently saved route for a farm+pond+payloadType -- the same
// lookup feeder.js's /getconfiguration uses, exposed here so other
// consumers don't need to filter /routes themselves.
const getLatestCarrierRoute = async (request, response) => {
    try {
        const { farmId, pondId } = request.query;
        const payloadType = request.query.payloadType || 'Feeder';
        if (!farmId || !pondId) {
            return response.status(400).json({ error: 'Missing required fields: farmId, pondId' });
        }
        const result = await getLatestCarrierRouteFromDB(farmId, pondId, payloadType);
        if (!result) return response.status(404).json({ error: 'No carrier route found' });
        return response.status(200).json(result);
    } catch (error) {
        console.error(error);
        return response.status(500).json({ error: 'Internal server error' });
    }
};

const getCarrierRoute = async (request, response) => {
    try {
        const { id } = request.params;
        const result = await getCarrierRouteByIdFromDB(id);
        if (!result) return response.status(404).json({ error: 'Carrier route not found' });
        return response.status(200).json(result);
    } catch (error) {
        console.error(error);
        return response.status(500).json({ error: 'Internal server error' });
    }
};

// Just the waypoints of one route -- for devices that got a routeId from
// /getconfiguration and only need the coordinates.
const getCarrierRouteCoordinates = async (request, response) => {
    try {
        const { id } = request.params;
        const result = await getCarrierRouteByIdFromDB(id);
        if (!result) return response.status(404).json({ error: 'Carrier route not found' });
        return response.status(200).json(result.route);
    } catch (error) {
        console.error(error);
        return response.status(500).json({ error: 'Internal server error' });
    }
};

// Updates a single route's name and/or route -- farmId/pondId/payloadType
// are its identity and can't be changed via this endpoint (create a new
// route instead). See updateCarrierRouteToDB.
const updateCarrierRoute = async (request, response) => {
    try {
        const { id } = request.params;
        const { name, route } = request.body;
        if (route !== undefined && !isValidRoute(route)) {
            return response.status(400).json({ error: 'route must be a non-empty array of {lat, lng} points' });
        }
        const result = await updateCarrierRouteToDB(id, { name, route });
        if (!result) return response.status(404).json({ error: 'Carrier route not found' });
        await notifyPondCarriers(result.pondId);
        return response.status(200).json(result);
    } catch (error) {
        console.error(error);
        return response.status(500).json({ error: 'Internal server error' });
    }
};

const deleteCarrierRoute = async (request, response) => {
    try {
        const { id } = request.params;
        const result = await deleteCarrierRouteToDB(id);
        if (!result) return response.status(404).json({ error: 'Carrier route not found' });
        return response.status(200).json({ message: 'Carrier route deleted', data: result });
    } catch (error) {
        console.error(error);
        return response.status(500).json({ error: 'Internal server error' });
    }
};

carrierRoutesApiRouter.get('/', getCarrierRoutes);
carrierRoutesApiRouter.get('/active', getLatestCarrierRoute);
carrierRoutesApiRouter.get('/:id/route', getCarrierRouteCoordinates);
carrierRoutesApiRouter.get('/:id', getCarrierRoute);
carrierRoutesApiRouter.post('/', authenticateUser, logUserActivity, createCarrierRoute);
carrierRoutesApiRouter.put('/:id', authenticateUser, logUserActivity, updateCarrierRoute);
carrierRoutesApiRouter.delete('/:id', authenticateUser, logUserActivity, deleteCarrierRoute);
