import fetch from 'node-fetch';
import { sendDeviceLog } from './device-log-consumer.js';
export const notifyShrimpCounterSessionConfig = async (deviceId, sessionId, fromId, fromName) => {
    try {
        let remoteRpcCallBody = [];
        remoteRpcCallBody.push({
            deviceId: deviceId.toUpperCase(),
            method: "startSession",
            params: {
                version: Date.now(),
                sessionId: sessionId,
                fromId: fromId,
                fromName: fromName
            }
        })

        if (remoteRpcCallBody.length > 0) {
            const bulkRpcResponse = await fetch('http://localhost:5000/api/callBulkRpc', {
                method: 'post',
                body: JSON.stringify(remoteRpcCallBody),
                headers: { 'Content-Type': 'application/json' }
            });
            const bulkRpcResponseBody = await bulkRpcResponse.json();
            return bulkRpcResponseBody;
        }
    } catch (error) {

    }
}

export const notifyUpdateConfig = async (deviceIds, method, { deviceType = null, action = null } = {}) => {
    try {
        let remoteRpcCallBody = [];
        for (const deviceId of deviceIds) {
            remoteRpcCallBody.push({
                deviceId: deviceId.toUpperCase(),
                user: "server",
                method: method,
                params: {
                    version: Date.now()
                }
            });
        }

        if (remoteRpcCallBody.length > 0) {
            const bulkRpcResponse = await fetch('http://localhost:5000/api/callBulkRpc', {
                method: 'post',
                body: JSON.stringify(remoteRpcCallBody),
                headers: { 'Content-Type': 'application/json' }
            });
            const bulkRpcResponseBody = await bulkRpcResponse.json();

            if (deviceType && action) {
                // per-device { deviceId, status: 'online' | 'offline' } from the IoT server, kept on the log
                const responseByDeviceId = new Map((bulkRpcResponseBody?.data || []).map(r => [r.deviceId?.toUpperCase(), r]));
                for (const deviceId of deviceIds) {
                    const packet = {
                        deviceId: deviceId.toUpperCase(),
                        user: "server",
                        method: method,
                        params: {
                            version: Date.now()
                        },
                        response: responseByDeviceId.get(deviceId.toUpperCase())
                    };
                    await sendDeviceLog(deviceId, deviceType, action, packet, null, "server");
                }
            }

            return bulkRpcResponseBody;
        }
    } catch (error) {
        console.log(error)
    }
}

// rpcUrl: defaults to this server's IoT server; pass a peer's /api/rpc/callBulkRpc to reach a device connected there
export const callRPCMethod = async (deviceIds, method, params, { deviceType = null, action = null, rpcUrl = 'http://localhost:5000/api/callBulkRpc' } = {}) => {
    try {
        let remoteRpcCallBody = [];
        for (const deviceId of deviceIds) {
            remoteRpcCallBody.push({
                deviceId: deviceId.toUpperCase(),
                user: "server",
                method: method,
                params: {
                    version: Date.now(),
                    ...params
                }
            });
        }

        if (remoteRpcCallBody.length > 0) {
            const bulkRpcResponse = await fetch(rpcUrl, {
                method: 'post',
                body: JSON.stringify(remoteRpcCallBody),
                headers: { 'Content-Type': 'application/json' }
            });
            const bulkRpcResponseBody = await bulkRpcResponse.json();

            if (deviceType && action) {
                // per-device { deviceId, status: 'online' | 'offline' } from the IoT server, kept on the log
                const responseByDeviceId = new Map((bulkRpcResponseBody?.data || []).map(r => [r.deviceId?.toUpperCase(), r]));
                for (const deviceId of deviceIds) {
                    const packet = {
                        deviceId: deviceId.toUpperCase(),
                        user: "server",
                        method: method,
                        params: {
                            version: Date.now(),
                            ...params
                        },
                        response: responseByDeviceId.get(deviceId.toUpperCase())
                    };
                    await sendDeviceLog(deviceId, deviceType, action, packet, null, "server");
                }
            }

            return bulkRpcResponseBody;
        }
    } catch (error) {
        console.log(error)
    }
}

export const callDeviceRPC = async (deviceId, user, method, params = {}) => {
    try {
        const url = `http://localhost:5000/api/callrpc/${deviceId}`;
        const body = {
            user: user,
            method: method,
            params: params
        };

        const response = await fetch(url, {
            method: 'post',
            body: JSON.stringify(body),
            headers: { 'Content-Type': 'application/json' }
        });

        const contentType = response.headers.get('content-type');

        if (!contentType || !contentType.includes('application/json')) {
            const text = await response.text();
            console.error('[ERROR] RPC returned non-JSON response:', text.substring(0, 200));
            throw new Error(`RPC endpoint returned ${contentType} instead of JSON`);
        }

        const result = await response.json();
        return result;
    } catch (error) {
        console.error('[ERROR] Failed to call device RPC:', error);
        throw error;
    }
}

export const getRPCEventById = async (id) => {
    try {
        const url = `http://localhost:5000/api/getrpcEventById/${id}`;

        const response = await fetch(url);

        const contentType = response.headers.get('content-type');

        if (!contentType || !contentType.includes('application/json')) {
            const text = await response.text();
            console.error('[ERROR] RPC event endpoint returned non-JSON response:', text.substring(0, 200));
            throw new Error(`RPC event endpoint returned ${contentType} instead of JSON`);
        }

        const result = await response.json();
        return result;
    } catch (error) {
        console.error('[ERROR] Failed to get RPC event:', error);
        throw error;
    }
}

export const getDeviceConfigViaRPC = async (deviceId, user, maxRetries = 10, retryDelay = 1000) => {
    try {
        // Call getConfig on device
        const configCall = await callDeviceRPC(deviceId, user, 'getConfig', {});
        if (!configCall || !configCall.data || !configCall.data.id) {
            throw new Error('Failed to call getConfig on device');
        }

        // Poll for config result with retries
        let configResult = null;
        for (let i = 0; i < maxRetries; i++) {
            configResult = await getRPCEventById(configCall.data.id);

            // Check if device has responded
            if (configResult && configResult.response && configResult.response.result) {
                return configResult.response.result;
            }

            // Wait before retrying
            if (i < maxRetries - 1) {
                await new Promise(resolve => setTimeout(resolve, retryDelay));
            }
        }

        throw new Error(`Device did not respond after ${maxRetries} attempts`);
    } catch (error) {
        console.error('[ERROR] Failed to get device config via RPC:', error);
        throw error;
    }
}

export const getDeviceRoutineViaRPC = async (deviceId, user, maxRetries = 10, retryDelay = 1000) => {
    try {
        // Call getRoutine on device
        const routineCall = await callDeviceRPC(deviceId, user, 'getRoutine', {});
        if (!routineCall || !routineCall.data || !routineCall.data.id) {
            throw new Error('Failed to call getRoutine on device');
        }

        // Poll for routine result with retries
        let routineResult = null;
        for (let i = 0; i < maxRetries; i++) {
            routineResult = await getRPCEventById(routineCall.data.id);

            // Check if device has responded
            if (routineResult && routineResult.response && routineResult.response.result) {
                return routineResult.response.result;
            }

            // Wait before retrying
            if (i < maxRetries - 1) {
                await new Promise(resolve => setTimeout(resolve, retryDelay));
            }
        }

        throw new Error(`Device did not respond with routine after ${maxRetries} attempts`);
    } catch (error) {
        console.error('[ERROR] Failed to get device routine via RPC:', error);
        throw error;
    }
}
