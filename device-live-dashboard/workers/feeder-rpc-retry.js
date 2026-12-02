import 'dotenv/config'
import fetch from 'node-fetch';
import { getDataFromELK } from '../interfaces/elk.js';
import { sendDeviceLog } from '../interfaces/device-log-consumer.js';
import { FEEDER_LOG_ACTION_TYPE } from '../enum.js';

// Retries feeder RPCs the device never acted on, using the iot-device-logs written by sendDeviceLog.
//   RPC_UPDATE_CONFIGURATION -> expect GET_CONFIGURATION from the same device
//   RPC_UPDATE_ROUTINE       -> expect GET_SCHEDULE_ROUTINE | GET_CHECKTRAY_ROUTINE | GET_HYDROPHONE_ROUTINE
// If the expected fetch is not logged within ACK_WINDOW_MS, the same RPC method is re-sent and logged
// again with rawPacket.retryAttempt, so the retry itself gets watched on the next ticks (up to MAX_RETRIES).
// RPCs whose logged bulk-RPC response says status 'offline' are not retried.

const INDEX = 'iot-device-logs';
const POLL_INTERVAL_MS = 30 * 1000;
const ACK_WINDOW_MS = 60 * 1000;
const LOOKBACK_MS = 5 * 60 * 1000;
// sendDeviceLog stamps @timestamp after a DB lookup, so the device's fetch can land a few seconds before the RPC log
const CLOCK_TOLERANCE_MS = 10 * 1000;
const MAX_RETRIES = 3;

const EXPECTED_ACK_ACTIONS = {
    [FEEDER_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION]: [FEEDER_LOG_ACTION_TYPE.GET_CONFIGURATION],
    [FEEDER_LOG_ACTION_TYPE.RPC_UPDATE_ROUTINE]: [
        FEEDER_LOG_ACTION_TYPE.GET_SCHEDULE_ROUTINE,
        FEEDER_LOG_ACTION_TYPE.GET_CHECKTRAY_ROUTINE,
        FEEDER_LOG_ACTION_TYPE.GET_HYDROPHONE_ROUTINE
    ]
};
const RPC_ACTIONS = Object.keys(EXPECTED_ACK_ACTIONS);
const ACK_ACTIONS = [...new Set(Object.values(EXPECTED_ACK_ACTIONS).flat())];

// ELK _id -> @timestamp ms of RPC logs already evaluated by this process
const processed = new Map();

const getRpcLogs = async (from, to) => {
    const result = await getDataFromELK(INDEX, JSON.stringify({
        size: 10000,
        sort: [{ '@timestamp': { order: 'asc' } }],
        _source: ['deviceId', 'action', 'rawPacket', '@timestamp'],
        query: {
            bool: {
                filter: [
                    { range: { '@timestamp': { gte: new Date(from).toISOString(), lte: new Date(to).toISOString() } } },
                    { term: { deviceType: 'Feeder' } },
                    { terms: { action: RPC_ACTIONS } }
                ]
            }
        }
    }));
    if (result?.error) throw new Error(JSON.stringify(result.error));
    return (result?.hits?.hits || []).map(h => ({ id: h._id, ...h._source, ts: new Date(h._source['@timestamp']).getTime() }));
};

// deviceId -> action -> latest @timestamp ms of the device's config/routine fetches
const getLatestAckLogs = async (deviceIds, from) => {
    const result = await getDataFromELK(INDEX, JSON.stringify({
        size: 0,
        query: {
            bool: {
                filter: [
                    { range: { '@timestamp': { gte: new Date(from).toISOString() } } },
                    { term: { deviceType: 'Feeder' } },
                    { terms: { action: ACK_ACTIONS } },
                    { terms: { deviceId: deviceIds } }
                ]
            }
        },
        aggs: {
            devices: {
                terms: { field: 'deviceId', size: deviceIds.length },
                aggs: {
                    actions: {
                        terms: { field: 'action', size: ACK_ACTIONS.length },
                        aggs: { latest: { max: { field: '@timestamp' } } }
                    }
                }
            }
        }
    }));
    if (result?.error) throw new Error(JSON.stringify(result.error));
    const latest = new Map();
    for (const device of result?.aggregations?.devices?.buckets || []) {
        const byAction = new Map();
        for (const action of device.actions.buckets) byAction.set(action.key, action.latest.value);
        latest.set(device.key, byAction);
    }
    return latest;
};

