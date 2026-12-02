import fetch from 'node-fetch';
import { logger } from '../logger.js';
import { driver } from './neo4j_context.js';
import { pool } from './db_context.js';
import { getDataFromELK } from '../elk.js';

const ELK_HOST = process.env.ELK_HOST;
const ELK_BASIC_AUTH = 'Basic ' + Buffer.from(process.env.ELK_USER + ":" + process.env.ELK_PASS).toString('base64');
const FEEDER_INDEX = 'iot-feeder';
const SOCKET_EVENTS_INDEX = 'iot-socket-events';
const DEVICE_LOGS_INDEX = 'iot-device-logs';
const SCAN_PAGE_SIZE = 10000;
const DEVICE_ID_CHUNK = 500;
const MAC_RE = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/i;

const PACKET_SOURCE = [
    'deviceId', 'feederLocationId', 'pondId', 'epoch', 'frameType', 'frameInfo', 'isReboot',
    'routerMac', 'defaultBSSID', 'apSwitchRsn', 'rssi', 'wifiSsid', 'fwVersion', 'fdcFwVersion'
];
const SOCKET_EVENTS = ['connect', 'disconnect', 'duplicate_device'];
const SOCKET_SOURCE = ['deviceId', 'event', 'reason', 'epoch', '@timestamp', 'durationSeconds', 'socketId', 'transport'];
const LOG_SOURCE = [
    'deviceId', 'action', '@timestamp', 'userName',
    'rawPacket.method', 'rawPacket.user', 'rawPacket.params', 'rawPacket.response', 'rawPacket.retryAttempt',
    'rawPacket.retryOf', 'rawPacket.version', 'rawPacket.config', 'rawPacket.scheduleId',
    'rawPacket.routine', 'rawPacket.slots', 'rawPacket.feedType', 'rawPacket.isSchAct', 'rawPacket.maxDayFeed',
    'rawPacket.wifiSsid', 'rawPacket.wifiCredMode', 'rawPacket.source',
    'rawPacket.date', 'rawPacket.esf', 'rawPacket.fi', 'rawPacket.fr', 'rawPacket.feedStartTime', 'rawPacket.feedStopTime',
    'rawPacket.episodeTime', 'rawPacket.breakTime'
];

const packetFilter = (farmId, pondId, from, to) => [
    { term: { farmId } },
    ...(pondId ? [{ term: { pondId } }] : []),
    { range: { '@timestamp': { gte: from.toISOString(), lt: to.toISOString() } } }
];

const chunk = (items, size) => {
    const out = [];
    for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
};

const searchELK = async (index, body) => {
    const result = await getDataFromELK(index, JSON.stringify(body));
    if (result?.error) throw new Error(`ELK ${index}: ${JSON.stringify(result.error).slice(0, 500)}`);
    if (result?._shards?.failed > 0 || result?.timed_out) throw new Error(`Incomplete ELK response from ${index}`);
    return result;
};

const elkRequest = async (path, method, body) => {
    const res = await fetch(`${ELK_HOST}/${path}`, {
        method,
        body: body ? JSON.stringify(body) : undefined,
        headers: { "Content-Type": "application/json", 'Authorization': ELK_BASIC_AUTH },
    });
    const json = await res.json();
    if (!res.ok || json?.error) throw new Error(`ELK ${path} ${res.status}: ${JSON.stringify(json?.error || json).slice(0, 500)}`);
    return json;
};

