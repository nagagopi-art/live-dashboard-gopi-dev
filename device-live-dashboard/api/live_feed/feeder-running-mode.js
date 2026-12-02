import express from 'express';
import { getFeederRunningModesFromDB } from '../../interfaces/db/live_feed/feeder-running-mode.js';
import { getFarmResetTime } from '../../workers/cron/process_dialy_routine_templates.js';
import { logger } from '../../interfaces/logger.js';
import { convertTZ } from '../../utils.js';
import { format } from 'date-fns';
const { Router } = express;

export const feederRunningModeApiRouter = Router();

// API to get feeder running modes by farmId and current date from tz
const getFeederRunningModes = async (req, res) => {
    try {
        const { farmId } = req.params;
        const { tz } = req.headers;

        if (!farmId) {
            return res.status(400).send({ error: 'Missing required field farmId' });
        }

        const currentDate = tz ? convertTZ(new Date(), tz) : new Date();
        const farmResetTime = await getFarmResetTime(farmId);
        const currentMinutes = currentDate.getHours() * 60 + currentDate.getMinutes();
        if (currentMinutes < farmResetTime) {
            currentDate.setDate(currentDate.getDate() - 1);
        }
        const dateStr = format(currentDate, 'yyyy-MM-dd');

        const rows = await getFeederRunningModesFromDB(farmId, dateStr);

        const result = rows.map((row) => {
            const { controlAlgorithm, ...rest } = row;
            if (row.mode !== 'hydrophone') return { ...rest, minFeedRate: null, maxFeedRate: null };
            const constraints = controlAlgorithm?.constraints;
            if (!constraints) return { ...rest, minFeedRate: null, maxFeedRate: null };
            const { min_spin_time, max_spin_time, min_cycle_interval, max_cycle_interval } = constraints;
            const minFeedRate = (min_spin_time != null && max_cycle_interval != null)
                ? parseFloat(((3600 / max_cycle_interval) * (min_spin_time * 50 / 1000)).toFixed(2))
                : null;
            const maxFeedRate = (max_spin_time != null && min_cycle_interval != null)
                ? parseFloat(((3600 / min_cycle_interval) * (max_spin_time * 50 / 1000)).toFixed(2))
                : null;
            return { ...rest, minFeedRate, maxFeedRate };
        });

        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
};

feederRunningModeApiRouter.get('/:farmId', getFeederRunningModes);

