import 'dotenv/config';
import { AckPolicy, connect, JSONCodec } from "nats";
import { formatInTimeZone } from 'date-fns-tz';
import { CATEGORY, IOM_FEEDER_CATEGORY, FEEDER_FRAME_INFO, SENSOR_TYPE, SUB_CATEGORY, FDC_RESTART_TRIGGER_REASON, JKONG_MOTOR_RESTART_REASON, GREY_MOTOR_RESTART_REASON } from '../enum.js';
import { checkAllRssiValuesLowForLast30Mins, getActiveMonitoringAlertsByDeviceIdsFromDB, getLatestMonitoringAlertsFromDB } from '../interfaces/db/alerts.js';
import { getFeederDetailsByLocationsIdsFromDB, resolveBulkMonitoringAlertsToDB } from '../interfaces/db/device.js';
import { createFeederReadingsToDB, createFeederReadingsToClickHouse } from "../interfaces/db/feeder-sensor.js";
import { getLatestIomAlarmsFromDB, getLatestResolvedIomAlarmsFromDB } from '../interfaces/db/alarms/monitoring_alarms.js';
import { logger } from '../interfaces/logger.js';
import { pushAlertsToNATS, pushIomMonitoringAlarmToNATS, pushMonitoringAlertsToNATS } from '../interfaces/nats/publisher.js';
import { getFaultCategoryAndSubCategory } from '../utils.js';
import { getIomAlarmCode, IOM_ALARM_SEVERITY } from '../utils/iom-alarms/feeder.js';
import { ensureConsumer } from '../interfaces/nats/nats_context.js';
const nc = await connect({ servers: "localhost" });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

await ensureConsumer(jsm, "FEEDER", {
    name: "sync-feeder-pg",
    durable_name: "sync-feeder-pg",
    ack_policy: AckPolicy.Explicit,
});
const consumerA = await js.consumers.get("FEEDER", "sync-feeder-pg");

