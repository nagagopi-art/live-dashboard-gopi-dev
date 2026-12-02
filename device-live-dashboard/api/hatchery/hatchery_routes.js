import express from 'express';
import {
    createHatcheryBatch,
    createHatcheryBatchV2,
    updateHatcheryBatchV2,
    getHatcheryBatchV2ById,
    getHatcheryBatchV2Buckets,
    downloadHatcheryBatchV2Report,
    getHatcheryBatches,
    getHatcheryBatchesWithTanks,
    getHatcheryBatchById,
    updateHatcheryBatch,
    deleteHatcheryBatch
} from './batches.js';
import { createHatcheryHierarchy, getHatcheryHierarchy, getPondHatcheryTimeline, updateTimeLineSessionInCrops } from './hatcheries.js';
import {
    createTankTransfer,
    getTankTransfers,
    getTankTransferById,
    updateTankTransfer,
    deleteTankTransfer,
    getTankTransferSources
} from './tank_transfers.js';
import {
    createPondTransfer,
    getPondTransfers,
    getPondTransferById,
    updatePondTransfer,
    deletePondTransfer,
    getPondTransferTanks,
    getPondTransfersByTankTransferId,
    getPondTransfersByTank
} from './pond_transfers.js';
import {
    createHatcherySession,
    getHatcherySessions,
    getHatcherySessionById,
    updateHatcherySession,
    deleteHatcherySession
} from './hatchery_sessions.js';
import {
    createHatcherySessionReading,
    getHatcherySessionReadings,
    getHatcherySessionReaadingById,
    updateHatcherySessionReadingById
} from './hatchery_session_readings.js';
import {
    createPrestocking,
    getPrestocking,
    getPrestockingById,
    updatePrestocking,
    deletePrestocking
} from './prestocking.js';
import {
    createPoststocking,
    getPoststocking,
    getPoststockingById,
    updatePoststocking,
    deletePoststocking
} from './poststocking.js';
import {
    createSeedQualityCheck,
    getSeedQualityCheck,
    getSeedQualityCheckById,
    updateSeedQualityCheck,
    deleteSeedQualityCheck,
    exportSeedQualityCheckToExcel
} from './seed_quality_check.js';
import {
    createFeedMaster,
    getBrands,
    getUoms,
    getFeedTypes,
    updateBrand,
    updateUom,
    updateFeedType
} from './feeds.js';
import { getChemicalNames, createChemicalName, updateChemicalName } from './chemicals.js';
import { getAlgaeChemicalNames, createAlgaeChemicalName, updateAlgaeChemicalName } from './algae_chemicals.js';
import { getProbioticNames, createProbioticName, updateProbioticName } from './probiotics.js';
import { getMasterDataCounts } from './master_data.js';
import { createCycle, getCycles, getCycleById, updateCycle, deleteCycle } from './cycles.js';
import { getBatchInventoryReport } from './batch_report.js';
import {
    createFeedInventory, getFeedInventory, getFeedInventoryById, getFeedInventoryByStatus, updateFeedInventory, deleteFeedInventory,
    createAlgaeChemicalInventory, getAlgaeChemicalInventory, getAlgaeChemicalInventoryById, getAlgaeChemicalInventoryByStatus, updateAlgaeChemicalInventory, deleteAlgaeChemicalInventory,
    createProbioticsInventory, getProbioticsInventory, getProbioticsInventoryById, getProbioticsInventoryByStatus, updateProbioticsInventory, deleteProbioticsInventory,
    createChemicalsInventory, getChemicalsInventory, getChemicalsInventoryById, getChemicalsInventoryByStatus, updateChemicalsInventory, deleteChemicalsInventory,
} from './inventory.js';
import {
    upsertFeedUsage, getFeedUsage, getFeedUsageById, updateFeedUsage, deleteFeedUsage,
    upsertChemicalUsage, getChemicalUsage, getChemicalUsageById, updateChemicalUsage, deleteChemicalUsage,
    upsertAlgaeChemicalUsage, getAlgaeChemicalUsage, getAlgaeChemicalUsageById, updateAlgaeChemicalUsage, deleteAlgaeChemicalUsage,
    upsertProbioticUsage, getProbioticUsage, getProbioticUsageById, updateProbioticUsage, deleteProbioticUsage,
} from './usage.js';
import {
    createPopCount, getPopCount, getPopCountById, updatePopCount, deletePopCount,
} from './pop_count.js';
import { upsertWaterQuality, getWaterQuality } from './water_quality.js';
import { getLatestTankData } from './tank_latest.js';
import { getHatcheryDailyConsumptionReport } from './daily_report.js';
import { getLatestPopCountReport } from './pop_count_report.js';
import { getProductionDataReport } from './production_report.js';
import { getWeeklyReportHandler } from './weekly_report.js';

