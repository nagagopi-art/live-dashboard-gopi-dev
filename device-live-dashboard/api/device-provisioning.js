import express from 'express';
import { nanoid } from 'nanoid';
import { logger } from '../interfaces/logger.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';
import { createFeederLocationAndFeederToDB } from '../interfaces/db/feeder-sensor.js';
import { markFeederLocationsInactiveByPondIdFromDB, markFeederLocationsActiveByPondIdFromDB, markFeederLocationsInactiveByZoneIdFromDB, markFeederLocationsActiveByZoneIdFromDB, markHydrophoneLocationsInactiveByPondIdFromDB, markHydrophoneLocationsActiveByPondIdFromDB, markHydrophoneLocationsInactiveByZoneIdFromDB, markHydrophoneLocationsActiveByZoneIdFromDB, markFeederLocationActiveByLocationIdFromDB, markFeederLocationInactiveByLocationIdFromDB, markHydrophoneLocationActiveByLocationIdFromDB, markHydrophoneLocationInactiveByLocationIdFromDB, getFeederRoutineConfigTargetsByLocationIdsFromDB } from '../interfaces/db/device.js';
import { getFeederLocationIdsWithRunningModeFromDB, syncFeederRoutineSlotsActiveStateFromDB } from '../interfaces/db/live_feed/feeder-running-mode-v2.js';
import { notifyUpdateConfig } from '../interfaces/rpc.js';
import { sendDeviceLogByLocation, pushDeviceLogToELK } from '../interfaces/device-log-consumer.js';
import { convertTZ } from '../utils.js';
import { format } from 'date-fns';
import { FEEDER_LOG_ACTION_TYPE, HYDROPHONE_LOG_ACTION_TYPE, DEVICE_LOG_ACTION_TYPE, DELETE_DEVICE_NODE_TYPES } from '../enum.js';
import {
    createHydrophoneLocationAndDeviceToDB,
    createDoLocationAndDeviceToDB,
    createAeratorLocationToDB,
    createStarterLocationAndStarterToDB,
    linkAeratorsToStarterToDB,
    getZoneHydrophoneLocationFromDB,
    getZoneFeederLocationsFromDB,
    linkHydrophoneToFeedersToDB,
    deleteDeviceLocationAndDeviceToDB,
    restoreDeletedDeviceToDB,
    getDeletedDevicesFromDB
} from '../interfaces/db/device-provisioning.js';

const { Router } = express;
export const deviceProvisioningApiRouter = Router();

