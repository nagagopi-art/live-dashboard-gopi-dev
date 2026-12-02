import 'dotenv/config';
import { getCronJobLastRun, getFeederDetailsByDeviceIdsFromDB, getFeederDetailsByLocationsIdsFromDB, updateCronJobLastRun } from '../../../interfaces/db/device.js';
import { pool } from '../../../interfaces/db/db_context.js';
import { logger } from '../../../interfaces/logger.js';
import { driver } from '../../../interfaces/db/neo4j_context.js';
import { pushAlertsToNATS, pushMonitoringAlertsToNATS } from '../../../interfaces/nats/publisher.js';
import { CATEGORY, FAULT_CAUSE, FAULT_GROUP, SENSOR_TYPE, SUB_CATEGORY } from '../../../enum.js';
const processFeederOfflinesAlerts = (async (currentTimestamp, lastRunAt) => {
    try {

        // 1. Create new offline alerts (only if not already exists)
        const sql = `
            select deviceid, type, disconnectedat from dc.devicestatus
            where type in ('AF_FDC', 'AF_AX1_FDC') and isonline=false
            and deviceid not in (select device_id from bo.monitoring_alerts where sensor_type='feeder' and is_resolved=false and sub_category = 'Offline')
            and disconnectedat >= '${lastRunAt}' and disconnectedat <= '${currentTimestamp}';
        `;
        let results = await pool.query(sql, [])
        if (results.rows.length > 0) {
            const deviceIds = results.rows.map((row) => row.deviceid);
            const feederDetails = await getFeederDetailsByDeviceIdsFromDB(deviceIds);
            for (const row of results.rows) {
                const feederDetail = feederDetails.find((detail) => detail.deviceId === row.deviceid);
                const { locationId = "", locationName = "", pondId = "", pondName = "", farmId = "", farmName = "" } = feederDetail || {};
                if (row.deviceid) {
                    await pushMonitoringAlertsToNATS({
                        deviceId: row.deviceid,
                        sensorType: SENSOR_TYPE.FEEDER,
                        sensorLocationId: locationId,
                        sensorLocationName: locationName,
                        farmId: farmId,
                        farmName: farmName,
                        pondId: pondId,
                        pondName: pondName,
                        faultGroup: FAULT_GROUP.NETWORK_ALARMS,
                        faultCause: FAULT_CAUSE.OFFLINE,
                        category: CATEGORY.NETWORK,
                        subCategory: SUB_CATEGORY.OFFLINE,
                        faultOccurredAt: (new Date(row.disconnectedat)).toISOString(),
                    });
                }
            }
            logger.info(`Feeder offline alerts processed successfully...`);
        }

        // 2. Auto-resolve offline alerts when device comes back online
        const resolveSql = `
            UPDATE bo.monitoring_alerts
            SET
                is_resolved = true,
                resolved_by = 'Automatic',
                fault_resolved_at = ds.connectedat
            FROM dc.devicestatus ds
            WHERE bo.monitoring_alerts.device_id = ds.deviceid
                AND ds.isonline = true
                AND ds.connectedat > bo.monitoring_alerts.fault_occurred_at
                AND bo.monitoring_alerts.sensor_type = 'feeder'
                AND bo.monitoring_alerts.sub_category = 'OFFLINE'
                AND bo.monitoring_alerts.is_resolved = false;
        `;
        await pool.query(resolveSql, []);
        logger.info(`Feeder offline alerts resolved successfully...`);

    } catch (error) {
        logger.error(error.message);
    }
})

const processFeederLowRSSIAlerts = (async (currentTimestamp, lastRunAt) => {
    try {
        const sqlLowRSSI = `
           SELECT device_id AS "deviceid", MIN(epoch_date) AS "epochDate"
            FROM (
                SELECT device_id, epoch_date,
                CASE WHEN LAG(rssi, 1, null) OVER (PARTITION BY device_id ORDER BY epoch_date) > -75 AND rssi <= -75 THEN 1 ELSE 0 END AS new_entry
                FROM iot.feeder_readings where epoch_date >= '${lastRunAt}' and epoch_date <= '${currentTimestamp}'

            ) subquery
            WHERE new_entry = 1
            GROUP BY device_id;
        `;
        let results = await pool.query(sqlLowRSSI, [])
        if (results.rows.length > 0) {
            const deviceIds = results.rows.map((row) => row.deviceid);
            const feederDetails = await getFeederDetailsByDeviceIdsFromDB(deviceIds);
            for (const row of results.rows) {
                const feederDetail = feederDetails.find((detail) => detail.deviceId === row.deviceid);
                const { locationId = "", locationName = "", pondId = "", pondName = "", farmId = "", farmName = "" } = feederDetail || {};
                if (row.deviceid) {
                    await pushMonitoringAlertsToNATS({
                        deviceId: row.deviceid,
                        sensorType: SENSOR_TYPE.FEEDER,
                        sensorLocationId: locationId,
                        sensorLocationName: locationName,
                        farmId: farmId,
                        farmName: farmName,
                        pondId: pondId,
                        pondName: pondName,
                        faultGroup: FAULT_GROUP.NETWORK_ALARMS,
                        faultCause: FAULT_CAUSE.LowRSSI,
                        category: CATEGORY.NETWORK,
                        subCategory: SUB_CATEGORY.LOW_RSSI,
                        faultOccurredAt: row.epochDate
                    });
                }
            }
            logger.info(`Feeder low RSSI alerts processed successfully...`);

        }

    } catch (error) {
        logger.error(error.message);
    }
});


