// GET /api/stats/active-farms
//
// Active farms across every server (this one + REMOTE_STATS_SERVERS), one row
// per farm with its timezone, location, server, pond acreage, active pond count
// and sensor-wise device counts. Same fan-out shape as api/farm-wise-stats.js:
// this server computes its own slice from Neo4j and HTTP-calls the same endpoint
// on each peer with aggregate=false, which also keeps peers from re-fanning-out.
//
// Definitions:
//   - Active pond = a Pond with a connected Crop {status:'ACTIVE'} whose
//                   markedStatus is null (same rule as
//                   api/hydrophone-coverage-source.js).
//   - Active farm = Farm.status 'ACTIVE', or no status at all and >= 1 active
//                   pond. 'INACTIVE' is always dropped. Status can't be the only
//                   check: it's unset on many farms, e.g. Jazadco Farm, which is
//                   in production.
//   - Acreage     = sum of Pond.acres, not Farm.acres (a separately stored value
//                   that doesn't track the ponds).
//   - Sensors     = devices deployed under the farm with a valid MAC in deviceId,
//                   counted once per MAC per type. Warehouse stock is excluded
//                   because the traversal doesn't follow WAREHOUSE_CONTAINS.
//
// A peer that fails doesn't fail the request, but it is reported under
// `servers[]` so a missing server can't be mistaken for one with no farms.
//
// GET /api/stats/active-farms/crops
//
// Same farms (Farm.status 'ACTIVE') and same fan-out minus Jazadco, but drilled down instead
// of counted: each farm lists all of its ponds. An active pond carries its
// active crop, all of that crop's stockings (oldest first; shifted crops have
// more than one) and its latest netting by createdDateTime, or null if it hasn't
// been netted yet. Any other pond is status 'INACTIVE' with crop null.

import express from 'express';
import fetch from 'node-fetch';
import moment from 'moment-timezone';
import { localStatsDriver as driver, remoteStatsUrls } from '../interfaces/db/stats-pools.js';
import { resolveNettingDate } from '../interfaces/db/weekly-tcf.js';
import { logger } from '../interfaces/logger.js';

const { Router } = express;
export const activeFarmsRouter = Router();