const addDevice = async (req, res) => {
    try {
        const { pondId, zoneId = '', sectorId = '', deviceName, deviceId, deviceType, location = '' } = req.body;

        if (!deviceName || !deviceType) {
            return res.status(400).json({
                error: 'Missing required fields: deviceName, deviceType'
            });
        }

        if (deviceType === 'Starter') {
            if (!sectorId) {
                return res.status(400).json({ error: 'sectorId is required for Starter devices' });
            }
        } else if (!pondId) {
            return res.status(400).json({ error: 'pondId is required' });
        }

        if (deviceType !== 'Aerator' && deviceType !== 'Starter' && !deviceId) {
            return res.status(400).json({
                error: 'Missing required field: deviceId'
            });
        }

        if (deviceType === 'Starter' && !deviceId) {
            return res.status(400).json({ error: 'Missing required field: deviceId' });
        }

        if (deviceType === 'Feeder') {
            const locationId = nanoid();
            const feederId = nanoid();

            const result = await createFeederLocationAndFeederToDB(pondId, zoneId, deviceName, deviceId, location, locationId, feederId);
            if (!result) {
                return res.status(404).json({ error: 'Pond or Zone not found' });
            }

            // If zone-level feeder, check if zone already has a hydrophone and link it
            if (zoneId) {
                const hydrophoneLocationIds = await getZoneHydrophoneLocationFromDB(zoneId);
                if (hydrophoneLocationIds.length > 0) {
                    await linkHydrophoneToFeedersToDB(hydrophoneLocationIds[0], [locationId]);
                }
            }

            return res.status(201).json(result);
        }

        if (deviceType === 'Hydrophone') {
            if (!zoneId) {
                return res.status(400).json({ error: 'zoneId is required for Hydrophone devices' });
            }

            const locationId = nanoid();
            const hydrophoneId = nanoid();

            const result = await createHydrophoneLocationAndDeviceToDB(pondId, zoneId, deviceName, deviceId, location, locationId, hydrophoneId);
            if (!result) {
                return res.status(404).json({ error: 'Pond or Zone not found' });
            }

            // Link new hydrophone to all existing feeders in the zone
            const feederLocationIds = await getZoneFeederLocationsFromDB(zoneId);
            if (feederLocationIds.length > 0) {
                await linkHydrophoneToFeedersToDB(locationId, feederLocationIds);
            }

            return res.status(201).json(result);
        }

        if (deviceType === 'Aerator') {
            const { sequenceNumber, hp } = req.body;

            if (sequenceNumber === undefined || hp === undefined) {
                return res.status(400).json({ error: 'Missing required fields for Aerator: sequenceNumber, hp' });
            }

            const locationId = nanoid();

            const result = await createAeratorLocationToDB(pondId, deviceName, sequenceNumber, hp, locationId, location);
            if (!result) {
                return res.status(404).json({ error: 'Pond not found' });
            }

            return res.status(201).json(result);
        }

        if (deviceType === 'DO') {
            const locationId = nanoid();
            const doId = nanoid();

            const result = await createDoLocationAndDeviceToDB(pondId, deviceName, deviceId, location, locationId, doId);
            if (!result) {
                return res.status(404).json({ error: 'Pond not found' });
            }

            return res.status(201).json(result);
        }

        if (deviceType === 'Starter') {
            const locationId = nanoid();
            const starterId = nanoid();

            const result = await createStarterLocationAndStarterToDB(sectorId, deviceName, deviceId, location, locationId, starterId);
            if (!result) {
                return res.status(404).json({ error: 'Sector not found' });
            }

            return res.status(201).json(result);
        }

        return res.status(400).json({ error: `Unsupported deviceType: ${deviceType}. Must be Feeder, Hydrophone, DO, Aerator, or Starter` });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error' });
    }
};

const linkAeratorsToStarter = async (req, res) => {
    try {
        const { starterId, connections } = req.body;

        if (!starterId || !Array.isArray(connections) || connections.length === 0) {
            return res.status(400).json({ error: 'Missing required fields: starterId, connections' });
        }

        for (const conn of connections) {
            if (conn.port === undefined || !conn.aeratorId) {
                return res.status(400).json({ error: 'Each connection must have port and aeratorId' });
            }
        }

        const linked = await linkAeratorsToStarterToDB(starterId, connections);
        return res.status(200).json({ starterId, linked });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error' });
    }
};

// deviceType of a location label, e.g. 'AeratorLocation' -> 'Aerator'
const deviceTypeOfLocationLabel = (label) =>
    Object.keys(DELETE_DEVICE_NODE_TYPES).find(type => DELETE_DEVICE_NODE_TYPES[type].locationLabel === label) || label;