const processLowRSSIResolvedAlerts = (async (currentTimestamp, lastRunAt) => {
    try {
        //Resolved
        const sql = `
            with resolved_isses as (select ma.id,
                               min(fr.epoch_date) as "resolvedAt"
                        from bo.monitoring_alerts ma
                                 INNER JOIN iot.feeder_readings fr
                                            ON ma.device_id = fr.device_id and fr.epoch_date > ma.fault_occurred_at and
                                               fr.rssi > -75
                        where fault_cause = 'Low RSSI'
                          and is_resolved = false
                          and sensor_type='${SENSOR_TYPE.FEEDER}'
                          and fr.epoch_date > timestamptz('${lastRunAt}') - interval '1 hour' and fr.epoch_date <= timestamptz('${currentTimestamp}')
                        group by ma.id, ma.device_id, ma.fault_occurred_at)
            update bo.monitoring_alerts
                SET is_resolved=true,
                    resolved_by='Automatic',
                    fault_resolved_at=resolved_isses."resolvedAt"
                from resolved_isses where bo.monitoring_alerts.id=resolved_isses.id;

        `;
        let results = await pool.query(sql, [])
        logger.info(`Feeder low RSSI resolved alerts processed successfully...`);
    } catch (error) {
        logger.error(error.message);
    }
});


// Function to map fault codes to categories and subcategories
const getFaultCategoryAndSubCategory = (faultCode, isReboot, fdcFault) => {
    let category, subCategory;

    // Handle Device Reboot cases
    if (faultCode === "DR" && isReboot !== undefined) {
        category = CATEGORY.DEVICE_REBOOT;
        switch (isReboot) {
            case 0:
                subCategory = SUB_CATEGORY.UNKNOWN_REASON;
                break;
            case 1:
                subCategory = SUB_CATEGORY.POWER_ON_EVENT;
                break;
            case 2:
                subCategory = SUB_CATEGORY.EXTERNAL_TRIGGER;
                break;
            case 3:
                subCategory = SUB_CATEGORY.SYSTEM_REBOOT;
                break;
            case 4:
                subCategory = SUB_CATEGORY.EXCEPTION_PANIC;
                break;
            case 5:
                subCategory = SUB_CATEGORY.INTERRUPT_WATCHDOG;
                break;
            case 6:
                subCategory = SUB_CATEGORY.TASK_WATCHDOG;
                break;
            case 7:
                subCategory = SUB_CATEGORY.OTHER_WATCHDOGS;
                break;
            case 8:
                subCategory = SUB_CATEGORY.DEEP_SLEEP_WAKEUP;
                break;
            case 9:
                subCategory = SUB_CATEGORY.BROWNOUT_RESET;
                break;
            case 10:
                subCategory = SUB_CATEGORY.SDIO;
                break;
            default:
                subCategory = SUB_CATEGORY.UNKNOWN_REASON;
        }
    }
    // Handle FDS cases
    else if (faultCode === "FDS" && fdcFault !== undefined) {
        category = CATEGORY.FDS;
        switch (fdcFault) {
            case 2:
                subCategory = SUB_CATEGORY.SPINNER_MOTOR_OVER_CURRENT_FAULT;
                break;
            case 1:
                subCategory = SUB_CATEGORY.SPINNER_MOTOR_UNDER_CURRENT_FAULT;
                break;
            case 64:
                subCategory = SUB_CATEGORY.SPINNER_MOTOR_SHAFT_LOCK;
                break;
            case 4:
                subCategory = SUB_CATEGORY.AUGER_MOTOR_FAULT;
                break;
            case 32:
                subCategory = SUB_CATEGORY.CONTROLLER_RESTART;
                break;
            default:
                subCategory = faultCode; // fallback to fault code
        }
    }
    // Handle specific fault codes
    else {
        switch (faultCode) {
            case "SDC":
                category = CATEGORY.NETWORK;
                subCategory = SUB_CATEGORY.SOCKET_DISCONNECTED;
                break;
            case "FDC":
                category = CATEGORY.FDS;
                subCategory = SUB_CATEGORY.COMMUNICATION_FAULT;
                break;
            case "RFD":
                category = CATEGORY.FDS;
                subCategory = SUB_CATEGORY.REPEATED_FDS_FAULT;
                break;
            case "PFD":
                category = CATEGORY.FEEDING;
                subCategory = SUB_CATEGORY.PARTIAL_FEED_DISPENSE;
                break;
            case "FST":
                category = CATEGORY.FEEDING;
                subCategory = SUB_CATEGORY.FEED_STUCK;
                break;
            case "ICF":
                category = CATEGORY.CONFIG;
                subCategory = SUB_CATEGORY.INVALID_CONFIGURATION;
                break;
            case "LBT":
                category = CATEGORY.BATTERY;
                subCategory = SUB_CATEGORY.LOW_BATTERY;
                break;
            default:
                // For manual or other cases, use default mapping
                if (faultCode === "manual") {
                    category = CATEGORY.FEEDING;
                    subCategory = SUB_CATEGORY.FEED_NOT_DISPENSING;
                } else {
                    category = FAULT_GROUP.FAULT;
                    subCategory = faultCode;
                }
        }
    }

    return { category, subCategory };
};

