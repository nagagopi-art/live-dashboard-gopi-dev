import { Router } from 'express';
import {
    getUnresolvedAlarms,
    getUnresolvedAlarmsLast3Days,
    getUnresolvedAlarmsLast3DaysV2,
    getResolvedAlarmsLast1Day,
    getAlarmsByDateRange,
    getAlarmsByDateTimeRange,
    getAlarmsByFarmDateTimeRange,
    getAlarmsByCategoriesAndDateTimeRange,
    getAlarmsByLocation,
    getAlarmsList,
    getAlarmTypesBySensorType,
    getAlarmTypesList,
    getAlarmTypeByCodeAndSensorType,
    getAlarmTypeById,
    getFindingsAndSolutionsByAlarmTypeId,
    upsertFindingsAndSolutionsForAlarmTypeId,
    resolveAlarm,
    bulkResolveAlarms,
    getAlarmDetail,
    getAlarmStats,
    getAlarmVolumeStats,
    getAlarmSubCategoryStats,
    getAlarmSubCategoryFarmStats,
    getAlarmSubCategoryDeviceStats,
    getAlarmDeviceCategoryStats,
    getAlarmsByLocationAndCategories,
    getAlarmCatalogUsageStats,
    getAlarmFeederReadingPacket,
    getAlarmResolvedFeederReadingPacket,
    getAlarmHydrophoneReadingPacket,
    getAlarmResolvedHydrophoneReadingPacket,
} from './monitoring_alarms.js';
import { authenticateUser, logUserActivity, authenticateJWT, resolveFarmAccess } from '../auth-platform.js';

export const alarmsApiRouter = Router();

// Alarm Types (master data)
alarmsApiRouter.get('/types', getAlarmTypesBySensorType);
alarmsApiRouter.get('/types/list', getAlarmTypesList);
alarmsApiRouter.get('/types/:alarmTypeId', getAlarmTypeById);
alarmsApiRouter.get('/types/:alarmTypeId/findings-solutions', getFindingsAndSolutionsByAlarmTypeId);
alarmsApiRouter.put('/types/:alarmTypeId/findings-solutions', upsertFindingsAndSolutionsForAlarmTypeId);
alarmsApiRouter.get('/types/:alarmCode', getAlarmTypeByCodeAndSensorType);

// Unresolved Alarms
alarmsApiRouter.get('/recent', getUnresolvedAlarmsLast3Days);
alarmsApiRouter.get('/recent/v2', getUnresolvedAlarmsLast3DaysV2);
alarmsApiRouter.get('/unresolved', getUnresolvedAlarms);

// Resolved Alarms
alarmsApiRouter.get('/resolved', getResolvedAlarmsLast1Day);

// Alarm History
alarmsApiRouter.get('/list', authenticateJWT, resolveFarmAccess, getAlarmsList);
alarmsApiRouter.get('/', getAlarmsByDateRange);
alarmsApiRouter.get('/range', authenticateUser, getAlarmsByDateTimeRange);
alarmsApiRouter.get('/farm-range', getAlarmsByFarmDateTimeRange);
alarmsApiRouter.get('/category-range', getAlarmsByCategoriesAndDateTimeRange);
alarmsApiRouter.get('/location', getAlarmsByLocation);

// Alarm Stats (per-farm counts, open-by-severity, resolution coverage, resolved durations)
// authenticateUser populates req.user so results can be scoped to the user's accessible farms.
alarmsApiRouter.get('/stats/metrics', authenticateUser, getAlarmStats);

// Alarm Volume (per-farm daily time series: occurred-by-severity + closed, over a startDateTime/endDateTime range)
alarmsApiRouter.get('/stats/volume', authenticateUser, getAlarmVolumeStats);

// Sub-category breakdown (total / active / closed counts + unique devices, grouped by category + sub_category)
alarmsApiRouter.get('/stats/subcategories', authenticateUser, getAlarmSubCategoryStats);

// Sub-category breakdown, farm-wise: alarm counts grouped by (farm, category, sub_category)
alarmsApiRouter.get('/stats/subcategories/farms', authenticateUser, getAlarmSubCategoryFarmStats);

// Sub-category drill-down: device-level alarm counts for a selected category (+ optional sub_category)
alarmsApiRouter.get('/stats/subcategories/devices', authenticateUser, getAlarmSubCategoryDeviceStats);

// Device breakdown: per (category, device) alarm count + duration sum, with farm / pond / device info
alarmsApiRouter.get('/stats/devices', authenticateUser, getAlarmDeviceCategoryStats);

// Device drill-down: individual alarms for one device (+ optional category list) over a datetime range
alarmsApiRouter.get('/stats/devices/alarms', authenticateUser, getAlarmsByLocationAndCategories);

// Catalog usage: per alarm type, its findings & solutions with how often each was used in resolutions
alarmsApiRouter.get('/stats/catalog-usage', authenticateUser, getAlarmCatalogUsageStats);

// Bulk Resolution (same resolution applied to multiple alarms)
alarmsApiRouter.post('/bulk-resolve', authenticateUser, logUserActivity, bulkResolveAlarms);

// Single Alarm Detail (with resolution, findings, solutions, attachments)
alarmsApiRouter.get('/:alarmId', getAlarmDetail);

// The iot.feeder_readings packet that produced this alarm (matched on locationId + alarm_occurred_at)
alarmsApiRouter.get('/:alarmId/feeder-reading', getAlarmFeederReadingPacket);

// The iot.feeder_readings packet live when this alarm was resolved (matched on locationId + alarm_resolved_at)
alarmsApiRouter.get('/:alarmId/feeder-reading/resolved', getAlarmResolvedFeederReadingPacket);

// The iot-hydrophone-to-feeder-updates ELK packet that produced this alarm (matched on locationId + alarm_occurred_at)
alarmsApiRouter.get('/:alarmId/hydrophone-reading', getAlarmHydrophoneReadingPacket);

// The iot-hydrophone-to-feeder-updates ELK packet live when this alarm was resolved (matched on locationId + alarm_resolved_at)
alarmsApiRouter.get('/:alarmId/hydrophone-reading/resolved', getAlarmResolvedHydrophoneReadingPacket);

// Resolution
alarmsApiRouter.post('/:alarmId/resolve', authenticateUser, logUserActivity, resolveAlarm);

