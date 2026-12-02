import express from 'express';
import { createHarvestPlanning, getGrades, getHarvestPlanningList, getHarvestPlanningListV2, getHarvestPlanningListWithCountDistribution, getHarvestPlanningListWithCountDistributionV2, getActiveHarvestLots, getHarvestPlanningStatusCounts,updateHarvestPlanning, putClearPlanAssignments, getActiveLotsDashboard, getActiveLotsDashboardV2, getCompletedHarvestLots, deleteHarvestPlanningRow } from './harvest-planning.js';
import { createTruck, deleteTruck, getTrucks } from './trucks.js';
import { createTub, deleteTub, getTubs } from './tubs.js';
import { createOrUpdateTrip, createOrUpdateTripv2, createTripv3, createTripTrackingReadingsV3, getTripTrackingReadings, getLatestTripTrackingReadingsForAllTrucks, getTripById, updateTripHarvestPlanningId, updateTripHarvestPlanningIdv2, getTripStatsExtended, getTripsWithQcStatus, getTruckTripsByDateRange } from './trips.js';
import { getTripWithLotTubs,updateLotTubsQc2Status } from './trip-with-lot-tubs.js';
import { getHarvestPlanFullDetails, getHarvestPlanFullDetailsV2 } from './harvestplan-details.js';
import { createQc2Check ,createQc2Checkv2, getQc2CheckByTripId, updateQc2CheckByTripId} from './qc2-check.js';
import { getTubTemperatureReadings, createTubTemperatureReading } from './tub-temperature-readings.js';
import { getInwardTemperatureReadings, createTemperatureReadings, getTempConfig, getFixedTempConfig, inwardManualTempReading, inwardManualTempReadingv2, getAreaTemperatureReadingsHistory, getFixedTempLocations, getInwardTemperatureReadingsByTripId, updateInwardTemperatureReadingByTripId } from './temperature-readings.js';
import { getFixedTemperatureReadings, createFixedTemperatureReading, getFixedTemperatureReadingsHistory, getLatestFixedTemperatureReadingsByLocation } from './fixed-temperature-readings.js';
import { getAreas, createArea, updateArea, deleteArea } from './areas.js';
import { updateLotTubPackingStyleApi, getLotTubTemperatureSummaryApi, getTripTemperatureSummaryApiV2, getHarvestPlanningForkLiftingSummaryApi } from './forklifting.js';
import { createHarvestQuality, getHarvestQualitySummary, getHarvestQualitySummaryV2, updateHarvestQualityByIdV2 } from './harvest-quality.js';
import { createOrUpdatePackingSession, getPackingSessionSummary, getPackingSessionSummaryV2, getPackingSessionsByType, getPackingWeightSummaryByLot, getPackingReadingsBySession, updatePackingSessionTotals } from './packing.js';
import { getPackingSections, getChilledWeighingLocations, getFrozenWeighingLocations } from './packing-sections.js';
import { getInventoryFinishedProductVouchers, getPackingInventoryByLot, createInventoryFinishedProductVoucher, transferInventoryBoxes, getInventoryFinishedProductVoucherHistory,getInventoryFinishedProductVoucherByVoucherNo } from './inventory.js';
import { getShawarmaVoucherItems } from './inventory.js';
import { deleteHarvestPlanningData } from './delete-harvest.js';
import { getPackingDeviceConfig, createPackingWeightReading } from './packing-readings.js';
import { frozenWeighingScaleLinking, chilledWeighingScaleLinking, frozenWeighingScaleLinkingV2, chilledWeighingScaleLinkingV2, removeFrozenWeighingScaleLinkingV2, removeChilledWeighingScaleLinkingV2 } from './frozen-weighing-scale-linking.js';
import {getStoresandplants} from './store.js';
import {listShawarmaIssueVouchers, createShawarmaIssueVoucher, getShawarmaIssueVoucherHistory, getShawarmaIssueVoucherByVoucherNo} from './shawarma-cold-store.js';
import { generateReport } from './reports.js';
import { getProductPackingMaster } from './product-packing-master.js';
import { getTruckConfiguration, getPondsBoundaries, gettruckconfig, getTruckPlanConfig } from './truck-configuration.js';
import { createTruckPondLoadApi, getTruckPondLoadByTruckIdApi } from './truck-pond-load.js';
import { getLatestAreaTemperatureReadingsByLocation } from './area-temperature-readings.js';
import { upsertAppVersion, getAppVersion } from './app-version.js';
import { authenticateUser, logUserActivity } from '../auth-platform.js';
import { getDashboardLotReport } from './dashboard-lot-report.js';
import { getDailyProductionReport, upsertDailyProductionRemark, downloadDailyProductionExcel } from './daily-production-report.js';
import { sendPPReport } from './pp-report-send.js';

