import 'dotenv/config';
import { logger } from "../../interfaces/logger.js";
import { formatInTimeZone } from 'date-fns-tz';
import { pool } from '../../interfaces/db/db_context.js';

import { driver } from '../../interfaces/db/neo4j_context.js';
import { enqueueWhatsAppMessage } from '../../interfaces/whatsapp-queue.js';

// Sub categories to exclude from WhatsApp alerts
const EXCLUDED_SUB_CATEGORIES = [
    'Controller Restart',
    'Socket Disconnected',
    'Power on Event',
    'Power On Event',
    'Interrupt Watchdog',
    'Interrupt WatchDog',
    'System Reboot',
    'Communication Fault',
    'Low RSSI'
];

async function getFarmsByTimezone(timezone) {
    const session = driver.session();
    try {
        let result = await session.run(`
            MATCH (f:Farm)
            WHERE f.timezone = $timezone
            RETURN f.id as farmId, f.name as farmName
        `, { timezone });

        return result.records.map(r => ({
            farmId: r.get('farmId'),
            farmName: r.get('farmName')
        }));
    } finally {
        await session.close();
    }
}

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
 * Get monitoring alerts from the last 24 hours
 */
const getDuration = (start, end) => {
    if (!end) return '-';
    const diffMs = new Date(end) - new Date(start);
    const diffMins = Math.floor(diffMs / 60000);
    const diffHrs = Math.floor(diffMins / 60);
    if (diffMins < 1) return '< 1 min';
    if (diffMins < 60) return `${diffMins}m`;
    return `${diffHrs}h ${diffMins % 60}m`;
};

/**
 * Get monitoring alerts from the last 24 hours
 */
const getDailyMonitoringAlerts = async () => {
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
                fault_resolved_at AS "faultResolvedAt",
                is_resolved AS "isResolved",
                farm_id AS "farmId",
                farm_name AS "farmName",
                sensor_type AS "sensorType",
                category AS "category"
            FROM bo.monitoring_alerts 
            WHERE fault_occurred_at >= NOW() - INTERVAL '24 hours'
            AND sensor_type != 'hydrophone'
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
        console.error(`Error fetching daily monitoring alerts:`, error);
        logger.error(`Error fetching daily monitoring alerts: ${error.message}`);
        throw error;
    }
};

/**
 * Prepare HTML message for monitoring alerts table
 * @param {Array} alerts - Array of alert objects
 */
