// One farm-local day of every feeder device of a farm, as a timeline (static/feeder-device-timeline.html).
//
//   GET /api/stats/feeder-device-timeline/farms
//        -> farms on this server holding at least one feeder, with their timezone and reset time.
//   GET /api/stats/feeder-device-timeline/ponds?farmId=X
//        -> the farm's ponds that hold feeder locations, for the page's pond filter.
//   GET /api/stats/feeder-device-timeline?farmId=X&date=YYYY-MM-DD[&pondId=Y][&stream=1]
//        -> per feeder device (of one pond when pondId is given), for the farm day of that date: from
//           Farm.resetTime on the date to Farm.resetTime the next day, in Farm.timezone (midnight when
//           resetTime is unset), the same feed day as the slot / hourly reports:
//           socket: connect / disconnect events (iot-socket-events) and the online intervals they make.
//           rpcs:   RPCs sent to the device (iot-device-logs) with whether it received them, plus the
//                   config / routine fetches the device made from the server.
//           hydrophoneUpdates: zone feeding controls (esf, fi, fr, feed start / stop, episode, break) the
//                   hydrophone posted (HYDROPHONE_UPDATES), what changed, and whether the feeder fetched them.
//           network: runs of the router MAC (BSSID) the device was actually connected to, the default
//                   BSSID the device reported and the one the server configured, AP switches.
//           versions: fwVersion runs and fdcFwVersion values from its packets (iot-feeder).
//           packets: count, reboots and gaps of more than PACKET_GAP_MS without packets.
//        stream=1 sends newline-delimited JSON progress lines ({"type":"progress","percent":N,"step":"...","until":M})
//        and then {"type":"result","data":{...}} or {"type":"error","error":"..."}.
//
// Whether a device received an RPC:
//   updateConfig / updateRoutine: the bulk RPC response says online / offline; the device acts on it by
//     fetching its config (GET_CONFIGURATION) or routine (GET_*_ROUTINE), so a fetch within ACK_WINDOW_MS
//     means received, the same rule as workers/feeder-rpc-retry.js.
//   other RPCs sent with an IoT RPC event id: the device's reply, read from dc.deviceEvent (where the IoT
//     server stores every RPC and its response) in this server's Postgres.
//   FOTA / setBSSID / sysReboot without a reply: confirmed from the packets (new fwVersion, new default
//     BSSID, reboot frame) when they show the effect.
// The device list is the farm's feeders in Neo4j plus any other device that sent packets for the farm
// that day (controllers swapped during the day).

import express from 'express';
import { DateTime } from 'luxon';
import { logger } from '../interfaces/logger.js';
import { FEEDER_LOG_ACTION_TYPE, FEEDER_FRAME_INFO } from '../enum.js';
import {
    getFeederFarmsFromNeo4j, getFarmFromNeo4j, getFarmFeederLocationsFromNeo4j, countFarmFeederPacketsFromELK,
    scanFarmFeederPacketsFromELK, getSocketEventsFromELK, getLastSocketEventBeforeFromELK, getDeviceRpcLogsFromELK,
    getDeviceEventsByIdsFromDB
} from '../interfaces/db/feeder-device-timeline.js';

const { Router } = express;
export const feederDeviceTimelineRouter = Router();

const DEFAULT_TIMEZONE = 'America/Guayaquil';
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const PACKET_GAP_MS = 15 * 60 * 1000;
const ACK_WINDOW_MS = 2 * 60 * 1000;
// sendDeviceLog stamps @timestamp after a DB lookup, so the device's fetch can land a few seconds before the RPC log
const CLOCK_TOLERANCE_MS = 10 * 1000;
const EFFECT_WINDOW_MS = 30 * 60 * 1000;
// The server closes a device's old socket with this reason when the device connects again, so it is not an outage
const DUPLICATE_DISCONNECT_REASON = 'server namespace disconnect';
// RPCs reach the device over the socket, but it fetches config / routines over the HTTP APIs, so a fetch while the
// socket log shows it offline can be the device's own fetch rather than its answer to the RPC
const SOCKET_OFFLINE_FETCH_NOTE = ' (socket log shows the device offline, so this fetch may be its own API call, not a reply to the RPC)';

const FETCH_ACTIONS = [
    FEEDER_LOG_ACTION_TYPE.GET_CONFIGURATION,
    FEEDER_LOG_ACTION_TYPE.GET_SCHEDULE_ROUTINE,
    FEEDER_LOG_ACTION_TYPE.GET_CHECKTRAY_ROUTINE,
    FEEDER_LOG_ACTION_TYPE.GET_HYDROPHONE_ROUTINE
];
const SERVER_RPC_ACTIONS = [FEEDER_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION, FEEDER_LOG_ACTION_TYPE.RPC_UPDATE_ROUTINE];
const LOG_ACTIONS = ['RPC', ...SERVER_RPC_ACTIONS, ...FETCH_ACTIONS, FEEDER_LOG_ACTION_TYPE.WIFI_CRED_UPDATE, FEEDER_LOG_ACTION_TYPE.HYDROPHONE_UPDATES];
// Config fields shown for a GET_CONFIGURATION fetch
const FETCH_CONFIG_FIELDS = [
    'operationMode', 'feederRole', 'bssid', 'deviceName', 'pondName', 'gramsPerRotation', 'augerMotorRpm',
    'spinnerMotorRpm', 'ampsLimit', 'continueFeed', 'runOffline', 'TdfResetTime', 'hydrophoneDeviceId'
];
// Feeding controls on a HYDROPHONE_UPDATES log, compared with the previous update to show what changed
const HYDROPHONE_UPDATE_FIELDS = ['esf', 'fi', 'fr', 'episodeTime', 'breakTime'];
// The updateRoutine RPC is logged after the update, once the bulk RPC has answered
const HYDROPHONE_RPC_LINK_MS = 30 * 1000;
// What a device fetches after each RPC method
const EXPECTED_FETCHES = {
    updateConfig: [FEEDER_LOG_ACTION_TYPE.GET_CONFIGURATION],
    updateRoutine: [FEEDER_LOG_ACTION_TYPE.GET_SCHEDULE_ROUTINE, FEEDER_LOG_ACTION_TYPE.GET_CHECKTRAY_ROUTINE, FEEDER_LOG_ACTION_TYPE.GET_HYDROPHONE_ROUTINE]
};

