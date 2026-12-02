import express from 'express';
import { createNetworkLogToDB, getLatestNetworlogsFromDB, getDeviceConnectionStatusFromDB, replaceDeviceIdByLocationIdToDB } from '../interfaces/db/device.js';
import { format } from '../utils.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';
import { callRPCMethod } from '../interfaces/rpc.js';
import { logger } from '../interfaces/logger.js';
import { sendDeviceLog } from '../interfaces/device-log-consumer.js';
import { DEVICE_LOG_ACTION_TYPE } from '../enum.js';
const { Router } = express;
export const deviceApiRouter = Router();
const createNetworkLog = (async (request, response) => {
    try {
        const reqData = request.body;
        if (typeof reqData !== 'object') {
            return response.status(400).send('Post body should be of type object');
        }
        let { epoch, deviceId, serverIp = "", rssi = 0, resetReason = "",serverPort=0,routerMac="",localIp="",reasonForLog=0,ssid=""} = reqData;
        if (!epoch || !deviceId) {
            return response.status(400).send('missing required fields epoch and deviceId')
        }
        let dtFromEpoc = new Date(0);
        dtFromEpoc.setSeconds(epoch);
        let epochDate = dtFromEpoc.toISOString();
        await createNetworkLogToDB(epoch, deviceId, serverIp, rssi, resetReason, epochDate,serverPort,routerMac,localIp,reasonForLog,ssid);

        return response.status(200).send("data logged successfully");
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});


const getLatestNetworlogs = (async (request, response) => {
    try {
        let { deviceId,startDate,endDate  } = request.query;
        if (!deviceId) {
            return response.status(400).send('Missing required fields deviceId  ');
        }
        startDate=startDate?new Date(startDate):new Date();
        endDate=endDate?new Date(endDate):new Date();

        let responses = await getLatestNetworlogsFromDB(deviceId,format(startDate),format(endDate.addDays(1)));
        return response.status(200).send(responses.rows || []);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

// Called by peer servers to find which server a device's socket is connected to
const getConnectionStatus = (async (request, response) => {
    try {
        let { deviceId } = request.query;
        if (!deviceId) {
            return response.status(400).send('Missing required field deviceId');
        }
        const status = await getDeviceConnectionStatusFromDB(deviceId);
        return response.status(200).send({
            serverName: process.env.SERVER_NAME,
            serverIp: process.env.DEVICE_SERVER_CONFIG_IP || null,
            deviceId,
            isOnline: status?.isOnline === true,
            connectedAt: status?.connectedAt || null,
            disconnectedAt: status?.disconnectedAt || null
        });
    } catch (error) {
        response.status(500).send("Internal server error");
    }
});

const SERVER_BASE_URLS = JSON.parse(process.env.SERVER_BASE_URLS || '{}');
const CROSS_SERVER_TIMEOUT_MS = 5000;

const getPeerDeviceConnectionStatus = async (serverName, baseUrl, deviceId) => {
    const url = `${baseUrl.replace(/\/+$/, '')}/api/device/getConnectionStatus?deviceId=${encodeURIComponent(deviceId)}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), CROSS_SERVER_TIMEOUT_MS);
    try {
        const r = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
        if (!r.ok) return { serverName, isOnline: false, error: `HTTP ${r.status}` };
        return { ...(await r.json()), serverName };
    } catch (err) {
        return { serverName, isOnline: false, error: err.message };
    } finally {
        clearTimeout(timer);
    }
}

// Checks this server and every SERVER_BASE_URLS peer; returns the server the device's socket is on (latest connectedAt wins)
const findDeviceConnectedServer = async (deviceId) => {
    const localServerName = process.env.SERVER_NAME;
    const peers = Object.entries(SERVER_BASE_URLS).filter(([name]) => name !== localServerName);
    const [localStatus, ...peerStatuses] = await Promise.all([
        getDeviceConnectionStatusFromDB(deviceId)
            .then(s => ({ serverName: localServerName, serverIp: process.env.DEVICE_SERVER_CONFIG_IP || null, isOnline: s?.isOnline === true, connectedAt: s?.connectedAt || null, disconnectedAt: s?.disconnectedAt || null }))
            .catch(err => ({ serverName: localServerName, isOnline: false, error: err.message })),
        ...peers.map(([name, baseUrl]) => getPeerDeviceConnectionStatus(name, baseUrl, deviceId))
    ]);
    const checks = [{ ...localStatus, isLocal: true }, ...peerStatuses.map(s => ({ ...s, isLocal: false }))];
    const connected = checks.filter(s => s.isOnline)
        .sort((a, b) => new Date(b.connectedAt || 0) - new Date(a.connectedAt || 0))[0] || null;
    return { connected, checks };
}

// Replaces the deviceId of the device under any <X>Location, then moves the device to this server via serverConfig
const replaceDeviceId = (async (request, response) => {
    try {
        const { locationId, deviceId } = request.body;
        if (!locationId || !deviceId) {
            return response.status(400).send({ status: "error", message: "locationId and deviceId are required" });
        }
        if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(deviceId)) {
            return response.status(400).send({ status: "error", message: `Invalid deviceId '${deviceId}'. Expected an uppercase MAC address like AA:BB:CC:DD:EE:FF` });
        }
        const serverIp = process.env.DEVICE_SERVER_CONFIG_IP;
        if (!serverIp) {
            return response.status(500).send({ status: "error", message: "Server IP for serverConfig is not configured (DEVICE_SERVER_CONFIG_IP)" });
        }

        const { existing, replaced } = await replaceDeviceIdByLocationIdToDB(locationId, deviceId);
        if (existing.length > 0) {
            const [first] = existing;
            const where = [first.pondName && `pond '${first.pondName}'`, first.farmName && `farm '${first.farmName}'`].filter(Boolean).join(', ');
            return response.status(400).send({
                status: "error",
                message: `Device ${deviceId} is already assigned to ${first.labels.join('/')} '${first.name ?? first.id}'${where ? ` in ${where}` : ''}${existing.length > 1 ? ` and ${existing.length - 1} more` : ''}`
            });
        }
        if (replaced.length === 0) {
            return response.status(404).send({ status: "error", message: `No device found at location ${locationId}` });
        }
        const [device] = replaced;

        // Replacement log on this server: oldDeviceId -> deviceId at the location
        const { userId = null, userName = null } = request.user || {};
        await sendDeviceLog(deviceId, device.deviceType, DEVICE_LOG_ACTION_TYPE.DEVICE_REPLACED,
            { locationId, locationType: device.locationType, oldDeviceId: device.oldDeviceId, deviceId }, userId, userName);

        // serverConfig has to go out through the server whose IoT server (port 5000) holds the device's socket
        const { connected, checks } = await findDeviceConnectedServer(deviceId);
        for (const { serverName, error } of checks) {
            if (error) logger.warn(`replaceDeviceId ${deviceId}: connection status check on ${serverName} failed: ${error}`);
        }
        const send = (message, { serverConfigSent = false, rpcResponse = null } = {}) => response.status(200).send({
            status: "success",
            message,
            data: { locationId, ...device, connectedServer: connected?.serverName || null, serverConfigSent, rpcResponse }
        });

        if (!connected) {
            return send(`Device replaced. ${deviceId} is offline on all servers, serverConfig not sent`);
        }
        // RPC goes straight to the connected server's IoT server: localhost for this server, else the IP it reports as DEVICE_SERVER_CONFIG_IP
        if (!connected.isLocal && !connected.serverIp) {
            return send(`Device replaced, but ${connected.serverName} did not report its server IP (DEVICE_SERVER_CONFIG_IP), serverConfig not sent`);
        }
        const rpcHost = connected.isLocal ? 'localhost' : connected.serverIp;
        const rpcResponse = await callRPCMethod([deviceId], "serverConfig",
            { version: Math.floor(Date.now() / 1000), IP: serverIp },
            { deviceType: device.deviceType, action: DEVICE_LOG_ACTION_TYPE.RPC_SERVER_CONFIG_CHANGE, rpcUrl: `http://${rpcHost}:5000/api/callBulkRpc` });
        if (!rpcResponse) {
            return send(`Device replaced, but sending serverConfig via ${connected.serverName} (${rpcHost}:5000) failed`);
        }
        return send(`Device replaced. serverConfig sent via ${connected.serverName} to move ${deviceId} to ${serverIp}`, { serverConfigSent: true, rpcResponse });
    } catch (error) {
        logger.error(error);
        response.status(500).send({ status: "error", message: "Failed to replace device" });
    }
});

deviceApiRouter.post('/createNetworkLog', authenticateUser, logUserActivity, createNetworkLog);
deviceApiRouter.get('/getConnectionStatus', getConnectionStatus);
deviceApiRouter.post('/replaceDeviceId', authenticateUser, logUserActivity, replaceDeviceId);
deviceApiRouter.get('/getNetworlogs', getLatestNetworlogs);