import express from 'express';
import { logger } from '../interfaces/logger.js';
import {
    getAlertsFromDB,
    getMonitoringAlertsFromDB,
    getWhatsAppAlertsFromDB,
    closeMonitoringAlertInDB,
    updateMonitoringAlertResolutionInDB,
    createManualMonitoringAlertInDB,
    getDashboardKpisFromDB,
    getDashboardVolumeFromDB,
    getDashboardTopSubCategoriesFromDB,
    getDashboardHeatmapFromDB,
    getDashboardMttrTrendFromDB,
    getDashboardSubtypeByPondFromDB,
    getDashboardByDeviceTypeFromDB,
    getDashboardByCategoryFromDB,
    getDashboardFarmsHealthFromDB,
    getDashboardTopDevicesFromDB,
    getAllFarmIdsWithAlertsFromDB,
    getLatestMonitoringFaultsBySensorLocationFromDB,
    getMonitoringFaultsSummaryBySubCategoryFromDB,
} from '../interfaces/db/alerts.js';
import { getFarmsWithPondsFromNeo4j } from '../interfaces/db/user-farms.js';
import { format } from 'date-fns';
import { pool } from '../interfaces/db/db_context.js';
import { doWhatsAppAlert, doWhatsAppAlertv2 } from '../workers/cron/do-whats-app-alert.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';
import { getFarmIdsByUserIdFromDB } from '../interfaces/db/user-farms.js';
const { Router } = express;
export const alertsApiRouter = Router();

const getAlerts = (async (request, response) => {
    try {
        let { date, farmId } = request.query;
        const { tz } = request.headers;
        if (!date || !farmId) {
            return response.status(400).send('date,farmId cant be empty')
        }
        date = tz ? convertTZ(new Date(date), tz) : new Date(date);
        let dateStr = format(date, "yyyy-MM-dd");

        const result = await getAlertsFromDB(dateStr, farmId);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(400).send("Internal server error");
    }
});

const getMonitoringAlerts = (async (request, response) => {
    try {
        let { startEpoch, endEpoch, farmId, userId } = request.query;
        const { tz } = request.headers;

        if (!startEpoch || !endEpoch) {
            return response.status(400).send('startEpoch and endEpoch are required');
        }

        // Convert epoch timestamps to ISO date strings
        const startDate = new Date(parseInt(startEpoch) * 1000).toISOString();
        const endDate = new Date(parseInt(endEpoch) * 1000).toISOString();

        // Parse farmIds if provided
        let farmIds = [];
        
        // If userId is provided, fetch farm IDs from Neo4j
        if (userId) {
            try {
                farmIds = await getFarmIdsByUserIdFromDB(userId);
                logger.info(`Fetched ${farmIds.length} farm IDs for userId: ${userId}`);
            } catch (error) {
                logger.error(`Error fetching farm IDs for userId ${userId}: ${error.message}`);
                return response.status(500).send('Error fetching user farms');
            }
        } else if (farmId) {
            // Otherwise use farmId from query parameter (comma-separated)
            farmIds = farmId.split(',').map(id => id.trim()).filter(Boolean);
        }

        const result = await getMonitoringAlertsFromDB(startDate, endDate, farmIds);

        // // Calculate category counts
        // const categoryCounts = {};
        // result.forEach(alert => {
        //     const category = alert.category || 'Unknown';
        //     if (!categoryCounts[category]) {
        //         categoryCounts[category] = 0;
        //     }
        //     categoryCounts[category]++;
        // });

        // // Calculate subcategory counts
        // const subCategoryCounts = {};
        // result.forEach(alert => {
        //     const subCategory = alert.subCategory || 'Unknown';
        //     if (!subCategoryCounts[subCategory]) {
        //         subCategoryCounts[subCategory] = 0;
        //     }
        //     subCategoryCounts[subCategory]++;
        // });

        // const farmAlertCountsMap = {};
        // const farmIdToNameMap = {};
        // let openCount = 0;
        // let closeCount = 0;
        // const sensorTypeCounts = { feeder: 0, hydrophone: 0, aerator: 0 };
        
        // result.forEach(alert => {
        //     const farmIdValue = alert.farmId;
        //     if (farmIdValue !== undefined && farmIdValue !== null && String(farmIdValue).trim() !== '') {
        //         farmAlertCountsMap[farmIdValue] = (farmAlertCountsMap[farmIdValue] || 0) + 1;

        //         if (farmIdToNameMap[farmIdValue] === undefined || farmIdToNameMap[farmIdValue] === null || String(farmIdToNameMap[farmIdValue]).trim() === '') {
        //             const farmNameValue = alert.farmName;
        //             if (farmNameValue !== undefined && farmNameValue !== null && String(farmNameValue).trim() !== '') {
        //                 farmIdToNameMap[farmIdValue] = farmNameValue;
        //             }
        //         }
        //     }

        //     if (alert.isResolved) {
        //         closeCount++;
        //     } else {
        //         openCount++;
        //     }

        //     const sensorType = alert.sensorType?.toLowerCase();
        //     if (sensorType === 'feeder') {
        //         sensorTypeCounts.feeder++;
        //     } else if (sensorType === 'hydrophone') {
        //         sensorTypeCounts.hydrophone++;
        //     } else if (sensorType === 'aerator') {
        //         sensorTypeCounts.aerator++;
        //     }
        // });

        // const farmAlertCounts = Object.keys(farmAlertCountsMap).map(farmId => ({
        //     farmId,
        //     farmName: farmIdToNameMap[farmId] || null,
        //     alertCounts: farmAlertCountsMap[farmId]
        // }));

        // const farmStatusCounts = [{ open: openCount, close: closeCount }];

        const responseData = {
            totalCount: result.length,
            // farmAlertCounts,
            // farmStatusCounts,
            // sensorTypeCounts,
            // categoryCount: Object.keys(categoryCounts).length,
            // categoryCounts: categoryCounts,
            // subCategoryCount: Object.keys(subCategoryCounts).length,
            // subCategoryCounts: subCategoryCounts,
            alerts: result
        };

        response.status(200).send(responseData);
    } catch (error) {
        logger.error(error.message);
        response.status(400).send("Internal server error");
    }
});

