import 'dotenv/config'
import { AckPolicy, connect, JSONCodec } from "nats";
import { insertBulkPumpmonEReadingsToDB } from '../interfaces/db/pumpmon-e.js';
import { indexBulkDataToELK } from '../interfaces/elk.js';
const nc = await connect({ servers: process.env.NATS_HOST || "localhost", reconnect: true, maxReconnectAttempts: -1, reconnectTimeWait: 2000 });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

// ###################################### Postgres ######################################

await jsm.consumers.add("PUMPMON_E", {
    name: "sync-pumpmon-e-pg",
    durable_name: "sync-pumpmon-e-pg",
    ack_policy: AckPolicy.All,
});

const pgConsumer = await js.consumers.get("PUMPMON_E", "sync-pumpmon-e-pg");

const syncPumpmonEToPG = async () => {
    let iter = await pgConsumer.fetch({ max_messages: 100, expires: 1000 });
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
                const { tenantId = 'ax', deviceId, frameType, epoch, fwVersion, locationId, locationName, farmId, pumpingStationId, wifiSsid, rssi, amps, LLVoltage, BackupSeqCount, remainingtocloud, isHistory } = item;
                dataToInsert.push(
                    {
                        tenantId, deviceId, frameType, epoch, epochDate, fwVersion, locationId, locationName, farmId, pumpingStationId, wifiSsid, rssi, amps, LLVoltage, BackupSeqCount, remainingtocloud, isHistory
                    }
                );
            }
        }
        if (dataToInsert.length > 0) {
            await insertBulkPumpmonEReadingsToDB(dataToInsert);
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
syncPumpmonEToPG();
setInterval(syncPumpmonEToPG, 2000);

// ###################################### Elastic ######################################

await jsm.consumers.add("PUMPMON_E", {
    name: "sync-pumpmon-e-elk",
    durable_name: "sync-pumpmon-e-elk",
    ack_policy: AckPolicy.None,
});

const elkConsumer = await js.consumers.get("PUMPMON_E", "sync-pumpmon-e-elk");

const syncPumpmonEToELK = async () => {
    const index = 'iot-pumpmon-e';
    let batch = []
    try {
        let iter = await elkConsumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                batch.push({ index: { _index: index } });
                batch.push({ ...item, epochDate, "@timestamp": epochDate });
            }
        }
        if (batch.length > 0) {
            await indexBulkDataToELK(index, batch);
            console.log('Synced PUMPMON_E batch of records to ELK')
        }
    } catch (error) {
        console.log(error);
    } finally {
        batch.length = 0;
        batch = null;
    }
};
syncPumpmonEToELK();
setInterval(syncPumpmonEToELK, 2000);