// Device logs for a delete / restore: one for the device itself and one for every
// linked device (feeders of a hydrophone, aerators of a starter, ...). Farm context is
// resolved by the delete query, so this covers every type, DO and Aerator included.
// Feeder / hydrophone links share a zone; starter / aerator links can span ponds, so
// those linked logs carry the farm only.
const pushDeviceDeleteLogs = ({ action, linkedAction, deviceType, locationId, deviceName, deviceIds, context, linkedLocations, rawPacket, user }) => {
    try {
        const sameZoneLinks = deviceType === 'Feeder' || deviceType === 'Hydrophone';
        const base = {
            farmId: context?.farmId, farmName: context?.farmName,
            userId: user?.userId, userName: user?.userName
        };
        const place = {
            pondId: context?.pondId, pondName: context?.pondName,
            zoneId: context?.zoneId, zoneName: context?.zoneName
        };
        for (const deviceId of (deviceIds.length ? deviceIds : [null])) {
            pushDeviceLogToELK({ ...base, ...place, deviceId, deviceName, deviceType, locationId, action, rawPacket });
        }
        for (const linked of linkedLocations || []) {
            pushDeviceLogToELK({
                ...base,
                ...(sameZoneLinks ? place : {}),
                deviceId: linked.deviceId,
                deviceName: linked.locationName,
                deviceType: deviceTypeOfLocationLabel(linked.locationLabel),
                locationId: linked.locationId,
                action: linkedAction,
                rawPacket: { ...rawPacket, linkedTo: { deviceType, locationId, deviceName, deviceIds } }
            });
        }
    } catch (error) {
        logger.error(`pushDeviceDeleteLogs: ${error.message}`);
    }
};

// Deletes any deviceType addDevice creates (Feeder / Hydrophone / DO / Aerator / Starter)
// by its location id: the location node and the device under it. Links to other nodes
// (hydrophone -> feeders, starter -> aerators) are removed but those nodes are kept;
// a starter delete clears its aerators' `port`, an aerator delete removes its `portN`
// from the starter. Everything is snapshotted to bo.deleted_devices for restoreDevice.
const deleteDevice = async (req, res) => {
    try {
        const { deviceType, locationId } = req.body;

        if (!deviceType || !locationId) {
            return res.status(400).json({ error: 'Missing required fields: deviceType, locationId' });
        }

        const nodeTypes = DELETE_DEVICE_NODE_TYPES[deviceType];
        if (!nodeTypes) {
            return res.status(400).json({ error: `Unsupported deviceType: ${deviceType}. Must be ${Object.keys(DELETE_DEVICE_NODE_TYPES).join(', ')}` });
        }

        const result = await deleteDeviceLocationAndDeviceToDB(deviceType, nodeTypes.locationLabel, nodeTypes.deviceLabel, locationId, req.user?.userId, req.user?.userName);
        if (!result) {
            return res.status(404).json({ error: `${nodeTypes.locationLabel} not found` });
        }

        res.status(200).json({ success: true, deviceType, ...result });

        pushDeviceDeleteLogs({
            action: DEVICE_LOG_ACTION_TYPE.DEVICE_DELETED,
            linkedAction: DEVICE_LOG_ACTION_TYPE.DEVICE_UNLINKED,
            deviceType,
            locationId,
            deviceName: result.deviceName,
            deviceIds: result.deletedDevices.map(d => d.deviceId).filter(Boolean),
            context: result.context,
            linkedLocations: result.unlinked,
            rawPacket: { deletionId: result.deletionId, deletedDevices: result.deletedDevices, propertyChanges: result.propertyChanges },
            user: req.user
        });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error' });
    }
};