const getLatestMonitoringFaultsBySensorLocation = async (request, response) => {
    try {
        const { sensorLocationId, limit } = request.query;
        if (!sensorLocationId) {
            return response.status(400).json({
                success: false,
                message: 'sensorLocationId is required'
            });
        }

        const parsedLimit = limit ? parseInt(limit, 10) : 10;
        const faults = await getLatestMonitoringFaultsBySensorLocationFromDB(
            sensorLocationId,
            Number.isNaN(parsedLimit) ? 10 : parsedLimit
        );

        response.status(200).json({
            success: true,
            totalCount: faults.length,
            faults
        });
    } catch (error) {
        logger.error('Error fetching latest monitoring faults: ' + error.message);
        response.status(500).json({
            success: false,
            message: 'Failed to fetch latest monitoring faults',
            error: error.message
        });
    }
};

const getMonitoringFaultsSummaryBySubCategory = async (request, response) => {
    try {
        const { sensorLocationId } = request.query;
        const data = await getMonitoringFaultsSummaryBySubCategoryFromDB(sensorLocationId || null);

        response.status(200).json({
            success: true,
            lastNDays: 7,
            subCategoryCounts: data.summary.reduce((acc, item) => {
                acc[item.subCategory] = item.count;
                return acc;
            }, {}),
            summary: data.summary
        });
    } catch (error) {
        logger.error('Error fetching monitoring faults summary: ' + error.message);
        response.status(500).json({
            success: false,
            message: 'Failed to fetch monitoring faults summary',
            error: error.message
        });
    }
};