const { Router } = express;
export const processingPlantApiRouter = Router();   

// ############# Grades #####################################
processingPlantApiRouter.get('/grades', getGrades);

// ############# Harvest Planning #####################################

processingPlantApiRouter.post('/harvestPlanning', authenticateUser, logUserActivity, createHarvestPlanning);
processingPlantApiRouter.get('/harvestPlanning', getHarvestPlanningList);
processingPlantApiRouter.get('/V2/harvestPlanning', getHarvestPlanningListV2);
processingPlantApiRouter.get('/harvestPlanning/withCountDistribution', getHarvestPlanningListWithCountDistribution);
processingPlantApiRouter.get('/V2/harvestPlanning/withCountDistribution', getHarvestPlanningListWithCountDistributionV2);
processingPlantApiRouter.get('/harvestPlanning/activeLots', getActiveHarvestLots);
processingPlantApiRouter.get('/harvestPlanning/statusCounts', getHarvestPlanningStatusCounts);
processingPlantApiRouter.get('/activelotsdashboard', getActiveLotsDashboard);
processingPlantApiRouter.get('/V2/activelotsdashboard', getActiveLotsDashboardV2);
processingPlantApiRouter.get('/completedharvestlots', getCompletedHarvestLots);
processingPlantApiRouter.get('/harvestplandetails', getHarvestPlanFullDetails);
processingPlantApiRouter.get('/V2/harvestplandetails', getHarvestPlanFullDetailsV2);
processingPlantApiRouter.delete('/harvestPlanning', authenticateUser, logUserActivity, deleteHarvestPlanningData);
processingPlantApiRouter.delete('/harvestPlanning/row/:id', authenticateUser, logUserActivity, deleteHarvestPlanningRow);
processingPlantApiRouter.put("/harvestPlanning/:id", authenticateUser, logUserActivity, updateHarvestPlanning);
processingPlantApiRouter.put('/updatetrucks&tubsactive', authenticateUser, logUserActivity, putClearPlanAssignments);

// ############# Trucks #####################################

processingPlantApiRouter.post('/trucks', authenticateUser, logUserActivity, createTruck);
processingPlantApiRouter.get('/trucks', getTrucks);
processingPlantApiRouter.get('/trucks/getconfiguration', getTruckPlanConfig);
processingPlantApiRouter.delete('/trucks/:id', authenticateUser, logUserActivity, deleteTruck);

// ############# Tubs #####################################

processingPlantApiRouter.post('/tubs', authenticateUser, logUserActivity, createTub);
processingPlantApiRouter.get('/tubs', getTubs);
processingPlantApiRouter.delete('/tubs/:id', authenticateUser, logUserActivity, deleteTub);

// ############# qc1 check #####################################
processingPlantApiRouter.get('/qc1check', getTubTemperatureReadings);
processingPlantApiRouter.post('/qc1check', authenticateUser, logUserActivity, createTubTemperatureReading);


// ############# Trips #####################################

processingPlantApiRouter.post('/trips', authenticateUser, logUserActivity, createOrUpdateTrip);
processingPlantApiRouter.post('/V2/trips', authenticateUser, logUserActivity, createOrUpdateTripv2);
processingPlantApiRouter.post('/V3/trips', authenticateUser, logUserActivity, createTripv3);
processingPlantApiRouter.post('/tripsTrackingDetails', createTripTrackingReadingsV3);
processingPlantApiRouter.get('/getTripsTrackingDetails', getTripTrackingReadings);
processingPlantApiRouter.get('/trucks/latestTrackingDetails', getLatestTripTrackingReadingsForAllTrucks);
processingPlantApiRouter.get('/trips', getTripById);
processingPlantApiRouter.get('/trips/qcstatus', getTripsWithQcStatus);
processingPlantApiRouter.put('/trips/changelot', authenticateUser, logUserActivity, updateTripHarvestPlanningId);
processingPlantApiRouter.put('/V2/trips/changelot', authenticateUser, logUserActivity, updateTripHarvestPlanningIdv2);
processingPlantApiRouter.get('/trip-stats', getTripStatsExtended);
processingPlantApiRouter.get('/trucks/tripsByDateRange', getTruckTripsByDateRange);