const REMOTE_TIMEOUT_MS = 70000;
const MAC_RE = /^([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$|^[0-9a-fA-F]{12}$/;

// Neo4j device label -> key in the response's `sensors` object. Hydrophone nodes
// are the feedmon units (see getFarmsFullTreeFromNeo4j).
const SENSOR_KEY_BY_LABEL = {
    Feeder: 'feeder',
    Hydrophone: 'feedmon',
    DO: 'do',
    Starter: 'starter',
    // Aerator: 'aerator',
    // AquaBot: 'aquaBot',
    // AquaBot2: 'aquaBot2',
    // WaterPump: 'waterPump',
    // WaterFlow: 'waterFlow',
    // WaterLevelMon: 'waterLevelMon',
    // WaterLevelSensor: 'waterLevelSensor',
    // PumpMonD: 'pumpMonD',
    // Powermon: 'powermon',
    // APFC: 'apfc',
    // DAS: 'das',
    // Carrier: 'carrier',
};

// Devices sit at varying depths (zone, pond, panel board, pumping station, ...),
// hence the variable-length walk over containment rels rather than fixed paths.
const DEVICE_PATH_RELS = [
    'FARM_CONTAINS', 'SECTOR_CONTAINS', 'POND_CONTAINS', 'ZONE_CONTAINS',
    'PANELBOARD_CONTAINS', 'COMMONDEVICES_CONTAINS', 'STARTERDEVICES_CONTAINS',
    'AERATORS_CONTAINS', 'FEEDERS_CONTAINS', 'POWERSTATION_CONTAINS',
    'WATERPUMPINGSTATION_CONTAINS', 'WATERPUMPLOCATION_CONTAINS', 'WATERLEVELSTATION_CONTAINS',
    'HAS',
].join('|');

const roundToTwo = (v) => Math.round((Number(v) || 0) * 100) / 100;

const countSensors = (devices) => {
    const macsByKey = new Map(Object.values(SENSOR_KEY_BY_LABEL).map(key => [key, new Set()]));
    for (const { label, deviceId } of devices) {
        const key = SENSOR_KEY_BY_LABEL[label];
        if (key && typeof deviceId === 'string' && MAC_RE.test(deviceId)) {
            macsByKey.get(key).add(deviceId.replace(/:/g, '').toLowerCase());
        }
    }
    return Object.fromEntries([...macsByKey].map(([key, macs]) => [key, macs.size]));
};

// This server's slice. Throws on a Neo4j failure so the handler can report it,
// rather than returning a list indistinguishable from "no active farms".
export const computeActiveFarms = async () => {
    const session = driver.session();
    try {
        const result = await session.run(`
            MATCH (f:Farm)
            WHERE toUpper(coalesce(f.status, '')) = 'ACTIVE'
            OPTIONAL MATCH (f)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
            OPTIONAL MATCH (p)<-[:HAS]-(c:Crop {status: 'ACTIVE'})<-[:CROPS_CONTAINS]-(:Crops)
            WHERE c.markedStatus IS NULL
            WITH f, p, count(c) > 0 AS isActive
            WITH f,
                 count(p) AS totalPonds,
                 sum(CASE WHEN isActive THEN 1 ELSE 0 END) AS activePonds,
                 sum(coalesce(p.acres, 0)) AS acreage,
                 sum(CASE WHEN isActive THEN coalesce(p.acres, 0) ELSE 0 END) AS activeAcreage
            WHERE toUpper(coalesce(f.status, '')) = 'ACTIVE' OR activePonds > 0
            OPTIONAL MATCH (f)-[:${DEVICE_PATH_RELS}*1..7]->(d)
            WHERE d.deviceId IS NOT NULL
            WITH f, totalPonds, activePonds, acreage, activeAcreage,
                 collect(DISTINCT CASE WHEN d IS NOT NULL THEN { label: labels(d)[0], deviceId: d.deviceId } END) AS devices
            RETURN f.id AS farmId, f.name AS name, f.timezone AS timezone, f.location AS location,
                   totalPonds, activePonds, acreage, activeAcreage, devices
            ORDER BY name ASC
        `);

        return result.records.map(r => ({
            farmId: r.get('farmId'),
            name: r.get('name'),
            timezone: r.get('timezone') ?? null,
            location: r.get('location') ?? null,
            serverName: process.env.SERVER_NAME || null,
            acreage: roundToTwo(r.get('acreage')),
            activeAcreage: roundToTwo(r.get('activeAcreage')),
            totalPonds: r.get('totalPonds'),
            activePonds: r.get('activePonds'),
            sensors: countSensors(r.get('devices')),
        }));
    } finally {
        await session.close();
    }
};

const sumFarmKpis = (farms) => {
    const sum = (getValue) => farms.reduce((total, farm) => total + (getValue(farm) || 0), 0);
    return {
        totalFarms: farms.length,
        activePonds: sum(farm => farm.activePonds),
        totalPonds: sum(farm => farm.totalPonds),
        totalAcreage: roundToTwo(sum(farm => farm.acreage)),
        activeAcreage: roundToTwo(sum(farm => farm.activeAcreage)),
        totalDevices: sum(farm => Object.values(farm.sensors || {}).reduce((total, count) => total + count, 0)),
    };
};

// Totals over the given farm rows, so they cover exactly what the list shows.
// byTimezone has one entry per Farm.timezone, with null for farms that have none.
const buildKpis = (farms) => {
    const devicesByType = Object.fromEntries(Object.values(SENSOR_KEY_BY_LABEL).map(key => [key, 0]));
    const farmsByTimezone = new Map();
    for (const farm of farms) {
        for (const [key, count] of Object.entries(farm.sensors || {})) {
            devicesByType[key] = (devicesByType[key] || 0) + count;
        }
        const timezone = farm.timezone ?? null;
        if (!farmsByTimezone.has(timezone)) farmsByTimezone.set(timezone, []);
        farmsByTimezone.get(timezone).push(farm);
    }
    return {
        ...sumFarmKpis(farms),
        devicesByType,
        byTimezone: [...farmsByTimezone]
            .map(([timezone, timezoneFarms]) => ({ timezone, ...sumFarmKpis(timezoneFarms) }))
            .sort((a, b) => b.totalFarms - a.totalFarms || (a.timezone || '').localeCompare(b.timezone || '')),
    };
};

// Stocking and netting times are stored as epoch seconds.
const epochToDate = (epoch, timezone) => {
    const n = Number(epoch);
    return Number.isFinite(n) && n > 0 ? moment.unix(n).tz(timezone || 'UTC').format('YYYY-MM-DD') : null;
};

// This server's slice for /active-farms/crops. One row per active farm and pond
// (pond null for a farm without any), grouped into farms here.
export const computeActiveFarmCrops = async () => {
    const session = driver.session();
    try {
        const result = await session.run(`
            MATCH (f:Farm)
            WHERE toUpper(coalesce(f.status, '')) = 'ACTIVE'
            OPTIONAL MATCH (f)-[:FARM_CONTAINS]->(sec:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
            OPTIONAL MATCH (p)<-[:HAS]-(activeCrop:Crop {status: 'ACTIVE'})<-[:CROPS_CONTAINS]-(:Crops)
            WHERE activeCrop.markedStatus IS NULL
            WITH f, sec, p, activeCrop ORDER BY toString(activeCrop.createdAt) DESC
            WITH f, sec, p, head(collect(activeCrop)) AS c
            OPTIONAL MATCH (c)-[:HAS]->(s:Stocking)
            WITH f, sec, p, c, s ORDER BY s.stockingDate ASC
            WITH f, sec, p, c, collect(s {
                     .id, .name, .stockingDate, .totalTransferredCount, .totalTransferredWeight,
                     .averageAbw, .units, .isDirectStocking, .hectares,
                     .shiftedFromPondId, .shiftedFromCropId
                 }) AS stockings
            OPTIONAL MATCH (c)-[:HAS]->(n:Netting)
            WITH f, sec, p, c, stockings, n ORDER BY n.createdDateTime DESC
            WITH f, sec, p, c, stockings, head(collect(n)) AS n
            RETURN f.id AS farmId, f.name AS farmName, f.timezone AS timezone, f.location AS location,
                   sec.id AS sectorId, sec.name AS sectorName,
                   p.id AS pondId, p.name AS pondName, p.acres AS acres,
                   CASE WHEN c IS NULL THEN null ELSE c {
                       .id, .name, .status, .geneticCode, .geneticName, .batchNumber,
                       .laboratory, .hatcherySessionId, .harvest_requested,
                       createdAt: toString(c.createdAt)
                   } END AS crop,
                   stockings,
                   CASE WHEN n IS NULL THEN null ELSE n {
                       .id, .name, .date, .doc, .abw, .awg, .count, .sampleWeight,
                       .biomass, .survivalRate, .survivalNumber, .tcf, .fcr,
                       .weeklyBiomass, .weeklyTcf, .weeklyAwg, .weeklyFcr,
                       .nettingImgUrl, .imgUrls, .createdFrom, .createdDateTime
                   } END AS netting
        `);

        const farms = new Map();
        for (const r of result.records) {
            const farmId = r.get('farmId');
            const timezone = r.get('timezone') ?? null;
            if (!farms.has(farmId)) {
                farms.set(farmId, {
                    farmId,
                    name: r.get('farmName'),
                    timezone,
                    location: r.get('location') ?? null,
                    serverName: process.env.SERVER_NAME || null,
                    totalPonds: 0,
                    activePonds: 0,
                    ponds: [],
                });
            }
            if (!r.get('pondId')) continue;

            const farm = farms.get(farmId);
            const crop = r.get('crop');
            const netting = r.get('netting');
            farm.totalPonds += 1;
            if (crop) farm.activePonds += 1;
            farm.ponds.push({
                pondId: r.get('pondId'),
                name: r.get('pondName'),
                sectorId: r.get('sectorId'),
                sectorName: r.get('sectorName'),
                acres: roundToTwo(r.get('acres')),
                status: crop ? 'ACTIVE' : 'INACTIVE',
                crop: crop && {
                    ...crop,
                    stockings: r.get('stockings').map(s => ({
                        ...s,
                        stockingDateFormatted: epochToDate(s.stockingDate, timezone),
                    })),
                    latestNetting: netting && {
                        ...netting,
                        nettingDate: resolveNettingDate({ name: netting.name, date: netting.date })
                            ?? epochToDate(netting.createdDateTime, timezone),
                    },
                },
            });
        }

        const byName = (a, b) => (a.name || '').localeCompare(b.name || '', undefined, { numeric: true });
        return [...farms.values()]
            .map(farm => ({ ...farm, ponds: farm.ponds.sort(byName) }))
            .sort(byName);
    } finally {
        await session.close();
    }
};

const formatMac = (deviceId) => {
    if (typeof deviceId !== 'string' || !MAC_RE.test(deviceId)) return null;
    return deviceId.replace(/:/g, '').toUpperCase().match(/../g).join(':');
};

// This server's slice for /active-farms/feeders: farms with Farm.status 'ACTIVE'
// only (unlike /active-farms), each listing the ponds that hold at least one
// feeder with a valid MAC. Acres are those ponds' Pond.acres, so ponds without
// our feeders don't count. Feeder locations marked 'Inactive' are still counted.
export const computeActiveFarmFeeders = async () => {
    const session = driver.session();
    try {
        const result = await session.run(`
            MATCH (f:Farm)
            WHERE toUpper(trim(coalesce(f.status, ''))) = 'ACTIVE'
            MATCH (f)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
                  -[:POND_CONTAINS|ZONE_CONTAINS|FEEDERS_CONTAINS|HAS*1..5]->(d:Feeder)
            WHERE d.deviceId IS NOT NULL
            WITH f, p, collect(DISTINCT d.deviceId) AS deviceIds
            RETURN f.id AS farmId, f.name AS farmName, f.timezone AS timezone,
                   p.id AS pondId, p.name AS pondName, p.acres AS acres, deviceIds
        `);

        const farms = new Map();
        for (const r of result.records) {
            const deviceIds = [...new Set(r.get('deviceIds').map(formatMac).filter(Boolean))].sort();
            if (!deviceIds.length) continue;

            const farmId = r.get('farmId');
            if (!farms.has(farmId)) {
                farms.set(farmId, {
                    farmId,
                    name: r.get('farmName'),
                    timezone: r.get('timezone') ?? null,
                    serverName: process.env.SERVER_NAME || null,
                    ponds: [],
                });
            }
            farms.get(farmId).ponds.push({
                pondId: r.get('pondId'),
                name: r.get('pondName'),
                acres: roundToTwo(r.get('acres')),
                deviceIds,
            });
        }
        return [...farms.values()];
    } finally {
        await session.close();
    }
};

// Per-farm totals from its ponds. A MAC under two ponds of the farm counts once.
const summariseFeederFarm = (farm) => {
    const ponds = farm.ponds
        .filter(pond => pond.deviceIds.length)
        .sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { numeric: true }));
    const deviceIds = [...new Set(ponds.flatMap(pond => pond.deviceIds))].sort();
    return {
        ...farm,
        feeders: deviceIds.length,
        feederPonds: ponds.length,
        feederAcres: roundToTwo(ponds.reduce((total, pond) => total + pond.acres, 0)),
        deviceIds,
        ponds: ponds.map(({ deviceIds: pondDeviceIds, ...pond }) => ({ ...pond, feeders: pondDeviceIds.length })),
    };
};