const processFeederFaultAlerts = (async (currentTimestamp, lastRunAt) => {
    try {
        const sqlLowRSSI = `
          select location_id AS "locationId",fault_code AS "faultCode",device_id AS "deviceId",min(epoch_date) as "epochDate", is_reboot AS "isReboot", fdc_fault AS "fdcFault"
            from bo.sensor_faults sf
            where sensor_type = 'feeder' and fault_state=1 and epoch_date >= '${lastRunAt}' and epoch_date <= '${currentTimestamp}'
            group by location_id,fault_code,device_id, is_reboot, fdc_fault;
        `;

        let results = await pool.query(sqlLowRSSI, [])
        if (results.rows.length > 0) {
            const deviceIds = results.rows.map((row) => row.locationId);
            const feederDetails = await getFeederDetailsByLocationsIdsFromDB(deviceIds);
            for (const row of results.rows) {
                const feederDetail = feederDetails.find((detail) => detail.locationId === row.locationId);
                if (!feederDetail) continue;

                const { locationId, locationName = "", pondId = "", pondName = "", farmId = "", farmName = "" } = feederDetail;

                // Get the appropriate category and subcategory based on fault conditions
                const { category, subCategory } = getFaultCategoryAndSubCategory(row.faultCode, row.isReboot, row.fdcFault);

                if (row.locationId) {
                    await pushMonitoringAlertsToNATS({
                        deviceId: row.deviceId,
                        sensorType: SENSOR_TYPE.FEEDER,
                        sensorLocationId: locationId,
                        sensorLocationName: locationName,
                        farmId: farmId,
                        farmName: farmName,
                        pondId: pondId,
                        pondName: pondName,
                        faultGroup: FAULT_GROUP.FAULT,
                        faultCause: row.faultCode,
                        category: category,
                        subCategory: subCategory,
                        faultOccurredAt: row.epochDate
                    });
                }
            }
            logger.info(`Feeder fault alerts processed successfully...`);

        }

    } catch (error) {
        logger.error(error.message);
    }
});


const processFeederFaultResolvedAlerts = (async (currentTimestamp, lastRunAt) => {
    try {
        // Handle all fault type resolutions in a single query
        // Only resolve alerts if fault_state = 0 occurs within 10 minutes of fault_occurred_at
        const sql = `
            WITH resolved_faults AS (
                SELECT 
                    ma.id, 
                    ma.sensor_location_id,
                    MIN(sf.epoch_date) as "resolvedAt"
                FROM bo.monitoring_alerts ma
                INNER JOIN bo.sensor_faults sf 
                    ON sf.location_id = ma.sensor_location_id 
                    AND (ma.fault_cause = sf.fault_code AND sf.fault_state = 0)
                    AND sf.epoch_date > ma.fault_occurred_at 
                    AND EXTRACT(EPOCH FROM (sf.epoch_date - ma.fault_occurred_at)) / 60 <= 10
                WHERE 
                    ma.sensor_type = 'feeder'
                    AND sf.sensor_type = 'feeder'
                    AND ma.fault_group = 'Fault'
                    AND ma.is_resolved = false
                GROUP BY ma.id, ma.sensor_location_id
            )
            UPDATE bo.monitoring_alerts
            SET 
                is_resolved = true,
                resolved_by = 'Automatic',
                fault_resolved_at = rf."resolvedAt"
            FROM resolved_faults rf 
            WHERE bo.monitoring_alerts.id = rf.id
        `;
        let results = await pool.query(sql, [])
        logger.info(`Feeder fault resolved alerts processed successfully (within 10 minutes)...`);
    } catch (error) {
        logger.error(error.message);
    }
});

