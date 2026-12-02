import 'dotenv/config'
import { AckPolicy, connect, JSONCodec } from "nats";
import { insertBulkPondBotReadingsToDB } from '../interfaces/db/pond_bot.js';
const nc = await connect({ servers: process.env.NATS_HOST || "localhost", reconnect: true, maxReconnectAttempts: -1, reconnectTimeWait: 2000 });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

// epochDate is already attached in api/pond_bot.js -- just default tenantId.
const flattenPondBotReading = (item) => {
    return { ...item, tenantId: item.tenantId ?? 'ax' };
};

// ###################################### Postgres ######################################

await jsm.consumers.add("POND_BOT", {
    name: "sync-pond-bot-pg",
    durable_name: "sync-pond-bot-pg",
    ack_policy: AckPolicy.All,
});

const pgConsumer = await js.consumers.get("POND_BOT", "sync-pond-bot-pg");

const syncPondBotToPG = async () => {
    let iter = await pgConsumer.fetch({ max_messages: 100, expires: 1000 });
    let dataToInsert = [];
    let messages = [];
    try {
        for await (const m of iter) {
            messages.push(m)
            let item = jc.decode(m.msg.data);
            if (item.epoch && item.epochDate) {
                dataToInsert.push(flattenPondBotReading(item));
            }
        }
        if (dataToInsert.length > 0) {
            await insertBulkPondBotReadingsToDB(dataToInsert);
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
syncPondBotToPG();
setInterval(syncPondBotToPG, 2000);
