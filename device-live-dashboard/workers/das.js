import 'dotenv/config'
import { AckPolicy, connect, JSONCodec } from "nats";
import { insertBulkDASReadingsToDB, insertBulkDASAeratorReadingsToDB, getDASAeratorLookupFromDB } from '../interfaces/db/das.js';
const nc = await connect({ servers: process.env.NATS_HOST || "localhost", reconnect: true, maxReconnectAttempts: -1, reconnectTimeWait: 2000 });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

// Maps the flat DAS packet onto the column shape of iot.das.
const flattenDASReading = (item, epochDate) => {
    return {
        frameType: item.frameType,
        deviceId: item.deviceId,
        fwVersion: item.fwVersion,
        lastFirmwareUpdateEpoch: item.lastFWUpdated,
        ssid: item.ssid,
        bssid: item.bssid,
        rssi: item.rssi,
        batteryVoltage: item.batteryVoltage,
        epoch: item.epoch,
        epochDate,
        tzHr: item.tzHour ?? item.tzHr,
        tzMin: item.tzMin,
        isHistory: item.isHistory,
        backupSequence: item.backupSequence,
        remainingToCloud: item.remainingToCloud,
        isReboot: item.isReboot,
        locationId: item.locationId,
        farmId: item.farmId,
        pondId: item.pondId,
        deviceEnabled: item.deviceEnabled,

        mode: item.mode,
        engineState: item.engineState,
        engineSubState: item.engineSubState,
        engineStatus: item.engineStatus,
        faultStatus: item.faultStatus,
        rpm: item.rpm,

        lifetimeHours: item.lifetimeHours,
        lifetimeStartCount: item.lifetimeStartCount,

        sessionActive: item.sessionActive,
        sessionStartTime: item.sessionST,
        sessionEndTime: item.sessionET,
        sessionDuration: item.sessionDurationSec,
        lastStopReason: item.sessionLastStopReason,
        // Sent by the device from its config (/das/getconfiguration); filled in
        // from Neo4j by the worker when missing.
        aeratorLocationId: item.aeratorLocationId || null
    };
};

// A DAS drives exactly one AeratorLocation (DASLocation -OPERATES-> AeratorLocation).
// Cache that lookup per deviceId (same TTL as starter.js).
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
        console.error(`[SYNC-DAS] Failed to fetch aerator lookup for ${deviceId}:`, error.message);
        return cached ? cached.data : null;
    }
};

// ###################################### Postgres ######################################

await jsm.consumers.add("DAS", {
    name: "sync-das-pg",
    durable_name: "sync-das-pg",
    ack_policy: AckPolicy.All,
});

const pgConsumer = await js.consumers.get("DAS", "sync-das-pg");

const syncDASToPG = async () => {
    let iter = await pgConsumer.fetch({ max_messages: 100, expires: 1000 });
    let dataToInsert = [];
    let aeratorRows = [];
    let messages = [];
    try {
        for await (const m of iter) {
            messages.push(m)
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                const reading = flattenDASReading(item, epochDate);
                const aerator = await getDASAeratorLookup(item.deviceId);
                if (!reading.aeratorLocationId) {
                    reading.aeratorLocationId = aerator?.aeratorLocationId || null;
                }
                dataToInsert.push(reading);
                if (reading.aeratorLocationId) {
                    // hp / sequenceNumber only when Neo4j agrees on which aerator this is
                    const match = aerator?.aeratorLocationId === reading.aeratorLocationId ? aerator : null;
                    aeratorRows.push({
                        ...reading,
                        pondId: reading.pondId || match?.pondId,
                        farmId: reading.farmId || match?.farmId,
                        hp: match?.hp ?? null,
                        sequenceNumber: match?.sequenceNumber ?? null
                    });
                }
            }
        }
        if (dataToInsert.length > 0) {
            await insertBulkDASReadingsToDB(dataToInsert);
        }
        // Best-effort: a failure here must not stop the batch being acked,
        // otherwise the iot.das rows above would be inserted again on retry.
        if (aeratorRows.length > 0) {
            try {
                await insertBulkDASAeratorReadingsToDB(aeratorRows);
            } catch (error) {
                console.error(`[SYNC-DAS] iot.das_aerator insert failed for ${aeratorRows.length} rows:`, error.message);
            }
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
        aeratorRows.length = 0;
        messages.length = 0;
        dataToInsert = null;
        aeratorRows = null;
        messages = null;
    }
};
syncDASToPG();
setInterval(syncDASToPG, 2000);
