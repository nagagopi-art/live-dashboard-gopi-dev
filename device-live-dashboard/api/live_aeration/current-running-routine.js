import { Router } from 'express';
import { logger } from '../../interfaces/logger.js';
import { formatInTimeZone } from 'date-fns-tz';
import { getCurrentRunningRoutinesFromDB } from '../../interfaces/db/live_aeration/current-running-routine.js';

export const currentRunningRoutineApiRouter = Router();

const getCurrentRunningRoutines = async (req, res) => {
    try {
        const { farmId } = req.query;
        const { tz } = req.headers;
        if (!farmId) {
            return res.status(400).json({ error: 'farmId is required' });
        }
        const timezone = tz || 'UTC';
        const timeStr = formatInTimeZone(new Date(), timezone, 'HH:mm');
        const [hours, minutes] = timeStr.split(':').map(Number);
        const minutesOfDay = hours * 60 + minutes;
        const targetDate = minutesOfDay < 720
            ? new Date(Date.now() - 86400000)
            : new Date();
        const date = formatInTimeZone(targetDate, timezone, 'yyyy-MM-dd');
        const result = await getCurrentRunningRoutinesFromDB(farmId, date);
        res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

currentRunningRoutineApiRouter.get('/', getCurrentRunningRoutines);
