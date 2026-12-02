import express from 'express';
import { insertReconnectionReportToDB, getReconnectionSummariesByFarm, getReconnectionSummariesByLocation, getHydrophoneOnlineStatusByFarm, getHydrophoneStatusDashboard } from '../interfaces/db/device-reconnection.js';

export const deviceReconnectionApiRouter = express.Router();

const createReconnectionReport = async (request, response) => {
    const { device_id, reported_at, date, summary, events } = request.body;

    if (!device_id || !reported_at || !date) {
        return response.status(400).json({
            success: false,
            error: 'Missing required fields: device_id, reported_at, date'
        });
    }

    try {
        const data = await insertReconnectionReportToDB({ device_id, reported_at, date, summary, events });
        response.status(201).json({ success: true, data });
    } catch (error) {
        response.status(500).json({ success: false, error: error.message });
    }
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const getReconnectionSummaries = async (request, response) => {
    const { farmId, startDate, endDate } = request.query;

    if (!farmId || !startDate || !endDate) {
        return response.status(400).json({
            success: false,
            error: 'Missing required query params: farmId, startDate, endDate',
        });
    }

    if (!DATE_RE.test(startDate) || !DATE_RE.test(endDate)) {
        return response.status(400).json({
            success: false,
            error: 'startDate and endDate must be in YYYY-MM-DD format',
        });
    }

    if (startDate > endDate) {
        return response.status(400).json({
            success: false,
            error: 'startDate must be on or before endDate',
        });
    }

    try {
        const data = await getReconnectionSummariesByFarm({
            farm_id:    farmId,
            start_date: startDate,
            end_date:   endDate,
        });
        response.status(200).json({ success: true, data });
    } catch (error) {
        response.status(500).json({ success: false, error: error.message });
    }
};

const getReconnectionSummariesForLocation = async (request, response) => {
    const { locationId, startDate, endDate } = request.query;

    if (!locationId || !startDate || !endDate) {
        return response.status(400).json({
            success: false,
            error: 'Missing required query params: locationId, startDate, endDate',
        });
    }

    if (!DATE_RE.test(startDate) || !DATE_RE.test(endDate)) {
        return response.status(400).json({
            success: false,
            error: 'startDate and endDate must be in YYYY-MM-DD format',
        });
    }

    if (startDate > endDate) {
        return response.status(400).json({
            success: false,
            error: 'startDate must be on or before endDate',
        });
    }

    try {
        const data = await getReconnectionSummariesByLocation({
            location_id: locationId,
            start_date:  startDate,
            end_date:    endDate,
        });
        response.status(200).json({ success: true, data });
    } catch (error) {
        response.status(500).json({ success: false, error: error.message });
    }
};

const getHydrophoneOnlineStatus = async (request, response) => {
    const { farmId } = request.query;

    if (!farmId) {
        return response.status(400).json({ success: false, error: 'Missing required query param: farmId' });
    }

    try {
        const data = await getHydrophoneOnlineStatusByFarm(farmId);
        response.status(200).json({ success: true, data });
    } catch (error) {
        response.status(500).json({ success: false, error: error.message });
    }
};

const VALID_BUCKETS = new Set(['1 minute', '5 minutes', '10 minutes', '15 minutes', '30 minutes', '1 hour']);

const getStatusDashboard = async (request, response) => {
    const { farmId, bucket = '5 minutes', from, to } = request.query;

    if (!farmId || !from || !to) {
        return response.status(400).json({
            success: false,
            error: 'Missing required query params: farmId, from, to',
        });
    }

    if (isNaN(Date.parse(from)) || isNaN(Date.parse(to))) {
        return response.status(400).json({
            success: false,
            error: 'from and to must be valid ISO datetime strings',
        });
    }

    if (new Date(from) > new Date(to)) {
        return response.status(400).json({ success: false, error: 'from must be before to' });
    }

    if (!VALID_BUCKETS.has(bucket)) {
        return response.status(400).json({
            success: false,
            error: `Invalid bucket. Allowed: ${[...VALID_BUCKETS].join(', ')}`,
        });
    }

    try {
        const rows = await getHydrophoneStatusDashboard({ farm_id: farmId, bucket, from, to });

        const deviceDetail = (r) => ({
            device_id:              r.device_id,
            location_name:          r.location_name,
            pond_id:                r.pond_id,
            pond_name:              r.pond_name,
            zone_id:                r.zone_id,
            zone_name:              r.zone_name,
            hydrophone_location_id: r.hydrophone_location_id,
        });

        const bucketMap = new Map();

        for (const row of rows) {
            const key = row.bucket.toISOString();
            if (!bucketMap.has(key)) {
                bucketMap.set(key, {
                    current_bucket:      row.bucket,
                    bucket,
                    total_device_count:  0,
                    total_online_count:  0,
                    total_offline_count: 0,
                    offline_to_online:   { count: 0, devices: [] },
                    online_to_offline:   { count: 0, devices: [] },
                });
            }

            const entry = bucketMap.get(key);
            entry.total_device_count++;
            if (row.is_online) entry.total_online_count++;
            else entry.total_offline_count++;

            if (row.transitioned_to_online) {
                entry.offline_to_online.count++;
                entry.offline_to_online.devices.push(deviceDetail(row));
            }
            if (row.transitioned_to_offline) {
                entry.online_to_offline.count++;
                entry.online_to_offline.devices.push(deviceDetail(row));
            }
        }

        response.status(200).json({ success: true, data: Array.from(bucketMap.values()) });
    } catch (error) {
        response.status(500).json({ success: false, error: error.message });
    }
};

deviceReconnectionApiRouter.post('/report', createReconnectionReport);
deviceReconnectionApiRouter.get('/summaries', getReconnectionSummaries);
deviceReconnectionApiRouter.get('/summaries/by-location', getReconnectionSummariesForLocation);
deviceReconnectionApiRouter.get('/online-status', getHydrophoneOnlineStatus);
deviceReconnectionApiRouter.get('/status-dashboard', getStatusDashboard);
