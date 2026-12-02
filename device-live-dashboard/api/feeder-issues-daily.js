// Read-back APIs for the four durable "Feeder Issues Summary" snapshot
// tables that workers/cron/feeder-issues-summary-whatsapp.js writes each day
// (persistDaily):
//
//   GET /api/stats/feeder-issues-summary-daily?date=YYYY-MM-DD
//        -> iot.feeder_issues_summary_daily rows (one per farm) for that date
//
//   GET /api/stats/cycle-fail-reasons-daily?date=YYYY-MM-DD
//        -> iot.device_cycle_fail_reason_daily rows for that date, grouped by
//           farm, each farm carrying its Category-A device list
//
//   GET /api/stats/cat-a-devices?date=YYYY-MM-DD&farmId=X
//        -> the same device list scoped to one farm; farmId is required.
//
//   GET /api/stats/cat-b-devices?date=YYYY-MM-DD&farmId=X
//        -> iot.device_cat_b_reason_daily rows for that farm/date, grouped by
//           feeder location with a per-location category+count breakdown.
//           Not excluded against Category-A (see getCatBDevices comment) —
//           farmId is required.
//
//   GET /api/stats/empty-hoppers-daily?date=YYYY-MM-DD&farmId=X
//        -> iot.device_empty_hopper_daily rows for that date, grouped by farm
//           (or scoped to one farm when farmId is given — optional here,
//           unlike /cat-a-devices and /cat-b-devices), each device with its
//           own daily peak empty_cycles count. Not an alarm/exception event
//           (unlike Cat B) — just a threshold on that reading.
//
//   GET /api/stats/cat-b-category-counts-daily?date=YYYY-MM-DD&farmId=X
//        -> the same iot.device_cat_b_reason_daily rows as /cat-b-devices,
//           but grouped by category instead of by feeder location — fleet-
//           wide (every farm) unless farmId narrows it to one. Counts only
//           (fault name + device count), no device arrays — a "Category-B
//           Faults" list view; drill into one fault's devices via
//           /cat-b-category-devices-daily below.
//
//   GET /api/stats/cat-b-category-devices-daily?date=YYYY-MM-DD&category=X&farmId=Y
//        -> devices behind one Category-B fault (category is that fault's
//           key from the counts endpoint above, e.g. 'fdcRestart') for that
//           report date; category is required, farmId optional.
//
// date defaults to today (UTC). All DB access lives in
// interfaces/db/feeder-issues-daily.js — this file only validates input and
// shapes the response.

import express from 'express';
import { logger } from '../interfaces/logger.js';
import {
    getFeederIssuesSummaryDailyFromDB,
    getCycleFailReasonsDailyFromDB,
    getCatBReasonsDailyFromDB,
    getEmptyHoppersDailyFromDB,
} from '../interfaces/db/feeder-issues-daily.js';

const { Router } = express;
export const feederIssuesDailyRouter = Router();

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const todayUtc = () => new Date().toISOString().slice(0, 10);

const num = (v) => (v === null || v === undefined ? null : Number(v));

// Flat (device, reason) rows -> one entry per device with a reasons[] and a
// totalCount. No farmId/farmName on the device — the caller has already
// established the farm context (top-level for /cat-a-devices, one farm group
// for /cycle-fail-reasons-daily). Shared by both endpoints.
const foldDevicesByReason = (rows) => {
    const byDevice = new Map();
    for (const r of rows) {
        if (!byDevice.has(r.deviceId)) {
            byDevice.set(r.deviceId, {
                deviceId: r.deviceId,
                feederLocationId: r.feederLocationId,
                pondName: r.pondName,
                locationName: r.locationName,
                motorType: num(r.motorType),
                motorTypeLabel: r.motorTypeLabel,
                reasons: [],
                totalCount: 0,
                updatedAt: r.updatedAt,
            });
        }
        const d = byDevice.get(r.deviceId);
        d.reasons.push({
            code: num(r.reasonCode),
            label: r.reasonLabel,
            count: num(r.reasonCount),
            durationSeconds: num(r.durationSeconds),
            // Rolling 15-day total (this reason's count over the 14 days
            // before report_date, plus report_date's own count) — see
            // attachRepeatedDayCounts in
            // workers/cron/feeder-issues-summary-whatsapp.js.
            repeatedCount15d: num(r.repeatedCount15d),
        });
        d.totalCount += Number(r.reasonCount) || 0;
    }
    return Array.from(byDevice.values());
};

