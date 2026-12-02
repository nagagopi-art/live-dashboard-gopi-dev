import 'dotenv/config';
import { AckPolicy, connect, JSONCodec } from "nats";
import { logger } from '../interfaces/logger.js';
import { ensureConsumer } from '../interfaces/nats/nats_context.js';
import {
    insertBulkDASHourRuntimeToDB,
    insertBulkDASSessionsToDB,
    insertBulkDASAeratorHourlySessionsToDB,
    insertBulkDASAeratorSessionsToDB
} from '../interfaces/db/das-special-frames.js';
import { getDASAeratorLookupFromDB } from '../interfaces/db/das.js';

// Consumes the DAS "special frames" published to the DAS_SPECIAL_FRAMES stream
// by POST /api/das/createDASSpecialFrames, and splits them by type:
//
//   'H' -> iot.das_hour_runtime  (one row per packet -- already flat)
//   'S' -> iot.das_sessions      (one row per packet -- already flat)
//
// When the DAS is linked to an AeratorLocation (DASLocation -[:OPERATES]->
// AeratorLocation), each frame is also written to the aerator-side tables,
// like starter's iot.hourly_sessions / iot.starter_aerator_sessions:
//
//   'H' -> iot.das_aerator_hourly_sessions
//   'S' -> iot.das_aerator_sessions
//
// See migrations/create_das_special_frame_readings_tables.sql. This is a
// separate stream and consumer from the periodic readings (workers/das.js).

const nc = await connect({ servers: process.env.NATS_HOST || "localhost", reconnect: true, maxReconnectAttempts: -1, reconnectTimeWait: 2000 });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

await ensureConsumer(jsm, "DAS_SPECIAL_FRAMES", {
    name: "sync-das-special-frames-pg",
    durable_name: "sync-das-special-frames-pg",
    ack_policy: AckPolicy.Explicit,
});

const consumer = await js.consumers.get("DAS_SPECIAL_FRAMES", "sync-das-special-frames-pg");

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
    location_id: item.locationId || '',
    farm_id: item.farmId || '',
    pond_id: item.pondId || '',
    fw_version: item.fwVersion || '',
    frame_type: item.frameType || '',
    epoch: item.epoch,
    epoch_date: epochDate,
    tz_hr: toNum(item.tzHour ?? item.tzHr),
    tz_min: toNum(item.tzMin),
    is_history: toNum(item.isHistory) ?? 0,
    backup_sequence: toNum(item.backupSequence),
    remaining_to_cloud: toNum(item.remainingToCloud)
});

const mapHourRow = (item, epochDate) => ({
    ...mapCommon(item, epochDate),
    ssid: item.ssid || '',
    bssid: item.bssid || '',
    rssi: toNum(item.rssi),
    hour_of_day: toNum(item.hourOfDay),
    run_time: toNum(item.runTime),
    mode: toNum(item.mode),
    engine_state: toNum(item.engineState)
});

const mapSessionRow = (item, epochDate) => ({
    ...mapCommon(item, epochDate),
    mode: toNum(item.mode),
    fault_status: toNum(item.faultStatus),
    engine_status: toNum(item.engineStatus),
    start_epoch: toNum(item.startEpoch),
    stop_epoch: toNum(item.stopEpoch),
    start_date: epochSecondsToISO(item.startEpoch),
    stop_date: epochSecondsToISO(item.stopEpoch),
    run_time: toNum(item.runTime)
});

// ---------------------------------------------------------------------------
// Aerator side
// ---------------------------------------------------------------------------

// Cache the DAS -> AeratorLocation lookup per deviceId (same TTL as workers/das.js)
const dasAeratorCache = new Map();
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

