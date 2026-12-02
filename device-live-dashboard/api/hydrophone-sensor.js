import express from 'express';
import {
    createHydrophoneMonitoringAlertToDB,
    deleteHydrophoneIntakeToDb,
    getFixedPointsHydrophoneReadingsFromDB,
    getFixedPointsHydrophoneReadingsV2FromDB,
    getHydrophoneConfigFromDB,
    getHydrophoneDataFromDB,
    getHydrophoneDetailsByLocationIdsFromDB,
    getAllHydrophoneDetailsByLocationIdsFromDB,
    getHydrophoneLocationsByDeviceOrLocationIdFromDB,
    getHydrophoneFeedrDetailsByLocationIdFromDB,
    getHydrophoneFeedrDetailsFromDB,
    getHydrophoneIntakesFromDB,
    getHydrophoneReadingsFromDB,
    getHydrophoneReadingsGapFromDb,
    getHydrophonesByPondNameFromDB,
    getPondHydrophoneZonesFromDB,
    getZoneIntakeSummaryFromDB,
    getZoneHydrophoneLocationsFromDB,
    getZoneIntakeReadingsFromDB,
    getHydrophoneZoneFeedersFromDB,
    getRecentHydrophoneDevicesFromHydrophoneDB,
    insertHydrophoneIntakeToDB,
    setFeederConfigToZoneToDB,
    setFeederConfigToZoneV2ToDB,
    updateHydrophoneMonitoringAlertToDB,
    updateLabelsToDB,
    upsertHydrophoneConfigToDB
} from '../interfaces/db/hydrophone.js';
import { logger, feederConfigZoneLogger } from '../interfaces/logger.js';
import { authenticateJWT, authenticateUser, logUserActivity } from './auth-platform.js';
const { Router } = express;
// import { getFeedMonSettingsByZoneId } from '../interfaces/db/feedmon_settings.js';
import { format, subDays } from "date-fns";
import fs from 'fs';
import multer from 'multer';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'path';
import { FEEDER_LOG_ACTION_TYPE, HYDROPHONE_CYCLE_TYPE, HYDROPHONE_INTAKE_FEEDING_BUFFER_MINUTES, HYDROPHONE_LOG_ACTION_TYPE, SENSOR_TYPE } from '../enum.js';
import { pool } from '../interfaces/db/db_context.js';
import { getFeederModeByZoneFromDB } from '../interfaces/db/feeder-sensor.js';
import {
    createFeedMonMedia,
    createFeedMonSettingsDB,
    deleteFeedMonSettings as deleteFeedMonSettingsDB,
    getFeedMonMediaByLocationId,
    getFeedMonSettingsByFarmDB,
    getFeedMonSettingsByZoneId,
    getFeedMonSettings as getFeedMonSettingsDB,
    getFeedMonSettingsForCron,
    updateFeedMonSettings as updateFeedMonSettingsDB
} from '../interfaces/db/feedmon_settings.js';
import { getFeederRunningModeByZoneFromDB } from '../interfaces/db/live_feed/feeder-running-mode.js';
import { getZoneFeedingStatusFromDB } from '../interfaces/db/live_feed/feeder-running-mode-v2.js';
import { getHydrophoneLocationDetailsWithFeedingConfig } from '../interfaces/db/live_feed/hydrophone-location.js';
import { getHydrophoneSchedulesForDayAndFeederFromLiveFeedDB } from '../interfaces/db/live_feed/routine-template-daily.js';
import { sendDeviceLog, sendDeviceLogByZone } from '../interfaces/device-log-consumer.js';
import { getDataFromELK, getHydrophoneFwVersionChangesFromELK, indexBulkDataToELK } from '../interfaces/elk.js';
import { validateFeedMonDecision } from '../interfaces/feedmon-monitor.js';
import { getAllFeedrateAdjustedFromKV, getAllReadingsFromKV, saveFeedrateAdjustedToKV, saveHydrophoneIntakeToKV, saveHydrophoneRedingToKV } from '../interfaces/kv.js';
import { hydrophoneToFeederUpdatesToNATS, logFeederConfigZoneToNATS, logGetConfigToNATS, pushHydrophoneReadingToNATS, pushHydrophoneReadingV2ToNATS } from '../interfaces/nats/publisher.js';
import { callRPCMethod } from '../interfaces/rpc.js';
import { sendWhatsAappAlert } from '../interfaces/sendNotification.cjs';
import { broadcasthydrophoneReadingsToSocket } from '../interfaces/socket.js';
import { calculateEpochBasedOnResetTime, convertTZ, getDayStartEpochUTC } from '../utils.js';
import { processFeedMonAlerts } from '../utils/feedmon-whatsapp-alerts.js';
import { uploadImageToCloud } from '../utils/uploadImageToCloud.js';
import { getFarmResetTime } from '../workers/cron/process_dialy_routine_templates.js';
// Handle __dirname for ESM as well as CJS
import { fileURLToPath } from 'url';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Ensure upload directory exists
const uploadDir = path.join(__dirname, '../uploads/hydrophone-feed-images/');
if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
}

export const hydrophoneApiRouter = Router();

// Constants
const HYDROPHONE_LOGS_INDEX = 'hydrophone-logs';


// ... existing code ...

const createBulkFeedMonSettings = async (request, response) => {
    const client = await pool.connect();
    try {
        const settingsArray = Array.isArray(request.body) ? request.body : [request.body];
        // Required fields in camelCase for validation
        const requiredFields = [
            'farmId', 'pondId', 'pondName', 'feedmonName', 'feedmonId',
            'feedmonMacId', 'zoneId', 'feedLimit', 'feedingMode', 'feedRate',
            'feedInterval', 'esf', 'feedType', 'feedStartTime', 'feedEndTime',
            'pauseStartTime', 'pauseEndTime'
        ];
        // Map camelCase to snake_case for database operations
        const fieldMap = {
            farmId: 'farm_id',
            pondId: 'pond_id',
            pondName: 'pond_name',
            feedmonName: 'feedmon_name',
            feedmonId: 'feedmon_id',
            feedmonMacId: 'feedmon_mac_id',
            zoneId: 'zone_id',
            feedLimit: 'feed_limit',
            feedingMode: 'feeding_mode',
            feedRate: 'feed_rate',
            feedInterval: 'feed_interval',
            feedType: 'feed_type',
            feedStartTime: 'feed_start_time',
            feedEndTime: 'feed_end_time',
            pauseStartTime: 'pause_start_time',
            pauseEndTime: 'pause_end_time',
            // Keep original fields as is
            esf: 'esf',
            id: 'id',
            created_at: 'created_at',
            updated_at: 'updated_at'
        };

        // Start transaction
        await client.query('BEGIN');

        const results = [];
        const errors = [];

        for (const [index, setting] of settingsArray.entries()) {
            try {
                // Map camelCase to snake_case for the setting
                const mappedSetting = {};
                for (const [key, value] of Object.entries(setting)) {
                    const dbField = fieldMap[key] || key;
                    mappedSetting[dbField] = value;
                }

                // Check for required fields if it's a new record (no id)
                if (!mappedSetting.id) {
                    const missingFields = requiredFields.filter(field =>
                        setting[field] === undefined || setting[field] === ''
                    );

                    if (missingFields.length > 0) {
                        throw new Error(`Missing required fields: ${missingFields.join(', ')}`);
                    }
                }

                const {
                    id, // Will be undefined for new records
                    farm_id, pond_id, pond_name, feedmon_name, feedmon_id, feedmon_mac_id,
                    zone_id, feed_limit, feeding_mode, feed_rate, feed_interval, esf,
                    feed_type, feed_start_time, feed_end_time, pause_start_time, pause_end_time
                } = mappedSetting;

                const fields = [
                    'farm_id', 'pond_id', 'pond_name', 'feedmon_name', 'feedmon_id', 'feedmon_mac_id',
                    'zone_id', 'feed_limit', 'feeding_mode', 'feed_rate', 'feed_interval', 'esf',
                    'feed_type', 'feed_start_time', 'feed_end_time', 'pause_start_time', 'pause_end_time'
                ];

                const values = [];
                const setClause = [];
                let query;

                if (id) {
                    // Update existing record
                    fields.forEach((field, idx) => {
                        if (mappedSetting[field] !== undefined) {
                            values.push(mappedSetting[field]);
                            setClause.push(`${field} = $${values.length}`);
                        }
                    });

                    values.push(id);

                    query = `
                        UPDATE bo.feedmon_settings
                        SET ${setClause.join(', ')}
                        WHERE id = $${values.length}
                        RETURNING *;
                    `;
                } else {
                    // Create new record
                    fields.forEach(field => values.push(mappedSetting[field]));
                    query = `
                        INSERT INTO bo.feedmon_settings (
                            ${fields.join(', ')}
                        ) VALUES (
                            ${fields.map((_, i) => `$${i + 1}`).join(', ')}
                        )
                        RETURNING *;
                    `;
                }

                const result = await client.query(query, values);
                results.push(result.rows[0]);
            } catch (error) {
                errors.push({
                    index,
                    error: error.message,
                    data: setting
                });
                // Continue with next item even if one fails
                continue;
            }
        }

        if (errors.length > 0 && results.length === 0) {
            // If all operations failed
            await client.query('ROLLBACK');
            return response.status(400).json({
                success: false,
                message: 'All operations failed',
                errors
            });
        }

        await client.query('COMMIT');

        response.status(201).json({
            success: true,
            data: results,
            errors: errors.length > 0 ? errors : undefined,
            message: `Successfully processed ${results.length} feed monitoring settings` +
                (errors.length > 0 ? ` (${errors.length} failed)` : '')
        });
    } catch (error) {
        await client.query('ROLLBACK');
        response.status(400).json({
            success: false,
            error: error.message || 'Failed to create feed monitoring settings'
        });
    } finally {
        client.release();
    }
};