const pull = async () => {
    let iter = await consumerA.fetch({ max_messages: 100, expires: 1000 });
    const dataToInsert = [];
    const alertsToInsert = [];
    const restartFrames = [];
    const fwUpdateFrames = [];
    const messagesAck = [];
    for await (const m of iter) {
        try {
            messagesAck.push(m);
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                const {
                    zoneId = "", deviceId = "", rssi = 0, epoch, feederLocationId = "", pondId = "", hydrophoneLocationId = "", hydrophoneDeviceId = "", frameType = "", seqNo: legacySeqNo = 0, frameSeqNo, isFwUpdated = false, lat = "", lng = "", offsetTime = 0, operationMode = 0, eachSpinFeed = 0, rotationsPerDose = 0, feedInterval = 0, tillWhatTime = 0, feederStatus = 0, feedDispensed = 0, gramsPerRotation = 0, dispenseRate = 0, todayDispensedFeed = 0, todayExpectedFeed = 0, fdcFault = 0, systemFault = 0, controlledBy = 0, fdsState = 0, pondSlotId = 0, feederSlotId = 0, scheduleId = 0, totalFeed = 0, startTime = 0, endTime = 0, dispensedSpinFeed = 0, withFeedCurrent = 0, withoutFeedCurrent = 0, frameInfo = -1, slotDispensedFeed = 0, faultCodes = [], isReboot = -1, battVolt = 0, tz = "", fwVersion = 0, fdcFwVersion = 0,
                    wifiSsid = "", wifiCredMode = 0, routerMac = "", defaultBSSID = "", deviceType = "", motorType = 0, timeSource: legacyTimeSource = 0, timeSyncSource, tzHour = 0, tzMin = 0, timeInMin = 0, day = 0, lastResetday = 0, farmId = "", satelliteCount = 0, getCfgRsn = 0, minVolt = 0, liveCurr = 0, spinnerMotorRpm = 0, desiredAugerRotations = 0, actualAugerRotations = 0, augerOnTime = 0, maxCycleTime = 0, backupFeed = 0, maxFeedLimit = 0, batteryState = 0, configVer = 0, routineVer = 0, feedStartTime = 0, feedStopTime = 0, maxDayFeed = 0, isSlotAct = false, isSchAct = false, feedRate = 0, fdcStopReason = 0, fdcComFltCnt = 0, fdcComFltRsn = 0, configStatus = 0, routineStatus = 0, FdcRstTrigRsn = 0, fdcRestartReason = 0, fdsFltRstCnt = 0, spnrFlt = 0, agrFlt = 0, isHistory = 0,
                    tdfRstTime = 0, totalCycleCnt = 0, cyclesFailed = 0, cycleStatus = 0, emptyCycles = 0, cycleFailReason = 0, continueFeed = true, mismatches = [],
                    apSwitchRsn = 0, prevApSwitchRsn = 0, prevApBssid = "", freeHeap = 0, minHeap = 0, maxBlock = 0, prefSwSt = 0, freeRam = 0,
                    prefScanSt = 0, todayEmptyCyclesFeed = 0, hourOfDay = 0, hourFeed = 0
                } = item;

                // Firmware renamed seqNo->frameSeqNo and timeSource->timeSyncSource; accept either.
                const seqNo = frameSeqNo ?? legacySeqNo;
                const timeSource = timeSyncSource ?? legacyTimeSource;

                dataToInsert.push({
                    zoneId, deviceId, rssi, epoch, epochDate, feederLocationId, pondId, hydrophoneLocationId, hydrophoneDeviceId, frameType, seqNo, lat, lng, offsetTime, operationMode, eachSpinFeed, rotationsPerDose, feedInterval, tillWhatTime, feederStatus, feedDispensed, gramsPerRotation, dispenseRate, todayDispensedFeed, todayExpectedFeed, fdcFault, systemFault, controlledBy, fdsState, pondSlotId, feederSlotId, scheduleId, totalFeed, startTime, endTime, dispensedSpinFeed, withFeedCurrent, withoutFeedCurrent, slotDispensedFeed, frameInfo, fwVersion, fdcFwVersion,
                    wifiSsid, wifiCredMode, routerMac, defaultBSSID, isFwUpdated, deviceType, motorType, timeSource, tz, tzHour, tzMin, timeInMin, day, lastResetday, farmId, satelliteCount, isReboot, getCfgRsn, battVolt, minVolt, liveCurr, spinnerMotorRpm, desiredAugerRotations, actualAugerRotations, augerOnTime, maxCycleTime, backupFeed, maxFeedLimit, batteryState, configVer, routineVer, feedStartTime, feedStopTime, maxDayFeed, isSlotAct, isSchAct, feedRate, fdcStopReason, fdcComFltCnt, fdcComFltRsn, configStatus, routineStatus, FdcRstTrigRsn, fdcRestartReason, fdsFltRstCnt, spnrFlt, agrFlt, faultCodes, isHistory: !!isHistory,
                    tdfRstTime, totalCycleCnt, cyclesFailed, cycleStatus, emptyCycles, cycleFailReason, continueFeed, mismatches,
                    apSwitchRsn, prevApSwitchRsn, prevApBssid, freeHeap, minHeap, maxBlock, prefSwSt, freeRam,
                    prefScanSt, todayEmptyCyclesFeed, hourOfDay, hourFeed
                });

                switch (frameInfo) {
                    case FEEDER_FRAME_INFO.DEVICE_RESTART:
                        await pushAlertsToNATS({ deviceId, locationId: feederLocationId, epochDate, device: SENSOR_TYPE.FEEDER, alertType: "DEVICE_RESTART" });
                        break;
                    case FEEDER_FRAME_INFO.FEEDER_EMPTY:
                        await pushAlertsToNATS({ deviceId, locationId: feederLocationId, epochDate, device: SENSOR_TYPE.FEEDER, alertType: "FEEDER_EMPTY" });
                        break;
                    case FEEDER_FRAME_INFO.ETEST:
                        await pushAlertsToNATS({ deviceId, locationId: feederLocationId, epochDate, device: SENSOR_TYPE.FEEDER, alertType: "ETEST" });
                        break;
                    case FEEDER_FRAME_INFO.INVALID_CONFIGURATION:
                        await pushAlertsToNATS({ deviceId, locationId: feederLocationId, epochDate, device: SENSOR_TYPE.FEEDER, alertType: "INVALID_CONFIGURATION" });
                        break;
                    case FEEDER_FRAME_INFO.FDS_FAULT:
                        await pushAlertsToNATS({ deviceId, locationId: feederLocationId, epochDate, device: SENSOR_TYPE.FEEDER, alertType: "FDS_FAULT" });
                        break;
                    case FEEDER_FRAME_INFO.FEED_STUCK:
                        await pushAlertsToNATS({ deviceId, locationId: feederLocationId, epochDate, device: SENSOR_TYPE.FEEDER, alertType: "FEED_STUCK" });
                        break;
                    case FEEDER_FRAME_INFO.FDS_COMMUNICATION_FAULT:
                        await pushAlertsToNATS({ deviceId, locationId: feederLocationId, epochDate, device: SENSOR_TYPE.FEEDER, alertType: "FDS_COMMUNICATION_FAULT" });
                        break;
                    case FEEDER_FRAME_INFO.REPEATED_FDS_FAULT:
                        await pushAlertsToNATS({ deviceId, locationId: feederLocationId, epochDate, device: SENSOR_TYPE.FEEDER, alertType: "REPEATED_FDS_FAULT" });
                        break;
                    default:
                        break;
                }
                if (faultCodes.length > 0 && frameType === 'F' && seqNo > 1 && isFwUpdated !== true) {
                    alertsToInsert.push({
                        deviceId, locationId: feederLocationId, epoch, epochDate, sensorType: SENSOR_TYPE.FEEDER, faultCodes, isReboot, fdcFault, battVolt, rssi, motorType, FdcRstTrigRsn, fdcRestartReason, isHistory: !!isHistory,
                        routerMac, defaultBSSID, fwVersion, isFwUpdated, fdcComFltCnt, fdcComFltRsn
                    });
                }
                // seqNo 0 also shows up on the first frame after a restart (not just 1) --
                // treat both as restart frames so stale active alarms actually get closed.
                if (faultCodes.length > 0 && seqNo <= 1  && isFwUpdated !== true) {
                    restartFrames.push({
                        deviceId, locationId: feederLocationId, epoch, epochDate, sensorType: SENSOR_TYPE.FEEDER, faultCodes, isReboot, fdcFault, battVolt, rssi, motorType, FdcRstTrigRsn, fdcRestartReason, isHistory: !!isHistory,
                        routerMac, defaultBSSID, fwVersion, isFwUpdated, fdcComFltCnt, fdcComFltRsn
                    });
                }
                if (faultCodes.length > 0 && isFwUpdated === true) {
                    fwUpdateFrames.push({
                        deviceId, locationId: feederLocationId, epoch, epochDate, sensorType: SENSOR_TYPE.FEEDER, faultCodes, isReboot, fdcFault, battVolt, rssi, fwVersion, motorType, FdcRstTrigRsn, fdcRestartReason, isHistory: !!isHistory,
                        routerMac, defaultBSSID, isFwUpdated, fdcComFltCnt, fdcComFltRsn
                    });
                }
            }
        } catch (error) {
            logger.error(error.message);
        } finally {
            // Memory cleanup placeholder
        }
    }

    if (dataToInsert.length > 0) {
        try {
            await createFeederReadingsToDB(dataToInsert);
            logger.info('Feeder readings processed successfully');
        } catch (error) {
            logger.error('Error inserting feeder readings', error);
        }
    }

    // if (alertsToInsert.length > 0) {
    //     try {
    //         await createFeederAlertsToDB(alertsToInsert);
    //         logger.info('Feeder alerts processed successfully');
    //     } catch (error) {
    //         logger.error('Error inserting feeder alerts', error);
    //     }
    // }

    // if (restartFrames.length > 0) {
    //     try {
    //         await checkAndClearFeederAlertsOnRestartToDB(restartFrames);
    //         logger.info('Feeder restart frame processed successfully');
    //     } catch (error) {
    //         logger.error('Error processing restart frame', error);
    //     }
    // }

    // if (fwUpdateFrames.length > 0) {
    //     try {
    //         await checkAndClearFeederAlertsOnFwUpdateToDB(fwUpdateFrames);
    //         logger.info('Feeder FW update frame processed successfully');
    //     } catch (error) {
    //         logger.error('Error processing FW update frame', error);
    //     }
    // }
    
    if (alertsToInsert.length > 0 || restartFrames.length > 0 || fwUpdateFrames.length > 0) {
        try {
            await createIomMonitoringAlarmsToDB(alertsToInsert, restartFrames, fwUpdateFrames);
            logger.info('Feeder monitoring alarms processed successfully');
        } catch (error) {
            logger.error('Error inserting feeder monitoring alarms', error);
        }
    }

    for (const m of messagesAck) {
        m.ack();
    }
};

