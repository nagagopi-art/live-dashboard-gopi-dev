import 'dotenv/config';
import { getCronJobLastRun, getHydrophoneDetailsByDeviceIdsFromDB } from '../../../interfaces/db/device.js';
import { pool } from '../../../interfaces/db/db_context.js';
import { logger } from '../../../interfaces/logger.js';
import { driver } from '../../../interfaces/db/neo4j_context.js';
import { pushMonitoringAlertsToNATS } from '../../../interfaces/nats/publisher.js';
import { FAULT_CAUSE, FAULT_GROUP, SENSOR_TYPE } from '../../../enum.js';
export const processHydrophoneOfflinesAlerts = (async () => {
    try {   
        const sql = `
            select deviceid, type, disconnectedat from dc.devicestatus
            where type='FM' and isonline=false and disconnectedat is not null and EXTRACT(EPOCH FROM (current_timestamp - disconnectedat)) / 60 > 15
            and deviceid not in (select deviceid from bo.monitoring_alerts where sensor_type='hydrophone' and is_resolved=false)
            and disconnectedat >= (select coalesce(max(created_at),current_timestamp - interval '15 minutes') from bo.monitoring_alerts where sensor_type='hydrophone' limit 1);
        `;
        let results = await pool.query(sql, [])
        if (results.rows.length > 0) {
            const deviceIds= results.rows.map((row) => row.deviceid);
            const hydrophoneDetails = await getHydrophoneDetailsByDeviceIdsFromDB(deviceIds);
            for (const row of results.rows) {
                const hydrophoneDetail = hydrophoneDetails.find((detail) => detail.deviceId === row.deviceid);
                const {hpl="",hplName="",pondId="",pondName="",farmId="",farmName=""}=hydrophoneDetail||{};
                if (row.deviceid) {
                    await pushMonitoringAlertsToNATS({ 
                        deviceId: row.deviceid,
                        sensorType: SENSOR_TYPE.HYDROPHONE,
                        sensorLocationId:hpl,
                        sensorLocationName:hplName,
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
            logger.info(`Hydrophone offline alerts processed successfully...`);
        }
    } catch (error) {
        logger.error(error.message);
    }
});

export const processHydrophoneAlerts = (async () => {
    try {   
        const lastRunAt = await getCronJobLastRun("hydrophone");
        const currentTimestamp = new Date().toISOString();
        await processHydrophoneOfflinesAlerts();

        //Save timestamp
        // await updateCronJobLastRun("hydrophone", currentTimestamp);
    } catch (error) {
        logger.error(error.message);
    }
})