// Farms on this server that hold at least one feeder, with their timezone
export const getFeederFarmsFromNeo4j = async () => {
    const session = driver.session();
    try {
        const result = await session.run(
            `MATCH (frm:Farm)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(:Pond)-[:POND_CONTAINS|ZONE_CONTAINS*1..2]->(:FeederLocation)-[:HAS]->(f:Feeder)
             WHERE coalesce(frm.status, '') <> 'INACTIVE'
             RETURN frm.id AS farmId, frm.name AS name, frm.timezone AS timezone, frm.resetTime AS resetTime, count(DISTINCT f) AS feeders`
        );
        return result.records.map(record => ({
            farmId: record.get('farmId'),
            name: (record.get('name') || record.get('farmId')).trim(),
            timezone: record.get('timezone') || null,
            resetMinutes: Number(record.get('resetTime')) || 0, // unset means the day starts at midnight
            feeders: Number(record.get('feeders')),
        }));
    } catch (error) {
        logger.error(`getFeederFarmsFromNeo4j: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

export const getFarmFromNeo4j = async (farmId) => {
    const session = driver.session();
    try {
        const result = await session.run(
            `MATCH (frm:Farm {id: $farmId}) RETURN frm.id AS farmId, frm.name AS name, frm.timezone AS timezone, frm.resetTime AS resetTime`,
            { farmId }
        );
        const record = result.records[0];
        return record ? {
            farmId: record.get('farmId'),
            name: (record.get('name') || farmId).trim(),
            timezone: record.get('timezone') || null,
            resetMinutes: Number(record.get('resetTime')) || 0, // unset means the day starts at midnight
        } : null;
    } catch (error) {
        logger.error(`getFarmFromNeo4j: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

// Every feeder location of the farm (zoned and zone-less ponds) with its current device
export const getFarmFeederLocationsFromNeo4j = async (farmId) => {
    const session = driver.session();
    try {
        const result = await session.run(
            `MATCH (:Farm {id: $farmId})-[:FARM_CONTAINS]->(s:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
             OPTIONAL MATCH (p)-[:POND_CONTAINS]->(z:Zone)-[:ZONE_CONTAINS]->(fl1:FeederLocation)
             OPTIONAL MATCH (p)-[:POND_CONTAINS]->(fl2:FeederLocation)
             WITH s, p, collect(DISTINCT {fl: fl1, z: z}) + collect(DISTINCT {fl: fl2, z: null}) AS items
             UNWIND items AS item
             WITH s, p, item.fl AS fl, item.z AS z
             WHERE fl IS NOT NULL
             OPTIONAL MATCH (fl)-[:HAS]->(f:Feeder)
             RETURN s.id AS sectorId, s.name AS sectorName, p.id AS pondId, p.name AS pondName,
                    z.id AS zoneId, z.name AS zoneName, fl.id AS feederLocationId, fl.name AS locationName,
                    coalesce(fl.status, '') AS locationStatus, f.deviceId AS deviceId`,
            { farmId }
        );
        return result.records.map(record => {
            const deviceId = record.get('deviceId');
            return {
                sectorId: record.get('sectorId'),
                sectorName: (record.get('sectorName') || '').trim(),
                pondId: record.get('pondId'),
                pondName: (record.get('pondName') || '').trim(),
                zoneId: record.get('zoneId'),
                zoneName: (record.get('zoneName') || '').trim(),
                feederLocationId: record.get('feederLocationId'),
                locationName: (record.get('locationName') || '').trim(),
                inactive: /inactive/i.test(record.get('locationStatus')),
                deviceId: deviceId && MAC_RE.test(deviceId) ? deviceId.toUpperCase() : null,
            };
        });
    } catch (error) {
        logger.error(`getFarmFeederLocationsFromNeo4j: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

// Number of the farm's (or one pond's) feeder packets in [from, to), so a scan can report progress
export const countFarmFeederPacketsFromELK = async (farmId, pondId, from, to) => {
    try {
        const result = await elkRequest(`${FEEDER_INDEX}/_count`, 'POST', {
            query: { bool: { filter: packetFilter(farmId, pondId, from, to) } }
        });
        return result.count || 0;
    } catch (error) {
        logger.error(`countFarmFeederPacketsFromELK: ${error.message}`);
        throw error;
    }
};

// PIT scan of the farm's (or one pond's) feeder packets in [from, to), ordered by device then time.
// onPage(packets) is awaited for every page so callers can fold packets without holding them all.
export const scanFarmFeederPacketsFromELK = async (farmId, pondId, from, to, onPage) => {
    let pitId = null;
    try {
        pitId = (await elkRequest(`${FEEDER_INDEX}/_pit?keep_alive=2m`, 'POST')).id;
        let searchAfter;
        for (;;) {
            const result = await elkRequest('_search', 'POST', {
                size: SCAN_PAGE_SIZE,
                pit: { id: pitId, keep_alive: '2m' },
                _source: PACKET_SOURCE,
                query: { bool: { filter: packetFilter(farmId, pondId, from, to) } },
                sort: [{ deviceId: 'asc' }, { epoch: 'asc' }, { _shard_doc: 'asc' }],
                ...(searchAfter && { search_after: searchAfter }),
                track_total_hits: false,
            });
            pitId = result.pit_id || pitId;
            const hits = result.hits?.hits || [];
            if (hits.length === 0) break;
            await onPage(hits.map(hit => hit._source));
            if (hits.length < SCAN_PAGE_SIZE) break;
            searchAfter = hits[hits.length - 1].sort;
        }
    } catch (error) {
        logger.error(`scanFarmFeederPacketsFromELK: ${error.message}`);
        throw error;
    } finally {
        if (pitId) await elkRequest('_pit', 'DELETE', { id: pitId }).catch(() => {});
    }
};

// connect / disconnect / duplicate_device events of the devices in [from, to), oldest first
export const getSocketEventsFromELK = async (deviceIds, from, to) => {
    try {
        const events = [];
        for (const ids of chunk(deviceIds, DEVICE_ID_CHUNK)) {
            let searchAfter;
            for (;;) {
                const result = await searchELK(SOCKET_EVENTS_INDEX, {
                    size: SCAN_PAGE_SIZE,
                    _source: SOCKET_SOURCE,
                    query: {
                        bool: {
                            filter: [
                                { terms: { deviceId: ids } },
                                { terms: { event: SOCKET_EVENTS } },
                                { range: { '@timestamp': { gte: from.toISOString(), lt: to.toISOString() } } }
                            ]
                        }
                    },
                    sort: [{ '@timestamp': 'asc' }, { socketId: 'asc' }, { event: 'asc' }],
                    ...(searchAfter && { search_after: searchAfter }),
                });
                const hits = result.hits?.hits || [];
                for (const hit of hits) events.push(hit._source);
                if (hits.length < SCAN_PAGE_SIZE) break;
                searchAfter = hits[hits.length - 1].sort;
            }
        }
        return events;
    } catch (error) {
        logger.error(`getSocketEventsFromELK: ${error.message}`);
        throw error;
    }
};

// Each device's last connect/disconnect before `before` (within lookbackDays), to know whether it
// was connected when the day started
export const getLastSocketEventBeforeFromELK = async (deviceIds, before, lookbackDays = 7) => {
    try {
        const lastByDevice = new Map();
        const since = new Date(before.getTime() - lookbackDays * 86400000);
        for (const ids of chunk(deviceIds, DEVICE_ID_CHUNK)) {
            const result = await searchELK(SOCKET_EVENTS_INDEX, {
                size: 0,
                query: {
                    bool: {
                        filter: [
                            { terms: { deviceId: ids } },
                            { terms: { event: ['connect', 'disconnect'] } },
                            { range: { '@timestamp': { gte: since.toISOString(), lt: before.toISOString() } } }
                        ]
                    }
                },
                aggs: {
                    devices: {
                        terms: { field: 'deviceId', size: ids.length },
                        aggs: { last: { top_hits: { size: 1, sort: [{ '@timestamp': 'desc' }], _source: SOCKET_SOURCE } } }
                    }
                }
            });
            for (const bucket of result.aggregations?.devices?.buckets || []) {
                const hit = bucket.last.hits.hits[0];
                if (hit) lastByDevice.set(bucket.key, hit._source);
            }
        }
        return lastByDevice;
    } catch (error) {
        logger.error(`getLastSocketEventBeforeFromELK: ${error.message}`);
        throw error;
    }
};

// RPC events the IoT server stored for these ids (dc.deviceEvent); response holds the device's reply, null when it never replied
export const getDeviceEventsByIdsFromDB = async (eventIds) => {
    try {
        if (eventIds.length === 0) return [];
        const data = await pool.query(
            `SELECT id, deviceid, response, createdat FROM dc.deviceEvent WHERE id = ANY($1::int[])`,
            [eventIds]
        );
        return data.rows;
    } catch (error) {
        logger.error(`getDeviceEventsByIdsFromDB: ${error.message}`);
        throw error;
    }
};

// RPCs sent to the devices and the config / routine fetches they made in [from, to), oldest first
export const getDeviceRpcLogsFromELK = async (deviceIds, actions, from, to) => {
    try {
        const logs = [];
        for (const ids of chunk(deviceIds, DEVICE_ID_CHUNK)) {
            let searchAfter;
            for (;;) {
                const result = await searchELK(DEVICE_LOGS_INDEX, {
                    size: SCAN_PAGE_SIZE,
                    _source: LOG_SOURCE,
                    query: {
                        bool: {
                            filter: [
                                { terms: { deviceId: ids } },
                                { terms: { action: actions } },
                                { range: { '@timestamp': { gte: from.toISOString(), lt: to.toISOString() } } }
                            ]
                        }
                    },
                    sort: [{ '@timestamp': 'asc' }, { deviceId: 'asc' }, { action: 'asc' }],
                    ...(searchAfter && { search_after: searchAfter }),
                });
                const hits = result.hits?.hits || [];
                for (const hit of hits) logs.push({ id: hit._id, ...hit._source });
                if (hits.length < SCAN_PAGE_SIZE) break;
                searchAfter = hits[hits.length - 1].sort;
            }
        }
        return logs;
    } catch (error) {
        logger.error(`getDeviceRpcLogsFromELK: ${error.message}`);
        throw error;
    }
};