// Create manual monitoring alert
const createManualMonitoringAlert = async (request, response) => {
    try {
        const alertData = request.body;
        // All fields except resolutionReason must be present
        const requiredFields = [
            'deviceId',
            'sensorType',
            'sensorLocationId',
            'sensorLocation',
            'farmId',
            'farmName',
            'pondId',
            'pondName',
            'faultGroup',
            'faultCause',
            'faultOccurredAt',
            'category',
            'subCategory'
        ];
        const missingFields = requiredFields.filter(f => !alertData[f]);
        if (missingFields.length > 0) {
            return response.status(400).json({
                success: false,
                message: 'Missing required fields are ' + missingFields.join(', '),
            });
        }
        const createdAlert = await createManualMonitoringAlertInDB(alertData);
        response.status(200).json({
            success: true,
            data: createdAlert,
            message: 'Manual monitoring alert created successfully.'
        });
    } catch (error) {
        logger.error('Error creating manual monitoring alert: ' + error.message);
        response.status(500).json({
            success: false,
            message: 'Failed to create manual monitoring alert',
            error: error.message
        });
    }
};

const getWhatsAppAlerts = (async (request, response) => {
    try {
        let { category, startDate, endDate, farmId } = request.query;
        if (!category || !startDate || !endDate || !farmId) {
            return response.status(400).send('category,startDate,endDate and farmId cant be empty')
        }
        const { tz = "Asia/Kolkata" } = request.headers;
        const result = await getWhatsAppAlertsFromDB(tz, category, startDate, endDate, farmId);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(400).send("Internal server error");
    }
});

// Close monitoring alert
const closeMonitoringAlert = async (request, response) => {
    try {
        const { alertId, remarks, resolutionReason, faultResolvedAt } = request.body;

        if (!alertId || !resolutionReason) {
            return response.status(400).json({
                success: false,
                message: 'alertId and resolutionReason are required fields'
            });
        }

        // Convert faultResolvedAt to ISO string if provided (accepts both epoch and ISO string)
        let resolvedAt = null;
        if (faultResolvedAt) {
            try {
                // If it's a number (epoch), convert from seconds to milliseconds
                const date = typeof faultResolvedAt === 'number'
                    ? new Date(faultResolvedAt * 1000)
                    : new Date(faultResolvedAt);

                if (isNaN(date.getTime())) {
                    return response.status(400).json({
                        success: false,
                        message: 'Invalid date format for faultResolvedAt. Use epoch (seconds) or ISO 8601 format.'
                    });
                }
                resolvedAt = date.toISOString();
            } catch (error) {
                return response.status(400).json({
                    success: false,
                    message: 'Failed to parse faultResolvedAt: ' + error.message
                });
            }
        }

        const updatedAlert = await closeMonitoringAlertInDB(alertId, resolutionReason, remarks, resolvedAt);

        if (!updatedAlert) {
            return response.status(404).json({
                success: false,
                message: 'Alert not found or already closed'
            });
        }

        response.json({
            success: true,
            data: updatedAlert,
            message: 'Alert closed successfully'
        });
    } catch (error) {
        console.error('Error closing monitoring alert:', error);
        response.status(500).json({
            success: false,
            message: 'Failed to close monitoring alert',
            error: error.message
        });
    }
};
const generateDoReport = async (request, response) => {
    try {
        const { tz, date, amorpm, farmId } = request.body;

        if (!tz || !date || !amorpm || !farmId) {
            return response.status(400).json({
                success: false,
                message: 'tz, date, amorpm and farmId are required fields'
            });
        }

        const alertData = await doWhatsAppAlert({ timezone: tz, date: new Date(date), AMOrPM: amorpm, farmId: farmId, isCron: false })

        response.json({
            success: true,
            data: alertData,
            message: 'generated do report successfully'
        });
    } catch (error) {
        console.error('Error closing monitoring alert:', error);
        response.status(500).json({
            success: false,
            message: 'Failed to generate do report',
            error: error.message
        });
    }
};


