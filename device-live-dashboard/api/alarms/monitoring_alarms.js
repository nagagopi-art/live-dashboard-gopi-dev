import {
    getUnresolvedIomAlarmsByFarmAndDateFromDB,
    getUnresolvedIomAlarmsLast3DaysByFarmFromDB,
    getUnresolvedIomAlarmsLast3DaysByFarmsFromDB,
    getResolvedIomAlarmsLast3DaysByFarmFromDB,
    getIomAlarmsByFarmAndDateRangeFromDB,
    getIomAlarmsByDateTimeRangeFromDB,
    getIomAlarmsByFarmDateTimeRangeFromDB,
    getIomAlarmsByLocationAndDateRangeFromDB,
    getIomAlarmsByTimestampRangeFromDB,
    getIomAlarmTypesBySensorTypeFromDB,
    getIomAlarmTypesListBySensorTypeFromDB,
    getIomAlarmTypeByCodeAndSensorTypeFromDB,
    getIomAlarmTypeByIdFromDB,
    getFindingsAndSolutionsByAlarmTypeIdFromDB,
    upsertFindingsAndSolutionsForAlarmTypeIdInDB,
    upsertAlarmResolutionInDB,
    bulkUpsertAlarmResolutionsInDB,
    getAlarmDetailByIdFromDB,
    getAlarmByIdFromDB,
    getIomAlarmStatsByFarmFromDB,
    getIomAlarmVolumeByFarmAndDateFromDB,
    getIomAlarmSubCategoryBreakdownByFarmFromDB,
    getIomAlarmDeviceCountsByCategoryFromDB,
    getIomAlarmCountsByCategoryAndDeviceFromDB,
    getIomAlarmCatalogUsageByTypeFromDB,
    getIomAlarmsByLocationCategoriesAndDateTimeRangeFromDB,
    getIomAlarmsByCategoriesAndDateTimeRangeFromDB,
} from '../../interfaces/db/alarms/monitoring_alarms.js';
import { getFarmIdsByUserIdFromDB } from '../../interfaces/db/user-farms.js';
import { getFeederReadingByLocationAndEpochDateFromDB } from '../../interfaces/db/feeder-sensor.js';
import { getHydrophoneToFeederUpdatePacketByLocationAndEpochDateFromELK } from '../../interfaces/elk.js';
import { logger } from '../../interfaces/logger.js';
import { fromZonedTime } from 'date-fns-tz';
import { SENSOR_TYPE } from '../../enum.js';

// startDate/endDate arrive as ISO strings whose clock time is meant to represent
// the farm's local wall clock (the trailing Z is a serialization artifact, not UTC).
// Strip the zone marker so fromZonedTime treats the clock values as local time in `tz`.
const toUtcFromZonedDateString = (dateStr, tz) => fromZonedTime(dateStr.replace(/Z$/i, ''), tz).toISOString();

// Comma-separated (or repeated) query param -> trimmed, non-empty string list.
const queryList = (value) => (Array.isArray(value) ? value : value ? [value] : [])
    .flatMap(v => String(v).split(','))
    .map(v => v.trim())
    .filter(Boolean);

const DEFAULT_DASHBOARD_SENSOR_TYPES = [SENSOR_TYPE.FEEDER, SENSOR_TYPE.FEEDMON];

