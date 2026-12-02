import 'dotenv/config';
import { pool } from '../../../interfaces/db/db_context.js';
import { logger } from '../../../interfaces/logger.js';
export const processOnlineAlerts = (async () => {
    try {   
        const sql = `
            with back_online AS (select ma.id, device_id, connectedat
                     from bo.monitoring_alerts ma
                              INNER JOIN dc.devicestatus ds ON ma.device_id = ds.deviceid
                     where ma.fault_cause = 'Offline'
                       and ds.isonline = true)
            update bo.monitoring_alerts
            set is_resolved= true,
                fault_resolved_at=connectedat,
                resolved_by='Automatic'
            from back_online
            where back_online.id = bo.monitoring_alerts.id;
        `;
        await pool.query(sql, [])
        logger.info(`Online alerts processed successfully...`);
    } catch (error) {
        logger.error(error.message);
    }
});