// Flat rows (already ordered by farm_name) -> one group per farm, each with
// its folded device list. Rows carry farm_id/farm_name; the devices don't.
const groupByFarm = (rows) => {
    const byFarm = new Map();
    for (const r of rows) {
        if (!byFarm.has(r.farmId)) {
            byFarm.set(r.farmId, { farmId: r.farmId, farmName: r.farmName, rows: [] });
        }
        byFarm.get(r.farmId).rows.push(r);
    }
    return Array.from(byFarm.values()).map(({ farmId, farmName, rows: farmRows }) => {
        const devices = foldDevicesByReason(farmRows);
        return { farmId, farmName, deviceCount: devices.length, devices };
    });
};

// ────────────────────────────────────────────────────────────────────────────
// GET /api/stats/feeder-issues-summary-daily?date=YYYY-MM-DD
// ────────────────────────────────────────────────────────────────────────────
const getFeederIssuesSummaryDaily = async (req, res) => {
    try {
        const date = ISO_DATE.test(req.query?.date || '') ? req.query.date : todayUtc();

        const rows = await getFeederIssuesSummaryDailyFromDB(date);

        const farms = rows.map(r => ({
            farmId: r.farmId,
            farmName: r.farmName,
            serverName: r.serverName,
            timezone: r.timezone,
            resetTime: num(r.resetTime),
            totalFeeders: num(r.totalFeeders),
            activeFeeders: num(r.activeFeeders),
            feedersFed: num(r.feedersFed),
            catA: { count: num(r.catACount), cycles: num(r.catACycles) },
            catASeverity: {
                superCritical: num(r.catASuperCritical),
                critical: num(r.catACritical),
                offline: num(r.offlineCount),
            },
            catB: { count: num(r.catBCount), breakdown: r.catBBreakdown || {} },
            emptyAlarm: { devices: num(r.emptyAlarmDevices), cycles: num(r.emptyAlarmCycles) },
            offline: num(r.offlineCount),
            feedDispensedT: num(r.feedDispensedT),
            feedExpectedT: num(r.feedExpectedT),
            feedEmptyCyclesKg: num(r.feedEmptyCyclesKg),
            updatedAt: r.updatedAt,
        }));

        return res.status(200).json({ date, count: farms.length, farms });
    } catch (err) {
        logger.error(`getFeederIssuesSummaryDaily failed: ${err.message}`);
        return res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
};

// ────────────────────────────────────────────────────────────────────────────
// GET /api/stats/cycle-fail-reasons-daily?date=YYYY-MM-DD
// ────────────────────────────────────────────────────────────────────────────
const getCycleFailReasonsDaily = async (req, res) => {
    try {
        const date = ISO_DATE.test(req.query?.date || '') ? req.query.date : todayUtc();

        const rows = await getCycleFailReasonsDailyFromDB(date);
        const farms = groupByFarm(rows);

        return res.status(200).json({ date, count: farms.length, farms });
    } catch (err) {
        logger.error(`getCycleFailReasonsDaily failed: ${err.message}`);
        return res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
};

// ────────────────────────────────────────────────────────────────────────────
// GET /api/stats/cat-a-devices?date=YYYY-MM-DD&farmId=X   (farmId required)
//
// Category-A ("missed feeding cycle") device list for one farm/day, each with
// its full cycle_fail_reason breakdown — read straight from the persisted
// iot.device_cycle_fail_reason_daily snapshot (which already excludes reason
// 104 and carries pond/location names), not recomputed from iot.feeder_readings.
// ────────────────────────────────────────────────────────────────────────────
const getCatADevices = async (req, res) => {
    try {
        const { farmId } = req.query;
        if (!farmId) {
            return res.status(400).json({ status: 'error', message: 'farmId is required' });
        }
        const date = ISO_DATE.test(req.query?.date || '') ? req.query.date : todayUtc();

        const rows = await getCycleFailReasonsDailyFromDB(date, farmId);
        const devices = foldDevicesByReason(rows);

        return res.status(200).json({
            farmId,
            farmName: rows[0]?.farmName ?? null,
            date,
            count: devices.length,
            devices,
        });
    } catch (err) {
        logger.error(`getCatADevices failed: ${err.message}`);
        return res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
};

// Flat (device, category) rows -> one entry per feeder location (falling
// back to device_id on the rare row with no feederLocationId — see
// queryCatBDeviceDetails), each with a categories[] and a totalCount. Mirrors
// foldDevicesByReason's shape/role, just keyed by feederLocationId instead of
// deviceId per the "group by feeder location" requirement — one location
// should show every category it hit that day as a single row, not one row
// per category.
const foldDevicesByCategory = (rows) => {
    const byLocation = new Map();
    for (const r of rows) {
        const key = r.feederLocationId || r.deviceId;
        if (!byLocation.has(key)) {
            byLocation.set(key, {
                feederLocationId: r.feederLocationId,
                deviceId: r.deviceId,
                pondName: r.pondName,
                locationName: r.locationName,
                categories: [],
                totalCount: 0,
            });
        }
        const d = byLocation.get(key);
        d.categories.push({
            key: r.categoryKey,
            label: r.categoryLabel,
            count: num(r.occurrenceCount),
        });
        d.totalCount += Number(r.occurrenceCount) || 0;
    }
    return Array.from(byLocation.values());
};

// ────────────────────────────────────────────────────────────────────────────
// GET /api/stats/cat-b-devices?date=YYYY-MM-DD&farmId=X   (farmId required)
//
// Category-B ("impacted feeder", device-health/stability issue without a
// missed feeding cycle) devices for one farm/day, grouped by feeder location
// — each with its own category+count breakdown — read straight from the
// persisted iot.device_cat_b_reason_daily snapshot (category_label/pond/
// location names already resolved when that row was written), not
// recomputed from iom.monitoring_alarms. Deliberately NOT excluded against
// that day's Category-A list — the WhatsApp report's own Cat B figure
// (totals.catB.n in workers/cron/feeder-issues-summary-whatsapp.js) doesn't
// exclude it either, so this endpoint's count stays consistent with what the
// report shows rather than reading lower than it for a reason the report
// itself doesn't apply.
// ────────────────────────────────────────────────────────────────────────────
const getCatBDevices = async (req, res) => {
    try {
        const { farmId } = req.query;
        if (!farmId) {
            return res.status(400).json({ status: 'error', message: 'farmId is required' });
        }
        const date = ISO_DATE.test(req.query?.date || '') ? req.query.date : todayUtc();

        const catBRows = await getCatBReasonsDailyFromDB(date, farmId);
        const devices = foldDevicesByCategory(catBRows);

        return res.status(200).json({
            farmId,
            farmName: catBRows[0]?.farmName ?? null,
            date,
            count: devices.length,
            devices,
        });
    } catch (err) {
        logger.error(`getCatBDevices failed: ${err.message}`);
        return res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
};

// ────────────────────────────────────────────────────────────────────────────
// GET /api/stats/cat-b-category-counts-daily?date=YYYY-MM-DD&farmId=X   (farmId optional)
//
// Category-B fault list for a report date — one row per category with its
// distinct device count, no device arrays (that's the point: a light
// payload for a "Category-B Faults" list view, e.g. fault name + count,
// click a fault to drill into its devices via
// /cat-b-category-devices-daily below). Read straight from the persisted
// iot.device_cat_b_reason_daily snapshot, not recomputed from
// iom.monitoring_alarms. Not excluded against Category-A, same reasoning as
// /cat-b-devices (see that handler's comment). Sorted by count descending.
// ────────────────────────────────────────────────────────────────────────────
const getCatBCategoryCountsDaily = async (req, res) => {
    try {
        const { farmId } = req.query;
        const date = ISO_DATE.test(req.query?.date || '') ? req.query.date : todayUtc();

        const rows = await getCatBReasonsDailyFromDB(date, farmId || undefined);

        const byCategory = new Map();
        for (const r of rows) {
            if (!byCategory.has(r.categoryKey)) {
                byCategory.set(r.categoryKey, { key: r.categoryKey, label: r.categoryLabel, deviceIds: new Set() });
            }
            byCategory.get(r.categoryKey).deviceIds.add(`${r.farmId}|${r.deviceId}`);
        }
        const categories = Array.from(byCategory.values())
            .map(({ key, label, deviceIds }) => ({ key, label, count: deviceIds.size }))
            .sort((a, b) => b.count - a.count);

        return res.status(200).json({
            date,
            ...(farmId ? { farmId, farmName: rows[0]?.farmName ?? null } : {}),
            categories,
        });
    } catch (err) {
        logger.error(`getCatBCategoryCountsDaily failed: ${err.message}`);
        return res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
};

// ────────────────────────────────────────────────────────────────────────────
// GET /api/stats/cat-b-category-devices-daily?date=YYYY-MM-DD&category=X&farmId=Y
// (category required, farmId optional)
//
// Devices behind one Category-B fault for a report date — powers the detail
// modal opened by clicking a fault row in /cat-b-category-counts-daily's
// list (Farm Name / Device Name / Device ID / Pond / Repeat Count columns
// map to farmName / locationName / deviceId / pondName / count below).
// `category` is the category key from that list (e.g. 'fdcRestart'), not
// its display label. Sorted by count (repeat count) descending.
// ────────────────────────────────────────────────────────────────────────────
const getCatBCategoryDevicesDaily = async (req, res) => {
    try {
        const { category, farmId } = req.query;
        if (!category) {
            return res.status(400).json({ status: 'error', message: 'category is required' });
        }
        const date = ISO_DATE.test(req.query?.date || '') ? req.query.date : todayUtc();

        const rows = await getCatBReasonsDailyFromDB(date, farmId || undefined, category);
        const devices = rows
            .map(r => ({
                deviceId: r.deviceId,
                farmId: r.farmId,
                farmName: r.farmName,
                feederLocationId: r.feederLocationId,
                locationName: r.locationName,
                pondName: r.pondName,
                count: num(r.occurrenceCount),
            }))
            .sort((a, b) => b.count - a.count);

        return res.status(200).json({
            date,
            category: { key: category, label: rows[0]?.categoryLabel ?? null },
            ...(farmId ? { farmId } : {}),
            count: devices.length,
            devices,
        });
    } catch (err) {
        logger.error(`getCatBCategoryDevicesDaily failed: ${err.message}`);
        return res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
};

// ────────────────────────────────────────────────────────────────────────────
// GET /api/stats/empty-hoppers-daily?date=YYYY-MM-DD&farmId=X   (farmId optional)
//
// Devices flagged for the "Empty Hopper" column — daily peak empty_cycles
// reading exceeding 3. NOT an alarm/exception event (unlike Cat B's
// iom.monitoring_alarms rows) — read straight from the persisted
// iot.device_empty_hopper_daily snapshot (pond/location names already
// resolved when that row was written), not recomputed from
// iot.feeder_readings. farmId scopes to one farm and returns a flat device
// list; omitted, every farm's list comes back grouped by farm (same
// convention as /cycle-fail-reasons-daily).
// ────────────────────────────────────────────────────────────────────────────
const shapeEmptyHopper = (r) => ({
    deviceId: r.deviceId,
    feederLocationId: r.feederLocationId,
    pondName: r.pondName,
    locationName: r.locationName,
    emptyCycles: num(r.emptyCycles),
});

const getEmptyHoppersDaily = async (req, res) => {
    try {
        const { farmId } = req.query;
        const date = ISO_DATE.test(req.query?.date || '') ? req.query.date : todayUtc();

        const rows = await getEmptyHoppersDailyFromDB(date, farmId || undefined);

        if (farmId) {
            return res.status(200).json({
                farmId,
                farmName: rows[0]?.farmName ?? null,
                date,
                count: rows.length,
                devices: rows.map(shapeEmptyHopper),
            });
        }

        const byFarm = new Map();
        for (const r of rows) {
            if (!byFarm.has(r.farmId)) {
                byFarm.set(r.farmId, { farmId: r.farmId, farmName: r.farmName, devices: [] });
            }
            byFarm.get(r.farmId).devices.push(shapeEmptyHopper(r));
        }
        const farms = Array.from(byFarm.values()).map(f => ({ ...f, deviceCount: f.devices.length }));

        return res.status(200).json({ date, count: farms.length, farms });
    } catch (err) {
        logger.error(`getEmptyHoppersDaily failed: ${err.message}`);
        return res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
};

feederIssuesDailyRouter.get('/feeder-issues-summary-daily', getFeederIssuesSummaryDaily);
feederIssuesDailyRouter.get('/cycle-fail-reasons-daily', getCycleFailReasonsDaily);
feederIssuesDailyRouter.get('/cat-a-devices', getCatADevices);
feederIssuesDailyRouter.get('/cat-b-devices', getCatBDevices);
feederIssuesDailyRouter.get('/cat-b-category-counts-daily', getCatBCategoryCountsDaily);
feederIssuesDailyRouter.get('/cat-b-category-devices-daily', getCatBCategoryDevicesDaily);
feederIssuesDailyRouter.get('/empty-hoppers-daily', getEmptyHoppersDaily);
