// Feeder stats, mounted at /api/feeder/stats.
//
// GET /pond-day-summary?pondId=&date=YYYY-MM-DD
//   One pond's feed day: dispensed vs plan, feed by mode, vs yesterday, variance, mode shifts and
//   edits. `date` is optional and defaults to the farm's current feed day.
//
// GET /pond-day-hourly?pondId=&date=YYYY-MM-DD
//   One pond's hourly dispensed feed by mode for one calendar day (local midnight to midnight).
//   Same buckets as GET /api/feeder-hourly-dispensed-feed/pond?startDate=date&endDate=date, each
//   with `zones` -> `feeders`: the feeders that dispensed in that hour, with feed by mode at each level.
//   `date` defaults to the farm's current feed day; the day is cut in the `tz` header's timezone,
//   else the farm's.
//
// GET /pond-day-modewise-feed?pondId=&date=YYYY-MM-DD
//   One pond-day of GET /api/feeder/v2/getModewiseFeedByZonesHourly (same pond/zone fields), with
//   each zone's feeders added: totalFeedDispensed, totalTargetDispensedFeed and feedByModes per feeder.
//   All feed comes from feeder_readings_timewise_agg_sync. `date` (farm day) defaults to the
//   farm's current feed day.
//
// GET /pond-day-routine-logs?pondId=&date=YYYY-MM-DD
//   Every routine log for the pond on that routine date (all zones), oldest first. Same response as
//   GET /api/live_feed/v2/routineTemplateDaily/getRoutineLogs without zoneId.
//
// Feed figures come from getTotalFeedDispensedByModeData (the same calculation as
// GET /api/feeder/getTotalFeedDispensedByMode): dispensed = totalFeedDispensed, by mode =
// feedByModes, planned = maxFeed. Mode shifts and edits come from live_feed.routine_logs.
import express from 'express';
import moment from 'moment-timezone';
import { format } from 'date-fns';
import { logger } from '../interfaces/logger.js';
import { convertTZ } from '../utils.js';
import { getFarmTimezoneAndResetTimeFromDB } from '../interfaces/db/feeder-sensor.js';
import { getPondRoutineLogsFromDB, getPondZonesWithFeedersFromNeo4j, getPondModewiseFeedBySlotFromDB } from '../interfaces/db/feeder-stats.js';
import { getFeederHourlyDispensedFeedByPondFromDB, getPondHourlyDispensedFeedByModeFromDB } from '../interfaces/db/feeder-hourly-dispensed-feed.js';
import { getPondFeederHierarchyFromGraph } from '../interfaces/db/feeder-hourly-dispensed-feed-graph.js';
import { getRoutineLogsFromDB } from '../interfaces/db/live_feed/routine-template-daily-v2.js';
import { buildModewiseFeedByZones, getTotalFeedDispensedByModeData } from './feeder-sensor.js';
import { resolveDateRange, groupPondRows } from './feeder-hourly-dispensed-feed.js';

const { Router } = express;
export const feederStatsApiRouter = Router();

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const EDIT_CATEGORY_BY_ACTION = {
    MODE_SWITCH: 'modeSwitch',
    ZONE_SPLIT: 'modeSwitch',
    SCHEDULE_SLOTS_UPDATED: 'slotEdit',
    ROUTINE_UPDATED: 'controlEdit',
    ROUTINE_TEMPLATE_UPDATED: 'templateChange',
    ROUTINE_CREATION: 'planCreated',
    ROUTINE_DELETED: 'delete',
};
const EDIT_CATEGORIES = [...new Set(Object.values(EDIT_CATEGORY_BY_ACTION))];

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const percentOf = (part, whole) => (whole ? round2((part / whole) * 100) : null);

// Farm-local running date: today in the farm's timezone, rolled back a day while the current time
// is still before the farm's resetTime (same feeding-day boundary as getTotalFeedDispensedByMode).
const getCurrentRunningDate = (timezone, resetTime) => {
    const now = timezone ? convertTZ(new Date(), timezone) : new Date();
    if (resetTime && now.getHours() * 60 + now.getMinutes() < resetTime) now.setDate(now.getDate() - 1);
    return format(now, 'yyyy-MM-dd');
};