const generateDoReportv2 = async (request, response) => {
    try {
        const { tz, date, amorpm, farmId } = request.body;

        if (!tz || !date || !amorpm || !farmId) {
            return response.status(400).json({
                success: false,
                message: 'tz, date, amorpm and farmId are required fields'
            });
        }

        const alertData = await doWhatsAppAlertv2({ timezone: tz, date: new Date(date), AMOrPM: amorpm, farmId: farmId, isCron: false })

        response.json({
            success: true,
            data: alertData,
            message: 'generated do report successfully'
        });
    } catch (error) {
        console.error('Error closing monitoring alert:', error);
        response.status(500).json({
            success: false,
            message: 'Failed to generate do report',
            error: error.message
        });
    }
};
// Update monitoring alert
const updateMonitoringAlertResolution = async (request, response) => {
    try {
        const { alertId, resolutionReason } = request.body;

        if (!alertId || !resolutionReason) {
            return response.status(400).json({
                success: false,
                message: 'alertId and resolutionReason are required fields'
            });
        }

        const updatedAlert = await updateMonitoringAlertResolutionInDB(alertId, resolutionReason);

        if (!updatedAlert) {
            return response.status(404).json({
                success: false,
                message: 'Alert not found or already closed'
            });
        }

        response.status(200).json({
            success: true,
            data: updatedAlert,
            message: 'Alert updated successfully'
        });
    } catch (error) {
        console.error('Error updating monitoring alert:', error);
        response.status(500).json({
            success: false,
            message: 'Failed to update monitoring alert',
            error: error.message
        });
    }
};


