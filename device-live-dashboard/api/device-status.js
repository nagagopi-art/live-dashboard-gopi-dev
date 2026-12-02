// GET /api/stats/device-status
//
// Socket status of every device across every server (this one + REMOTE_STATS_SERVERS),
// each tagged with the serverName it came from. Same fan-out shape as
// api/active-farms.js: this server computes its own slice from PG and HTTP-calls the
// same endpoint on each peer with aggregate=false, which keeps peers from re-fanning-out.
//
// Per device: dc.devicestatus (type, fw, online, connected/disconnected at), its
// hierarchy from dc.device_hierarchy_map as `mapped` (Farm > ... > Location), and for
// feeders fdcFwVersion / motorType off the last packet in iot.feeder_readings.
//
// A deviceId found on more than one server is kept once, from the server it was most
// recently active on: lastActiveAt = the later of connectedAt / disconnectedAt (a device
// that moves servers disconnects from the old one before connecting to the new one, so
// the newer timestamp wins). Ties go to the server reporting it online.
//
// A peer that fails doesn't fail the request; it is logged and contributes no devices.

import express from 'express';
import fetch from 'node-fetch';
import { remoteStatsUrls } from '../interfaces/db/stats-pools.js';
import { getDeviceStatusWithHierarchyFromDB, getFeederLatestReadingsFromDB } from '../interfaces/db/device.js';
import { MOTOR_TYPE } from '../enum.js';
import { logger } from '../interfaces/logger.js';

const { Router } = express;
export const deviceStatusRouter = Router();

const REMOTE_TIMEOUT_MS = 70000;

const HIERARCHY_LEVELS = [
    ['farm', 'Farm'],
    ['sector', 'Sector'],
    ['pond', 'Pond'],
    ['zone', 'Zone'],
    ['location', 'Location'],
];

const toMs = (v) => (v ? new Date(v).getTime() || 0 : 0);

const lastActiveMs = (device) => Math.max(toMs(device.connectedAt), toMs(device.disconnectedAt));

// This server's slice. Throws on a PG failure so the handler can report it.
const computeDeviceStatus = async () => {
    const serverName = process.env.SERVER_NAME || null;
    const [rows, feederReadings] = await Promise.all([
        getDeviceStatusWithHierarchyFromDB(),
        getFeederLatestReadingsFromDB(),
    ]);

    const deviceMap = new Map();
    for (const row of rows) {
        let device = deviceMap.get(row.deviceId);
        if (!device) {
            device = {
                deviceId: row.deviceId,
                deviceType: row.deviceType,
                fwVersion: row.fwVersion,
                online: row.online,
                connectedAt: row.connectedAt,
                disconnectedAt: row.disconnectedAt,
                rssi: 0,
                serverName,
                mapped: [],
            };
            deviceMap.set(row.deviceId, device);
        }
        for (const [key, nodeType] of HIERARCHY_LEVELS) {
            const nodeId = row[`${key}_id`];
            const nodeName = row[`${key}_name`];
            if (nodeId || nodeName) device.mapped.push({ nodeId, nodeName, nodeType });
        }
    }

    const feederByDevice = new Map(feederReadings.map(f => [f.deviceId, f]));
    const devices = [...deviceMap.values()];
    for (const device of devices) {
        const feeder = feederByDevice.get(device.deviceId);
        device.fdcFwVersion = feeder?.fdcFwVersion ?? 0;
        device.motorType = MOTOR_TYPE[feeder?.motorType] ?? MOTOR_TYPE[0];
        device.lastActiveAt = lastActiveMs(device) ? new Date(lastActiveMs(device)).toISOString() : null;
    }
    return devices;
};

// One device per deviceId, from the server it was most recently active on.
const dedupeDevices = (devices) => {
    const byId = new Map();
    for (const device of devices) {
        const list = byId.get(device.deviceId);
        if (list) list.push(device);
        else byId.set(device.deviceId, [device]);
    }

    return [...byId.values()].map(copies =>
        copies.sort((a, b) => lastActiveMs(b) - lastActiveMs(a) || Number(!!b.online) - Number(!!a.online))[0]);
};

const fetchRemoteDeviceStatus = async (baseUrl) => {
    const url = `${baseUrl.replace(/\/+$/, '')}/api/stats/device-status?aggregate=false`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REMOTE_TIMEOUT_MS);
    const startedAt = Date.now();
    try {
        const r = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const body = await r.json();
        if (!Array.isArray(body?.devices)) throw new Error('response has no devices array');
        logger.info(`Remote device-status ${url} -> OK (${Date.now() - startedAt}ms)`);
        return { url: baseUrl, serverName: body.serverName ?? null, status: 'ok', devices: body.devices };
    } catch (err) {
        const error = ctrl.signal.aborted ? `timed out after ${REMOTE_TIMEOUT_MS}ms` : err.message;
        logger.error(`Remote device-status ${url} failed after ${Date.now() - startedAt}ms: ${error}`);
        return { url: baseUrl, serverName: null, status: 'error', error, devices: [] };
    } finally {
        clearTimeout(timer);
    }
};

const getDeviceStatus = async (req, res) => {
    // Peer call: only this server's slice, and a real 500 so the caller reports it.
    if (String(req.query?.aggregate).toLowerCase() === 'false') {
        try {
            const devices = await computeDeviceStatus();
            return res.status(200).json({ status: 'success', serverName: process.env.SERVER_NAME || null, count: devices.length, devices });
        } catch (err) {
            logger.error(`getDeviceStatus failed: ${err.message}`);
            return res.status(500).json({ status: 'error', message: 'Internal server error' });
        }
    }

    const localSlice = computeDeviceStatus()
        .then(devices => ({ url: 'local', serverName: process.env.SERVER_NAME || null, status: 'ok', devices }))
        .catch(err => {
            logger.error(`Local device-status slice failed: ${err.message}`);
            return { url: 'local', serverName: process.env.SERVER_NAME || null, status: 'error', error: 'local query failed', devices: [] };
        });
    const slices = await Promise.all([localSlice, ...remoteStatsUrls.map(fetchRemoteDeviceStatus)]);

    const all = slices.flatMap(s => s.devices);
    const devices = dedupeDevices(all)
        .sort((a, b) => (a.serverName || '').localeCompare(b.serverName || '')
            || String(a.deviceId).localeCompare(String(b.deviceId)));

    return res.status(200).json({ status: 'success', count: devices.length, devices });
};

deviceStatusRouter.get('/device-status', getDeviceStatus);
