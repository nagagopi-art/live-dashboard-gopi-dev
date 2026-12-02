import express from 'express';
const { Router } = express;
import { logger } from '../interfaces/logger.js';
import { authenticateJWT, resolveFarmAccess } from './auth-platform.js';
import {
    getDevicesByFarmIdFromDB,
} from '../interfaces/db/device.js';

const router = Router();

 const getDevices = async (req, res) => {
    try {        
        const devices = await getDevicesByFarmIdFromDB(req.farmId);
        res.json(devices);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error' });
    }
};

router.get('/', authenticateJWT, resolveFarmAccess, getDevices);

export default router;
