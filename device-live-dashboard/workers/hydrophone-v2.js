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
    name: "sync-hydrophone-v2-pg",
    durable_name: "sync-hydrophone-v2-pg",
    ack_policy: AckPolicy.Explicit,
    // messages are acked only after the DB insert, so a full batch must be allowed to sit unacked
    max_ack_pending: MAX_MESSAGES * 2,
    ack_wait: nanos(60 * 1000),
};
await ensureConsumer(jsm, "HYDROPHONE_V2", consumerConfig);

const consumer = await js.consumers.get("HYDROPHONE_V2", "sync-hydrophone-v2-pg");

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

// payload: { hlid, macid, freq, algo?, isHistory?, data: [{ t: epochMs, v: reading }] }
const pull = async () => {
    const iter = await consumer.fetch({ max_messages: MAX_MESSAGES, expires: FETCH_EXPIRES_MS });
    const messages = [];
    const bulkInsertValuesResponse = [];
    for await (const m of iter) {
        let sensorReading;
        try {
            sensorReading = jc.decode(m.msg.data);
        } catch (error) {
            console.log(`Dropping undecodable HYDROPHONE_V2 message seq ${m.seq}`, error);
            m.term();
            continue;
        }
        messages.push(m);
        if (!sensorReading || typeof sensorReading !== 'object') continue;
        // every column is NOT NULL and the insert is one bulk statement, so one bad value fails (and redelivers) the whole batch:
        // drop invalid messages/points here instead (Number(null) would also silently store 0)
        const deviceId = toSqlText(sensorReading.macid);
        const frequency = toSqlText(sensorReading.freq);
        const algo = toSqlText(sensorReading.algo) || "FMC";
        const hydrophoneLocationId = toSqlText(sensorReading.hlid);
        const isHistory = sensorReading.isHistory === true || sensorReading.isHistory === 'true';

        if (!deviceId || !frequency || !Array.isArray(sensorReading.data)) continue;
        for (const point of sensorReading.data) {
            if (!point || typeof point !== 'object') continue;
            const t = toFiniteNumber(point.t);
            const v = toFiniteNumber(point.v);
            if (t === null || t <= 0 || v === null) continue;
            // t is epoch ms; epoch column stays in seconds like v1, timestamp keeps ms precision
            const epoch = Math.floor(t / 1000);
            bulkInsertValuesResponse.push(`('${deviceId}',${epoch},'${frequency}',to_timestamp(${t / 1000}),${v},current_timestamp,'${hydrophoneLocationId}','${algo}',${isHistory})`);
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
        console.log(`Synced HYDROPHONE_V2 batch of ${messages.length} messages / ${bulkInsertValuesResponse.length} records to timescaledb`)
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
