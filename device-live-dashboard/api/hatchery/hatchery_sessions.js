import express from 'express';
import {
    createHatcherySessionFromDB,
    getHatcherySessionsFromDB,
    getHatcherySessionByIdFromDB,
    updateHatcherySessionFromDB,
    deleteHatcherySessionFromDB
} from '../../interfaces/db/hatchery/hatchery_sessions.js';
import { logger } from '../../interfaces/logger.js';

export const createHatcherySession = async (req, res) => {
    try {
        const { pondId, pondName, targetQuantity } = req.body;
        // Validate required fields
        if (!pondId || !pondName || targetQuantity === undefined) {
            throw new Error('Missing required fields: pondId, pondName, targetQuantity are required');
        }

        const session = await createHatcherySessionFromDB(pondId,
            pondName, targetQuantity);
        res.status(201).json(session);
    } catch (error) {
        logger.error('Error creating hatchery session:', error);
        res.status(400).json({ error: error.message });
    }
};

export const getHatcherySessions = async (req, res) => {
    try {
        const { pondId, status } = req.query;

        // Validate input
        if (pondId && typeof pondId !== 'string') {
            return res.status(400).json({ error: 'pondId must be a string' });
        }

        if (status) {
            const normalizedStatus = status.toUpperCase();
            if (!['ACTIVE', 'CLOSED'].includes(normalizedStatus)) {
                return res.status(400).json({
                    error: 'Invalid status. Must be one of: ACTIVE, CLOSED'
                });
            }
            // Use the normalized status for the query
            req.query.status = normalizedStatus;
        }

        const sessions = await getHatcherySessionsFromDB({ pondId, status });
        res.json(sessions);
    } catch (error) {
        logger.error('Error getting hatchery sessions:', error);
        res.status(500).json({ error: 'Failed to retrieve hatchery sessions' });
    }
};


export const getHatcherySessionById = async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        if (isNaN(id) || id < 0 || !Number.isInteger(Number(req.params.id))) {
            return res.status(400).json({ error: 'Invalid ID format' });
        }
        const session = await getHatcherySessionByIdFromDB(id);
        if (!session) {
            return res.status(404).json({ error: 'Hatchery session not found' });
        }
        res.json(session);
    } catch (error) {
        logger.error(`Error getting hatchery session ${req.params.id}:`, error);
        res.status(500).json({ error: 'Failed to retrieve hatchery session' });
    }
};

export const updateHatcherySession = async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        if (isNaN(id) || id < 0 || !Number.isInteger(Number(req.params.id))) {
            return res.status(400).json({ error: 'Invalid ID format' });
        }

        let { status, hatcheryTanks, targetQuantity } = req.body;

        // Validate request body
        if (status) {
            const normalizedStatus = status.toUpperCase();
            if (!['ACTIVE', 'CLOSED'].includes(normalizedStatus)) {
                return res.status(400).json({
                    error: 'Invalid status. Must be one of: ACTIVE, CLOSED'
                });
            }
            // Update the status to be in the correct case
            status = normalizedStatus;
        }

        if (targetQuantity !== undefined && (typeof targetQuantity !== 'number' || targetQuantity < 0)) {
            return res.status(400).json({
                error: 'targetQuantity must be a non-negative number'
            });
        }

        if (hatcheryTanks && !Array.isArray(hatcheryTanks)) {
            return res.status(400).json({
                error: 'hatcheryTanks must be an array'
            });
        }

        // Validate each tank in hatcheryTanks
        if (hatcheryTanks) {
            for (const [index, tank] of hatcheryTanks.entries()) {
                if (!tank.tankId) {
                    return res.status(400).json({
                        error: `Tank at index ${index} is missing required field 'tankId'`
                    });
                }
                if (tank.quantity !== undefined && (typeof tank.quantity !== 'number' || tank.quantity < 0)) {
                    return res.status(400).json({
                        error: `Tank ${tank.tankId} has invalid quantity. Must be a non-negative number.`
                    });
                }
            }
        }

        const updates = { status, hatcheryTanks, targetQuantity };
        const session = await updateHatcherySessionFromDB(id, updates);

        if (!session) {
            return res.status(404).json({ error: 'Hatchery session not found' });
        }

        res.json(session);
    } catch (error) {
        logger.error(`Error updating hatchery session ${req.params.id}:`, error);
        const statusCode = error.message.includes('not found') ? 404 : 400;
        res.status(statusCode).json({ error: error.message });
    }
};

export const deleteHatcherySession = async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        if (isNaN(id) || id < 0 || !Number.isInteger(Number(req.params.id))) {
            return res.status(400).json({ error: 'Invalid ID format' });
        }
        const deleted = await deleteHatcherySessionFromDB(id);
        if (!deleted) {
            return res.status(404).json({ error: 'Hatchery session not found' });
        }
        res.status(200).json({ message: 'Hatchery session deleted successfully' });
    } catch (error) {
        logger.error(`Error deleting hatchery session ${req.params.id}:`, error);
        res.status(500).json({ error: 'Failed to delete hatchery session' });
    }
};