const getEdits = (logs) => {
    const categories = logs.map((log) => EDIT_CATEGORY_BY_ACTION[log.action] || 'other');
    const users = [...new Set(logs.map((log) => log.userName).filter(Boolean))]
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    return {
        count: logs.length,
        userCount: users.length,
        users,
        byCategory: Object.fromEntries(EDIT_CATEGORIES.map((c) => [c, categories.filter((x) => x === c).length])),
    };
};

// Every MODE_SWITCH, plus any log whose mode differs from the mode before it. A zone's mode is its
// own last routine's mode, else the pond's; a pond-level routine replaces the zones' modes too.
// Deletes don't change the mode.
const getModeShifts = (logs, timezone) => {
    let pondMode = null;
    const zoneModes = new Map();
    const shifts = [];
    for (const log of logs) {
        if (log.action === 'ROUTINE_DELETED' || !log.mode) continue;
        const fromMode = (log.zoneId && zoneModes.get(log.zoneId)) || pondMode;
        if (log.action === 'MODE_SWITCH' || (fromMode && fromMode !== log.mode)) {
            shifts.push({
                action: log.action,
                level: log.level,
                zoneId: log.zoneId || null,
                zoneName: log.zoneName || null,
                fromMode,
                toMode: log.mode,
                userName: log.userName,
                at: new Date(log.ms).toISOString(),
                localTime: moment.tz(log.ms, timezone).format('HH:mm'),
            });
        }
        if (log.zoneId) {
            zoneModes.set(log.zoneId, log.mode);
        } else {
            pondMode = log.mode;
            zoneModes.clear();
        }
    }
    return { count: shifts.length, shifts };
};

