import express from 'express';
import { logger } from '../interfaces/logger.js';
import { convertTZ, getDayStartEpochUTC } from '../utils.js';
import {
    getFeederHourlyDispensedFeedByPondFromDB,
    getPondHourlyDispensedFeedByModeFromDB,
} from '../interfaces/db/feeder-hourly-dispensed-feed.js';
import {
    buildFeederHourlyDispensedFeedReport,
    buildModeHourlyDispensedFeedReport,
    buildSectorReports,
    buildReportsForSelection,
    renderFeederHourlyDispensedFeedWorkbook,
    renderModeHourlyDispensedFeedFlatWorkbook,
    attachDayFeedTotals,
} from '../interfaces/reports/feeder-hourly-dispensed-feed-report.js';
import {
    buildTotalDispensedFeedReport,
    renderTotalDispensedFeedWorkbook,
    buildModewiseTotalDispensedFeedReport,
    renderModewiseTotalDispensedFeedWorkbook,
} from '../interfaces/reports/feeder-total-dispensed-feed-report.js';

const { Router } = express;
export const feederHourlyDispensedFeedApiRouter = Router();

const DEFAULT_WINDOW_MS = 24 * 60 * 60 * 1000;

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

// dateStr + 1 calendar day, as a YYYY-MM-DD string (pure calendar-date
// arithmetic; not timezone-sensitive).
const nextDateString = (dateStr) => {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
};

const localMidnightMs = (dateStr, tz) => (tz
    ? getDayStartEpochUTC(dateStr, tz) * 1000
    : Date.parse(`${dateStr}T00:00:00Z`));

export const resolveDateRange = (startDate, endDate, tz) => {
    const now = tz ? convertTZ(new Date(), tz) : new Date();

    let end;
    if (endDate && DATE_ONLY_RE.test(endDate)) {
        end = new Date(localMidnightMs(nextDateString(endDate), tz) - 1);
    } else {
        end = endDate ? new Date(endDate) : now;
    }

    let start;
    if (startDate && DATE_ONLY_RE.test(startDate)) {
        start = new Date(localMidnightMs(startDate, tz));
    } else {
        start = startDate ? new Date(startDate) : new Date(end.getTime() - DEFAULT_WINDOW_MS);
    }

    return { start, end };
};

const isValidDate = (d) => d instanceof Date && !Number.isNaN(d.getTime());
const bucketKey = (bucket) => (bucket instanceof Date ? bucket.toISOString() : String(bucket));
const groupFeederRows = (rows) => {
    const byFeeder = new Map();
    for (const row of rows) {
        if (!byFeeder.has(row.feederLocationId)) {
            byFeeder.set(row.feederLocationId, { feederLocationId: row.feederLocationId, pondId: row.pondId, buckets: new Map() });
        }
        const feeder = byFeeder.get(row.feederLocationId);
        const key = bucketKey(row.bucket);
        if (!feeder.buckets.has(key)) {
            feeder.buckets.set(key, { bucket: key, totalDispensedFeed: 0, modes: [] });
        }
        const bucketEntry = feeder.buckets.get(key);
        bucketEntry.modes.push({ operationMode: row.operationMode, totalEsf: row.totalEsf });
        bucketEntry.totalDispensedFeed = Math.round((bucketEntry.totalDispensedFeed + Number(row.totalEsf)) * 100) / 100;
    }
    return Array.from(byFeeder.values(), (feeder) => ({
        feederLocationId: feeder.feederLocationId,
        pondId: feeder.pondId,
        buckets: Array.from(feeder.buckets.values()),
    }));
};

export const groupPondRows = (modeRows) => {
    const byBucket = new Map();
    for (const row of modeRows) {
        const key = bucketKey(row.bucket);
        if (!byBucket.has(key)) {
            byBucket.set(key, { bucket: key, pondDispensedFeed: 0, modes: [] });
        }
        const bucketEntry = byBucket.get(key);
        bucketEntry.modes.push({ operationMode: row.operationMode, totalEsf: row.totalEsf });
        bucketEntry.pondDispensedFeed = Math.round((bucketEntry.pondDispensedFeed + Number(row.totalEsf)) * 100) / 100;
    }
    return Array.from(byBucket.values()).sort((a, b) => new Date(a.bucket) - new Date(b.bucket));
};