const RPC_STATUS = {
    RECEIVED: 'received',
    NOT_RECEIVED: 'not_received',
    OFFLINE: 'offline',
    UNKNOWN: 'unknown'
};

const REPORT_NOTES = [
    'Times are farm-local; the day runs from the farm reset time on the date to the reset time the next day.',
    'Network: routerMac is the BSSID the device was connected to, defaultBSSID the one it reports as its default, and server BSSID the one in the config it fetched (GET_CONFIGURATION).',
    `updateConfig / updateRoutine count as received when the device fetched its config / routine within ${ACK_WINDOW_MS / 60000} min.`,
    'RPCs reach the device over the socket; config / routine fetches are HTTP API calls and work while the socket is down. A fetch-confirmed RPC sent while the socket log shows the device offline is flagged, since the fetch may be the device\'s own.',
    'Other RPCs count as received when the device replied (its RPC event in dc.deviceEvent has a response), or when the packets show the effect (FOTA, setBSSID, sysReboot, setControl).',
    `Hydrophone updates (zone feeding controls from the hydrophone) count as received when the feeder fetched its hydrophone routine within ${ACK_WINDOW_MS / 60000} min.`,
    `"${DUPLICATE_DISCONNECT_REASON}" disconnects close the old socket of a device that already reconnected, so they are not counted as outages.`,
    `Packet gaps are periods of more than ${PACKET_GAP_MS / 60000} min without any packet.`
];

const naturalCompare = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), undefined, { numeric: true, sensitivity: 'base' });
const round1 = (value) => Math.round(value * 10) / 10;

const emptyDevice = (deviceId, location) => ({
    deviceId,
    sectorName: location?.sectorName || '',
    pondId: location?.pondId || null,
    pondName: location?.pondName || '',
    zoneName: location?.zoneName || '',
    feederLocationId: location?.feederLocationId || null,
    locationName: location?.locationName || '',
    inactive: Boolean(location?.inactive),
    inNeo4j: false,
    packetLocationIds: new Set(),
    packets: { count: 0, first: null, last: null, gaps: [], reboots: [], onOff: [] },
    fwRuns: [],
    fdcVersions: new Map(),
    networkRuns: [],
    defaultBssidRuns: [],
    ssids: new Set(),
    prevTs: null,
});

// Folds one packet (packets of a device arrive in time order) into the device's runs
const foldPacket = (device, packet) => {
    const ts = Number(packet.epoch) * 1000;
    if (!Number.isFinite(ts)) return;
    const p = device.packets;
    p.count++;
    if (p.first === null) p.first = ts;
    p.last = ts;
    const continuous = device.prevTs !== null && ts - device.prevTs <= PACKET_GAP_MS;
    if (device.prevTs !== null && !continuous) p.gaps.push({ from: device.prevTs, to: ts });
    device.prevTs = ts;
    if (packet.feederLocationId) device.packetLocationIds.add(packet.feederLocationId);

    if (packet.frameInfo === FEEDER_FRAME_INFO.DEVICE_RESTART || (packet.isReboot !== undefined && packet.isReboot !== null && Number(packet.isReboot) !== -1)) {
        const last = p.reboots[p.reboots.length - 1];
        if (!last || ts - last.ts > 60000) p.reboots.push({ ts, frameType: packet.frameType, isReboot: packet.isReboot });
    }
    if (packet.frameInfo === FEEDER_FRAME_INFO.FEEDER_ON || packet.frameInfo === FEEDER_FRAME_INFO.FEEDER_OFF) {
        p.onOff.push({ ts, on: packet.frameInfo === FEEDER_FRAME_INFO.FEEDER_ON });
    }

    const fw = packet.fwVersion ?? null;
    const fwRun = device.fwRuns[device.fwRuns.length - 1];
    if (fw !== null) {
        if (!fwRun || fwRun.fwVersion !== fw) device.fwRuns.push({ fwVersion: fw, from: ts, to: ts, packets: 1 });
        else { fwRun.to = ts; fwRun.packets++; }
    }
    // 0 means the feed controller did not answer, not a version
    if (packet.fdcFwVersion) {
        const fdc = device.fdcVersions.get(packet.fdcFwVersion) || { fdcFwVersion: packet.fdcFwVersion, from: ts, to: ts, packets: 0 };
        fdc.to = ts;
        fdc.packets++;
        device.fdcVersions.set(packet.fdcFwVersion, fdc);
    }

    if (packet.wifiSsid) device.ssids.add(packet.wifiSsid);

    const defaultBssid = packet.defaultBSSID ? String(packet.defaultBSSID).toUpperCase() : '';
    if (defaultBssid) {
        const run = device.defaultBssidRuns[device.defaultBssidRuns.length - 1];
        if (!run || run.bssid !== defaultBssid) device.defaultBssidRuns.push({ bssid: defaultBssid, from: ts, to: ts, packets: 1 });
        else { run.to = ts; run.packets++; }
    }

    const routerMac = packet.routerMac ? String(packet.routerMac).toUpperCase() : '';
    if (!routerMac) return;
    const rssi = Number(packet.rssi);
    let run = device.networkRuns[device.networkRuns.length - 1];
    if (!run || run.routerMac !== routerMac || !continuous) {
        // a switch inside continuous packets ends the previous run where the new one starts
        if (run && continuous && run.routerMac !== routerMac) run.to = ts;
        run = {
            routerMac, wifiSsid: packet.wifiSsid || '', from: ts, to: ts, packets: 0, onDefault: 0, withDefault: 0,
            rssiSum: 0, rssiCount: 0, rssiMin: null, rssiMax: null,
            apSwitchRsn: packet.apSwitchRsn ?? null, defaultBssid: defaultBssid || null,
            afterGap: Boolean(device.networkRuns.length) && !continuous,
        };
        device.networkRuns.push(run);
    }
    run.to = ts;
    run.packets++;
    if (defaultBssid) {
        run.withDefault++;
        if (defaultBssid === routerMac) run.onDefault++;
        run.defaultBssid = defaultBssid;
    }
    if (Number.isFinite(rssi) && rssi < 0) {
        run.rssiSum += rssi;
        run.rssiCount++;
        run.rssiMin = run.rssiMin === null ? rssi : Math.min(run.rssiMin, rssi);
        run.rssiMax = run.rssiMax === null ? rssi : Math.max(run.rssiMax, rssi);
    }
};