// ############# Harvestplan & Trips(completed) lot tubs #####################################

processingPlantApiRouter.get('/tripWithLotTubs', getTripWithLotTubs);


// ############# Inward section #####################################
processingPlantApiRouter.get('/inward/temperature', getInwardTemperatureReadings);
processingPlantApiRouter.get('/inward/temperature/trip', getInwardTemperatureReadingsByTripId);
processingPlantApiRouter.put('/inward/updateTemperature/trip/:id', authenticateUser, logUserActivity, updateInwardTemperatureReadingByTripId);
processingPlantApiRouter.get('/V2/qc2check', getQc2CheckByTripId);
processingPlantApiRouter.put('/V2/updateQC2check/:id', authenticateUser, logUserActivity, updateQc2CheckByTripId);
processingPlantApiRouter.post('/qc2check', authenticateUser, logUserActivity, createQc2Check);
processingPlantApiRouter.post('/V2/qc2check', authenticateUser, logUserActivity, createQc2Checkv2);
processingPlantApiRouter.put('/skipqc2check', authenticateUser, logUserActivity, updateLotTubsQc2Status);

// ############# Forklifting #####################################
processingPlantApiRouter.put('/forklifting/packingupdate', authenticateUser, logUserActivity, updateLotTubPackingStyleApi);
processingPlantApiRouter.get('/forklifting/lottubdetails', getLotTubTemperatureSummaryApi);
processingPlantApiRouter.get('/forklifting/tripdetails', getTripTemperatureSummaryApiV2);
processingPlantApiRouter.get('/forklifting/harvestsummary', getHarvestPlanningForkLiftingSummaryApi);

// ############# Harvest Quality #####################################
processingPlantApiRouter.post('/harvestquality', authenticateUser, logUserActivity, createHarvestQuality);
processingPlantApiRouter.get('/harvestquality/summary', getHarvestQualitySummary);
processingPlantApiRouter.get('/V2/harvestquality/summary', getHarvestQualitySummaryV2);
processingPlantApiRouter.put('/V2/updateHarvestQuality/:id', authenticateUser, logUserActivity, updateHarvestQualityByIdV2);

// ############# Packing Sessions ##################################### 
processingPlantApiRouter.post('/packing', authenticateUser, logUserActivity, createOrUpdatePackingSession);
processingPlantApiRouter.get('/packing/summary', getPackingSessionSummary);
processingPlantApiRouter.get('/V2/packing/summary', getPackingSessionSummaryV2);
processingPlantApiRouter.get('/packing/sessions', getPackingSessionsByType);
processingPlantApiRouter.get('/packing/weightsummary', getPackingWeightSummaryByLot);
processingPlantApiRouter.get('/packing/sessions/:sessionId/readings', getPackingReadingsBySession);
processingPlantApiRouter.put('/packing/sessions/totals', authenticateUser, logUserActivity, updatePackingSessionTotals);
processingPlantApiRouter.get('/packing/sections', getPackingSections);
processingPlantApiRouter.get('/packing/locations/chilled', getChilledWeighingLocations);
processingPlantApiRouter.get('/packing/locations/frozen', getFrozenWeighingLocations);
processingPlantApiRouter.get('/getPackingConfig', getPackingDeviceConfig);
processingPlantApiRouter.post('/createPackingReading', authenticateUser, logUserActivity, createPackingWeightReading);
    
// ############# Inventory ##################################### 
processingPlantApiRouter.get('/inventory/bystores', getInventoryFinishedProductVouchers);
processingPlantApiRouter.get('/inventory/packing', getPackingInventoryByLot);
processingPlantApiRouter.post('/inventory/voucher', authenticateUser, logUserActivity, createInventoryFinishedProductVoucher);
processingPlantApiRouter.get('/inventory/voucherbyno', getInventoryFinishedProductVoucherByVoucherNo);
processingPlantApiRouter.get('/inventory/dabia', getShawarmaVoucherItems);
processingPlantApiRouter.get('/inventory/shawarmacoldstore/voucher', listShawarmaIssueVouchers);
processingPlantApiRouter.post('/inventory/shawarmacoldstore/voucher', authenticateUser, logUserActivity, createShawarmaIssueVoucher);
processingPlantApiRouter.get('/inventory/shawarmacoldstore/getvouchershistory', getShawarmaIssueVoucherHistory);
processingPlantApiRouter.get('/inventory/shawarmacoldstore/voucherbyno', getShawarmaIssueVoucherByVoucherNo);
processingPlantApiRouter.put('/inventory/transfer', authenticateUser, logUserActivity, transferInventoryBoxes);
processingPlantApiRouter.get('/inventory/getvouchershistory', getInventoryFinishedProductVoucherHistory);

