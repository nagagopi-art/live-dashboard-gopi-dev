// import 'dotenv/config'
// import { AckPolicy, connect, JSONCodec } from "nats";
// import { createFeederReadingsToDB, getFeederDetailsByLocationIds } from "../interfaces/db/feeder-sensor.js";
// import { logger } from '../interfaces/logger.js';
// import { FEEDER_FRAME_INFO, SENSOR_TYPE, SUB_CATEGORY } from '../enum.js';
// import { pushAlertsToNATS, pushFaultsToNATS, pushMonitoringAlertsToNATS } from '../interfaces/nats/publisher.js';
// import { getFaultCategoryAndSubCategory } from '../utils.js';
// import { getFeederDetailsByDeviceIdsFromDB, getFeederDetailsByLocationsIdsFromDB } from '../interfaces/db/device.js';
// import { getLatestMonitoringAlertsFromDB, checkAllRssiValuesLowForLast30Mins } from '../interfaces/db/alerts.js';
// const nc = await connect({ servers: "localhost" });
// const js = nc.jetstream();
// const jsm = await nc.jetstreamManager();
// const jc = new JSONCodec();

// await jsm.consumers.add("FEEDER", {
//     name: "sync-feeder-pg",
//     durable_name: "sync-feeder-pg",
//     ack_policy: AckPolicy.Explicit,
// });
// const consumerA = await js.consumers.get("FEEDER", "sync-feeder-pg");

// const pull = async () => {
//     let iter = await consumerA.fetch({ max_messages: 100, expires: 1000 });
//     const dataToInsert = [];
//     const alertsToInsert = [];
//     const messagesAck = [];
//     for await (const m of iter) {
//         try {
//             messagesAck.push(m);
//             let item = jc.decode(m.msg.data);
//             if (item.epoch) {
//                 let dtFromEpoc = new Date(0);
//                 dtFromEpoc.setSeconds(item.epoch);
//                 let epochDate = dtFromEpoc.toISOString();
//                 const {
//                     zoneId = "", deviceId = "", rssi = 0, epoch, feederLocationId = "", pondId = "", hydrophoneLocationId = "", hydrophoneDeviceId = "", frameType = "", seqNo = 0, lat = "", lng = "", offsetTime = 0, operationMode = 0, eachSpinFeed = 0, rotationsPerDose = 0, feedInterval = 0, tillWhatTime = 0, feederStatus = 0, feedDispensed = 0, gramsPerRotation = 0, dispenseRate = 0, todayDispensedFeed = 0, fdcFault = 0, systemFault = 0, controlledBy = 0, fdsState = 0, pondSlotId = 0, feederSlotId = 0, scheduleId = 0, totalFeed: maxDayFeed = 0, startTime = 0, endTime = 0, dispensedSpinFeed = 0, withFeedCurrent = 0, withoutFeedCurrent = 0, frameInfo = -1, slotDispensedFeed = 0, faultCodes = [], isReboot = -1, battVolt = 0
//                 } = item;


//                 dataToInsert.push({
//                     zoneId, deviceId, rssi, epoch, epochDate, feederLocationId, pondId, hydrophoneLocationId, hydrophoneDeviceId, frameType, seqNo, lat, lng, offsetTime, operationMode, eachSpinFeed, rotationsPerDose, feedInterval, tillWhatTime, feederStatus, feedDispensed, gramsPerRotation, dispenseRate, todayDispensedFeed, fdcFault, systemFault, controlledBy, fdsState, pondSlotId, feederSlotId, scheduleId, totalFeed: maxDayFeed, startTime, endTime, dispensedSpinFeed, withFeedCurrent, withoutFeedCurrent, slotDispensedFeed, frameInfo
//                 });