// A MAC can be registered on more than one server. It is kept on the
// preferred server only (or the first server it was seen on if that server
// doesn't have it), so the cross-server totals count each feeder once.
const FEEDER_PREFERRED_SERVER = 'omarsa';

const dedupeFeederFarms = (farms) => {
    const ownerByMac = new Map();
    for (const farm of farms) {
        for (const pond of farm.ponds) {
            for (const mac of pond.deviceIds) {
                const owner = ownerByMac.get(mac);
                if (!owner || (owner !== FEEDER_PREFERRED_SERVER && farm.serverName === FEEDER_PREFERRED_SERVER)) {
                    ownerByMac.set(mac, farm.serverName);
                }
            }
        }
    }
    return farms.map(farm => ({
        ...farm,
        ponds: farm.ponds.map(pond => ({
            ...pond,
            deviceIds: pond.deviceIds.filter(mac => ownerByMac.get(mac) === farm.serverName),
        })),
    }));
};

const buildFeederKpis = (farms) => {
    const totals = (rows) => ({
        farms: rows.length,
        feeders: new Set(rows.flatMap(farm => farm.deviceIds)).size,
        feederPonds: rows.reduce((total, farm) => total + farm.feederPonds, 0),
        feederAcres: roundToTwo(rows.reduce((total, farm) => total + farm.feederAcres, 0)),
    });
    const serverNames = [...new Set(farms.map(farm => farm.serverName))];
    return {
        ...totals(farms),
        byServer: serverNames.map(serverName => ({
            serverName,
            ...totals(farms.filter(farm => farm.serverName === serverName)),
        })),
    };
};

