import express from 'express';
const { Router } = express;
import { authenticateUser, logUserActivity } from './auth-platform.js';
import { sendDeviceLogRaw } from '../interfaces/device-log-consumer.js';
export const rpcApiRouter = Router();

const IOT_SERVER = 'http://localhost:5000';

export async function proxyToIotServer(path, req, res, overrideBody) {
    try {
        const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
        const url = new URL(`${IOT_SERVER}/api${path}`);
        const qs = new URLSearchParams(req.query).toString();
        if (qs) url.search = qs;
        const response = await fetch(url.toString(), {
            method: req.method,
            headers: { 'Content-Type': 'application/json' },
            ...(hasBody && { body: JSON.stringify(overrideBody !== undefined ? overrideBody : req.body) }),
        });
        const text = await response.text();
        let data;
        try { data = JSON.parse(text); } catch { data = text; }
        res.status(response.status).send(data);
        return typeof data === 'string' ? { data } : data;
    } catch (error) {
        const cause = error.cause;
        console.log('[rpc proxy] fetch failed:', error.message, cause?.code ?? cause?.message ?? cause ?? '');
        res.status(500).send('Error proxying request to IoT server');
    }
}

rpcApiRouter.post('/callrpc/:deviceid', authenticateUser, logUserActivity, async (req, res) => {
    const deviceId = req.params.deviceid;
    const { userName, userId } = req.user || {};
    const responseData = await proxyToIotServer(`/callrpc/${deviceId}`, req, res);
    setImmediate(() => sendDeviceLogRaw(deviceId, { ...req.body, response: responseData }, userName, userId));
});

rpcApiRouter.post('/callBulkRpc', authenticateUser, logUserActivity, async (req, res) => {
    const { userName, userId } = req.user || {};
    const list = Array.isArray(req.body) ? req.body : [];
    const responseData = await proxyToIotServer('/callBulkRpc', req, res);
    const rpcBodyMap = new Map(list.map(r => [r.deviceId, r]));
    setImmediate(() => {
        for (const item of responseData?.data || []) {
            if (item.deviceId) {
                const rpcItem = rpcBodyMap.get(item.deviceId) || {};
                sendDeviceLogRaw(item.deviceId, { ...rpcItem, response: item }, userName, userId);
            }
        }
    });
});

rpcApiRouter.get('/getrpcEventById/:id', async (req, res) => {
    const id = req.params.id;
    await proxyToIotServer(`/getrpcEventById/${id}`, req, res);
});

rpcApiRouter.get('/getrpcEvents', async (req, res) => {
    await proxyToIotServer('/getrpcEvents', req, res);
});