// Online intervals from the socket events; a device can briefly hold two sockets while the server
// closes the old one, so it is online while any socket is open
const buildSocketTimeline = (events, lastBefore, dayStart, dayEnd) => {
    const open = new Set();
    const initiallyOnline = lastBefore?.event === 'connect';
    if (initiallyOnline) open.add(lastBefore.socketId || '__before__');
    const online = [];
    let onlineFrom = initiallyOnline ? dayStart : null;
    const out = [];
    const counts = { connects: 0, disconnects: 0, duplicateCloses: 0, duplicates: 0, reasons: {} };

    for (const event of events) {
        const ts = event['@timestamp'] ? Date.parse(event['@timestamp']) : Number(event.epoch) * 1000;
        if (event.event === 'connect') {
            counts.connects++;
            open.add(event.socketId || `__${ts}`);
            if (onlineFrom === null) onlineFrom = ts;
            out.push({ ts, event: 'connect', socketId: event.socketId, transport: event.transport });
        } else if (event.event === 'disconnect') {
            const duplicateClose = event.reason === DUPLICATE_DISCONNECT_REASON;
            if (duplicateClose) counts.duplicateCloses++;
            else {
                counts.disconnects++;
                counts.reasons[event.reason || 'unknown'] = (counts.reasons[event.reason || 'unknown'] || 0) + 1;
            }
            if (open.has(event.socketId)) open.delete(event.socketId);
            else if (open.has('__before__')) open.delete('__before__');
            else if (!duplicateClose) open.clear();
            if (open.size === 0 && onlineFrom !== null) {
                online.push({ from: onlineFrom, to: ts });
                onlineFrom = null;
            }
            out.push({ ts, event: 'disconnect', reason: event.reason || '', durationSeconds: event.durationSeconds ?? null, socketId: event.socketId, duplicateClose });
        } else if (event.event === 'duplicate_device') {
            counts.duplicates++;
            out.push({ ts, event: 'duplicate_device' });
        }
    }
    if (onlineFrom !== null) online.push({ from: onlineFrom, to: dayEnd, open: true });

    const onlineMs = online.reduce((sum, interval) => sum + (interval.to - interval.from), 0);
    const offline = [];
    let cursor = dayStart;
    for (const interval of online) {
        if (interval.from > cursor) offline.push({ from: cursor, to: interval.from });
        cursor = Math.max(cursor, interval.to);
    }
    if (cursor < dayEnd) offline.push({ from: cursor, to: dayEnd });
    const longestOfflineMs = offline.reduce((max, interval) => Math.max(max, interval.to - interval.from), 0);

    return {
        initialState: lastBefore ? (initiallyOnline ? 'online' : 'offline') : 'unknown',
        events: out,
        online,
        counts,
        onlineSeconds: Math.round(onlineMs / 1000),
        offlineSeconds: Math.round((dayEnd - dayStart - onlineMs) / 1000),
        longestOfflineSeconds: Math.round(longestOfflineMs / 1000),
    };
};

const isOnlineAt = (socket, ts) => socket.online.some(interval => ts >= interval.from && ts <= interval.to);

const rpcEventIdOf = (rawPacket) => rawPacket?.response?.data?.id ?? null;

// RPC events (dc.deviceEvent) by id. A failed query leaves every reply unchecked instead of failing the timeline.
const lookupRpcReplies = async (ids) => {
    const replies = new Map();
    const lookup = { available: true, requested: ids.length, found: 0, replied: 0, error: null };
    try {
        for (const event of await getDeviceEventsByIdsFromDB(ids)) {
            replies.set(String(event.id), event);
            lookup.found++;
            if (event.response?.result !== undefined && event.response?.result !== null) lookup.replied++;
        }
    } catch (error) {
        lookup.available = false;
        lookup.error = error.message;
    }
    return { replies, lookup };
};

