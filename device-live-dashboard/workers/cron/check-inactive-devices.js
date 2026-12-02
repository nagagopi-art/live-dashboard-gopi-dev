import 'dotenv/config';
import { pool } from '../../interfaces/db/db_context.js';
import { driver } from '../../interfaces/db/neo4j_context.js';
import { logger } from '../../interfaces/logger.js';
import fetch from 'node-fetch';


const sendPeriskopeMessage = async (chatId, message) => {
    try {
        const res = await fetch("https://api.periskope.app/v1/message/send", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${process.env.PERISKCOPE_API_KEY}`,
                "x-phone": process.env.PERISKCOPE_NUMBER || "918977718396"
            },
            body: JSON.stringify({ chat_id: chatId, message })
        });
        const json = await res.json().catch(() => null);
        if (!res.ok) {
            console.log(`[check-inactive-devices] Periskope API error for ${chatId}:`, json);
            return null;
        }
        return json;
    } catch (error) {
        console.log('[check-inactive-devices] Error sending Periskope message:', error.message);
        return null;
    }
};

const saveInactiveApprovalRequest = async (messageId, locationIds, deviceIds) => {
    try {
        const sql = `
            INSERT INTO bo.inactive_approval_requests (message_id, location_ids, device_ids, status, created_at)
            VALUES ($1, $2, $3, 'pending', NOW())
        `;
        await pool.query(sql, [messageId, JSON.stringify(locationIds), JSON.stringify(deviceIds)]);
    } catch (error) {
        logger.error(`[check-inactive-devices] Error saving approval request: ${error.message}`);
    }
};

const getAllActiveFeederDevicesFromNeo4j = async () => {
    const session = driver.session();
    try {
        const query = `
            MATCH (f:Feeder)<-[:HAS]-(fl:FeederLocation)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
            WHERE (fl.status IS NULL OR fl.status <> 'Inactive') AND frm.operationalStatus = 'ACTIVE'
            RETURN f.deviceId AS deviceId, fl.id AS locationId, fl.name AS locationName, fl.status AS status,
                   p.id AS pondId, p.name AS pondName, frm.id AS farmId, frm.name AS farmName
            UNION ALL
            MATCH (f:Feeder)<-[:HAS]-(fl:FeederLocation)<-[:ZONE_CONTAINS]-(z:Zone)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
            WHERE (fl.status IS NULL OR fl.status <> 'Inactive') AND frm.operationalStatus = 'ACTIVE'
            RETURN f.deviceId AS deviceId, fl.id AS locationId, fl.name AS locationName, fl.status AS status,
                   p.id AS pondId, p.name AS pondName, frm.id AS farmId, frm.name AS farmName
        `;
        const result = await session.run(query);
        return result.records.map(record => ({
            deviceId: record.get('deviceId'),
            locationId: record.get('locationId'),
            locationName: record.get('locationName'),
            status: record.get('status'),
            pondId: record.get('pondId'),
            pondName: record.get('pondName'),
            farmId: record.get('farmId'),
            farmName: record.get('farmName')
        }));
    } finally {
        await session.close();
    }
};

const getLastReadingsByLocationIds = async (locationIds) => {
    try {
        const sql = `
            SELECT DISTINCT ON (feeder_location_id) feeder_location_id, device_id, epoch_date, rssi
            FROM iot.feeder_readings
            WHERE feeder_location_id = ANY($1)
            ORDER BY feeder_location_id, epoch_date DESC
        `;
        const result = await pool.query(sql, [locationIds]);
        const map = new Map();
        for (const row of result.rows) {
            map.set(row.feeder_location_id, row);
        }
        return map;
    } catch (error) {
        logger.error(`Error fetching last readings: ${error.message}`);
        return new Map();
    }
};

export const checkOfflineDevicesForInactive = async () => {
    try {
        // 1. Get all active feeder devices from Neo4j (excludes already Inactive, only ACTIVE farms)
        const deviceDetails = await getAllActiveFeederDevicesFromNeo4j();

        if (deviceDetails.length === 0) {
            return;
        }

        const deviceIds = deviceDetails.map(d => d.deviceId).filter(Boolean);
        const deviceDetailsMap = new Map(deviceDetails.map(d => [d.deviceId, d]));

        // 2. Check dc.devicestatus for those deviceIds - offline > 3 days
        const sql = `
            SELECT deviceid, type, disconnectedat,
                   EXTRACT(EPOCH FROM (NOW() - disconnectedat)) / 86400 AS days_offline
            FROM dc.devicestatus
            WHERE isonline = false
              AND disconnectedat IS NOT NULL
              AND deviceid = ANY($1)
              AND EXTRACT(EPOCH FROM (NOW() - disconnectedat)) / 86400 > 3
            ORDER BY disconnectedat ASC
        `;
        const results = await pool.query(sql, [deviceIds]);

        if (results.rows.length === 0) {
            return;
        }


        // 3. Batch fetch last readings by feeder_location_id
        const offlineLocationIds = results.rows
            .map(r => (deviceDetailsMap.get(r.deviceid) || {}).locationId)
            .filter(Boolean);
        const lastReadingsMap = await getLastReadingsByLocationIds(offlineLocationIds);

        const devicesWithInfo = results.rows.map(offlineRow => {
            const detail = deviceDetailsMap.get(offlineRow.deviceid) || {};
            const lastReading = lastReadingsMap.get(detail.locationId);

            const lastFeedingDate = lastReading?.epoch_date ? new Date(lastReading.epoch_date) : null;
            const daysNotFeeding = lastFeedingDate
                ? Math.round((Date.now() - lastFeedingDate.getTime()) / (1000 * 60 * 60 * 24))
                : null;

            return {
                ...detail,
                type: offlineRow.type || 'Unknown',
                disconnectedAt: offlineRow.disconnectedat,
                daysOffline: Math.round(offlineRow.days_offline || 0),
                lastReadingAt: lastReading?.epoch_date || 'No readings',
                lastRssi: lastReading?.rssi ?? 'N/A',
                notFeedingSince: lastFeedingDate,
                daysNotFeeding
            };
        }).filter(d => d.daysNotFeeding === null || d.daysNotFeeding > 3);

        if (devicesWithInfo.length === 0) {
            return;
        }

        // 4. Group by farmId
        const farmGroups = {};
        for (const device of devicesWithInfo) {
            const farmId = device.farmId || 'unknown';
            if (!farmGroups[farmId]) {
                farmGroups[farmId] = { farmName: device.farmName || 'Unknown Farm', devices: [] };
            }
            farmGroups[farmId].devices.push(device);
        }

        // 5. Send one message per farm to the configured chat
        const chatId = process.env.INACTIVE_DEVICE_CHAT_ID || "918688264447@c.us";

        for (const [farmId, { farmName, devices }] of Object.entries(farmGroups)) {

            let message = `*Device Inactive Status - Approval Required*\n\n`;
            message += `Farm: *${farmName}*\n`;
            message += `Total Devices: *${devices.length}*\n\n`;
            message += `The following feeder(s) have been continuously offline and require approval to be marked as Inactive:\n\n`;

            for (let i = 0; i < devices.length; i++) {
                const d = devices[i];
                message += `${i + 1}. *${d.locationName || 'N/A'}* - ${d.pondName || 'N/A'} Pond\n`;
                message += `   Offline since: ${d.disconnectedAt ? new Date(d.disconnectedAt).toISOString().split('T')[0] : 'N/A'} (${d.daysOffline} days)\n`;
                message += `   Not feeding since: ${d.notFeedingSince ? d.notFeedingSince.toISOString().split('T')[0] : 'No readings'} (${d.daysNotFeeding != null ? d.daysNotFeeding + ' days' : 'N/A'})\n`;
            }

            message += `\nPlease reply with *APPROVE* to proceed with marking the above devices as Inactive.`;

            const periskopeResponse = await sendPeriskopeMessage(chatId, message);

            if (periskopeResponse?.unique_id) {
                const locationIds = devices.map(d => d.locationId).filter(Boolean);
                const deviceIdsList = devices.map(d => d.deviceId).filter(Boolean);
                await saveInactiveApprovalRequest(periskopeResponse.unique_id, locationIds, deviceIdsList);
            }
        }

        console.log("checkOfflineDevicesForInactive completed");

    } catch (error) {
        logger.error(`[check-inactive-devices] Error: ${error.message}`);
    }
};

// checkOfflineDevicesForInactive();

