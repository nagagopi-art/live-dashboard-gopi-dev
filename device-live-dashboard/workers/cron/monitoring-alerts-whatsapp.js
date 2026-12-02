import 'dotenv/config';
import { logger } from "../../interfaces/logger.js";
import { formatInTimeZone } from 'date-fns-tz';
import { createWhatsAppAlertToDB } from '../../interfaces/db/alerts.js';
import { sendWhatsAappAlert } from '../../interfaces/sendNotification.cjs';
import { pool } from '../../interfaces/db/db_context.js';

// Hardcoded farm IDs for monitoring alerts WhatsApp report
// Add more farm IDs here as needed
const MONITORING_ALERT_FARM_IDS = [
    'HLSXk3btL4c50-kppOOE0',  // TODO: Replace with actual farm ID
    'bf174e3f-5279-484c-a1ba-3d9b4463577f',   // TODO: Replace with actual farm ID
    'uXGj-Y7rqtYmriLFKBelz'
];

// Sub categories to exclude from WhatsApp alerts
const EXCLUDED_SUB_CATEGORIES = [
    'Controller Restart',
    'Socket Disconnected',
    'Power on Event',
    'Power On Event',
    'Interrupt Watchdog',
    'Interrupt WatchDog',
    'System Reboot',
    'Communication Fault'
];

/**
 * Get relative time string (e.g., "5 mins ago", "1 hr ago")
 */
const getTimeAgo = (date) => {
    const now = new Date();
    const diffMs = now - date;
    const diffMins = Math.floor(diffMs / 60000);
    const diffHrs = Math.floor(diffMins / 60);
    if (diffMins < 1) return 'Just now';
    if (diffMins === 1) return '1 min ago';
    if (diffMins < 60) return `${diffMins} mins ago`;
    if (diffHrs === 1) return '1 hr ago';
    return `${diffHrs} hrs ago`;
};

/**
 * Get monitoring alerts from the last 15 minutes
 */
const getRecentMonitoringAlerts = async () => {
    try {
        const sql = `
            SELECT 
                pond_name AS "pondName",
                device_id AS "deviceId",
                sensor_location AS "sensorLocation",
                sub_category AS "subCategory",
                CASE 
                    WHEN fault_value = '' THEN NULL
                    ELSE ROUND(CAST(fault_value AS NUMERIC), 2)
                END AS "faultValue",
                fault_occurred_at AS "faultOccurredAt",
                farm_id AS "farmId",
                farm_name AS "farmName",
                sensor_type AS "sensorType",
                category AS "category"
            FROM bo.monitoring_alerts 
            WHERE fault_occurred_at >= NOW() - INTERVAL '15 minutes'
            AND is_resolved = false AND sensor_type != 'hydrophone'
            ORDER BY fault_occurred_at DESC
        `;
        const result = await pool.query(sql, []);
        // Strip trailing zeros from fault values
        const rows = result.rows.map(row => ({
            ...row,
            faultValue: row.faultValue != null ? parseFloat(row.faultValue) : row.faultValue
        }));
        return rows;
    } catch (error) {
        console.error(`Error fetching recent monitoring alerts:`, error);
        logger.error(`Error fetching recent monitoring alerts: ${error.message}`);
        throw error;
    }
};

/**
 * Prepare HTML message for monitoring alerts table
 * @param {Array} alerts - Array of alert objects
 */