const sortFeederFarms = (farms) => farms
    .filter(farm => farm.feeders > 0)
    .sort((a, b) => (a.serverName || '').localeCompare(b.serverName || '') || b.feeders - a.feeders);

// /active-farms/crops covers NextVue and Omarsa only, so the Jazadco peer in
// REMOTE_STATS_SERVERS is never called for it.
const CROP_EXCLUDED_SERVER_URLS = new Set(['http://35.207.236.41:3000']);

const fetchRemoteSlice = async (baseUrl, path) => {
    const url = `${baseUrl.replace(/\/+$/, '')}/api/stats/${path}?aggregate=false`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REMOTE_TIMEOUT_MS);
    const startedAt = Date.now();
    try {
        const r = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const body = await r.json();
        if (!Array.isArray(body?.farms)) throw new Error('response has no farms array');
        logger.info(`Remote ${path} ${url} -> OK (${Date.now() - startedAt}ms)`);
        return { url: baseUrl, status: 'ok', farms: body.farms };
    } catch (err) {
        const error = ctrl.signal.aborted ? `timed out after ${REMOTE_TIMEOUT_MS}ms` : err.message;
        logger.error(`Remote ${path} ${url} failed after ${Date.now() - startedAt}ms: ${error}`);
        return { url: baseUrl, status: 'error', error, farms: [] };
    } finally {
        clearTimeout(timer);
    }
};