// ############# Frozen Weighing Scale Linking #####################################
processingPlantApiRouter.get('/frozenWeighingScaleLinking', frozenWeighingScaleLinking);
processingPlantApiRouter.get('/chilledWeighingScaleLinking', chilledWeighingScaleLinking);
processingPlantApiRouter.post('/V2/frozenWeighingScaleLinking', frozenWeighingScaleLinkingV2);
processingPlantApiRouter.post('/V2/chilledWeighingScaleLinking', chilledWeighingScaleLinkingV2);
processingPlantApiRouter.post('/V2/removeFrozenWeighingScaleLinking', removeFrozenWeighingScaleLinkingV2);
processingPlantApiRouter.post('/V2/removeChilledWeighingScaleLinking', removeChilledWeighingScaleLinkingV2);


// ################# TEMPERATURE READINGS ######################
processingPlantApiRouter.get('/getTempConfig', getTempConfig);
processingPlantApiRouter.get('/getFixedTempConfig', getFixedTempConfig);
processingPlantApiRouter.get('/getFixedTempLocations', getFixedTempLocations);
processingPlantApiRouter.post('/createTempReading', authenticateUser, logUserActivity, createTemperatureReadings);
processingPlantApiRouter.post('/inwardManualTempReading', authenticateUser, logUserActivity, inwardManualTempReading);
processingPlantApiRouter.post('/V2/inwardManualTempReading', authenticateUser, logUserActivity, inwardManualTempReadingv2);
processingPlantApiRouter.get('/fixed/temperature', getFixedTemperatureReadings);
processingPlantApiRouter.post('/createFixedTempReading', authenticateUser, logUserActivity, createFixedTemperatureReading);
processingPlantApiRouter.get('/fixed/temperature-history', getFixedTemperatureReadingsHistory);
processingPlantApiRouter.get('/area/temperature-history', getAreaTemperatureReadingsHistory);

// ################# AREAS ######################
processingPlantApiRouter.get('/areas/:id?', getAreas);
processingPlantApiRouter.post('/areas', authenticateUser, logUserActivity, createArea);
processingPlantApiRouter.put('/areas/:id', authenticateUser, logUserActivity, updateArea);
processingPlantApiRouter.delete('/areas/:id', authenticateUser, logUserActivity, deleteArea);


// ############## Stores and plants ######################
processingPlantApiRouter.get('/getStoresandplants', getStoresandplants);

// ############## Reports ######################
processingPlantApiRouter.get('/reports', generateReport);
processingPlantApiRouter.get('/dashboard-lot-report', getDashboardLotReport);

// ############## Daily Production Report ######################
processingPlantApiRouter.get('/daily-production-report', getDailyProductionReport);
processingPlantApiRouter.get('/daily-production-report/excel', downloadDailyProductionExcel);
processingPlantApiRouter.post('/daily-production-report/remark', authenticateUser, logUserActivity, upsertDailyProductionRemark);
// processingPlantApiRouter.post('/pp-reports/send', sendPPReport);

// ############## Product Packing Master ######################
processingPlantApiRouter.get('/productpackingcodes', getProductPackingMaster);

// ############## Truck Configuration ######################
processingPlantApiRouter.get('/getTruckConfiguration', getTruckConfiguration);

// ############## Truck Pond Load ######################
processingPlantApiRouter.post('/truckPondLoad', authenticateUser, logUserActivity, createTruckPondLoadApi);
processingPlantApiRouter.get('/getTruckPondLoad', getTruckPondLoadByTruckIdApi);

// ############## Area Temperature Readings ######################
processingPlantApiRouter.get('/area-temperature-readings/latest', getLatestAreaTemperatureReadingsByLocation);

// ############## Fixed Temperature Readings ######################
processingPlantApiRouter.get('/fixed-temperature-readings/latest', getLatestFixedTemperatureReadingsByLocation);


// ############## App Version ######################
processingPlantApiRouter.post('/upsertAppVersion', authenticateUser, logUserActivity, upsertAppVersion);
processingPlantApiRouter.get('/getAppVersion', getAppVersion);


// ############## truck configs ######################
processingPlantApiRouter.get('/gettruckconfig', gettruckconfig);
processingPlantApiRouter.get('/getPondsBoundaries', getPondsBoundaries);