const prepareMonitoringAlertsMessage = (alerts) => {
    return `<!DOCTYPE html>
    <html lang="en" data-bs-theme="dark">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width,initial-scale=1.0">
        <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css" integrity="sha384-QWTKZyjpPEjISv5WaRU9OFeRpok6YctnYmDr5pNlyT2bRjXh0JMhjY6hW+ALEwIH" crossorigin="anonymous">
        <style>
            .table-danger {
                background-color: #cc0000 !important; 
            }
            .table-warning {
                background-color: #FFA500 !important;
            }
        </style>
    </head>
    <body class="bg-dark">
        <div class="table-responsive overflow-auto p-2">
            <table class="table table-dark table-sm table-bordered w-auto">
                <thead>
                    <tr>
                        <th>Farm</th>
                        <th>Pond</th>
                        <th>Device</th>
                        <th>Issue</th>
                        <th>Value</th>
                        <th>Raised At</th>
                    </tr>
                </thead>
                <tbody class="text-center">
                    ${alerts.map(alert => `
                        <tr>
                            <td>${alert.farmName || '-'}</td>
                            <td>${alert.pondName || '-'}</td>
                            <td>${alert.sensorLocation || alert.deviceId || '-'}</td>
                            <td class="table-warning">${alert.subCategory || '-'}</td>
                            <td class="fw-bold">${alert.faultValue || '-'}</td>
                            <td>${alert.faultOccurredAt ? getTimeAgo(new Date(alert.faultOccurredAt)) : '-'}</td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        </div>
    </body>
    </html>`;
};

/**
 * Generate image from HTML using cloud function
 */
const generateImage = async (html, destinationPath) => {
    try {
        const generateImageResponse = await fetch('https://asia-south1-nextaqua-22991.cloudfunctions.net/uploadContentToCloudStorage', {
            method: 'post',
            body: JSON.stringify({
                content: html,
                destinationPath: destinationPath
            }),
            headers: { 'Content-Type': 'application/json' }
        });
        const response = await generateImageResponse.json();
        return response.fileUrl;
    } catch (error) {
        logger.error(`Error generating image: ${error.message}`);
        return "";
    }
};

/**
 * Main function to check last 15 mins monitoring alerts and send WhatsApp alerts
 */
export const monitoringAlertsWhatsApp = async ({ timezone = process.env.TZ || "Asia/Kolkata", date = new Date(), farmId = null, isCron = true }) => {
    try {
        console.log(`[${new Date().toISOString()}] monitoringAlertsWhatsApp triggered`);

        // Get recent monitoring alerts
        const alerts = await getRecentMonitoringAlerts();

        if (alerts.length === 0) {
            console.log('No monitoring alerts in the last 15 minutes');
            return { success: true, message: 'No alerts to send' };
        }

        // Filter by hardcoded farm IDs and exclude certain sub categories
        let filteredAlerts = alerts.filter(alert =>
            MONITORING_ALERT_FARM_IDS.includes(alert.farmId) &&
            !EXCLUDED_SUB_CATEGORIES.includes(alert.subCategory)
        );

        if (filteredAlerts.length === 0) {
            console.log('No monitoring alerts matching the filter');
            return { success: true, message: 'No alerts to send' };
        }

        // Get unique farms
        const uniqueFarms = [...new Set(filteredAlerts.map(a => a.farmId))];
        const isMultipleFarms = uniqueFarms.length > 1;
        const farmNames = [...new Set(filteredAlerts.map(a => a.farmName || 'Unknown Farm'))];

        const todaysDate = formatInTimeZone(date, timezone, "dd-MM-yyyy");
        const currentTime = formatInTimeZone(date, timezone, "HH:mm");

        // Generate single HTML table for all alerts
        const html = prepareMonitoringAlertsMessage(filteredAlerts);
        // Generate image
        const destinationPath = `monitoring-alerts/${todaysDate}`;
        const imageUrl = await generateImage(html, destinationPath);
        console.log(`Generated image: ${imageUrl}`);

        // Prepare summary message
        const categoryCounts = {};
        filteredAlerts.forEach(alert => {
            const cat = alert.subCategory || 'Other';
            categoryCounts[cat] = (categoryCounts[cat] || 0) + 1;
        });

        const summaryLines = Object.entries(categoryCounts)
            .map(([cat, count]) => `• ${cat}: ${count}`)
            .join('\n');

        const farmLabel = isMultipleFarms ? farmNames.join(', ') : farmNames[0];
        const message = `
🚨 Monitoring Alerts - ${farmLabel}
📅 ${todaysDate} ${currentTime}
📊 Total Alerts: ${filteredAlerts.length}

${summaryLines}
        `.trim();
        console.log(`Message:`, message);

        // Save to DB
        const whatsappAlertPhoneNumber = process.env.MONITORING_ALERT_PHONE_NUMBER;
        // const whatsappAlert = await createWhatsAppAlertToDB(uniqueFarms[0], 'monitoring_alerts', 'ALL', imageUrl, message, whatsappAlertPhoneNumber || '');

        // Send WhatsApp alert
        if (imageUrl && whatsappAlertPhoneNumber && isCron) {
            const phoneNumbers = whatsappAlertPhoneNumber.split(',');
            const bodyValues = [
                "Team",
                "last 15",
                `${filteredAlerts.length}`,
                farmLabel
            ];
            console.log("WhatsApp body values:", bodyValues);
            await Promise.all(phoneNumbers.map((phoneNumber) => {
                return sendWhatsAappAlert(
                    phoneNumber.trim(),
                    `Monitoring Alerts - ${farmLabel}`,
                    imageUrl,
                    bodyValues,
                    'device_alerts_report_sample'
                );
            }));
            console.log(`WhatsApp alert sent`);
        }

        const result = {
            alertCount: filteredAlerts.length,
            farmCount: uniqueFarms.length,
            farms: farmNames,
            imageUrl,
        };

        console.log(`Monitoring alerts WhatsApp completed. Total alerts: ${filteredAlerts.length}, Farms: ${uniqueFarms.length}`);
        return { success: true, result };

    } catch (error) {
        logger.error(`Error in monitoringAlertsWhatsApp: ${error.message}`);
        console.log(error.message);
        return { success: false, error: error.message };
    }
};

/**
 * Check and retry monitoring alerts WhatsApp if not sent recently
 */
export const checkAndRetryMonitoringAlertsWhatsApp = async (timezone = process.env.TZ || "Asia/Kolkata") => {
    try {
        console.log(`[${new Date().toISOString()}] checkAndRetryMonitoringAlertsWhatsApp triggered`);
        const sql = `
            SELECT 
                NOT EXISTS (
                    SELECT 1
                    FROM bo.whatsapp_alerts
                    WHERE category = 'monitoring_alerts'
                    AND sent_at >= current_timestamp - interval '15 minutes'
                    AND url IS NOT NULL
                ) AS should_retry;
        `;
        const result = await pool.query(sql, []);
        const shouldRetry = (result?.rows?.[0]?.should_retry === true) || (result?.rows?.[0]?.should_retry === 't');
        if (shouldRetry) {
            await monitoringAlertsWhatsApp({ timezone });
        }
    } catch (error) {
        logger.error(`Error in checkAndRetryMonitoringAlertsWhatsApp: ${error.message}`);
        console.log(error.message);
    }
};


// monitoringAlertsWhatsApp({})