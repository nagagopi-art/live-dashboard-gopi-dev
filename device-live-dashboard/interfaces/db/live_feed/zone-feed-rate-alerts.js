import { pool } from '../db_context.js';
import { logger } from '../../logger.js';

export const getLastFeedRateAlertByZone = async (zoneId) => {
    const client = await pool.connect();
    try {
        const query = `
            SELECT zone_id, farm_id, pond_id, alert_type, feed_rate, min_feed_rate, max_feed_rate, 
                   whatsapp_message, is_resolved, created_at, resolved_at
            FROM dc.zone_feed_rate_alerts 
            WHERE zone_id = $1 
            ORDER BY created_at DESC 
            LIMIT 1
        `;
        const result = await client.query(query, [zoneId]);
        return result.rows.length > 0 ? result.rows[0] : null;
    } catch (error) {
        logger.error('Error getting last feed rate alert for zone:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const getActiveFeedRateAlertByZone = async (zoneId) => {
    const client = await pool.connect();
    try {
        const query = `
            SELECT zone_id, farm_id, pond_id, alert_type, feed_rate, min_feed_rate, max_feed_rate, 
                   whatsapp_message, is_resolved, created_at, resolved_at
            FROM dc.zone_feed_rate_alerts 
            WHERE zone_id = $1 AND is_resolved = false
            ORDER BY created_at DESC 
            LIMIT 1
        `;
        const result = await client.query(query, [zoneId]);
        return result.rows.length > 0 ? result.rows[0] : null;
    } catch (error) {
        logger.error('Error getting active feed rate alert for zone:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const insertFeedRateAlert = async (alertData) => {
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
            alertData.feedRate,
            alertData.minFeedRate,
            alertData.maxFeedRate,
            alertData.whatsappMessage
        ];
        const result = await client.query(query, values);
        return result.rows[0];
    } catch (error) {
        logger.error('Error inserting feed rate alert:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const resolveAllFeedRateAlertsForZone = async (zoneId) => {
    const client = await pool.connect();
    try {
        const query = `
            UPDATE dc.zone_feed_rate_alerts 
            SET is_resolved = true, resolved_at = NOW()
            WHERE zone_id = $1 AND is_resolved = false
            RETURNING *
        `;
        const result = await client.query(query, [zoneId]);
        return result.rowCount;
    } catch (error) {
        logger.error('Error resolving feed rate alerts for zone:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const shouldSendFeedRateAlert = async (zoneId, alertType) => {
    try {
        const activeAlert = await getActiveFeedRateAlertByZone(zoneId);
        
        // If there's an active alert of the same type, don't send again
        if (activeAlert && activeAlert.alert_type === alertType) {
            return false;
        }
        
        // Otherwise, send the alert
        return true;
    } catch (error) {
        logger.error('Error checking if should send feed rate alert:', error);
        // In case of error, default to sending the alert
        return true;
    }
};
