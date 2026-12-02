import 'dotenv/config'
import { AckPolicy, connect, JSONCodec } from "nats";
import { getFeederDetailsByDeviceIds } from "../interfaces/db/feeder-sensor.js";
import { logger } from '../interfaces/logger.js';
import { SENSOR_TYPE } from '../enum.js';
import { indexBulkDataToELK } from '../interfaces/elk.js';
import { getHydrophoneDetailsByDeviceIds, createHydrophoneOfflineAlertToDB, resolveHydrophoneOfflineAlertToDB } from '../interfaces/db/hydrophone.js';
import { shouldSendWhatsAppAlertsBulk, insertWhatsAppAlertsBulk } from '../interfaces/db/whatsapp-alerts.js';
import { ensureConsumer } from '../interfaces/nats/nats_context.js';
import { enqueueWhatsAppMessage } from '../interfaces/whatsapp-queue.js';
// import { getGroupChatIdsByFarmIds } from '../interfaces/db/support/groups.js';

// Queued rather than sent here: the consumer spaces sends out per WhatsApp
// number instead of firing every alert at once.
const sendPeriskopeMessage = async (chatId, message) => {
    const { queued, reason } = await enqueueWhatsAppMessage({
        provider: 'periskope',
        chatId,
        message,
        phone: process.env.PERISKCOPE_NUMBER,
        apiKey: process.env.PERISKCOPE_API_KEY,
        source: 'sensor-alerts'
    });
    if (!queued) {
        logger.error(`Periskope not queued for ${chatId}: ${reason}`);
    }
};
const nc = await connect({ servers: "localhost" });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

await ensureConsumer(jsm, "SENSOR_ALERTS", {
    name: "sync-sensor-alerts-pg",
    durable_name: "sync-sensor-alerts-pg",
    ack_policy: AckPolicy.Explicit,
});
const consumerA = await js.consumers.get("SENSOR_ALERTS", "sync-sensor-alerts-pg");

const pull = async () => {
    let feederAlertToInsert = [];
    let hydrophoneAlertToInsert = [];
    try {
        let iter = await consumerA.fetch({ max_messages: 100, expires: 1000 });
        for await (const m of iter) {
            try {
                let item = jc.decode(m.msg.data);
                const {
                    deviceId, epochDate, device, alertType
                } = item;
                switch (device) {
                    case SENSOR_TYPE.FEEDER:
                        feederAlertToInsert.push({ deviceId, epochDate, device, alertType });
                        break;
                    case SENSOR_TYPE.HYDROPHONE:
                        hydrophoneAlertToInsert.push({ deviceId, epochDate, device, alertType });
                        break;
                    default:
                        break;
                }
            } catch (error) {
                logger.error('Error processing SENSOR_ALERTS message', error.message);
            } finally {
                m.ack();
            }
        }

        if (feederAlertToInsert.length > 0) {
            await saveFeederAlerts(feederAlertToInsert);
        }

        if (hydrophoneAlertToInsert.length > 0) {
            await saveHydrophoneAlerts(hydrophoneAlertToInsert);
        }
    } catch (error) {
        logger.error('Error in pull function:', error);
    } finally {
        feederAlertToInsert.length = 0;
        hydrophoneAlertToInsert.length = 0;
        feederAlertToInsert = null;
        hydrophoneAlertToInsert = null;
    }
};

const saveFeederAlerts = async (feederAlertToInsert) => {
    let alertsBulkInsert = [];
    try {
        let feederDetails = await getFeederDetailsByDeviceIds(feederAlertToInsert.map(a => a.deviceId));
        feederDetails = feederDetails.map(x => x.get(0));
        const index = 'iot-alerts';
        for (const a of feederAlertToInsert) {
            const feederDetail = feederDetails.find(h => h.deviceId === a.deviceId);
            // if no feeder detail found, skip the alert
            if (!feederDetail) {
                continue;
            }

            // Add to ELK bulk insert
            alertsBulkInsert.push({ index: { _index: index } });
            alertsBulkInsert.push({
                deviceId: a.deviceId,
                deviceType: a.device,
                locationId: feederDetail?.feederLocationId || '',
                locationName: feederDetail?.feederLocationName || '',
                pondId: feederDetail?.pondId || '',
                pondName: feederDetail?.pondName || '',
                farmId: feederDetail?.farmId || '',
                farmName: feederDetail?.farmName || '',
                alertMessage: a.alertType,
                '@timestamp': a.epochDate
            });
        }

        if (alertsBulkInsert.length > 0) {
            await indexBulkDataToELK(index, alertsBulkInsert);
            logger.info('Feeder alerts saved successfully');
        }
    } catch (error) {
        logger.error('Error inserting feeder alerts', error);
    } finally {
        alertsBulkInsert.length = 0;
        alertsBulkInsert = null;
    }
}

