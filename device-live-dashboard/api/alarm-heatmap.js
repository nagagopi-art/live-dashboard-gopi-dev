// Data source for the feeder alarm heatmap page (static/alarm-heatmap.html).
//
//   GET /api/alarm-heatmap/farms[?server=omarsa]
//        -> active farms of the servers in NEXTVUE_SERVER_BASE_URLS (nextvue + omarsa), or of only
//           the given server, each tagged with its serverName. The list comes from NextVue's
//           aggregated /api/stats/active-farms, which already fans out to the other servers;
//           farms of servers not in NEXTVUE_SERVER_BASE_URLS (Jazadco) are left out.
//   GET /api/alarm-heatmap/alarms?server=omarsa&farmIds=id1,id2&startDate=YYYY-MM-DD&endDate=YYYY-MM-DD
//        -> critical feeder alarms of those farms (all of that server's active farms when farmIds
//           is omitted), without the Empty or Blocked Hopper and FDS Communication Fault categories. Each farm is queried in its own Farm.timezone, from its local startDate
//           00:00 to endDate 23:59:59, and its times come back in that timezone. Rows use the
//           alarm-history export's column names plus Farm (Ticket ID, Farm, Device, Pond, Category,
//           Occurred At, ...) so the page parses them the same way it parses the Excel export.
//           A farm whose query fails is reported under farms[] with status 'error' instead of
//           failing the whole request. Add stream=1 for newline-delimited JSON progress lines
//           ({"type":"progress","percent":N,"step":"...","until":M}) and then the result.
//
// Alarms come from the existing /api/alarms/farm-range on the farm's own server, since alarms
// live in each server's own Postgres.
// Every request needs the static token from ALARM_HEATMAP_API_TOKEN in the x-api-token
// header (or Authorization: Bearer <token>).

import express from 'express';
import crypto from 'crypto';
import fetch from 'node-fetch';
import moment from 'moment-timezone';
import { logger } from '../interfaces/logger.js';
import { NEXTVUE_SERVER_BASE_URLS, SENSOR_TYPE, IOM_FEEDER_CATEGORY } from '../enum.js';

const { Router } = express;
export const alarmHeatmapRouter = Router();

const REMOTE_TIMEOUT_MS = 70000;
const DEFAULT_TIMEZONE = 'America/Guayaquil';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const FARM_CONCURRENCY = 4;
// Categories left out of the heatmap, excluded in farm-range's SQL via excludeCategories.
const EXCLUDED_CATEGORIES = [
    IOM_FEEDER_CATEGORY.EMPTY_BLOCKED_HOPPER,
    IOM_FEEDER_CATEGORY.FDS_COMMUNICATION_FAULT,
];

const tokenMatches = (given, expected) => {
    const a = Buffer.from(String(given));
    const b = Buffer.from(String(expected));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const requireStaticToken = (req, res, next) => {
    const expected = process.env.ALARM_HEATMAP_API_TOKEN;
    if (!expected) {
        logger.error('ALARM_HEATMAP_API_TOKEN is not set');
        return res.status(503).json({ status: 'error', message: 'API token is not configured on this server' });
    }
    const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const given = req.headers['x-api-token'] || bearer;
    if (!given || !tokenMatches(given, expected)) {
        return res.status(401).json({ status: 'error', message: 'Invalid or missing API token' });
    }
    return next();
};

const fetchJson = async (url, headers = {}) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REMOTE_TIMEOUT_MS);
    try {
        const r = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json', ...headers } });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return await r.json();
    } catch (err) {
        throw new Error(ctrl.signal.aborted ? `timed out after ${REMOTE_TIMEOUT_MS}ms` : err.message);
    } finally {
        clearTimeout(timer);
    }
};

// Active farms of the NEXTVUE_SERVER_BASE_URLS servers, from NextVue's aggregated active-farms.
// Throws when NextVue can't be reached, so callers can report it.
const fetchActiveFarms = async () => {
    const startedAt = Date.now();
    const body = await fetchJson(`${NEXTVUE_SERVER_BASE_URLS.nextvue}/api/stats/active-farms`);
    if (!Array.isArray(body?.farms)) throw new Error('response has no farms array');
    logger.info(`alarm-heatmap active farms -> ${body.farms.length} (${Date.now() - startedAt}ms)`);
    return body.farms
        .filter(farm => NEXTVUE_SERVER_BASE_URLS[farm.serverName])
        .map(farm => ({
            farmId: farm.farmId,
            name: (farm.name || '').trim(),
            timezone: farm.timezone || null,
            location: farm.location || null,
            serverName: farm.serverName,
            activePonds: farm.activePonds,
            totalPonds: farm.totalPonds,
            feeders: farm.sensors?.feeder ?? null,
        }));
};

