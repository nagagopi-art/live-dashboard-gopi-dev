import 'dotenv/config'
import { nc, ensureConsumer } from '../interfaces/nats/nats_context.js'
import { AckPolicy, JSONCodec, nanos } from "nats";
import { insertHydrophoneResponseReadingsToDB } from '../interfaces/db/hydrophone.js';
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

const MAX_MESSAGES = 3000;
const FETCH_EXPIRES_MS = 1000;
const INSERT_CHUNK_ROWS = 10000;

const consumerConfig = {
    name: "sync-hydrophone-pg",
    durable_name: "sync-hydrophone-pg",
    ack_policy: AckPolicy.Explicit,
    // messages are acked only after the DB insert, so a full batch must be allowed to sit unacked
    max_ack_pending: MAX_MESSAGES * 2,
    ack_wait: nanos(60 * 1000),
};
await ensureConsumer(jsm, "HYDROPHONE", consumerConfig);
// ensureConsumer ignores an existing consumer, so push the updatable settings onto it
await jsm.consumers.update("HYDROPHONE", consumerConfig.durable_name, {
    max_ack_pending: consumerConfig.max_ack_pending,
    ack_wait: consumerConfig.ack_wait,
});

const consumerA = await js.consumers.get("HYDROPHONE", "sync-hydrophone-pg");

// number (or numeric string) -> finite number, anything else (null, '', NaN, objects) -> null
const toFiniteNumber = (value) => {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
};

// string/number -> trimmed text with single quotes escaped for the inline SQL, anything else -> ''
const toSqlText = (value) => {
    if (typeof value !== 'string' && typeof value !== 'number') return '';
    return String(value).trim().replace(/'/g, "''");
};

const pull = async () => {
    const iter = await consumerA.fetch({ max_messages: MAX_MESSAGES, expires: FETCH_EXPIRES_MS });
    const messages = [];
    const bulkInsertValuesResponse = [];
    for await (const m of iter) {
        let sensorReading;
        try {
            sensorReading = jc.decode(m.msg.data);
        } catch (error) {
            console.log(`Dropping undecodable HYDROPHONE message seq ${m.seq}`, error);
            m.term();
            continue;
        }
        messages.push(m);
        if (!sensorReading || typeof sensorReading !== 'object') continue;
        // every column is NOT NULL and the insert is one bulk statement, so one bad value fails (and redelivers) the whole batch:
        // drop invalid messages/values here instead
        const timestamp = toFiniteNumber(sensorReading.timestamp);
        const deviceId = toSqlText(sensorReading.deviceId);
        const algo = toSqlText(sensorReading.algo) || "FMC";
        const hydrophoneLocationId = toSqlText(sensorReading.hydrophoneLocationId);
        const isHistory = sensorReading.isHistory === true || sensorReading.isHistory === 'true';
        const data = sensorReading.data;

        if (timestamp === null || timestamp <= 0 || !deviceId || !data || typeof data !== 'object') continue;
        for (const rawKey in data) {
            const key = toSqlText(rawKey);
            const frequencies = data[rawKey];
            if (!key || !Array.isArray(frequencies)) continue;
            for (const [index, frequency] of frequencies.entries()) {
                const reading = toFiniteNumber(frequency);
                if (reading === null) continue;
                const readingTs = Math.trunc(timestamp) + index;
                bulkInsertValuesResponse.push(`('${deviceId}',${readingTs},'${key}',to_timestamp(${readingTs}),${reading},current_timestamp,'${hydrophoneLocationId}','${algo}',${isHistory})`);
            }
        }
    }

    try {
        for (let i = 0; i < bulkInsertValuesResponse.length; i += INSERT_CHUNK_ROWS) {
            await insertHydrophoneResponseReadingsToDB(bulkInsertValuesResponse.slice(i, i + INSERT_CHUNK_ROWS));
        }
    } catch (error) {
        // insert failed: have NATS redeliver the batch in 5s (ON CONFLICT skips rows already written)
        console.log(error);
        messages.forEach((m) => m.nak(5000));
        return;
    }
    messages.forEach((m) => m.ack());
    if (bulkInsertValuesResponse.length > 0) {
        console.log(`Synced HYDROPHONE batch of ${messages.length} messages / ${bulkInsertValuesResponse.length} records to timescaledb`)
    }
};

// pull back to back so batches never overlap
while (true) {
    try {
        await pull();
    } catch (error) {
        console.log(error);
        await new Promise((resolve) => setTimeout(resolve, 1000));
    }
}