const getDeviceDailyStatus = async (request, response) => {
    try {
        const { fromDate, toDate, pondIds, zoneIds, deviceIds } = request.query;

        // Validate required parameters
        if (!fromDate || !toDate) {
            return response.status(400).json({
                success: false,
                message: 'fromDate and toDate are required parameters'
            });
        }

        // Parse dates - extract just the date part (YYYY-MM-DD) to avoid timezone issues
        let startDate, endDate;
        try {
            if (isNaN(fromDate)) {
                // If it's already a date string (YYYY-MM-DD), use it directly
                startDate = fromDate.split('T')[0];
            } else {
                // If it's an epoch, convert to date string
                startDate = new Date(parseInt(fromDate) * 1000).toISOString().split('T')[0];
            }

            if (isNaN(toDate)) {
                endDate = toDate.split('T')[0];
            } else {
                endDate = new Date(parseInt(toDate) * 1000).toISOString().split('T')[0];
            }
        } catch (error) {
            return response.status(400).json({
                success: false,
                message: 'Invalid date format. Use YYYY-MM-DD or epoch timestamp'
            });
        }

        // Build WHERE clause for filters
        const conditions = [];
        const params = [];
        let paramIndex = 1;

        if (pondIds) {
            const pondIdArray = pondIds.split(',').map(id => id.trim()).filter(Boolean);
            if (pondIdArray.length > 0) {
                conditions.push(`dul.pond_id = ANY($${paramIndex})`);
                params.push(pondIdArray);
                paramIndex++;
            }
        }

        if (zoneIds) {
            const zoneIdArray = zoneIds.split(',').map(id => id.trim()).filter(Boolean);
            if (zoneIdArray.length > 0) {
                conditions.push(`dul.zone_id = ANY($${paramIndex})`);
                params.push(zoneIdArray);
                paramIndex++;
            }
        }

        if (deviceIds) {
            const deviceIdArray = deviceIds.split(',').map(id => id.trim()).filter(Boolean);
            if (deviceIdArray.length > 0) {
                conditions.push(`dul.device_id = ANY($${paramIndex})`);
                params.push(deviceIdArray);
                paramIndex++;
            }
        }

        const whereClause = conditions.length > 0 ? 'AND ' + conditions.join(' AND ') : '';

        // Query to get daily status for each device
        const query = `
            WITH date_series AS (
                SELECT generate_series(
                    $${paramIndex}::date,
                    $${paramIndex + 1}::date,
                    '1 day'::interval
                )::date AS day
            ),
            device_list AS (
                SELECT DISTINCT
                    device_id,
                    device_type,
                    location_id,
                    location_name,
                    zone_id,
                    pond_id,
                    pond_name,
                    farm_id,
                    farm_name
                FROM dc.device_uptime_log dul
                WHERE 1=1 ${whereClause}
            ),
            daily_status AS (
                SELECT 
                    dl.device_id,
                    dl.device_type,
                    dl.location_id,
                    dl.location_name,
                    dl.zone_id,
                    dl.pond_id,
                    dl.pond_name,
                    dl.farm_id,
                    dl.farm_name,
                    ds.day,
                    CASE 
                        WHEN EXISTS (
                            SELECT 1 FROM dc.device_uptime_log dul2
                            WHERE dul2.device_id = dl.device_id
                                AND (
                                    (DATE(dul2.online_from) <= ds.day AND (dul2.online_to IS NULL OR DATE(dul2.online_to) >= ds.day))
                                    OR (DATE(dul2.online_from) = ds.day)
                                    OR (DATE(dul2.online_to) = ds.day)
                                )
                        ) THEN true
                        ELSE false
                    END as was_online,
                    (
                        SELECT SUM(
                            EXTRACT(EPOCH FROM (
                                LEAST(dul2.online_to, (ds.day + interval '1 day')::timestamp) - 
                                GREATEST(dul2.online_from, ds.day::timestamp)
                            ))
                        )
                        FROM dc.device_uptime_log dul2
                        WHERE dul2.device_id = dl.device_id
                            AND dul2.online_from < (ds.day + interval '1 day')::timestamp
                            AND (dul2.online_to IS NULL OR dul2.online_to > ds.day::timestamp)
                            AND (
                                (DATE(dul2.online_from) <= ds.day AND (dul2.online_to IS NULL OR DATE(dul2.online_to) >= ds.day))
                                OR (DATE(dul2.online_from) = ds.day)
                                OR (DATE(dul2.online_to) = ds.day)
                            )
                    ) as uptime_seconds
                FROM device_list dl
                CROSS JOIN date_series ds
            )
            SELECT 
                device_id,
                device_type,
                location_id,
                location_name,
                zone_id,
                pond_id,
                pond_name,
                farm_id,
                farm_name,
                TO_CHAR(day, 'YYYY-MM-DD') as day,
                was_online,
                COALESCE(uptime_seconds, 0) as uptime_seconds,
                ROUND(COALESCE(uptime_seconds, 0) / 3600.0, 2) as uptime_hours
            FROM daily_status
            ORDER BY device_id, day;
        `;

        params.push(startDate, endDate);
        const result = await pool.query(query, params);

        // Group by device
        const deviceDailyStatus = {};
        result.rows.forEach(row => {
            if (!deviceDailyStatus[row.device_id]) {
                deviceDailyStatus[row.device_id] = {
                    deviceId: row.device_id,
                    deviceType: row.device_type,
                    locationId: row.location_id,
                    locationName: row.location_name,
                    zoneId: row.zone_id,
                    pondId: row.pond_id,
                    pondName: row.pond_name,
                    farmId: row.farm_id,
                    farmName: row.farm_name,
                    dailyStatus: []
                };
            }

            deviceDailyStatus[row.device_id].dailyStatus.push({
                date: (typeof row.day === 'string' ? row.day : row.day.toISOString().split('T')[0]) + 'T00:00:00.000Z',
                wasOnline: row.was_online,
                uptimeSeconds: parseInt(row.uptime_seconds) || 0,
                uptimeHours: parseFloat(row.uptime_hours) || 0
            });
        });

        // Calculate summary statistics
        const devices = Object.values(deviceDailyStatus);
        const totalDays = devices.length > 0 ? devices[0].dailyStatus.length : 0;

        // Calculate active devices per day
        const dailyActiveCount = [];
        if (totalDays > 0 && devices.length > 0) {
            for (let i = 0; i < totalDays; i++) {
                const date = devices[0].dailyStatus[i].date;
                const activeCount = devices.filter(device => device.dailyStatus[i].wasOnline).length;
                const totalDevices = devices.length;

                dailyActiveCount.push({
                    date: date,
                    activeDevices: activeCount,
                    totalDevices: totalDevices,
                    offlineDevices: totalDevices - activeCount,
                    activePercentage: ((activeCount / totalDevices) * 100).toFixed(2)
                });
            }
        }

        const summary = {
            totalDevices: devices.length,
            totalDays: totalDays,
            dateRange: {
                from: startDate + 'T00:00:00.000Z',
                to: endDate + 'T00:00:00.000Z'
            },
            overallStats: {
                totalOnlineDays: result.rows.filter(r => r.was_online).length,
                totalOfflineDays: result.rows.filter(r => !r.was_online).length,
                averageUptimePercentage: totalDays > 0
                    ? ((result.rows.filter(r => r.was_online).length / result.rows.length) * 100).toFixed(2)
                    : 0
            },
            dailyActiveCount: dailyActiveCount
        };

        response.status(200).json({
            success: true,
            data: {
                summary,
                devices: devices
            }
        });

    } catch (error) {
        logger.error('Error in getDeviceDailyStatus: ' + error.message);
        response.status(500).json({
            success: false,
            message: 'Failed to retrieve daily device status',
            error: error.message
        });
    }
};


