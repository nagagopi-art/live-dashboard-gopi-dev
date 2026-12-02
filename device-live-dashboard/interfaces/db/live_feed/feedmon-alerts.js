import { pool } from '../db_context.js';
import { logger } from '../../logger.js';

export const getActiveFeedMonAlertByZoneAndType = async (zoneId, alertType) => {
    const client = await pool.connect();
    try {
        const query = `
            SELECT zone_id, farm_id, pond_id, alert_type, feed_rate, min_feed_rate, max_feed_rate,
                   whatsapp_message, is_resolved, created_at, resolved_at
            FROM dc.zone_feed_rate_alerts
            WHERE zone_id = $1 AND alert_type = $2 AND is_resolved = false
            ORDER BY created_at DESC
            LIMIT 1
        `;
        const result = await client.query(query, [zoneId, alertType]);
        return result.rows.length > 0 ? result.rows[0] : null;
    } catch (error) {
        logger.error(`Error getting active feedmon alert (${alertType}) for zone ${zoneId}:`, error);
        throw error;
    } finally {
        client.release();
    }
};

export const insertFeedMonAlert = async (alertData) => {
    const client = await pool.connect();
    try {
        const query = `
            INSERT INTO dc.zone_feed_rate_alerts
            (zone_id, farm_id, pond_id, hydrophone_location_id, farm_name, pond_name,
             hydrophone_location_name, alert_type, feed_rate, min_feed_rate, max_feed_rate,
             whatsapp_message, is_resolved)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, false)
            RETURNING *
        `;
        const values = [
            alertData.zoneId,
            alertData.farmId,
            alertData.pondId,
            alertData.hydrophoneLocationId,
            alertData.farmName,
            alertData.pondName,
            alertData.hydrophoneLocationName,
            alertData.alertType,
            alertData.currentValue ?? null,
            alertData.minValue ?? null,
            alertData.maxValue ?? null,
            alertData.message
        ];
        const result = await client.query(query, values);
        return result.rows[0];
    } catch (error) {
        logger.error(`Error inserting feedmon alert (${alertData.alertType}) for zone ${alertData.zoneId}:`, error);
        throw error;
    } finally {
        client.release();
    }
};

export const resolveFeedMonAlert = async (zoneId, alertType) => {
    const client = await pool.connect();
    try {
        const query = `
            UPDATE dc.zone_feed_rate_alerts
            SET is_resolved = true, resolved_at = NOW()
            WHERE zone_id = $1 AND alert_type = $2 AND is_resolved = false
            RETURNING *
        `;
        const result = await client.query(query, [zoneId, alertType]);
        return result.rowCount;
    } catch (error) {
        logger.error(`Error resolving feedmon alert (${alertType}) for zone ${zoneId}:`, error);
        throw error;
    } finally {
        client.release();
    }
};

export const shouldSendFeedMonAlert = async (zoneId, alertType) => {
    try {
        const activeAlert = await getActiveFeedMonAlertByZoneAndType(zoneId, alertType);
        return activeAlert === null;
    } catch (error) {
        logger.error(`Error checking feedmon alert status (${alertType}) for zone ${zoneId}:`, error);
        return true; // default to sending on error
    }
};