const prepareMonitoringAlertsMessage = (alerts, timezone) => {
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
            .table-success {
                background-color: #198754 !important;
                color: white !important;
            }
        </style>
    </head>
    <body class="bg-dark">
        <div class="table-responsive overflow-auto p-2">
            <table class="table table-dark table-sm table-bordered w-auto">
                <thead>
                    <tr>
                        <th>Pond</th>
                        <th>Device</th>
                        <th>Issue</th>
                        <th>Status</th>
                        <th>Raised At</th>
                        <th>Resolution Time</th>
                    </tr>
                </thead>
                <tbody class="text-center">
                    ${alerts.map(alert => `
                        <tr>
                            <td>${alert.pondName || '-'}</td>
                            <td>
                                ${alert.sensorType.toLowerCase() === 'feeder'
            ? '<img src="data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMTQiIGhlaWdodD0iMTkiIHZpZXdCb3g9IjAgMCAxNCAxOSIgZmlsbD0ibm9uZSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48cGF0aCBkPSJNMCAxQzAgMC40NDc3MTUgMC40NDc3MTUgMCAxIDBIMTNDMTMuNTUyMyAwIDE0IDAuNDQ3NzE1IDE0IDFWOS4xNzEzN0MxNCA5LjM4NDg0IDEzLjkzMTcgOS41OTI3MSAxMy44MDUxIDkuNzY0NTdMNy44MDUwNiAxNy45MDc0QzcuNDA1MzkgMTguNDQ5OCA2LjU5NDYxIDE4LjQ0OTggNi4xOTQ5NCAxNy45MDc0TDAuMTk0OTQ0IDkuNzY0NTdDMC4wNjgzMTMgOS41OTI3MSAwIDkuMzg0ODQgMCA5LjE3MTM3VjFaIiBmaWxsPSIjMjhhNzQ1Ii8+PC9zdmc+" width="10" height="14" style="vertical-align: text-bottom; margin-right: 4px;">'
            : alert.sensorType.toLowerCase() === 'hydrophone'
                ? '<img src="data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMTIiIGhlaWdodD0iMjAiIHZpZXdCb3g9IjAgMCAxMiAyMCIgZmlsbD0ibm9uZSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48cGF0aCBmaWxsLXJ1bGU9ImV2ZW5vZGQiIGNsaXAtcnVsZT0iZXZlbm9kZCIgZD0iTTAgNS44OTc0NEMwIDIuNjQwMzcgMi42ODYyOSAwIDYgMEM5LjMxMzcxIDAgMTIgMi42NDAzNyAxMiA1Ljg5NzQ0VjE0LjEwMjZDMTIgMTcuMzU5NiA5LjMxMzcxIDIwIDYgMjBDMi42ODYyOSAyMCAwIDE3LjM1OTYgMCAxNC4xMDI2VjUuODk3NDRaIiBmaWxsPSIjMjhhNzQ1Ii8+PC9zdmc+" width="9" height="16" style="vertical-align: text-bottom; margin-right: 4px;">'
                : ''
        }
                                ${alert.sensorLocation || alert.deviceId || '-'}
                            </td>
                            <td class="table-warning">${alert.subCategory || '-'}</td>
                            <td class="${alert.isResolved ? 'table-success' : 'table-danger'}">${alert.isResolved ? 'Resolved' : 'Open'}</td>
                            <td>${alert.faultOccurredAt ? formatInTimeZone(new Date(alert.faultOccurredAt), timezone, 'HH:mm') : '-'}</td>
                            <td>${getDuration(alert.faultOccurredAt, alert.faultResolvedAt)}</td>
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
 * Main function to check last 24 hours monitoring alerts and send WhatsApp alerts via Periskope
 */
// New configuration: JSON mapping of farm IDs to WhatsApp numbers
// Format: {"farmId1": ["number1@c.us", "number2@c.us"], "farmId2": ["number3@c.us"]}
let FARM_WHATSAPP_CONFIG = {};
try {
    if (process.env.ALERTS_SUMMARY_WHATSAPP_CONFIG) {
        FARM_WHATSAPP_CONFIG = JSON.parse(process.env.ALERTS_SUMMARY_WHATSAPP_CONFIG);

    } else {

    }
} catch (error) {
    console.error("Error parsing ALERTS_SUMMARY_WHATSAPP_CONFIG:", error.message);
}

/**
 * Main function to check last 24 hours monitoring alerts and send WhatsApp alerts via Periskope
 */
export const dailyAlertSummaryWhatsApp = async ({ timezone = process.env.TZ || "Asia/Kolkata", date = new Date() }) => {
    try {


        // Get farms for this timezone
        const farmsInTimezone = await getFarmsByTimezone(timezone);
        const farmIdsInTimezone = farmsInTimezone.map(f => f.farmId);

        if (farmIdsInTimezone.length === 0) {

            return { success: true, message: 'No farms found for this timezone' };
        }

        // Get recent monitoring alerts
        const alerts = await getDailyMonitoringAlerts();

        if (alerts.length === 0) {

            return { success: true, message: 'No alerts to send' };
        }

        // Filter by farm IDs in timezone and exclude certain sub categories
        let filteredAlerts = alerts.filter(alert =>
            farmIdsInTimezone.includes(alert.farmId) &&
            !EXCLUDED_SUB_CATEGORIES.includes(alert.subCategory)
        );

        if (filteredAlerts.length === 0) {

            return { success: true, message: 'No alerts to send' };
        }

        // Group by Farm ID
        const alertsByFarm = filteredAlerts.reduce((acc, alert) => {
            const id = alert.farmId || 'unknown';
            if (!acc[id]) {
                acc[id] = [];
            }
            acc[id].push(alert);
            return acc;
        }, {});

        const reportDate = new Date(date);
        reportDate.setDate(reportDate.getDate() - 1);
        const reportDateStr = formatInTimeZone(reportDate, timezone, "dd-MM-yyyy");
        const currentTime = formatInTimeZone(date, timezone, "HH:mm");


        const farmIds = Object.keys(alertsByFarm);

        let sentCount = 0;

        for (const farmId of farmIds) {
            const farmAlerts = alertsByFarm[farmId];
            const farmName = farmAlerts[0]?.farmName || 'Unknown Farm';

            // Get recipients from config
            const chatIds = FARM_WHATSAPP_CONFIG[farmId] || [];

            if (chatIds.length === 0) {

                continue;
            }

            // Generate HTML for THIS farm
            const html = prepareMonitoringAlertsMessage(farmAlerts, timezone);

            // Unique path per farm
            const destinationPath = `daily-monitoring-alerts/${reportDateStr}/${farmId}`;
            const imageUrl = await generateImage(html, destinationPath);


            // Prepare summary for THIS farm
            const categoryCounts = {};
            farmAlerts.forEach(alert => {
                const cat = (alert.subCategory || 'Other').toLowerCase();
                categoryCounts[cat] = (categoryCounts[cat] || 0) + 1;
            });

            const summaryLines = Object.entries(categoryCounts)
                .map(([cat, count]) => {
                    const capitalizedCat = cat.replace(/\b\w/g, char => char.toUpperCase());
                    return `• ${capitalizedCat}: ${count}`;
                })
                .join('\n');

            if (imageUrl) {
                try {
                    const apiMessage = `
🚨 Daily Active Alerts Summary - ${farmName}
📅 Alerts for: ${reportDateStr}
📊 Total Active Alerts: ${farmAlerts.length}

${summaryLines}
                    `.trim();

                    // Queued rather than sent here: the consumer spaces sends out
                    // per WhatsApp number instead of firing all chats at once.
                    // One enqueue per chat because this group gets a farm-name footer.
                    for (const chatId of chatIds) {
                        const finalMessage = chatId === '120363425736786351@g.us'
                            ? `${apiMessage}\n───────────\n${farmName}`
                            : apiMessage;

                        const { queued, reason } = await enqueueWhatsAppMessage({
                            provider: 'periskope',
                            chatId,
                            message: finalMessage,
                            media: { type: "image", url: imageUrl || "", filedata: "", filename: "" },
                            phone: process.env.PERISKCOPE_NUMBER,
                            apiKey: process.env.PERISKCOPE_API_KEY,
                            source: 'daily-alert-summary'
                        });
                        if (!queued) {
                            logger.error(`Periskope daily-alert-summary not queued for ${chatId} (${farmName}): ${reason}`);
                        }
                    }
                    sentCount++;
                } catch (err) {
                    logger.error(`Error sending Periskope alert for ${farmName}: ${err.message}`);
                    console.error(err);
                }
            }
        }


        return { success: true, count: sentCount };

    } catch (error) {
        logger.error(`Error in dailyAlertSummaryWhatsApp: ${error.message}`);

        return { success: false, error: error.message };
    }
};

// dailyAlertSummaryWhatsApp({ timezone: "Asia/Riyadh" });
