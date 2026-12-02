import express from 'express';
const { Router } = express;
import { logger } from '../interfaces/logger.js';
import { authenticateJWT, resolveFarmAccess } from './auth-platform.js';
import {
    getWaterPumpsByFarmIdFromDB,
    getFarmTimezoneFromDB,
    getWaterpumpRunSessionsByLocationIdsFromDB,
    getWaterPumpReadingsByFarmIdFromDB,
} from '../interfaces/db/water_pump_sensor.js';

const router = Router();

// node-pg returns numeric/decimal columns as strings — coerce to Number, keep null.
const toNum = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

// GET /api/water-pumps/?farmId=  -> list of pump monitors (pumpmons) for a farm
const getWaterPumps = async (req, res) => {
    try {
        const pumps = await getWaterPumpsByFarmIdFromDB(req.farmId);
        res.json(pumps);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error' });
    }
};

// GET /api/water-pumps/run-sessions?farmId=&start=&end=  -> per-run sessions
// (start/end are local YYYY-MM-DD dates, bucketed in the farm's timezone).
const getWaterPumpRunSessions = async (req, res) => {
    try {
        const { start, end } = req.query;
        if (!start || !end) {
            return res.status(400).json({ error: 'Missing required query parameters: start, end' });
        }

        const [pumps, farm] = await Promise.all([
            getWaterPumpsByFarmIdFromDB(req.farmId),
            getFarmTimezoneFromDB(req.farmId),
        ]);

        const pumpByLocationId = new Map(pumps.map(p => [p.pumpId, p]));
        const locationIds = pumps.map(p => p.pumpId).filter(Boolean);

        const sessions = await getWaterpumpRunSessionsByLocationIdsFromDB(
            farm.timezone, locationIds, start, end
        );

        const result = sessions.map(s => {
            const pump = pumpByLocationId.get(s.pumpId) || {};
            return {
                deviceId: s.deviceId,
                pumpId: s.pumpId,
                pumpName: s.pumpName || pump.pumpName || '',
                pumpingStationId: pump.pumpingStationId || '',
                pumpingStationName: pump.pumpingStationName || '',
                sessionStart: s.sessionStartDate,
                startEpoch: s.startEpoch,
                endEpoch: s.endEpoch,
                durationSeconds: s.durationSeconds,
                durationHours: toNum(s.durationHours),
                totalDieselConsumed: toNum(s.totalDieselConsumed),
                dieselConsumptionPerHour: toNum(s.dieselConsumptionPerHour),
                maxRpm: toNum(s.maxRpm),
                avgRpm: toNum(s.avgRpm),
                maxEngineTemp: toNum(s.maxEngineTemp),
                avgEngineTemp: toNum(s.avgEngineTemp),
            };
        });

        res.json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error' });
    }
};

// GET /api/water-pumps/readings?farmId=&deviceId=&start=&end=  -> raw readings
// (start/end are ISO 8601 datetimes; deviceId optionally scopes to one pump).
const getWaterPumpReadings = async (req, res) => {
    try {
        const { deviceId, start, end } = req.query;
        if (!start || !end) {
            return res.status(400).json({ error: 'Missing required query parameters: start, end' });
        }

        const readings = await getWaterPumpReadingsByFarmIdFromDB(req.farmId, deviceId, start, end);
        const result = readings.map(r => ({
            deviceId: r.deviceId,
            pumpId: r.pumpId,
            pumpName: r.pumpName,
            farmId: r.farmId,
            dateTime: r.dateTime,
            engineRpm: toNum(r.engineRpm),
            runHours: toNum(r.runHours),
            flow: toNum(r.flow),
            gallonsUse: toNum(r.gallonsUse),
            gallonsIn: toNum(r.gallonsIn),
            gallonsOut: toNum(r.gallonsOut),
            oilPressure: toNum(r.oilPressure),
            engineTemp: toNum(r.engineTemp),
        }));
        res.json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error' });
    }
};

router.get('/', authenticateJWT, resolveFarmAccess, getWaterPumps);
router.get('/run-sessions', authenticateJWT, resolveFarmAccess, getWaterPumpRunSessions);
router.get('/readings', authenticateJWT, resolveFarmAccess, getWaterPumpReadings);

export default router;