const resendRpc = async (retries) => {
    const remoteRpcCallBody = retries.map(({ rpc }) => ({
        deviceId: rpc.deviceId.toUpperCase(),
        user: "server",
        method: rpc.rawPacket?.method || 'updateConfig',
        params: { ...(rpc.rawPacket?.params || {}), version: Date.now() }
    }));

    const bulkRpcResponse = await fetch('http://localhost:5000/api/callBulkRpc', {
        method: 'post',
        body: JSON.stringify(remoteRpcCallBody),
        headers: { 'Content-Type': 'application/json' }
    });
    const bulkRpcResponseBody = await bulkRpcResponse.json();
    const responseByDeviceId = new Map((bulkRpcResponseBody?.data || []).map(r => [r.deviceId?.toUpperCase(), r]));

    for (let i = 0; i < retries.length; i++) {
        const { rpc, retryAttempt } = retries[i];
        const response = responseByDeviceId.get(remoteRpcCallBody[i].deviceId);
        await sendDeviceLog(rpc.deviceId, 'Feeder', rpc.action,
            { ...remoteRpcCallBody[i], response, retryAttempt, retryOf: rpc.id }, null, "server");
    }
};

const retryUnacknowledgedRpcs = async () => {
    try {
        const now = Date.now();
        const from = now - LOOKBACK_MS;

        for (const [id, ts] of processed) {
            if (ts < from) processed.delete(id);
        }

        const rpcLogs = await getRpcLogs(from, now);
        if (rpcLogs.length === 0) return;

        // Latest RPC per device+action; an older one is superseded by any newer RPC (including our own retry)
        const latestRpc = new Map();
        for (const rpc of rpcLogs) latestRpc.set(`${rpc.deviceId}|${rpc.action}`, rpc.id);

        const due = rpcLogs.filter(rpc => rpc.deviceId && rpc.ts <= now - ACK_WINDOW_MS && !processed.has(rpc.id));
        if (due.length === 0) return;

        const latestAcks = await getLatestAckLogs([...new Set(due.map(rpc => rpc.deviceId))], from - CLOCK_TOLERANCE_MS);

        const retries = [];
        for (const rpc of due) {
            processed.set(rpc.id, rpc.ts);
            if (latestRpc.get(`${rpc.deviceId}|${rpc.action}`) !== rpc.id) continue;
            // IoT server reported the device offline when the RPC was sent; it pulls config/routine itself on reconnect
            if (rpc.rawPacket?.response?.status === 'offline') continue;

            const deviceAcks = latestAcks.get(rpc.deviceId);
            const acknowledged = EXPECTED_ACK_ACTIONS[rpc.action].some(action => deviceAcks?.get(action) >= rpc.ts - CLOCK_TOLERANCE_MS);
            if (acknowledged) continue;

            const retryAttempt = (rpc.rawPacket?.retryAttempt || 0) + 1;
            if (retryAttempt > MAX_RETRIES) {
                console.log(`[feeder-rpc-retry] ${rpc.deviceId} ${rpc.action} not acknowledged after ${MAX_RETRIES} retries, giving up`);
                continue;
            }
            retries.push({ rpc, retryAttempt });
        }

        if (retries.length > 0) {
            try {
                await resendRpc(retries);
                console.log(`[feeder-rpc-retry] Re-sent ${retries.length} RPCs: ${retries.map(({ rpc, retryAttempt }) => `${rpc.deviceId}/${rpc.action}#${retryAttempt}`).join(', ')}`);
            } catch (error) {
                // leave them unprocessed so the next tick tries again
                for (const { rpc } of retries) processed.delete(rpc.id);
                throw error;
            }
        }
    } catch (error) {
        console.log('[feeder-rpc-retry]', error.message);
    }
};

let running = false;
const tick = async () => {
    if (running) return;
    running = true;
    try {
        await retryUnacknowledgedRpcs();
    } finally {
        running = false;
    }
};
tick();
setInterval(tick, POLL_INTERVAL_MS);