// ... rest of the file ...

// Feed Monitoring Settings Handlers
// const createBulkFeedMonSettings = async (request, response) => {
//     const client = await pool.connect();
//     try {
//         const settingsArray = Array.isArray(request.body) ? request.body : [request.body];
//         const requiredFields = [
//             'farm_id', 'pond_id', 'pond_name', 'feedmon_name', 'feedmon_id',
//             'feedmon_mac_id', 'zone_id', 'feed_limit', 'feeding_mode', 'feed_rate',
//             'feed_interval', 'esf', 'feed_type', 'feed_start_time', 'feed_end_time',
//             'pause_start_time', 'pause_end_time'
//         ];

//         // Start transaction
//         await client.query('BEGIN');

//         const results = [];
//         const errors = [];

//         for (const [index, setting] of settingsArray.entries()) {
//             try {
//                 // Check for required fields if it's a new record (no id)
//                 if (!setting.id) {
//                     const missingFields = requiredFields.filter(field => 
//                         setting[field] === undefined || setting[field] === ''
//                     );
//                     if (missingFields.length > 0) {
//                         throw new Error(`Missing required fields: ${missingFields.join(', ')}`);
//                     }
//                 }
//                 // Map camelCase fields to snake_case for database
//                 const mappedSetting = {};
//                 for (const [key, value] of Object.entries(setting)) {
//                     const dbField = fieldMap[key] || key;
//                     mappedSetting[dbField] = value;
//                 }

//                 const {
//                     id, // Will be undefined for new records
//                     farm_id, pond_id, pond_name, feedmon_name, feedmon_id, feedmon_mac_id,
//                     zone_id, feed_limit, feeding_mode, feed_rate, feed_interval, esf,
//                     feed_type, feed_start_time, feed_end_time, pause_start_time, pause_end_time
//                 } = mappedSetting || setting;

//                 const fields = [
//                     'farm_id', 'pond_id', 'pond_name', 'feedmon_name', 'feedmon_id', 'feedmon_mac_id',
//                     'zone_id', 'feed_limit', 'feeding_mode', 'feed_rate', 'feed_interval', 'esf',
//                     'feed_type', 'feed_start_time', 'feed_end_time', 'pause_start_time', 'pause_end_time'
//                 ];

//                 const values = [];
//                 const setClause = [];
//                 let query;

//                 if (id) {
//                     // Update existing record
//                     fields.forEach((field, idx) => {
//                         if (setting[field] !== undefined) {
//                             values.push(setting[field]);
//                             setClause.push(`${field} = $${values.length}`);
//                         }
//                     });

//                     values.push(id);

//                     query = `
//                         UPDATE bo.feedmon_settings
//                         SET ${setClause.join(', ')}
//                         WHERE id = $${values.length}
//                         RETURNING *;
//                     `;
//                 } else {
//                     // Create new record
//                     fields.forEach(field => values.push(setting[field]));
//                     query = `
//                         INSERT INTO bo.feedmon_settings (
//                             ${fields.join(', ')}
//                         ) VALUES (
//                             ${fields.map((_, i) => `$${i + 1}`).join(', ')}
//                         )
//                         RETURNING *;
//                     `;
//                 }

//                 const result = await client.query(query, values);
//                 results.push(result.rows[0]);
//             } catch (error) {
//                 errors.push({
//                     index,
//                     error: error.message,
//                     data: setting
//                 });
//                 // Continue with next item even if one fails
//                 continue;
//             }
//         }

//         if (errors.length > 0 && results.length === 0) {
//             // If all operations failed
//             await client.query('ROLLBACK');
//             return response.status(400).json({
//                 success: false,
//                 message: 'All operations failed',
//                 errors
//             });
//         }

//         await client.query('COMMIT');
//         response.status(201).json({
//             success: true,
//             data: results,
//             errors: errors.length > 0 ? errors : undefined,
//             message: `Successfully processed ${results.length} feed monitoring settings` + 
//                     (errors.length > 0 ? ` (${errors.length} failed)` : '')
//         });
//     } catch (error) {
//         await client.query('ROLLBACK');
//         response.status(400).json({
//             success: false,
//             error: error.message || 'Failed to create feed monitoring settings'
//         });
//     } finally {
//         client.release();
//     }
// };

const createFeedMonSettings = async (request, response) => {
    try {
        const requiredFields = [
            'farm_id', 'pond_id', 'pond_name', 'feedmon_name', 'feedmon_id',
            'feedmon_mac_id', 'zone_id', 'feed_limit', 'feeding_mode', 'feed_rate',
            'feed_interval', 'esf', 'feed_type', 'feed_start_time', 'feed_end_time',
            'pause_start_time', 'pause_end_time'
        ];

        // Map camelCase to snake_case for the request body
        const mappedBody = {};
        for (const [key, value] of Object.entries(request.body)) {
            const dbField = fieldMap[key] || key;
            mappedBody[dbField] = value;
        }

        // Validate required fields
        const missingFields = [];
        for (const field of requiredFields) {
            if (request.body[field] === undefined || request.body[field] === '') {
                missingFields.push(field);
            }
        }

        if (missingFields.length > 0) {
            return response.status(400).json({
                success: false,
                error: 'Missing required fields',
                missingFields: missingFields
            });
        }

        const settings = await createFeedMonSettingsDB(mappedBody);
        if (settings.feedmonMacId) {
            await callRPCMethod([settings.feedmonMacId], "updateConfig", {});
        }

        response.status(201).json({
            success: true,
            message: 'Feed monitoring settings created successfully',
            data: settings
        });
    } catch (error) {
        response.status(500).json({
            success: false,
            error: error.message || 'Failed to create feed monitoring settings'
        });
    }
};

const getFeedMonSettings = async (request, response) => {
    try {
        const settings = await getFeedMonSettingsDB(request.params.id);
        if (!settings) {
            return response.status(404).json({
                success: false,
                error: 'Feed monitoring settings not found'
            });
        }
        response.json({ success: true, data: settings });
    } catch (error) {
        response.status(500).json({
            success: false,
            error: error.message || 'Failed to get feed monitoring settings'
        });
    }
};

const getFeedMonSettingsByFarm = async (request, response) => {
    try {
        const { farmId } = request.params;
        const settings = await getFeedMonSettingsByFarmDB(farmId);

        if (!settings || settings.length === 0) {
            return response.status(404).json({
                success: false,
                error: 'No feed monitoring settings found for the specified farm'
            });
        }

        response.status(200).json({
            success: true,
            data: settings
        });
    } catch (error) {
        response.status(500).json({
            success: false,
            error: error.message || 'Failed to fetch feed monitoring settings'
        });
    }
};

const updateFeedMonSettings = async (request, response) => {
    try {
        const settings = await updateFeedMonSettingsDB(request.params.id, request.body);
        if (!settings) {
            return response.status(404).json({
                success: false,
                error: 'Feed monitoring settings not found'
            });
        }
        if (settings.feedmonMacId) {
            await callRPCMethod([settings.feedmonMacId], "updateConfig", {});
        }
        response.json({
            success: true,
            message: 'Feed monitoring settings updated successfully',
            data: settings
        });
    } catch (error) {
        response.status(500).json({
            success: false,
            error: error.message || 'Failed to update feed monitoring settings'
        });
    }
};

const deleteFeedMonSettings = async (request, response) => {
    try {
        const settings = await deleteFeedMonSettingsDB(request.params.id);
        if (!settings) {
            return response.status(404).json({
                success: false,
                error: 'Feed monitoring settings not found'
            });
        }
        response.json({
            success: true,
            message: 'Feed monitoring settings deleted successfully'
        });
    } catch (error) {
        response.status(500).json({
            success: false,
            error: error.message || 'Failed to delete feed monitoring settings'
        });
    }
};

// Multer setup for hydrophone feed report
const hydrophoneFeedReportStorage = multer.diskStorage({
    destination: function (req, file, cb) {
        cb(null, path.join(__dirname, '../uploads/hydrophone-feed-images/'));
    },
    filename: function (req, file, cb) {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        cb(null, uniqueSuffix + '-' + file.originalname);
    }
});
const hydrophoneFeedReportUpload = multer({ storage: hydrophoneFeedReportStorage });