// Generic Alarm Operations Dashboard filters, shared by every /stats/* endpoint so
// the sidebar applies to all panels. Query params (all optional, lists comma-separated):
//   farmIds, sensorType (Device Type), pondIds, motorTypes, feederCategories,
//   feedmonCategories, severity, status (open | resolved), startDateTime + endDateTime
// (farm-local, interpreted in the `tz` header). farmIds is intersected with the
// authenticated user's accessible farms (no authenticated user => requested farms,
// or all farms when none are requested). Without a sensorType the dashboard is
// limited to DEFAULT_DASHBOARD_SENSOR_TYPES (feeder + feedmon).
// Returns the filter object accepted by the iom stats DB functions.
const parseAlarmStatsFilters = async (req) => {
    const { startDateTime, endDateTime, status } = req.query;
    const { tz = 'America/Guayaquil' } = req.headers;

    let startDateTimeUtc = null;
    let endDateTimeUtc = null;
    if (startDateTime && endDateTime) {
        startDateTimeUtc = toUtcFromZonedDateString(startDateTime, tz);
        endDateTimeUtc = toUtcFromZonedDateString(endDateTime, tz);
    }

    const resolvedUserId = req.user?.userId || null;
    const userFarmIds = resolvedUserId ? await getFarmIdsByUserIdFromDB(resolvedUserId) : null;
    const requestedFarmIds = queryList(req.query.farmIds);
    let farmIds = userFarmIds;
    if (requestedFarmIds.length > 0) {
        const allowed = userFarmIds ? new Set(userFarmIds.map(String)) : null;
        farmIds = allowed ? requestedFarmIds.filter(id => allowed.has(id)) : requestedFarmIds;
    }

    const statuses = new Set(queryList(status).map(v => v.toLowerCase()).map(v =>
        (['open', 'active', 'unresolved'].includes(v) ? 'open' : ['resolved', 'closed'].includes(v) ? 'resolved' : null)));
    statuses.delete(null);

    const sensorTypes = queryList(req.query.sensorType);

    return {
        farmIds,
        sensorTypes: sensorTypes.length > 0 ? sensorTypes : DEFAULT_DASHBOARD_SENSOR_TYPES,
        pondIds: queryList(req.query.pondIds),
        motorTypes: queryList(req.query.motorTypes).map(Number).filter(Number.isInteger),
        feederCategories: queryList(req.query.feederCategories),
        feedmonCategories: queryList(req.query.feedmonCategories),
        severities: queryList(req.query.severity),
        status: statuses.size === 1 ? [...statuses][0] : null,
        startDateTime: startDateTimeUtc,
        endDateTime: endDateTimeUtc,
    };
};