// const checkAndClearFeederAlertsOnRestartToDB = async (restartFrames) => {
//     try {
//         if (!restartFrames || restartFrames.length === 0) {
//             return;
//         }

//         // Get unique deviceIds and locationIds from restartFrames
//         const uniqueDeviceIds = [...new Set(restartFrames.map(frame => frame.deviceId))];
//         const uniqueLocationIds = [...new Set(restartFrames.map(frame => frame.locationId))];

//         if (uniqueDeviceIds.length === 0 || uniqueLocationIds.length === 0) {
//             return;
//         }

//         // Fetch active monitoring alerts for these deviceIds and feeder details for locationIds to get farm/pond information
//         const [activeAlerts, feederDetails] = await Promise.all([getActiveMonitoringAlertsByDeviceIdsFromDB(uniqueDeviceIds), getFeederDetailsByLocationsIdsFromDB(uniqueLocationIds)]);

//         // Group restartFrames by deviceId for easier lookup
//         const deviceRestartFrames = {};
//         for (const frame of restartFrames) {
//             if (!deviceRestartFrames[frame.deviceId]) {
//                 deviceRestartFrames[frame.deviceId] = [];
//             }
//             deviceRestartFrames[frame.deviceId].push(frame);
//         }

//         // Group feeder details by locationId
//         const feederDetailsMap = {};
//         for (const detail of feederDetails) {
//             feederDetailsMap[detail.locationId] = detail;
//         }

//         const alertsToResolve = [];
//         const alertsToCreate = [];

//         // Process each active alert to check if faults are still active
//         for (const alert of activeAlerts) {
//             const { deviceId, sensorLocationId, subCategory, category } = alert;
//             const deviceFrames = deviceRestartFrames[deviceId] || [];

//             // Find the restart frame for this sensor location
//             const locationFrame = deviceFrames.find(frame => frame.locationId === sensorLocationId);

//             if (locationFrame) {
//                 // Get current active fault subcategories from the restart frame
//                 const activeFaults = [];
//                 for (const faultCodeObj of locationFrame.faultCodes) {
//                     if (faultCodeObj.fs === 1) { // fs=1 means active/fault
//                         const { category: faultCategory, subCategory: faultSubCategory } = getFaultCategoryAndSubCategory(
//                             faultCodeObj.fc,
//                             locationFrame.isReboot,
//                             locationFrame.fdcFault
//                         );
//                         activeFaults.push({ category: faultCategory, subCategory: faultSubCategory });
//                     }
//                 }

//                 // Check if the alert's category+subCategory combination is still active
//                 const isStillActive = activeFaults.some(fault =>
//                     fault.category === category && fault.subCategory === subCategory
//                 );

//                 // If the alert's fault is not in the active faults list, resolve it
//                 if (!isStillActive) {
//                     alertsToResolve.push({
//                         ...alert,
//                         isResolved: true,
//                         faultResolvedAt: locationFrame.epochDate,
//                     });
//                 }
//             }
//         }

//         // Check for active faults that don't have corresponding alerts and create them
//         for (const deviceId of uniqueDeviceIds) {
//             const deviceFrames = deviceRestartFrames[deviceId] || [];

//             for (const locationFrame of deviceFrames) {
//                 const feederDetail = feederDetailsMap[locationFrame.locationId];
//                 if (!feederDetail) continue;

//                 // Get active faults for this location
//                 for (const faultCodeObj of locationFrame.faultCodes) {
//                     if (faultCodeObj.fs === 1) { // fs=1 means active/fault
//                         const { category, subCategory } = getFaultCategoryAndSubCategory(
//                             faultCodeObj.fc,
//                             locationFrame.isReboot,
//                             locationFrame.fdcFault
//                         );

//                         // Check if there's already an active alert for this category+subCategory combination
//                         const existingAlert = activeAlerts.find(alert =>
//                             alert.deviceId === deviceId &&
//                             alert.sensorLocationId === locationFrame.locationId &&
//                             alert.category === category &&
//                             alert.subCategory === subCategory
//                         );