const fwVersionFromFileName = (fileName) => {
    const match = String(fileName || '').match(/V(\d+)/i);
    return match ? Number(match[1]) : null;
};

// Whether the device's packets show the RPC's effect after it was sent
const findRpcEffect = (device, method, params, ts) => {
    const until = ts + EFFECT_WINDOW_MS;
    if (method === 'FOTA') {
        const target = fwVersionFromFileName(params?.fileName);
        const run = device.fwRuns.find((r, i) => i > 0 && r.from >= ts && r.from <= until && (target === null || Number(r.fwVersion) === target));
        return run ? { ts: run.from, text: `fwVersion ${device.fwRuns[device.fwRuns.indexOf(run) - 1].fwVersion} → ${run.fwVersion}` } : null;
    }
    if (method === 'setBSSID' && params?.bssid) {
        const bssid = String(params.bssid).toUpperCase();
        const run = device.defaultBssidRuns.find(r => r.bssid === bssid && r.to >= ts && r.from <= until);
        return run ? { ts: Math.max(run.from, ts), text: `default BSSID ${bssid} reported` } : null;
    }
    if (method === 'sysReboot') {
        const reboot = device.packets.reboots.find(r => r.ts >= ts && r.ts <= until);
        return reboot ? { ts: reboot.ts, text: 'reboot frame received' } : null;
    }
    if (method === 'setControl' && params?.state !== undefined) {
        const on = Number(params.state) === 1;
        const frame = device.packets.onOff.find(f => f.ts >= ts - CLOCK_TOLERANCE_MS && f.ts <= ts + ACK_WINDOW_MS && f.on === on);
        return frame ? { ts: frame.ts, text: `feeder ${on ? 'ON' : 'OFF'} frame received` } : null;
    }
    return null;
};

const describeReply = (event) => {
    const result = event?.response?.result;
    if (result === undefined || result === null) return null;
    if (typeof result !== 'object') return String(result);
    return result.statusMsg || result.message || JSON.stringify(result).slice(0, 200);
};

const round2 = (value) => (Number.isFinite(Number(value)) ? Math.round(Number(value) * 100) / 100 : value ?? null);

// What the device got from a config / routine fetch, without the ids it already knows
const summarizeFetchPayload = (action, raw) => {
    if (action === FEEDER_LOG_ACTION_TYPE.GET_CONFIGURATION) {
        const config = raw.config || {};
        return { version: raw.version ?? null, ...Object.fromEntries(FETCH_CONFIG_FIELDS.map(field => [field, config[field] ?? null])) };
    }
    const slots = (raw.routine || raw.slots || []).map(slot => ({
        st: slot.st ?? null,
        et: slot.et ?? null,
        tf: slot.tf !== undefined ? round2(slot.tf) : null,
        esf: slot.esf ?? null,
        fi: slot.fi ?? null,
        act: slot.isSlotAct ?? null,
    }));
    return {
        version: raw.version ?? null,
        scheduleId: raw.scheduleId ?? null,
        feedType: raw.feedType ?? null,
        isSchAct: raw.isSchAct ?? null,
        maxDayFeed: raw.maxDayFeed !== undefined ? round2(raw.maxDayFeed) : null,
        esf: raw.esf !== undefined ? round2(raw.esf) : null,
        fi: raw.fi ?? null,
        fr: raw.fr !== undefined ? round2(raw.fr) : null,
        feedStartTime: raw.feedStartTime ? Number(raw.feedStartTime) * 1000 : null,
        feedStopTime: raw.feedStopTime ? Number(raw.feedStopTime) * 1000 : null,
        episodeTime: raw.episodeTime ?? null,
        breakTime: raw.breakTime ?? null,
        slots,
    };
};

// Fields that differ from the previous fetch of the same kind; version is left out, it changes with any edit
const diffFetchPayloads = (previous, current) => {
    if (!previous) return [];
    const changes = [];
    for (const field of Object.keys(current)) {
        if (field === 'version' || field === 'slots') continue;
        if (current[field] !== previous[field]) changes.push({ field, from: previous[field], to: current[field] });
    }
    if (current.slots && JSON.stringify(current.slots) !== JSON.stringify(previous.slots)) {
        // slots are matched on their start minute; each changed slot is listed with the fields that changed
        const before = new Map((previous.slots || []).map(slot => [slot.st, slot]));
        const after = new Set(current.slots.map(slot => slot.st));
        for (const slot of current.slots) {
            const old = before.get(slot.st);
            if (!old) {
                changes.push({ field: 'slot', st: slot.st, et: slot.et, added: true });
                continue;
            }
            const fields = ['et', 'tf', 'esf', 'fi', 'act']
                .filter(key => slot[key] !== old[key])
                .map(key => ({ key, from: old[key], to: slot[key] }));
            if (fields.length) changes.push({ field: 'slot', st: slot.st, et: slot.et, fields });
        }
        for (const slot of previous.slots || []) {
            if (!after.has(slot.st)) changes.push({ field: 'slot', st: slot.st, et: slot.et, removed: true });
        }
    }
    return changes;
};

