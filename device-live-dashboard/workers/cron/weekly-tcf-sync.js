import 'dotenv/config';
import {
    getActiveCropPondsFromDB,
    getNettingsForCropFromDB,
    getCropStockingDateFromDB,
    buildCropTcfSeries,
    persistNettingTcfSeriesToDB,
} from '../../interfaces/db/weekly-tcf.js';

/**
 * Recompute and persist weeklyTcf + cumulative tcf (+ weeklyFcr) for every
 * :Netting node of every ACTIVE crop in Neo4j.
 *
 * Per-netting weeklyTcf = effective feed over the Fri->Thu week the netting
 * falls in (adjusted_feed replaces dispensed_feed for a given date; feed comes
 * from Postgres). Cumulative tcf = running sum of weeklyTcf across the crop's
 * nettings. Crop/netting reads and writes are Neo4j only.
 *
 * Reuses the exact same calculation the on-demand API uses
 * (buildCropTcfSeries), so cron and API can never diverge.
 */
export const syncWeeklyTcf = async () => {
    console.log('Starting weekly TCF sync');

    const activeCrops = await getActiveCropPondsFromDB();
    console.log(`Found ${activeCrops.length} active crops`);

    let updatedCrops = 0;
    let updatedNettings = 0;
    let failedCrops = 0;

    for (const crop of activeCrops) {
        try {
            const nettings = await getNettingsForCropFromDB(crop.cropId);
            if (nettings.length === 0) {
                continue;
            }

            const stockingDate = await getCropStockingDateFromDB(crop.cropId);
            const { series } = await buildCropTcfSeries(
                { cropId: crop.cropId, pondId: crop.pondId, stockingDate },
                nettings
            );

            const nettingsById = new Map(nettings.map((n) => [n.id, n]));
            await persistNettingTcfSeriesToDB(series, nettingsById);

            updatedCrops += 1;
            updatedNettings += series.length;
        } catch (error) {
            failedCrops += 1;
            // Keep going for the remaining crops rather than aborting the whole run.
            console.error(
                `Weekly TCF sync failed for cropId=${crop.cropId} pondId=${crop.pondId}: ${error.message}`
            );
        }
    }

    console.log(
        `Weekly TCF sync completed. Crops updated: ${updatedCrops}, nettings updated: ${updatedNettings}, crops failed: ${failedCrops}`
    );
};

// syncWeeklyTcf();
