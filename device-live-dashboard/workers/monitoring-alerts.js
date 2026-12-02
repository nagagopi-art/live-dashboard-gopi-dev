import 'dotenv/config'
import { AckPolicy, connect, JSONCodec } from "nats";
import { insertBulkMonitoringAlertsToDB, resolveBulkMonitoringAlertsToDB } from '../interfaces/db/device.js';
import { CATEGORY } from '../enum.js';
import { ensureConsumer } from '../interfaces/nats/nats_context.js';

const nc = await connect({ servers: "localhost" });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

await ensureConsumer(jsm, "MONITORING_ALERTS", {
    name: "sync-monitoring-alerts-pg",
    durable_name: "sync-monitoring-alerts-pg",
    ack_policy: AckPolicy.All,
});

const consumerA = await js.consumers.get("MONITORING_ALERTS", "sync-monitoring-alerts-pg");

const pull = async () => {
    let iter = await consumerA.fetch({ max_messages: 100, expires: 1000 });
    let dataToInsert = [];
    let messages = [];
    try {
        for await (const m of iter) {
            messages.push(m)
            let item = jc.decode(m.msg.data);
            if (item.faultOccurredAt && !isNaN(Date.parse(item.faultOccurredAt))) {
                const {
                    deviceId = '',
                    sensorType = '',
                    sensorLocationId = '',
                    sensorLocationName = '',
                    farmId = '',
                    farmName = '',
                    pondId = '',
                    pondName = '',
                    faultGroup = '',
                    faultCause = '',
                    faultOccurredAt = '',
                    category = '',
                    subCategory = '',
                    isResolved = false,
                    faultValue = ''
                } = item;
                dataToInsert.push(
                    {
                        deviceId, sensorType, sensorLocationId, sensorLocationName, farmId, farmName, pondId, pondName, faultGroup, faultCause, faultOccurredAt, category, subCategory,isResolved,faultValue
                    }
                );
            }
        }
        if (dataToInsert.length > 0) {
            const newAlerts = dataToInsert.filter((item) => !item.isResolved);
            const fwUploadAlerts = dataToInsert.filter((item) => item.isResolved && (item.category === CATEGORY.FIRMWARE_UPLOAD || item.category === CATEGORY.DEVICE_REBOOT));
            const resolvedAlerts = dataToInsert.filter((item) => item.isResolved && item.category !== CATEGORY.FIRMWARE_UPLOAD && item.category !== CATEGORY.DEVICE_REBOOT);
            if(newAlerts.length>0){
                await insertBulkMonitoringAlertsToDB(newAlerts);
            }
            if(fwUploadAlerts.length>0){
                await insertBulkMonitoringAlertsToDB(fwUploadAlerts, true);
            }
            if(resolvedAlerts.length>0){
                await resolveBulkMonitoringAlertsToDB(resolvedAlerts);
            }
        }
        if (messages.length > 0) {
            await messages[messages.length - 1].ack();
            console.log(`Batch monitoring alerts of ${messages.length} messages acknowledged.`);
        }
    } catch (error) {
        console.log(error);
    }
    finally {
        dataToInsert.length = 0;
        messages.length = 0;
        dataToInsert = null;
        messages = null;
    }
};
pull();
setInterval(pull, 2000);