// Turns the device's logs into RPC entries (with their received status) and fetch entries
const buildRpcTimeline = (device, logs, replies, lookup) => {
    const fetches = [];
    // each distinct fetched payload once; a fetch points at its payload by index, most fetches repeat the previous one
    const payloads = [];
    const payloadIndex = new Map();
    const previousPayload = new Map();
    const rpcs = [];
    const wifiUpdates = [];
    const configuredBssids = [];
    const hydrophoneLogs = [];
    for (const log of logs) {
        const ts = Date.parse(log['@timestamp']);
        const raw = log.rawPacket || {};
        if (FETCH_ACTIONS.includes(log.action)) {
            const payload = summarizeFetchPayload(log.action, raw);
            const key = log.action + JSON.stringify(payload);
            if (!payloadIndex.has(key)) {
                payloadIndex.set(key, payloads.length);
                payloads.push(payload);
            }
            const changes = diffFetchPayloads(previousPayload.get(log.action), payload);
            previousPayload.set(log.action, payload);
            fetches.push({
                ts, action: log.action, scheduleId: raw.scheduleId ?? null, bssid: raw.config?.bssid || null,
                payload: payloadIndex.get(key), changes,
            });
            const bssid = raw.config?.bssid ? String(raw.config.bssid).toUpperCase() : null;
            // only where the server's BSSID changes, every config fetch carries it
            if (bssid && configuredBssids[configuredBssids.length - 1]?.bssid !== bssid) configuredBssids.push({ ts, bssid });
        } else if (log.action === FEEDER_LOG_ACTION_TYPE.WIFI_CRED_UPDATE) {
            wifiUpdates.push({ ts, wifiSsid: raw.wifiSsid || '', source: raw.source || '', wifiCredMode: raw.wifiCredMode ?? null });
        } else if (log.action === FEEDER_LOG_ACTION_TYPE.HYDROPHONE_UPDATES) {
            hydrophoneLogs.push({ ts, raw, userName: log.userName || '' });
        } else {
            rpcs.push({ ts, log, raw });
        }
    }

    const entries = rpcs.map(({ ts, log, raw }) => {
        const method = raw.method || (log.action === FEEDER_LOG_ACTION_TYPE.RPC_UPDATE_ROUTINE ? 'updateRoutine' : 'updateConfig');
        const delivery = raw.response?.status || (raw.response?.message ? 'sent' : null);
        const eventId = rpcEventIdOf(raw);
        const entry = {
            ts,
            method,
            action: log.action,
            sentBy: raw.user || log.userName || '',
            params: raw.params ? Object.fromEntries(Object.entries(raw.params).filter(([key]) => key !== 'version')) : {},
            delivery,
            eventId,
            retryAttempt: raw.retryAttempt || 0,
            status: RPC_STATUS.UNKNOWN,
            detail: '',
            receivedAt: null,
            socketOnline: isOnlineAt(device.socket, ts),
        };

        if (delivery === 'offline') {
            entry.status = RPC_STATUS.OFFLINE;
            entry.detail = 'IoT server reported the device offline';
            return entry;
        }

        const expected = EXPECTED_FETCHES[method];
        if (expected) {
            const fetched = fetches.find(f => expected.includes(f.action) && f.ts >= ts - CLOCK_TOLERANCE_MS && f.ts <= ts + ACK_WINDOW_MS);
            if (fetched) {
                entry.status = RPC_STATUS.RECEIVED;
                entry.receivedAt = fetched.ts;
                entry.detail = `fetched ${fetched.action.replace('GET_', '').toLowerCase().replace(/_/g, ' ')} after ${Math.max(0, Math.round((fetched.ts - ts) / 1000))}s`
                    + (entry.socketOnline ? '' : SOCKET_OFFLINE_FETCH_NOTE);
            } else {
                entry.status = RPC_STATUS.NOT_RECEIVED;
                entry.detail = `no config / routine fetch within ${ACK_WINDOW_MS / 60000} min`;
            }
            return entry;
        }

        const event = eventId !== null ? replies.get(String(eventId)) : null;
        const reply = describeReply(event);
        if (reply !== null) {
            entry.status = RPC_STATUS.RECEIVED;
            entry.detail = `replied: ${reply}`;
            entry.reply = event.response.result;
            return entry;
        }
        const effect = findRpcEffect(device, method, raw.params, ts);
        if (effect) {
            entry.status = RPC_STATUS.RECEIVED;
            entry.receivedAt = effect.ts;
            entry.detail = `confirmed from packets: ${effect.text}`;
            return entry;
        }
        if (event) {
            entry.status = RPC_STATUS.NOT_RECEIVED;
            entry.detail = 'no reply from the device';
        } else if (eventId !== null && !lookup.available) {
            entry.detail = 'device reply could not be checked (dc.deviceEvent lookup failed)';
        } else {
            entry.detail = delivery === 'online' ? 'delivered to an online socket, no reply expected' : 'sent, no reply recorded';
        }
        return entry;
    });

    return { rpcs: entries, fetches, fetchPayloads: payloads, wifiUpdates, configuredBssids, hydrophoneUpdates: buildHydrophoneUpdates(device, hydrophoneLogs, entries, fetches) };
};

