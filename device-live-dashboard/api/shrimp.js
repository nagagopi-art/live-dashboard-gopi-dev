import express from 'express';
import { getAlphabetFromNumber, convertTZ } from '../utils.js';
import { format } from 'date-fns';
import { getPondRunningModesFromDB } from '../interfaces/db/live_feed/feeder-running-mode-v2.js';
import { nanoid } from 'nanoid';
import { getFarmCurrentCropDetailsFromDB, getFarmTimezoneAndResetTimeFromDB, getFarmCurrentCropDetailsForFarmsFromDB, getActiveCropForPond, getTotalCropsForCurrentYearFromDB, createDirectStocking, createShiftStocking, createMultiPondShiftStocking, createShifting, getFarmShrimpMetricsFromDB, getSectorShrimpMetricsFromDB, getFarmShrimpMetricsForFarmsFromDB, getSectorShrimpMetricsForFarmsFromDB, getSectorShrimpMetricsWithPondsForFarmsFromDB, getSectorShrimpMetricsBasedOnCategoryFromDB, getPondShrimpMetricsBasedOnCategoryFromDB, getPondShrimpMetricsBasedOnCategoryForFarmsFromDB, getAllNettingsForCurrentCropByPondIdFromDB, getStockingAndLatestNettingByCropIdFromDB } from '../interfaces/db/shrimp.js';
import { getFarmCurrentCropDetailsFromDBPost, getStockingAndLatestNettingByCropIdFromDBPost, getFarmShrimpMetricsFromDBPost, getSectorShrimpMetricsFromDBPost, getSectorShrimpMetricsBasedOnCategoryFromDBPost, getAllNettingsForCurrentCropByPondIdFromDBPost, getPondShrimpMetricsBasedOnCategoryFromDBPost } from '../interfaces/db/postgres/crop/shrimp.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';
const { Router } = express;
export const shrimpRouter = Router();


