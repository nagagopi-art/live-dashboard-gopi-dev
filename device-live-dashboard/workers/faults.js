import 'dotenv/config'
import { AckPolicy, connect, JSONCodec } from "nats";
import { createFeederReadingsToDB, getFeederDetailsByLocationIds } from "../interfaces/db/feeder-sensor.js";
import { logger } from '../interfaces/logger.js';
import { FEEDER_FRAME_INFO, SENSOR_TYPE } from '../enum.js';
import { pushAlertsToNATS } from '../interfaces/nats/publisher.js';
import { bulkInsertFaultsToDB } from '../interfaces/db/device.js';
import { ensureConsumer } from '../interfaces/nats/nats_context.js';
const nc = await connect({ servers: "localhost" });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

await ensureConsumer(jsm, "FAULTS", {
    name: "sync-faults-pg",
    durable_name: "sync-faults-pg",
    ack_policy: AckPolicy.Explicit,
});
const consumerA = await js.consumers.get("FAULTS", "sync-faults-pg");

const pull = async () => {
    let iter = await consumerA.fetch({ max_messages: 100, expires: 1000 });
    let dataToInsert = [];
    let messages = [];
    try {
        for await (const m of iter) {
            messages.push(m)
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                const {
                    deviceId = "", locationId = "", epoch, sensorType, faultCodes = [], isReboot, fdcFault } = item;
                for (const faultItem of faultCodes) {
                    if (faultItem) {
                        let faultCode = faultItem.fc || '';
                        let faultState = faultItem.fs || 0;
                        let updatedIsReboot = faultCode === 'RFD' ? -1 : (isReboot || -1);
                        let updatedFdcFault = faultCode === 'RFD' ? 0 : (fdcFault || 0);

                        dataToInsert.push(
                            {
                                deviceId, sensorType, locationId, epoch, epochDate, faultCode: faultCode, faultState: faultState, isReboot: updatedIsReboot, fdcFault: updatedFdcFault
                            }
                        );
                    }
                }

            }
        }
        if (dataToInsert.length > 0) {
            await bulkInsertFaultsToDB(dataToInsert);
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