const fetchRemoteActiveFarms = (baseUrl) => fetchRemoteSlice(baseUrl, 'active-farms');

const getActiveFarms = async (req, res) => {
    // Peer call: only this server's slice, and a real 500 so the caller reports it.
    if (String(req.query?.aggregate).toLowerCase() === 'false') {
        try {
            const farms = await computeActiveFarms();
            return res.status(200).json({ status: 'success', count: farms.length, kpis: buildKpis(farms), farms });
        } catch (err) {
            logger.error(`getActiveFarms failed: ${err.message}`);
            return res.status(500).json({ status: 'error', message: 'Internal server error' });
        }
    }

    const localSlice = computeActiveFarms()
        .then(farms => ({ status: 'ok', farms }))
        .catch(err => {
            logger.error(`Local active-farms slice failed: ${err.message}`);
            return { status: 'error', error: 'local query failed', farms: [] };
        });
    const slices = await Promise.all([localSlice, ...remoteStatsUrls.map(fetchRemoteActiveFarms)]);
    slices[0].serverName = process.env.SERVER_NAME || null;

    const farms = slices
        .flatMap(s => s.farms)
        .sort((a, b) => (a.serverName || '').localeCompare(b.serverName || '')
            || (a.name || '').localeCompare(b.name || '', undefined, { numeric: true }));

    return res.status(200).json({ status: 'success', count: farms.length, kpis: buildKpis(farms), farms });
};