export const getUnresolvedAlarmsLast3Days = async (req, res) => {
    try {
        const { farmId, sensorType = 'feeder' } = req.query;
        if (!farmId) {
            return res.status(400).json({ error: 'farmId is required' });
        }
        const alarms = await getUnresolvedIomAlarmsLast3DaysByFarmFromDB(farmId, sensorType);
        return res.status(200).json(alarms);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

// GET /api/alarms/recent/v2
// Same as getUnresolvedAlarmsLast3Days above, but for a list of farmIds (comma-separated) in
// one query instead of one farmId. Omitting farmIds returns unresolved critical alarms across
// all farms. Response is grouped one entry per farm: { farmId, farmName, alarms }.
export const getUnresolvedAlarmsLast3DaysV2 = async (req, res) => {
    try {
        const { farmIds, sensorType = 'feeder' } = req.query;
        const farmIdList = farmIds ? String(farmIds).split(',').map(f => f.trim()).filter(Boolean) : [];
        const alarms = await getUnresolvedIomAlarmsLast3DaysByFarmsFromDB(farmIdList, sensorType);

        const byFarm = new Map();
        for (const alarm of alarms) {
            if (!byFarm.has(alarm.farmId)) {
                byFarm.set(alarm.farmId, { farmId: alarm.farmId, farmName: alarm.farmName, alarms: [] });
            }
            byFarm.get(alarm.farmId).alarms.push(alarm);
        }

        return res.status(200).json([...byFarm.values()]);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

export const getResolvedAlarmsLast1Day = async (req, res) => {
    try {
        const { farmId, sensorType = 'feeder', severity } = req.query;
        if (!farmId) {
            return res.status(400).json({ error: 'farmId is required' });
        }
        const severityList = severity ? severity.split(',').map(s => s.trim()).filter(Boolean) : ['critical'];
        const alarms = await getResolvedIomAlarmsLast3DaysByFarmFromDB(farmId, sensorType, severityList);
        return res.status(200).json(alarms);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

export const getAlarmsByFarmDateTimeRange = async (req, res) => {
    try {
        const { farmId, sensorType, startDateTime, endDateTime, severity = 'critical' } = req.query;
        const { tz = 'America/Guayaquil' } = req.headers;
        if (!farmId || !startDateTime || !endDateTime) {
            return res.status(400).json({ error: 'farmId, startDateTime and endDateTime are required' });
        }
        const severityList = severity ? severity.split(',').map(s => s.trim()).filter(Boolean) : [];
        // Optional excludeCategories (comma-separated or repeated): categories left out in SQL.
        const excludeCategories = queryList(req.query.excludeCategories);
        const startDateTimeUtc = toUtcFromZonedDateString(startDateTime, tz);
        const endDateTimeUtc = toUtcFromZonedDateString(endDateTime, tz);
        const alarms = await getIomAlarmsByFarmDateTimeRangeFromDB(farmId, sensorType || null, startDateTimeUtc, endDateTimeUtc, severityList, excludeCategories);
        return res.status(200).json(alarms);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

// GET /api/alarms/category-range
// Lean alarm list for the given categories over a farm-local occurrence window
// (startDateTime + endDateTime, `tz` header), across every farm on this server
// unless farmIds narrows it. Unlike /farm-range, the category filter is applied in
// SQL and only identity + timing columns come back (no resolution details), so a
// multi-week report of a few alarm types stays small.
// Query: categories (required, comma-separated), startDateTime, endDateTime (required),
//        farmIds (comma-separated), sensorType, minDurationSeconds (open alarms use elapsed time).
export const getAlarmsByCategoriesAndDateTimeRange = async (req, res) => {
    try {
        const { categories, startDateTime, endDateTime, farmIds, sensorType, minDurationSeconds } = req.query;
        const { tz = 'America/Guayaquil' } = req.headers;
        const toList = (v) => (v ? String(v).split(',').map(s => s.trim()).filter(Boolean) : []);
        const categoryList = toList(categories);
        if (!categoryList.length || !startDateTime || !endDateTime) {
            return res.status(400).json({ error: 'categories, startDateTime and endDateTime are required' });
        }
        let minDuration = null;
        if (minDurationSeconds !== undefined && minDurationSeconds !== '') {
            minDuration = Number(minDurationSeconds);
            if (!Number.isFinite(minDuration) || minDuration < 0) {
                return res.status(400).json({ error: 'minDurationSeconds must be a non-negative number' });
            }
        }
        const alarms = await getIomAlarmsByCategoriesAndDateTimeRangeFromDB({
            categories: categoryList,
            startDateTime: toUtcFromZonedDateString(startDateTime, tz),
            endDateTime: toUtcFromZonedDateString(endDateTime, tz),
            farmIds: toList(farmIds),
            sensorType: sensorType || null,
            minDurationSeconds: minDuration,
        });
        return res.status(200).json(alarms);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

// GET /api/alarms/stats/metrics
// Farm-wise alarm statistics. Accepts the generic dashboard filters (see parseAlarmStatsFilters).
// Each farm entry carries: total / resolved (closed) / open counts, open counts
// by severity, resolution coverage for closed alarms (resolutionsRecorded vs
// pendingResolutions), the count + total duration of resolved critical / warning
// alarms, and catalogHelpfulCounts ({ [catalog_helpful value]: count }).
export const getAlarmStats = async (req, res) => {
    try {
        const filters = await parseAlarmStatsFilters(req);

        const rows = await getIomAlarmStatsByFarmFromDB(filters);

        const round = (v) => (v === null || v === undefined ? null : Math.round(v));
        const farms = rows.map(r => ({
            farmId: r.farmId,
            farmName: r.farmName,
            totalAlarms: r.totalAlarms ?? 0,
            resolvedAlarms: r.resolvedAlarms ?? 0,
            openAlarms: r.openAlarms ?? 0,
            openBySeverity: {
                critical: r.openCritical ?? 0,
                warning: r.openWarning ?? 0,
                info: r.openInfo ?? 0,
            },
            closedAlarms: r.resolvedAlarms ?? 0,
            resolutionsRecorded: r.resolutionsRecorded ?? 0,
            pendingResolutions: r.pendingResolutions ?? 0,
            resolvedBySeverity: {
                critical: {
                    count: r.resolvedCritical ?? 0,
                    totalDurationSeconds: round(r.totalCriticalDurationSeconds) ?? 0,
                },
                warning: {
                    count: r.resolvedWarning ?? 0,
                    totalDurationSeconds: round(r.totalWarningDurationSeconds) ?? 0,
                },
            },
            catalogHelpfulCounts: r.catalogHelpfulCounts ?? {},
        }));

        return res.status(200).json(farms);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

// GET /api/alarms/stats/volume
// Farm-wise alarm volume time series for a farm-local window (startDateTime +
// endDateTime, `tz` header). Accepts the generic dashboard filters (see parseAlarmStatsFilters).
// Each farm gets a `series` with one entry per farm-local calendar date that
// had activity in the window:
//   { date, critical, warning, info, total, closed }
// critical/warning/info/total count alarms that OCCURRED that date (by severity);
// closed counts alarms of any severity that were RESOLVED that date.
export const getAlarmVolumeStats = async (req, res) => {
    try {
        const filters = await parseAlarmStatsFilters(req);

        const rows = await getIomAlarmVolumeByFarmAndDateFromDB(filters);

        const byFarm = new Map();
        for (const r of rows) {
            if (!byFarm.has(r.farmId)) {
                byFarm.set(r.farmId, { farmId: r.farmId, farmName: r.farmName, byDate: new Map() });
            }
            byFarm.get(r.farmId).byDate.set(r.date, {
                critical: r.critical ?? 0,
                warning: r.warning ?? 0,
                info: r.info ?? 0,
                total: r.total ?? 0,
                closed: r.closed ?? 0,
            });
        }

        const farms = [...byFarm.values()].map(f => ({
            farmId: f.farmId,
            farmName: f.farmName,
            series: [...f.byDate.entries()]
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([date, counts]) => ({ date, ...counts })),
        }));

        return res.status(200).json(farms);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

// GET /api/alarms/stats/subcategories
// Alarm counts grouped by (category, sub_category). Accepts the generic dashboard filters (see parseAlarmStatsFilters).
// Each group carries only `farms`: the alarm counts broken down per farm for that
// (category, sub_category) -- totalAlarms, activeAlarms (open), closedAlarms
// (resolved), uniqueDevices (distinct sensor_location_id) -- ordered by
// totalAlarms desc.
export const getAlarmSubCategoryStats = async (req, res) => {
    try {
        const filters = await parseAlarmStatsFilters(req);

        const farmRows = await getIomAlarmSubCategoryBreakdownByFarmFromDB(filters);

        // group the per-farm rows under their (category, sub_category)
        const groups = new Map();
        for (const fr of farmRows) {
            const key = JSON.stringify([fr.category ?? null, fr.subCategory ?? null]);
            if (!groups.has(key)) {
                groups.set(key, { category: fr.category, subCategory: fr.subCategory, farms: [] });
            }
            groups.get(key).farms.push({
                farmId: fr.farmId,
                farmName: fr.farmName,
                totalAlarms: fr.totalAlarms ?? 0,
                activeAlarms: fr.activeAlarms ?? 0,
                closedAlarms: fr.closedAlarms ?? 0,
                uniqueDevices: fr.uniqueDevices ?? 0,
            });
        }

        for (const g of groups.values()) {
            g.farms.sort((a, b) => b.totalAlarms - a.totalAlarms || String(a.farmName).localeCompare(String(b.farmName)));
        }

        return res.status(200).json([...groups.values()]);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

// GET /api/alarms/stats/subcategories/farms
// Farm-wise version of /stats/subcategories: alarm counts grouped by
// (farm, category, sub_category), nested one entry per farm. Accepts the generic dashboard filters (see parseAlarmStatsFilters).
export const getAlarmSubCategoryFarmStats = async (req, res) => {
    try {
        const filters = await parseAlarmStatsFilters(req);

        const rows = await getIomAlarmSubCategoryBreakdownByFarmFromDB(filters);

        const byFarm = new Map();
        for (const r of rows) {
            if (!byFarm.has(r.farmId)) {
                byFarm.set(r.farmId, { farmId: r.farmId, farmName: r.farmName, breakdown: [] });
            }
            byFarm.get(r.farmId).breakdown.push({
                category: r.category,
                subCategory: r.subCategory,
                totalAlarms: r.totalAlarms ?? 0,
                activeAlarms: r.activeAlarms ?? 0,
                closedAlarms: r.closedAlarms ?? 0,
            });
        }

        return res.status(200).json([...byFarm.values()]);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

// GET /api/alarms/stats/subcategories/devices
// Device-level (sensor_location) alarm counts for one category (required),
// optionally narrowed to a single subCategory. Accepts the generic dashboard filters (see parseAlarmStatsFilters).
// Each row: farmName, pondName, locationName, count (+ activeAlarms / closedAlarms).
// subCategory: omit the param for all sub_categories; pass an empty value to match
// alarms whose sub_category is null.
export const getAlarmSubCategoryDeviceStats = async (req, res) => {
    try {
        const { category, subCategory } = req.query;

        if (!category) {
            return res.status(400).json({ error: 'category is required' });
        }

        const filters = await parseAlarmStatsFilters(req);

        const rows = await getIomAlarmDeviceCountsByCategoryFromDB({
            ...filters,
            category,
            subCategory: 'subCategory' in req.query ? (subCategory || null) : undefined,
        });

        return res.status(200).json(rows.map(r => ({
            farmId: r.farmId,
            farmName: r.farmName,
            pondId: r.pondId,
            pondName: r.pondName,
            locationId: r.locationId,
            locationName: r.locationName,
            count: r.count ?? 0,
            activeAlarms: r.activeAlarms ?? 0,
            closedAlarms: r.closedAlarms ?? 0,
        })));
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

// GET /api/alarms/stats/devices
// One row per (category, device): alarm count + summed duration, with the
// device's farm / pond / location identity. Accepts the generic dashboard filters (see parseAlarmStatsFilters).
// totalDurationSeconds sums iom.monitoring_alarms.duration over the group; open
// alarms have no duration yet and contribute 0.
export const getAlarmDeviceCategoryStats = async (req, res) => {
    try {
        const filters = await parseAlarmStatsFilters(req);

        const rows = await getIomAlarmCountsByCategoryAndDeviceFromDB(filters);

        return res.status(200).json(rows.map(r => ({
            category: r.category,
            farmId: r.farmId,
            farmName: r.farmName,
            pondId: r.pondId,
            pondName: r.pondName,
            locationId: r.locationId,
            locationName: r.locationName,
            deviceId: r.deviceId,
            count: r.count ?? 0,
            activeAlarms: r.activeAlarms ?? 0,
            closedAlarms: r.closedAlarms ?? 0,
            totalDurationSeconds: Math.round(r.totalDurationSeconds ?? 0),
        })));
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

// GET /api/alarms/stats/devices/alarms
// Alarm-level drill-down for one device (sensor_location_id) over a farm-local
// occurrence window (startDateTime + endDateTime, `tz` header), optionally narrowed
// to a list of categories (comma-separated `categories`). Omitting `categories`
// returns alarms of every category in the window. One row per alarm: category,
// subCategory, severity, alarmOccurredAt, alarmResolvedAt, durationSeconds,
// isAlarmResolved. The generic dashboard filters (see parseAlarmStatsFilters)
// narrow the occurrences too.
export const getAlarmsByLocationAndCategories = async (req, res) => {
    try {
        const { locationId, categories, startDateTime, endDateTime } = req.query;
        const { tz = 'America/Guayaquil' } = req.headers;

        if (!locationId || !startDateTime || !endDateTime) {
            return res.status(400).json({ error: 'locationId, startDateTime and endDateTime are required' });
        }

        const categoryList = categories ? String(categories).split(',').map(c => c.trim()).filter(Boolean) : [];
        const startDateTimeUtc = toUtcFromZonedDateString(startDateTime, tz);
        const endDateTimeUtc = toUtcFromZonedDateString(endDateTime, tz);

        const { startDateTime: _start, endDateTime: _end, ...filters } = await parseAlarmStatsFilters(req);
        const rows = await getIomAlarmsByLocationCategoriesAndDateTimeRangeFromDB(locationId, categoryList, startDateTimeUtc, endDateTimeUtc, filters);

        return res.status(200).json(rows);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

// GET /api/alarms/stats/catalog-usage
// For every active alarm type, its catalog findings and solutions, each annotated
// with usedCount -- how many alarm resolutions referenced that finding / solution,
// counting only resolutions whose alarm matches the filters. Accepts the generic dashboard filters (see parseAlarmStatsFilters).
export const getAlarmCatalogUsageStats = async (req, res) => {
    try {
        const filters = await parseAlarmStatsFilters(req);

        const rows = await getIomAlarmCatalogUsageByTypeFromDB(filters);

        return res.status(200).json(rows.map(r => ({
            alarmTypeId: r.alarmTypeId,
            alarmName: r.alarmName,
            severity: r.severity,
            findings: r.findings ?? [],
            solutions: r.solutions ?? [],
        })));
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

export const getUnresolvedAlarms = async (req, res) => {
    try {
        const { farmId, date, sensorType = 'feeder' } = req.query;
        if (!farmId || !date) {
            return res.status(400).json({ error: 'farmId and date are required' });
        }
        const alarms = await getUnresolvedIomAlarmsByFarmAndDateFromDB(farmId, date, sensorType);
        return res.status(200).json(alarms);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

export const getAlarmsByDateRange = async (req, res) => {
    try {
        const { farmId, startDate, endDate, sensorType, excludeSeverity } = req.query;
        const { tz = 'America/Guayaquil' } = req.headers;
        if (!farmId || !startDate || !endDate) {
            return res.status(400).json({ error: 'farmId, startDate and endDate are required' });
        }
        const excludeSeverityList = excludeSeverity ? excludeSeverity.split(',').map(s => s.trim()).filter(Boolean) : [];
        const startDateUtc = toUtcFromZonedDateString(startDate, tz);
        const endDateUtc = toUtcFromZonedDateString(endDate, tz);
        const alarms = await getIomAlarmsByFarmAndDateRangeFromDB(farmId, startDateUtc, endDateUtc, sensorType, excludeSeverityList);
        return res.status(200).json(alarms);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

export const getAlarmsByDateTimeRange = async (req, res) => {
    try {
        const { startDateTime, endDateTime, userId } = req.query;
        const { tz = 'America/Guayaquil' } = req.headers;
        if (!startDateTime || !endDateTime) {
            return res.status(400).json({ error: 'startDateTime and endDateTime are required' });
        }
        const resolvedUserId = userId || req.user?.userId;
        const farmIds = resolvedUserId ? await getFarmIdsByUserIdFromDB(resolvedUserId) : [];
        const startDateTimeUtc = toUtcFromZonedDateString(startDateTime, tz);
        const endDateTimeUtc = toUtcFromZonedDateString(endDateTime, tz);
        // sensorType: single value or comma-separated list. Defaults to the same device
        // types as the Alarm Operations Dashboard (feeder + feedmon) so the table count
        // matches the dashboard's Total Alarms (starter alarms are not shown).
        const requestedSensorTypes = queryList(req.query.sensorType);
        const sensorTypes = requestedSensorTypes.length > 0 ? requestedSensorTypes : DEFAULT_DASHBOARD_SENSOR_TYPES;
        const alarms = await getIomAlarmsByDateTimeRangeFromDB(farmIds, startDateTimeUtc, endDateTimeUtc, sensorTypes);
        return res.status(200).json(alarms);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

export const getAlarmsList = async (req, res) => {
    try {
        const { start, end } = req.query;
        if (!start || !end) {
            return res.status(400).json({ error: 'start and end are required' });
        }
        const alarms = await getIomAlarmsByTimestampRangeFromDB(req.farmId, start, end);
        return res.status(200).json(alarms);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

export const getAlarmsByLocation = async (req, res) => {
    try {
        const { sensorLocationId, startDate, endDate } = req.query;
        const { tz = 'America/Guayaquil' } = req.headers;
        if (!sensorLocationId || !startDate || !endDate) {
            return res.status(400).json({ error: 'sensorLocationId, startDate and endDate are required' });
        }
        const startDateUtc = toUtcFromZonedDateString(startDate, tz);
        const endDateUtc = toUtcFromZonedDateString(endDate, tz);
        const alarms = await getIomAlarmsByLocationAndDateRangeFromDB(sensorLocationId, startDateUtc, endDateUtc);
        return res.status(200).json(alarms);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

export const getAlarmTypesBySensorType = async (req, res) => {
    try {
        const { sensor_type } = req.query;
        const result = await getIomAlarmTypesBySensorTypeFromDB(sensor_type || null);
        return res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};
// sensor_type accepts a single value or a comma-separated list (e.g. ?sensor_type=hydrophone,feeder).
export const getAlarmTypesList = async (req, res) => {
    try {
        const { sensor_type } = req.query;
        const sensorTypeList = sensor_type
            ? String(sensor_type).split(',').map(s => s.trim()).filter(Boolean)
            : null;
        const rows = await getIomAlarmTypesListBySensorTypeFromDB(sensorTypeList);
        return res.status(200).json(rows);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

export const getAlarmDetail = async (req, res) => {
    try {
        const { alarmId } = req.params;
        const alarm = await getAlarmDetailByIdFromDB(alarmId);
        if (!alarm) {
            return res.status(404).json({ error: 'Alarm not found' });
        }
        return res.status(200).json(alarm);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

// The raw iot.feeder_readings packet that produced a feeder alarm, matched on the alarm's
// sensor_location_id + alarm_occurred_at (as epoch_date). Not every alarm maps to a specific
// frame (e.g. OFFLINE alarms are derived from iot.feeder_sessions, not a live packet), so a
// miss is reported as found:false rather than a 404.
export const getAlarmFeederReadingPacket = async (req, res) => {
    try {
        const { alarmId } = req.params;
        const alarm = await getAlarmByIdFromDB(alarmId);
        if (!alarm) {
            return res.status(404).json({ error: 'Alarm not found' });
        }
        if (alarm.sensorType !== SENSOR_TYPE.FEEDER) {
            return res.status(400).json({ error: 'Alarm is not a feeder alarm' });
        }
        const reading = await getFeederReadingByLocationAndEpochDateFromDB(alarm.sensorLocationId, alarm.alarmOccurredAt);
        return res.status(200).json({
            alarmId: alarm.id,
            locationId: alarm.sensorLocationId,
            epochDate: alarm.alarmOccurredAt,
            found: !!reading,
            reading: reading || null
        });
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

// Same as getAlarmFeederReadingPacket above, but matched on alarm_resolved_at instead of
// alarm_occurred_at -- the packet that was live at the moment the alarm cleared. found:false
// (not a 404/400) both when the alarm has no resolution yet and when no packet matches.
export const getAlarmResolvedFeederReadingPacket = async (req, res) => {
    try {
        const { alarmId } = req.params;
        const alarm = await getAlarmByIdFromDB(alarmId);
        if (!alarm) {
            return res.status(404).json({ error: 'Alarm not found' });
        }
        if (alarm.sensorType !== SENSOR_TYPE.FEEDER) {
            return res.status(400).json({ error: 'Alarm is not a feeder alarm' });
        }
        if (!alarm.resolvedAt) {
            return res.status(200).json({
                alarmId: alarm.id,
                locationId: alarm.sensorLocationId,
                epochDate: null,
                found: false,
                reading: null
            });
        }
        const reading = await getFeederReadingByLocationAndEpochDateFromDB(alarm.sensorLocationId, alarm.resolvedAt);
        return res.status(200).json({
            alarmId: alarm.id,
            locationId: alarm.sensorLocationId,
            epochDate: alarm.resolvedAt,
            found: !!reading,
            reading: reading || null
        });
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

// The raw iot-hydrophone-to-feeder-updates ELK packet that produced a hydrophone alarm,
// matched on the alarm's sensor_location_id + alarm_occurred_at (as epoch_date). Not every
// alarm maps to a specific frame, so a miss is reported as found:false rather than a 404.
export const getAlarmHydrophoneReadingPacket = async (req, res) => {
    try {
        const { alarmId } = req.params;
        const alarm = await getAlarmByIdFromDB(alarmId);
        if (!alarm) {
            return res.status(404).json({ error: 'Alarm not found' });
        }
        if (alarm.sensorType !== SENSOR_TYPE.FEEDMON) {
            return res.status(400).json({ error: 'Alarm is not a feedmon alarm' });
        }
        const reading = await getHydrophoneToFeederUpdatePacketByLocationAndEpochDateFromELK(alarm.sensorLocationId, alarm.alarmOccurredAt);
        return res.status(200).json({
            alarmId: alarm.id,
            locationId: alarm.sensorLocationId,
            epochDate: alarm.alarmOccurredAt,
            found: !!reading,
            reading: reading || null
        });
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

// Same as getAlarmHydrophoneReadingPacket above, but matched on alarm_resolved_at instead of
// alarm_occurred_at -- the packet that was live at the moment the alarm cleared. found:false
// (not a 404/400) both when the alarm has no resolution yet and when no packet matches.
export const getAlarmResolvedHydrophoneReadingPacket = async (req, res) => {
    try {
        const { alarmId } = req.params;
        const alarm = await getAlarmByIdFromDB(alarmId);
        if (!alarm) {
            return res.status(404).json({ error: 'Alarm not found' });
        }
        if (alarm.sensorType !== SENSOR_TYPE.FEEDMON) {
            return res.status(400).json({ error: 'Alarm is not a feedmon alarm' });
        }
        if (!alarm.resolvedAt) {
            return res.status(200).json({
                alarmId: alarm.id,
                locationId: alarm.sensorLocationId,
                epochDate: null,
                found: false,
                reading: null
            });
        }
        const reading = await getHydrophoneToFeederUpdatePacketByLocationAndEpochDateFromELK(alarm.sensorLocationId, alarm.resolvedAt);
        return res.status(200).json({
            alarmId: alarm.id,
            locationId: alarm.sensorLocationId,
            epochDate: alarm.resolvedAt,
            found: !!reading,
            reading: reading || null
        });
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

export const resolveAlarm = async (req, res) => {
    try {
        const { alarmId } = req.params;
        const { catalogHelpful, closedVia, notes, resolvedBy, findings, solutions, attachments } = req.body;
        if (!resolvedBy) {
            return res.status(400).json({ error: 'resolvedBy is required' });
        }
        const resolutionId = await upsertAlarmResolutionInDB(alarmId, { catalogHelpful, closedVia, notes, resolvedBy, findings, solutions, attachments });
        const alarm = await getAlarmByIdFromDB(alarmId);
        if (alarm && alarm.severity !== 'info') {
            io.emit('alarms', alarm);
        }
        return res.status(200).json({ success: true, resolutionId });
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

export const bulkResolveAlarms = async (req, res) => {
    try {
        const { alarmIds, catalogHelpful, closedVia, notes, resolvedBy, findings, solutions, attachments } = req.body;
        if (!Array.isArray(alarmIds) || alarmIds.length === 0) {
            return res.status(400).json({ error: 'alarmIds must be a non-empty array' });
        }
        if (!resolvedBy) {
            return res.status(400).json({ error: 'resolvedBy is required' });
        }
        const resolutionIdsByAlarmId = await bulkUpsertAlarmResolutionsInDB(alarmIds, { catalogHelpful, closedVia, notes, resolvedBy, findings, solutions, attachments });

        const alarms = await Promise.all(alarmIds.map(alarmId => getAlarmByIdFromDB(alarmId)));
        for (const alarm of alarms) {
            if (alarm && alarm.severity !== 'info') {
                io.emit('alarms', alarm);
            }
        }

        return res.status(200).json({ success: true, resolutionIdsByAlarmId });
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

export const getAlarmTypeById = async (req, res) => {
    try {
        const { alarmTypeId } = req.params;
        const result = await getIomAlarmTypeByIdFromDB(alarmTypeId);
        if (!result) {
            return res.status(404).json({ error: 'No data found' });
        }
        return res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

export const getFindingsAndSolutionsByAlarmTypeId = async (req, res) => {
    try {
        const { alarmTypeId } = req.params;
        const result = await getFindingsAndSolutionsByAlarmTypeIdFromDB(alarmTypeId);
        return res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

export const upsertFindingsAndSolutionsForAlarmTypeId = async (req, res) => {
    try {
        const { alarmTypeId } = req.params;
        const { findings, solutions } = req.body;
        if (!Array.isArray(findings) || !Array.isArray(solutions)) {
            return res.status(400).json({ error: 'findings and solutions must be arrays' });
        }
        const result = await upsertFindingsAndSolutionsForAlarmTypeIdInDB(alarmTypeId, { findings, solutions });
        return res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

export const getAlarmTypeByCodeAndSensorType = async (req, res) => {
    try {
        const { alarmCode } = req.params;
        const { sensor_type } = req.query;
        if (!sensor_type) {
            return res.status(400).json({ error: 'sensor_type is required' });
        }
        const result = await getIomAlarmTypeByCodeAndSensorTypeFromDB(alarmCode, sensor_type);
        if (!result) {
            return res.status(404).json({ error: 'No data found' });
        }
        return res.status(200).json(result);
    } catch (error) {
        logger.error(error.message);
        return res.status(500).json({ error: 'Internal server error' });
    }
};
