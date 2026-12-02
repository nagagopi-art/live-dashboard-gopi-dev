// GET /api/stats/pond-feed-mode-daily?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD[&farmId=...]
//   Per farm, per farm-local day: total ponds (by Pond.createdAt), and fed ponds split by
//   feed mode — hydrophone or schedule, or mixed when a pond dispensed in both modes that
//   day (checktray and manual ignored) — plus no-feed ponds.
//   Defaults: endDate = yesterday (server UTC), startDate = two months before endDate.
//
// GET /api/stats/pond-feed-mode-day?date=YYYY-MM-DD[&farmId=...]
//   The ponds behind one day's counts, per farm: fed ponds grouped by mode (with kg per
//   underlying mode) and the no-feed ponds.
//
// See interfaces/db/pond-feed-mode-daily.js for the exact definitions. Both back
// static/pond-feed-mode-analysis.html.
import express from 'express';
import moment from 'moment-timezone';
import { getPondFeedModeDaily, getPondFeedModeDay } from '../interfaces/db/pond-feed-mode-daily.js';
import { logger } from '../interfaces/logger.js';

const { Router } = express;
export const pondFeedModeDailyRouter = Router();

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 186;

pondFeedModeDailyRouter.get('/pond-feed-mode-daily', async (req, res) => {
    try {
        const { startDate: startArg, endDate: endArg, farmId } = req.query;
        if ((startArg && !ISO_DATE.test(startArg)) || (endArg && !ISO_DATE.test(endArg))) {
            return res.status(400).json({ status: 'error', message: 'startDate and endDate must be YYYY-MM-DD' });
        }
        const endDate = endArg || moment.utc().subtract(1, 'day').format('YYYY-MM-DD');
        const startDate = startArg || moment.utc(endDate).subtract(2, 'months').add(1, 'day').format('YYYY-MM-DD');
        const days = moment.utc(endDate).diff(moment.utc(startDate), 'days') + 1;
        if (days < 1) {
            return res.status(400).json({ status: 'error', message: 'startDate must be on or before endDate' });
        }
        if (days > MAX_DAYS) {
            return res.status(400).json({ status: 'error', message: `Date range cannot exceed ${MAX_DAYS} days` });
        }

        const data = await getPondFeedModeDaily(startDate, endDate, farmId || null);
        return res.status(200).json({ status: 'success', ...data });
    } catch (err) {
        logger.error(`getPondFeedModeDaily failed: ${err.message}`);
        return res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
});

pondFeedModeDailyRouter.get('/pond-feed-mode-day', async (req, res) => {
    try {
        const { date, farmId } = req.query;
        if (!ISO_DATE.test(date || '')) {
            return res.status(400).json({ status: 'error', message: 'date is required as YYYY-MM-DD' });
        }
        const data = await getPondFeedModeDay(date, farmId || null);
        return res.status(200).json({ status: 'success', ...data });
    } catch (err) {
        logger.error(`getPondFeedModeDay failed: ${err.message}`);
        return res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
});