//                         // If no existing alert, create one
//                         if (!existingAlert) {
//                             alertsToCreate.push({
//                                 deviceId,
//                                 sensorType: SENSOR_TYPE.FEEDER,
//                                 sensorLocationId: locationFrame.locationId,
//                                 sensorLocationName: feederDetail.locationName,
//                                 farmId: feederDetail.farmId,
//                                 farmName: feederDetail.farmName,
//                                 pondId: feederDetail.pondId,
//                                 pondName: feederDetail.pondName,
//                                 faultGroup: category,
//                                 faultCause: subCategory,
//                                 category,
//                                 subCategory,
//                                 isResolved: category === CATEGORY.DEVICE_REBOOT,
//                                 faultOccurredAt: locationFrame.epochDate,
//                                 faultValue: subCategory == SUB_CATEGORY.LOW_BATTERY ? String(locationFrame.battVolt) :
//                                     subCategory == SUB_CATEGORY.LOW_RSSI ? String(locationFrame.rssi) : ''
//                             });
//                         }
//                     }
//                 }
//             }
//         }

//         // Resolve existing unresolved DEVICE_REBOOT alerts — a restart frame always closes them
//         const existingDeviceRebootAlerts = activeAlerts.filter(alert =>
//             uniqueLocationIds.includes(alert.sensorLocationId) && alert.category === CATEGORY.DEVICE_REBOOT
//         );
//         if (existingDeviceRebootAlerts.length > 0) {
//             await resolveBulkMonitoringAlertsToDB(existingDeviceRebootAlerts);
//             logger.info(`Resolved ${existingDeviceRebootAlerts.length} existing DEVICE_REBOOT alerts on restart`);
//         }

//         // Resolve alerts that are no longer active
//         if (alertsToResolve.length > 0) {
//             const resolvePromises = alertsToResolve.map(alert => {
//                 const feederDetail = feederDetailsMap[alert.sensorLocationId];
//                 return pushMonitoringAlertsToNATS({
//                     deviceId: alert.deviceId,
//                     sensorType: SENSOR_TYPE.FEEDER,
//                     sensorLocationId: alert.sensorLocationId,
//                     sensorLocationName: feederDetail?.locationName || '',
//                     farmId: feederDetail?.farmId || '',
//                     farmName: feederDetail?.farmName || '',
//                     pondId: feederDetail?.pondId || '',
//                     pondName: feederDetail?.pondName || '',
//                     faultGroup: alert.faultGroup,
//                     faultCause: alert.faultCause,
//                     category: alert.category,
//                     subCategory: alert.subCategory,
//                     isResolved: true,
//                     faultOccurredAt: alert.faultResolvedAt,
//                     faultValue: ''
//                 });
//             });

//             await Promise.all(resolvePromises);
//             logger.info(`Auto-resolved ${alertsToResolve.length} feeder alerts based on restart frames`);
//         }

//         // Create alerts for active faults that don't exist
//         if (alertsToCreate.length > 0) {
//             const createPromises = alertsToCreate.map(alert =>
//                 pushMonitoringAlertsToNATS(alert)
//             );

//             await Promise.all(createPromises);
//             logger.info(`Auto-created ${alertsToCreate.length} feeder alerts for active faults in restart frames`);
//         }

//     } catch (error) {
//         logger.error('Error processing feeder restart frames:', error);
//     } finally {
//         // Clean up
//     }
// };
// const checkAndClearFeederAlertsOnFwUpdateToDB = async (fwUpdateFrames) => {
//     try {
//         if (!fwUpdateFrames || fwUpdateFrames.length === 0) {
//             return;
//         }

//         // Get unique deviceIds and locationIds from restartFrames
//         const uniqueDeviceIds = [...new Set(fwUpdateFrames.map(frame => frame.deviceId))];
//         const uniqueLocationIds = [...new Set(fwUpdateFrames.map(frame => frame.locationId))];

//         if (uniqueDeviceIds.length === 0 || uniqueLocationIds.length === 0) {
//             return;
//         }

//         // Fetch active monitoring alerts for these deviceIds and feeder details for locationIds to get farm/pond information
//         const [activeAlerts, feederDetails] = await Promise.all([getActiveMonitoringAlertsByDeviceIdsFromDB(uniqueDeviceIds), getFeederDetailsByLocationsIdsFromDB(uniqueLocationIds)]);

//         // Group fwUpdateFrames by deviceId for easier lookup
//         const deviceFwUpdateFrames = {};
//         for (const frame of fwUpdateFrames) {
//             if (!deviceFwUpdateFrames[frame.deviceId]) {
//                 deviceFwUpdateFrames[frame.deviceId] = [];
//             }
//             deviceFwUpdateFrames[frame.deviceId].push(frame);
//         }

//         // Group feeder details by locationId
//         const feederDetailsMap = {};
//         for (const detail of feederDetails) {
//             feederDetailsMap[detail.locationId] = detail;
//         }

//         const alertsToCreate = [];
//         const alertsToResolve = [];

//         // Check for active faults that don't have corresponding alerts and create them
//         for (const deviceId of uniqueDeviceIds) {
//             const deviceFrames = deviceFwUpdateFrames[deviceId] || [];

//             for (const locationFrame of deviceFrames) {
//                 const feederDetail = feederDetailsMap[locationFrame.locationId];
//                 if (!feederDetail) continue;