const getPondDaySummary = async (req, res) => {
    try {
        const { pondId, date: requestedDate } = req.query;
        const { tz = '' } = req.headers;
        if (!pondId) return res.status(400).json({ status: 'error', message: 'pondId is required' });
        if (requestedDate && !ISO_DATE.test(requestedDate)) {
            return res.status(400).json({ status: 'error', message: 'date must be YYYY-MM-DD' });
        }

        const { timezone, resetTime } = await getFarmTimezoneAndResetTimeFromDB(null, pondId);
        const currentRunningDate = getCurrentRunningDate(timezone, resetTime);
        const date = requestedDate || currentRunningDate;
        if (date > currentRunningDate) {
            return res.status(400).json({ status: 'error', message: `Date cannot be after the farm's current feed day (${currentRunningDate})` });
        }
        const yesterday = moment.utc(date).subtract(1, 'day').format('YYYY-MM-DD');

        const [feedRows, logs] = await Promise.all([
            getTotalFeedDispensedByModeData({ pondId, startDate: yesterday, endDate: date, tz }),
            getPondRoutineLogsFromDB(pondId, date),
        ]);
        const today = feedRows.find((row) => row.date === date);
        const dispensed = round2(today?.totalFeedDispensed);
        const planned = round2(today?.maxFeed);
        const variance = round2(dispensed - planned);
        const yesterdayFeed = round2(feedRows.find((row) => row.date === yesterday)?.totalFeedDispensed);

        return res.status(200).json({
            status: 'success',
            dispensed: {
                total: dispensed,
                planned,
                percentOfPlan: percentOf(dispensed, planned),
                underPlan: round2(Math.max(0, planned - dispensed)),
            },
            byMode: (today?.feedByModes || []).map(({ mode, dispensedFeed }) => ({
                mode,
                dispensedFeed,
                percent: percentOf(dispensedFeed, dispensed) ?? 0,
            })),
            vsYesterday: {
                yesterdayDate: yesterday,
                yesterdayFeed,
                todayFeed: dispensed,
                change: round2(dispensed - yesterdayFeed),
                changePercent: percentOf(dispensed - yesterdayFeed, yesterdayFeed),
            },
            variance: {
                feed: variance,
                percent: percentOf(variance, planned),
            },
            modeShifts: getModeShifts(logs, timezone),
            edits: getEdits(logs),
        });
    } catch (error) {
        logger.error(`getPondDaySummary failed: ${error.message}`);
        return res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
};

const addModeFeed = (modes, operationMode, kg) => {
    const mode = modes.find((m) => m.operationMode === operationMode);
    if (mode) mode.totalEsf = round2(mode.totalEsf + kg);
    else modes.push({ operationMode, totalEsf: round2(kg) });
};

// Adds to each hour bucket its zones -> feeders that dispensed in that hour, each with feed by
// mode. Feeders directly under the pond (or no longer in the graph) are listed under zoneId null.
const addZonesToBuckets = (buckets, feederRows, pondFeeders) => {
    const feederById = new Map(pondFeeders.map((f) => [f.feederLocationId, f]));
    const feederOrder = pondFeeders.map((f) => f.feederLocationId);
    const zonesByBucket = new Map();

    for (const row of feederRows) {
        const kg = Number(row.totalEsf);
        if (!(kg > 0)) continue;
        const bucket = new Date(row.bucket).toISOString();
        const graphFeeder = feederById.get(row.feederLocationId);
        const zoneId = graphFeeder?.zoneId ?? null;

        if (!zonesByBucket.has(bucket)) zonesByBucket.set(bucket, new Map());
        const zones = zonesByBucket.get(bucket);
        if (!zones.has(zoneId)) {
            zones.set(zoneId, { zoneId, zoneName: graphFeeder?.zoneName ?? null, dispensedFeed: 0, modes: [], feeders: new Map() });
        }
        const zone = zones.get(zoneId);
        if (!zone.feeders.has(row.feederLocationId)) {
            zone.feeders.set(row.feederLocationId, {
                feederLocationId: row.feederLocationId,
                feederLocationName: graphFeeder?.feederLocationName || row.feederLocationId,
                dispensedFeed: 0,
                modes: [],
            });
        }
        const feeder = zone.feeders.get(row.feederLocationId);
        feeder.modes.push({ operationMode: row.operationMode, totalEsf: round2(kg) });
        feeder.dispensedFeed = round2(feeder.dispensedFeed + kg);
        addModeFeed(zone.modes, row.operationMode, kg);
        zone.dispensedFeed = round2(zone.dispensedFeed + kg);
    }

    const byFeederOrder = (a, b) => feederOrder.indexOf(a.feederLocationId) - feederOrder.indexOf(b.feederLocationId);
    const byZoneName = (a, b) => String(a.zoneName ?? '').localeCompare(String(b.zoneName ?? ''), undefined, { numeric: true });
    return buckets.map((bucket) => ({
        ...bucket,
        zones: [...(zonesByBucket.get(bucket.bucket)?.values() || [])]
            .map((zone) => ({ ...zone, feeders: [...zone.feeders.values()].sort(byFeederOrder) }))
            .sort(byZoneName),
    }));
};

const getPondDayHourly = async (req, res) => {
    try {
        const { pondId, date: requestedDate } = req.query;
        if (!pondId) return res.status(400).json({ status: 'error', message: 'pondId is required' });
        if (requestedDate && !ISO_DATE.test(requestedDate)) {
            return res.status(400).json({ status: 'error', message: 'date must be YYYY-MM-DD' });
        }

        const pond = await getPondFeederHierarchyFromGraph(pondId);
        if (!pond) return res.status(404).json({ status: 'error', message: `No feeders found for pond ${pondId}` });
        const tz = req.headers.tz || pond.timezone;
        const date = requestedDate || getCurrentRunningDate(pond.timezone, pond.resetTime);
        const { start, end } = resolveDateRange(date, date, tz);

        const [modeRows, feederRows] = await Promise.all([
            getPondHourlyDispensedFeedByModeFromDB(pondId, start, end),
            getFeederHourlyDispensedFeedByPondFromDB(pondId, start, end),
        ]);
        return res.status(200).json({
            pondId,
            startDate: start.toISOString(),
            endDate: end.toISOString(),
            buckets: addZonesToBuckets(groupPondRows(modeRows), feederRows, pond.feeders),
        });
    } catch (error) {
        logger.error(`getPondDayHourly failed: ${error.message}`);
        return res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
};

const byName = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), undefined, { numeric: true });