/* ============================================================
 * Alarm Operations Dashboard handlers
 * ============================================================
 */
const getDashboardMttrTrend = async (request, response) => {
    try {
        const body = request.body || {};
        const { endEpoch, farmIds: rawFarmIds, pondIds: rawPondIds, userId } = body;

        const endMs = endEpoch ? parseInt(endEpoch) * 1000 : Date.now();
        const endDate   = new Date(endMs).toISOString();
        const startDate = new Date(endMs - 7 * 86400 * 1000).toISOString();

        let farmIds = Array.isArray(rawFarmIds) ? rawFarmIds.filter(Boolean) : [];
        if (farmIds.length === 0 && userId) {
            try {
                farmIds = await getFarmIdsByUserIdFromDB(userId);
            } catch (error) {
                logger.error(`Error fetching farm IDs for userId ${userId}: ${error.message}`);
                return response.status(500).send('Error fetching user farms');
            }
        }
        const pondIds = Array.isArray(rawPondIds) ? rawPondIds.filter(Boolean) : [];

        const data = await getDashboardMttrTrendFromDB(startDate, endDate, farmIds, pondIds);
        response.status(200).json(data);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send('Internal server error');
    }
};
const getDashboardFarmsWithActivePonds = async (_request, response) => {
    try {
        const [allFarms, alertFarmIds] = await Promise.all([
            getFarmsWithPondsFromNeo4j(),
            getAllFarmIdsWithAlertsFromDB(),
        ]);

        const farms = allFarms
            .filter(f => alertFarmIds.has(f.farmId))
            .map(f => ({
                farmId:    f.farmId,
                farmName:  f.farmName,
                pondCount: f.ponds.length,
                ponds:     f.ponds,
            }));

        response.status(200).json({ farms });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send('Internal server error');
    }
};
const parseDashboardFilters = async (request, { defaultLastNDays = null } = {}) => {
    const body = request.body || {};
    const { startEpoch, endEpoch, farmIds: rawFarmIds, pondIds: rawPondIds, userId } = body;

    let startDate, endDate;
    if (startEpoch && endEpoch) {
        startDate = new Date(parseInt(startEpoch) * 1000).toISOString();
        endDate   = new Date(parseInt(endEpoch)   * 1000).toISOString();
    } else if (defaultLastNDays) {
        const now = new Date();
        endDate   = now.toISOString();
        startDate = new Date(now.getTime() - defaultLastNDays * 86400 * 1000).toISOString();
    } else {
        return { error: 'startEpoch and endEpoch are required' };
    }

    let farmIds = Array.isArray(rawFarmIds) ? rawFarmIds.filter(Boolean) : [];
    if (farmIds.length === 0 && userId) {
        try {
            farmIds = await getFarmIdsByUserIdFromDB(userId);
            logger.info(`Fetched ${farmIds.length} farm IDs for userId: ${userId}`);
        } catch (error) {
            logger.error(`Error fetching farm IDs for userId ${userId}: ${error.message}`);
            return { error: 'Error fetching user farms', status: 500 };
        }
    }

    const pondIds = Array.isArray(rawPondIds) ? rawPondIds.filter(Boolean) : [];

    return { startDate, endDate, farmIds, pondIds };
};

const dashboardHandler = (dbFn, { useFilters = true, defaultLastNDays = null } = {}) => async (request, response) => {
    try {
        if (!useFilters) {
            const data = await dbFn();
            return response.status(200).json(data);
        }
        const filters = await parseDashboardFilters(request, { defaultLastNDays });
        if (filters.error) {
            return response.status(filters.status || 400).send(filters.error);
        }
        const rawLimit = request.body ? request.body.limit : undefined;
        const limit = rawLimit !== undefined ? parseInt(rawLimit, 10) : undefined;
        const args = [filters.startDate, filters.endDate, filters.farmIds, filters.pondIds];
        if (limit !== undefined && !Number.isNaN(limit)) args.push(limit);
        const data = await dbFn(...args);
        response.status(200).json(data);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send('Internal server error');
    }
};

