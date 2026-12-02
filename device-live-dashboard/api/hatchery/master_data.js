import { getMasterDataCountsFromDB } from '../../interfaces/db/hatchery/master_data.js';
import { logger } from '../../interfaces/logger.js';

export const getMasterDataCounts = async (request, response) => {
    try {
        const counts = await getMasterDataCountsFromDB();

        const data = {
            chemicals: {
                chemicalsCount: parseInt(counts.chemicals_count, 10)
            },
            probiotics: {
                probioticsCount: parseInt(counts.probiotics_count, 10)
            },
            feeds: {
                brandsCount: parseInt(counts.brands_count, 10),
                feedTypesCount: parseInt(counts.feed_types_count, 10)
            },
            uom: {
                uomCount: parseInt(counts.uom_count, 10)
            }
        };

        return response.status(200).json({
            success: true,
            data
        });
    } catch (error) {
        logger.error(error.message);
        return response.status(500).json({
            success: false,
            error: 'Internal server error'
        });
    }
};