const getActiveFarmCrops = async (req, res) => {
    // Peer call: only this server's slice, and a real 500 so the caller reports it.
    if (String(req.query?.aggregate).toLowerCase() === 'false') {
        try {
            const farms = await computeActiveFarmCrops();
            return res.status(200).json({ status: 'success', count: farms.length, farms });
        } catch (err) {
            logger.error(`getActiveFarmCrops failed: ${err.message}`);
            return res.status(500).json({ status: 'error', message: 'Internal server error' });
        }
    }

    const localSlice = computeActiveFarmCrops()
        .then(farms => ({ status: 'ok', farms }))
        .catch(err => {
            logger.error(`Local active-farms/crops slice failed: ${err.message}`);
            return { status: 'error', error: 'local query failed', farms: [] };
        });
    const slices = await Promise.all([
        localSlice,
        ...remoteStatsUrls
            .filter(url => !CROP_EXCLUDED_SERVER_URLS.has(url))
            .map(url => fetchRemoteSlice(url, 'active-farms/crops')),
    ]);
    slices[0].serverName = process.env.SERVER_NAME || null;

    const farms = slices
        .flatMap(s => s.farms)
        .sort((a, b) => (a.serverName || '').localeCompare(b.serverName || '')
            || (a.name || '').localeCompare(b.name || '', undefined, { numeric: true }));

    return res.status(200).json({
        status: 'success',
        count: farms.length,
        totalPonds: farms.reduce((total, farm) => total + (farm.totalPonds || 0), 0),
        activePonds: farms.reduce((total, farm) => total + (farm.activePonds || 0), 0),
        servers: slices.map(({ farms: _farms, ...server }) => ({ ...server, farms: _farms.length })),
        farms,
    });
};

const getActiveFarmFeeders = async (req, res) => {
    // Peer call: only this server's raw slice (not deduped), and a real 500 so the caller reports it.
    if (String(req.query?.aggregate).toLowerCase() === 'false') {
        try {
            const farms = await computeActiveFarmFeeders();
            return res.status(200).json({ status: 'success', count: farms.length, farms });
        } catch (err) {
            logger.error(`getActiveFarmFeeders failed: ${err.message}`);
            return res.status(500).json({ status: 'error', message: 'Internal server error' });
        }
    }

    const localSlice = computeActiveFarmFeeders()
        .then(farms => ({ status: 'ok', farms }))
        .catch(err => {
            logger.error(`Local active-farms/feeders slice failed: ${err.message}`);
            return { status: 'error', error: 'local query failed', farms: [] };
        });
    const slices = await Promise.all([
        localSlice,
        ...remoteStatsUrls.map(url => fetchRemoteSlice(url, 'active-farms/feeders')),
    ]);
    slices[0].serverName = process.env.SERVER_NAME || null;

    const farms = sortFeederFarms(dedupeFeederFarms(slices.flatMap(s => s.farms)).map(summariseFeederFarm));

    return res.status(200).json({
        status: 'success',
        count: farms.length,
        kpis: buildFeederKpis(farms),
        // deviceIds are only needed for the unique counts in kpis.
        farms: farms.map(({ deviceIds: _deviceIds, ...farm }) => farm),
    });
};

activeFarmsRouter.get('/active-farms', getActiveFarms);
activeFarmsRouter.get('/active-farms/crops', getActiveFarmCrops);
activeFarmsRouter.get('/active-farms/feeders', getActiveFarmFeeders);