//                 // Get active faults for this location
//                 for (const faultCodeObj of locationFrame.faultCodes) {
//                     if (faultCodeObj.fs === 1 && faultCodeObj.fc === "DR") {
//                         // DR fault on FW update: create a resolved FIRMWARE_UPLOAD alert
//                         alertsToCreate.push({
//                             deviceId,
//                             sensorType: SENSOR_TYPE.FEEDER,
//                             sensorLocationId: locationFrame.locationId,
//                             sensorLocationName: feederDetail.locationName,
//                             farmId: feederDetail.farmId,
//                             farmName: feederDetail.farmName,
//                             pondId: feederDetail.pondId,
//                             pondName: feederDetail.pondName,
//                             faultGroup: CATEGORY.FIRMWARE_UPLOAD,
//                             faultCause: SUB_CATEGORY.FIRMWARE_UPLOAD,
//                             category: CATEGORY.FIRMWARE_UPLOAD,
//                             subCategory: SUB_CATEGORY.FIRMWARE_UPLOAD,
//                             isResolved: true,
//                             faultOccurredAt: locationFrame.epochDate,
//                             faultValue: String(locationFrame.fwVersion)
//                         });
//                     } else {
//                         const { category, subCategory } = getFaultCategoryAndSubCategory(
//                             faultCodeObj.fc,
//                             locationFrame.isReboot,
//                             locationFrame.fdcFault
//                         );

//                         // Check if there's already an active alert for this category+subCategory combination
//                         const existingAlert = activeAlerts.find(alert =>
//                             alert.deviceId === deviceId &&
//                             alert.sensorLocationId === locationFrame.locationId &&
//                             alert.category === category &&
//                             alert.subCategory === subCategory
//                         );

//                         if (faultCodeObj.fs === 1 && !existingAlert) {
//                             // Active fault with no existing alert — create one
//                             alertsToCreate.push({
//                                 deviceId,
//                                 sensorType: SENSOR_TYPE.FEEDER,
//                                 sensorLocationId: locationFrame.locationId,
//                                 sensorLocationName: feederDetail.locationName,
//                                 farmId: feederDetail.farmId,
//                                 farmName: feederDetail.farmName,
//                                 pondId: feederDetail.pondId,
//                                 pondName: feederDetail.pondName,
//                                 faultGroup: category,
//                                 faultCause: subCategory,
//                                 category,
//                                 subCategory,
//                                 isResolved: false,
//                                 faultOccurredAt: locationFrame.epochDate,
//                                 faultValue: subCategory == SUB_CATEGORY.LOW_BATTERY ? String(locationFrame.battVolt) :
//                                     subCategory == SUB_CATEGORY.LOW_RSSI ? String(locationFrame.rssi) : ''
//                             });
//                         } else if (faultCodeObj.fs === 0 && existingAlert) {
//                             // Resolved fault with an existing active alert — resolve it
//                             alertsToResolve.push({
//                                 deviceId,
//                                 sensorType: SENSOR_TYPE.FEEDER,
//                                 sensorLocationId: locationFrame.locationId,
//                                 sensorLocationName: feederDetail.locationName,
//                                 farmId: feederDetail.farmId,
//                                 farmName: feederDetail.farmName,
//                                 pondId: feederDetail.pondId,
//                                 pondName: feederDetail.pondName,
//                                 faultGroup: category,
//                                 faultCause: subCategory,
//                                 category,
//                                 subCategory,
//                                 isResolved: true,
//                                 faultOccurredAt: locationFrame.epochDate,
//                                 faultValue: ''
//                             });
//                         }
//                     }
//                 }
//             }
//         }

//         // Resolve alerts for faults that are now cleared (fs === 0)
//         if (alertsToResolve.length > 0) {
//             const resolvePromises = alertsToResolve.map(alert =>
//                 pushMonitoringAlertsToNATS(alert)
//             );

//             await Promise.all(resolvePromises);
//             logger.info(`Auto-resolved ${alertsToResolve.length} feeder alerts based on FW update frames`);
//         }

//         // Create alerts for active faults that don't exist
//         if (alertsToCreate.length > 0) {
//             const createPromises = alertsToCreate.map(alert =>
//                 pushMonitoringAlertsToNATS(alert)
//             );

//             await Promise.all(createPromises);
//             logger.info(`Auto-created ${alertsToCreate.length} feeder alerts for active faults in FW update frames`);
//         }

//     } catch (error) {
//         logger.error('Error processing feeder FW update frames:', error);
//     } finally {
//         // Clean up
//     }
// };


