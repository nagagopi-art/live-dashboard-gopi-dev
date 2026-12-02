import 'dotenv/config'
import { nc, ensureConsumer } from '../interfaces/nats/nats_context.js'
import { AckPolicy, JSONCodec } from "nats";
import { insertBulkHydrophoneFeederUpdatesToDB } from '../interfaces/db/hydrophone.js';
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

// updateFeeder bodies (api/hydrophone-sensor.js) -> iot.hydrophone_feeder_updates.
// Same stream the ELK sync reads (workers/elk-sync.js), separate durable consumer.

// ###################################### Postgres ######################################

await ensureConsumer(jsm, "HYDROPHONE_TO_FEEDER_UPDATES", {
    name: "sync-hydrophone-to-feeder-updates-pg",
    durable_name: "sync-hydrophone-to-feeder-updates-pg",
    ack_policy: AckPolicy.All,
});

const pgConsumer = await js.consumers.get("HYDROPHONE_TO_FEEDER_UPDATES", "sync-hydrophone-to-feeder-updates-pg");

const syncHydrophoneFeederUpdatesToPG = async () => {
    let iter = await pgConsumer.fetch({ max_messages: 100, expires: 1000 });
    let dataToInsert = [];
    let messages = [];
    try {
        for await (const m of iter) {
            messages.push(m)
            let item = jc.decode(m.msg.data);
            if (item.epoch && item.hydrophoneLocationId) {
                dataToInsert.push(item);
            }
        }
        if (dataToInsert.length > 0) {
            await insertBulkHydrophoneFeederUpdatesToDB(dataToInsert);
        }
        if (messages.length > 0) {
            await messages[messages.length - 1].ack();
            console.log(`Synced HYDROPHONE TO FEEDER UPDATES batch of ${messages.length} messages to timescaledb`);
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
syncHydrophoneFeederUpdatesToPG();
setInterval(syncHydrophoneFeederUpdatesToPG, 2000);