import { Router } from 'express';
import { authenticateUser, logUserActivity } from '../auth-platform.js';
export const
    hatcheryRouter = Router();

// Hatchery hierarchy routes
hatcheryRouter.get('/', getHatcheryHierarchy);
hatcheryRouter.post('/', authenticateUser, logUserActivity, createHatcheryHierarchy);
hatcheryRouter.get('/updateTimeLineSessionInCrops', updateTimeLineSessionInCrops);
hatcheryRouter.get('/getPondHatcheryTimeline/:sessionId', getPondHatcheryTimeline);

// Cycle routes
hatcheryRouter.post('/cycles', authenticateUser, logUserActivity, createCycle);
hatcheryRouter.get('/cycles', getCycles);
hatcheryRouter.get('/cycles/:id', getCycleById);
hatcheryRouter.put('/cycles/:id', authenticateUser, logUserActivity, updateCycle);
hatcheryRouter.delete('/cycles/:id', authenticateUser, logUserActivity, deleteCycle);

// Batch routes
hatcheryRouter.get('/batches/:batchId/inventory-report', getBatchInventoryReport);
hatcheryRouter.post('/batches', authenticateUser, logUserActivity, createHatcheryBatch);
hatcheryRouter.post('/batches/v2', authenticateUser, logUserActivity, createHatcheryBatchV2);
hatcheryRouter.put('/batches/v2/:id', authenticateUser, logUserActivity, updateHatcheryBatchV2);
hatcheryRouter.get('/getBucketsDetails/:id', getHatcheryBatchV2Buckets);
hatcheryRouter.get('/getBatchDetails/:id', getHatcheryBatchV2ById);
hatcheryRouter.get('/downloadBatchReport/:id', downloadHatcheryBatchV2Report);
hatcheryRouter.get('/batches', getHatcheryBatches);
hatcheryRouter.get('/batches/withTanks', getHatcheryBatchesWithTanks);
hatcheryRouter.get('/batches/:id', getHatcheryBatchById);
hatcheryRouter.put('/batches/:id', authenticateUser, logUserActivity, updateHatcheryBatch);
hatcheryRouter.delete('/batches/:id', authenticateUser, logUserActivity, deleteHatcheryBatch);

// Feed Master Data routes
hatcheryRouter.post('/createFeedBrandUoms', createFeedMaster);
hatcheryRouter.get('/getAllBrands', getBrands);
hatcheryRouter.get('/getAllUoms', getUoms);
hatcheryRouter.get('/getAllFeeds', getFeedTypes);
hatcheryRouter.put('/updateBrand/:id', authenticateUser, logUserActivity, updateBrand);
hatcheryRouter.put('/updateUom/:id', authenticateUser, logUserActivity, updateUom);
hatcheryRouter.put('/updateFeedType/:id', authenticateUser, logUserActivity, updateFeedType);

// Chemical routes
hatcheryRouter.post('/createChemicalNames', createChemicalName);
hatcheryRouter.get('/getAllChemicalNames', getChemicalNames);
hatcheryRouter.put('/updateChemicalName/:id', authenticateUser, logUserActivity, updateChemicalName);

// Algae Chemical routes
hatcheryRouter.post('/createAlgaeChemicalNames', createAlgaeChemicalName);
hatcheryRouter.get('/getAllAlgaeChemicalNames', getAlgaeChemicalNames);
hatcheryRouter.put('/updateAlgaeChemicalName/:id', authenticateUser, logUserActivity, updateAlgaeChemicalName);

// Probiotic routes
hatcheryRouter.post('/createProbioticName', createProbioticName);
hatcheryRouter.get('/getAllProbioticNames', getProbioticNames);
hatcheryRouter.put('/updateProbioticName/:id', authenticateUser, logUserActivity, updateProbioticName);

// Master Data Counts
hatcheryRouter.get('/getMasterDataCounts', getMasterDataCounts);

// Tank transfer routes
hatcheryRouter.post('/tankTransfers', authenticateUser, logUserActivity, createTankTransfer);
hatcheryRouter.get('/tankTransfers', getTankTransfers);
hatcheryRouter.get('/tankTransfers/:id', getTankTransferById);
hatcheryRouter.put('/tankTransfers/:id', authenticateUser, logUserActivity, updateTankTransfer);
hatcheryRouter.delete('/tankTransfers/:id', authenticateUser, logUserActivity, deleteTankTransfer);

// Tank transfer convenience routes
hatcheryRouter.get('/tankTransfers/:id/sources', getTankTransferSources);