// POST /api/hydrophone/hydrophoneEpisodeFeedReport
const createHydrophoneFeedReport = async (request, response) => {
    try {
        const { totalFeed, feedrate, epoisodDispensedFeed, hydrophoneName, feederName, pondName, frequency, mode } = request.body;
        const image = request.file ? request.file.filename : null;
        // Upload image to cloud
        const localImagePath = request.file.path;
        const now = new Date();
        const formattedTime = now.toISOString().replace(/[:.]/g, '-');
        const destinationPath = `hydrophoneepisodefeedreports/${pondName}/${formattedTime}-${hydrophoneName}.jpg`;
        const imageUrl = await uploadImageToCloud(localImagePath, destinationPath);

        // Prepare param list for WhatsApp
        const bodyValues = [
            'Team',
            pondName,
            hydrophoneName,
            feedrate,
            epoisodDispensedFeed,
            totalFeed,
            frequency,
            mode
        ];

        // WhatsApp alert phone numbers from env
        const whatsappAlertPhoneNumber = pondName === 'PC38'
            ? process.env.HYDROPHONE_ALERT_PHONE_NUMBER_INTERNATIONAL
            : process.env.HYDROPHONE_ALERT_PHONE_NUMBER_DOMESTIC

        if (imageUrl && whatsappAlertPhoneNumber) {
            const phoneNumbers = whatsappAlertPhoneNumber.split(',');
            let responses = await Promise.all(phoneNumbers.map((phoneNumber) => {
                return sendWhatsAappAlert(phoneNumber, `Hydrophone Feed Report`, imageUrl, bodyValues, 'hydrophone_episode_reports')
            }))
        }

        response.json({
            success: true,
            data: {
                image,
                imageUrl,
                totalFeed,
                feedrate,
                epoisodDispensedFeed,
                hydrophoneName,

            }
        });
    } catch (err) {
        console.error(err);
        response.status(500).json({ error: 'Internal server error' });
    }
};


const upsertHydrophoneConfig = (async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object') {
            return response.status(400).send();
        }
        if (!reqData.device_id) {
            return response.status(400).send({ "error": "device id cant be empty" });
        }

        await upsertHydrophoneConfigToDB(reqData.device_id, reqData);
        response.status(200).send({ "message": "Data stored successfully" });
    } catch (error) {
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const createHydrophoneReadings = (async (request, response) => {
    try {
        const reqData = request.body;
        if (Array.isArray(reqData)) {
            for (const item of reqData) {
                if (item.deviceId && item.timestamp) {
                    await Promise.all([/* broadcasthydrophoneReadingsToSocket(item), */ pushHydrophoneReadingToNATS(item), /* saveHydrophoneRedingToKV(item) */]);
                }
            }
        } else {
            if (!reqData.deviceId || !reqData.timestamp) {
                return response.status(400).send({ "error": "device id and timestamp cant be empty" });
            }
            await Promise.all([broadcasthydrophoneReadingsToSocket(reqData), pushHydrophoneReadingToNATS(reqData), saveHydrophoneRedingToKV(reqData)]);
        }
        response.status(200).send({ "message": "Data stored successfully" });
    } catch (error) {
        response.status(400).send({ "error": "Error while saving data" });
    }
});

// v2 payload: { hlid, macid, freq, data: [{ t: epochMs, v: reading }] }
const createHydrophoneReadingsV2 = (async (request, response) => {
    try {
        const reqData = request.body;
        if (!reqData || !reqData.macid || !reqData.freq || !Array.isArray(reqData.data) || reqData.data.length === 0) {
            return response.status(400).send({ "error": "macid, freq and data cant be empty" });
        }
        await pushHydrophoneReadingV2ToNATS(reqData);
        response.status(200).send({ "message": "Data stored successfully" });
    } catch (error) {
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const createHydrophoneIntake = (async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object') {
            return response.status(400).send();
        }
        // yyyy-MM-dd'T'HH:mm:ss.SSSZ
        if (!reqData.device_id || !reqData.frequency) {
            return response.status(400).send({ "error": "Missing required fields or cycle_start and cycle_end date format should be 'yyyy-MM-dd'T'HH:mm:ss.SSSZ'" });
        }

        await insertHydrophoneIntakeToDB(reqData);
        response.status(200).send({ "message": "Data stored successfully" });
    } catch (error) {
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const updateLabels = (async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object') {
            return response.status(400).send();
        }
        // yyyy-MM-dd'T'HH:mm:ss.SSSZ
        let { id, humanCycleStart = {}, humanGraphClass = {}, humanControlDecision = {}, humanControlQuantity = {} } = reqData;
        if (!reqData.id) {
            return response.status(400).send({ "error": "Missing required fields or id" });
        }

        await updateLabelsToDB(id, humanCycleStart, humanGraphClass, humanControlDecision, humanControlQuantity);
        response.status(200).send({ "message": "Data stored successfully" });
    } catch (error) {
        response.status(400).send({ "error": "Error while saving data" });
    }
});

const getHydrophoneReadings = (async (request, response) => {
    try {
        const deviceId = request.query.deviceid;
        const startepoch = request.query.startepoch;
        const endepoch = request.query.endepoch;
        const frequency = request.query.frequency;

        if (!deviceId || !startepoch || !endepoch || !frequency) {
            return response.status(400).send({ "error": "Missing required fields" });
        }

        let result = await getHydrophoneReadingsFromDB(deviceId, startepoch, endepoch, frequency);
        response.status(200).send(JSON.stringify(result.rows || []));
    } catch (error) {
        response.status(400).send({ "error": "Error while getting data" });
    }
});

const getFixedPointsHydrophoneReadings = (async (request, response) => {
    try {
        const deviceId = request.query.deviceid;
        const startepoch = request.query.startepoch;
        const endepoch = request.query.endepoch;
        const frequency = request.query.frequency;
        const points = request.query.points || 100;
        const algo = request.query.algo || "FMC";

        if (!deviceId || !startepoch || !endepoch || !frequency) {
            return response.status(400).send({ "error": "Missing required fields" });
        }
        var seconds = endepoch - startepoch;
        let bucket = Math.round(seconds / points);
        bucket = bucket > 0 ? bucket : 1;
        let result = await getFixedPointsHydrophoneReadingsFromDB(deviceId, startepoch, endepoch, frequency, bucket, algo);
        response.status(200).send(JSON.stringify(result.rows || []));
    } catch (error) {
        response.status(400).send({ "error": "Error while getting data" });
    }
});

// Spike filter for bucketed hydrophone readings. Short loud events (boat/pump/handling, 15-60s,
// readings up to 100+) dwarf the normal 0.5-8 range. A bucket is a spike when it is above
// SPIKE_P90_FACTOR x the p90 of the surrounding SPIKE_WINDOW_SECONDS (p90 is not moved by a few
// spikes, and stays high during bursty feeding so real activity is kept). A spike is replaced by
// the median of that window; every other bucket keeps its exact avg. No smoothing: it halved real
// feeding peaks. Method and tests: "Hydrophone Spike Filter v2 - Why This Method - 11_11_2026.pdf".
const SPIKE_WINDOW_SECONDS = 1800;   // half window either side of a bucket
const SPIKE_MIN_HALF_BUCKETS = 10;   // keep some context when buckets are large (long ranges)
const SPIKE_P90_FACTOR = 2.5;
const SPIKE_MIN_CAP = 1.5;

const percentile = (values, p) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(p * (sorted.length - 1))];
};

const median = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

const addSpikeFilteredValues = (rows, bucketSeconds, halfBuckets) => {
    const values = rows.map(r => r.inRange ? r.avg : r.padAvg);
    const times = rows.map(r => new Date(r.bucket).getTime());
    return rows.map((row, i) => {
        // Window by time so missing buckets don't widen it
        const from = times[i] - halfBuckets * bucketSeconds * 1000;
        const to = times[i] + halfBuckets * bucketSeconds * 1000;
        const window = [];
        for (let j = i; j >= 0 && times[j] >= from; j--) window.push(values[j]);
        for (let j = i + 1; j < rows.length && times[j] <= to; j++) window.push(values[j]);
        const spikeCap = Math.max(percentile(window, 0.9) * SPIKE_P90_FACTOR, SPIKE_MIN_CAP);
        const isSpike = values[i] > spikeCap;
        return {
            ...row,
            value: isSpike ? Math.round(median(window) * 100) / 100 : values[i],
            isSpike,
            spikeCap: Math.round(spikeCap * 100) / 100,
        };
    });
};

// v2: same buckets and fields as v1, plus value (avg with spikes replaced; plot this), isSpike and
// spikeCap. Rows are ordered by bucket.
const getFixedPointsHydrophoneReadingsV2 = (async (request, response) => {
    try {
        const deviceId = request.query.deviceid;
        const startepoch = request.query.startepoch;
        const endepoch = request.query.endepoch;
        const frequency = request.query.frequency;
        const points = request.query.points || 100;
        const algo = request.query.algo || "FMC";

        if (!deviceId || !startepoch || !endepoch || !frequency) {
            return response.status(400).send({ "error": "Missing required fields" });
        }
        var seconds = endepoch - startepoch;
        let bucket = Math.round(seconds / points);
        bucket = bucket > 0 ? bucket : 1;
        const halfBuckets = Math.max(Math.ceil(SPIKE_WINDOW_SECONDS / bucket), SPIKE_MIN_HALF_BUCKETS);
        const padSeconds = halfBuckets * bucket;
        let result = await getFixedPointsHydrophoneReadingsV2FromDB(deviceId, startepoch, endepoch, frequency, bucket, algo, padSeconds);
        const rows = addSpikeFilteredValues(result.rows || [], bucket, halfBuckets)
            .filter(r => r.inRange)
            .map(({ inRange, padAvg, ...r }) => r);
        response.status(200).send(JSON.stringify(rows));
    } catch (error) {
        logger.error(`[getFixedPointsHydrophoneReadingsV2] ${error.message}`);
        response.status(400).send({ "error": "Error while getting data" });
    }
});