const saveHydrophoneAlerts = async (hydrophoneAlertToInsert) => {
    let alertsBulkInsert = [];
    let hydrophoneDetails = await getHydrophoneDetailsByDeviceIds(hydrophoneAlertToInsert.map(a => a.deviceId));
    hydrophoneDetails = hydrophoneDetails.map(x => x.get(0));
    try {
        // Prepare device alerts for bulk checking
        const deviceAlerts = hydrophoneAlertToInsert
            .filter(a => hydrophoneDetails.find(h => h.deviceId === a.deviceId))
            .map(a => ({ deviceId: a.deviceId, alertType: a.alertType }));

        // Bulk check which devices should receive WhatsApp alerts
        const shouldSendMap = await shouldSendWhatsAppAlertsBulk(deviceAlerts);

        let whatsappAlertsToSend = [];
        let offlineAlerts = [];
        let onlineAlerts = [];

        for (const a of hydrophoneAlertToInsert) {
            const hydrophoneDetail = hydrophoneDetails.find(h => h.deviceId === a.deviceId);
            // if no hydrophone detail found, skip the alert
            if (!hydrophoneDetail) {
                continue;
            }

            // Add to ELK bulk insert
            alertsBulkInsert.push({ index: { _index: 'iot-alerts' } });
            alertsBulkInsert.push({
                deviceId: a.deviceId,
                deviceType: a.device,
                locationId: hydrophoneDetail?.hydrophoneLocationId || '',
                locationName: hydrophoneDetail?.hydrophoneLocationName || '',
                pondId: hydrophoneDetail?.pondId || '',
                pondName: hydrophoneDetail?.pondName || '',
                farmId: hydrophoneDetail?.farmId || '',
                farmName: hydrophoneDetail?.farmName || '',
                alertMessage: a.alertType,
                '@timestamp': a.epochDate
            });

            // Check if we should send WhatsApp alert for this device
            if (shouldSendMap[a.deviceId]) {
                const locationMessage = `*Farm Name* : ${hydrophoneDetail?.farmName} *Pond Name* : ${hydrophoneDetail?.pondName} *Location* : ${hydrophoneDetail?.hydrophoneLocationName}`;

                const alertData = {
                    deviceId: a.deviceId,
                    deviceType: a.device,
                    farmId: hydrophoneDetail?.farmId || '',
                    pondId: hydrophoneDetail?.pondId || '',
                    alertType: a.alertType,
                    whatsappMessage: ''
                };

                if (a.alertType === 'HYDROPHONE_NOT_SENDING_DATA') {
                    alertData.whatsappMessage = `Hydrophone went offline: ${locationMessage}`;
                    offlineAlerts.push(alertData);
                } else if (a.alertType === 'HYDROPHONE_SENDING_DATA') {
                    alertData.whatsappMessage = `Hydrophone came online: ${locationMessage}`;
                    onlineAlerts.push(alertData);
                }

                whatsappAlertsToSend.push(alertData);
            }
        }

        if (alertsBulkInsert.length > 0) {
            await indexBulkDataToELK('iot-alerts', alertsBulkInsert);
            logger.info('Hydrophone alerts saved successfully');
        }

        // TODO: switch to farm-specific group chat IDs via getGroupChatIdsByFarmIds
        // const allFarmIds = [...new Set([
        //     ...offlineAlerts.map(a => a.farmId),
        //     ...onlineAlerts.map(a => a.farmId)
        // ].filter(Boolean))];
        // const farmChatMap = {};
        // if (allFarmIds.length > 0) {
        //     const farmChatRows = await getGroupChatIdsByFarmIds(allFarmIds);
        //     for (const row of farmChatRows) {
        //         if (!farmChatMap[row.farmId]) farmChatMap[row.farmId] = [];
        //         farmChatMap[row.farmId].push(row.groupChatId);
        //     }
        // }
        const ALERT_CHAT_ID = '120363408918669154@g.us';

        // Send offline alerts separately
        if (offlineAlerts.length > 0) {
            try {
                // Save offline alerts to monitoring_alerts table
                for (const alert of offlineAlerts) {
                    const hydrophoneDetail = hydrophoneDetails.find(h => h.deviceId === alert.deviceId);
                    if (hydrophoneDetail) {
                        await createHydrophoneOfflineAlertToDB(
                            alert.deviceId,
                            hydrophoneDetail.hydrophoneLocationId,
                            hydrophoneDetail.hydrophoneLocationName,
                            hydrophoneDetail.farmId,
                            hydrophoneDetail.farmName,
                            hydrophoneDetail.pondId,
                            hydrophoneDetail.pondName,
                            new Date().toISOString()
                        );
                    }
                }
                logger.info(`Saved ${offlineAlerts.length} offline alerts to monitoring_alerts`);

                const offlineMessage = `Hydrophone went offline: ${offlineAlerts.map(a => a.whatsappMessage.replace('Hydrophone went offline: ', '')).join(' ')}`;
                await sendPeriskopeMessage(ALERT_CHAT_ID, offlineMessage);

                await insertWhatsAppAlertsBulk(offlineAlerts);
                logger.info(`Periskope offline alerts sent and saved for ${offlineAlerts.length} hydrophone devices`);
            } catch (error) {
                logger.error('Error sending/saving offline Periskope alerts for hydrophones:', error);
            }
        }

        // Send online alerts separately
        if (onlineAlerts.length > 0) {
            try {
                // Resolve existing offline alerts in monitoring_alerts table
                for (const alert of onlineAlerts) {
                    await resolveHydrophoneOfflineAlertToDB(alert.deviceId);
                }
                logger.info(`Resolved ${onlineAlerts.length} offline alerts in monitoring_alerts`);

                const onlineMessage = `Hydrophone came online: ${onlineAlerts.map(a => a.whatsappMessage.replace('Hydrophone came online: ', '')).join(' ')}`;
                await sendPeriskopeMessage(ALERT_CHAT_ID, onlineMessage);

                await insertWhatsAppAlertsBulk(onlineAlerts);
                logger.info(`Periskope online alerts sent and saved for ${onlineAlerts.length} hydrophone devices`);
            } catch (error) {
                logger.error('Error sending/saving online Periskope alerts for hydrophones:', error);
            }
        }
    } catch (error) {
        logger.error('Error inserting hydrophone alerts', error);
    } finally {
        alertsBulkInsert.length = 0;
        alertsBulkInsert = null;
    }
}


pull();
setInterval(pull, 2000);