// 4008 -> "1h 6m", 2929 -> "48m 49s", like the alarm-history export's Duration column.
const formatDuration = (seconds) => {
    const s = Math.max(0, Math.round(Number(seconds) || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    if (h) return `${h}h ${m}m`;
    if (m) return `${m}m ${sec}s`;
    return `${sec}s`;
};

const formatLocal = (value, timezone) => (value ? moment(value).tz(timezone).format('YYYY-MM-DD HH:mm') : '');

const joinTexts = (items, key) => (Array.isArray(items) ? items.map(i => i?.[key]).filter(Boolean).join('; ') : '');

// /api/alarms/farm-range row -> alarm-history export row. Times are farm-local wall clock.
const toExportRow = (alarm, timezone) => ({
    'Ticket ID': alarm.id,
    'Farm': (alarm.farmName || '').trim(),
    'Device': `${alarm.sensorLocationName || ''}\n${alarm.deviceId || ''}`,
    'Pond': (alarm.pondName || '').trim(),
    'Motor': alarm.motorType !== null && alarm.motorType !== undefined ? `M${alarm.motorType}` : '',
    'Severity': alarm.severity || '',
    'Category': alarm.category || 'Unknown',
    'Sub Category': alarm.subCategory || '',
    'Occurred At': formatLocal(alarm.alarmOccurredAt, timezone),
    'Duration': alarm.durationSeconds !== null && alarm.durationSeconds !== undefined ? formatDuration(alarm.durationSeconds) : '',
    'Status': alarm.isAlarmResolved ? 'Resolved' : 'Open',
    'Resolved At': alarm.isAlarmResolved ? formatLocal(alarm.resolvedAt, timezone) : '',
    'Resolved By': alarm.resolvedBy || '',
    'Findings': joinTexts(alarm.findings, 'findingText'),
    'Solutions': joinTexts(alarm.solutions, 'solutionText'),
    'FDC Reset Trigger': alarm.fdcRstTriggerReason || '',
    'FDC Restart Reason': alarm.fdcRestartReason || '',
});

const getAlarmHeatmapFarms = async (req, res) => {
    const { server } = req.query;
    if (server && !NEXTVUE_SERVER_BASE_URLS[server]) {
        return res.status(400).json({ status: 'error', message: `server must be one of: ${Object.keys(NEXTVUE_SERVER_BASE_URLS).join(', ')}` });
    }
    try {
        const farms = (await fetchActiveFarms())
            .filter(farm => !server || farm.serverName === server)
            .sort((a, b) => a.serverName.localeCompare(b.serverName)
                || a.name.localeCompare(b.name, undefined, { numeric: true }));
        return res.status(200).json({
            status: 'success',
            servers: Object.keys(NEXTVUE_SERVER_BASE_URLS),
            count: farms.length,
            farms,
        });
    } catch (err) {
        logger.error(`getAlarmHeatmapFarms failed: ${err.message}`);
        return res.status(502).json({ status: 'error', message: `Could not fetch active farms: ${err.message}` });
    }
};

// One farm's critical feeder alarms in its own timezone, never throwing.
const fetchFarmAlarms = async (baseUrl, farm, startDate, endDate) => {
    const query = new URLSearchParams({
        farmId: farm.farmId,
        sensorType: SENSOR_TYPE.FEEDER,
        severity: 'critical',
        excludeCategories: EXCLUDED_CATEGORIES.join(','),
        startDateTime: `${startDate}T00:00:00`,
        endDateTime: `${endDate}T23:59:59`,
    });
    const startedAt = Date.now();
    try {
        const alarms = await fetchJson(`${baseUrl}/api/alarms/farm-range?${query}`, { tz: farm.timezone });
        if (!Array.isArray(alarms)) throw new Error('farm-range response is not an array');
        logger.info(`alarm-heatmap alarms ${farm.farmId} ${startDate}..${endDate} -> ${alarms.length} (${Date.now() - startedAt}ms)`);
        return { ...farm, status: 'ok', count: alarms.length, rows: alarms.map(alarm => toExportRow(alarm, farm.timezone)) };
    } catch (err) {
        logger.error(`alarm-heatmap alarms ${farm.farmId} failed after ${Date.now() - startedAt}ms: ${err.message}`);
        return { ...farm, status: 'error', error: err.message, count: 0, rows: [] };
    }
};

// Critical alarms of the given farms (every active farm of the server when farmIds is empty).
// onProgress(percent, step, until) is called as farms finish; `until` is where the percent
// will be once the current step is done, so the page can ease towards it meanwhile.
const buildAlarmReport = async ({ server, farmIds, startDate, endDate, days }, onProgress = () => {}) => {
    const baseUrl = NEXTVUE_SERVER_BASE_URLS[server];

    // NextVue's active-farm list supplies each farm's name and timezone.
    onProgress(0, 'Fetching active farms', 5);
    const activeFarms = await fetchActiveFarms();
    const farmsById = new Map(activeFarms.filter(farm => farm.serverName === server).map(farm => [farm.farmId, farm]));
    const farms = (farmIds.length ? farmIds : [...farmsById.keys()]).map(farmId => {
        const farm = farmsById.get(farmId);
        return {
            farmId,
            name: farm?.name || null,
            timezone: farm?.timezone && moment.tz.zone(farm.timezone) ? farm.timezone : DEFAULT_TIMEZONE,
        };
    });

    const percentAfter = (done) => (farms.length ? Math.round(5 + (95 * done) / farms.length) : 100);
    const results = [];
    for (let k = 0; k < farms.length; k += FARM_CONCURRENCY) {
        const batch = farms.slice(k, k + FARM_CONCURRENCY);
        onProgress(percentAfter(results.length), `Fetching alarms: ${results.length} of ${farms.length} farms done`, percentAfter(results.length + batch.length));
        await Promise.all(batch.map(async (farm) => {
            const result = await fetchFarmAlarms(baseUrl, farm, startDate, endDate);
            results.push(result);
            onProgress(percentAfter(results.length), `Fetching alarms: ${results.length} of ${farms.length} farms done`, percentAfter(Math.min(farms.length, k + batch.length)));
        }));
    }
    const order = new Map(farms.map((farm, i) => [farm.farmId, i]));
    results.sort((a, b) => order.get(a.farmId) - order.get(b.farmId));
    const alarms = results.flatMap(r => r.rows);

    return {
        status: 'success',
        server,
        startDate,
        endDate,
        days,
        count: alarms.length,
        farms: results.map(({ rows, ...farm }) => farm),
        alarms,
    };
};

const getAlarmHeatmapAlarms = async (req, res) => {
    const { server, startDate, endDate } = req.query;
    if (!NEXTVUE_SERVER_BASE_URLS[server]) {
        return res.status(400).json({ status: 'error', message: `server must be one of: ${Object.keys(NEXTVUE_SERVER_BASE_URLS).join(', ')}` });
    }
    if (!DATE_RE.test(startDate || '') || !DATE_RE.test(endDate || '')) {
        return res.status(400).json({ status: 'error', message: 'startDate and endDate (YYYY-MM-DD) are required' });
    }
    const days = moment(endDate).diff(moment(startDate), 'days') + 1;
    if (days < 1) {
        return res.status(400).json({ status: 'error', message: 'endDate must be on or after startDate' });
    }
    const farmIds = [...new Set(String(req.query.farmIds || '').split(',').map(id => id.trim()).filter(Boolean))];
    const params = { server, farmIds, startDate, endDate, days };

    // stream=1: newline-delimited JSON, {"type":"progress","percent":N,"step":"...","until":M} lines
    // while farms are fetched, then {"type":"result","data":{...}} or {"type":"error","error":"..."}.
    if (req.query.stream === '1' || req.query.stream === 'true') {
        res.set({ 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
        res.flushHeaders();
        const send = (line) => res.write(`${JSON.stringify(line)}\n`);
        try {
            const report = await buildAlarmReport(params, (percent, step, until) => send({ type: 'progress', percent, step, until }));
            send({ type: 'result', data: report });
        } catch (err) {
            logger.error(`getAlarmHeatmapAlarms failed: ${err.message}`);
            send({ type: 'error', error: err.message });
        }
        return res.end();
    }
    try {
        return res.status(200).json(await buildAlarmReport(params));
    } catch (err) {
        logger.error(`getAlarmHeatmapAlarms failed: ${err.message}`);
        return res.status(502).json({ status: 'error', message: `Could not fetch alarms: ${err.message}` });
    }
};

alarmHeatmapRouter.use(requireStaticToken);
alarmHeatmapRouter.get('/farms', getAlarmHeatmapFarms);
alarmHeatmapRouter.get('/alarms', getAlarmHeatmapAlarms);
