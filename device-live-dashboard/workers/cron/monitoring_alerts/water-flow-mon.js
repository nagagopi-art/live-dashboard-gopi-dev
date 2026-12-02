import 'dotenv/config';
import { getFeederDetailsByDeviceIdsFromDB } from '../../../interfaces/db/device.js';
import { pool } from '../../../interfaces/db/db_context.js';
import { logger } from '../../../interfaces/logger.js';
import { driver } from '../../../interfaces/db/neo4j_context.js';
import { pushAlertsToNATS, pushMonitoringAlertsToNATS } from '../../../interfaces/nats/publisher.js';
import { FAULT_CAUSE, FAULT_GROUP, SENSOR_TYPE } from '../../../enum.js';
export const processWaterFlowMonOfflinesAlerts = (async () => {
    try {   
        const sql = `
            select deviceid, type, disconnectedat from dc.devicestatus
            where type='WFM' and isonline=false and disconnectedat is not null and EXTRACT(EPOCH FROM (current_timestamp - disconnectedat)) / 60 > 15
            and deviceid not in (select deviceid from bo.monitoring_alerts where sensor_type='WaterLevelMon' and is_resolved=false)
            and disconnectedat >= (select coalesce(max(created_at),current_timestamp - interval '15 minutes') from bo.monitoring_alerts where sensor_type='WaterLevelMon' limit 1);
        `;
        let results = await pool.query(sql, [])
        if (results.rows.length > 0) {
            const deviceIds= results.rows.map((row) => row.deviceid);
            const feederDetails = await getFeederDetailsByDeviceIdsFromDB(deviceIds);
            for (const row of results.rows) {
                const feederDetail = feederDetails.find((detail) => detail.deviceId === row.deviceid);
                const {locationId="",locationName="",pondId="",pondName="",farmId="",farmName=""}=feederDetail||{};
                if (row.deviceid) {
                    await pushMonitoringAlertsToNATS({ 
                        deviceId: row.deviceid,
                        sensorType: SENSOR_TYPE.WATER_LEVEL_MON,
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
            logger.info(`Feeder offline alerts processed successfully...`);
        }
    } catch (error) {
        logger.error(error.message);
    }
});


const processLowRSSIResolvedAlerts = (async (currentTimestamp,lastRunAt) => {
    try {   
        //Resolved
        const sql = `
            with resolved_isses as (select ma.id,
                               min(wfmr.epoch_date) as "resolvedAt"
                        from bo.monitoring_alerts ma
                                 INNER JOIN iot.water_flow_mon_readings wfmr
                                            ON ma.device_id = wfmr.device_id and wfmr.epoch_date > ma.fault_occurred_at and
                                               wfmr.rssi > -75
                        where fault_cause = 'Low RSSI'
                          and is_resolved = false
                          and sensor_type='${SENSOR_TYPE.WATER_FLOW_MON}'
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

export const processWaterFlowMonAlerts = (async () => {
    try {   
        const lastRunAt = await getCronJobLastRun("water-flow-mon");
        const currentTimestamp = new Date().toISOString();
        await processWaterFlowMonOfflinesAlerts();

        //Save timestamp
        // await updateCronJobLastRun("water-flow-mon", currentTimestamp);
    } catch (error) {
        logger.error(error.message);
    }
})