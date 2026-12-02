import { logger } from '../logger.js';
import { pool } from './db_context.js'
import { getFeederDetailsByLocationId } from './feeder-sensor.js';
import notification from '../sendNotification.cjs'
import { ALERT_TYPE } from '../../enum.js';
import { pushAlertsToNATS } from '../nats/publisher.js';
export const getAlertsFromDB = async (dateStr, farmId) => {
    try {
        const sql = `
             select id,tenant_id as "tenantId",pond_id AS "pondId",pond_name AS "pondName",location_id AS "locationId",location_name AS "locationName",farm_id AS "farmId",farm_name AS "farmName",type,message,obj,created_at AS "createdAt"
                from bo.alert where created_at::date='${dateStr}' and farm_id='${farmId}'
            `;

        const resutl = await pool.query(sql, []);
        return resutl.rows;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const getLatestMonitoringAlertsFromDB = async () => {
    try {
        const sql = `
            SELECT DISTINCT sensor_location_id AS "locationId", sub_category AS "subCategory"
            FROM bo.monitoring_alerts
            WHERE is_resolved = false AND fault_occurred_at > '2025-11-28T13:30:00.000Z'
        `;

        const result = await pool.query(sql, []);
        const map = {};
        for (const row of result.rows) {
            if (!map[row.locationId]) {
                map[row.locationId] = [];
            }
            map[row.locationId].push(row.subCategory);
        }
        return map;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

export const checkAllRssiValuesLowForLast30Mins = async (feederLocationId) => {
    try {
        const sql = `
            SELECT 
                COUNT(*) AS total_count,
                COUNT(CASE WHEN rssi <= -80 THEN 1 END) AS low_rssi_count
            FROM iot.feeder_readings
            WHERE feeder_location_id = $1 
              AND epoch_date >= NOW() - INTERVAL '30 minutes'
        `;

        const result = await pool.query(sql, [feederLocationId]);
        const { total_count, low_rssi_count } = result.rows[0];

        // Return true only if there are readings AND all of them have RSSI <= -80
        const totalCount = parseInt(total_count, 10);
        const lowRssiCount = parseInt(low_rssi_count, 10);

        return totalCount > 0 && totalCount === lowRssiCount;
    } catch (error) {
        throw error;
    }
}

export const getMonitoringAlertsFromDB = async (startDate, endDate, farmIds = []) => {
    try {
        // Start building the query
        let queryParams = [startDate, endDate];
        let paramIndex = 3;

        // Base query with date range
        let sql = `
            SELECT 
                device_id AS "deviceId", 
                sensor_type AS "sensorType", 
                sensor_location_id AS "sensorLocationId", 
                sensor_location AS "sensorLocation", 
                farm_id AS "farmId", 
                farm_name AS "farmName", 
                pond_id AS "pondId", 
                pond_name AS "pondName", 
                fault_group AS "faultGroup", 
                fault_cause AS "faultCause",
                category AS "category",
                sub_category AS "subCategory",
                fault_occurred_at AS "faultOccurredAt", 
                fault_resolved_at AS "faultResolvedAt",
                fault_value AS "faultValue",
                CASE 
                    WHEN fault_resolved_at IS NOT NULL 
                    THEN CONCAT(
                        CASE WHEN EXTRACT(DAY FROM (fault_resolved_at - fault_occurred_at)) > 0 
                             THEN FLOOR(EXTRACT(DAY FROM (fault_resolved_at - fault_occurred_at))) || 'd ' 
                             ELSE '' 
                        END,
                        CASE WHEN EXTRACT(HOUR FROM (fault_resolved_at - fault_occurred_at)) > 0 
                             THEN FLOOR(EXTRACT(HOUR FROM (fault_resolved_at - fault_occurred_at))) % 24 || 'h ' 
                             ELSE '' 
                        END,
                        CASE WHEN EXTRACT(MINUTE FROM (fault_resolved_at - fault_occurred_at)) > 0 
                             THEN FLOOR(EXTRACT(MINUTE FROM (fault_resolved_at - fault_occurred_at))) % 60 || 'm' 
                             ELSE '0m' 
                        END
                    )
                    ELSE NULL 
                END AS "duration",
                resolved_by AS "resolvedBy", 
                id AS "id",
                is_resolved AS "isResolved",
                resolution_reason AS "resolutionReason",
                remarks AS "remarks",
                alert_type AS "alertType"
            FROM bo.monitoring_alerts 
            WHERE fault_occurred_at BETWEEN $1 AND $2
              AND NULLIF(TRIM(farm_id::text), '') IS NOT NULL
              AND NULLIF(TRIM(farm_name), '') IS NOT NULL`;

        // Add farm filter if farmIds are provided
        if (farmIds && farmIds.length > 0) {
            const paramPlaceholders = farmIds.map((_, i) => `$${paramIndex + i}`).join(',');
            sql += ` AND farm_id IN (${paramPlaceholders})`;
            queryParams = [...queryParams, ...farmIds];
        }

        // Add order by
        sql += ` ORDER BY fault_occurred_at DESC`;

        const result = await pool.query(sql, queryParams);
        return result.rows;
    } catch (error) {
        logger.error(`Error in getMonitoringAlertsFromDB: ${error.message}`);
        throw error;
    }
}

export const getLatestMonitoringFaultsBySensorLocationFromDB = async (sensorLocationId, limit = 10) => {
    try {
        const safeLimit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 10;
        const sql = `
            SELECT
                id,
                device_id AS "deviceId",
                sensor_type AS "sensorType",
                sensor_location_id AS "sensorLocationId",
                sensor_location AS "sensorLocation",
                farm_id AS "farmId",
                farm_name AS "farmName",
                pond_id AS "pondId",
                pond_name AS "pondName",
                fault_group AS "faultGroup",
                fault_cause AS "faultCause",
                category AS "category",
                sub_category AS "subCategory",
                fault_value AS "faultValue",
                fault_occurred_at AS "faultOccurredAt",
                fault_resolved_at AS "faultResolvedAt",
                is_resolved AS "isResolved",
                resolved_by AS "resolvedBy",
                resolution_reason AS "resolutionReason",
                remarks AS "remarks",
                alert_type AS "alertType",
                created_at AS "createdAt"
            FROM bo.monitoring_alerts
            WHERE sensor_location_id = $1
              AND LOWER(TRIM(COALESCE(NULLIF(sub_category, ''), fault_cause, 'Unknown'))) NOT IN (
                  'socket disconnected',
                  'low rssi',
                  'unknown reason'
              )
            ORDER BY fault_occurred_at DESC
            LIMIT $2
        `;
        const result = await pool.query(sql, [sensorLocationId, safeLimit]);
        return result.rows;
    } catch (error) {
        logger.error(`Error in getLatestMonitoringFaultsBySensorLocationFromDB: ${error.message}`);
        throw error;
    }
};

export const getMonitoringFaultsSummaryBySubCategoryFromDB = async (sensorLocationId = null) => {
    try {
        const params = [];
        let sensorLocationFilter = '';
        if (sensorLocationId) {
            params.push(sensorLocationId);
            sensorLocationFilter = `AND sensor_location_id = $${params.length}`;
        }

        const sql = `
            SELECT
                COALESCE(NULLIF(sub_category, ''), fault_cause, 'Unknown') AS "subCategory",
                COALESCE(NULLIF(category, ''), fault_group, 'Unknown') AS "category",
                COUNT(*)::int AS "count",
                COUNT(*) FILTER (WHERE is_resolved = false)::int AS "openCount",
                COUNT(*) FILTER (WHERE is_resolved = true)::int AS "resolvedCount",
                COUNT(DISTINCT sensor_location_id)::int AS "sensorLocationCount",
                COUNT(DISTINCT device_id)::int AS "deviceCount",
                MAX(fault_occurred_at) AS "latestFaultOccurredAt"
            FROM bo.monitoring_alerts
            WHERE fault_occurred_at >= NOW() - INTERVAL '7 days'
              AND LOWER(TRIM(COALESCE(NULLIF(sub_category, ''), fault_cause, 'Unknown'))) NOT IN (
                  'socket disconnected',
                  'low rssi',
                  'unknown reason'
              )
              ${sensorLocationFilter}
            GROUP BY
                COALESCE(NULLIF(sub_category, ''), fault_cause, 'Unknown'),
                COALESCE(NULLIF(category, ''), fault_group, 'Unknown')
            ORDER BY "latestFaultOccurredAt" DESC, "count" DESC
        `;
        const result = await pool.query(sql, params);
        const totalCount = result.rows.reduce((sum, row) => sum + row.count, 0);
        return {
            totalCount,
            summary: result.rows
        };
    } catch (error) {
        logger.error(`Error in getMonitoringFaultsSummaryBySubCategoryFromDB: ${error.message}`);
        throw error;
    }
};

// Create manual monitoring alert
export const createManualMonitoringAlertInDB = async (alertData) => {
    try {
        const {
            deviceId,
            sensorType,
            sensorLocationId,
            sensorLocation,
            farmId,
            farmName,
            pondId,
            pondName,
            faultGroup,
            faultCause,
            faultOccurredAt,
            resolutionReason = null,
            category,
            subCategory,
            alertType = 'manual',
        } = alertData;

        const sql = `
            INSERT INTO bo.monitoring_alerts (
                device_id, sensor_type, sensor_location_id, sensor_location,
                farm_id, farm_name, pond_id, pond_name,
                fault_group, fault_cause, fault_occurred_at,
                resolution_reason, category, sub_category, alert_type
            ) VALUES (
                $1, $2, $3, $4,
                $5, $6, $7, $8,
                $9, $10, $11,
                $12, $13, $14, $15
            ) RETURNING 
                id,
                device_id AS "deviceId", 
                sensor_type AS "sensorType", 
                sensor_location_id AS "sensorLocationId", 
                sensor_location AS "sensorLocation", 
                farm_id AS "farmId", 
                farm_name AS "farmName", 
                pond_id AS "pondId", 
                pond_name AS "pondName", 
                fault_group AS "faultGroup", 
                fault_cause AS "faultCause",
                category AS "category",
                sub_category AS "subCategory",
                fault_occurred_at AS "faultOccurredAt", 
                fault_resolved_at AS "faultResolvedAt",
                CASE 
                    WHEN fault_resolved_at IS NOT NULL 
                    THEN CONCAT(
                        CASE WHEN EXTRACT(DAY FROM (fault_resolved_at - fault_occurred_at)) > 0 
                             THEN FLOOR(EXTRACT(DAY FROM (fault_resolved_at - fault_occurred_at))) || 'd ' 
                             ELSE '' 
                        END,
                        CASE WHEN EXTRACT(HOUR FROM (fault_resolved_at - fault_occurred_at)) > 0 
                             THEN FLOOR(EXTRACT(HOUR FROM (fault_resolved_at - fault_occurred_at))) % 24 || 'h ' 
                             ELSE '' 
                        END,
                        CASE WHEN EXTRACT(MINUTE FROM (fault_resolved_at - fault_occurred_at)) > 0 
                             THEN FLOOR(EXTRACT(MINUTE FROM (fault_resolved_at - fault_occurred_at))) % 60 || 'm' 
                             ELSE '0m' 
                        END
                    )
                    ELSE NULL 
                END AS "duration",
                resolved_by AS "resolvedBy", 
                is_resolved AS "isResolved",
                resolution_reason AS "resolutionReason",
                remarks AS "remarks",
                alert_type AS "alertType";
        `;
        const params = [
            deviceId,
            sensorType,
            sensorLocationId,
            sensorLocation,
            farmId,
            farmName,
            pondId,
            pondName,
            faultGroup,
            faultCause,
            faultOccurredAt,
            resolutionReason,
            category,
            subCategory,
            alertType
        ];
        const result = await pool.query(sql, params);
        return result.rows[0];
    } catch (error) {
        logger.error('Error in createManualMonitoringAlertInDB: ' + error.message);
        throw error;
    }
};

export const createAlertToDB = async (tenantId, locationId, locationName, pondId, pondName, farmId, farmName, type = "", message = "", obj = {}) => {
    try {
        const sql = `
            insert into bo.alert(tenant_id,location_id,location_name,pond_id,pond_name,farm_id,farm_name,type,message,obj) 
            values('${tenantId}','${locationId}','${locationName}','${pondId}','${pondName}','${farmId}','${farmName}','${type}','${message}','${JSON.stringify(obj)}')
            `;
        const resutl = await pool.query(sql, []);
        return resutl.rows;
    } catch (error) {
        logger.error(error.message);
    }
}

export const sendFeedEmptyPushNotification = async (deviceId, feederLocationId, tenantId, epochDate) => {
    try {
        const feederDetails = await getFeederDetailsByLocationId(feederLocationId);
        if (feederDetails.length > 0) {
            const { pondId, pondName, feederLocationId, feederLocationName, farmId, farmName } = feederDetails[0].get(0);
            const notificationMessage = {
                title: "Feeder Empty",
                body: `Feeder empty in farm:${farmName} pond:${pondName} feeder:${feederLocationName}`,
                data: {
                    deviceId,
                    tenantId,
                    pondId,
                    farmId,
                    feederLocationId
                }
            };
            await Promise.all([
                notification.sendNotificationToTopic(farmId, notificationMessage),
                pushAlertsToNATS({ locationId: feederLocationId, epochDate, device: SENSOR_TYPE.FEEDER, alertType: ALERT_TYPE.FEEDER_EMPTY }),
                // createAlertToDB(tenantId,feederLocationId,feederLocationName, pondId,pondName, farmId,farmName, ALERT_TYPE.FEEDER_EMPTY, "Feeder empty", {})
            ]);

            console.log("sent push notification")
        }
    } catch (error) {
        logger.error(error.message);
    }
}

export const createWhatsAppAlertToDB = async (farmId, category, AMOrPM, url, message = "", sentTo = "") => {
    try {
        const sql = `
            insert into bo.whatsapp_alerts(farm_id,category,am_pm,url,message,sent_to,sent_at) 
            values('${farmId}','${category}','${AMOrPM}','${url}','${message}','${sentTo}',current_timestamp)
            RETURNING id,category,am_pm,url,message,sent_to AS "sentTo",sent_at AS "sentAt",farm_id AS "farmId";
            `;
        const result = await pool.query(sql, []);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
    }
}

export const getWhatsAppAlertsFromDB = async (tz, category, startDate, endDate, farmId) => {
    try {
        const sql = `
            set timezone to '${tz}';
            select id,category,am_pm AS "am_pm",url,message,sent_to AS "sentTo",sent_at AS "sentAt" 
            from bo.whatsapp_alerts where category='${category}' and sent_at>= '${startDate}'::date and sent_at<= '${endDate}'::date + interval '1 day' and farm_id='${farmId}'
            order by sent_at desc
            `;
        const resutl = await pool.query(sql, []);
        return resutl[1].rows;
    } catch (error) {
        logger.error(error.message);
    }
}

export const closeMonitoringAlertInDB = async (alertId, resolutionReason, remarks = null, faultResolvedAt) => {
    try {
        if (!resolutionReason) {
            throw new Error('resolutionReason is required to close an alert');
        }

        if (!faultResolvedAt) {
            throw new Error('faultResolvedAt is required to close an alert');
        }
        // faultResolvedAt should already be an ISO string at this point
        const resolvedAt = faultResolvedAt;

        const sql = `
            UPDATE bo.monitoring_alerts 
            SET resolution_reason = $2,
                ${remarks !== null ? 'remarks = $3,' : ''}
                is_resolved = true,
                resolved_by = 'Manual',
                fault_resolved_at = $4::timestamp with time zone
            WHERE id = $1
            RETURNING 
                id,
                device_id AS "deviceId",
                sensor_type AS "sensorType",
                sensor_location_id AS "sensorLocationId",
                sensor_location AS "sensorLocation",
                farm_id AS "farmId",
                farm_name AS "farmName",
                pond_id AS "pondId",
                pond_name AS "pondName",
                fault_group AS "faultGroup",
                fault_cause AS "faultCause",
                category AS "category",
                sub_category AS "subCategory",
                remarks AS "remarks",
                resolution_reason AS "resolutionReason",
                fault_occurred_at AS "faultOccurredAt",
                fault_resolved_at AS "faultResolvedAt",
                is_resolved AS "isResolved",
                created_at AS "createdAt",
                fault_resolved_at AS "faultResolvedAt",
                alert_type AS "alertType"
        `;
        const params = [alertId, resolutionReason];
        if (remarks !== null) {
            params.push(remarks);
        }
        params.push(faultResolvedAt);

        const result = await pool.query(sql, params);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}


export const updateMonitoringAlertResolutionInDB = async (alertId, resolutionReason) => {
    try {
        const sql = `
            UPDATE bo.monitoring_alerts 
            SET resolution_reason = $2,
            WHERE id = $1
            RETURNING 
                id,
                device_id AS "deviceId",
                sensor_type AS "sensorType",
                sensor_location_id AS "sensorLocationId",
                sensor_location AS "sensorLocation",
                farm_id AS "farmId",
                farm_name AS "farmName",
                pond_id AS "pondId",
                pond_name AS "pondName",
                fault_group AS "faultGroup",
                fault_cause AS "faultCause",
                category AS "category",
                sub_category AS "subCategory",
                remarks AS "remarks",
                resolution_reason AS "resolutionReason",
                fault_occurred_at AS "faultOccurredAt",
                fault_resolved_at AS "faultResolvedAt",
                is_resolved AS "isResolved",
                created_at AS "createdAt",
                fault_resolved_at AS "faultResolvedAt",
                alert_type AS "alertType"
        `;
        const params = [alertId, resolutionReason];

        const result = await pool.query(sql, params);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getActiveMonitoringAlertsByDeviceIdsFromDB = async (deviceIds) => {
    try {
        if (!deviceIds || deviceIds.length === 0) {
            return [];
        }

        const sql = `
            SELECT 
                id,
                device_id AS "deviceId",
                sensor_location_id AS "sensorLocationId",
                sub_category AS "subCategory",
                category AS "category",
                fault_group AS "faultGroup",
                fault_cause AS "faultCause"
            FROM bo.monitoring_alerts
            WHERE device_id = ANY($1)
                AND is_resolved = false
                AND sensor_type = 'feeder'
        `;

        const result = await pool.query(sql, [deviceIds]);
        return result.rows;
    } catch (error) {
        logger.error('Error fetching active monitoring alerts by device IDs:', error);
        throw error;
    }
};

export const getActiveFeederTimeoutAlertsFromDB = async (feederLocationIds) => {
    try {
        const sql = `
            SELECT feeder_location_id AS "feederLocationId"
            FROM bo.feeder_timeout_alerts
            WHERE feeder_location_id = ANY($1)
                AND (is_resolved = false OR alert_resolved_at >= NOW() - INTERVAL '10 minutes')
        `;
        const result = await pool.query(sql, [feederLocationIds]);
        return new Set(result.rows.map(r => r.feederLocationId));
    } catch (error) {
        logger.error('Error fetching active feeder timeout alerts:', error.message);
        throw error;
    }
};

export const insertFeederTimeoutAlertsToDB = async (alerts) => {
    try {
        if (alerts.length === 0) return;
        const values = alerts.map((a, i) => {
            const offset = i * 5;
            return `($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5})`;
        }).join(',');
        const params = alerts.flatMap(a => [a.feederLocationId, a.deviceId, a.pondId, a.zoneId, a.operationMode]);
        const sql = `
            INSERT INTO bo.feeder_timeout_alerts (feeder_location_id, device_id, pond_id, zone_id, operation_mode)
            VALUES ${values}
            ON CONFLICT (feeder_location_id) WHERE is_resolved = false DO NOTHING
        `;
        await pool.query(sql, params);
    } catch (error) {
        logger.error('Error inserting feeder timeout alerts:', error.message);
        throw error;
    }
};

export const resolveFeederTimeoutAlertsInDB = async (feederLocationIds) => {
    try {
        if (feederLocationIds.length === 0) return;
        const sql = `
            UPDATE bo.feeder_timeout_alerts
            SET is_resolved = true, alert_resolved_at = NOW(), updated_at = NOW()
            WHERE feeder_location_id = ANY($1) AND is_resolved = false
        `;
        await pool.query(sql, [feederLocationIds]);
    } catch (error) {
        logger.error('Error resolving feeder timeout alerts:', error.message);
        throw error;
    }
};

export const getActiveFeederMismatchAlertsFromDB = async (feederLocationId, dateStr) => {
    try {
        const sql = `
            SELECT id, mismatch_type AS "mismatchType"
            FROM bo.feeder_mismatch_alerts
            WHERE feeder_location_id = $1 AND date = $2 AND is_resolved = false
        `;
        const result = await pool.query(sql, [feederLocationId, dateStr]);
        return result.rows;
    } catch (error) {
        logger.error('Error fetching active feeder mismatch alerts:', error.message);
        throw error;
    }
};

export const upsertFeederMismatchAlertsToDB = async (feederLocationId, dateStr, mismatchTypes) => {
    try {
        if (!mismatchTypes || mismatchTypes.length === 0) return;
        const values = mismatchTypes.map((_, i) => `($1, $2, $${i + 3})`).join(',');
        const params = [feederLocationId, dateStr, ...mismatchTypes];
        const sql = `
            INSERT INTO bo.feeder_mismatch_alerts (feeder_location_id, date, mismatch_type)
            VALUES ${values}
            ON CONFLICT (feeder_location_id, date, mismatch_type) WHERE is_resolved = false DO NOTHING
        `;
        await pool.query(sql, params);
    } catch (error) {
        logger.error('Error inserting feeder mismatch alerts:', error.message);
        throw error;
    }
};

export const resolveFeederMismatchAlertsInDB = async (alertIds) => {
    try {
        if (!alertIds || alertIds.length === 0) return;
        const sql = `
            UPDATE bo.feeder_mismatch_alerts
            SET is_resolved = true, resolved_at = NOW()
            WHERE id = ANY($1) AND is_resolved = false
        `;
        await pool.query(sql, [alertIds]);
    } catch (error) {
        logger.error('Error resolving feeder mismatch alerts:', error.message);
        throw error;
    }
};

/* ============================================================
 * Alarm Operations Dashboard — aggregation queries
 * ============================================================
 */
const SUBCAT_EXPR = `COALESCE(NULLIF(sub_category, ''), fault_cause, 'Unknown')`;
const CAT_EXPR    = `COALESCE(NULLIF(category, ''),     fault_group, 'Unknown')`;
const MINOR_SUBCATEGORIES = [
    'Controller Restart',
    'Socket Disconnected',
    'Power on Event',
    'Interrupt Watchdog',
    'System Reboot',
    'Communication Fault',
];
const IS_MINOR_EXPR = `${SUBCAT_EXPR} IN (${MINOR_SUBCATEGORIES.map(s => `'${s}'`).join(', ')})`;
const IS_MAJOR_EXPR = `NOT (${IS_MINOR_EXPR})`;
const buildScopeFilter = (farmIds, pondIds, startParamIdx) => {
    const params = [];
    let clause = '';
    let idx = startParamIdx;
    if (farmIds && farmIds.length > 0) {
        const ph = farmIds.map(() => `$${idx++}`).join(',');
        clause += ` AND farm_id IN (${ph})`;
        params.push(...farmIds);
    }
    if (pondIds && pondIds.length > 0) {
        const ph = pondIds.map(() => `$${idx++}`).join(',');
        clause += ` AND pond_id IN (${ph})`;
        params.push(...pondIds);
    }
    return { clause, params };
};

// 1) KPI strip
export const getDashboardKpisFromDB = async (startDate, endDate, farmIds = [], pondIds = []) => {
    try {
        const sc = buildScopeFilter(farmIds, pondIds, 3);
        const sql = `
            SELECT
                COUNT(*)::int AS "total",
                COUNT(*) FILTER (WHERE is_resolved = false)::int AS "open",
                COUNT(*) FILTER (WHERE is_resolved = true)::int AS "resolved",
                COUNT(*) FILTER (WHERE is_resolved = false AND ${IS_MAJOR_EXPR})::int AS "majorOpen",
                COUNT(*) FILTER (WHERE is_resolved = false AND ${IS_MINOR_EXPR})::int AS "minorOpen",
                COUNT(*) FILTER (WHERE resolved_by = 'Automatic')::int AS "autoResolved",
                COALESCE(AVG(EXTRACT(EPOCH FROM (fault_resolved_at - fault_occurred_at)))
                    FILTER (WHERE fault_resolved_at IS NOT NULL), 0)::int AS "avgMttrSeconds",
                COUNT(DISTINCT farm_id) FILTER (WHERE farm_id IS NOT NULL)::int AS "farmsActive"
            FROM bo.monitoring_alerts
            WHERE fault_occurred_at BETWEEN $1 AND $2
              AND NULLIF(TRIM(farm_id::text), '') IS NOT NULL
              ${sc.clause}
        `;
        const result = await pool.query(sql, [startDate, endDate, ...sc.params]);
        const row = result.rows[0];

        // Helper: percentage with 1-decimal rounding, safe against divide-by-zero.
        const pct = (numerator, denominator) =>
            denominator > 0 ? +(numerator * 100 / denominator).toFixed(1) : 0;

        // When a farm filter is supplied, the denominator is the selection size
        // (matches the "16 / 16" dashboard intent). Otherwise it's farms with alarms.
        const farmsTotal = (farmIds && farmIds.length > 0) ? farmIds.length : row.farmsActive;

        // One card per KPI box. Each card is self-contained so the front-end
        // can render the strip with Object.values(kpis).map(...).
        return {
            totalAlarms: {
                value:    row.total,
                resolved: row.resolved,
                open:     row.open,
            },
            majorOpen: {
                value: row.majorOpen,
                pct:   pct(row.majorOpen, row.open),
            },
            minorOpen: {
                value: row.minorOpen,
                pct:   pct(row.minorOpen, row.open),
            },
            autoResolved: {
                value: pct(row.autoResolved, row.total),   // headline: "81.4%"
                count: row.autoResolved,
                total: row.total,
            },
            avgMttr: {
                value: formatMttr(row.avgMttrSeconds),
            },
            farmsActive: {
                value:  `${row.farmsActive} / ${farmsTotal}`,
                active: row.farmsActive,
                total:  farmsTotal,
                pct:    pct(row.farmsActive, farmsTotal),
            },
        };
    } catch (error) {
        logger.error(`Error in getDashboardKpisFromDB: ${error.message}`);
        throw error;
    }
};
const formatMttr = (totalSeconds) => {
    const s = Math.max(0, Math.round(Number(totalSeconds) || 0));
    if (s === 0) return '0s';
    const days    = Math.floor(s / 86400);
    const hours   = Math.floor((s % 86400) / 3600);
    const minutes = Math.floor((s % 3600) / 60);
    const seconds = s % 60;
    const parts = [];
    if (days)    parts.push(`${days}d`);
    if (hours)   parts.push(`${hours}h`);
    if (minutes || (!days && !hours)) parts.push(`${minutes}m`);
    if (!days && !hours) parts.push(`${seconds}s`);
    return parts.join(' ');
};

// 2) Daily volume — rolling 7 days, ignores filters (per HTML scope note).
export const getDashboardVolumeFromDB = async () => {
    try {
        const sql = `
            WITH days AS (
                SELECT generate_series(
                    date_trunc('day', NOW()) - INTERVAL '6 days',
                    date_trunc('day', NOW()),
                    INTERVAL '1 day'
                ) AS day
            ),
            agg AS (
                SELECT
                    date_trunc('day', fault_occurred_at) AS day,
                    COUNT(*) FILTER (WHERE ${IS_MAJOR_EXPR} AND is_resolved = false)::int AS major,
                    COUNT(*) FILTER (WHERE ${IS_MINOR_EXPR} AND is_resolved = false)::int AS minor,
                    COUNT(*) FILTER (WHERE is_resolved = true)::int AS closed
                FROM bo.monitoring_alerts
                WHERE fault_occurred_at >= date_trunc('day', NOW()) - INTERVAL '6 days'
                  AND fault_occurred_at <  date_trunc('day', NOW()) + INTERVAL '1 day'
                GROUP BY 1
            )
            SELECT
                to_char(d.day, 'Mon DD')   AS "label",
                to_char(d.day, 'YYYY-MM-DD') AS "date",
                COALESCE(a.major,  0)::int AS "major",
                COALESCE(a.minor,  0)::int AS "minor",
                COALESCE(a.closed, 0)::int AS "closed"
            FROM days d
            LEFT JOIN agg a USING (day)
            ORDER BY d.day
        `;
        const result = await pool.query(sql);
        return {
            days: result.rows.map(r => ({
                date:   r.date,
                label:  r.label,
                major:  r.major,
                minor:  r.minor,
                closed: r.closed,
            })),
        };
    } catch (error) {
        logger.error(`Error in getDashboardVolumeFromDB: ${error.message}`);
        throw error;
    }
};

// 3) Top sub-categories — total, major/minor split, unique device count.
export const getDashboardTopSubCategoriesFromDB = async (startDate, endDate, farmIds = [], pondIds = [], limit = 8) => {
    try {
        const ff = buildScopeFilter(farmIds, pondIds, 3);
        const params = [startDate, endDate, ...ff.params, limit];
        const sql = `
            SELECT
                ${SUBCAT_EXPR} AS "name",
                ${CAT_EXPR}    AS "parent",
                COUNT(*) FILTER (WHERE ${IS_MAJOR_EXPR})::int AS "major",
                COUNT(*) FILTER (WHERE ${IS_MINOR_EXPR})::int AS "minor",
                COUNT(*)::int AS "total",
                COUNT(DISTINCT device_id)::int AS "devices"
            FROM bo.monitoring_alerts
            WHERE fault_occurred_at BETWEEN $1 AND $2
              AND NULLIF(TRIM(farm_id::text), '') IS NOT NULL
              ${ff.clause}
            GROUP BY ${SUBCAT_EXPR}, ${CAT_EXPR}
            ORDER BY "total" DESC
            LIMIT $${params.length}
        `;
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(`Error in getDashboardTopSubCategoriesFromDB: ${error.message}`);
        throw error;
    }
};

// 4) Heatmap — rolling 7 days × 24 hours, ignores filters.
export const getDashboardHeatmapFromDB = async () => {
    try {
        const sql = `
            SELECT
                to_char(date_trunc('day', fault_occurred_at), 'YYYY-MM-DD') AS "dateKey",
                to_char(date_trunc('day', fault_occurred_at), 'Mon DD')     AS "date",
                EXTRACT(HOUR FROM fault_occurred_at)::int AS "hour",
                COUNT(*) FILTER (WHERE ${IS_MAJOR_EXPR})::int AS "mj",
                COUNT(*) FILTER (WHERE ${IS_MINOR_EXPR})::int AS "mn",
                COUNT(*)::int AS "total"
            FROM bo.monitoring_alerts
            WHERE fault_occurred_at >= date_trunc('day', NOW()) - INTERVAL '6 days'
              AND fault_occurred_at <  date_trunc('day', NOW()) + INTERVAL '1 day'
            GROUP BY 1, 2, 3
            ORDER BY 1, 3
        `;
        const result = await pool.query(sql);
        const byDay = new Map();
        for (const r of result.rows) {
            if (!byDay.has(r.dateKey)) {
                byDay.set(r.dateKey, {
                    date:  r.date,
                    cells: Array.from({ length: 24 }, (_, h) => ({ hour: h, mj: 0, mn: 0, total: 0 })),
                });
            }
            byDay.get(r.dateKey).cells[r.hour] = {
                hour: r.hour, mj: r.mj, mn: r.mn, total: r.total,
            };
        }
        const todayUtc = new Date();
        todayUtc.setUTCHours(0, 0, 0, 0);
        const monthShort = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

        const days = [];
        for (let i = 6; i >= 0; i--) {
            const d = new Date(todayUtc);
            d.setUTCDate(todayUtc.getUTCDate() - i);
            const dateKey = `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`;
            const label   = `${monthShort[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2,'0')}`;
            if (byDay.has(dateKey)) {
                days.push(byDay.get(dateKey));
            } else {
                days.push({
                    date:  label,
                    cells: Array.from({ length: 24 }, (_, h) => ({ hour: h, mj: 0, mn: 0, total: 0 })),
                });
            }
        }
        return days;
    } catch (error) {
        logger.error(`Error in getDashboardHeatmapFromDB: ${error.message}`);
        throw error;
    }
};

// 5) MTTR trend — average resolution time per day, plus best/worst/overall.
export const getDashboardMttrTrendFromDB = async (_startDate, endDate, farmIds = [], pondIds = []) => {
    try {
        const ff = buildScopeFilter(farmIds, pondIds, 2);
        const sql = `
            WITH days AS (
                SELECT generate_series(
                    date_trunc('day', $1::timestamptz) - INTERVAL '6 days',
                    date_trunc('day', $1::timestamptz),
                    INTERVAL '1 day'
                ) AS day
            ),
            agg AS (
                SELECT
                    date_trunc('day', fault_occurred_at) AS day,
                    AVG(EXTRACT(EPOCH FROM (fault_resolved_at - fault_occurred_at)))::int AS avg_seconds,
                    COUNT(*)::int AS resolved_count
                FROM bo.monitoring_alerts
                WHERE fault_occurred_at >= date_trunc('day', $1::timestamptz) - INTERVAL '6 days'
                  AND fault_occurred_at <  date_trunc('day', $1::timestamptz) + INTERVAL '1 day'
                  AND fault_resolved_at IS NOT NULL
                  AND NULLIF(TRIM(farm_id::text), '') IS NOT NULL
                  ${ff.clause}
                GROUP BY 1
            )
            SELECT
                to_char(d.day, 'Mon DD')           AS "label",
                to_char(d.day, 'YYYY-MM-DD')       AS "date",
                d.day                              AS "day",
                COALESCE(a.avg_seconds, 0)::int    AS "avgSeconds",
                COALESCE(a.resolved_count, 0)::int AS "resolvedCount"
            FROM days d
            LEFT JOIN agg a USING (day)
            ORDER BY d.day
        `;
        const result = await pool.query(sql, [endDate, ...ff.params]);
        const rows = result.rows;
        const withData = rows.filter(r => r.resolvedCount > 0);
        let best = null, worst = null, overall = 0;
        if (withData.length > 0) {
            best = worst = withData[0];
            let weightedSum = 0, weightedCount = 0;
            for (const r of withData) {
                if (r.avgSeconds < best.avgSeconds)  best  = r;
                if (r.avgSeconds > worst.avgSeconds) worst = r;
                weightedSum += r.avgSeconds * r.resolvedCount;
                weightedCount += r.resolvedCount;
            }
            overall = weightedCount > 0 ? Math.round(weightedSum / weightedCount) : 0;
        }

        return {
            days: rows.map(r => ({
                date:    r.date,
                label:   r.label,
                avgMttr: formatMttr(r.avgSeconds),
            })),
            best:  best  ? { date: best.date,  label: best.label,  mttr: formatMttr(best.avgSeconds)  } : null,
            worst: worst ? { date: worst.date, label: worst.label, mttr: formatMttr(worst.avgSeconds) } : null,
            avgMttrOverall: formatMttr(overall),
        };
    } catch (error) {
        logger.error(`Error in getDashboardMttrTrendFromDB: ${error.message}`);
        throw error;
    }
};

// 6) Subtype × (Pond | Farm) — every active entity in the window, broken down by sub-category.
export const getDashboardSubtypeByPondFromDB = async (startDate, endDate, farmIds = [], pondIds = []) => {
    try {
        const ff = buildScopeFilter(farmIds, pondIds, 3);
        const baseParams = [startDate, endDate, ...ff.params];
        const groupByFarm = (farmIds && farmIds.length >= 2);
        const idCol   = groupByFarm ? 'farm_id'   : 'pond_id';
        const nameCol = groupByFarm ? 'farm_name' : 'pond_name';
        const entitiesSql = `
            SELECT
                ${idCol}   AS "entityId",
                ${nameCol} AS "entityName",
                COUNT(*)::int AS "total",
                COUNT(*) FILTER (WHERE is_resolved = false)::int AS "open",
                COUNT(*) FILTER (WHERE is_resolved = true)::int  AS "closed"
            FROM bo.monitoring_alerts
            WHERE fault_occurred_at BETWEEN $1 AND $2
              AND NULLIF(TRIM(${idCol}::text), '') IS NOT NULL
              AND NULLIF(TRIM(farm_id::text), '') IS NOT NULL
              ${ff.clause}
            GROUP BY ${idCol}, ${nameCol}
            ORDER BY "total" DESC
        `;
        const entitiesRes = await pool.query(entitiesSql, baseParams);
        const entities = entitiesRes.rows;
        const totalEntities = entities.length;
        const totalAlarms   = entities.reduce((s, e) => s + e.total, 0);
        const totalOpen     = entities.reduce((s, e) => s + e.open,  0);

        if (entities.length === 0) {
            return {
                groupBy: groupByFarm ? 'farm' : 'pond',
                rows: [],
                totalEntities,
                totalAlarms,
                totalOpen,
            };
        }
        const entityIds = entities.map(e => e.entityId);
        const entityIdsParam = baseParams.length + 1;
        const breakdownSql = `
            SELECT
                ${idCol}       AS "entityId",
                ${SUBCAT_EXPR} AS "subType",
                COUNT(*)::int  AS "count"
            FROM bo.monitoring_alerts
            WHERE fault_occurred_at BETWEEN $1 AND $2
              AND ${idCol} = ANY($${entityIdsParam})
              ${ff.clause}
            GROUP BY ${idCol}, ${SUBCAT_EXPR}
        `;
        const breakdownRes = await pool.query(breakdownSql, [...baseParams, entityIds]);

        const perEntity = new Map();
        for (const r of breakdownRes.rows) {
            if (!perEntity.has(r.entityId)) perEntity.set(r.entityId, new Map());
            perEntity.get(r.entityId).set(r.subType, r.count);
        }

        const rows = entities.map(e => {
            const m = perEntity.get(e.entityId) || new Map();
            const breakdown = Array.from(m.entries())
                .filter(([, c]) => c > 0)
                .sort((a, b) => b[1] - a[1])
                .map(([name, count]) => ({ name, count }));
            const top = breakdown[0];
            const idField   = groupByFarm ? 'farmId'   : 'pondId';
            const nameField = groupByFarm ? 'farmName' : 'pondName';
            const share = totalOpen > 0
                ? +(e.open * 100 / totalOpen).toFixed(1)
                : 0;
            return {
                [idField]:   e.entityId,
                [nameField]: e.entityName,
                total:  e.total,
                open:   e.open,
                closed: e.closed,
                share,
                breakdown,
                topFault: top ? `${top.name} (${top.count})` : null,
            };
        });

        return {
            groupBy: groupByFarm ? 'farm' : 'pond',
            rows,
            totalEntities,
            totalAlarms,
            totalOpen,
        };
    } catch (error) {
        logger.error(`Error in getDashboardSubtypeByPondFromDB: ${error.message}`);
        throw error;
    }
};

// 7) Alarms by Device Type — matrix of farms × sensor_type.
export const getDashboardByDeviceTypeFromDB = async (startDate, endDate, farmIds = [], pondIds = []) => {
    try {
        const ff = buildScopeFilter(farmIds, pondIds, 3);
        const sql = `
            SELECT
                farm_id     AS "farmId",
                farm_name   AS "farmName",
                COALESCE(NULLIF(sensor_type, ''), 'unknown') AS "deviceType",
                COUNT(*)::int AS "count"
            FROM bo.monitoring_alerts
            WHERE fault_occurred_at BETWEEN $1 AND $2
              AND NULLIF(TRIM(farm_id::text), '') IS NOT NULL
              ${ff.clause}
            GROUP BY farm_id, farm_name, COALESCE(NULLIF(sensor_type, ''), 'unknown')
        `;
        const result = await pool.query(sql, [startDate, endDate, ...ff.params]);
        const farmMap = new Map();
        const deviceTypes = new Set();
        for (const r of result.rows) {
            if (!farmMap.has(r.farmId)) {
                farmMap.set(r.farmId, { farmId: r.farmId, farmName: r.farmName, total: 0, byType: new Map() });
            }
            const f = farmMap.get(r.farmId);
            f.byType.set(r.deviceType, r.count);
            f.total += r.count;
            deviceTypes.add(r.deviceType);
        }
        const farmsSorted = Array.from(farmMap.values()).sort((a, b) => b.total - a.total);
        const typeTotals = new Map();
        for (const f of farmsSorted) {
            for (const [type, count] of f.byType.entries()) {
                typeTotals.set(type, (typeTotals.get(type) || 0) + count);
            }
        }
        const deviceTypesOrdered = Array.from(typeTotals.entries())
            .sort((a, b) => b[1] - a[1])
            .map(([type]) => type);

        return {
            deviceTypes: deviceTypesOrdered,
            farms: farmsSorted.map(f => {
                const byType = {};
                for (const t of deviceTypesOrdered) byType[t] = f.byType.get(t) || 0;
                return {
                    farmId:   f.farmId,
                    farmName: f.farmName,
                    total:    f.total,
                    byType,
                };
            }),
        };
    } catch (error) {
        logger.error(`Error in getDashboardByDeviceTypeFromDB: ${error.message}`);
        throw error;
    }
};

// 8) Alarms by Category — flat list for the card grid.
export const getDashboardByCategoryFromDB = async (startDate, endDate, farmIds = [], pondIds = []) => {
    try {
        const ff = buildScopeFilter(farmIds, pondIds, 3);
        const sql = `
            SELECT
                ${CAT_EXPR}   AS "name",
                COUNT(*)::int AS "count"
            FROM bo.monitoring_alerts
            WHERE fault_occurred_at BETWEEN $1 AND $2
              AND NULLIF(TRIM(farm_id::text), '') IS NOT NULL
              ${ff.clause}
            GROUP BY ${CAT_EXPR}
            ORDER BY "count" DESC
        `;
        const result = await pool.query(sql, [startDate, endDate, ...ff.params]);
        const total = result.rows.reduce((s, r) => s + r.count, 0);
        const categories = result.rows.map(r => ({
            name:  r.name,
            count: r.count,
            pct:   total > 0 ? +(r.count * 100 / total).toFixed(1) : 0,
        }));
        return { total, categories };
    } catch (error) {
        logger.error(`Error in getDashboardByCategoryFromDB: ${error.message}`);
        throw error;
    }
};

// 9) Farms · health — per-farm aggregates + computed health score.
export const getDashboardFarmsHealthFromDB = async (startDate, endDate, farmIds = [], pondIds = []) => {
    try {
        const ff = buildScopeFilter(farmIds, pondIds, 3);
        const sql = `
            SELECT
                farm_id   AS "farmId",
                farm_name AS "farmName",
                COUNT(DISTINCT pond_id)   FILTER (WHERE pond_id   IS NOT NULL)::int AS "ponds",
                COUNT(DISTINCT device_id) FILTER (WHERE device_id IS NOT NULL)::int AS "devices",
                COUNT(*) FILTER (WHERE is_resolved = false AND ${IS_MAJOR_EXPR})::int AS "majorOpen",
                COUNT(*) FILTER (WHERE is_resolved = false AND ${IS_MINOR_EXPR})::int AS "minorOpen",
                COUNT(DISTINCT device_id) FILTER (WHERE is_resolved = false)::int           AS "devicesWithIssues"
            FROM bo.monitoring_alerts
            WHERE fault_occurred_at BETWEEN $1 AND $2
              AND NULLIF(TRIM(farm_id::text), '') IS NOT NULL
              ${ff.clause}
            GROUP BY farm_id, farm_name
            ORDER BY "majorOpen" DESC, "minorOpen" DESC
        `;
        const result = await pool.query(sql, [startDate, endDate, ...ff.params]);

        const start = new Date(startDate).getTime();
        const end   = new Date(endDate).getTime();
        const windowDays = Math.max(1, (end - start) / (1000 * 60 * 60 * 24));
        const HEALTH_THRESHOLD = 0.5;

        return result.rows.map(r => {
            const activeDevices = Math.max(1, r.devices - r.devicesWithIssues);
            const weightedOpen = r.majorOpen * 1.0 + r.minorOpen * 0.3;
            const rate = weightedOpen / (activeDevices * windowDays);
            const normalized = Math.min(1, rate / HEALTH_THRESHOLD);
            const healthScore = Math.max(0, Math.min(100, Math.round(100 * (1 - normalized))));
            return {
                farmId: r.farmId,
                farmName: r.farmName,
                ponds: r.ponds,
                devices: r.devices,
                activeDevices,
                majorOpen: r.majorOpen,
                minorOpen: r.minorOpen,
                weightedOpen: +weightedOpen.toFixed(1),
                rate: +rate.toFixed(3),
                healthScore,
            };
        });
    } catch (error) {
        logger.error(`Error in getDashboardFarmsHealthFromDB: ${error.message}`);
        throw error;
    }
};

// 10) Devices · most open alarms — top N devices by open-alarm count.
export const getDashboardTopDevicesFromDB = async (startDate, endDate, farmIds = [], pondIds = [], limit = 10, alertTypes = []) => {
    try {
        const ff = buildScopeFilter(farmIds, pondIds, 3);
        const params = [startDate, endDate, ...ff.params, limit];

        // Optional alertType filter (multiselect). Empty / 'All' => no filter.
        const types = Array.isArray(alertTypes) ? alertTypes.filter(Boolean) : [];
        const alertTypeConditions = [];
        if (types.includes('Device Reboot')) {
            alertTypeConditions.push(`category = 'Device Reboot'`);
        }
        if (types.includes('Socket Disconnected')) {
            alertTypeConditions.push(`sub_category = 'Socket Disconnected'`);
        }
        const alertTypeClause = alertTypeConditions.length
            ? `AND (${alertTypeConditions.join(' OR ')})`
            : '';

        const sql = `
            WITH device_totals AS (
                SELECT
                    device_id,
                    COUNT(*) FILTER (WHERE is_resolved = false AND ${IS_MAJOR_EXPR})::int AS major_open,
                    COUNT(*) FILTER (WHERE is_resolved = false AND ${IS_MINOR_EXPR})::int AS minor_open,
                    COUNT(*) FILTER (WHERE is_resolved = false)::int                            AS total_open
                FROM bo.monitoring_alerts
                WHERE fault_occurred_at BETWEEN $1 AND $2
                  AND device_id IS NOT NULL
                  ${ff.clause}
                  ${alertTypeClause}
                GROUP BY device_id
            ),
            ranked AS (
                SELECT device_id, major_open, minor_open, total_open
                FROM device_totals
                WHERE total_open > 0
                ORDER BY total_open DESC
                LIMIT $${params.length}
            ),
            latest AS (
                SELECT DISTINCT ON (ma.device_id)
                    ma.device_id,
                    ma.sensor_type,
                    ma.sensor_location,
                    ma.farm_name,
                    ma.pond_name,
                    ${CAT_EXPR}    AS category,
                    ${SUBCAT_EXPR} AS sub_category
                FROM bo.monitoring_alerts ma
                JOIN ranked r ON r.device_id = ma.device_id
                WHERE ma.is_resolved = false
                ORDER BY ma.device_id, ma.fault_occurred_at DESC
            )
            SELECT
                r.device_id        AS "deviceId",
                l.sensor_type      AS "sensorType",
                l.sensor_location  AS "sensorLocation",
                l.farm_name        AS "farmName",
                l.pond_name        AS "pondName",
                l.category         AS "category",
                l.sub_category     AS "subCategory",
                r.major_open       AS "majorOpen",
                r.minor_open       AS "minorOpen",
                r.total_open       AS "totalOpen"
            FROM ranked r
            LEFT JOIN latest l ON l.device_id = r.device_id
            ORDER BY r.total_open DESC
        `;
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(`Error in getDashboardTopDevicesFromDB: ${error.message}`);
        throw error;
    }
};

// 11a) Postgres half — distinct farm IDs that have ever appeared in
export const getAllFarmIdsWithAlertsFromDB = async () => {
    try {
        const sql = `
            SELECT DISTINCT farm_id AS "farmId"
            FROM bo.monitoring_alerts
            WHERE NULLIF(TRIM(farm_id::text), '') IS NOT NULL
        `;
        const result = await pool.query(sql);
        return new Set(result.rows.map(r => r.farmId));
    } catch (error) {
        logger.error(`Error in getAllFarmIdsWithAlertsFromDB: ${error.message}`);
        throw error;
    }
};