const getFeederHourlyDispensedFeed = async (req, res) => {
    try {
        const { pondId, startDate, endDate } = req.query;
        const { tz } = req.headers;
        if (!pondId) {
            return res.status(400).json({ error: 'Missing required query param: pondId' });
        }

        const { start, end } = resolveDateRange(startDate, endDate, tz);
        if (!isValidDate(start) || !isValidDate(end)) {
            return res.status(400).json({ error: 'Invalid startDate/endDate' });
        }

        const rows = await getFeederHourlyDispensedFeedByPondFromDB(pondId, start, end);
        return res.status(200).json({
            pondId,
            startDate: start.toISOString(),
            endDate: end.toISOString(),
            feeders: groupFeederRows(rows),
        });
    } catch (error) {
        logger.error(`getFeederHourlyDispensedFeed failed: ${error.message}`);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

const getPondHourlyDispensedFeed = async (req, res) => {
    try {
        const { pondId, startDate, endDate } = req.query;
        const { tz } = req.headers;
        if (!pondId) {
            return res.status(400).json({ error: 'Missing required query param: pondId' });
        }

        const { start, end } = resolveDateRange(startDate, endDate, tz);
        if (!isValidDate(start) || !isValidDate(end)) {
            return res.status(400).json({ error: 'Invalid startDate/endDate' });
        }

        const modeRows = await getPondHourlyDispensedFeedByModeFromDB(pondId, start, end);

        return res.status(200).json({
            pondId,
            startDate: start.toISOString(),
            endDate: end.toISOString(),
            buckets: groupPondRows(modeRows),
        });
    } catch (error) {
        logger.error(`getPondHourlyDispensedFeed failed: ${error.message}`);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 92;

const validateExcelParams = ({ pondId, sectorId, startDate, endDate }) => {
    if (!pondId && !sectorId) return 'Missing required query param: pondId or sectorId';
    if (pondId && sectorId) return 'Pass either pondId or sectorId, not both';
    if (!DATE_RE.test(startDate || '') || !DATE_RE.test(endDate || '')) {
        return 'startDate and endDate are required as YYYY-MM-DD';
    }
    if (startDate > endDate) return 'startDate must not be after endDate';
    // Bounded so one request can't pivot an unbounded number of hour rows.
    const spanDays = Math.round((Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86_400_000) + 1;
    if (spanDays > MAX_RANGE_DAYS) return `Date range too large: ${spanDays} days (max ${MAX_RANGE_DAYS})`;
    return null;
};

// Shared handler for both workbook variants -- they differ only in which
// builder produces the model and how the download is named.
const sendWorkbook = async (req, res, { build, slug, logLabel }) => {
    try {
        const { pondId, sectorId, startDate, endDate } = req.query;
        const invalid = validateExcelParams({ pondId, sectorId, startDate, endDate });
        if (invalid) return res.status(400).json({ error: invalid });

        let reports;
        let label;
        if (sectorId) {
            const sector = await buildSectorReports(build, { sectorId, startDate, endDate });
            if (!sector) {
                return res.status(404).json({ error: `No ponds with active feeders found for sector ${sectorId}` });
            }
            reports = sector.reports;
            label = sector.sectorName;
        } else {
            const report = await build({ pondId, startDate, endDate });
            if (!report) {
                return res.status(404).json({ error: `No active feeders found for pond ${pondId}` });
            }
            reports = [report];
            label = report.pondName;
        }

        const buffer = await renderFeederHourlyDispensedFeedWorkbook(reports);
        const safeLabel = String(label).replace(/[^A-Za-z0-9_-]/g, '_');
        const filename = `${slug}_${safeLabel}_${startDate}_to_${endDate}.xlsx`;

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', buffer.byteLength);
        return res.status(200).end(Buffer.from(buffer));
    } catch (error) {
        logger.error(`${logLabel} failed: ${error.message}`);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

const getFeederHourlyDispensedFeedExcel = (req, res) => sendWorkbook(req, res, {
    build: buildFeederHourlyDispensedFeedReport,
    slug: 'feeder-hourly-dispensed-feed',
    logLabel: 'getFeederHourlyDispensedFeedExcel',
});

const getModeHourlyDispensedFeedExcel = (req, res) => sendWorkbook(req, res, {
    build: buildModeHourlyDispensedFeedReport,
    slug: 'modewise-hourly-dispensed-feed',
    logLabel: 'getModeHourlyDispensedFeedExcel',
});

const parseIdList = (value) => (value ? String(value).split(',').map((s) => s.trim()).filter(Boolean) : []);

const validateExcelParamsV2 = ({ pondIds, sectorIds, farmId, startDate, endDate }) => {
    const selectorCount = [pondIds.length > 0, sectorIds.length > 0, Boolean(farmId)].filter(Boolean).length;
    if (selectorCount === 0) return 'Missing required query param: pondIds, sectorIds, or farmId';
    if (selectorCount > 1) return 'Pass only one of pondIds, sectorIds, or farmId';
    if (!DATE_RE.test(startDate || '') || !DATE_RE.test(endDate || '')) {
        return 'startDate and endDate are required as YYYY-MM-DD';
    }
    if (startDate > endDate) return 'startDate must not be after endDate';
    const spanDays = Math.round((Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86_400_000) + 1;
    if (spanDays > MAX_RANGE_DAYS) return `Date range too large: ${spanDays} days (max ${MAX_RANGE_DAYS})`;
    return null;
};

// v2: pondIds / sectorIds (comma-separated) / farmId -- exactly one selector,
// all ponds it resolves to land on one workbook.
const sendWorkbookV2 = async (req, res, { build, slug, logLabel, render = renderFeederHourlyDispensedFeedWorkbook, enrich }) => {
    try {
        const { startDate, endDate, farmId } = req.query;
        const pondIds = parseIdList(req.query.pondIds);
        const sectorIds = parseIdList(req.query.sectorIds);
        const invalid = validateExcelParamsV2({ pondIds, sectorIds, farmId, startDate, endDate });
        if (invalid) return res.status(400).json({ error: invalid });

        const selection = await buildReportsForSelection(build, { pondIds, sectorIds, farmId, startDate, endDate });
        if (!selection) {
            return res.status(404).json({ error: 'No active feeders found for the given selection' });
        }

        if (enrich) await enrich(selection.reports, { startDate, endDate, tz: req.headers.tz || '' });
        const buffer = await render(selection.reports);
        const safeLabel = String(selection.label).replace(/[^A-Za-z0-9_-]/g, '_');
        const filename = `${slug}_${safeLabel}_${startDate}_to_${endDate}.xlsx`;

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', buffer.byteLength);
        return res.status(200).end(Buffer.from(buffer));
    } catch (error) {
        logger.error(`${logLabel} failed: ${error.message}`);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

const getFeederHourlyDispensedFeedExcelV2 = (req, res) => sendWorkbookV2(req, res, {
    build: buildFeederHourlyDispensedFeedReport,
    slug: 'feeder-hourly-dispensed-feed',
    logLabel: 'getFeederHourlyDispensedFeedExcelV2',
});

const getModeHourlyDispensedFeedExcelV2 = (req, res) => sendWorkbookV2(req, res, {
    build: buildModeHourlyDispensedFeedReport,
    slug: 'modewise-hourly-dispensed-feed',
    logLabel: 'getModeHourlyDispensedFeedExcelV2',
    // One flat, filterable sheet: Date / Hour / Pond / per-mode kg / hour total.
    render: renderModeHourlyDispensedFeedFlatWorkbook,
    // Day-level manual feed + day total, merged per pond-day on the sheet.
    enrich: attachDayFeedTotals,
});

// Total (not hourly) dispensed feed per pond over [startDate, endDate],
// sourced from iot.feeder_readings_timewise_agg_sync and grouped by sector --
// same pondIds/sectorIds/farmId selector as the v2 workbooks above, but a
// different underlying table/grain so it gets its own builder/renderer.
const getTotalDispensedFeedExcel = async (req, res) => {
    try {
        const { startDate, endDate, farmId } = req.query;
        const pondIds = parseIdList(req.query.pondIds);
        const sectorIds = parseIdList(req.query.sectorIds);
        const invalid = validateExcelParamsV2({ pondIds, sectorIds, farmId, startDate, endDate });
        if (invalid) return res.status(400).json({ error: invalid });

        const report = await buildTotalDispensedFeedReport({ pondIds, sectorIds, farmId, startDate, endDate });
        if (!report) {
            return res.status(404).json({ error: 'No ponds found for the given selection' });
        }

        const buffer = await renderTotalDispensedFeedWorkbook(report);
        const safeLabel = String(report.farmName || 'Selected_Ponds').replace(/[^A-Za-z0-9_-]/g, '_');
        const filename = `total-dispensed-feed_${safeLabel}_${startDate}_to_${endDate}.xlsx`;

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', buffer.byteLength);
        return res.status(200).end(Buffer.from(buffer));
    } catch (error) {
        logger.error(`getTotalDispensedFeedExcel failed: ${error.message}`);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

// Same selector as /excel-total, but one sheet per date with each pond's
// dispensed feed split by mode plus that day's total -- figures from
// getTotalFeedDispensedByModeData (GET /api/feeder/getTotalFeedDispensedByMode).
const getModewiseTotalDispensedFeedExcel = async (req, res) => {
    try {
        const { startDate, endDate, farmId } = req.query;
        const { tz = '' } = req.headers;
        const pondIds = parseIdList(req.query.pondIds);
        const sectorIds = parseIdList(req.query.sectorIds);
        const invalid = validateExcelParamsV2({ pondIds, sectorIds, farmId, startDate, endDate });
        if (invalid) return res.status(400).json({ error: invalid });

        const report = await buildModewiseTotalDispensedFeedReport({ pondIds, sectorIds, farmId, startDate, endDate, tz });
        if (!report) {
            return res.status(404).json({ error: 'No ponds found for the given selection' });
        }

        const buffer = await renderModewiseTotalDispensedFeedWorkbook(report);
        const safeLabel = String(report.farmName || 'Selected_Ponds').replace(/[^A-Za-z0-9_-]/g, '_');
        const filename = `modewise-total-dispensed-feed_${safeLabel}_${startDate}_to_${endDate}.xlsx`;

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', buffer.byteLength);
        return res.status(200).end(Buffer.from(buffer));
    } catch (error) {
        logger.error(`getModewiseTotalDispensedFeedExcel failed: ${error.message}`);
        return res.status(500).json({ error: 'Internal server error' });
    }
};

feederHourlyDispensedFeedApiRouter.get('/feeder', getFeederHourlyDispensedFeed);
feederHourlyDispensedFeedApiRouter.get('/pond', getPondHourlyDispensedFeed);
feederHourlyDispensedFeedApiRouter.get('/excel', getFeederHourlyDispensedFeedExcel);
feederHourlyDispensedFeedApiRouter.get('/excel-modewise', getModeHourlyDispensedFeedExcel);
feederHourlyDispensedFeedApiRouter.get('/excel/v2', getFeederHourlyDispensedFeedExcelV2);
feederHourlyDispensedFeedApiRouter.get('/excel-modewise/v2', getModeHourlyDispensedFeedExcelV2);
feederHourlyDispensedFeedApiRouter.get('/excel-total', getTotalDispensedFeedExcel);
feederHourlyDispensedFeedApiRouter.get('/excel-total-modewise', getModewiseTotalDispensedFeedExcel);
