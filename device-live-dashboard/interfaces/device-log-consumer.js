import { indexBulkDataToELK } from "./elk.js";
import { DeviceLog } from "./models/DeviceLog.js";
import { getDeviceHierarchyFromDB, getDeviceTypeByIdFromDB } from "./db/device-log.js";

const INDEX = 'iot-device-logs';
let batch = [];
let flushTimer = null;

const flushBatch = async () => {
    if (batch.length === 0) return;
    const currentBatch = batch;
    batch = [];
    try {
        await indexBulkDataToELK(INDEX, currentBatch);
    } catch (error) {
        console.log('Error syncing device logs to ELK:', error.message);
    }
};

const startFlushInterval = () => {
    if (!flushTimer) {
        flushTimer = setInterval(flushBatch, 2000);
    }
};

export const pushDeviceLogToELK = async (deviceLog) => {
    const log = deviceLog instanceof DeviceLog ? deviceLog : new DeviceLog(deviceLog);
    const timestamp = new Date().toISOString();

    batch.push({ index: { _index: INDEX } });
    batch.push({ ...log.toJSON(), "@timestamp": timestamp });

    startFlushInterval();
};

export const sendDeviceLog = async (deviceId, deviceType, action, rawPacket, userId = null, userName = null) => {
    try {
        const devices = await getDeviceHierarchyFromDB(deviceType, { deviceId });
        const device = devices[0];
        if (!device) return;

        await pushDeviceLogToELK({
            deviceId: device.deviceId,
            deviceName: device.deviceName,
            deviceType: device.deviceType,
            locationId: device.locationId,
            farmId: device.farmId,
            farmName: device.farmName,
            pondId: device.pondId,
            pondName: device.pondName,
            zoneId: device.zoneId,
            zoneName: device.zoneName,
            userId,
            userName,
            action,
            rawPacket
        });
    } catch (error) {
        console.log(`Error sending device log for ${deviceId}: ${error.message}`);
    }
};

export const sendDeviceLogByZone = async (zoneId, deviceType, action, rawPacket, userId = null, userName = null) => {
    try {
        const devices = await getDeviceHierarchyFromDB(deviceType, { nodeType: 'Zone', nodeId: zoneId });
        if (!devices.length) return;

        for (const device of devices) {
            await pushDeviceLogToELK({
                deviceId: device.deviceId,
                deviceName: device.deviceName,
                deviceType: device.deviceType,
                locationId: device.locationId,
                farmId: device.farmId,
                farmName: device.farmName,
                pondId: device.pondId,
                pondName: device.pondName,
                zoneId: device.zoneId,
                zoneName: device.zoneName,
                userId,
                userName,
                action,
                rawPacket
            });
        }
    } catch (error) {
        console.log(`Error sending device logs for zone ${zoneId}: ${error.message}`);
    }
};

export const sendDeviceLogRaw = async (deviceId, rawPacket, userName = null, userId = null) => {
    try {
        const deviceType = await getDeviceTypeByIdFromDB(deviceId);
        const devices = deviceType ? await getDeviceHierarchyFromDB(deviceType, { deviceId }) : [];
        const device = devices[0];

        await pushDeviceLogToELK({
            deviceId,
            deviceName: device?.deviceName,
            deviceType: device?.deviceType ?? deviceType,
            locationId: device?.locationId,
            farmId: device?.farmId,
            farmName: device?.farmName,
            pondId: device?.pondId,
            pondName: device?.pondName,
            zoneId: device?.zoneId,
            zoneName: device?.zoneName,
            userId,
            userName,
            action: 'RPC',
            rawPacket,
        });
    } catch (error) {
        console.log(`Error sending device log for ${deviceId}: ${error.message}`);
    }
};

export const sendDeviceLogByLocation = async (locationId, deviceType, action, rawPacket, userId = null, userName = null) => {
    try {
        const locationLabel = deviceType + 'Location';
        const devices = await getDeviceHierarchyFromDB(deviceType, { nodeType: locationLabel, nodeId: locationId });
        const device = devices[0];
        if (!device) return;

        await pushDeviceLogToELK({
            deviceId: device.deviceId,
            deviceName: device.deviceName,
            deviceType: device.deviceType,
            locationId: device.locationId,
            farmId: device.farmId,
            farmName: device.farmName,
            pondId: device.pondId,
            pondName: device.pondName,
            zoneId: device.zoneId,
            zoneName: device.zoneName,
            userId,
            userName,
            action,
            rawPacket
        });
    } catch (error) {
        console.log(`Error sending device log for location ${locationId}: ${error.message}`);
    }
};