const getHydrophoneData = (async (request, response) => {
    try {
        const deviceId = request.query.deviceid;
        const startepoch = request.query.startepoch;
        const endepoch = request.query.endepoch;
        const frequency = request.query.frequency;
        const points = request.query.points || 100;
        const algo = request.query.algo || "FMC";

        if (!deviceId || !startepoch || !endepoch || !frequency) {
            return response.status(400).send({ "error": "Missing required fields" });
        }
        var seconds = endepoch - startepoch;
        let bucket = Math.round(seconds / points);
        bucket = bucket > 0 ? bucket : 1;
        let result = await getHydrophoneDataFromDB(deviceId, startepoch, endepoch, frequency, bucket, algo);
        response.status(200).send(JSON.stringify(result.rows || []));
    } catch (error) {
        response.status(400).send({ "error": "Error while getting data" });
    }
});

const getHydrophonesByPondName = (async (request, response) => {
    try {
        let { pondName } = request.query;
        if (!pondName) {
            return response.status(400).send('Missing required field pondName')
        }
        const result = await getHydrophonesByPondNameFromDB(pondName);
        response.status(200).send(result);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getRecentHydrophoneDevices = (async (request, response) => {
    try {

        let result = await getRecentHydrophoneDevicesFromHydrophoneDB();
        response.status(200).send(JSON.stringify(result.rows || []));
    } catch (error) {
        response.status(400).send({ "error": "Error while getting data" });
    }
});

const getHydrophoneIntakes = (async (request, response) => {
    try {
        const deviceId = request.query.deviceid;
        const startdate = request.query.startdate;
        const enddate = request.query.enddate;
        const frequency = request.query.frequency;

        if (!deviceId || !startdate || !enddate || !frequency) {
            return response.status(400).send({ "error": "Missing required fields" });
        }

        let result = await getHydrophoneIntakesFromDB(deviceId, startdate, enddate, frequency);
        response.status(200).send(JSON.stringify(result.rows || []));
    } catch (error) {
        response.status(400).send({ "error": "Error while getting data" });
    }
});

// import { getFeedMonSettingsByZoneId } from '../interfaces/db/feedmon_settings.js';

const getconfiguration = (async (request, response) => {
    try {
        let { deviceId } = request.query;
        if (!deviceId) {
            return response.status(400).send('deviceId cant be empty')
        }

        // Get hydrophone config and feeder details in parallel
        const presult = await Promise.all([
            getHydrophoneConfigFromDB(deviceId),
            getHydrophoneFeedrDetailsFromDB(deviceId)
        ]);
        const hydrophoneConfig = presult[0];
        const hydrophoneFeederConfig = presult[1];
        let config = {};



        let feederConfig = [];
        if (hydrophoneFeederConfig.length > 0) {
            const hydrophoneConfig = hydrophoneFeederConfig[0].get('config');
            const tz = hydrophoneConfig.tz;
            const date = tz ? convertTZ(new Date(), tz) : new Date();
            let dateStr = format(date, "yyyy-MM-dd");
            // Get feed monitoring settings if hydrophoneLocationId is available
            if (hydrophoneConfig.hydrophoneLocationId) {
                const feedSettings = await getFeedMonSettingsByZoneId(hydrophoneConfig.hydrophoneLocationId);
                if (feedSettings) {
                    // Add feed settings to the config under feedSettings key
                    config.feedSettings = feedSettings;
                }
            }
            // Get current running mode for the zone
            let operationMode = "";
            if (hydrophoneConfig.zoneId) {
                operationMode = await getFeederModeByZoneFromDB(hydrophoneConfig.zoneId, dateStr);
            }
            // Merge all configs together
            config = {
                ...config,
                tz,
                dateStr,
                operationMode,
                farmId: hydrophoneConfig.farmId,
                farmName: hydrophoneConfig.farmName,
                pondId: hydrophoneConfig.pondId,
                pondName: hydrophoneConfig.pondName,
                zoneId: hydrophoneConfig.zoneId,
                hydrophoneLocationId: hydrophoneConfig.hydrophoneLocationId,
                hydrophoneLocationName: hydrophoneConfig.hydrophoneLocationName,
                noiseCancellation: JSON.parse(hydrophoneConfig.noiseCancellation || '{}'),
                hydrophoneConfigJson: JSON.parse(hydrophoneConfig.hydrophoneConfigJson || '{}'),
                hydrophoneFeedingConfig: JSON.parse(hydrophoneConfig.hydrophoneFeedingConfig || '{}'),
                hydrophoneFeedingConfigV2: JSON.parse(hydrophoneConfig.hydrophoneFeedingConfigV2 || '{}')
            };
            for (const item of hydrophoneConfig.feeders) {
                if (item.feederId) {
                    feederConfig.push(item);
                }
            }
        }

        config.feederConfig = feederConfig;
        response.setHeader('version', JSON.stringify(config || {}).hashCode());
        await logGetConfigToNATS({ device: "Hydrophone-Config", deviceId: deviceId, ...config });
        let version = JSON.stringify(config || {}).hashCode();
        return response.status(200).send({ version, config });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getconfigurationV2 = (async (request, response) => {
    try {
        let { deviceId } = request.query;
        if (!deviceId) {
            return response.status(400).send('deviceId cant be empty')
        }

        // Get hydrophone config and feeder details in parallel
        const presult = await Promise.all([
            getHydrophoneConfigFromDB(deviceId),
            getHydrophoneFeedrDetailsFromDB(deviceId)
        ]);
        const hydrophoneConfig = presult[0];
        const hydrophoneFeederConfig = presult[1];
        let config = {};



        let feederConfig = [];
        if (hydrophoneFeederConfig.length > 0) {
            const hydrophoneConfig = hydrophoneFeederConfig[0].get('config');
            const tz = hydrophoneConfig.tz;
            const date = tz ? convertTZ(new Date(), tz) : new Date();
            const resetTime = await getFarmResetTime(hydrophoneConfig.farmId);
            const currentMinutes = date.getHours() * 60 + date.getMinutes();
            const effectiveDate = currentMinutes < resetTime ? subDays(date, 1) : date;
            let dateStr = format(effectiveDate, "yyyy-MM-dd");
            // Get feed monitoring settings if hydrophoneLocationId is available
            if (hydrophoneConfig.hydrophoneLocationId) {
                const feedSettings = await getFeedMonSettingsByZoneId(hydrophoneConfig.hydrophoneLocationId);
                if (feedSettings) {
                    // Add feed settings to the config under feedSettings key
                    config.feedSettings = feedSettings;
                }
            }
            // Get current running mode and pause / static feed rate flags for the zone
            let operationMode = "";
            let zoneFeedingStatus = { isPause: false, isStaticFeedrate: false };
            if (hydrophoneConfig.zoneId) {
                [operationMode, zoneFeedingStatus] = await Promise.all([
                    getFeederRunningModeByZoneFromDB(hydrophoneConfig.zoneId, dateStr),
                    getZoneFeedingStatusFromDB(hydrophoneConfig.zoneId, dateStr)
                ]);
            }
            // Merge all configs together
            config = {
                ...config,
                tz,
                dateStr,
                operationMode,
                isPause: zoneFeedingStatus.isPause,
                isStaticFeedrate: zoneFeedingStatus.isStaticFeedrate,
                farmId: hydrophoneConfig.farmId,
                farmName: hydrophoneConfig.farmName,
                pondId: hydrophoneConfig.pondId,
                pondName: hydrophoneConfig.pondName,
                zoneId: hydrophoneConfig.zoneId,
                resetTime: hydrophoneConfig.resetTime,
                hydrophoneLocationId: hydrophoneConfig.hydrophoneLocationId,
                hydrophoneLocationName: hydrophoneConfig.hydrophoneLocationName,
                noiseCancellation: JSON.parse(hydrophoneConfig.noiseCancellation || '{}'),
                hydrophoneConfigJson: JSON.parse(hydrophoneConfig.hydrophoneConfigJson || '{}'),
                hydrophoneFeedingConfig: JSON.parse(hydrophoneConfig.hydrophoneFeedingConfig || '{}'),
                hydrophoneFeedingConfigV2: JSON.parse(hydrophoneConfig.hydrophoneFeedingConfigV2 || '{}')
            };
            for (const item of hydrophoneConfig.feeders) {
                if (item.feederId) {
                    feederConfig.push(item);
                }
            }
        }

        config.feederConfig = feederConfig;
        response.setHeader('version', JSON.stringify(config || {}).hashCode());
        await logGetConfigToNATS({ device: "Hydrophone-Config", deviceId: deviceId, ...config });
        let version = JSON.stringify(config || {}).hashCode();
        response.status(200).send({ version, config });

        setImmediate(async () => {
            try {
                await sendDeviceLog(deviceId, 'Hydrophone', HYDROPHONE_LOG_ACTION_TYPE.GET_CONFIGURATION, { version, config });
            } catch (err) {
                console.log(`[getconfigurationV2] Error sending device log for ${deviceId}: ${err.message}`);
            }
        });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const deleteHydrophoneIntake = (async (request, response) => {
    try {
        let { id } = request.body;

        if (!id) {
            return response.status(400).send('Missing required field id ')
        }
        let responses = await deleteHydrophoneIntakeToDb(id);

        return response.status(200).send("deleted successfully");
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

// Builds the same config the hydrophone gets from getconfiguration and returns its hash as configVersion,
// along with the operationMode used, so updateFeeder can tell whether the device's config is stale.
const getHydrophoneConfigVersion = async (hpConfig, fwVersion) => {
    const tz = hpConfig.tz;
    const date = tz ? convertTZ(new Date(), tz) : new Date();

    let dateStr;
    if (fwVersion >= 5) {
        // farm resetTime already comes with the hydrophone config, no need to query it again
        const resetTime = hpConfig.resetTime || 0;
        const currentMinutes = date.getHours() * 60 + date.getMinutes();
        const effectiveDate = currentMinutes < resetTime ? subDays(date, 1) : date;
        dateStr = format(effectiveDate, "yyyy-MM-dd");
    } else {
        dateStr = format(date, "yyyy-MM-dd");
    }

    // feedSettings and operationMode are independent — fetch in parallel
    const [feedSettings, operationMode] = await Promise.all([
        hpConfig.hydrophoneLocationId ? getFeedMonSettingsByZoneId(hpConfig.hydrophoneLocationId) : Promise.resolve(null),
        hpConfig.zoneId
            ? (fwVersion >= 6 ? getFeederRunningModeByZoneFromDB(hpConfig.zoneId, dateStr) : getFeederModeByZoneFromDB(hpConfig.zoneId, dateStr))
            : Promise.resolve("")
    ]);

    const config = {
        ...(feedSettings && { feedSettings }),
        tz,
        dateStr,
        operationMode,
        farmId: hpConfig.farmId,
        farmName: hpConfig.farmName,
        pondId: hpConfig.pondId,
        pondName: hpConfig.pondName,
        zoneId: hpConfig.zoneId,
        ...(fwVersion >= 6 && { resetTime: hpConfig.resetTime }),
        hydrophoneLocationId: hpConfig.hydrophoneLocationId,
        hydrophoneLocationName: hpConfig.hydrophoneLocationName,
        noiseCancellation: JSON.parse(hpConfig.noiseCancellation || '{}'),
        hydrophoneConfigJson: JSON.parse(hpConfig.hydrophoneConfigJson || '{}'),
        hydrophoneFeedingConfig: JSON.parse(hpConfig.hydrophoneFeedingConfig || '{}'),
        hydrophoneFeedingConfigV2: JSON.parse(hpConfig.hydrophoneFeedingConfigV2 || '{}'),
        feederConfig: hpConfig.feeders.filter(item => item.feederId)
    };
    return { configVersion: JSON.stringify(config).hashCode(), operationMode };
};

// Same slots json as /getHydrophoneFeederSchedules/v2 for the zone; null when there is no routine for the zone.
const getHydrophoneRoutineSlots = async (zoneId, tz, farmResetTime) => {
    let date = tz ? convertTZ(new Date(), tz) : new Date();
    const currentMinutes = date.getHours() * 60 + date.getMinutes();
    if (currentMinutes < farmResetTime) {
        date.setDate(date.getDate() - 1);
    }

    const dateStr = format(date, "yyyy-MM-dd");
    // const dayStartEpoch = getDayStartEpochUTC(dateStr, tz);
    const schedulesAndSlots = await getHydrophoneSchedulesForDayAndFeederFromLiveFeedDB(dateStr, zoneId);
    const schedules = schedulesAndSlots[0].rows;
    const slots = schedulesAndSlots[1].rows;
    if (schedules.length === 0) {
        return null;
    }

    return slots.map(slot => ({
        fsid: slot.fsid,
        st: slot.st,
        et: slot.et,
        // slotStartEpoch: calculateEpochBasedOnResetTime(farmResetTime, dayStartEpoch, slot.st),
        // slotEndEpoch: calculateEpochBasedOnResetTime(farmResetTime, dayStartEpoch, slot.et),
        isSlotAct: slot.isSlotAct
    }));
};

const updateFeeder = (async (request, response) => {
    const { hydrophoneLocationId = "", eachSpinFeed = 0, feedInterval, current_feed_interval = 0, sendByApp = 0, change = 0.0, fwVersion = 0, cycleType = "", feedrateAdjusted = false, version = null } = request.body;
    const effectiveFeedInterval = feedInterval ?? current_feed_interval ?? 0;

    if (!hydrophoneLocationId) {
        return response.status(400).send('Missing required field hydrophoneLocationId ');
    }

    const rssi = isNaN(Number(request.body.rssi)) ? 0 : Number(request.body.rssi);
    const body = { ...request.body, sendByApp, change, rssi };

    let currentVersion = null;
    let slots = null;
    let capturedHpConfig = null;
    let capturedOperationMode = null;

    try {
        const feederDetails = await getHydrophoneFeedrDetailsByLocationIdFromDB(hydrophoneLocationId);

        if (feederDetails.length > 0) {
            const hpConfig = feederDetails[0].get('config');
            capturedHpConfig = hpConfig;

            // config version and routine slots are independent — compute in parallel
            await Promise.all([
                (async () => {
                    try {
                        const { configVersion, operationMode } = await getHydrophoneConfigVersion(hpConfig, fwVersion);
                        capturedOperationMode = operationMode;
                        currentVersion = configVersion;
                    } catch (versionError) {
                        logger.error(`[updateFeeder] Error computing config version for ${hydrophoneLocationId}: ${versionError.message}`);
                    }
                })(),
                (async () => {
                    try {
                        if (hpConfig.zoneId) {
                            slots = await getHydrophoneRoutineSlots(hpConfig.zoneId, hpConfig.tz, hpConfig.resetTime || 0);
                        }
                    } catch (slotsError) {
                        logger.error(`[updateFeeder] Error fetching routine slots for ${hydrophoneLocationId}: ${slotsError.message}`);
                    }
                })()
            ]);
        }

        response.status(200).send({ ...body, currentVersion, slots });
    } catch (error) {
        response.status(400).send("Internal server error");
        return;
    }

    // Post-response: NATS + socket broadcast, then RPC/FeedMon work — all fire-and-forget
    setImmediate(async () => {
        try {
            await Promise.all([
                hydrophoneToFeederUpdatesToNATS({ epoch: body.epochTime || Math.round(new Date() / 1000), ...body }),
                broadcasthydrophoneReadingsToSocket(body),
                saveHydrophoneIntakeToKV(body)
            ]);
        } catch (err) {
            logger.error(`[updateFeeder] NATS/socket error for ${hydrophoneLocationId}: ${err.message}`);
        }

        if (cycleType === 'calling_end' && feedrateAdjusted === true) {
            try {
                await saveFeedrateAdjustedToKV({
                    ...body,
                    hydrophoneLocationId,
                    farmId: capturedHpConfig?.farmId,
                    farmName: capturedHpConfig?.farmName,
                    pondId: capturedHpConfig?.pondId,
                    pondName: capturedHpConfig?.pondName,
                    zoneId: capturedHpConfig?.zoneId
                });
            } catch (err) {
                logger.error(`[updateFeeder] Error saving feedrate adjusted data for ${hydrophoneLocationId}: ${err.message}`);
            }
        }

        if (capturedHpConfig?.zoneId) {
            try {
                const locationDetails = await getHydrophoneLocationDetailsWithFeedingConfig(capturedHpConfig.zoneId);
                if (locationDetails?.deviceId) {
                    // await sendDeviceLog(locationDetails.deviceId, 'Hydrophone', HYDROPHONE_LOG_ACTION_TYPE.INTAKE_UPDATE, { ...body, currentVersion });
                }
                if (locationDetails?.deviceId && version !== currentVersion) {
                    await callRPCMethod([locationDetails.deviceId], "updateConfig", {}, { deviceType: "Hydrophone", action: HYDROPHONE_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION });
                }
                // if (locationDetails && cycleType === 'cycle_end' && capturedOperationMode === 'hydrophone' && fwVersion >= 6) {
                //     await processFeedMonAlerts({
                //         eachSpinFeed,
                //         feedInterval: effectiveFeedInterval,
                //         rssi,
                //         locationDetails: {
                //             ...locationDetails,
                //             zoneId: capturedHpConfig.zoneId
                //         }
                //     });
                // }
            } catch (error) {
                logger.error(`Error in updateFeeder post-processing for zone ${capturedHpConfig.zoneId}: ${error.message}`);
            }
        }
    });
});

const getFeedrateAdjusted = (async (request, response) => {
    try {
        const { farmIds } = request.query;
        const result = await getAllFeedrateAdjustedFromKV();

        if (!farmIds) {
            return response.status(200).send(result || []);
        }

        const farmIdList = farmIds.split(',').map(id => id.trim()).filter(Boolean);
        const filteredResult = (result || []).filter(item => farmIdList.includes(item.farmId));
        response.status(200).send(filteredResult);
    } catch (error) {
        response.status(400).send({ "error": "Error while getting data" });
    }
});

const getRecentHydrophoneDevicesFromELK = async (req, res) => {
    try {
        const { farmId } = req.query;

        const elkBody = {
            size: 0,
            query: {
                bool: {
                    filter: [
                        { range: { '@timestamp': { gte: 'now-15m', lte: 'now' } } }
                    ]
                }
            },
            aggs: {
                distinct_hydrophone_locations: {
                    terms: { field: 'hydrophoneLocationId', size: 10000 }
                }
            }
        };

        const [elkResult, dbResult] = await Promise.all([
            getDataFromELK('iot-hydrophone-to-feeder-updates', JSON.stringify(elkBody)),
            getRecentHydrophoneDevicesFromHydrophoneDB()
        ]);

        const hydrophoneLocationIds = (elkResult?.aggregations?.distinct_hydrophone_locations?.buckets || []).map(b => b.key);
        const dbDeviceIds = (dbResult?.rows || []).map(r => r.deviceid);

        let elkDevices = [];
        if (hydrophoneLocationIds.length > 0) {
            elkDevices = await getAllHydrophoneDetailsByLocationIdsFromDB(hydrophoneLocationIds);
        }

        const elkDeviceIds = (farmId ? elkDevices.filter(d => d.farmId === farmId) : elkDevices).map(d => d.deviceId);
        return res.status(200).send({ intakeDevices: elkDeviceIds, responseDevices: dbDeviceIds });
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
}


const getHydrophoneLatestReadings = async (req, res) => {
    try {
        const result = await getAllReadingsFromKV('hydrophone:*:data');
        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
};

const getHydrophoneIntakeLatestReadings = async (req, res) => {
    try {
        const result = await getAllReadingsFromKV('hydrophone:*:intake');
        res.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        res.status(500).send('Internal server error');
    }
};

const setFeederConfig = (async (request, response) => {
    try {
        const { esf = 0, fi = 0, fr = 0, feedStartTime = 0, feedStopTime = 0 } = request.body;
        const dataToSave = {
            esf,
            fi,
            fr,
            feedStartTime,
            feedStopTime
        }
        const filePath = './.hydrophone-config.json';
        const data = await readFile(filePath, 'utf8');
        let config = JSON.parse(data || {});
        config = { ...config, ...dataToSave }

        await writeFile(filePath, JSON.stringify(config, null, 2));

        await callRPCMethod(["FC:B4:67:85:6E:F0"], "updateRoutine", {})
        return response.status(200).send("updated successfully..");
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const setFeederConfigToZone = (async (request, response) => {
    try {
        const { esf = 0, fi = 0, fr = 0, feedStartTime = 0, feedStopTime = 0, zoneId = "", date = "", episodeTime = 0, breakTime = 0 } = request.body;
        if (!zoneId || !date) {
            return response.status(400).send('Missing required field zoneId or date')
        }
        await setFeederConfigToZoneToDB(zoneId, date, esf, fi, fr, feedStartTime, feedStopTime, episodeTime, breakTime);
        const feeders = await getHydrophoneZoneFeedersFromDB(zoneId);
        if (feeders.length > 0) {
            await callRPCMethod(feeders.map(f => f.get(0).feederDeviceId), "updateRoutine", {})
        }

        await logFeederConfigZoneToNATS({
            zoneId,
            date,
            esf,
            fi,
            fr,
            feedStartTime,
            feedStopTime
        });
        return response.status(200).send("updated successfully..");
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const setFeederConfigToZoneV2 = (async (request, response) => {
    try {
        const payload = request.body;
        const logUserId = request.user?.userId || null;
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            feederConfigZoneLogger.error('Invalid payload', { reason: 'INVALID_PAYLOAD', userId: logUserId, payload });
            return response.status(400).send('Invalid payload');
        }
        const { esf = 0, fi = 0, fr = 0, feedStartTime = 0, feedStopTime = 0, zoneId = "", date = "", episodeTime = 0, breakTime = 0 } = payload;
        const missingRequired = ['zoneId', 'date'].filter(k => !payload[k]);
        if (missingRequired.length > 0) {
            feederConfigZoneLogger.error('Missing required fields', { reason: 'MISSING_REQUIRED_FIELDS', missingFields: missingRequired, userId: logUserId, payload });
            return response.status(400).send('Missing required field zoneId or date')
        }
        const missingOptional = ['esf', 'fi', 'fr', 'feedStartTime', 'feedStopTime', 'episodeTime', 'breakTime'].filter(k => payload[k] === undefined || payload[k] === null);
        if (missingOptional.length > 0) {
            feederConfigZoneLogger.warn('Missing fields, defaulted to 0', { reason: 'MISSING_FIELDS', missingFields: missingOptional, userId: logUserId, payload });
        }
        const result = await setFeederConfigToZoneV2ToDB(zoneId, date, esf, fi, fr, feedStartTime, feedStopTime, episodeTime, breakTime);
        if (!(result?.rowCount > 0)) {
            feederConfigZoneLogger.warn('No rows updated', { reason: 'ROW_COUNT_ZERO', rowCount: result?.rowCount ?? null, userId: logUserId, payload });
        }
        if (result.rowCount > 0) {
            const userId = request.user?.userId || null;
            const userName = request.user?.userName || null;
            await Promise.all([sendDeviceLogByZone(zoneId, "Feeder", FEEDER_LOG_ACTION_TYPE.HYDROPHONE_UPDATES, { zoneId, date, esf, fi, fr, feedStartTime, feedStopTime, episodeTime, breakTime }, userId, userName), sendDeviceLogByZone(zoneId, "Hydrophone", HYDROPHONE_LOG_ACTION_TYPE.HYDROPHONE_UPDATES, { zoneId, date, esf, fi, fr, feedStartTime, feedStopTime, episodeTime, breakTime }, userId, userName)]);
        }
        const feeders = await getHydrophoneZoneFeedersFromDB(zoneId);
        if (feeders.length > 0 && result.rowCount > 0) {
            await callRPCMethod(feeders.map(f => f.get(0).feederDeviceId), "updateRoutine", {}, { deviceType: "Feeder", action: FEEDER_LOG_ACTION_TYPE.RPC_UPDATE_ROUTINE })
        }
        await logFeederConfigZoneToNATS({
            zoneId,
            date,
            esf,
            fi,
            fr,
            feedStartTime,
            feedStopTime
        });
        response.status(200).send("updated successfully..");

        // Fire-and-forget feedmon decision validation. Replays the slope-based
        // algorithm against server-side hydrophone readings and indexes one
        // document per cycle into Elasticsearch (`monitor-logs`). Must never
        // affect the device ack path. Toggle with FEEDMON_MONITOR_ENABLED=true.
        if (process.env.FEEDMON_MONITOR_ENABLED === 'true') {
            setImmediate(() => {
                validateFeedMonDecision({
                    zoneId,
                    date,
                    esf,
                    fi,
                    fr,
                    feedStartTime,
                    feedStopTime,
                    episodeTime,
                    breakTime,
                    userId: request.user?.userId || null,
                }).catch(err => logger.error(`feedmon-monitor invocation failed: ${err.message}`));
            });
        }
    } catch (error) {
        feederConfigZoneLogger.error(error.message, { reason: 'EXCEPTION', stack: error.stack, userId: request.user?.userId || null, payload: request.body });
        response.status(400).send("Internal server error");
    }
});

const createHydrophoneMonitoringAlert = (async (request, response) => {
    try {
        let { deviceId, sensorLocationId, faultGroup, faultCause, epoch } = request.body;
        if (!deviceId || !sensorLocationId || !faultGroup || !faultCause || !epoch) {
            return response.status(400).send('Missing required fields')
        }
        const locationDetails = await getHydrophoneDetailsByLocationIdsFromDB([sensorLocationId]);
        const { pondName = "", farmName = "", hydrophoneLocationName = "", farmId = "", pondId = "" } = locationDetails[0] || {};
        const sensorType = SENSOR_TYPE.HYDROPHONE;
        let dtFromEpoc = new Date(0);
        dtFromEpoc.setSeconds(epoch);
        let faultOccurredAt = dtFromEpoc.toISOString();

        const result = await createHydrophoneMonitoringAlertToDB(deviceId, sensorType, sensorLocationId, hydrophoneLocationName, pondName, farmName, pondId, farmId, faultGroup, faultCause, faultOccurredAt);
        response.status(200).send(result[0] || {});
    } catch (error) {
        response.status(400).send(error.message || "Internal server error");
    }
});

const resolveHydrophoneMonitoringAlert = (async (request, response) => {
    try {
        let { id } = request.body;
        if (!id) {
            return response.status(400).send('Missing required fields id')
        }
        const sensorType = SENSOR_TYPE.HYDROPHONE;
        const resolvedBy = "Automatic"
        const result = await updateHydrophoneMonitoringAlertToDB(id, sensorType, resolvedBy);
        response.status(200).send("updated successfully");
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const getHydrophoneReadingsGaps = (async (request, response) => {
    try {
        let { farmId, startDate, endDate } = request.query;
        if (!startDate || !endDate) {
            return response.status(400).send('Missing required fields startDate or endDate')
        }
        const result = await getHydrophoneReadingsGapFromDb(farmId, startDate, endDate);
        response.status(200).send(result);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

// Feed Monitoring Settings routes
hydrophoneApiRouter.get('/getFeedMonSettingsForCron', async (req, res) => {
    try {
        const settings = await getFeedMonSettingsForCron();
        res.json({
            success: true,
            data: settings
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            error: error.message || 'Failed to get feed monitoring settings for cron'
        });
    }
});

const createFeedMonMediaHandler = (async (request, response) => {
    try {
        const { feedmonLocationId, mediaUrl, mediaType, epoch } = request.body;

        if (!feedmonLocationId || !mediaUrl || !mediaType || !epoch) {
            return response.status(400).send('Missing required fields: feedmonLocationId, mediaUrl, mediaType, and epoch are required');
        }

        const media = await createFeedMonMedia({
            feedmonLocationId,
            mediaUrl,
            mediaType,
            epoch: parseInt(epoch)
        });

        response.status(200).send(media || {});
    } catch (error) {
        console.error('Error in createFeedMonMediaHandler:', error);
        response.status(400).send(error.message || 'Failed to upload media');
    }
});

const getFeedMonMediaByLocationIdHandler = (async (request, response) => {
    try {
        const { feedmonLocationId } = request.params;

        if (!feedmonLocationId) {
            return response.status(400).send('feedmonLocationId is required');
        }

        const media = await getFeedMonMediaByLocationId(feedmonLocationId);
        response.status(200).send(media || []);
    } catch (error) {
        console.error('Error in getFeedMonMediaByLocationIdHandler:', error);
        response.status(400).send(error.message || 'Failed to fetch media');
    }
});

const createHydrophoneLog = async (request, response) => {
    try {
        const { action, epoch, rawPacket } = request.body;

        if (!action || !epoch || rawPacket === undefined) {
            return response.status(400).send({ error: 'Missing required fields: action, epoch and rawPacket' });
        }

        let dtFromEpoc = new Date(0);
        dtFromEpoc.setSeconds(epoch);
        let epochDate = dtFromEpoc.toISOString();

        const doc = {
            '@timestamp': epochDate,
            action,
            epoch,
            rawPacket,
            userId: request.user?.userId || null,
            userName: request.user?.userName || null
        };

        const result = await indexBulkDataToELK(HYDROPHONE_LOGS_INDEX, [
            { index: { _index: HYDROPHONE_LOGS_INDEX } },
            doc
        ]);

        if (result?.errors) {
            logger.error(`[createHydrophoneLog] ELK bulk write rejected: ${JSON.stringify(result.items?.[0]?.index?.error || result).slice(0, 500)}`);
            return response.status(500).send({ error: 'Failed to index log' });
        }

        response.status(201).send({ message: 'Log stored successfully' });
    } catch (error) {
        logger.error(`[createHydrophoneLog] ${error.message}`);
        response.status(500).send({ error: 'Internal server error' });
    }
};

// Last UPDATED_FEEDING_CONTROLS device log for a hydrophone location (optionally pinned to a deviceId).
const getLastFeedingControlsLog = async (req, res) => {
    try {
        const { hydrophoneLocationId, deviceId } = req.query;
        if (!hydrophoneLocationId) {
            return res.status(400).send('Missing required field: hydrophoneLocationId');
        }

        const filter = [
            { term: { locationId: hydrophoneLocationId } },
            { term: { action: HYDROPHONE_LOG_ACTION_TYPE.UPDATED_FEEDING_CONTROLS } },
            { term: { deviceType: 'Hydrophone' } }
        ];
        if (deviceId) filter.push({ term: { deviceId } });

        const result = await getDataFromELK('iot-device-logs', JSON.stringify({
            size: 1,
            sort: [{ '@timestamp': { order: 'desc' } }],
            query: { bool: { filter } }
        }));
        if (result?.error) throw new Error(JSON.stringify(result.error));

        const src = result?.hits?.hits?.[0]?._source;
        if (!src) {
            return res.status(404).send('No UPDATED_FEEDING_CONTROLS log found for this hydrophoneLocationId');
        }

        const epoch = src['@timestamp'] ? Math.floor(new Date(src['@timestamp']).getTime() / 1000) : null;
        res.status(200).json({ ...src, epoch });
    } catch (error) {
        logger.error(`[getLastFeedingControlsLog] ${error.message}`);
        res.status(500).send('Internal server error');
    }
};

const getHydrophoneElasticPackets = async (req, res) => {
    try {
        const { startDate, endDate, hydrophoneLocationId, includeIntake = 'true', includeLogs = 'true', fields } = req.query;
        if (!startDate || !endDate || !hydrophoneLocationId) {
            return res.status(400).send('Missing required fields: startDate, endDate and hydrophoneLocationId');
        }

        const shouldIncludeIntake = includeIntake !== 'false';
        const shouldIncludeLogs = includeLogs !== 'false';

        // fields: optional comma-separated list (or repeated ?fields=) of intake packet properties to
        // return, e.g. fields=epoch,cycleType,intake. Omitted -> the whole intake packet is returned.
        const intakeFields = [...new Set((Array.isArray(fields) ? fields : [fields])
            .flatMap(f => String(f ?? '').split(','))
            .map(f => f.trim())
            .filter(Boolean))];
        const hasIntakeFields = intakeFields.length > 0;

        const elkBody = JSON.stringify({
            size: 10000,
            sort: [{ '@timestamp': { order: 'desc' } }],
            ...(hasIntakeFields && { _source: intakeFields }),
            query: {
                bool: {
                    filter: [
                        { range: { '@timestamp': { gte: startDate, lte: endDate } } },
                        { term: { hydrophoneLocationId } }
                    ]
                }
            }
        });

        const deviceLogsBody = JSON.stringify({
            size: 10000,
            sort: [{ '@timestamp': { order: 'desc' } }],
            query: {
                bool: {
                    filter: [
                        { range: { '@timestamp': { gte: startDate, lte: endDate } } },
                        { term: { locationId: hydrophoneLocationId } },
                        { term: { action: 'UPDATED_FEEDING_CONTROLS' } },
                        { term: { deviceType: 'Hydrophone' } }
                    ]
                }
            }
        });

        const [hydrophoneResult, deviceLogsResult] = await Promise.all([
            shouldIncludeIntake ? getDataFromELK('iot-hydrophone-to-feeder-updates', elkBody) : Promise.resolve(null),
            shouldIncludeLogs ? getDataFromELK('iot-device-logs', deviceLogsBody) : Promise.resolve(null)
        ]);

        const hydrophoneHits = shouldIncludeIntake
            ? (hydrophoneResult?.hits?.hits || []).map(h => hasIntakeFields
                ? Object.fromEntries(intakeFields.map(f => [f, h._source?.[f] ?? null]))
                : { ...h._source, _index: h._index, type: 'intake' })
            : [];
        const deviceLogsHits = shouldIncludeLogs
            ? (deviceLogsResult?.hits?.hits || []).map(h => {
                const src = h._source;
                const epoch = src['@timestamp'] ? Math.floor(new Date(src['@timestamp']).getTime() / 1000) : 0;
                return { ...src, epoch, _index: h._index, type: 'log' };
            })
            : [];

        const combined = [...hydrophoneHits, ...deviceLogsHits].sort((a, b) => {
            const ta = a.epoch != null ? a.epoch : (a['@timestamp'] ? Math.floor(new Date(a['@timestamp']).getTime() / 1000) : 0);
            const tb = b.epoch != null ? b.epoch : (b['@timestamp'] ? Math.floor(new Date(b['@timestamp']).getTime() / 1000) : 0);
            return tb - ta;
        });

        res.status(200).json(combined);
    } catch (error) {
        logger.error(`[getHydrophoneElasticPackets] ${error.message}`);
        res.status(500).send('Internal server error');
    }
};


const getHydrophoneFwVersionChanges = async (req, res) => {
    try {
        const { deviceId, locationId, startDate = 'now-90d', endDate = 'now' } = req.query;
        if (!deviceId === !locationId) {
            return res.status(400).send('Provide exactly one of deviceId or locationId');
        }
        if ((req.query.startDate && isNaN(Date.parse(startDate))) || (req.query.endDate && isNaN(Date.parse(endDate)))) {
            return res.status(400).send('startDate and endDate must be valid dates');
        }

        const details = await getHydrophoneLocationsByDeviceOrLocationIdFromDB({ deviceId, locationId });
        if (deviceId && details.length === 0) {
            return res.status(404).send('No hydrophone location found for this deviceId');
        }

        // Most packets carry no deviceId, so a device's history is read through its location(s)
        const locationIds = locationId ? [locationId] : [...new Set(details.map(d => d.hydrophoneLocationId))];
        const locations = await Promise.all(locationIds.map(async (hydrophoneLocationId) => {
            const { changes, ...latest } = await getHydrophoneFwVersionChangesFromELK(hydrophoneLocationId, startDate, endDate);
            const locationDetails = details.filter(d => d.hydrophoneLocationId === hydrophoneLocationId);
            const { hydrophoneLocationName, status, pondId, pondName, farmId, farmName, timezone } = locationDetails[0] || {};
            return {
                hydrophoneLocationId,
                hydrophoneLocationName,
                status,
                deviceIds: locationDetails.map(d => d.deviceId),
                pondId,
                pondName,
                farmId,
                farmName,
                timezone,
                ...latest,
                changes: changes.reverse()
            };
        }));

        res.status(200).json({ startDate, endDate, locations });
    } catch (error) {
        logger.error(`[getHydrophoneFwVersionChanges] ${error.message}`);
        res.status(500).send('Internal server error');
    }
};

const neo4jNum = (v) => (v && typeof v === 'object' && typeof v.toNumber === 'function') ? v.toNumber() : Number(v || 0);
const roundIntake = (v) => (v === null || v === undefined ? null : Math.round(Number(v) * 100) / 100);

// Current farm day in the farm's timezone - before resetTime it is still the previous day
const getCurrentFarmDate = (tz, resetTime) => {
    const date = tz ? convertTZ(new Date(), tz) : new Date();
    if (date.getHours() * 60 + date.getMinutes() < resetTime) {
        date.setDate(date.getDate() - 1);
    }
    return date;
};

const toIntakeStats = (row, prefix) => ({
    todayMedian: roundIntake(row?.[`${prefix}TodayMedian`]),
    yesterdayMedian: roundIntake(row?.[`${prefix}YesterdayMedian`]),
    last3DaysMedian: roundIntake(row?.[`${prefix}Last3DaysMedian`]),
    todayAverage: roundIntake(row?.[`${prefix}TodayAverage`]),
    yesterdayAverage: roundIntake(row?.[`${prefix}YesterdayAverage`]),
    last3DaysAverage: roundIntake(row?.[`${prefix}Last3DaysAverage`])
});

// Per zone intake summary for a pond from iot.hydrophone_feeder_updates, by farm day (farm resetTime):
// calling_end median today / yesterday / last 3 days + last 3 days average, and the same over all
// cycle_end packets (allCycles). Last 3 days = the 3 completed farm days before today. Only intake
// packets followed by a primary feeder feeding packet within HYDROPHONE_INTAKE_FEEDING_BUFFER_MINUTES count.
const getPondZoneIntakeSummary = async (req, res) => {
    try {
        const { pondId } = req.query;
        if (!pondId) {
            return res.status(400).json({ error: 'Missing required field: pondId' });
        }

        const zones = await getPondHydrophoneZonesFromDB(pondId);
        if (zones.length === 0) {
            return res.status(404).json({ error: 'No hydrophone zones found for this pondId' });
        }

        const { timezone } = zones[0];
        const resetTime = neo4jNum(zones[0].resetTime);
        const today = format(getCurrentFarmDate(timezone, resetTime), 'yyyy-MM-dd');

        const locationIds = [];
        const zoneIds = [];
        const primaryFeederLocationIds = [];
        zones.forEach(z => z.hydrophoneLocationIds.forEach(id => {
            locationIds.push(id);
            zoneIds.push(z.zoneId);
            primaryFeederLocationIds.push(z.primaryFeederLocationId);
        }));

        const rows = await getZoneIntakeSummaryFromDB(locationIds, zoneIds, primaryFeederLocationIds, timezone, resetTime, today,
            HYDROPHONE_CYCLE_TYPE.CALLING_END, HYDROPHONE_CYCLE_TYPE.CYCLE_END, HYDROPHONE_INTAKE_FEEDING_BUFFER_MINUTES);
        const rowByZone = new Map(rows.map(r => [r.zoneId, r]));

        res.status(200).json(zones.map(z => ({
            zoneId: z.zoneId,
            zoneName: z.zoneName,
            hydrophoneLocationIds: z.hydrophoneLocationIds,
            callingEnd: toIntakeStats(rowByZone.get(z.zoneId), 'callingEnd'),
            allCycles: toIntakeStats(rowByZone.get(z.zoneId), 'allCycles')
        })));
    } catch (error) {
        logger.error(`[getPondZoneIntakeSummary] ${error.message}`);
        res.status(500).send('Internal server error');
    }
};

// calling_end / cycle_end readings of a zone that getPondZoneIntakeSummary counts: farm days today-3..today,
// only intake packets followed by a primary feeder feeding packet within HYDROPHONE_INTAKE_FEEDING_BUFFER_MINUTES
const getZoneIntakeReadings = async (req, res) => {
    try {
        const { zoneId } = req.query;
        if (!zoneId) {
            return res.status(400).json({ error: 'Missing required field: zoneId' });
        }

        const zone = await getZoneHydrophoneLocationsFromDB(zoneId);
        if (!zone) {
            return res.status(404).json({ error: 'No hydrophone locations found for this zoneId' });
        }

        const resetTime = neo4jNum(zone.resetTime);
        const today = format(getCurrentFarmDate(zone.timezone, resetTime), 'yyyy-MM-dd');
        const readings = await getZoneIntakeReadingsFromDB(zone.hydrophoneLocationIds, zone.primaryFeederLocationId, zone.timezone, resetTime, today,
            [HYDROPHONE_CYCLE_TYPE.CALLING_END, HYDROPHONE_CYCLE_TYPE.CYCLE_END], HYDROPHONE_INTAKE_FEEDING_BUFFER_MINUTES);

        res.status(200).json(readings);
    } catch (error) {
        logger.error(`[getZoneIntakeReadings] ${error.message}`);
        res.status(500).send('Internal server error');
    }
};

// Hydrophone routes
hydrophoneApiRouter.post('/upsertHydrophoneConfig', authenticateUser, logUserActivity, upsertHydrophoneConfig);
hydrophoneApiRouter.post('/createHydrophoneReadings', authenticateUser, logUserActivity, createHydrophoneReadings);
hydrophoneApiRouter.post('/createHydrophoneReadings/v2', authenticateUser, logUserActivity, createHydrophoneReadingsV2);
hydrophoneApiRouter.post('/createHydrophoneIntake', authenticateUser, logUserActivity, createHydrophoneIntake);
hydrophoneApiRouter.post('/deleteHydrophoneIntake', authenticateUser, logUserActivity, deleteHydrophoneIntake);
hydrophoneApiRouter.post('/updateLabels', authenticateUser, logUserActivity, updateLabels);
hydrophoneApiRouter.get('/getHydrophoneReadings', getHydrophoneReadings);
hydrophoneApiRouter.get('/getFixedPointsHydrophoneReadings', getFixedPointsHydrophoneReadings);
hydrophoneApiRouter.get('/getFixedPointsHydrophoneReadings/v2', getFixedPointsHydrophoneReadingsV2);
hydrophoneApiRouter.get('/getHydrophoneIntakes', getHydrophoneIntakes);
hydrophoneApiRouter.get('/getPondZoneIntakeSummary', getPondZoneIntakeSummary);
hydrophoneApiRouter.get('/getZoneIntakeReadings', getZoneIntakeReadings);
hydrophoneApiRouter.get('/getRecentHydrophoneDevices', getRecentHydrophoneDevices);
hydrophoneApiRouter.get('/getconfiguration', getconfiguration);
hydrophoneApiRouter.get('/getconfiguration/v2', getconfigurationV2);
hydrophoneApiRouter.post('/updateFeeder', authenticateUser, logUserActivity, updateFeeder);
hydrophoneApiRouter.get('/getFeedrateAdjusted', getFeedrateAdjusted);
hydrophoneApiRouter.post('/setFeederConfig', authenticateUser, logUserActivity, setFeederConfig);
hydrophoneApiRouter.post('/setFeederConfigToZone', authenticateUser, logUserActivity, setFeederConfigToZone);
hydrophoneApiRouter.post('/setFeederConfigToZonev2', authenticateUser, logUserActivity, setFeederConfigToZoneV2);
hydrophoneApiRouter.post('/createHydrophoneMonitoringAlert', authenticateUser, logUserActivity, createHydrophoneMonitoringAlert);
hydrophoneApiRouter.post('/resolveHydrophoneMonitoringAlert', authenticateUser, logUserActivity, resolveHydrophoneMonitoringAlert);


hydrophoneApiRouter.post('/createBulkFeedMonSettings', authenticateUser, logUserActivity, createBulkFeedMonSettings);
hydrophoneApiRouter.post('/createFeedMonSettings', authenticateUser, logUserActivity, createFeedMonSettings);
hydrophoneApiRouter.get('/getFeedMonSettings/:id', getFeedMonSettings);
hydrophoneApiRouter.get('/getFeedMonSettingsByFarm/:farmId', getFeedMonSettingsByFarm);
hydrophoneApiRouter.put('/updateFeedMonSettings/:id', authenticateUser, logUserActivity, updateFeedMonSettings);
hydrophoneApiRouter.delete('/deleteFeedMonSettings/:id', authenticateUser, logUserActivity, deleteFeedMonSettings);
hydrophoneApiRouter.post('/hydrophoneEpisodeFeedReport', authenticateUser, logUserActivity, hydrophoneFeedReportUpload.single('image'), createHydrophoneFeedReport);
hydrophoneApiRouter.get('/getHydrophoneReadingsGaps', getHydrophoneReadingsGaps);

hydrophoneApiRouter.post('/feedmon/media', authenticateUser, logUserActivity, createFeedMonMediaHandler);
hydrophoneApiRouter.get('/feedmon/media/:feedmonLocationId', getFeedMonMediaByLocationIdHandler);
hydrophoneApiRouter.get('/getHydrophoneLatestReadings', getHydrophoneLatestReadings);
hydrophoneApiRouter.get('/getHydrophoneIntakeLatestReadings', getHydrophoneIntakeLatestReadings);
hydrophoneApiRouter.get('/getHydrophoneData', authenticateJWT, getHydrophoneData);
hydrophoneApiRouter.get('/getHydrophonesByPondName', authenticateJWT, getHydrophonesByPondName);

hydrophoneApiRouter.get('/getRecentHydrophoneDevicesFromELK', getRecentHydrophoneDevicesFromELK);
hydrophoneApiRouter.get('/getHydrophoneElasticPackets', getHydrophoneElasticPackets);
hydrophoneApiRouter.get('/getLastFeedingControlsLog', getLastFeedingControlsLog);
hydrophoneApiRouter.get('/getHydrophoneFwVersionChanges', getHydrophoneFwVersionChanges);

hydrophoneApiRouter.post('/createHydrophoneLog', authenticateUser, createHydrophoneLog);