const createIomMonitoringAlarmsToDB = async (alertsToInsert = [], restartFrames = [], fwUpdateFrames = []) => {
    try {
        const alarms = [];

        const buildAlarms = (frames, forceClose = false, isFwUpdate = false) => {
            for (const alert of frames) {
                const { faultCodes, isReboot, fdcFault, battVolt, rssi, isHistory = false } = alert;
                for (const { fc, fs } of faultCodes) {
                    if (forceClose && fs === 0) continue;
                    // if (fc === 'LR' && Number(rssi) > -80) continue;

                    // FDS clearing (fs:0) doesn't tell us which FDS sub-fault it was -- the
                    // current fdcFault value may no longer match what was actually active.
                    // Close both possible open alarms (each its own IOM_FEEDER_CATEGORY, see
                    // getIomAlarmCode's fdcFault>=101 / ===203 branches) rather than only the
                    // one fdcFault maps to -- resolveIomMonitoringAlarmsToDB matches these two
                    // categories regardless of sub_category for exactly this reason.
                    if (fc === 'FDS' && fs === 0) {
                        for (const alarmCode of ['AUGER_STALLED', 'SPINNER_STOPPED']) {
                            alarms.push({
                                ...alert, alarmCode, category: IOM_FEEDER_CATEGORY[alarmCode], subCategory: alarmCode,
                                severity: IOM_ALARM_SEVERITY[alarmCode], isHistory, isResolved: true, faultValue: ''
                            });
                        }
                        continue;
                    }

                    const iomAlarm = (isFwUpdate && fc === 'DR')
                        ? { alarmCode: 'FIRMWARE_UPDATE', category: CATEGORY.FIRMWARE_UPLOAD, subCategory: SUB_CATEGORY.FIRMWARE_UPLOAD, severity: 'info' }
                        : getIomAlarmCode(fc, isReboot, fdcFault);
                    if (!iomAlarm) continue;
                    if (iomAlarm.severity === 'info' && fs === 0) continue;
                    const { alarmCode, category, subCategory, severity } = iomAlarm;
                    alarms.push({
                        ...alert, alarmCode, category, subCategory, severity, isHistory,
                        isResolved: (isFwUpdate && fc === 'DR') ? forceClose : fs === 0,
                        faultValue: alarmCode === 'BATTERY_LOW' ? String(battVolt) :
                                    alarmCode === 'WEAK_SIGNAL'  ? String(rssi) : ''
                    });
                }
            }
        };

        buildAlarms(alertsToInsert);
        buildAlarms(restartFrames);
        buildAlarms(fwUpdateFrames, true, true);

        const allLocationIds = [...new Set([
            ...alarms.map(a => a.locationId),
            ...restartFrames.map(f => f.locationId)
        ])];

        if (alarms.length === 0 && restartFrames.length === 0) return;

        // Only locations with a history packet that might create a new alarm need the
        // resolved-alarms lookback -- avoids scanning resolved alarms for the whole batch.
        const historyCreateLocationIds = [...new Set(
            alarms.filter(a => a.isHistory && !a.isResolved).map(a => a.locationId)
        )];

        const [feederDetails, activeIomAlarms, resolvedIomAlarms] = await Promise.all([
            getFeederDetailsByLocationsIdsFromDB(allLocationIds),
            getLatestIomAlarmsFromDB(SENSOR_TYPE.FEEDER),
            getLatestResolvedIomAlarmsFromDB(SENSOR_TYPE.FEEDER, historyCreateLocationIds)
        ]);

        const feederDetailsMap = {};
        for (const d of feederDetails) feederDetailsMap[d.locationId] = d;

        const savePromises = [];
        for (const alarm of alarms) {
            const {
                deviceId, locationId, epoch, epochDate, alarmCode, category, subCategory, severity, isResolved, faultValue,
                motorType, FdcRstTrigRsn, fdcRestartReason, isHistory,
                routerMac, defaultBSSID, fwVersion, isFwUpdated, battVolt, fdcComFltCnt, fdcComFltRsn, isReboot
            } = alarm;
            // Packet epoch (seconds) of this frame -- used for the alarm row's epoch / alarm_resolved_epoch.
            const frameEpochSec = Number(epoch) || Math.floor(new Date(epochDate).getTime() / 1000);

            const existingAlarms = activeIomAlarms[locationId] || [];
            const existingAlarm = existingAlarms.find(a => a.subCategory === subCategory || a.alarmCode === alarmCode);

            // Critical / warning, fault cleared (fs:0): resolve every matching open alarm at this
            // location that opened before this frame's on-device epoch. Done before the feederDetail
            // lookup below and independent of it -- a clearing frame must still close a stale alarm
            // even if the feeder is now Inactive / detached in the graph (getFeederDetailsBy... would
            // return nothing and the row would be skipped). resolveIomMonitoringAlarmsToDB matches
            // only on (location, category, sub_category), so no feeder/pond/farm context is needed.
            // Applies to live and history (buffered) frames alike; .some() over all matching open
            // alarms so an unordered duplicate that happens to be newer than the frame can't hide an
            // older one that should be closed. duration (= alarm_resolved_epoch - epoch) is derived
            // per row in SQL by resolveIomMonitoringAlarmsToDB.
            if (isResolved && severity !== 'info') {
                const hasOlderOpenAlarm = existingAlarms.some(a =>
                    (a.subCategory === subCategory || a.alarmCode === alarmCode) &&
                    new Date(a.alarmOccurredAt) < new Date(epochDate)
                );
                if (hasOlderOpenAlarm) {
                    // feederDetail isn't looked up on this branch (a clearing frame must close a
                    // stale alarm even for a detached feeder), so fall back to UTC when it's absent.
                    const resolveTz = feederDetailsMap[locationId]?.timezone || 'UTC';
                    savePromises.push(pushIomMonitoringAlarmToNATS({
                        deviceId, sensorType: SENSOR_TYPE.FEEDER,
                        sensorLocationId: locationId,
                        alarmCode, category, subCategory,
                        alarmOccurredAt: epochDate,
                        isResolved: true,
                        alarmResolvedDate: formatInTimeZone(new Date(epochDate), resolveTz, 'yyyy-MM-dd'),
                        alarmResolvedEpoch: frameEpochSec
                    }));
                }
                continue;
            }

            const feederDetail = feederDetailsMap[locationId];
            if (!feederDetail) continue;

            const { locationName = '', pondId = '', pondName = '', farmId = '', farmName = '', timezone = 'UTC' } = feederDetail;
            // date == the farm-timezone-local calendar date of occurrence (stored in monitoring_alarms.date).
            const date = formatInTimeZone(new Date(epochDate), timezone, 'yyyy-MM-dd');

            // FdcRstTrigRsn is the cause of an FDC restart, fdcRestartReason the hardware effect --
            // same numeric code means a different thing depending on motor_type (Type-3/Jkong runs
            // ESP32, Type-2/Grey runs STM32), so resolve both to text before storing.
            const motorResetReasonMap = motorType === 3 ? JKONG_MOTOR_RESTART_REASON
                : motorType === 2 ? GREY_MOTOR_RESTART_REASON : null;
            const fdcRstTriggerReasonText = FDC_RESTART_TRIGGER_REASON[FdcRstTrigRsn] ?? null;
            const fdcRestartReasonText = motorResetReasonMap?.[fdcRestartReason] ?? null;

            // Raw diagnostic snapshot from the feeder packet, stored alongside the resolved
            // fdcRstTriggerReason/fdcRestartReason text columns above.
            const alarmData = {
                routerMac, defaultBSSID, fwVersion, isFwUpdated, battVolt,
                fdcComFltCnt, fdcComFltRsn, FdcRstTrigRsn, fdcRestartReason,
                isReboot, isHistory
            };

            const payload = () => ({
                deviceId, sensorType: SENSOR_TYPE.FEEDER,
                sensorLocationId: locationId, sensorLocationName: locationName,
                farmId, farmName, pondId, pondName,
                alarmCode, category, subCategory,
                alarmOccurredAt: epochDate, faultValue, motorType, date,
                epoch: frameEpochSec,
                fdcRstTriggerReason: fdcRstTriggerReasonText,
                fdcRestartReason: fdcRestartReasonText,
                alarmData
            });

            // Info alarms: insert as immediately resolved (event log only, no open alarm) -- resolved
            // at the same instant it occurred, so the insert sets alarm_resolved_epoch = epoch and
            // duration = 0; only alarm_resolved_date (farm-local) needs to be passed.
            if (severity === 'info') {
                savePromises.push(pushIomMonitoringAlarmToNATS({
                    ...payload(), isResolved: true,
                    alarmResolvedDate: date
                }));
                continue;
            }

            // Critical / warning: skip if no locationId, or alarm already open
            if (!locationId || existingAlarm) continue;

            // EMPTY_BLOCKED_HOPPER: only create between 11:00 AM and 06:00 PM farm-local time
            if (alarmCode === 'EMPTY_BLOCKED_HOPPER') {
                const localHour = Number(formatInTimeZone(new Date(epochDate), timezone, 'H'));
                if (localHour < 11 || localHour >= 18) continue;
            }

            // History packets: skip if the same alarm (same alarmCode, category, subCategory) at
            // this location was already resolved after this packet's epochDate -- creating it now
            // would re-open something already superseded by a later resolution.
            if (isHistory) {
                const locationResolvedAlarms = resolvedIomAlarms[locationId] || [];
                const supersededByLaterResolution = locationResolvedAlarms.some(a =>
                    a.alarmCode === alarmCode && a.category === category && a.subCategory === subCategory &&
                    new Date(a.alarmResolvedAt) > new Date(epochDate)
                );
                if (supersededByLaterResolution) continue;
            }

            savePromises.push(pushIomMonitoringAlarmToNATS({ ...payload(), isResolved: false }));
        }

        // For restart frames: close any open alarms not present in the new active fault codes
        if (restartFrames.length > 0) {
            const restartActiveKeys = {};
            for (const frame of restartFrames) {
                const { locationId, faultCodes, isReboot, fdcFault, rssi } = frame;
                if (!restartActiveKeys[locationId]) restartActiveKeys[locationId] = new Set();
                for (const { fc, fs } of faultCodes) {
                    if (fs !== 1) continue;
                    // if (fc === 'LR' && Number(rssi) > -80) continue;
                    const iomAlarm = getIomAlarmCode(fc, isReboot, fdcFault);
                    if (!iomAlarm) continue;
                    restartActiveKeys[locationId].add(`${iomAlarm.alarmCode}:${iomAlarm.subCategory}`);
                }
            }

            const processedRestartLocations = new Set();
            for (const frame of restartFrames) {
                const { deviceId, locationId, epoch, epochDate } = frame;
                if (processedRestartLocations.has(locationId)) continue;
                processedRestartLocations.add(locationId);

                const feederDetail = feederDetailsMap[locationId];
                if (!feederDetail) continue;

                const existingAlarms = activeIomAlarms[locationId] || [];
                const activeKeys = restartActiveKeys[locationId] || new Set();
                const { locationName = '', pondId = '', pondName = '', farmId = '', farmName = '', timezone = 'UTC' } = feederDetail;
                const restartEpochSec = Number(epoch) || Math.floor(new Date(epochDate).getTime() / 1000);

                for (const existing of existingAlarms) {
                    if (activeKeys.has(`${existing.alarmCode}:${existing.subCategory}`)) continue;
                    // Only resolve if the alarm actually opened before this restart event --
                    // guards against resolving with stale or out-of-order data.
                    if (!(new Date(existing.alarmOccurredAt) < new Date(epochDate))) continue;

                    const date = formatInTimeZone(new Date(epochDate), timezone, 'yyyy-MM-dd');
                    savePromises.push(pushIomMonitoringAlarmToNATS({
                        deviceId, sensorType: SENSOR_TYPE.FEEDER,
                        sensorLocationId: locationId, sensorLocationName: locationName,
                        farmId, farmName, pondId, pondName,
                        alarmCode: existing.alarmCode,
                        category: existing.category,
                        subCategory: existing.subCategory,
                        alarmOccurredAt: epochDate, faultValue: '', date,
                        isResolved: true,
                        alarmResolvedDate: date,
                        alarmResolvedEpoch: restartEpochSec
                    }));
                }
            }
        }

        await Promise.all(savePromises);
    } catch (error) {
        logger.error('Error processing IOM monitoring alarms:', error);
    }
};