// Reverts a deleteDevice from its bo.deleted_devices snapshot, with the same ids,
// properties and links.
const restoreDevice = async (req, res) => {
    try {
        const { deletionId } = req.body;
        if (!deletionId || !/^\d+$/.test(String(deletionId))) {
            return res.status(400).json({ error: 'Missing or invalid required field: deletionId' });
        }

        const { error, row, result } = await restoreDeletedDeviceToDB(deletionId, req.user?.userId, req.user?.userName);
        if (error === 'NOT_FOUND') {
            return res.status(404).json({ error: 'Deleted device not found' });
        }
        if (error === 'ALREADY_RESTORED') {
            return res.status(409).json({ error: 'Device already restored', restoredAt: row.restored_at, restoredBy: row.restored_by_user_name });
        }
        if (error === 'LOCATION_EXISTS') {
            return res.status(409).json({ error: `Location ${row.location_id} already exists` });
        }

        res.status(200).json({ success: true, ...result });

        pushDeviceDeleteLogs({
            action: DEVICE_LOG_ACTION_TYPE.DEVICE_RESTORED,
            linkedAction: DEVICE_LOG_ACTION_TYPE.DEVICE_RELINKED,
            deviceType: row.device_type,
            locationId: row.location_id,
            deviceName: row.location_name,
            deviceIds: row.device_ids || [],
            context: row.context,
            linkedLocations: row.snapshot.linkedLocations,
            rawPacket: {
                deletionId: result.deletionId,
                restoredRelationships: result.restoredRelationships,
                skippedRelationships: result.skippedRelationships,
                restoredPropertyChanges: result.restoredPropertyChanges
            },
            user: req.user
        });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error' });
    }
};

// Deleted devices, newest first; restored ones only with includeRestored=true.
const getDeletedDevices = async (req, res) => {
    try {
        const { farmId = '', pondId = '', deviceType = '', locationId = '', deviceId = '', includeRestored = 'false', limit = 100 } = req.query;
        const parsedLimit = Number(limit);
        const safeLimit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(Math.floor(parsedLimit), 1000) : 100;
        const rows = await getDeletedDevicesFromDB({ farmId, pondId, deviceType, locationId, deviceId, includeRestored: includeRestored === 'true', limit: safeLimit });
        return res.status(200).json(rows);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error' });
    }
};