//                 switch (frameInfo) {
//                     case FEEDER_FRAME_INFO.DEVICE_RESTART:
//                         await pushAlertsToNATS({ deviceId, locationId: feederLocationId, epochDate, device: SENSOR_TYPE.FEEDER, alertType: "DEVICE_RESTART" });
//                         break;
//                     case FEEDER_FRAME_INFO.FEEDER_EMPTY:
//                         await pushAlertsToNATS({ deviceId, locationId: feederLocationId, epochDate, device: SENSOR_TYPE.FEEDER, alertType: "FEEDER_EMPTY" });
//                         break;
//                     case FEEDER_FRAME_INFO.ETEST:
//                         await pushAlertsToNATS({ deviceId, locationId: feederLocationId, epochDate, device: SENSOR_TYPE.FEEDER, alertType: "ETEST" });
//                         break;
//                     case FEEDER_FRAME_INFO.INVALID_CONFIGURATION:
//                         await pushAlertsToNATS({ deviceId, locationId: feederLocationId, epochDate, device: SENSOR_TYPE.FEEDER, alertType: "INVALID_CONFIGURATION" });
//                         break;
//                     case FEEDER_FRAME_INFO.FDS_FAULT:
//                         await pushAlertsToNATS({ deviceId, locationId: feederLocationId, epochDate, device: SENSOR_TYPE.FEEDER, alertType: "FDS_FAULT" });
//                         break;
//                     case FEEDER_FRAME_INFO.FEED_STUCK:
//                         await pushAlertsToNATS({ deviceId, locationId: feederLocationId, epochDate, device: SENSOR_TYPE.FEEDER, alertType: "FEED_STUCK" });
//                         break;
//                     case FEEDER_FRAME_INFO.FDS_COMMUNICATION_FAULT:
//                         await pushAlertsToNATS({ deviceId, locationId: feederLocationId, epochDate, device: SENSOR_TYPE.FEEDER, alertType: "FDS_COMMUNICATION_FAULT" });
//                         break;
//                     case FEEDER_FRAME_INFO.REPEATED_FDS_FAULT:
//                         await pushAlertsToNATS({ deviceId, locationId: feederLocationId, epochDate, device: SENSOR_TYPE.FEEDER, alertType: "REPEATED_FDS_FAULT" });
//                         break;
//                     default:
//                         break;
//                 }
//                 if (faultCodes.length > 0 && frameType === 'F') {
//                     alertsToInsert.push({
//                         deviceId, locationId: feederLocationId, epoch, epochDate, sensorType: SENSOR_TYPE.FEEDER, faultCodes, isReboot, fdcFault, battVolt, rssi, seqNo
//                     });
//                 }
//             }
//         } catch (error) {
//             logger.error(error.message);
//         } finally {
//             // Memory cleanup placeholder
//         }
//     }

//     if (dataToInsert.length > 0) {
//         try {
//             await createFeederReadingsToDB(dataToInsert);
//             logger.info('Feeder readings processed successfully');
//         } catch (error) {
//             logger.error('Error inserting feeder readings', error);
//         }
//     }

//     if (alertsToInsert.length > 0) {
//         try {
//             await createFeederAlertsToDB(alertsToInsert);
//             logger.info('Feeder alerts processed successfully');
//         } catch (error) {
//             logger.error('Error inserting feeder alerts', error);
//         }
//     }
//     for (const m of messagesAck) {
//         m.ack();
//     }
// };

// const createFeederAlertsToDB = async (alertsToInsert) => {
//     try {
//         const alerts = [];
//         for (const alert of alertsToInsert) {
//             const { deviceId, locationId, epoch, sensorType, faultCodes, isReboot, fdcFault, battVolt, rssi, seqNo } = alert;
//             for (const faultCodeObj of faultCodes) {
//                 const { fc, fs } = faultCodeObj;
//                 const { category, subCategory } = getFaultCategoryAndSubCategory(fc, isReboot, fdcFault);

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
//                 const { deviceId, locationId, epoch, epochDate, category, subCategory, isResolved, faultValue } = alert
//                 const { locationName = "", pondId = "", pondName = "", farmId = "", farmName = "" } = feederDetail || {};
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
//     } finally {
//         alerts.length = 0;
//         alerts = null;
//     }
// }



// pull();
// setInterval(pull, 2000);