const getDASAeratorLookup = async (deviceId) => {
    if (!deviceId) return null;
    const cached = dasAeratorCache.get(deviceId);
    if (cached && (Date.now() - cached.fetchedAt) < CACHE_TTL) {
        return cached.data;
    }
    try {
        const data = await getDASAeratorLookupFromDB(deviceId);
        dasAeratorCache.set(deviceId, { data, fetchedAt: Date.now() });
        return data;
    } catch (error) {
        logger.error(`[DAS-SPECIAL] aerator lookup failed for ${deviceId}: ${error.message}`);
        return cached ? cached.data : null;
    }
};

// Aerator rows reuse the device row plus the aerator columns:
//   aerator_location_id = AeratorLocation.id (sent by the device, else from Neo4j)
//   das_location_id     = DASLocation.id     (the frame's locationId)
const toAeratorRow = (row, item, aeratorLocationId, aerator) => ({
    ...row,
    aerator_location_id: aeratorLocationId,
    das_location_id: item.locationId || null,
    farm_id: row.farm_id || aerator?.farmId || '',
    pond_id: row.pond_id || aerator?.pondId || ''
});

const insertBestEffort = async (label, fn, rows) => {
    if (rows.length === 0) return;
    try {
        await fn(rows);
        logger.info(`[DAS-SPECIAL] inserted ${rows.length} ${label} rows`);
    } catch (error) {
        logger.error(`[DAS-SPECIAL] ${label} insert failed: ${error.message}`);
    }
};

const pull = async () => {
    const iter = await consumer.fetch({ max_messages: 100, expires: 1000 });
    const hourRows = [];
    const sessionRows = [];
    const aeratorHourRows = [];
    const aeratorSessionRows = [];
    const messagesAck = [];

    for await (const m of iter) {
        messagesAck.push(m);
        try {
            const item = jc.decode(m.msg.data);
            if (!item || !item.epoch || !item.deviceId) continue;

            const epochDate = toEpochDate(item.epoch);

            if (item.frameType !== 'H' && item.frameType !== 'S') {
                logger.error(`[DAS-SPECIAL] Unknown frameType "${item.frameType}" from ${item.deviceId}`);
                continue;
            }

            const row = item.frameType === 'H' ? mapHourRow(item, epochDate) : mapSessionRow(item, epochDate);
            (item.frameType === 'H' ? hourRows : sessionRows).push(row);

            let aeratorLocationId = item.aeratorLocationId || null;
            let aerator = null;
            if (!aeratorLocationId || !row.farm_id || !row.pond_id) {
                aerator = await getDASAeratorLookup(item.deviceId);
                aeratorLocationId = aeratorLocationId || aerator?.aeratorLocationId || null;
            }
            if (aeratorLocationId) {
                (item.frameType === 'H' ? aeratorHourRows : aeratorSessionRows)
                    .push(toAeratorRow(row, item, aeratorLocationId, aerator));
            }
        } catch (error) {
            logger.error(`[DAS-SPECIAL] decode error: ${error.message}`);
        }
    }

    if (hourRows.length > 0) {
        try {
            await insertBulkDASHourRuntimeToDB(hourRows);
            logger.info(`[DAS-SPECIAL] inserted ${hourRows.length} hour-runtime rows`);
        } catch (error) {
            logger.error(`[DAS-SPECIAL] hour-runtime insert failed: ${error.message}`);
        }
    }

    if (sessionRows.length > 0) {
        try {
            await insertBulkDASSessionsToDB(sessionRows);
            logger.info(`[DAS-SPECIAL] inserted ${sessionRows.length} session rows`);
        } catch (error) {
            logger.error(`[DAS-SPECIAL] session insert failed: ${error.message}`);
        }
    }

    // Aerator-side tables are best-effort, like the device tables above.
    await insertBestEffort('aerator hourly-session', insertBulkDASAeratorHourlySessionsToDB, aeratorHourRows);
    await insertBestEffort('aerator session', insertBulkDASAeratorSessionsToDB, aeratorSessionRows);

    for (const m of messagesAck) {
        m.ack();
    }
};

pull();
setInterval(pull, 2000);
