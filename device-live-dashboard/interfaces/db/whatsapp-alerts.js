import { pool } from './db_context.js';
import { logger } from '../logger.js';

export const getLastWhatsAppAlert = async (deviceId) => {
    const client = await pool.connect();
    try {
        const query = `
            SELECT device_id, device_type, farm_id, pond_id, alert_type, whatsapp_message, created_at
            FROM dc.whatsapp_sensor_alerts 
            WHERE device_id = $1 
            ORDER BY created_at DESC 
            LIMIT 1
        `;
        const result = await client.query(query, [deviceId]);
        return result.rows.length > 0 ? result.rows[0] : null;
    } catch (error) {
        logger.error('Error getting last WhatsApp alert:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const insertWhatsAppAlert = async (alertData) => {
    const client = await pool.connect();
    try {
        const query = `
            INSERT INTO dc.whatsapp_sensor_alerts 
            (device_id, device_type, farm_id, pond_id, alert_type, whatsapp_message) 
            VALUES ($1, $2, $3, $4, $5, $6) 
            RETURNING *
        `;
        const values = [
            alertData.deviceId,
            alertData.deviceType,
            alertData.farmId,
            alertData.pondId,
            alertData.alertType,
            alertData.whatsappMessage
        ];
        const result = await client.query(query, values);
        return result.rows[0];
    } catch (error) {
        logger.error('Error inserting WhatsApp alert:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const shouldSendWhatsAppAlert = async (deviceId, alertType) => {
    try {
        const lastAlert = await getLastWhatsAppAlert(deviceId);
        if (!lastAlert) {
            return true; // No previous alert, send this one
        }
        // Send alert only if the alert type is different from the last one
        return lastAlert.alert_type !== alertType;
    } catch (error) {
        logger.error('Error checking if should send WhatsApp alert:', error);
        // In case of error, default to sending the alert
        return true;
    }
};

export const shouldSendWhatsAppAlertsBulk = async (deviceAlerts) => {
    try {
        if (deviceAlerts.length === 0) {
            return {};
        }

        const deviceIds = deviceAlerts.map(d => d.deviceId);

        const query = `
            SELECT DISTINCT ON (device_id) device_id, alert_type, created_at
            FROM dc.whatsapp_sensor_alerts 
            WHERE device_id = ANY($1)
            ORDER BY device_id, created_at DESC
        `;

        const result = await pool.query(query, [deviceIds]);
        const lastAlerts = {};
        result.rows.forEach(row => {
            lastAlerts[row.device_id] = row.alert_type;
        });

        const shouldSendMap = {};
        deviceAlerts.forEach(({ deviceId, alertType }) => {
            const lastAlertType = lastAlerts[deviceId];
            shouldSendMap[deviceId] = !lastAlertType || lastAlertType !== alertType;
        });

        return shouldSendMap;
    } catch (error) {
        logger.error('Error checking bulk WhatsApp alerts:', error);
        // In case of error, default to sending all alerts
        const defaultMap = {};
        deviceAlerts.forEach(({ deviceId }) => {
            defaultMap[deviceId] = true;
        });
        return defaultMap;
    }
};

export const insertWhatsAppAlertsBulk = async (alertsData) => {
    try {
        if (alertsData.length === 0) {
            return [];
        }

        const query = `
            INSERT INTO dc.whatsapp_sensor_alerts 
            (device_id, device_type, farm_id, pond_id, alert_type, whatsapp_message) 
            VALUES ` + alertsData.map(x => {
            return `('${x.deviceId}', '${x.deviceType}', '${x.farmId}', '${x.pondId}', '${x.alertType}', '${x.whatsappMessage.replace(/'/g, "''")}')`;
        }).join(', ');

        const result = await pool.query(query, []);
        return result.rows;
    } catch (error) {
        logger.error('Error bulk inserting WhatsApp alerts:', error);
        throw error;
    }
};