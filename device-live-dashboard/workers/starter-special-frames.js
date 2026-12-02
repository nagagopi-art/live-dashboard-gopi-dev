import 'dotenv/config';
import { AckPolicy, connect, JSONCodec } from "nats";
import { logger } from '../interfaces/logger.js';
import { ensureConsumer } from '../interfaces/nats/nats_context.js';
import {
    insertBulkStarterHourRuntimeToDB,
    insertBulkHourlySessionsToDB,
    insertBulkStarterAeratorSessionsToDB
} from '../interfaces/db/starter-special-frames.js';

// Consumes the starter "special frames" published to the STARTER_SPECIAL_FRAMES
// stream by /api/starter-v2/createStarterFrames, and splits them by type:
//
//   'H' -> iot.starter_hour_runtime      (one row per packet; the packet's
//                                         ports[] array is stored whole as jsonb)
//     +   iot.hourly_sessions            (the same ports[], one row per entry)
//   'S' -> iot.starter_aerator_sessions  (one row per packet -- already flat)
//
// See migrations/create_starter_special_frame_tables.sql. This is a separate
// stream and consumer from the periodic V2 readings (workers/starter-v2.js).

const nc = await connect({ servers: process.env.NATS_HOST || "localhost", reconnect: true, maxReconnectAttempts: -1, reconnectTimeWait: 2000 });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

await ensureConsumer(jsm, "STARTER_SPECIAL_FRAMES", {
    name: "sync-starter-special-frames-pg",
    durable_name: "sync-starter-special-frames-pg",
    ack_policy: AckPolicy.Explicit,
});

const consumer = await js.consumers.get("STARTER_SPECIAL_FRAMES", "sync-starter-special-frames-pg");

const toEpochDate = (epoch) => {
    const d = new Date(0);
    d.setUTCSeconds(epoch);
    return d.toISOString();
};

const toNum = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};

const toJson = (v) => (v === null || v === undefined ? null : JSON.stringify(v));

// Converts epoch seconds to an ISO timestamp, the same way epoch -> epoch_date is
// done above. Returns null for a missing/unusable value rather than 1970.
const epochSecondsToISO = (epochSeconds) => {
    const n = toNum(epochSeconds);
    if (n === null) return null;
    return toEpochDate(n);
};

// Fields shared by both frame types.
const mapCommon = (item, epochDate) => ({
    device_id: item.deviceId || '',
    starter_location_id: item.locationId || '',
    farm_id: item.farmId || '',
    fw_version: item.fwVersion || '',
    ss_id: item.ssId || '',
    frame_type: item.frameType || '',
    epoch: item.epoch,
    epoch_date: epochDate,
    voltage: toNum(item.voltage),
    is_history: toNum(item.isHistory) ?? 0
});

// 'H': one row per packet. The ports array is kept whole as jsonb rather than
// fanned out, so a row holds the hour's run time for every port at once.
const mapHourRow = (item, epochDate) => ({
    ...mapCommon(item, epochDate),
    hour_of_day: toNum(item.hourOfDay),
    v_ryb: toJson(item.v_ryb),
    ports: toJson(Array.isArray(item.ports) ? item.ports : [])
});

// 'H', fanned out: one row per port, with the hour's context copied onto each so
// per-aerator queries need no jsonb traversal.
const mapHourlyPortRow = (item, port, epochDate) => ({
    ...mapCommon(item, epochDate),
    hour_of_day: toNum(item.hourOfDay),
    port: toNum(port.port),
    aerator_location_id: port.aeratorLocationId || '',
    run_time: toNum(port.runTime)
});

// 'S': the packet already describes one aerator's completed run, so it maps 1:1.
const mapSessionRow = (item, epochDate) => ({
    ...mapCommon(item, epochDate),
    sframe_reason: toNum(item.sframeReason),
    port: toNum(item.port),
    aerator_location_id: item.aeratorLocationId || '',
    mode: toNum(item.mode),
    port_operated: toNum(item.portOperated),
    start_epoch: toNum(item.startEpoch),
    stop_epoch: toNum(item.stopEpoch),
    start_date: epochSecondsToISO(item.startEpoch),
    stop_date: epochSecondsToISO(item.stopEpoch),
    run_time: toNum(item.runTime)
});

const pull = async () => {
    const iter = await consumer.fetch({ max_messages: 100, expires: 1000 });
    const hourRows = [];
    const hourlyPortRows = [];
    const sessionRows = [];
    const messagesAck = [];

    for await (const m of iter) {
        messagesAck.push(m);
        try {
            const item = jc.decode(m.msg.data);
            if (!item || !item.epoch || !item.deviceId) continue;

            const epochDate = toEpochDate(item.epoch);

            if (item.frameType === 'H') {
                hourRows.push(mapHourRow(item, epochDate));
                // Same packet, fanned out per port.
                for (const port of (Array.isArray(item.ports) ? item.ports : [])) {
                    if (!port || typeof port !== 'object') continue;
                    hourlyPortRows.push(mapHourlyPortRow(item, port, epochDate));
                }
            } else if (item.frameType === 'S') {
                sessionRows.push(mapSessionRow(item, epochDate));
            } else {
                logger.error(`[STARTER-SPECIAL] Unknown frameType "${item.frameType}" from ${item.deviceId}`);
            }
        } catch (error) {
            logger.error(`[STARTER-SPECIAL] decode error: ${error.message}`);
        }
    }

    if (hourRows.length > 0) {
        try {
            await insertBulkStarterHourRuntimeToDB(hourRows);
            logger.info(`[STARTER-SPECIAL] inserted ${hourRows.length} hour-runtime rows`);
        } catch (error) {
            logger.error(`[STARTER-SPECIAL] hour-runtime insert failed: ${error.message}`);
        }
    }

    if (hourlyPortRows.length > 0) {
        try {
            await insertBulkHourlySessionsToDB(hourlyPortRows);
            logger.info(`[STARTER-SPECIAL] inserted ${hourlyPortRows.length} hourly-session rows`);
        } catch (error) {
            logger.error(`[STARTER-SPECIAL] hourly-sessions insert failed: ${error.message}`);
        }
    }

    if (sessionRows.length > 0) {
        try {
            await insertBulkStarterAeratorSessionsToDB(sessionRows);
            logger.info(`[STARTER-SPECIAL] inserted ${sessionRows.length} aerator-session rows`);
        } catch (error) {
            logger.error(`[STARTER-SPECIAL] aerator-session insert failed: ${error.message}`);
        }
    }

    for (const m of messagesAck) {
        m.ack();
    }
};

pull();
setInterval(pull, 2000);
