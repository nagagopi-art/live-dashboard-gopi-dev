import { nanoid } from 'nanoid';
import moment from 'moment-timezone';
import {
    getNettingByCropIdFromDB,
    createNettingInDB,
    updateNettingInDB,
    deleteNettingFromDB
} from '../../interfaces/db/postgres/crop/netting.js';
import {
    getActiveCropPondsFromDB,
    getNettingsForCropFromDB,
    getCropStockingDateFromDB,
    buildCropTcfSeries,
    getEffectiveDailyFeedFromDB,
    getCurrentPartialWeek,
    persistNettingTcfSeriesToDB
} from '../../interfaces/db/weekly-tcf.js';
import { logger } from '../../interfaces/logger.js';

// GET /netting?cropId=
export const getNetting = async (request, response) => {
    try {
        const { cropId } = request.query;

        if (!cropId) {
            return response.status(400).json({
                success: false,
                error: "cropId is required"
            });
        }

        const result = await getNettingByCropIdFromDB(cropId);
        response.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

// Compute (and optionally persist) the weekly/cumulative TCF series for one
// active crop, plus its current in-progress week. Shared by the farm loop.
const computeWeeklyTcfForCrop = async ({ cropId, pondId }, { isDryRun, today }) => {
    // Nettings and stocking date are independent Neo4j reads — fetch in parallel.
    const [nettings, stockingDate] = await Promise.all([
        getNettingsForCropFromDB(cropId),
        getCropStockingDateFromDB(cropId)
    ]);
    const { series } = await buildCropTcfSeries({ cropId, pondId, stockingDate }, nettings);

    if (!isDryRun && series.length) {
        const nettingsById = new Map(nettings.map((n) => [n.id, n]));
        await persistNettingTcfSeriesToDB(series, nettingsById);
    }

    const { weekStart, weekEnd } = getCurrentPartialWeek(today);
    const currentWeekFeed = await getEffectiveDailyFeedFromDB(pondId, weekStart, weekEnd);
    const currentWeekTcf = currentWeekFeed.reduce((sum, r) => sum + r.effectiveFeed, 0);

    const cumulativeFeed = stockingDate
        ? await getEffectiveDailyFeedFromDB(pondId, stockingDate, weekEnd)
        : currentWeekFeed;
    const currentTcf = cumulativeFeed.reduce((sum, r) => sum + r.effectiveFeed, 0);

    return {
        cropId,
        pondId,
        nettings: series,
        currentWeek: {
            weekStart,
            weekEnd,
            weeklyTcf: Number(currentWeekTcf.toFixed(2)),
            tcf: Number(currentTcf.toFixed(2))
        }
    };
};

// GET /getAndUpdateWeeklyTCF?farmId=  [&dryRun=true]
// For the given farm, finds EVERY pond with an ACTIVE crop and computes each
// crop's per-netting weeklyTcf + cumulative tcf (writing back to the Neo4j
// nodes unless dryRun=true). Returns one result object per active-crop pond.
export const getAndUpdateWeeklyTCF = async (request, response) => {
    try {
        const { farmId, dryRun, dry_run } = request.query;
        const isDryRun = String(dryRun ?? dry_run ?? '').toLowerCase() === 'true';

        if (!farmId) {
            return response.status(400).json({
                success: false,
                error: "farmId is required"
            });
        }

        const activeCrops = await getActiveCropPondsFromDB(farmId);
        if (activeCrops.length === 0) {
            return response.status(404).json({
                success: false,
                error: `No active crops found for farmId ${farmId}`
            });
        }

        const today = moment().format('YYYY-MM-DD');
        const results = [];
        const errors = [];

        // Process crops concurrently in bounded batches — each crop makes a
        // handful of DB round-trips, so a batch of 10 stays within the Postgres
        // pool (max 20) while cutting wall-clock time dramatically vs serial.
        const BATCH_SIZE = 10;
        for (let i = 0; i < activeCrops.length; i += BATCH_SIZE) {
            const batch = activeCrops.slice(i, i + BATCH_SIZE);
            const settled = await Promise.allSettled(
                batch.map((crop) => computeWeeklyTcfForCrop(crop, { isDryRun, today }))
            );
            settled.forEach((res, idx) => {
                const crop = batch[idx];
                if (res.status === 'fulfilled') {
                    results.push(res.value);
                } else {
                    logger.error(`weekly-tcf failed for cropId=${crop.cropId}: ${res.reason?.message}`);
                    errors.push({ cropId: crop.cropId, pondId: crop.pondId, error: res.reason?.message });
                }
            });
        }

        return response.status(200).json({
            success: true,
            farmId,
            dryRun: isDryRun,
            persisted: !isDryRun,
            cropsProcessed: results.length,
            cropsFailed: errors.length,
            data: results,
            ...(errors.length ? { errors } : {})
        });
    } catch (error) {
        logger.error(error.message);
        return response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

// POST /netting
export const createNetting = async (request, response) => {
    try {
        const {
            cropId,
            date,
            abw,
            sampleWeight,
            count,
            doc,
            awg,
            biomass,
            survivalRate,
            survivalNumber,
            tcf,
            fcr,
            weeklyBiomass,
            weeklyTcf,
            weeklyAwg,
            weeklyFcr,
            nettingImgUrl,
            imgUrls,
            gpsLocation,
            createdFrom,
            createdDateTime
        } = request.body;

        if (!cropId) {
            return response.status(400).json({
                success: false,
                error: "Missing required field: cropId"
            });
        }

        const id = nanoid();

        const result = await createNettingInDB({
            id,
            cropId,
            date,
            abw,
            sampleWeight,
            count,
            doc,
            awg,
            biomass,
            survivalRate,
            survivalNumber,
            tcf,
            fcr,
            weeklyBiomass,
            weeklyTcf,
            weeklyAwg,
            weeklyFcr,
            nettingImgUrl,
            imgUrls,
            gpsLocation,
            createdFrom,
            createdDateTime
        });

        response.status(200).json({
            message: "success",
            data: result
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

// PUT /netting/:id
export const updateNetting = async (request, response) => {
    try {
        const { id } = request.params;
        const updateFields = request.body;

        if (!id) {
            return response.status(400).json({
                success: false,
                error: "ID is required"
            });
        }

        if (!updateFields || Object.keys(updateFields).length === 0) {
            return response.status(400).json({
                success: false,
                error: "At least one field is required for update"
            });
        }

        const result = await updateNettingInDB(id, updateFields);

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Netting entry not found"
            });
        }

        response.status(200).json({
            success: true,
            message: "Netting entry updated successfully",
            data: result
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};

// DELETE /netting/:id
export const deleteNetting = async (request, response) => {
    try {
        const { id } = request.params;

        if (!id) {
            return response.status(400).json({
                success: false,
                error: "ID is required"
            });
        }

        const result = await deleteNettingFromDB(id);

        if (!result) {
            return response.status(404).json({
                success: false,
                error: "Netting entry not found"
            });
        }

        response.status(200).json({
            success: true,
            message: "Netting entry deleted successfully",
            data: result
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).json({
            success: false,
            error: "Internal server error"
        });
    }
};
