import { logger } from '../../interfaces/logger.js';
import { upsertWaterQualityInDB, getWaterQualityFromDB } from '../../interfaces/db/hatchery/water_quality.js';

// API to save PH / AMMONIA (AM & PM) readings for one or more tanks of a section
// on a date. Reading fields are optional; upserts per (tank, date).
export const upsertWaterQuality = async (req, res) => {
    try {
        const { date, sectionId, tanks } = req.body;

        if (!date || !sectionId) {
            return res.status(400).json({ success: false, error: 'date and sectionId are required' });
        }
        if (!Array.isArray(tanks) || tanks.length === 0) {
            return res.status(400).json({ success: false, error: 'tanks must be a non-empty array' });
        }
        if (tanks.some(t => !t || !t.tankId)) {
            return res.status(400).json({ success: false, error: 'each tank requires a tankId' });
        }

        const result = await upsertWaterQualityInDB(req.body);
        res.status(200).json({ message: 'success', data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

// API to fetch water-quality readings, filtered by a single date or a
// startDate/endDate range, and optionally a tankId and/or sectionId.
export const getWaterQuality = async (req, res) => {
    try {
        const { date, startDate, endDate, tankId, sectionId } = req.query;

        // Require at least one date filter to avoid unbounded scans.
        if (!date && !startDate && !endDate) {
            return res.status(400).json({ success: false, error: 'date, or startDate/endDate range, is required' });
        }

        const result = await getWaterQualityFromDB({ date, startDate, endDate, tankId, sectionId });
        res.status(200).json({ success: true, data: result });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};
