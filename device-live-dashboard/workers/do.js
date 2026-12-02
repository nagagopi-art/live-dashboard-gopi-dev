import 'dotenv/config';
import { AckPolicy, connect, JSONCodec } from "nats";
import { bulkInsertDoReadingsToDB, getPondDetailsFromDB, checkIsCommonDevice, getAllPondsInFarmFromDB } from "../interfaces/db/do.js";
import { DAS_LOG_ACTION_TYPE, FAULT_CAUSE, FAULT_GROUP, LOW_DO_THRESHOLD, HIGH_DO_THRESHOLD, SENSOR_TYPE, STARTER_LOG_ACTION_TYPE } from '../enum.js';
import { pushMonitoringAlertsToNATS } from '../interfaces/nats/publisher.js';
import { getAeratorLocationsForPondFromDB, getAeratorStatesByLocationIdsFromDB, createAeratorActivityLogToDB } from '../interfaces/db/starter.js';
import { getDASAeratorsForPondFromDB, getDASAeratorStatesByLocationIdsFromDB } from '../interfaces/db/das.js';
import { getStarterV2PortStatesByLocationIdsFromDB } from '../interfaces/db/starter-v2.js';
import { notifyUpdateConfig } from '../interfaces/rpc.js';
import { sendDeviceLog } from '../interfaces/device-log-consumer.js';
import { getAerationRoutineForPondsFromDB, getPondFarmTimezoneFromDB, getStarterDevicesByPondId } from '../interfaces/db/live_aeration/starter-routine.js';
import { toZonedTime } from 'date-fns-tz';
import fetch from 'node-fetch';
import { ensureConsumer } from '../interfaces/nats/nats_context.js';

const nc = await connect({ servers: "localhost" });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

await ensureConsumer(jsm, "DO", {
    name: "sync-do-pg",
    durable_name: "sync-do-pg",
    ack_policy: AckPolicy.Explicit,
});
const consumerA = await js.consumers.get("DO", "sync-do-pg");

// Mirror the raw DO packet to the AquaExchange farmer telemetry API, but only for
// ponds that belong to this one farm. The farm's pond set changes rarely, so it
// is cached and refreshed lazily rather than queried every pull.
const DO_TELEMETRY_FARM_ID = 'lK9xpwQXfP4SRPAfIEy_5';
const DO_TELEMETRY_URL = 'http://app.aquaexchange.com/api/farmer/do_telemetry/bulk/';
const DO_TELEMETRY_TOKEN = process.env.AQUAEXCHANGE_DO_TELEMETRY_TOKEN || '8c8987f19159199bfc8ac38558eab86c0564e6fd';
const FARM_POND_CACHE_TTL_MS = 10 * 60 * 1000;

let farmPondIdCache = { ids: new Set(), fetchedAt: 0 };

const getFarmPondIds = async () => {
    const now = Date.now();
    if (farmPondIdCache.ids.size > 0 && now - farmPondIdCache.fetchedAt < FARM_POND_CACHE_TTL_MS) {
        return farmPondIdCache.ids;
    }
    try {
        const records = await getAllPondsInFarmFromDB(DO_TELEMETRY_FARM_ID);
        const ponds = records[0]?.get('ponds') || {};
        const ids = new Set(Object.keys(ponds));
        if (ids.size > 0) farmPondIdCache = { ids, fetchedAt: now };
    } catch (error) {
        console.log(`[do-worker] failed to load ponds for farm ${DO_TELEMETRY_FARM_ID}: ${error.message}`);
    }
    return farmPondIdCache.ids;
};

