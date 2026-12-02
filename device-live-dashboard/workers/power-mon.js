import 'dotenv/config'
import { AckPolicy, connect, JSONCodec } from "nats";
import { insertBulkPowerMonReadingsToDB } from '../interfaces/db/power-mon.js';
import { ensureConsumer } from '../interfaces/nats/nats_context.js';
const nc = await connect({ servers: "localhost" });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

await ensureConsumer(jsm, "POWER_MON", {
    name: "sync-power-mon-pg",
    durable_name: "sync-power-mon-pg",
    ack_policy: AckPolicy.All,
});

const consumerA = await js.consumers.get("POWER_MON", "sync-power-mon-pg");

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
                const {tenantId='ax', deviceId, rssi, fwVersion, epoch, frameType, isReboot, clampType, underVoltage, overVoltage, locationId, farmId, L1Name, L2Name, L3Name, L1Ref, L2Ref, L3Ref, ampDropVal, L1Amp, L2Amp, L3Amp, volt, RNvolt, YNvolt, BNvolt, Nfault, voltageFault, L1Fault, L2Fault, L3Fault, isHistory } = item;
                dataToInsert.push(
                    {
                        tenantId, deviceId, rssi, fwVersion, epoch, epochDate, frameType, isReboot, clampType, underVoltage, overVoltage, locationId, farmId, L1Name, L2Name, L3Name, L1Ref, L2Ref, L3Ref, ampDropVal, L1Amp, L2Amp, L3Amp, volt, RNvolt, YNvolt, BNvolt, Nfault, voltageFault, L1Fault, L2Fault, L3Fault, isHistory
                    }
                );
            }
        }
        if (dataToInsert.length > 0) {
            await insertBulkPowerMonReadingsToDB(dataToInsert);
        }
        if (messages.length > 0) {
            await messages[messages.length - 1].ack();
            console.log(`Batch of ${messages.length} messages acknowledged.`);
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