const markFeederLocationsInactive = async (req, res) => {
    try {
        const { pondId } = req.params;
        const updated = await markFeederLocationsInactiveByPondIdFromDB(pondId);
        if (updated.length === 0) {
            return res.status(404).json({ success: false, message: 'No active feeder locations found for this pond' });
        }
        for (const loc of updated) {
            await sendDeviceLogByLocation(loc.locationId, 'Feeder', FEEDER_LOG_ACTION_TYPE.FEEDER_STATUS_UPDATE, { pondId, locationId: loc.locationId, status: 'Inactive', level: 'Pond' }, req.user?.userId, req.user?.userName);
        }
        res.status(200).json({ success: true, updated });
        setImmediate(() => pushConfigForFeederLocationsWithRoutine(updated.map(loc => loc.locationId), false));
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
};

const markFeederLocationsActive = async (req, res) => {
    try {
        const { pondId } = req.params;
        const updated = await markFeederLocationsActiveByPondIdFromDB(pondId);
        if (updated.length === 0) {
            return res.status(404).json({ success: false, message: 'No inactive feeder locations found for this pond' });
        }
        for (const loc of updated) {
            await sendDeviceLogByLocation(loc.locationId, 'Feeder', FEEDER_LOG_ACTION_TYPE.FEEDER_STATUS_UPDATE, { pondId, locationId: loc.locationId, status: 'Active', level: 'Pond' }, req.user?.userId, req.user?.userName);
        }
        res.status(200).json({ success: true, updated });
        setImmediate(() => pushConfigForFeederLocationsWithRoutine(updated.map(loc => loc.locationId), true));
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
};

const markFeederLocationsInactiveByZone = async (req, res) => {
    try {
        const { zoneId } = req.params;
        const updated = await markFeederLocationsInactiveByZoneIdFromDB(zoneId);
        if (updated.length === 0) {
            return res.status(404).json({ success: false, message: 'No active feeder locations found for this zone' });
        }
        for (const loc of updated) {
            await sendDeviceLogByLocation(loc.locationId, 'Feeder', FEEDER_LOG_ACTION_TYPE.FEEDER_STATUS_UPDATE, { zoneId, locationId: loc.locationId, status: 'Inactive', level: 'Zone' }, req.user?.userId, req.user?.userName);
        }
        res.status(200).json({ success: true, updated });
        setImmediate(() => pushConfigForFeederLocationsWithRoutine(updated.map(loc => loc.locationId), false));
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
};

const markFeederLocationsActiveByZone = async (req, res) => {
    try {
        const { zoneId } = req.params;
        const updated = await markFeederLocationsActiveByZoneIdFromDB(zoneId);
        if (updated.length === 0) {
            return res.status(404).json({ success: false, message: 'No inactive feeder locations found for this zone' });
        }
        for (const loc of updated) {
            await sendDeviceLogByLocation(loc.locationId, 'Feeder', FEEDER_LOG_ACTION_TYPE.FEEDER_STATUS_UPDATE, { zoneId, locationId: loc.locationId, status: 'Active', level: 'Zone' }, req.user?.userId, req.user?.userName);
        }
        res.status(200).json({ success: true, updated });
        setImmediate(() => pushConfigForFeederLocationsWithRoutine(updated.map(loc => loc.locationId), true));
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
};

const markHydrophoneLocationsInactive = async (req, res) => {
    try {
        const { pondId } = req.params;
        const updated = await markHydrophoneLocationsInactiveByPondIdFromDB(pondId);
        if (updated.length === 0) {
            return res.status(404).json({ success: false, message: 'No active hydrophone locations found for this pond' });
        }
        for (const loc of updated) {
            await sendDeviceLogByLocation(loc.locationId, 'Hydrophone', HYDROPHONE_LOG_ACTION_TYPE.HYDROPHONE_STATUS_UPDATE, { pondId, locationId: loc.locationId, status: 'Inactive', level: 'Pond' }, req.user?.userId, req.user?.userName);
        }
        return res.status(200).json({ success: true, updated });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
};

const markHydrophoneLocationsActive = async (req, res) => {
    try {
        const { pondId } = req.params;
        const updated = await markHydrophoneLocationsActiveByPondIdFromDB(pondId);
        if (updated.length === 0) {
            return res.status(404).json({ success: false, message: 'No inactive hydrophone locations found for this pond' });
        }
        for (const loc of updated) {
            await sendDeviceLogByLocation(loc.locationId, 'Hydrophone', HYDROPHONE_LOG_ACTION_TYPE.HYDROPHONE_STATUS_UPDATE, { pondId, locationId: loc.locationId, status: 'Active', level: 'Pond' }, req.user?.userId, req.user?.userName);
        }
        return res.status(200).json({ success: true, updated });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
};

const markHydrophoneLocationsInactiveByZone = async (req, res) => {
    try {
        const { zoneId } = req.params;
        const updated = await markHydrophoneLocationsInactiveByZoneIdFromDB(zoneId);
        if (updated.length === 0) {
            return res.status(404).json({ success: false, message: 'No active hydrophone locations found for this zone' });
        }
        for (const loc of updated) {
            await sendDeviceLogByLocation(loc.locationId, 'Hydrophone', HYDROPHONE_LOG_ACTION_TYPE.HYDROPHONE_STATUS_UPDATE, { zoneId, locationId: loc.locationId, status: 'Inactive', level: 'Zone' }, req.user?.userId, req.user?.userName);
        }
        return res.status(200).json({ success: true, updated });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
};

const markHydrophoneLocationsActiveByZone = async (req, res) => {
    try {
        const { zoneId } = req.params;
        const updated = await markHydrophoneLocationsActiveByZoneIdFromDB(zoneId);
        if (updated.length === 0) {
            return res.status(404).json({ success: false, message: 'No inactive hydrophone locations found for this zone' });
        }
        for (const loc of updated) {
            await sendDeviceLogByLocation(loc.locationId, 'Hydrophone', HYDROPHONE_LOG_ACTION_TYPE.HYDROPHONE_STATUS_UPDATE, { zoneId, locationId: loc.locationId, status: 'Active', level: 'Zone' }, req.user?.userId, req.user?.userName);
        }
        return res.status(200).json({ success: true, updated });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
};

// Farm-local "routine date" for a feeder: today in the farm timezone, rolled back
// a day when the current time is still before the farm's reset time (minutes past
// midnight). Mirrors the getConfig logic in api/feeder-sensor.js.
const getFarmLocalRoutineDate = (timezone, resetTime) => {
    const date = timezone ? convertTZ(new Date(), timezone) : new Date();
    const currentMinutes = date.getHours() * 60 + date.getMinutes();
    if (resetTime && currentMinutes < resetTime) {
        date.setDate(date.getDate() - 1);
    }
    return format(date, 'yyyy-MM-dd');
};

// After a feeder location is (de)activated, any feeder that has a routine assigned
// for the current farm-day (a live_feed.feeder_running_mode row) needs its on-device
// config refreshed so the routine reflects the new active-feeder set. For those
// feeders we also re-sync live_feed.daily_routine_feeder_slots.is_active from the
// parent daily_routine_slots.is_active and the feeder's new status (feederIsActive).
const pushConfigForFeederLocationsWithRoutine = async (locationIds, feederIsActive) => {
    try {
        if (!locationIds.length) return [];
        const targets = await getFeederRoutineConfigTargetsByLocationIdsFromDB(locationIds);
        const deviceIdsToUpdate = [];
        for (const target of targets) {
            if (!target.deviceId) continue;
            const routineDate = getFarmLocalRoutineDate(target.timezone, target.resetTime);
            const withRoutine = await getFeederLocationIdsWithRunningModeFromDB([target.locationId], routineDate);
            if (withRoutine.length > 0) {
                await syncFeederRoutineSlotsActiveStateFromDB([target.locationId], routineDate, feederIsActive);
                deviceIdsToUpdate.push(target.deviceId);
            }
        }
        if (deviceIdsToUpdate.length > 0) {
            await notifyUpdateConfig(deviceIdsToUpdate, 'updateConfig', { deviceType: 'Feeder', action: FEEDER_LOG_ACTION_TYPE.RPC_UPDATE_CONFIGURATION });
        }
        return deviceIdsToUpdate;
    } catch (error) {
        logger.error(`pushConfigForFeederLocationsWithRoutine: ${error.message}`);
        return [];
    }
};

const markFeederLocationActive = async (req, res) => {
    try {
        const { locationId } = req.params;
        const updated = await markFeederLocationActiveByLocationIdFromDB(locationId);
        if (updated.length === 0) {
            return res.status(404).json({ success: false, message: 'No inactive feeder location found for this id' });
        }
        for (const loc of updated) {
            await sendDeviceLogByLocation(loc.locationId, 'Feeder', FEEDER_LOG_ACTION_TYPE.FEEDER_STATUS_UPDATE, { locationId: loc.locationId, status: 'Active', level: 'Location' }, req.user?.userId, req.user?.userName);
        }
        res.status(200).json({ success: true, updated });
        setImmediate(() => pushConfigForFeederLocationsWithRoutine(updated.map(loc => loc.locationId), true));
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
};

const markFeederLocationInactive = async (req, res) => {
    try {
        const { locationId } = req.params;
        const updated = await markFeederLocationInactiveByLocationIdFromDB(locationId);
        if (updated.length === 0) {
            return res.status(404).json({ success: false, message: 'No feeder location found for this id' });
        }
        for (const loc of updated) {
            await sendDeviceLogByLocation(loc.locationId, 'Feeder', FEEDER_LOG_ACTION_TYPE.FEEDER_STATUS_UPDATE, { locationId: loc.locationId, status: 'Inactive', level: 'Location' }, req.user?.userId, req.user?.userName);
        }
        res.status(200).json({ success: true, updated });
        setImmediate(() => pushConfigForFeederLocationsWithRoutine(updated.map(loc => loc.locationId), false));
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
};

const markHydrophoneLocationActive = async (req, res) => {
    try {
        const { locationId } = req.params;
        const updated = await markHydrophoneLocationActiveByLocationIdFromDB(locationId);
        if (updated.length === 0) {
            return res.status(404).json({ success: false, message: 'No inactive hydrophone location found for this id' });
        }
        for (const loc of updated) {
            await sendDeviceLogByLocation(loc.locationId, 'Hydrophone', HYDROPHONE_LOG_ACTION_TYPE.HYDROPHONE_STATUS_UPDATE, { locationId: loc.locationId, status: 'Active', level: 'Location' }, req.user?.userId, req.user?.userName);
        }
        return res.status(200).json({ success: true, updated });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
};

const markHydrophoneLocationInactive = async (req, res) => {
    try {
        const { locationId } = req.params;
        const updated = await markHydrophoneLocationInactiveByLocationIdFromDB(locationId);
        if (updated.length === 0) {
            return res.status(404).json({ success: false, message: 'No hydrophone location found for this id' });
        }
        for (const loc of updated) {
            await sendDeviceLogByLocation(loc.locationId, 'Hydrophone', HYDROPHONE_LOG_ACTION_TYPE.HYDROPHONE_STATUS_UPDATE, { locationId: loc.locationId, status: 'Inactive', level: 'Location' }, req.user?.userId, req.user?.userName);
        }
        return res.status(200).json({ success: true, updated });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
};

deviceProvisioningApiRouter.post('/addDevice', authenticateUser, logUserActivity, addDevice);
deviceProvisioningApiRouter.post('/linkAeratorsToStarter', authenticateUser, logUserActivity, linkAeratorsToStarter);
deviceProvisioningApiRouter.delete('/deleteDevice', authenticateUser, logUserActivity, deleteDevice);
deviceProvisioningApiRouter.post('/restoreDevice', authenticateUser, logUserActivity, restoreDevice);
deviceProvisioningApiRouter.get('/deletedDevices', authenticateUser, getDeletedDevices);
deviceProvisioningApiRouter.put('/pond/:pondId/feeder-locations/inactive', authenticateUser, logUserActivity, markFeederLocationsInactive);
deviceProvisioningApiRouter.put('/pond/:pondId/feeder-locations/active', authenticateUser, logUserActivity, markFeederLocationsActive);
deviceProvisioningApiRouter.put('/zone/:zoneId/feeder-locations/inactive', authenticateUser, logUserActivity, markFeederLocationsInactiveByZone);
deviceProvisioningApiRouter.put('/zone/:zoneId/feeder-locations/active', authenticateUser, logUserActivity, markFeederLocationsActiveByZone);
deviceProvisioningApiRouter.put('/pond/:pondId/hydrophone-locations/inactive', authenticateUser, logUserActivity, markHydrophoneLocationsInactive);
deviceProvisioningApiRouter.put('/pond/:pondId/hydrophone-locations/active', authenticateUser, logUserActivity, markHydrophoneLocationsActive);
deviceProvisioningApiRouter.put('/zone/:zoneId/hydrophone-locations/inactive', authenticateUser, logUserActivity, markHydrophoneLocationsInactiveByZone);
deviceProvisioningApiRouter.put('/zone/:zoneId/hydrophone-locations/active', authenticateUser, logUserActivity, markHydrophoneLocationsActiveByZone);
deviceProvisioningApiRouter.put('/feeder-location/:locationId/inactive', authenticateUser, logUserActivity, markFeederLocationInactive);
deviceProvisioningApiRouter.put('/feeder-location/:locationId/active', authenticateUser, logUserActivity, markFeederLocationActive);
deviceProvisioningApiRouter.put('/hydrophone-location/:locationId/inactive', authenticateUser, logUserActivity, markHydrophoneLocationInactive);
deviceProvisioningApiRouter.put('/hydrophone-location/:locationId/active', authenticateUser, logUserActivity, markHydrophoneLocationActive);