// Pond transfer routes
hatcheryRouter.post('/pondTransfers', authenticateUser, logUserActivity, createPondTransfer);
hatcheryRouter.get('/pondTransfers', getPondTransfers);
hatcheryRouter.get('/pondTransfers/groupByTank', getPondTransfersByTank);
hatcheryRouter.get('/pondTransfers/getTankSummary/:tankTransferId', getPondTransfersByTankTransferId);
hatcheryRouter.get('/pondTransfers/:id', getPondTransferById);
hatcheryRouter.put('/pondTransfers/:id', authenticateUser, logUserActivity, updatePondTransfer);
hatcheryRouter.delete('/pondTransfers/:id', authenticateUser, logUserActivity, deletePondTransfer);


// Pond transfer tank routes
hatcheryRouter.get('/pondTransfers/:pondTransferId/tanks', getPondTransferTanks);

// Hatchery Session routes
hatcheryRouter.post('/sessions/', authenticateUser, logUserActivity, createHatcherySession);
hatcheryRouter.get('/sessions/', getHatcherySessions);
hatcheryRouter.get('/sessions/:id', getHatcherySessionById);
hatcheryRouter.put('/sessions/:id', authenticateUser, logUserActivity, updateHatcherySession);
hatcheryRouter.delete('/sessions/:id', authenticateUser, logUserActivity, deleteHatcherySession);

// Hatchery Session Readings routes
hatcheryRouter.post('/sessionReadings/', authenticateUser, logUserActivity, createHatcherySessionReading);
hatcheryRouter.get('/sessions/:sessionId/readings', getHatcherySessionReadings);
hatcheryRouter.get('/sessionReadings/:id', getHatcherySessionReaadingById);
hatcheryRouter.put('/sessionReadings/:id', authenticateUser, logUserActivity, updateHatcherySessionReadingById);


// PRESTOCKING ROUTES
hatcheryRouter.post('/prestocking', authenticateUser, logUserActivity, createPrestocking);
hatcheryRouter.get('/prestocking', getPrestocking);
hatcheryRouter.get('/prestocking/:id', getPrestockingById);
hatcheryRouter.put('/prestocking/:id', authenticateUser, logUserActivity, updatePrestocking);
hatcheryRouter.delete('/prestocking/:id', authenticateUser, logUserActivity, deletePrestocking);


// POSTSTOCKING ROUTES
hatcheryRouter.post('/poststocking', authenticateUser, logUserActivity, createPoststocking);
hatcheryRouter.get('/poststocking', getPoststocking);
hatcheryRouter.get('/poststocking/:id', getPoststockingById);
hatcheryRouter.put('/poststocking/:id', authenticateUser, logUserActivity, updatePoststocking);
hatcheryRouter.delete('/poststocking/:id', authenticateUser, logUserActivity, deletePoststocking);

// SEED QUALITY CHECK ROUTES
hatcheryRouter.post('/seedQualityCheck', authenticateUser, logUserActivity, createSeedQualityCheck);
hatcheryRouter.get('/seedQualityCheck', getSeedQualityCheck);
hatcheryRouter.get('/seedQualityCheck/export', exportSeedQualityCheckToExcel);
hatcheryRouter.get('/seedQualityCheck/:id', getSeedQualityCheckById);
hatcheryRouter.put('/seedQualityCheck/:id', authenticateUser, logUserActivity, updateSeedQualityCheck);
hatcheryRouter.delete('/seedQualityCheck/:id', authenticateUser, logUserActivity, deleteSeedQualityCheck);

// FEED INVENTORY ROUTES
hatcheryRouter.post('/inventory/feed', authenticateUser, logUserActivity, createFeedInventory);
hatcheryRouter.get('/inventory/feed', getFeedInventory);
hatcheryRouter.get('/inventory/feed/status/:status', getFeedInventoryByStatus);
hatcheryRouter.get('/inventory/feed/:id', getFeedInventoryById);
hatcheryRouter.put('/inventory/feed/:id', authenticateUser, logUserActivity, updateFeedInventory);
hatcheryRouter.delete('/inventory/feed/:id', authenticateUser, logUserActivity, deleteFeedInventory);

// ALGAE CHEMICAL INVENTORY ROUTES
hatcheryRouter.post('/inventory/algae-chemical', authenticateUser, logUserActivity, createAlgaeChemicalInventory);
hatcheryRouter.get('/inventory/algae-chemical', getAlgaeChemicalInventory);
hatcheryRouter.get('/inventory/algae-chemical/status/:status', getAlgaeChemicalInventoryByStatus);
hatcheryRouter.get('/inventory/algae-chemical/:id', getAlgaeChemicalInventoryById);
hatcheryRouter.put('/inventory/algae-chemical/:id', authenticateUser, logUserActivity, updateAlgaeChemicalInventory);
hatcheryRouter.delete('/inventory/algae-chemical/:id', authenticateUser, logUserActivity, deleteAlgaeChemicalInventory);

