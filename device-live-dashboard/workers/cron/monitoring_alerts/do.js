import 'dotenv/config';
import { getCronJobLastRun, getDoDetailsByDeviceIdsFromDB, updateCronJobLastRun } from '../../../interfaces/db/device.js';
import { pool } from '../../../interfaces/db/db_context.js';
import { logger } from '../../../interfaces/logger.js';
import { pushMonitoringAlertsToNATS } from '../../../interfaces/nats/publisher.js';
import { FAULT_CAUSE, FAULT_GROUP, LOW_DO_THRESHOLD, SENSOR_TYPE } from '../../../enum.js';
const processDOOfflinesAlerts = (async (currentTimestamp,lastRunAt) => {
    try {   
       
        //Offlines
        const sql = `
            select deviceid, type, disconnectedat from dc.devicestatus
            where type='DO' and isonline=false and disconnectedat is not null and EXTRACT(EPOCH FROM (current_timestamp - disconnectedat)) / 60 > 15
            and deviceid not in (select deviceid from bo.monitoring_alerts where sensor_type='do' and is_resolved=false)
            and disconnectedat >= '${lastRunAt}' and disconnectedat <= '${currentTimestamp}';
        `;
        let results = await pool.query(sql, [])
        if (results.rows.length > 0) {
            const deviceIds= results.rows.map((row) => row.deviceid);
            const doDetails = await getDoDetailsByDeviceIdsFromDB(deviceIds);
            for (const row of results.rows) {
                const doDetail = doDetails.find((detail) => detail.deviceId === row.deviceid);
                const {locationId="",locationName="",pondId="",pondName="",farmId="",farmName=""}=doDetail||{};
                if (row.deviceid) {
                    await pushMonitoringAlertsToNATS({ 
                        deviceId: row.deviceid,
                        sensorType: SENSOR_TYPE.DO,
                        sensorLocationId:locationId,
                        sensorLocationName:locationName,
                        farmId:farmId,
                        farmName:farmName,
                        pondId:pondId,
                        pondName:pondName,
                        faultGroup: FAULT_GROUP.NETWORK_ALARMS,
                        faultCause:FAULT_CAUSE.OFFLINE,
                        faultOccurredAt: (new Date(row.disconnectedat)).toISOString(), 
                        });
                }
            }
            logger.info(`DO offline alerts processed successfully...`);
        }
    } catch (error) {
        logger.error(error.message);
    }
})


const processDOLowRSSIAlerts = (async (currentTimestamp,lastRunAt) => {
    try {   
        const sqlLowRSSI = `
           SELECT device_id AS "deviceid", MIN(epoch_date) AS "epochDate"
            FROM (
                SELECT device_id, epoch_date,
                CASE WHEN LAG(rssi, 1, null) OVER (PARTITION BY device_id ORDER BY epoch_date) > -75 AND rssi <= -75 THEN 1 ELSE 0 END AS new_entry
                FROM iot.do where epoch_date >= '${lastRunAt}' and epoch_date <= '${currentTimestamp}'

            ) subquery
            WHERE new_entry = 1
            GROUP BY device_id;
        `;
        let results = await pool.query(sqlLowRSSI, [])
        if (results.rows.length > 0) {
            const deviceIds= results.rows.map((row) => row.deviceid);
            const doDetails = await getDoDetailsByDeviceIdsFromDB(deviceIds);
            for (const row of results.rows) {
                const doDetail = doDetails.find((detail) => detail.deviceId === row.deviceid);
                    const {locationId="",locationName="",pondId="",pondName="",farmId="",farmName=""}=doDetail||{};
                    if (row.deviceid) {
                        await pushMonitoringAlertsToNATS({ 
                            deviceId: row.deviceid,
                            sensorType: SENSOR_TYPE.DO,
                            sensorLocationId:locationId,
                            sensorLocationName:locationName,
                            farmId:farmId,
                            farmName:farmName,
                            pondId:pondId,
                            pondName:pondName,
                            faultGroup: FAULT_GROUP.NETWORK_ALARMS,
                            faultCause:FAULT_CAUSE.LowRSSI,
                            faultOccurredAt: row.epochDate 
                            });
                    }
                }
                logger.info(`DO low RSSI alerts processed successfully...`);
            
        }

    } catch (error) {
        logger.error(error.message);
    }
})


const processLowRSSIResolvedAlerts = (async (currentTimestamp,lastRunAt) => {
    try {   
        //Resolved
        const sql = `
            with resolved_isses as (select ma.id,
                               min("do".epoch_date) as "resolvedAt"
                        from bo.monitoring_alerts ma
                                 INNER JOIN iot.do "do"
                                            ON ma.device_id = "do".device_id and "do".epoch_date > ma.fault_occurred_at and
                                               "do".rssi > -75
                        where fault_cause = 'Low RSSI'
                          and is_resolved = false
                          and sensor_type='${SENSOR_TYPE.DO}'
                          and "do".epoch_date > timestamptz('${lastRunAt}') - interval '1 hour' and "do".epoch_date <= timestamptz('${currentTimestamp}')
                        group by ma.id, ma.device_id, ma.fault_occurred_at)
            update bo.monitoring_alerts
                SET is_resolved=true,
                    resolved_by='Automatic',
                    fault_resolved_at=resolved_isses."resolvedAt"
                from resolved_isses where bo.monitoring_alerts.id=resolved_isses.id;

        `;
        let results = await pool.query(sql, [])
        logger.info(`DO low RSSI resolved alerts processed successfully...`);
    } catch (error) {
        logger.error(error.message);
    }
})


const processDoFaultResolvedAlerts = (async (currentTimestamp, lastRunAt) => {
    try {
        //Resolved
        const sql = `
              with resolved_isses as (select ma.id, ma.sensor_location_id, min(d.epoch_date) as "resolvedAt"
                          from bo.monitoring_alerts ma
                                   INNER JOIN iot.do d ON d.pond_id = ma.pond_id and
                                                                     d.epoch_date > ma.fault_occurred_at and
                                                                     d.do > ${LOW_DO_THRESHOLD}
                            where ma.sensor_type = 'do'
                            and fault_group = 'Fault'
                            and ma.is_resolved = false
                          and d.epoch_date > timestamptz('${lastRunAt}') - interval '1 hour' and d.epoch_date <= timestamptz('${currentTimestamp}')
                          group by ma.id, ma.sensor_location_id, ma.fault_occurred_at)
            update bo.monitoring_alerts
                SET is_resolved=true,
                    resolved_by='Automatic',
                    fault_resolved_at=resolved_isses."resolvedAt"
                from resolved_isses where bo.monitoring_alerts.id=resolved_isses.id;

        `;
        let results = await pool.query(sql, [])
        logger.info(`DO fault resolved alerts processed successfully...`);
    } catch (error) {
        logger.error(error.message);
    }
});

export const processDOAlerts = (async () => {
    try {   
        const lastRunAt = await getCronJobLastRun("DO");
        const currentTimestamp = new Date().toISOString();
        await Promise.all([
            processDOOfflinesAlerts(currentTimestamp,lastRunAt),
            processDOLowRSSIAlerts(currentTimestamp,lastRunAt),
            processLowRSSIResolvedAlerts(currentTimestamp,lastRunAt),
            processDoFaultResolvedAlerts(currentTimestamp,lastRunAt)
        ]);

        //Save timestamp
        await updateCronJobLastRun("DO", currentTimestamp);
    } catch (error) {
        logger.error(error.message);
    }
})