// const createFeederAlertsToDB = async (alertsToInsert) => {
//     try {
//         const alerts = [];
//         for (const alert of alertsToInsert) {
//             const { deviceId, locationId, epoch, sensorType, faultCodes, isReboot, fdcFault, battVolt, rssi, seqNo } = alert;
//             for (const faultCodeObj of faultCodes) {
//                 const { fc, fs } = faultCodeObj;
//                 const { category, subCategory } = getFaultCategoryAndSubCategory(fc, isReboot, fdcFault);

//                 if (subCategory == SUB_CATEGORY.REPEATED_FDS_FAULT) continue;
//                 alerts.push({
//                     ...alert, category, subCategory, isResolved: fs === 0, faultValue: subCategory == SUB_CATEGORY.LOW_BATTERY ? String(battVolt) : subCategory == SUB_CATEGORY.LOW_RSSI ? String(rssi) : '',
//                 });
//             }
//         }
//         if (alerts.length > 0) {
//             const savePromises = [];
//             const locationIds = alerts.map((row) => row.locationId);
//             const [feederDetails, latestMonitoringAlerts] = await Promise.all([getFeederDetailsByLocationsIdsFromDB(locationIds), getLatestMonitoringAlertsFromDB()]);
//             for (const alert of alerts) {
//                 const feederDetail = feederDetails.find((detail) => detail.locationId === alert.locationId);
//                 if (!feederDetail) continue;