const createStocking = (async (request, response) => {
    try {
        const { stockingType } = request.query;


        // Validate stockingType
        if (!stockingType) {
            return response.status(400).send({ "error": "stockingType is required" });
        }

        if (stockingType !== 'DIRECT_STOCKING' && stockingType !== 'SHIFTING') {
            return response.status(400).send({
                "error": "stockingType must be either 'DIRECT_STOCKING' or 'SHIFTING'"
            });
        }

        if (stockingType === 'DIRECT_STOCKING') {
            const {
                tenantId,
                pondId,
                pondName,
                totalTransferredCount,
                stockingDate,
                geneticCode = '',
                geneticName = '',
                laboratory = '',
                batchNumber = '',
                averageAbw = 0,
                totalTransferredWeight = 0,
                units = "Kgs",
                hatcherySessionId
            } = request.body;

            if (!tenantId || !pondId || !pondName || !totalTransferredCount || !stockingDate) {
                return response.status(400).send({
                    "error": `Missing required fields for DIRECT_STOCKING: tenantId, pondId, pondName, totalTransferredCount, stockingDate`
                });
            }

            const existingActiveCrop = await getActiveCropForPond(pondId);

            if (existingActiveCrop.length > 0) {
                return response.status(400).send({
                    "error": `Pond with pondId ${pondId} already has an active crop. Cannot create a new DIRECT_STOCKING.`
                });
            }

            let totalCropsForPondThisYear = 0;
            const activeCropsResult = await getTotalCropsForCurrentYearFromDB(pondId, tenantId);
            if (activeCropsResult.length > 0) {
                const totalCrops = activeCropsResult[0].get("totalCrops");
                totalCropsForPondThisYear = totalCrops + 1;
            }
            const d = new Date();
            const year = d.getFullYear();
            const cropAlphabet = getAlphabetFromNumber(totalCropsForPondThisYear);
            const cropName = `${pondName}${cropAlphabet}${year}`;
            const cropId = nanoid();
            const stockingId = nanoid();

            // Create the direct stocking record
            await createDirectStocking(
                tenantId,
                pondId,
                cropId,
                cropName,
                stockingId,
                geneticCode,
                geneticName,
                laboratory,
                batchNumber,
                averageAbw,
                totalTransferredCount,
                totalTransferredWeight,
                units,
                hatcherySessionId,
                stockingDate
            );

            return response.status(200).send({
                message: "Direct stocking created successfully",
                data: {
                    cropId,
                    cropName,
                    stockingId,
                    pondId,
                    pondName
                }
            });
        } else {
            const {
                tenantId,
                pondId,
                pondName,
                abw,
                shiftingCount,
                stockingDate,
                fromPondId,
                fromCropId,
                geneticCode = '',
                geneticName = '',
                laboratory = '',
                batchNumber = '',
                totalTransferredWeight = 0,
                units = "Kgs",
            } = request.body;

            if (!tenantId || !pondId || !pondName || !abw || !shiftingCount || !stockingDate || !fromPondId || !fromCropId) {
                return response.status(400).send({
                    "error": `Missing required fields for SHIFTING: tenantId, pondId, pondName, averageAbw, shiftingCount, stockingDate, fromPondId, fromCropId`
                });
            }

            const existingActiveCrop = await getActiveCropForPond(pondId);

            if (existingActiveCrop.length > 0) {
                return response.status(400).send({
                    "error": `Pond with pondId ${pondId} already has an active crop. Cannot create a new DIRECT_STOCKING.`
                });
            }

            let totalCropsForPondThisYear = 0;
            const activeCropsResult = await getTotalCropsForCurrentYearFromDB(pondId, tenantId);
            if (activeCropsResult.length > 0) {
                const totalCrops = activeCropsResult[0].get("totalCrops");
                totalCropsForPondThisYear = totalCrops + 1;
            }
            const d = new Date();
            const year = d.getFullYear();
            const cropAlphabet = getAlphabetFromNumber(totalCropsForPondThisYear);
            const cropName = `${pondName}${cropAlphabet}${year}`;
            const cropId = nanoid();
            const stockingId = nanoid();
            const shiftingId = nanoid();

            await Promise.all([
                createShiftStocking(
                    tenantId,
                    pondId,
                    cropId,
                    cropName,
                    stockingId,
                    geneticCode,
                    geneticName,
                    laboratory,
                    batchNumber,
                    abw,
                    shiftingCount,
                    totalTransferredWeight,
                    units,
                    stockingDate,
                    fromPondId,
                    fromCropId
                ),
                createShifting(
                    tenantId, shiftingId, pondId, fromPondId, cropId, fromCropId, shiftingCount, totalTransferredWeight, stockingDate, abw, units, pondName, cropName)

            ]);
            return response.status(200).send({
                message: "Shifting created successfully",
                data: {
                    cropId,
                    cropName,
                    stockingId,
                    pondId,
                    pondName,
                    shiftingId
                }
            });
        }

    } catch (error) {
        console.error("Error in createStocking:", error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const createMultiPondShifting = (async (request, response) => {
    try {
        const {
            tenantId,
            pondId,
            pondName,
            stockingDate,
            sources,
            geneticCode = '',
            geneticName = '',
            laboratory = '',
            batchNumber = '',
            units = "Kgs",
        } = request.body;

        if (!tenantId || !pondId || !pondName || !stockingDate || !Array.isArray(sources) || sources.length === 0) {
            return response.status(400).send({
                "error": `Missing required fields for MULTI_POND_SHIFTING: tenantId, pondId, pondName, stockingDate, sources (non-empty array)`
            });
        }

        for (let i = 0; i < sources.length; i++) {
            const { fromPondId, fromCropId, shiftingCount, abw } = sources[i];
            if (!fromPondId || !fromCropId || !shiftingCount || !abw) {
                return response.status(400).send({
                    "error": `Missing required fields in sources[${i}]: fromPondId, fromCropId, shiftingCount, abw`
                });
            }
        }

        const existingActiveCrop = await getActiveCropForPond(pondId);
        if (existingActiveCrop.length > 0) {
            return response.status(400).send({
                "error": `Pond with pondId ${pondId} already has an active crop. Cannot create a new shifting.`
            });
        }

        const totalTransferredCount = sources.reduce((sum, s) => sum + Number(s.shiftingCount), 0);
        const totalTransferredWeight = sources.reduce((sum, s) => sum + Number(s.totalTransferredWeight || 0), 0);

        const averageAbw = sources.reduce((sum, s) => sum + Number(s.abw), 0) / sources.length;

        let totalCropsForPondThisYear = 0;
        const activeCropsResult = await getTotalCropsForCurrentYearFromDB(pondId, tenantId);
        if (activeCropsResult.length > 0) {
            const totalCrops = activeCropsResult[0].get("totalCrops");
            totalCropsForPondThisYear = totalCrops + 1;
        }
        const d = new Date();
        const year = d.getFullYear();
        const cropAlphabet = getAlphabetFromNumber(totalCropsForPondThisYear);
        const cropName = `${pondName}${cropAlphabet}${year}`;
        const cropId = nanoid();
        const stockingId = nanoid();

        const fromPondIds = sources.map((s) => s.fromPondId);
        const fromCropIds = sources.map((s) => s.fromCropId);
        await createMultiPondShiftStocking(
            tenantId,
            pondId,
            cropId,
            cropName,
            stockingId,
            geneticCode,
            geneticName,
            laboratory,
            batchNumber,
            averageAbw,
            totalTransferredCount,
            totalTransferredWeight,
            units,
            stockingDate,
            fromPondIds,
            fromCropIds
        );

        const shiftings = sources.map((s) => {
            const shiftingId = nanoid();
            return createShifting(
                tenantId,
                shiftingId,
                pondId,
                s.fromPondId,
                cropId,
                s.fromCropId,
                Number(s.shiftingCount),
                Number(s.totalTransferredWeight || 0),
                stockingDate,
                Number(s.abw),
                units,
                pondName,
                cropName,
                s.genetics,
                s.laboratory
            ).then(() => ({
                shiftingId,
                fromPondId: s.fromPondId,
                fromCropId: s.fromCropId,
                shiftingCount: Number(s.shiftingCount)
            }));
        });
        const shiftingResults = await Promise.all(shiftings);

        return response.status(200).send({
            message: "Multi-pond shifting created successfully",
            data: {
                cropId,
                cropName,
                stockingId,
                pondId,
                pondName,
                totalTransferredCount,
                totalTransferredWeight,
                averageAbw,
                shiftings: shiftingResults
            }
        });

    } catch (error) {
        console.error("Error in createMultiPondShifting:", error);
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const getFarmCurrentCropDetails = async (request, response) => {
    try {
        const { farmId } = request.query;

        if (!farmId) {
            return response.status(400).send('missing required field farmId');
        }

        const [result, { timezone, resetTime }] = await Promise.all([
            getFarmCurrentCropDetailsFromDB(farmId),
            getFarmTimezoneAndResetTimeFromDB(farmId)
        ]);

        // Extract the result from Neo4j response
        const farmCropDetails = result[0]?.get('result') || [];

        // Routine date in farm-local time; before the farm reset time it is still the previous day's routine
        const currentDate = convertTZ(new Date(), timezone);
        if (currentDate.getHours() * 60 + currentDate.getMinutes() < resetTime) {
            currentDate.setDate(currentDate.getDate() - 1);
        }
        const runningModes = await getPondRunningModesFromDB(farmId, format(currentDate, 'yyyy-MM-dd'));

        const modesByPond = new Map();
        runningModes.forEach(({ pondId, mode }) => {
            if (!modesByPond.has(pondId)) modesByPond.set(pondId, new Set());
            modesByPond.get(pondId).add(mode);
        });

        // Zones of a pond can run different modes; report "mixed" in that case
        const data = farmCropDetails.map((pond) => {
            const modes = modesByPond.get(pond.pondId);
            const currentRunningMode = !modes ? null : modes.size === 1 ? [...modes][0] : 'mixed';
            return { ...pond, currentRunningMode };
        });

        return response.status(200).send({
            message: "success",
            data
        });
    } catch (error) {
        console.error("Error fetching farm current crop details:", error);
        return response.status(500).send("Internal server error");
    }
};

const getFarmCurrentCropDetailsV2 = async (request, response) => {
    try {
        const { farmIds } = request.query;

        if (!farmIds) {
            return response.status(400).send('missing required field farmIds');
        }

        const farmIdList = farmIds.split(',').map(id => id.trim()).filter(Boolean);

        if (farmIdList.length === 0) {
            return response.status(400).send('missing required field farmIds');
        }

        const records = await getFarmCurrentCropDetailsForFarmsFromDB(farmIdList);

        const farmNameById = new Map(records.map(r => [r.get('farmId'), r.get('farmName')]));
        const cropDetailsById = new Map(records.map(r => [r.get('farmId'), r.get('result')]));

        const data = farmIdList.map((farmId) => ({
            farmId,
            farmName: farmNameById.get(farmId) || null,
            data: cropDetailsById.get(farmId) || []
        }));

        return response.status(200).send({
            message: "success",
            data
        });
    } catch (error) {
        console.error("Error fetching farm current crop details:", error);
        return response.status(500).send("Internal server error");
    }
};


const getFarmCurrentCropDetailsPostgres = async (request, response) => {
    try {
        const { farmId } = request.query;

        if (!farmId) {
            return response.status(400).send('missing required field farmId');
        }

        const result = await getFarmCurrentCropDetailsFromDBPost(farmId);

        return response.status(200).send({
            message: "success",
            data: result
        });
    } catch (error) {
        console.error("Error fetching farm current crop details:", error);
        return response.status(500).send("Internal server error");
    }
};

const getFarmShrimpMetrics = async (request, response) => {
    try {
        const { farmId } = request.params;

        if (!farmId) {
            return response.status(400).send('missing required field farmId');
        }

        const [farmMetrics, sectorMetrics] = await Promise.all([
            getFarmShrimpMetricsFromDB(farmId),
            getSectorShrimpMetricsFromDB(farmId)
        ]);

        // Extract the result from Neo4j response
        const metrics = {
            farmMetrics: farmMetrics[0]?.get('result') || {},
            sectorMetrics: sectorMetrics[0]?.get('result') || {}
        };

        return response.status(200).send({
            message: "success",
            data: metrics
        });
    } catch (error) {
        console.error("Error fetching farm shrimp metrics:", error);
        return response.status(500).send("Internal server error");
    }
};

const getFarmShrimpMetricsPostgres = async (request, response) => {
    try {
        const { farmId } = request.params;

        if (!farmId) {
            return response.status(400).send('missing required field farmId');
        }

        const [farmMetrics, sectorMetrics] = await Promise.all([
            getFarmShrimpMetricsFromDBPost(farmId),
            getSectorShrimpMetricsFromDBPost(farmId)
        ]);

        const metrics = {
            farmMetrics: farmMetrics,
            sectorMetrics: sectorMetrics
        };

        return response.status(200).send({
            message: "success",
            data: metrics
        });
    } catch (error) {
        console.error("Error fetching farm shrimp metrics (postgres):", error);
        return response.status(500).send("Internal server error");
    }
};

const getFarmShrimpMetricsV2 = async (request, response) => {
    try {
        const { farmIds } = request.query;

        if (!farmIds) {
            return response.status(400).send('missing required field farmIds');
        }

        const farmIdList = farmIds.split(',').map(id => id.trim()).filter(Boolean);

        if (farmIdList.length === 0) {
            return response.status(400).send('missing required field farmIds');
        }

        const [farmMetricsRecords, sectorMetricsRecords] = await Promise.all([
            getFarmShrimpMetricsForFarmsFromDB(farmIdList),
            getSectorShrimpMetricsForFarmsFromDB(farmIdList)
        ]);

        const farmNameById = new Map(farmMetricsRecords.map(r => [r.get('farmId'), r.get('farmName')]));
        const farmMetricsById = new Map(farmMetricsRecords.map(r => [r.get('farmId'), r.get('result')]));
        const sectorMetricsById = new Map(sectorMetricsRecords.map(r => [r.get('farmId'), r.get('result')]));

        const data = farmIdList.map((farmId) => ({
            farmId,
            farmName: farmNameById.get(farmId) || null,
            data: {
                farmMetrics: farmMetricsById.get(farmId) || {},
                sectorMetrics: sectorMetricsById.get(farmId) || []
            }
        }));

        return response.status(200).send({
            message: "success",
            data
        });
    } catch (error) {
        console.error("Error fetching farm shrimp metrics v2:", error);
        return response.status(500).send("Internal server error");
    }
};

const getFarmShrimpMetricsV3 = async (request, response) => {
    try {
        const { farmIds } = request.query;

        if (!farmIds) {
            return response.status(400).send('missing required field farmIds');
        }

        const farmIdList = farmIds.split(',').map(id => id.trim()).filter(Boolean);

        if (farmIdList.length === 0) {
            return response.status(400).send('missing required field farmIds');
        }

        const [farmMetricsRecords, sectorMetricsRecords] = await Promise.all([
            getFarmShrimpMetricsForFarmsFromDB(farmIdList),
            getSectorShrimpMetricsWithPondsForFarmsFromDB(farmIdList)
        ]);

        const farmNameById = new Map(farmMetricsRecords.map(r => [r.get('farmId'), r.get('farmName')]));
        const farmMetricsById = new Map(farmMetricsRecords.map(r => [r.get('farmId'), r.get('result')]));
        const sectorMetricsById = new Map(sectorMetricsRecords.map(r => [r.get('farmId'), r.get('result')]));

        const data = farmIdList.map((farmId) => ({
            farmId,
            farmName: farmNameById.get(farmId) || null,
            data: {
                farmMetrics: farmMetricsById.get(farmId) || {},
                sectors: sectorMetricsById.get(farmId) || []
            }
        }));

        return response.status(200).send({
            message: "success",
            data
        });
    } catch (error) {
        console.error("Error fetching farm shrimp metrics v3:", error);
        return response.status(500).send("Internal server error");
    }
};

const getSectorShrimpMetricsBasedOnCategory = async (request, response) => {
    try {
        const { farmId, category } = request.query;

        if (!farmId) {
            return response.status(400).send('missing required field farmId');
        }

        const validCategories = ['less30', 'between30And60', 'between61And90', 'more90', 'less5', 'between5And10', 'between10And15', 'between15And20', 'awg', 'fcr', 'survivalRate'];
        
        let categories;
        if (category) {
            // Split comma-separated categories and trim whitespace
            categories = category.split(',').map(cat => cat.trim());
            
            // Validate all categories
            const invalidCategories = categories.filter(cat => !validCategories.includes(cat));
            if (invalidCategories.length > 0) {
                return response.status(400).send(`invalid categories: ${invalidCategories.join(', ')}`);
            }
        } else {
            categories = [];
        }

        const result = await getSectorShrimpMetricsBasedOnCategoryFromDB(farmId, categories);

        // Extract the result from Neo4j response
        const metrics = result[0]?.get('result') || [];

        return response.status(200).send({
            message: "success",
            data: metrics
        });
    } catch (error) {
        console.error("Error fetching sector shrimp metrics based on category:", error);
        return response.status(500).send("Internal server error");
    }
};

const getSectorShrimpMetricsBasedOnCategoryPostgres = async (request, response) => {
    try {
        const { farmId, category } = request.query;

        if (!farmId) {
            return response.status(400).send('missing required field farmId');
        }

        const validCategories = ['less30', 'between30And60', 'between61And90', 'more90', 'less5', 'between5And10', 'between10And15', 'between15And20', 'awg', 'fcr', 'survivalRate'];

        let categories;
        if (category) {
            categories = category.split(',').map(cat => cat.trim());
            const invalidCategories = categories.filter(cat => !validCategories.includes(cat));
            if (invalidCategories.length > 0) {
                return response.status(400).send(`invalid categories: ${invalidCategories.join(', ')}`);
            }
        } else {
            categories = [];
        }

        const metrics = await getSectorShrimpMetricsBasedOnCategoryFromDBPost(farmId, categories);

        return response.status(200).send({
            message: "success",
            data: metrics
        });
    } catch (error) {
        console.error("Error fetching sector shrimp metrics based on category (postgres):", error);
        return response.status(500).send("Internal server error");
    }
};
const getPondShrimpMetricsBasedOnCategory = async (request, response) => {
    try {
        const { farmId, sectorId, category } = request.query;

        if (!farmId || !sectorId) {
            return response.status(400).send('missing required fields farmId and sectorId');
        }

        const validCategories = ['less30', 'between30And60', 'between61And90', 'more90', 'less5', 'between5And10', 'between10And15', 'between15And20', 'awg', 'fcr', 'survivalRate'];
        
        let categories;
        if (category) {
            // Split comma-separated categories and trim whitespace
            categories = category.split(',').map(cat => cat.trim());
            
            // Validate all categories
            const invalidCategories = categories.filter(cat => !validCategories.includes(cat));
            if (invalidCategories.length > 0) {
                return response.status(400).send(`invalid categories: ${invalidCategories.join(', ')}`);
            }
        } else {
            categories = [];
        }

        const result = await getPondShrimpMetricsBasedOnCategoryFromDB(farmId, sectorId, categories);

        // Extract the result from Neo4j response
        const metrics = result[0]?.get('result') || [];

        return response.status(200).send({
            message: "success",
            data: metrics
        });
    } catch (error) {
        console.error("Error fetching sector shrimp metrics based on category:", error);
        return response.status(500).send("Internal server error");
    }
};

const getPondShrimpMetricsBasedOnCategoryPostgres = async (request, response) => {
    try {
        const { farmId, sectorId, category } = request.query;

        if (!farmId || !sectorId) {
            return response.status(400).send('missing required fields farmId and sectorId');
        }

        const validCategories = ['less30', 'between30And60', 'between61And90', 'more90', 'less5', 'between5And10', 'between10And15', 'between15And20', 'awg', 'fcr', 'survivalRate'];

        let categories;
        if (category) {
            categories = category.split(',').map(cat => cat.trim());
            const invalidCategories = categories.filter(cat => !validCategories.includes(cat));
            if (invalidCategories.length > 0) {
                return response.status(400).send(`invalid categories: ${invalidCategories.join(', ')}`);
            }
        } else {
            categories = [];
        }

        const metrics = await getPondShrimpMetricsBasedOnCategoryFromDBPost(farmId, sectorId, categories);

        return response.status(200).send({
            message: "success",
            data: metrics
        });
    } catch (error) {
        console.error("Error fetching pond shrimp metrics based on category (postgres):", error);
        return response.status(500).send("Internal server error");
    }
};

const getPondShrimpMetricsBasedOnCategoryV2 = async (request, response) => {
    try {
        const { farmIds, category } = request.query;

        if (!farmIds) {
            return response.status(400).send('missing required field farmIds');
        }

        const farmIdList = farmIds.split(',').map(id => id.trim()).filter(Boolean);

        if (farmIdList.length === 0) {
            return response.status(400).send('missing required field farmIds');
        }

        const validCategories = ['less30', 'between30And60', 'between61And90', 'more90', 'less5', 'between5And10', 'between10And15', 'between15And20', 'awg', 'fcr', 'survivalRate'];

        let categories;
        if (category) {
            // Split comma-separated categories and trim whitespace
            categories = category.split(',').map(cat => cat.trim());

            // Validate all categories
            const invalidCategories = categories.filter(cat => !validCategories.includes(cat));
            if (invalidCategories.length > 0) {
                return response.status(400).send(`invalid categories: ${invalidCategories.join(', ')}`);
            }
        } else {
            categories = [];
        }

        const records = await getPondShrimpMetricsBasedOnCategoryForFarmsFromDB(farmIdList, categories);

        const farmNameById = new Map(records.map(r => [r.get('farmId'), r.get('farmName')]));
        const sectorsById = new Map(records.map(r => [r.get('farmId'), r.get('result')]));

        const data = farmIdList.map((farmId) => ({
            farmId,
            farmName: farmNameById.get(farmId) || null,
            sectors: sectorsById.get(farmId) || []
        }));

        return response.status(200).send({
            message: "success",
            data
        });
    } catch (error) {
        console.error("Error fetching pond shrimp metrics based on category v2:", error);
        return response.status(500).send("Internal server error");
    }
};

const getAllNettingsForCurrentCrop = async (request, response) => {
    try {
        const { pondId } = request.query;

        if (!pondId) {
            return response.status(400).send('missing required field pondId');
        }

        const result = await getAllNettingsForCurrentCropByPondIdFromDB(pondId);

        // Extract the stocking and nettings
        const stocking = result.stocking || {};
        const nettingsRaw = result.nettings || [];

        // Map to the required format for nettings
        const nettings = nettingsRaw.map(n => ({
            'date': n.properties.name ?? '-',
            'doc': n.properties.doc ?? 0,
            'abw': n.properties.abw ?? 0,
            'awg': n.properties.awg ?? 0,
            'biomass': n.properties.biomass ?? 0,
            'survivalRate': n.properties.survivalRate ?? 0,
            'survivalNumber': n.properties.survivalNumber ?? 0,
            'tcf': n.properties.tcf ?? 0,
            'fcr': n.properties.fcr ?? 0,
            'sampleWeight': n.properties.sampleWeight ?? 0,
            'gpsLocation': n.properties.gpsLocation ?? '-',
            'image': n.properties.imageUrl ?? '',
            'createdDateTime': n.properties.createdDateTime ?? '',
            "weeklyBiomass": n.properties.weeklyBiomass ?? 0,
            "weeklyTcf": n.properties.weeklyTcf ?? 0,
            "weeklyAwg": n.properties.weeklyAwg ?? 0,
            "weeklyFcr": n.properties.weeklyFcr ?? 0,
            "count": n.properties.count ?? 0,
            "imageId": n.properties.imageId ?? 0,
            "isNettingEdit": n.properties.isNettingEdit ?? false,
            "editEpoch": n.properties.editEpoch ?? 0,
            "id": n.properties.id ?? '',
            "userData": n.properties.userData ?? [],
            "imgUrls": n.properties.imgUrls ?? [],
        }));

        return response.status(200).send({
            message: "success",
            data: {
                stocking: stocking,
                nettings: nettings
            }
        });
    } catch (error) {
        console.error("Error fetching all nettings for current crop:", error);
        return response.status(500).send("Internal server error");
    }
};

const getAllNettingsForCurrentCropV2 = async (request, response) => {
    try {
        const { pondId } = request.query;

        if (!pondId) {
            return response.status(400).send('missing required field pondId');
        }

        const result = await getAllNettingsForCurrentCropByPondIdFromDB(pondId);

        // Extract the stocking and nettings
        const stocking = result.stocking || {};
        const nettingsRaw = result.nettings || [];

        const mapNetting = (n) => ({
            'date': n.properties.name ?? '-',
            'doc': n.properties.doc ?? 0,
            'abw': n.properties.abw ?? 0,
            'awg': n.properties.awg ?? 0,
            'biomass': n.properties.biomass ?? 0,
            'survivalRate': n.properties.survivalRate ?? 0,
            'survivalNumber': n.properties.survivalNumber ?? 0,
            'tcf': n.properties.tcf ?? 0,
            'fcr': n.properties.fcr ?? 0,
            'sampleWeight': n.properties.sampleWeight ?? 0,
            'gpsLocation': n.properties.gpsLocation ?? '-',
            'image': n.properties.imageUrl ?? '',
            'createdDateTime': n.properties.createdDateTime ?? '',
            "weeklyBiomass": n.properties.weeklyBiomass ?? 0,
            "weeklyTcf": n.properties.weeklyTcf ?? 0,
            "weeklyAwg": n.properties.weeklyAwg ?? 0,
            "weeklyFcr": n.properties.weeklyFcr ?? 0,
            "count": n.properties.count ?? 0,
            "imageId": n.properties.imageId ?? 0,
            "isNettingEdit": n.properties.isNettingEdit ?? false,
            "editEpoch": n.properties.editEpoch ?? 0,
            "id": n.properties.id ?? '',
            "userData": n.properties.userData ?? [],
            "imgUrls": n.properties.imgUrls ?? [],
        });

        // Map all nettings
        const nettings = nettingsRaw.map(mapNetting);

        // Latest netting is the first element (already ordered DESC by createdDateTime)
        const latestNetting = nettingsRaw.length > 0 ? mapNetting(nettingsRaw[0]) : null;

        return response.status(200).send({
            message: "success",
            data: {
                stocking: stocking,
                nettings: nettings,
                latestNetting: latestNetting
            }
        });
    } catch (error) {
        console.error("Error fetching all nettings for current crop v2:", error);
        return response.status(500).send("Internal server error");
    }
};

const getAllNettingsForCurrentCropV2Postgres = async (request, response) => {
    try {
        const { pondId } = request.query;

        if (!pondId) {
            return response.status(400).send('missing required field pondId');
        }

        const result = await getAllNettingsForCurrentCropByPondIdFromDBPost(pondId);

        const stocking = result.stocking || {};
        const nettingsRaw = result.nettings || [];

        const mapNetting = (n) => ({
            'date': n.date ?? '-',
            'doc': n.doc ?? 0,
            'abw': n.abw ?? 0,
            'awg': n.awg ?? 0,
            'biomass': n.biomass ?? 0,
            'survivalRate': n.survivalRate ?? 0,
            'survivalNumber': n.survivalNumber ?? 0,
            'tcf': n.tcf ?? 0,
            'fcr': n.fcr ?? 0,
            'sampleWeight': n.sampleWeight ?? 0,
            'gpsLocation': n.gpsLocation ?? '-',
            'image': n.image ?? '',
            'createdDateTime': Number(n.createdDateTime) || 0,
            'weeklyBiomass': n.weeklyBiomass ?? 0,
            'weeklyTcf': n.weeklyTcf ?? 0,
            'weeklyAwg': n.weeklyAwg ?? 0,
            'weeklyFcr': n.weeklyFcr ?? 0,
            'count': n.count ?? 0,
            'imageId': '',
            'isNettingEdit': false,
            'editEpoch': 0,
            'id': n.id ?? '',
            'userData': [],
            'imgUrls': n.imgUrls ?? [],
        });

        const nettings = nettingsRaw.map(mapNetting);
        const latestNetting = nettingsRaw.length > 0 ? mapNetting(nettingsRaw[0]) : null;

        return response.status(200).send({
            message: "success",
            data: {
                stocking: stocking,
                nettings: nettings,
                latestNetting: latestNetting
            }
        });
    } catch (error) {
        console.error("Error fetching all nettings for current crop v2 (postgres):", error);
        return response.status(500).send("Internal server error");
    }
};

const getCropStockingAndNettingDetails = async (request, response) => {
    try {
        const { cropId } = request.query;

        if (!cropId) {
            return response.status(400).json({
                success: false,
                message: 'cropId is required'
            });
        }

        const data = await getStockingAndLatestNettingByCropIdFromDB(cropId);

        if (!data) {
            return response.status(404).json({
                success: false,
                message: 'Crop not found or no stocking data available'
            });
        }

        response.json({
            success: true,
            data: data
        });

    } catch (error) {
        console.error('Error fetching crop stocking and netting details:', error);
        response.status(500).json({
            success: false,
            message: 'Failed to retrieve crop details',
            error: error.message
        });
    }
};


const getCropStockingAndNettingDetailsPostgres = async (request, response) => {
    try {
        const { cropId } = request.query;

        if (!cropId) {
            return response.status(400).json({
                success: false,
                message: 'cropId is required'
            });
        }

        const data = await getStockingAndLatestNettingByCropIdFromDBPost(cropId);

        if (!data) {
            return response.status(404).json({
                success: false,
                message: 'Crop not found or no stocking data available'
            });
        }

        response.json({
            success: true,
            data: data
        });

    } catch (error) {
        console.error('Error fetching crop stocking and netting details:', error);
        response.status(500).json({
            success: false,
            message: 'Failed to retrieve crop details',
            error: error.message
        });
    }
};

const getAllNettingsForCurrentCropPostgres = async (request, response) => {
    try {
        const { pondId } = request.query;

        if (!pondId) {
            return response.status(400).send('missing required field pondId');
        }

        const result = await getAllNettingsForCurrentCropByPondIdFromDBPost(pondId);

        const stocking = result.stocking || {};
        const nettingsRaw = result.nettings || [];

        const nettings = nettingsRaw.map(n => ({
            'date': n.date ?? '-',
            'doc': n.doc ?? 0,
            'abw': n.abw ?? 0,
            'awg': n.awg ?? 0,
            'biomass': n.biomass ?? 0,
            'survivalRate': n.survivalRate ?? 0,
            'survivalNumber': n.survivalNumber ?? 0,
            'tcf': n.tcf ?? 0,
            'fcr': n.fcr ?? 0,
            'sampleWeight': n.sampleWeight ?? 0,
            'gpsLocation': n.gpsLocation ?? '-',
            'image': n.image ?? '',
            'createdDateTime': Number(n.createdDateTime) || 0,
            'weeklyBiomass': n.weeklyBiomass ?? 0,
            'weeklyTcf': n.weeklyTcf ?? 0,
            'weeklyAwg': n.weeklyAwg ?? 0,
            'weeklyFcr': n.weeklyFcr ?? 0,
            'count': n.count ?? 0,
            'imageId': '',
            'isNettingEdit': false,
            'editEpoch': 0,
            'id': n.id ?? '',
            'userData': [],
            'imgUrls': n.imgUrls ?? [],
        }));

        return response.status(200).send({
            message: "success",
            data: {
                stocking: stocking,
                nettings: nettings
            }
        });
    } catch (error) {
        console.error("Error fetching all nettings for current crop (postgres):", error);
        return response.status(500).send("Internal server error");
    }
};

// shrimpRouter.post('/createStocking', createStocking);
shrimpRouter.get('/getFarmCurrentCropDetails', getFarmCurrentCropDetails);
shrimpRouter.get('/V2/getFarmCurrentCropDetails', getFarmCurrentCropDetailsV2);
shrimpRouter.get('/getFarmCurrentCropDetailsPostgres', getFarmCurrentCropDetailsPostgres);
shrimpRouter.get('/getFarmShrimpMetrics/:farmId', getFarmShrimpMetrics);
shrimpRouter.get('/getFarmShrimpMetricsPostgres/:farmId', getFarmShrimpMetricsPostgres);
shrimpRouter.get('/V2/getFarmShrimpMetrics', getFarmShrimpMetricsV2);
shrimpRouter.get('/V3/getFarmShrimpMetrics', getFarmShrimpMetricsV3);
shrimpRouter.get('/getSectorShrimpMetricsBasedOnCategory', getSectorShrimpMetricsBasedOnCategory);
shrimpRouter.get('/getSectorShrimpMetricsBasedOnCategoryPostgres', getSectorShrimpMetricsBasedOnCategoryPostgres);
shrimpRouter.get('/getPondShrimpMetricsBasedOnCategory', getPondShrimpMetricsBasedOnCategory);
shrimpRouter.get('/getPondShrimpMetricsBasedOnCategoryPostgres', getPondShrimpMetricsBasedOnCategoryPostgres);
shrimpRouter.get('/V2/getPondShrimpMetricsBasedOnCategory', getPondShrimpMetricsBasedOnCategoryV2);
shrimpRouter.get('/getAllNettingsForCurrentCrop', getAllNettingsForCurrentCrop);
shrimpRouter.get('/getAllNettingsForCurrentCropPostgres', getAllNettingsForCurrentCropPostgres);
shrimpRouter.get('/V2/getAllNettingsForCurrentCrop', getAllNettingsForCurrentCropV2);
shrimpRouter.get('/V2/getAllNettingsForCurrentCropPostgres', getAllNettingsForCurrentCropV2Postgres);
shrimpRouter.get('/getCropStockingAndNettingDetails', getCropStockingAndNettingDetails);
shrimpRouter.get('/getCropStockingAndNettingDetailsPostgres', getCropStockingAndNettingDetailsPostgres);
shrimpRouter.post('/createStocking', authenticateUser, logUserActivity, createStocking);
shrimpRouter.post('/createMultiPondShifting', authenticateUser, logUserActivity, createMultiPondShifting);