// Zone feeding controls a hydrophone posted (setFeederConfigToZoneV2). The server then sends updateRoutine to the
// zone's feeders, so an update counts as received when the feeder fetched its hydrophone routine within ACK_WINDOW_MS.
const buildHydrophoneUpdates = (device, hydrophoneLogs, rpcs, fetches) => {
    let previous = null;
    return hydrophoneLogs.map(({ ts, raw, userName }) => {
        const values = Object.fromEntries(HYDROPHONE_UPDATE_FIELDS.map(field => [field, raw[field] ?? null]));
        const changes = previous
            ? HYDROPHONE_UPDATE_FIELDS.filter(field => values[field] !== previous[field]).map(field => ({ field, from: previous[field], to: values[field] }))
            : [];
        previous = values;
        const routineRpc = rpcs.find(rpc => rpc.method === 'updateRoutine' && rpc.ts >= ts - CLOCK_TOLERANCE_MS && rpc.ts <= ts + HYDROPHONE_RPC_LINK_MS);
        const fetched = fetches.find(f => f.action === FEEDER_LOG_ACTION_TYPE.GET_HYDROPHONE_ROUTINE && f.ts >= ts - CLOCK_TOLERANCE_MS && f.ts <= ts + ACK_WINDOW_MS);
        const entry = {
            ts,
            date: raw.date || null,
            ...values,
            // seconds on the packet, ms like every other time in the response
            feedStartTime: raw.feedStartTime ? Number(raw.feedStartTime) * 1000 : null,
            feedStopTime: raw.feedStopTime ? Number(raw.feedStopTime) * 1000 : null,
            changes,
            sentBy: userName,
            routineRpcAt: routineRpc?.ts ?? null,
            receivedAt: fetched?.ts ?? null,
            socketOnline: isOnlineAt(device.socket, ts),
            status: RPC_STATUS.UNKNOWN,
            detail: '',
        };
        if (fetched) {
            entry.status = RPC_STATUS.RECEIVED;
            entry.detail = `hydrophone routine fetched after ${Math.max(0, Math.round((fetched.ts - ts) / 1000))}s`
                + (entry.socketOnline ? '' : SOCKET_OFFLINE_FETCH_NOTE);
        } else if (routineRpc?.status === RPC_STATUS.OFFLINE) {
            entry.status = RPC_STATUS.OFFLINE;
            entry.detail = 'updateRoutine was sent while the device was offline';
        } else {
            entry.status = RPC_STATUS.NOT_RECEIVED;
            entry.detail = routineRpc
                ? `no hydrophone routine fetch within ${ACK_WINDOW_MS / 60000} min of updateRoutine`
                : `no updateRoutine RPC logged and no hydrophone routine fetch within ${ACK_WINDOW_MS / 60000} min`;
        }
        return entry;
    });
};

