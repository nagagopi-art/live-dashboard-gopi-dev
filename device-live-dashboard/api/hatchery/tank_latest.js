import { logger } from '../../interfaces/logger.js';
import { getLatestTankDataFromDB } from '../../interfaces/db/hatchery/tank_latest.js';

export const getLatestTankData = async (req, res) => {
    try {
        const { tankId } = req.query;

        const data = await getLatestTankDataFromDB(tankId);
        res.status(200).json({ success: true, data });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};