// PROBIOTICS INVENTORY ROUTES
hatcheryRouter.post('/inventory/probiotics', authenticateUser, logUserActivity, createProbioticsInventory);
hatcheryRouter.get('/inventory/probiotics', getProbioticsInventory);
hatcheryRouter.get('/inventory/probiotics/status/:status', getProbioticsInventoryByStatus);
hatcheryRouter.get('/inventory/probiotics/:id', getProbioticsInventoryById);
hatcheryRouter.put('/inventory/probiotics/:id', authenticateUser, logUserActivity, updateProbioticsInventory);
hatcheryRouter.delete('/inventory/probiotics/:id', authenticateUser, logUserActivity, deleteProbioticsInventory);

// CHEMICALS INVENTORY ROUTES
hatcheryRouter.post('/inventory/chemicals', authenticateUser, logUserActivity, createChemicalsInventory);
hatcheryRouter.get('/inventory/chemicals', getChemicalsInventory);
hatcheryRouter.get('/inventory/chemicals/status/:status', getChemicalsInventoryByStatus);
hatcheryRouter.get('/inventory/chemicals/:id', getChemicalsInventoryById);
hatcheryRouter.put('/inventory/chemicals/:id', authenticateUser, logUserActivity, updateChemicalsInventory);
hatcheryRouter.delete('/inventory/chemicals/:id', authenticateUser, logUserActivity, deleteChemicalsInventory);

// FEED USAGE ROUTES
hatcheryRouter.post('/usage/feed', authenticateUser, logUserActivity, upsertFeedUsage);
hatcheryRouter.get('/usage/feed', getFeedUsage);
hatcheryRouter.get('/usage/feed/:id', getFeedUsageById);
hatcheryRouter.put('/usage/feed/:id', authenticateUser, logUserActivity, updateFeedUsage);
hatcheryRouter.delete('/usage/feed/:id', authenticateUser, logUserActivity, deleteFeedUsage);

// CHEMICAL USAGE ROUTES
hatcheryRouter.post('/usage/chemicals', authenticateUser, logUserActivity, upsertChemicalUsage);
hatcheryRouter.get('/usage/chemicals', getChemicalUsage);
hatcheryRouter.get('/usage/chemicals/:id', getChemicalUsageById);
hatcheryRouter.put('/usage/chemicals/:id', authenticateUser, logUserActivity, updateChemicalUsage);
hatcheryRouter.delete('/usage/chemicals/:id', authenticateUser, logUserActivity, deleteChemicalUsage);

// ALGAE CHEMICAL USAGE ROUTES
hatcheryRouter.post('/usage/algae-chemical', authenticateUser, logUserActivity, upsertAlgaeChemicalUsage);
hatcheryRouter.get('/usage/algae-chemical', getAlgaeChemicalUsage);
hatcheryRouter.get('/usage/algae-chemical/:id', getAlgaeChemicalUsageById);
hatcheryRouter.put('/usage/algae-chemical/:id', authenticateUser, logUserActivity, updateAlgaeChemicalUsage);
hatcheryRouter.delete('/usage/algae-chemical/:id', authenticateUser, logUserActivity, deleteAlgaeChemicalUsage);

// PROBIOTIC USAGE ROUTES
hatcheryRouter.post('/usage/probiotics', authenticateUser, logUserActivity, upsertProbioticUsage);
hatcheryRouter.get('/usage/probiotics', getProbioticUsage);
hatcheryRouter.get('/usage/probiotics/:id', getProbioticUsageById);
hatcheryRouter.put('/usage/probiotics/:id', authenticateUser, logUserActivity, updateProbioticUsage);
hatcheryRouter.delete('/usage/probiotics/:id', authenticateUser, logUserActivity, deleteProbioticUsage);

// WATER QUALITY ROUTES
hatcheryRouter.post('/water-quality', authenticateUser, logUserActivity, upsertWaterQuality);
hatcheryRouter.get('/water-quality', getWaterQuality);

// LATEST TANK DATA
hatcheryRouter.get('/latest-tank-data', getLatestTankData);

// POP COUNT ROUTES
hatcheryRouter.post('/pop-count', authenticateUser, logUserActivity, createPopCount);
hatcheryRouter.get('/pop-count', getPopCount);
hatcheryRouter.get('/pop-count/:id', getPopCountById);
hatcheryRouter.put('/pop-count/:id', authenticateUser, logUserActivity, updatePopCount);
hatcheryRouter.delete('/pop-count/:id', authenticateUser, logUserActivity, deletePopCount);

// DAILY CONSUMPTION REPORT
hatcheryRouter.get('/reports/daily-consumption', getHatcheryDailyConsumptionReport);

// POP COUNT REPORT
hatcheryRouter.get('/reports/pop-count', getLatestPopCountReport);

// PRODUCTION DATA REPORT
hatcheryRouter.get('/reports/production', getProductionDataReport);

// WEEKLY REPORT
hatcheryRouter.get('/reports/weekly', getWeeklyReportHandler);