const pushDoReadingsToAquaExchange = async (rawItems) => {
    if (!rawItems.length) return;
    try {
        const farmPondIds = await getFarmPondIds();
        if (farmPondIds.size === 0) return;
        const payload = rawItems
            .filter((item) => farmPondIds.has(item.pondId))
            .map((item) => ({ ...item, farmId: DO_TELEMETRY_FARM_ID }));
        if (payload.length === 0) return;
        const res = await fetch(DO_TELEMETRY_URL, {
            method: 'post',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Token ${DO_TELEMETRY_TOKEN}`,
            },
            body: JSON.stringify(payload),
        });
        if (!res.ok) {
            const detail = await res.text().catch(() => '');
            console.log(`[do-worker] do_telemetry push failed: HTTP ${res.status} ${detail}`.trim());
        }
    } catch (error) {
        console.log(`[do-worker] do_telemetry push error: ${error.message}`);
    }
};

const pull = async () => {
    let dataToInsert = [];
    let rawItems = [];
    try {
        const iter = await consumerA.fetch({ max_messages: 100, expires: 1000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epoch && item.pondId) {
                rawItems.push(item);
                let {
                    pondId = '',
                    name = '',
                    deviceId = '',
                    fwVer = 0,
                    isReboot = 0,
                    wifiSSId = '',
                    rssi = 0,
                    reasonForPacket = '',
                    epoch = 0,
                    userName = '',
                    isRtcSynced = 0,
                    isHistory = 0,
                    lat = 0,
                    long = 0,
                    saturationPCT = 0,
                    temp = 0,
                    localIp = "",
                    rfId = "",
                    routerMacId = "",
                    locationId = "",
                    tenantId = ""
                } = item;
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(epoch);
                let epochDate = dtFromEpoc.toISOString();
                dataToInsert.push({
                    pondId, name,
                    deviceId,
                    fwVer,
                    isReboot,
                    wifiSSId,
                    rssi,
                    reasonForPacket,
                    epoch,
                    epochDate,
                    userName,
                    isRtcSynced,
                    isHistory,
                    lat,
                    long,
                    do: item.do,
                    saturationPCT,
                    temp, localIp, rfId, routerMacId, locationId, tenantId
                });
            }
            m.ack();
        }
        if (dataToInsert.length > 0) {
            await bulkInsertDoReadingsToDB(dataToInsert);

            const AERATOR_POND_ID = 'pc1yA4PmJYDRVmPD7kEhQ';
            const lwDoData = dataToInsert.filter((item) => item.do < LOW_DO_THRESHOLD);

            const uniqueDeviceIds = [...new Set(dataToInsert.map((item) => item.deviceId))];
            const commonDeviceSet = new Set(
                (await Promise.all(uniqueDeviceIds.map(async (id) => ({ id, isCommon: await checkIsCommonDevice(id) }))))
                    .filter((x) => x.isCommon)
                    .map((x) => x.id)
            );

            // Existing hardcoded aerator pond logic (unchanged)
            const aeratorPondReadings = dataToInsert.filter(
                (item) => item.pondId === AERATOR_POND_ID && !commonDeviceSet.has(item.deviceId)
            );
            const pondDoItem = aeratorPondReadings.length > 0
                ? aeratorPondReadings.reduce((min, item) => item.do < min.do ? item : min)
                : null;

            // New: for each pond, take the lowest DO in this batch and re-evaluate DO-mode routines
            const pondDoMap = new Map();
            for (const item of dataToInsert) {
                if (item.do == null) continue;
                const existing = pondDoMap.get(item.pondId);
                if (existing == null || item.do < existing) {
                    pondDoMap.set(item.pondId, item.do);
                }
            }

            const doBasedAeratorTasks = [...pondDoMap.entries()].map(([pondId, doVal]) =>
                triggerStarterBasedOnLiveAeration(pondId, doVal)
            );
            await Promise.all([
                lwDoData.length > 0 ? processLowDoAlerts(lwDoData) : Promise.resolve(),
                pondDoItem ? triggerAeratorsForPond(AERATOR_POND_ID, pondDoItem.do) : Promise.resolve(),
                pushDoReadingsToAquaExchange(rawItems),
                ...doBasedAeratorTasks,
            ]);
        }
    } catch (error) {
        console.log(error);
    }
};

const triggerAeratorsForPond = async (pondId, doValue) => {
    try {
        const rpcDeviceIds = await getAeratorLocationsForPondFromDB(pondId);
        if (rpcDeviceIds.length === 0) return;

        const isLowDo = doValue < LOW_DO_THRESHOLD;
        const isHighDo = doValue > HIGH_DO_THRESHOLD;

        const dt = new Date();
        const epoch = Math.floor(dt.getTime() / 1000);
        const createdAt = dt.toISOString();

        const locationIds = rpcDeviceIds.map((x) => x.get(0).locationId).filter(Boolean);
        const currentStates = await getAeratorStatesByLocationIdsFromDB(locationIds);
        const stateMap = new Map(currentStates.map((row) => [row.locationId, row.state]));

        const deviceMap = new Map();
        for (const x of rpcDeviceIds) {
            const d = x.get(0);
            const wantOn = !isHighDo && (isLowDo || [1, 2, 3].includes(d.sequenceNumber));
            const isCurrentlyOn = !!(stateMap.get(d.locationId) ?? false);
            if (wantOn === isCurrentlyOn) continue; // already in desired state
            const deviceId = d.deviceId.toUpperCase();
            if (!deviceMap.has(deviceId)) {
                deviceMap.set(deviceId, { portsOn: [], portsOff: [] });
            }
            deviceMap.get(deviceId)[wantOn ? 'portsOn' : 'portsOff'].push(...(d.port || []));
        }

        if (deviceMap.size === 0) return;

        const remoteRpcCallBody = [];
        for (const [deviceId, { portsOn, portsOff }] of deviceMap) {
            remoteRpcCallBody.push({
                deviceId,
                method: 'operatePorts',
                user: 'server',
                params: { version: epoch, portsOn, portsOff },
            });
        }

        const aeratorActivityLog = rpcDeviceIds
            .filter((x) => {
                const d = x.get(0);
                const wantOn = !isHighDo && (isLowDo || [1, 2, 3].includes(d.sequenceNumber));
                const isCurrentlyOn = !!(stateMap.get(d.locationId) ?? false);
                return wantOn !== isCurrentlyOn;
            })
            .map((x) => {
                const d = x.get(0);
                const wantOn = !isHighDo && (isLowDo || [1, 2, 3].includes(d.sequenceNumber));
                return {
                    location_id: d.locationId,
                    location_name: d.locationName,
                    pond_id: d.pondId,
                    pond_name: d.pondName,
                    user: Number(doValue).toFixed(2),
                    aerator_status: wantOn ? 'on' : 'off',
                    operated_level: 'Pond',
                    epoch,
                    created_at: createdAt,
                };
            });

        const tasks = [
            fetch('http://localhost:5000/api/callBulkRpc', {
                method: 'post',
                body: JSON.stringify(remoteRpcCallBody),
                headers: { 'Content-Type': 'application/json' },
            }),
        ];
        if (aeratorActivityLog.length > 0) {
            tasks.push(createAeratorActivityLogToDB(aeratorActivityLog));
        }
        await Promise.all(tasks);

        // Semantic ELK log for the automatic DO-driven aerator toggle (parity with the manual
        // operateAerators OPERATE_AERATOR log). trigger:'auto-do' distinguishes it from manual.
        for (const [deviceId, { portsOn, portsOff }] of deviceMap) {
            try {
                await sendDeviceLog(deviceId, 'Starter', STARTER_LOG_ACTION_TYPE.OPERATE_AERATOR,
                    { pondId, doValue, portsOn, portsOff, epoch, trigger: 'auto-do' }, null, 'server');
            } catch (err) {
                console.log(`[do-worker] Error sending OPERATE_AERATOR log for ${deviceId}: ${err.message}`);
            }
        }
    } catch (error) {
        console.log(error);
    }
};

const matchesAerationDoRule = (doValue, rule) => {
    switch (rule.condition) {
        case 'less_than':             return doValue < rule.value;
        case 'less_than_equal':       return doValue <= rule.value;
        case 'greater_than':          return doValue > rule.value;
        case 'greater_than_equal':    return doValue >= rule.value;
        case 'between':               return doValue >= rule.minValue && doValue <= rule.maxValue;
        default: return false;
    }
};

const triggerStarterBasedOnLiveAeration = async (pondId, doValue) => {
    try {
        const tz = await getPondFarmTimezoneFromDB(pondId);
        if (!tz) return;

        // Noon-to-noon boundary: subtract a day when before 12:00 local time
        const zonedNow = toZonedTime(new Date(), tz);
        if (zonedNow.getHours() * 60 + zonedNow.getMinutes() < 720) {
            zonedNow.setUTCDate(zonedNow.getUTCDate() - 1);
        }
        const effectiveDate = zonedNow.toISOString().slice(0, 10);

        // Fetch routine and aerator locations in parallel — they're independent
        const [routines, rpcDeviceIds, dasAerators] = await Promise.all([
            getAerationRoutineForPondsFromDB([pondId], effectiveDate),
            getAeratorLocationsForPondFromDB(pondId),
            getDASAeratorsForPondFromDB(pondId),
        ]);

        if (!routines.length || (!rpcDeviceIds.length && !dasAerators.length)) return;

        const doBasedSlots = (routines[0].slots || []).filter(s => s.mode === 'do_based');
        if (!doBasedSlots.length) return;

        // Per do_based slot, the aerator sequence numbers the current DO value asks for
        const slotSequences = doBasedSlots.map(slot => {
            const matchedRule = (slot.doRuleSnapshots || []).find(r => matchesAerationDoRule(doValue, r));
            return new Set((matchedRule?.sequence || []).map(Number));
        });
        const needsUpdate = (aerator, stateMap) => slotSequences.some(sequence =>
            sequence.has(aerator.sequenceNumber) !== !!(stateMap.get(aerator.locationId) ?? false)
        );

        // Starters: state from iot.starter_v2_ports, any stale aerator re-notifies every starter in the pond
        if (rpcDeviceIds.length) {
            const aerators = rpcDeviceIds.map(x => x.get(0));
            const locationIds = aerators.map(d => d.locationId).filter(Boolean);
            const currentStates = await getStarterV2PortStatesByLocationIdsFromDB(locationIds);
            const stateMap = new Map(currentStates.map(row => [row.locationId, row.state]));

            if (aerators.some(d => needsUpdate(d, stateMap))) {
                const starterDeviceIds = await getStarterDevicesByPondId(pondId);
                if (starterDeviceIds.length > 0) {
                    await notifyUpdateConfig(starterDeviceIds, 'updateRoutine', {
                        deviceType: 'Starter',
                        action: STARTER_LOG_ACTION_TYPE.RPC_UPDATE_ROUTINE_BASED_ON_DO_VALUE,
                    });
                }
            }
        }

        // DAS: state from iot.das_aerator, each DAS drives one aerator so only stale ones are notified
        if (dasAerators.length) {
            const currentStates = await getDASAeratorStatesByLocationIdsFromDB(dasAerators.map(d => d.locationId));
            const stateMap = new Map(currentStates.map(row => [row.locationId, row.state]));
            const dasDeviceIds = [...new Set(dasAerators.filter(d => needsUpdate(d, stateMap)).map(d => d.deviceId))];

            if (dasDeviceIds.length > 0) {
                await notifyUpdateConfig(dasDeviceIds, 'updateRoutine', {
                    deviceType: 'DAS',
                    action: DAS_LOG_ACTION_TYPE.RPC_UPDATE_ROUTINE_BASED_ON_DO_VALUE,
                });
            }
        }
    } catch (error) {
        console.log(error);
    }
};

const processLowDoAlerts = (async (lwDoData) => {
    try {
        const uniquePondIds = [...new Set(lwDoData.map((item) => item.pondId))];
        const pondDetails = await getPondDetailsFromDB(uniquePondIds);
        const pondNameMap = new Map(
            pondDetails.map((detail) => [detail.get(0).pondId, detail.get(0).pondName || ""])
        );
        await Promise.all(lwDoData.map((item) =>
            pushMonitoringAlertsToNATS({
                deviceId: item.deviceId,
                sensorType: SENSOR_TYPE.DO,
                sensorLocationId: item.locationId,
                sensorLocationName: item.locationName,
                farmId: item.farmId,
                farmName: item.farmName,
                pondId: item.pondId,
                pondName: pondNameMap.get(item.pondId) || "",
                faultGroup: FAULT_GROUP.FAULT,
                faultCause: FAULT_CAUSE.LOW_DO,
                faultOccurredAt: (new Date(item.epochDate)).toISOString(),
            })
        ));
    } catch (error) {
        console.log(error);
    }
})
const schedule = async () => {
    await pull();
    setTimeout(schedule, 2000);
};
schedule();