// GET /getModewiseFeedByZones/v2 for one pond and farm day, built by the same buildModewiseFeedByZones,
// with each zone's feeders added. Feeder figures come from the same builder, treating each feeder
// as its own zone. All feed comes from feeder_readings_timewise_agg_sync (+ daily_routine_feeder_slots
// for targets). As there, only zones with feed rows are returned, and feeders directly under the
// pond (not in a zone) are left out. feedByModes entries that dispensed nothing are dropped; the
// totals are v2's, so totalTargetDispensedFeed still counts their targets.
const withFeed = (feedByModes) => feedByModes.filter((slot) => slot.dispensedFeed > 0);

const getPondDayModewiseFeed = async (req, res) => {
    try {
        const { pondId, date: requestedDate } = req.query;
        if (!pondId) return res.status(400).json({ status: 'error', message: 'pondId is required' });
        if (requestedDate && !ISO_DATE.test(requestedDate)) {
            return res.status(400).json({ status: 'error', message: 'date must be YYYY-MM-DD' });
        }

        const [{ timezone, resetTime }, pond] = await Promise.all([
            getFarmTimezoneAndResetTimeFromDB(null, pondId),
            getPondZonesWithFeedersFromNeo4j(pondId),
        ]);
        if (!pond) return res.status(404).json({ status: 'error', message: `No zones found for pond ${pondId}` });
        const date = requestedDate || getCurrentRunningDate(timezone, resetTime);

        const feedRows = await getPondModewiseFeedBySlotFromDB(pondId, date);

        const zonePonds = [{ pondId, pondName: pond.pondName, zones: pond.zones }];
        const feederPonds = [{
            pondId,
            pondName: pond.pondName,
            zones: pond.zones.flatMap((zone) => zone.feederLocations.map((f) => ({
                zoneId: f.id, zoneName: f.name, feederLocations: [{ id: f.id, isPrimary: true }],
            }))),
        }];
        const [pondDay] = buildModewiseFeedByZones({ ponds: zonePonds, feedRows });
        const [feederDay] = buildModewiseFeedByZones({ ponds: feederPonds, feedRows });
        const feederFeedById = new Map((feederDay?.zones || []).map((f) => [f.zoneId, f]));
        const graphZoneById = new Map(pond.zones.map((zone) => [zone.zoneId, zone]));

        const zones = (pondDay?.zones || []).map((zone) => ({
            ...zone,
            feedByModes: withFeed(zone.feedByModes),
            feeders: graphZoneById.get(zone.zoneId).feederLocations.map((f) => {
                const feed = feederFeedById.get(f.id);
                return {
                    feederLocationId: f.id,
                    feederLocationName: f.name || f.id,
                    isPrimary: f.isPrimary,
                    totalFeedDispensed: feed?.totalFeedDispensed ?? 0,
                    totalTargetDispensedFeed: feed?.totalTargetDispensedFeed ?? 0,
                    feedByModes: withFeed(feed?.feedByModes ?? []),
                };
            }).sort((a, b) => byName(a.feederLocationName, b.feederLocationName)),
        })).sort((a, b) => byName(a.zoneName, b.zoneName));

        return res.status(200).json({
            pondId,
            pondName: pondDay?.pondName ?? pond.pondName,
            date,
            totalFeedDispensed: pondDay?.totalFeedDispensed ?? 0,
            totalTargetDispensedFeed: pondDay?.totalTargetDispensedFeed ?? 0,
            zones,
        });
    } catch (error) {
        logger.error(`getPondDayModewiseFeed failed: ${error.message}`);
        return res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
};

const getPondDayRoutineLogs = async (req, res) => {
    try {
        const { pondId, date } = req.query;
        if (!pondId || !date) return res.status(400).send({ success: false, message: 'pondId and date are required' });
        if (!ISO_DATE.test(date)) return res.status(400).send({ success: false, message: 'date must be YYYY-MM-DD' });

        const result = await getRoutineLogsFromDB(pondId, null, date);
        return res.status(200).send({ success: true, data: result });
    } catch (error) {
        logger.error(`getPondDayRoutineLogs failed: ${error.message}`);
        return res.status(500).send({ success: false, message: 'Internal server error' });
    }
};

feederStatsApiRouter.get('/pond-day-summary', getPondDaySummary);
feederStatsApiRouter.get('/pond-day-hourly', getPondDayHourly);
feederStatsApiRouter.get('/pond-day-modewise-feed', getPondDayModewiseFeed);
feederStatsApiRouter.get('/pond-day-routine-logs', getPondDayRoutineLogs);