//                 const { deviceId, locationId, epoch, epochDate, category, subCategory, isResolved, faultValue } = alert
//                 const { locationName = "", pondId = "", pondName = "", farmId = "", farmName = "" } = feederDetail;
//                 const alerts = latestMonitoringAlerts[locationId] || [];
//                 const hasExistingAlert = alerts.includes(subCategory);
//                 let pushAlert = !hasExistingAlert;

//                 // For LOW_RSSI: if RSSI > -80 (good signal), auto-resolve existing alert
//                 if (subCategory === SUB_CATEGORY.LOW_RSSI && Number(faultValue) > -80) {
//                     if (hasExistingAlert) {
//                         // Resolve the existing LOW_RSSI alert since signal is now good
//                         savePromises.push(pushMonitoringAlertsToNATS({
//                             deviceId,
//                             sensorType: SENSOR_TYPE.FEEDER,
//                             sensorLocationId: locationId,
//                             sensorLocationName: locationName,
//                             farmId,
//                             farmName,
//                             pondId,
//                             pondName,
//                             faultGroup: category,
//                             faultCause: subCategory,
//                             category,
//                             subCategory,
//                             isResolved: true,
//                             faultOccurredAt: epochDate,
//                             faultValue
//                         }));
//                     }
//                     continue;
//                 }

//                 // If fault is resolved and there's an existing alert, resolve it
//                 if (isResolved && hasExistingAlert) {
//                     savePromises.push(pushMonitoringAlertsToNATS({
//                         deviceId,
//                         sensorType: SENSOR_TYPE.FEEDER,
//                         sensorLocationId: locationId,
//                         sensorLocationName: locationName,
//                         farmId,
//                         farmName,
//                         pondId,
//                         pondName,
//                         faultGroup: category,
//                         faultCause: subCategory,
//                         category,
//                         subCategory,
//                         isResolved: true,
//                         faultOccurredAt: epochDate,
//                         faultValue
//                     }));
//                     continue;
//                 }

//                 // DEVICE_REBOOT: resolve any existing unresolved alert, then insert as a new resolved event log
//                 if (category === CATEGORY.DEVICE_REBOOT) {
//                     if (isResolved) continue;
//                     if (hasExistingAlert) {
//                         await resolveBulkMonitoringAlertsToDB([{ sensorLocationId: locationId, category, subCategory }]);
//                     }
//                     savePromises.push(pushMonitoringAlertsToNATS({
//                         deviceId,
//                         sensorType: SENSOR_TYPE.FEEDER,
//                         sensorLocationId: locationId,
//                         sensorLocationName: locationName,
//                         farmId,
//                         farmName,
//                         pondId,
//                         pondName,
//                         faultGroup: category,
//                         faultCause: subCategory,
//                         category,
//                         subCategory,
//                         isResolved: true,
//                         faultOccurredAt: epochDate,
//                         faultValue
//                     }));
//                     continue;
//                 }

//                 // Skip if already resolved or no new alert needed
//                 if (isResolved) continue;

//                 // Create new alert (for LOW_RSSI: only if RSSI <= -80, handled by check above)
//                 // Alerts for LOW_RSSI are created here when RSSI <= -80
//                 if (locationId && pushAlert) {
//                     if (subCategory === SUB_CATEGORY.LOW_RSSI) {
//                         const allRssiLow = await checkAllRssiValuesLowForLast30Mins(locationId);
//                         if (!allRssiLow) {
//                             // Not all packets in last 30 mins have low RSSI, skip this alert
//                             continue;
//                         }
//                     }
//                     savePromises.push(pushMonitoringAlertsToNATS({
//                         deviceId: deviceId,
//                         sensorType: SENSOR_TYPE.FEEDER,
//                         sensorLocationId: locationId,
//                         sensorLocationName: locationName,
//                         farmId: farmId,
//                         farmName: farmName,
//                         pondId: pondId,
//                         pondName: pondName,
//                         faultGroup: category,
//                         faultCause: subCategory,
//                         category: category,
//                         subCategory: subCategory,
//                         isResolved: isResolved,
//                         faultOccurredAt: epochDate,
//                         faultValue: faultValue
//                     }));
//                 }
//             }
//             await Promise.all(savePromises);
//         }

//     } catch (error) {
//         logger.error('Error inserting feeder alerts', error);
//     } 
// }



pull();
setInterval(pull, 2000);