const mostCommon = (counts) => [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

// Final per-device shape sent to the page
const finalizeDevice = (device, dayStart, dayEnd) => {
    const p = device.packets;
    const gaps = [...p.gaps];
    if (p.first === null) gaps.push({ from: dayStart, to: dayEnd });
    else {
        if (p.first - dayStart > PACKET_GAP_MS) gaps.unshift({ from: dayStart, to: p.first });
        if (dayEnd - p.last > PACKET_GAP_MS) gaps.push({ from: p.last, to: dayEnd });
    }

    const networkRuns = device.networkRuns.map(run => ({
        routerMac: run.routerMac,
        wifiSsid: run.wifiSsid,
        from: run.from,
        to: run.to,
        packets: run.packets,
        defaultBssid: run.defaultBssid,
        onDefault: run.withDefault ? run.onDefault === run.withDefault : null,
        rssiAvg: run.rssiCount ? round1(run.rssiSum / run.rssiCount) : null,
        rssiMin: run.rssiMin,
        rssiMax: run.rssiMax,
        apSwitchRsn: run.apSwitchRsn,
        afterGap: run.afterGap,
    }));
    const switches = networkRuns.slice(1).filter(run => !run.afterGap).length;
    const routerMacPackets = new Map();
    for (const run of networkRuns) routerMacPackets.set(run.routerMac, (routerMacPackets.get(run.routerMac) || 0) + run.packets);
    const defaultCounts = new Map();
    for (const run of device.defaultBssidRuns) defaultCounts.set(run.bssid, (defaultCounts.get(run.bssid) || 0) + run.packets);
    const withDefault = device.networkRuns.reduce((sum, run) => sum + run.withDefault, 0);
    const onDefault = device.networkRuns.reduce((sum, run) => sum + run.onDefault, 0);
    const configuredBssid = device.configuredBssids[device.configuredBssids.length - 1]?.bssid || null;

    const rpcCounts = { total: 0, received: 0, not_received: 0, offline: 0, unknown: 0 };
    for (const rpc of device.rpcs) {
        rpcCounts.total++;
        rpcCounts[rpc.status]++;
    }
    const hydrophoneCounts = { total: 0, received: 0, not_received: 0, offline: 0, unknown: 0 };
    for (const update of device.hydrophoneUpdates) {
        hydrophoneCounts.total++;
        hydrophoneCounts[update.status]++;
    }

    return {
        deviceId: device.deviceId,
        sectorName: device.sectorName,
        pondId: device.pondId,
        pondName: device.pondName,
        zoneName: device.zoneName,
        feederLocationId: device.feederLocationId,
        locationName: device.locationName,
        inactive: device.inactive,
        inNeo4j: device.inNeo4j,
        packetLocationIds: [...device.packetLocationIds],
        packets: { count: p.count, first: p.first, last: p.last, gaps, reboots: p.reboots },
        versions: {
            fwRuns: device.fwRuns,
            fwVersions: [...new Set(device.fwRuns.map(run => run.fwVersion))],
            fdcVersions: [...device.fdcVersions.values()],
            changed: device.fwRuns.length > 1,
        },
        network: {
            runs: networkRuns,
            routerMacs: [...routerMacPackets.entries()].sort((a, b) => b[1] - a[1]).map(([routerMac, packets]) => ({ routerMac, packets })),
            defaultBssid: mostCommon(defaultCounts),
            defaultBssids: device.defaultBssidRuns,
            configuredBssid,
            configuredBssids: device.configuredBssids,
            ssids: [...device.ssids],
            switches,
            onDefaultPercent: withDefault ? Math.round((onDefault / withDefault) * 100) : null,
        },
        socket: device.socket,
        rpcs: device.rpcs,
        rpcCounts,
        hydrophoneUpdates: device.hydrophoneUpdates,
        hydrophoneCounts,
        fetches: device.fetches,
        fetchPayloads: device.fetchPayloads,
        wifiUpdates: device.wifiUpdates,
    };
};

const buildFarmTimeline = async ({ farmId, pondId, date }, onProgress = () => {}) => {
    const startedAt = Date.now();
    onProgress(1, 'Loading farm and feeders', 4);
    const farm = await getFarmFromNeo4j(farmId);
    if (!farm) throw new Error(`Farm ${farmId} not found`);
    const timezone = farm.timezone && DateTime.local().setZone(farm.timezone).isValid ? farm.timezone : DEFAULT_TIMEZONE;
    const dayStartDt = DateTime.fromISO(date, { zone: timezone }).startOf('day').plus({ minutes: farm.resetMinutes });
    const dayStart = dayStartDt.toMillis();
    const dayEnd = dayStartDt.plus({ days: 1 }).toMillis();
    if (dayStart > Date.now()) throw new Error(`The farm day ${date} has not started yet`);
    const windowEnd = Math.min(dayEnd, Date.now());
    const from = new Date(dayStart);
    const to = new Date(dayEnd);

    const allLocations = await getFarmFeederLocationsFromNeo4j(farmId);
    const ponds = [...new Map(allLocations.map(l => [l.pondId, { pondId: l.pondId, pondName: l.pondName, sectorName: l.sectorName }])).values()]
        .sort((a, b) => naturalCompare(a.sectorName, b.sectorName) || naturalCompare(a.pondName, b.pondName));
    const locations = pondId ? allLocations.filter(location => location.pondId === pondId) : allLocations;
    if (pondId && locations.length === 0) throw new Error(`Pond ${pondId} has no feeder locations on farm ${farmId}`);
    const locationById = new Map(allLocations.map(location => [location.feederLocationId, location]));
    const devices = new Map();
    for (const location of locations) {
        if (!location.deviceId || devices.has(location.deviceId)) continue;
        const device = emptyDevice(location.deviceId, location);
        device.inNeo4j = true;
        devices.set(location.deviceId, device);
    }

    onProgress(4, 'Counting packets', 6);
    const totalPackets = await countFarmFeederPacketsFromELK(farmId, pondId, from, to);
    let scanned = 0;
    const packetPercent = () => (totalPackets ? Math.round(6 + (49 * Math.min(scanned, totalPackets)) / totalPackets) : 55);
    onProgress(6, `Reading packets: 0 of ${totalPackets.toLocaleString('en-US')}`, packetPercent());
    await scanFarmFeederPacketsFromELK(farmId, pondId, from, to, async (packets) => {
        for (const packet of packets) {
            const deviceId = packet.deviceId ? String(packet.deviceId).toUpperCase() : null;
            if (!deviceId) continue;
            let device = devices.get(deviceId);
            if (!device) {
                device = emptyDevice(deviceId, locationById.get(packet.feederLocationId));
                devices.set(deviceId, device);
            }
            foldPacket(device, packet);
        }
        scanned += packets.length;
        onProgress(packetPercent(), `Reading packets: ${scanned.toLocaleString('en-US')} of ${totalPackets.toLocaleString('en-US')}`, Math.min(55, packetPercent() + 5));
    });

    const deviceIds = [...devices.keys()];
    onProgress(56, `Reading socket events of ${deviceIds.length} devices`, 66);
    const [socketEvents, lastBefore] = await Promise.all([
        getSocketEventsFromELK(deviceIds, from, to),
        getLastSocketEventBeforeFromELK(deviceIds, from),
    ]);
    const socketByDevice = new Map();
    for (const event of socketEvents) {
        const id = String(event.deviceId).toUpperCase();
        if (!socketByDevice.has(id)) socketByDevice.set(id, []);
        socketByDevice.get(id).push(event);
    }
    for (const [deviceId, device] of devices) {
        device.socket = buildSocketTimeline(socketByDevice.get(deviceId) || [], lastBefore.get(deviceId), dayStart, windowEnd);
    }

    onProgress(66, 'Reading RPCs and config / routine fetches', 74);
    // a little past the day so an RPC sent just before midnight can still find its fetch
    const logs = await getDeviceRpcLogsFromELK(deviceIds, LOG_ACTIONS, from, new Date(dayEnd + ACK_WINDOW_MS));
    const logsByDevice = new Map();
    for (const log of logs) {
        const id = String(log.deviceId).toUpperCase();
        if (!logsByDevice.has(id)) logsByDevice.set(id, []);
        logsByDevice.get(id).push(log);
    }

    const eventIds = [...new Set(logs
        .filter(log => log.action === 'RPC' && Date.parse(log['@timestamp']) < dayEnd && !EXPECTED_FETCHES[log.rawPacket?.method])
        .map(log => rpcEventIdOf(log.rawPacket))
        .filter(id => id !== null))];
    onProgress(74, `Checking device replies of ${eventIds.length} RPCs`, 96);
    const { replies, lookup } = await lookupRpcReplies(eventIds);

    onProgress(97, 'Building timelines', 100);
    const result = [];
    for (const [deviceId, device] of devices) {
        const timeline = buildRpcTimeline(device, logsByDevice.get(deviceId) || [], replies, lookup);
        // the fetch window spills past midnight; only the day's own entries are shown
        device.rpcs = timeline.rpcs.filter(rpc => rpc.ts < dayEnd);
        device.fetches = timeline.fetches.filter(f => f.ts < dayEnd);
        device.fetchPayloads = timeline.fetchPayloads;
        device.wifiUpdates = timeline.wifiUpdates.filter(w => w.ts < dayEnd);
        device.configuredBssids = timeline.configuredBssids.filter(c => c.ts < dayEnd);
        device.hydrophoneUpdates = timeline.hydrophoneUpdates.filter(h => h.ts < dayEnd);
        result.push(finalizeDevice(device, dayStart, windowEnd));
    }
    result.sort((a, b) => naturalCompare(a.sectorName, b.sectorName) || naturalCompare(a.pondName, b.pondName)
        || naturalCompare(a.zoneName, b.zoneName) || naturalCompare(a.locationName, b.locationName) || naturalCompare(a.deviceId, b.deviceId));

    logger.info(`feeder-device-timeline ${farmId}${pondId ? `/${pondId}` : ''} ${date}: ${result.length} devices, ${totalPackets} packets, ${socketEvents.length} socket events, ${logs.length} logs, ${eventIds.length} reply lookups (${Date.now() - startedAt}ms)`);
    return {
        farm: { farmId, name: farm.name, timezone, resetMinutes: farm.resetMinutes },
        pondId: pondId || null,
        ponds,
        date,
        window: { from: dayStart, to: dayEnd, dataUntil: windowEnd },
        generatedAt: Date.now(),
        totals: { packets: totalPackets, socketEvents: socketEvents.length, logs: logs.length },
        replyLookup: lookup,
        thresholds: { packetGapMinutes: PACKET_GAP_MS / 60000, ackWindowMinutes: ACK_WINDOW_MS / 60000 },
        notes: REPORT_NOTES,
        devices: result,
    };
};

const getFeederDeviceTimelineFarms = async (req, res) => {
    try {
        const farms = (await getFeederFarmsFromNeo4j()).sort((a, b) => naturalCompare(a.name, b.name));
        res.status(200).json({ status: 'success', count: farms.length, farms });
    } catch (error) {
        logger.error(`getFeederDeviceTimelineFarms failed: ${error.message}`);
        res.status(500).json({ status: 'error', error: error.message });
    }
};

const getFeederDeviceTimelinePonds = async (req, res) => {
    const { farmId } = req.query;
    if (!farmId) return res.status(400).json({ status: 'error', error: 'farmId is required' });
    try {
        const locations = await getFarmFeederLocationsFromNeo4j(String(farmId));
        const ponds = new Map();
        for (const location of locations) {
            const pond = ponds.get(location.pondId) || { pondId: location.pondId, pondName: location.pondName, sectorName: location.sectorName, feeders: 0 };
            if (location.deviceId) pond.feeders++;
            ponds.set(location.pondId, pond);
        }
        const list = [...ponds.values()].sort((a, b) => naturalCompare(a.sectorName, b.sectorName) || naturalCompare(a.pondName, b.pondName));
        res.status(200).json({ status: 'success', count: list.length, ponds: list });
    } catch (error) {
        logger.error(`getFeederDeviceTimelinePonds ${farmId} failed: ${error.message}`);
        res.status(500).json({ status: 'error', error: error.message });
    }
};

const getFeederDeviceTimeline = async (req, res) => {
    const { farmId, date } = req.query;
    if (!farmId) return res.status(400).json({ status: 'error', error: 'farmId is required' });
    if (!ISO_DATE.test(date || '') || !DateTime.fromISO(date).isValid) {
        return res.status(400).json({ status: 'error', error: 'date (YYYY-MM-DD) is required' });
    }
    const params = { farmId: String(farmId), pondId: req.query.pondId ? String(req.query.pondId) : null, date };

    if (req.query.stream === '1' || req.query.stream === 'true') {
        res.set({ 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
        res.flushHeaders();
        const send = (line) => res.write(`${JSON.stringify(line)}\n`);
        try {
            const report = await buildFarmTimeline(params, (percent, step, until) => send({ type: 'progress', percent, step, until }));
            send({ type: 'result', data: report });
        } catch (error) {
            logger.error(`getFeederDeviceTimeline ${farmId} ${date} failed: ${error.stack || error.message}`);
            send({ type: 'error', error: error.message });
        }
        return res.end();
    }
    try {
        res.status(200).json(await buildFarmTimeline(params));
    } catch (error) {
        logger.error(`getFeederDeviceTimeline ${farmId} ${date} failed: ${error.stack || error.message}`);
        res.status(500).json({ status: 'error', error: error.message });
    }
};

feederDeviceTimelineRouter.get('/feeder-device-timeline/farms', getFeederDeviceTimelineFarms);
feederDeviceTimelineRouter.get('/feeder-device-timeline/ponds', getFeederDeviceTimelinePonds);
feederDeviceTimelineRouter.get('/feeder-device-timeline', getFeederDeviceTimeline);