export const processFeederAlerts = (async () => {
    try {
        const lastRunAt = await getCronJobLastRun("feeder");
        const currentTimestamp = new Date().toISOString();
        await Promise.all([
            processFeederOfflinesAlerts(currentTimestamp, lastRunAt),
            processDeviceUptimeTracking(currentTimestamp, lastRunAt),
            // processFeederLowRSSIAlerts(currentTimestamp, lastRunAt),
            // processLowRSSIResolvedAlerts(currentTimestamp, lastRunAt),
            // processFeederFaultAlerts(currentTimestamp, lastRunAt),
            // processFeederFaultResolvedAlerts(currentTimestamp, lastRunAt)
        ]);


        //Save timestamp
        await updateCronJobLastRun("feeder", currentTimestamp);
    } catch (error) {
        logger.error(error.message);
    }
})



const processDeviceUptimeTracking = async (currentTimestamp, lastRunAt) => {
    try {
        // 1. Handle devices that came online - create new entries
        // Self-healing: Checks ALL currently online devices that don't have an open session
        const onlineDevicesSql = `
            SELECT 
                ds.deviceid,
                ds.type,
                ds.connectedat
            FROM dc.devicestatus ds
            WHERE ds.isonline = true
                -- No time window check here: catch any device that is online but missing from our log
                AND NOT EXISTS (
                    SELECT 1 FROM dc.device_uptime_log dul
                    WHERE dul.device_id = ds.deviceid 
                        AND dul.online_to IS NULL
                );
        `;

        const onlineResults = await pool.query(onlineDevicesSql, []);

        if (onlineResults.rows.length > 0) {
            const deviceIds = onlineResults.rows.map(row => row.deviceid);
            const feederDetails = await getFeederDetailsByDeviceIdsFromDB(deviceIds);

            for (const row of onlineResults.rows) {
                const feederDetail = feederDetails.find(detail => detail.deviceId === row.deviceid);
                const {
                    locationId = "",
                    locationName = "",
                    zoneId = "",
                    pondId = "",
                    pondName = "",
                    farmId = "",
                    farmName = ""
                } = feederDetail || {};

                // Insert new uptime log entry
                const insertSql = `
                    INSERT INTO dc.device_uptime_log (
                        device_id, 
                        device_type, 
                        location_id, 
                        location_name,
                        zone_id,
                        pond_id, 
                        pond_name, 
                        farm_id, 
                        farm_name, 
                        online_from
                    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                `;

                await pool.query(insertSql, [
                    row.deviceid,
                    row.type,
                    locationId,
                    locationName,
                    zoneId,
                    pondId,
                    pondName,
                    farmId,
                    farmName,
                    row.connectedat
                ]);
            }

            logger.info(`Device uptime tracking: ${onlineResults.rows.length} devices synced as online`);
        }

        // 2. Handle devices that went offline - update existing entries
        // Self-healing: Checks ALL currently offline devices that still have an open session
        const offlineDevicesSql = `
            SELECT 
                ds.deviceid,
                ds.type,
                ds.disconnectedat
            FROM dc.devicestatus ds
            WHERE ds.isonline = false
                -- No time window check here: catch any device that is offline but still marked open in our log
                AND EXISTS (
                    SELECT 1 FROM dc.device_uptime_log dul
                    WHERE dul.device_id = ds.deviceid 
                        AND dul.online_to IS NULL
                );
        `;

        const offlineResults = await pool.query(offlineDevicesSql, []);

        if (offlineResults.rows.length > 0) {
            for (const row of offlineResults.rows) {
                // Update the most recent open entry for this device
                const updateSql = `
                    UPDATE dc.device_uptime_log
                    SET 
                        online_to = $1,
                        duration_seconds = EXTRACT(EPOCH FROM ($1::timestamptz - online_from)),
                        updated_at = NOW()
                    WHERE device_id = $2 
                        AND online_to IS NULL
                        AND id = (
                            SELECT id FROM dc.device_uptime_log
                            WHERE device_id = $2 AND online_to IS NULL
                            ORDER BY online_from DESC
                            LIMIT 1
                        )
                `;

                await pool.query(updateSql, [row.disconnectedat, row.deviceid]);
            }

            logger.info(`Device uptime tracking: ${offlineResults.rows.length} devices went offline`);
        }

    } catch (error) {
        logger.error(`Error in processDeviceUptimeTracking: ${error.message}`);
    }
};