const getDashboardKpis = dashboardHandler(getDashboardKpisFromDB);
const getDashboardVolume = dashboardHandler(getDashboardVolumeFromDB, { useFilters: false });
const getDashboardTopSubCategories = dashboardHandler(getDashboardTopSubCategoriesFromDB);
const getDashboardHeatmap = dashboardHandler(getDashboardHeatmapFromDB, { useFilters: false });

const getDashboardSubtypeByPond = dashboardHandler(getDashboardSubtypeByPondFromDB);
const getDashboardByDeviceType = dashboardHandler(getDashboardByDeviceTypeFromDB);
const getDashboardByCategory = dashboardHandler(getDashboardByCategoryFromDB);
const getDashboardFarmsHealth = dashboardHandler(getDashboardFarmsHealthFromDB);
const getDashboardTopDevices = async (request, response) => {
    try {
        const filters = await parseDashboardFilters(request);
        if (filters.error) {
            return response.status(filters.status || 400).send(filters.error);
        }
        const rawLimit = request.body ? request.body.limit : undefined;
        const limit = rawLimit !== undefined ? parseInt(rawLimit, 10) : undefined;

        // alertType is a multiselect filter. Accept array or single value; 'All' => no filter.
        const rawAlertType = request.body ? request.body.alertType : undefined;
        const alertTypes = (Array.isArray(rawAlertType) ? rawAlertType : (rawAlertType ? [rawAlertType] : []))
            .filter(t => t && t !== 'All');

        const data = await getDashboardTopDevicesFromDB(
            filters.startDate,
            filters.endDate,
            filters.farmIds,
            filters.pondIds,
            (limit !== undefined && !Number.isNaN(limit)) ? limit : undefined,
            alertTypes
        );
        response.status(200).json(data);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send('Internal server error');
    }
};

alertsApiRouter.get('/getAlerts', getAlerts);
alertsApiRouter.get('/getMonitoringAlerts', getMonitoringAlerts);
alertsApiRouter.get('/latest-faults', getLatestMonitoringFaultsBySensorLocation);
alertsApiRouter.get('/fault-summary', getMonitoringFaultsSummaryBySubCategory);

alertsApiRouter.post('/dashboard/kpis', getDashboardKpis);
alertsApiRouter.get ('/dashboard/volume', getDashboardVolume);
alertsApiRouter.post('/dashboard/top-sub-categories', getDashboardTopSubCategories);
alertsApiRouter.get ('/dashboard/heatmap', getDashboardHeatmap);
alertsApiRouter.post('/dashboard/mttr-trend', getDashboardMttrTrend);
alertsApiRouter.post('/dashboard/subtype-by-pond', getDashboardSubtypeByPond);
alertsApiRouter.post('/dashboard/by-device-type', getDashboardByDeviceType);
alertsApiRouter.post('/dashboard/by-category', getDashboardByCategory);
alertsApiRouter.post('/dashboard/farms-health', getDashboardFarmsHealth);
alertsApiRouter.post('/dashboard/top-devices', getDashboardTopDevices);
alertsApiRouter.get('/dashboard/farms-with-active-ponds', getDashboardFarmsWithActivePonds);

alertsApiRouter.get('/getWhatsAppAlerts', getWhatsAppAlerts);
alertsApiRouter.post('/closeMonitoringAlert', authenticateUser, logUserActivity, closeMonitoringAlert);
alertsApiRouter.post('/createManualMonitoringAlert', authenticateUser, logUserActivity, createManualMonitoringAlert);
alertsApiRouter.post('/generateDoReport', authenticateUser, logUserActivity, generateDoReport);
alertsApiRouter.post('/generateDoReportv2', authenticateUser, logUserActivity, generateDoReportv2);
alertsApiRouter.put('/updateMonitoringAlertResolution', authenticateUser, logUserActivity, updateMonitoringAlertResolution);
alertsApiRouter.get('/getDeviceDailyStatus', getDeviceDailyStatus);
