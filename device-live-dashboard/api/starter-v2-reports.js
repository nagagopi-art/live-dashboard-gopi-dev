import express from 'express';
const { Router } = express;
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';
import ExcelHelper from '../excel.js';
import {
    getStarterV2ReportHierarchyFromDB,
    getStarterV2ReportingStartersFromDB,
    getStarterV2ReportedHoursFromDB,
    getStarterV2FaultPacketsFromDB,
    getStarterV2PortCurrentsFromDB,
    getStarterV2SessionsFromDB,
    getStarterV2PacketGapsFromDB
} from '../interfaces/db/starter-v2-reports.js';
import { STARTER_V2_FAULT_CODE_LIST } from '../utils/iom-alarms/starter-v2.js';
import { getPondCropAndNettingDetailsByFarmId } from '../interfaces/db/starter.js';

export const starterV2ReportsRouter = Router();

// Aeration REPORTS tab for Starter V2 farms. Mounted at /api/starter/v2/reports.
//
// Common query params:
//   farmId               required
//   sectorId             optional, narrows to one sector
//   startDate, endDate   YYYY-MM-DD, endDate inclusive (or a single `date`)
// Optional `tz` header (IANA zone); otherwise the farm's timezone from Neo4j.
//
// Definitions used throughout:
//   uptime %       run seconds / (aerators x elapsed hours x 3600). Run seconds
//                  are the aerator's ON time from the session frames
//                  (iot.starter_aerator_sessions) -- the same runs the day sheet
//                  draws green -- split across farm-local hours. Faults are not
//                  subtracted: switch ON counts as running. Today counts the hours
//                  elapsed up to now.
//   HP-hours       sum of run hours x the aerator's HP (Neo4j al.hp). No kWh or
//                  cost: V2 starters carry no energy meter and no tariff is
//                  stored anywhere, so those are left to the caller.
//   aerators in scope   only aerators whose starter sent a V2 packet or hour
//                  frame in the range. The rest are left out of every response
//                  instead of being counted as 0%.

const MAX_RANGE_DAYS = 92;
// Fixed uptime target for the summary's "ponds below target" tile.
const SUMMARY_TARGET_PCT = 85;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const round = (n, dp = 1) => (n === null || n === undefined || !Number.isFinite(n) ? null : Math.round(n * 10 ** dp) / 10 ** dp);
const toNum = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

const isValidTz = (tz) => {
    if (!tz) return false;
    try { Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
};

const addDays = (day, n) => {
    const d = new Date(`${day}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
};

const daysBetween = (a, b) => Math.round((new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 86400000);

const dayList = (start, end) => {
    const out = [];
    for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
    return out;
};

const localNow = (tz) => {
    const now = new Date();
    return {
        date: formatInTimeZone(now, tz, 'yyyy-MM-dd'),
        hour: Number(formatInTimeZone(now, tz, 'H')),
        minute: Number(formatInTimeZone(now, tz, 'm'))
    };
};

// Hours of a day elapsed so far -- fractional for today, since session run time
// is counted up to now.
const expectedHoursFor = (day, now) => (day < now.date ? 24 : day === now.date ? now.hour + now.minute / 60 : 0);

// Validates farmId + the date range. Sends the 400 itself and returns null on error.
const parseRangeQuery = (request, response, { requireRange = true } = {}) => {
    const { farmId = '', sectorId = '', date = '' } = request.query;
    let { startDate = '', endDate = '' } = request.query;

    if (!farmId) {
        response.status(400).send({ message: 'farmId is required' });
        return null;
    }
    if (date) { startDate = date; endDate = date; }
    if (requireRange && !(startDate && endDate)) {
        response.status(400).send({ message: 'Provide either date, or both startDate and endDate (YYYY-MM-DD)' });
        return null;
    }
    if (requireRange) {
        if (!DATE_RE.test(startDate) || !DATE_RE.test(endDate)) {
            response.status(400).send({ message: 'Dates must be YYYY-MM-DD' });
            return null;
        }
        if (startDate > endDate) {
            response.status(400).send({ message: 'startDate must be on or before endDate' });
            return null;
        }
        if (daysBetween(startDate, endDate) + 1 > MAX_RANGE_DAYS) {
            response.status(400).send({ message: `Range is limited to ${MAX_RANGE_DAYS} days` });
            return null;
        }
    }
    return { farmId, sectorId, startDate, endDate, headerTz: request.headers.tz || '' };
};

const resolveTz = (headerTz, hierarchy) => {
    if (isValidTz(headerTz)) return headerTz;
    const farmTz = hierarchy.find(h => h.tz)?.tz;
    return isValidTz(farmTz) ? farmTz : 'Asia/Kolkata';
};

// Groups the Neo4j rows into ponds -> aerators and splits out the aerators whose
// starter did not report in the range.
const buildPonds = (hierarchy, reportingStarters) => {
    const reporting = new Set(reportingStarters);
    const ponds = new Map();
    const excluded = [];
    const alById = new Map();
    const startersById = new Map();

    for (const h of hierarchy) {
        const aerator = {
            aeratorLocationId: h.alId,
            name: h.alName,
            hp: toNum(h.hp),
            port: toNum(h.port),
            sequenceNumber: toNum(h.sequenceNumber),
            starterLocationId: h.starterLocationId,
            starterName: h.starterName || null,
            deviceId: h.deviceId || null,
            pondId: h.pondId,
            pondName: h.pondName,
            sectorId: h.sectorId,
            sectorName: h.sectorName
        };
        if (!reporting.has(h.starterLocationId)) {
            excluded.push({ ...aerator, reason: 'starter sent no V2 data in range' });
            continue;
        }
        if (!ponds.has(h.pondId)) {
            ponds.set(h.pondId, { pondId: h.pondId, pondName: h.pondName, sectorId: h.sectorId, sectorName: h.sectorName, aerators: [] });
        }
        ponds.get(h.pondId).aerators.push(aerator);
        alById.set(h.alId, aerator);
        if (!startersById.has(h.starterLocationId)) startersById.set(h.starterLocationId, new Map());
        startersById.get(h.starterLocationId).set(aerator.port, aerator);
    }

    const pondList = [...ponds.values()]
        .map(p => ({ ...p, aerators: p.aerators.sort((a, b) => a.sequenceNumber - b.sequenceNumber || a.port - b.port) }))
        .sort((a, b) => String(a.sectorName).localeCompare(String(b.sectorName))
            || String(a.pondName).localeCompare(String(b.pondName), undefined, { numeric: true }));

    return { ponds: pondList, excluded, alById, startersById };
};

// The farm-local hour slots of a date range as instants, in time order.
const hourSlots = (days, tz) => days.flatMap(day => Array.from({ length: 24 }, (_, hour) => {
    const start = fromZonedTime(`${day}T${String(hour).padStart(2, '0')}:00:00`, tz).getTime();
    return { day, hour, start, end: start + 3600 * 1000 };
}));

// runIdx:      aeratorLocationId -> day -> Array(24) of run seconds
// reportedIdx: aeratorLocationId -> day -> Array(24), true where the starter was
//              reporting -- tells "ran 0s" apart from "sent nothing" for an hour
//
// Run seconds are the aerator's ON time from the session frames -- the same runs
// the day sheet paints green -- clipped to now and split across the local hours.
// Overlapping or duplicate sessions are merged first so no second counts twice.
// An hour is "reported" when the starter sent any packet in it, or the aerator ran.
const buildRunIndex = ({ alById }, sessions, reportedHours, tz, days) => {
    const runIdx = new Map();
    const reportedIdx = new Map();
    const dayArr = (idx, alId, day, fill) => {
        if (!idx.has(alId)) idx.set(alId, new Map());
        const byDay = idx.get(alId);
        if (!byDay.has(day)) byDay.set(day, new Array(24).fill(fill));
        return byDay.get(day);
    };

    const aeratorsByStarter = new Map();
    for (const a of alById.values()) {
        if (!aeratorsByStarter.has(a.starterLocationId)) aeratorsByStarter.set(a.starterLocationId, []);
        aeratorsByStarter.get(a.starterLocationId).push(a.aeratorLocationId);
    }
    for (const r of reportedHours) {
        if (!days.includes(r.day)) continue;
        for (const alId of aeratorsByStarter.get(r.starterLocationId) || []) {
            dayArr(reportedIdx, alId, r.day, false)[r.hour] = true;
            dayArr(runIdx, alId, r.day, 0);   // reported but idle -> 0s, not missing
        }
    }

    const horizon = Date.now();
    const runsByAerator = new Map();
    for (const s of sessions) {
        if (!alById.has(s.aeratorLocationId)) continue;
        const from = new Date(s.startAt).getTime();
        const to = Math.min(new Date(s.stopAt).getTime(), horizon);
        if (!(to > from)) continue;
        if (!runsByAerator.has(s.aeratorLocationId)) runsByAerator.set(s.aeratorLocationId, []);
        runsByAerator.get(s.aeratorLocationId).push([from, to]);
    }

    const slots = hourSlots(days, tz);
    for (const [alId, runs] of runsByAerator) {
        runs.sort((a, b) => a[0] - b[0]);
        const merged = [];
        for (const iv of runs) {
            const last = merged[merged.length - 1];
            if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]);
            else merged.push([...iv]);
        }
        let i = 0;
        for (const [from, to] of merged) {
            while (i < slots.length && slots[i].end <= from) i++;
            for (let j = i; j < slots.length && slots[j].start < to; j++) {
                const sec = (Math.min(to, slots[j].end) - Math.max(from, slots[j].start)) / 1000;
                if (sec <= 0) continue;
                dayArr(runIdx, alId, slots[j].day, 0)[slots[j].hour] += sec;
                dayArr(reportedIdx, alId, slots[j].day, false)[slots[j].hour] = true;
            }
        }
    }
    for (const byDay of runIdx.values()) {
        for (const hours of byDay.values()) hours.forEach((s, h) => { hours[h] = Math.min(3600, Math.round(s)); });
    }
    return { runIdx, reportedIdx };
};

// Everything the uptime-based endpoints need for one date range.
const loadRange = async ({ farmId, sectorId, startDate, endDate, headerTz }, preloadedHierarchy = null) => {
    const hierarchy = preloadedHierarchy || await getStarterV2ReportHierarchyFromDB(farmId, sectorId);
    const tz = resolveTz(headerTz, hierarchy);
    const [reportingStarters, sessions, reportedHours] = hierarchy.length
        ? await Promise.all([
            getStarterV2ReportingStartersFromDB(farmId, tz, startDate, endDate),
            getStarterV2SessionsFromDB(farmId, tz, startDate, endDate),
            getStarterV2ReportedHoursFromDB(farmId, tz, startDate, endDate)
        ])
        : [[], [], []];

    const built = buildPonds(hierarchy, reportingStarters);
    const days = dayList(startDate, endDate);
    const { runIdx, reportedIdx } = buildRunIndex(built, sessions, reportedHours, tz, days);

    return {
        hierarchy, tz, now: localNow(tz),
        days,
        ...built, runIdx, reportedIdx
    };
};

const runSecOf = (ctx, alId, day, hour = null) => {
    const hours = ctx.runIdx.get(alId)?.get(day);
    if (!hours) return 0;
    if (hour !== null) return hours[hour];
    return hours.reduce((a, b) => a + b, 0);
};

// Totals for a set of aerators over a set of days (optionally one hour).
const aggregate = (ctx, aerators, days, hour = null) => {
    let runSec = 0, expectedSec = 0, hpSec = 0;
    for (const day of days) {
        const exp = expectedHoursFor(day, ctx.now);
        const expHrs = hour === null ? exp : Math.min(1, Math.max(0, exp - hour));
        for (const a of aerators) {
            const s = runSecOf(ctx, a.aeratorLocationId, day, hour);
            runSec += s;
            hpSec += s * a.hp;
            expectedSec += expHrs * 3600;
        }
    }
    return {
        runSec, expectedSec, hpSec,
        uptimePct: expectedSec ? round(runSec / expectedSec * 100) : null,
        runHours: round(runSec / 3600),
        hpHours: round(hpSec / 3600)
    };
};

const allAerators = (ctx) => ctx.ponds.flatMap(p => p.aerators);


const readThresholds = (q) => ({
    target: toNum(q.target, 85),
    watch: toNum(q.watch, 65)
});

// --- faults -----------------------------------------------------------------

const faultMeta = (code) => {
    const m = STARTER_V2_FAULT_CODE_LIST[code];
    return m
        ? { alarmCode: m.alarm_code, category: m.category, severity: m.severity, faultGroup: m.faultGroup }
        : { alarmCode: `CODE_${code}`, category: `Fault ${code}`, severity: 'warning', faultGroup: 'Unknown' };
};

// Fault intervals from the starter packets, worked out in Node (V2 rule: fetch
// rows, compute here). Walks each starter's packets in time order:
//   a code that reads 1 opens a fault at that packet's time
//   it closes at the first later packet where it is 0 or missing -- devices send
//   a sparse map, often just {} when healthy
//   one still open at the last packet ends there with stillActive = true
// A fault already active when the window opens starts at the window's first
// packet. Per-port codes 201-218 carry their port; amps is that port's current
// in the packet that raised the fault.
const buildFaultIntervals = (packets) => {
    const out = [];
    let loc = null, active = new Map(), lastAt = null;
    const flush = () => {
        for (const [code, f] of active) out.push({ ...f, code, endAt: lastAt, stillActive: true });
        active = new Map();
    };
    for (const pk of packets) {
        if (pk.starterLocationId !== loc) { flush(); loc = pk.starterLocationId; }
        const fc = pk.faultCodes;
        if (!fc || typeof fc !== 'object' || Array.isArray(fc)) continue;
        const on = new Set(Object.keys(fc).filter(k => /^\d+$/.test(k) && Number(fc[k]) === 1).map(Number));
        for (const [code, f] of active) {
            if (!on.has(code)) { out.push({ ...f, code, endAt: pk.at, stillActive: false }); active.delete(code); }
        }
        for (const code of on) {
            if (!active.has(code)) active.set(code, { starterLocationId: pk.starterLocationId, deviceId: pk.deviceId, startAt: pk.at, voltage: pk.voltage });
        }
        lastAt = pk.at;
    }
    flush();
    return out.map(f => ({ ...f, port: f.code >= 201 && f.code <= 218 ? ((f.code - 201) % 6) + 1 : null }));
};

const loadFaultIntervals = async (farmId, tz, startDate, endDate, starterLocationIds = null) => {
    const packets = await getStarterV2FaultPacketsFromDB(farmId, tz, startDate, endDate, starterLocationIds);
    const intervals = buildFaultIntervals(packets);
    const points = intervals.filter(f => f.port).map(f => ({ starterLocationId: f.starterLocationId, at: f.startAt, port: f.port }));
    const currents = await getStarterV2PortCurrentsFromDB(points);
    const key = (l, at, port) => `${l}|${new Date(at).getTime()}|${port}`;
    const ampsBy = new Map(currents.map(c => [key(c.starterLocationId, c.at, c.port), c.current]));
    return intervals.map(f => ({ ...f, amps: f.port ? ampsBy.get(key(f.starterLocationId, f.startAt, f.port)) ?? null : null }));
};

// Turns raw intervals into report events, attaching aerator/pond. A device-level
// fault hits every aerator on the starter, so it lists all of that starter's
// ponds. Faults on starters outside the scope (sector filter) are dropped, as are
// info-only codes (DEVICE_RESET) unless includeInfo.
const toFaultEvents = (ctx, intervals, { includeInfo = false } = {}) => {
    const events = [];
    for (const f of intervals) {
        const portsOnStarter = ctx.startersById.get(f.starterLocationId);
        if (!portsOnStarter) continue;
        const meta = faultMeta(f.code);
        if (!includeInfo && meta.severity === 'info') continue;

        const aerator = f.port ? portsOnStarter.get(Number(f.port)) || null : null;
        const affected = aerator ? [aerator] : [...portsOnStarter.values()];
        const pondIds = [...new Set(affected.map(a => a.pondId))];
        const startAt = new Date(f.startAt), endAt = new Date(f.endAt);

        events.push({
            type: 'FAULT',
            code: f.code,
            ...meta,
            port: f.port || null,
            starterLocationId: f.starterLocationId,
            deviceId: f.deviceId,
            aeratorLocationId: aerator?.aeratorLocationId || null,
            aeratorName: aerator?.name || null,
            pondIds,
            pondNames: [...new Set(affected.map(a => a.pondName))],
            startAt: f.startAt,
            endAt: f.endAt,
            durationSec: Math.max(0, Math.round((endAt - startAt) / 1000)),
            stillActive: f.stillActive,
            amps: f.amps !== null && f.amps !== undefined ? round(toNum(f.amps)) : null,
            volts: f.voltage !== null && f.voltage !== undefined ? round(toNum(f.voltage), 0) : null,
            localTime: formatInTimeZone(startAt, ctx.tz, 'yyyy-MM-dd HH:mm')
        });
    }
    return events;
};

const buildPareto = (events) => {
    const by = new Map();
    for (const e of events) {
        const cur = by.get(e.alarmCode) || { alarmCode: e.alarmCode, category: e.category, severity: e.severity, count: 0, durationSec: 0, ponds: new Set() };
        cur.count++;
        cur.durationSec += e.durationSec;
        e.pondIds.forEach(p => cur.ponds.add(p));
        by.set(e.alarmCode, cur);
    }
    return [...by.values()]
        .map(x => ({ ...x, pondsAffected: x.ponds.size, ponds: undefined }))
        .sort((a, b) => b.count - a.count);
};

const sessionEvents = (ctx, sessions) => sessions
    .filter(s => ctx.alById.has(s.aeratorLocationId))
    .map(s => {
        const a = ctx.alById.get(s.aeratorLocationId);
        return {
            type: 'RUN',
            aeratorLocationId: a.aeratorLocationId,
            aeratorName: a.name,
            pondIds: [a.pondId],
            pondNames: [a.pondName],
            port: s.port,
            starterLocationId: s.starterLocationId,
            deviceId: s.deviceId,
            startAt: s.startAt,
            endAt: s.stopAt,
            durationSec: s.runTime !== null && s.runTime !== undefined
                ? toNum(s.runTime)
                : Math.round((new Date(s.stopAt) - new Date(s.startAt)) / 1000),
            // Raw firmware codes. What each value of mode / sframeReason /
            // portOperated means (schedule vs mobile vs local etc.) is not
            // documented in this repo yet, so they are passed through as-is.
            mode: s.mode,
            sframeReason: s.sframeReason,
            portOperated: s.portOperated,
            volts: s.voltage !== null && s.voltage !== undefined ? round(toNum(s.voltage), 0) : null,
            localTime: formatInTimeZone(new Date(s.startAt), ctx.tz, 'yyyy-MM-dd HH:mm')
        };
    });

const wrap = (name, fn) => async (request, response) => {
    try {
        await fn(request, response);
    } catch (error) {
        console.log(`[STARTER-V2-REPORTS] ${name} error: ${error.message}`);
        if (!response.headersSent) response.status(400).send('Internal server error');
    }
};
// Pond-day uptime %, as V1's /api/live-aeration/stats grid computes it:
//     AVG(uptime seconds of the pond's aerators that reported that day) / 86400 * 100
// capped at 100, 2 dp. null when no aerator of the pond reported that day.
const pondDayPct = (ctx, pond, day) => {
    let sum = 0, n = 0;
    for (const a of pond.aerators) {
        const hours = ctx.runIdx.get(a.aeratorLocationId)?.get(day);
        if (!hours) continue;
        sum += hours.reduce((x, y) => x + y, 0);
        n++;
    }
    return n ? Math.min(100, Math.round(sum / n / 86400 * 100 * 100) / 100) : null;
};

// Summary uptime, using the SAME formula as the V1 REPORTS tiles in
// api/live_aeration/stats.js (buildStatsSummary), applied to the V2 run data:
//
//     SUM(uptime seconds) / reportingAerators / (86400 * days) * 100   (capped 100)
//
//   reportingAerators  most aerators seen reporting on any single day
//   days               dates that have data -- not the length of the range
//   pond %             average of the pond's per-day % (pond-day % = average of its
//                      reporting aerators' uptime / 86400)
//
// An aerator "reports" on a day when its starter sent a packet or it ran that day.
// A day counts as a full 86400s, today included, as in the V1 logic.
const buildV2StatsSummary = (ctx, targetPct) => {
    const byDay = new Map();   // day -> [{ pondId, pondName, uptimeSec }]
    for (const pd of ctx.ponds) {
        for (const a of pd.aerators) {
            const days = ctx.runIdx.get(a.aeratorLocationId);
            if (!days) continue;
            for (const [day, hours] of days) {
                if (!ctx.days.includes(day)) continue;
                if (!byDay.has(day)) byDay.set(day, []);
                byDay.get(day).push({ pondId: pd.pondId, pondName: pd.pondName, uptimeSec: hours.reduce((x, y) => x + y, 0) });
            }
        }
    }

    const dates = [...byDay.keys()];
    const rows = dates.flatMap(d => byDay.get(d));
    const days = dates.length;
    const uptimeSeconds = rows.reduce((sum, r) => sum + r.uptimeSec, 0);
    const reportingAerators = Math.max(0, ...dates.map(d => byDay.get(d).length));
    const possibleSeconds = reportingAerators * 86400 * days;
    const lostSeconds = Math.max(0, possibleSeconds - uptimeSeconds);

    // pond % = average of the pond's pond-day % over the days it reported
    const ponds = ctx.ponds
        .map(pd => {
            const dayPcts = dates.map(d => pondDayPct(ctx, pd, d)).filter(v => v !== null);
            return dayPcts.length
                ? { pondId: pd.pondId, pondName: pd.pondName, uptimePct: Math.round(dayPcts.reduce((a, b) => a + b, 0) / dayPcts.length * 100) / 100 }
                : null;
        })
        .filter(Boolean)
        .sort((a, b) => a.uptimePct - b.uptimePct);

    return {
        days,
        reportingAerators,
        avgUptimePct: possibleSeconds > 0 ? Math.min(100, Math.round(uptimeSeconds / possibleSeconds * 10000) / 100) : 0,
        ponds,
        aeratorHoursLost: Math.round(lostSeconds / 3600 * 100) / 100
    };
};


// Ponds that ran any aerator in the range, out of every pond with an aerator wired
// to a starter. total comes from the full hierarchy, so a pond whose starter sent
// nothing still counts in the denominator (as not running). Each running pond
// carries its uptime % from the summary so the entries keep their old shape.
const buildPondsAerating = (ctx, pondUptimes) => {
    const total = new Set(ctx.hierarchy.map(h => h.pondId)).size;
    const uptimeByPond = new Map(pondUptimes.map(x => [x.pondId, x.uptimePct]));
    const running = ctx.ponds
        .filter(pd => pd.aerators.some(a => ctx.days.some(day => runSecOf(ctx, a.aeratorLocationId, day) > 0)))
        .map(pd => ({ pondId: pd.pondId, pondName: pd.pondName, uptimePct: uptimeByPond.get(pd.pondId) ?? null }));
    return { count: running.length, total, ponds: running };
};

const meta = (ctx, p) => ({
    farmId: p.farmId, sectorId: p.sectorId || null, startDate: p.startDate, endDate: p.endDate, tz: ctx.tz,
    asOf: ctx.now, pondCount: ctx.ponds.length, aeratorCount: allAerators(ctx).length
});

// GET /summary -- the four tiles: avg uptime, ponds aerating, aerator-hours lost, faults.
const getSummary = wrap('summary', async (request, response) => {
    const p = parseRangeQuery(request, response);
    if (!p) return;
    const target = SUMMARY_TARGET_PCT;

    const ctx = await loadRange(p);
    const faultRows = await loadFaultIntervals(p.farmId, ctx.tz, p.startDate, p.endDate);

    const sum = buildV2StatsSummary(ctx, target);
    const aerating = buildPondsAerating(ctx, sum.ponds);

    // Every code the starter reports counts, info and connectivity ones included.
    const faults = toFaultEvents(ctx, faultRows, { includeInfo: true });
    const pareto = buildPareto(faults);

    response.status(200).send({
        ...meta(ctx, p),
        daysWithData: sum.days,
        reportingAerators: sum.reportingAerators,
        avgUptime: {
            uptimePct: sum.avgUptimePct
        },
        // Key kept as pondsBelowTarget so the existing tile keeps working, but count/
        // total/ponds now mean ponds with aerators running / ponds with aerators.
        // target and weakest are unchanged.
        pondsBelowTarget: {
            target,
            count: aerating.count,
            total: aerating.total,
            // Lowest pond overall, as in V1 -- even when it is above target.
            weakest: sum.ponds[0] || null,
            ponds: aerating.ponds
        },
        aeratorHoursLost: {
            hours: sum.aeratorHoursLost,
            perDay: sum.days ? Math.round(sum.aeratorHoursLost / sum.days * 100) / 100 : 0
        },
        faults: {
            count: faults.length,
            topCause: pareto[0] || null,
            pondsAffected: new Set(faults.flatMap(f => f.pondIds)).size
        }
    });
});

// GET /daily-trend -- the farm trend chart: one bar per date in the range.
// Each day's % is the summary's avg uptime run for that single day
// (buildV2StatsSummary), so a bar and the summary tile use the same formula:
//     day run seconds / (aerators reporting that day * 86400) * 100
// A date with no starter data has uptimePct null.
const getDailyTrend = wrap('daily-trend', async (request, response) => {
    const p = parseRangeQuery(request, response);
    if (!p) return;
    const ctx = await loadRange(p);

    const days = ctx.days.map(day => {
        const sum = buildV2StatsSummary({ ...ctx, days: [day] }, SUMMARY_TARGET_PCT);
        return { date: day, uptimePct: sum.days ? sum.avgUptimePct : null };
    });

    const withData = days.filter(d => d.uptimePct !== null);
    const worstDay = withData.length ? withData.reduce((a, b) => (b.uptimePct < a.uptimePct ? b : a)) : null;
    const bestDay = withData.length ? withData.reduce((a, b) => (b.uptimePct > a.uptimePct ? b : a)) : null;

    response.status(200).send({
        farmId: p.farmId, sectorId: p.sectorId || null, startDate: p.startDate, endDate: p.endDate, tz: ctx.tz,
        worstDay, bestDay,
        days
    });
});

// GET /pond-daily -- the pond x day uptime grid. Exactly what the chart draws:
// per pond its name, DOC and one % per date in the range.
//   cell %  pondDayPct -- same pond-day % the summary averages, null = no data
//   doc     current DOC of the pond's ACTIVE crop (Neo4j, same query the LIVE tab
//           uses); null when the pond has no active crop
const getPondDaily = wrap('pond-daily', async (request, response) => {
    const p = parseRangeQuery(request, response);
    if (!p) return;
    const [ctx, cropRecords] = await Promise.all([
        loadRange(p),
        getPondCropAndNettingDetailsByFarmId(p.farmId)
    ]);
    const cropMap = cropRecords[0]?.get('result') || {};

    const ponds = ctx.ponds.map(pd => ({
        pondId: pd.pondId,
        pondName: pd.pondName,
        doc: cropMap[pd.pondId]?.doc ?? null,
        days: ctx.days.map(day => ({ date: day, uptimePct: pondDayPct(ctx, pd, day) }))
    }));

    response.status(200).send({
        farmId: p.farmId, sectorId: p.sectorId || null, startDate: p.startDate, endDate: p.endDate, tz: ctx.tz,
        ponds
    });
});

// GET /pond-ranking -- the pond ranking card. Exactly what it draws:
//   pondCount  ponds in the donut
//   buckets    pond counts per legend range: good >=85, watch 65-84, poor <65
//   ponds      every pond with its avg uptime, best first
// A pond's % is the summary's pond % (average of its pond x day cells), so the
// card, the grid and the summary agree.
const RANKING_GOOD_PCT = 85;
const RANKING_WATCH_PCT = 65;

const getPondRanking = wrap('pond-ranking', async (request, response) => {
    const p = parseRangeQuery(request, response);
    if (!p) return;
    const ctx = await loadRange(p);

    const ponds = buildV2StatsSummary(ctx, SUMMARY_TARGET_PCT).ponds
        .slice()
        .sort((a, b) => b.uptimePct - a.uptimePct);

    response.status(200).send({
        farmId: p.farmId, sectorId: p.sectorId || null, startDate: p.startDate, endDate: p.endDate, tz: ctx.tz,
        pondCount: ponds.length,
        buckets: {
            good: ponds.filter(x => x.uptimePct >= RANKING_GOOD_PCT).length,
            watch: ponds.filter(x => x.uptimePct >= RANKING_WATCH_PCT && x.uptimePct < RANKING_GOOD_PCT).length,
            poor: ponds.filter(x => x.uptimePct < RANKING_WATCH_PCT).length
        },
        ponds
    });
});

// GET /pond-hourly?date= -- one day, pond x 24 hours (the heatmap drill-down).
const getPondHourly = wrap('pond-hourly', async (request, response) => {
    const p = parseRangeQuery(request, response);
    if (!p) return;
    if (p.startDate !== p.endDate) return response.status(400).send({ message: 'pond-hourly takes a single date' });
    const ctx = await loadRange(p);
    const day = p.startDate;

    const rows = ctx.ponds.map(pd => {
        const dayTotal = aggregate(ctx, pd.aerators, [day]);
        return {
            pondId: pd.pondId, pondName: pd.pondName, sectorName: pd.sectorName,
            aeratorCount: pd.aerators.length,
            dayUptimePct: dayTotal.uptimePct,
            hours: Array.from({ length: 24 }, (_, h) => {
                const a = aggregate(ctx, pd.aerators, [day], h);
                return {
                    hour: h,
                    uptimePct: a.uptimePct,
                    // average aerators running across the hour (run minutes / 60)
                    avgAeratorsOn: a.expectedSec ? round(a.runSec / 3600) : null,
                    hpHours: a.expectedSec ? a.hpHours : null
                };
            })
        };
    });

    response.status(200).send({ ...meta(ctx, p), date: day, rows });
});

// GET /faults -- the fault & event log card, minus the EVENT column (that needs
// the firmware's reason codes, not documented yet). Exactly what the card draws:
//   eventCount    faults in the range
//   failingMost   count per fault type, most first ("what is failing most")
//   events        newest first: time, pond, aerator, fault, amps, volts
// Every code the starter reports counts, as in the summary's faults tile. A
// starter-wide fault (power, phase, voltage...) has no aerator and lists every
// pond on that starter.
const getFaults = wrap('faults', async (request, response) => {
    const p = parseRangeQuery(request, response);
    if (!p) return;

    const hierarchy = await getStarterV2ReportHierarchyFromDB(p.farmId, p.sectorId);
    const tz = resolveTz(p.headerTz, hierarchy);
    const [reportingStarters, intervals] = await Promise.all([
        getStarterV2ReportingStartersFromDB(p.farmId, tz, p.startDate, p.endDate),
        loadFaultIntervals(p.farmId, tz, p.startDate, p.endDate)
    ]);
    const ctx = { hierarchy, tz, ...buildPonds(hierarchy, reportingStarters) };
    const faults = toFaultEvents(ctx, intervals, { includeInfo: true })
        .sort((a, b) => new Date(b.startAt) - new Date(a.startAt));

    response.status(200).send({
        farmId: p.farmId, sectorId: p.sectorId || null, startDate: p.startDate, endDate: p.endDate, tz,
        eventCount: faults.length,
        failingMost: buildPareto(faults).map(x => ({ fault: x.category, count: x.count })),
        events: faults.map(f => ({
            time: f.startAt,
            pondNames: f.pondNames,
            aeratorName: f.aeratorName,
            fault: f.category,
            amps: f.amps,
            volts: f.volts
        }))
    });
});

// GET /pond-day?pondId=&date= -- the pond day sheet: per-aerator ON / FAULT /
// OFFLINE / OFF segments across the day, hour-by-hour uptime, and the event list.
//   offlineMinutes   packet gap that counts as offline (default 15)
const getPondDay = wrap('pond-day', async (request, response) => {
    const p = parseRangeQuery(request, response);
    if (!p) return;
    const { pondId = '' } = request.query;
    if (!pondId) return response.status(400).send({ message: 'pondId is required' });
    if (p.startDate !== p.endDate) return response.status(400).send({ message: 'pond-day takes a single date' });
    const offlineMinutes = Math.max(toNum(request.query.offlineMinutes, 15), 1);
    const day = p.startDate;

    const ctx = await loadRange(p);
    const pond = ctx.ponds.find(x => x.pondId === pondId);
    if (!pond) {
        const off = ctx.excluded.filter(a => a.pondId === pondId);
        return response.status(404).send({ message: off.length ? 'No V2 data from this pond\'s starters on this date' : (p.sectorId ? 'Pond not found in this sector' : 'Pond not found on this farm') });
    }

    const starterIds = [...new Set(pond.aerators.map(a => a.starterLocationId))];
    const alIds = pond.aerators.map(a => a.aeratorLocationId);
    const [sessions, faultRows, gapRows] = await Promise.all([
        getStarterV2SessionsFromDB(p.farmId, ctx.tz, day, day, alIds),
        loadFaultIntervals(p.farmId, ctx.tz, day, day, starterIds),
        getStarterV2PacketGapsFromDB(p.farmId, ctx.tz, day, day, starterIds, offlineMinutes)
    ]);

    // Day bounds as instants; today stops at now.
    const dayStart = fromZonedTime(`${day}T00:00:00`, ctx.tz).getTime();
    const dayEnd = fromZonedTime(`${addDays(day, 1)}T00:00:00`, ctx.tz).getTime();
    const horizon = Math.min(dayEnd, Date.now());
    const toMin = (t) => Math.round((t - dayStart) / 60000);
    const clip = (from, to) => {
        const s = Math.max(dayStart, new Date(from).getTime());
        const e = Math.min(horizon, new Date(to).getTime());
        return e > s ? [s, e] : null;
    };

    // Offline intervals per starter: in-day gaps + the stretch before the first
    // and after the last packet.
    const offlineByStarter = new Map();
    for (const sid of starterIds) offlineByStarter.set(sid, []);
    for (const g of gapRows) {
        const list = offlineByStarter.get(g.starterLocationId) || [];
        const first = new Date(g.firstAt).getTime(), last = new Date(g.lastAt).getTime();
        if (first - dayStart > offlineMinutes * 60000) list.push([dayStart, first]);
        for (const gap of g.gaps || []) list.push([new Date(gap.from).getTime(), new Date(gap.to).getTime()]);
        if (horizon - last > offlineMinutes * 60000) list.push([last, horizon]);
        offlineByStarter.set(g.starterLocationId, list);
    }
    for (const sid of starterIds) {
        if (!gapRows.find(g => g.starterLocationId === sid) && horizon > dayStart) offlineByStarter.set(sid, [[dayStart, horizon]]);
    }

    const faultEvents = toFaultEvents(ctx, faultRows);
    const runEvents = sessionEvents(ctx, sessions);

    // Paint a minute-resolution timeline per aerator. Priority when they overlap:
    // on > fault > offline > off.
    // ON always wins: if the switch was closed the aerator was running, whatever
    // fault was open, and the starter's own counter (iot.hourly_sessions, which
    // feeds the RUN TIME / uptime tiles) counts it as run time too. Fault time is
    // therefore only the time the aerator was OFF with a fault open.
    const RANK = { off: 0, offline: 1, fault: 2, on: 3 };
    const totalMin = Math.max(0, toMin(horizon));
    const aerators = pond.aerators.map(a => {
        const tl = new Array(totalMin).fill('off');
        const paint = (iv, state) => {
            if (!iv) return;
            for (let m = Math.max(0, toMin(iv[0])); m < Math.min(totalMin, toMin(iv[1])); m++) {
                if (RANK[state] > RANK[tl[m]]) tl[m] = state;
            }
        };
        (offlineByStarter.get(a.starterLocationId) || []).forEach(iv => paint(clip(iv[0], iv[1]), 'offline'));
        const myRuns = runEvents.filter(r => r.aeratorLocationId === a.aeratorLocationId);
        myRuns.forEach(r => paint(clip(r.startAt, r.endAt), 'on'));
        // Connectivity codes (low RSSI, server disconnected) do not stop an
        // aerator, so they stay in the event list but are not painted as fault time.
        const myFaults = faultEvents.filter(f => f.starterLocationId === a.starterLocationId
            && (f.port === null || f.port === a.port)
            && f.faultGroup !== 'Connectivity');
        myFaults.forEach(f => paint(clip(f.startAt, f.endAt), 'fault'));

        const segments = [];
        for (let m = 0; m < tl.length; m++) {
            const last = segments[segments.length - 1];
            if (last && last.state === tl[m]) last.toMin = m + 1;
            else segments.push({ state: tl[m], fromMin: m, toMin: m + 1 });
        }
        const totals = { on: 0, off: 0, fault: 0, offline: 0 };
        segments.forEach(s => { totals[s.state] += s.toMin - s.fromMin; });

        return {
            aeratorLocationId: a.aeratorLocationId, name: a.name, hp: a.hp,
            runMinutes: totals.on,
            faultMinutes: totals.fault,
            starts: myRuns.length,
            segments: segments.map(s => ({
                state: s.state,
                from: new Date(dayStart + s.fromMin * 60000).toISOString(),
                to: new Date(dayStart + s.toMin * 60000).toISOString()
            }))
        };
    });

    const dayTotal = aggregate(ctx, pond.aerators, [day]);
    // HOUR BY HOUR + the tapped hour's panel. All 24 hours come back at once, so a
    // tap only switches which hour the client shows. Same formulas as V1's
    // /api/live-aeration/stats/hourly and /hourlyByAerator, over the aerators whose
    // starter was reporting that hour (run seconds = session ON time, see buildRunIndex):
    //   uptimePct      SUM(run seconds) / (installed aerators * 3600) * 100,
    //                  capped 100 -- an aerator that did not run counts as 0  -> "99%"
    //   aeratorsOn     reporting aerators with run time > 0 in that hour
    //   aeratorsTotal  aerators installed in the pond (Neo4j), so "2/4 on"
    //   minutesOn      that aerator's run seconds / 60              -> "60 min on"
    //   segments       its completed runs ('S' frames) clipped to the hour,
    //                  offset from the top of the hour, for the bar geometry
    // An hour nobody reported is null (grey cell, no panel).
    // Installed = every aerator Neo4j puts in the pond, including ones whose
    // starter never sends V2 data.
    const installedAerators = new Set(ctx.hierarchy.filter(x => x.pondId === pond.pondId).map(x => x.alId)).size;
    const hours = Array.from({ length: 24 }, (_, h) => {
        const reporting = pond.aerators.filter(x => ctx.reportedIdx.get(x.aeratorLocationId)?.get(day)?.[h]);
        if (!reporting.length) return { hour: h, uptimePct: null, aeratorsOn: null, aeratorsTotal: installedAerators, aerators: [] };

        const hourStart = fromZonedTime(`${day}T${String(h).padStart(2, '0')}:00:00`, ctx.tz).getTime();
        const hourEnd = hourStart + 3600 * 1000;
        const secs = reporting.map(x => runSecOf(ctx, x.aeratorLocationId, day, h));
        const total = secs.reduce((a, b) => a + b, 0);

        return {
            hour: h,
            uptimePct: Math.min(100, Math.round(total / installedAerators / 3600 * 100 * 100) / 100),
            aeratorsOn: secs.filter(x => x > 0).length,
            aeratorsTotal: installedAerators,
            aerators: reporting.map((x, i) => ({
                aeratorLocationId: x.aeratorLocationId,
                name: x.name,
                minutesOn: Math.round(secs[i] / 60),
                segments: runEvents
                    .filter(r => r.aeratorLocationId === x.aeratorLocationId)
                    .map(r => [Math.max(hourStart, new Date(r.startAt).getTime()), Math.min(hourEnd, new Date(r.endAt).getTime())])
                    .filter(([a, b]) => b > a)
                    .map(([a, b]) => ({ offsetSeconds: Math.round((a - hourStart) / 1000), durationSeconds: Math.round((b - a) / 1000) }))
            }))
        };
    });

    const events = [
        ...runEvents.flatMap(r => [
            { at: r.startAt, kind: 'RUN_START', aeratorName: r.aeratorName, mode: r.mode, sframeReason: r.sframeReason, portOperated: r.portOperated, durationSec: r.durationSec },
            { at: r.endAt, kind: 'RUN_STOP', aeratorName: r.aeratorName, mode: r.mode, sframeReason: r.sframeReason, portOperated: r.portOperated, durationSec: r.durationSec }
        ]),
        ...faultEvents.map(f => ({ at: f.startAt, kind: 'FAULT', aeratorName: f.aeratorName, category: f.category, severity: f.severity, amps: f.amps, volts: f.volts, durationSec: f.durationSec, stillActive: f.stillActive })),
        ...[...offlineByStarter.entries()].flatMap(([sid, list]) => list.map(iv => ({ at: new Date(iv[0]).toISOString(), kind: 'OFFLINE', starterLocationId: sid, durationSec: Math.round((iv[1] - iv[0]) / 1000) })))
    ]
        .filter(e => { const t = new Date(e.at).getTime(); return t >= dayStart && t < dayEnd; })
        .sort((a, b) => new Date(a.at) - new Date(b.at))
        .map(e => ({ ...e, localTime: formatInTimeZone(new Date(e.at), ctx.tz, 'HH:mm') }));

    response.status(200).send({
        farmId: p.farmId, sectorId: p.sectorId || null, tz: ctx.tz, date: day, asOf: ctx.now,
        pond: { pondId: pond.pondId, pondName: pond.pondName, sectorId: pond.sectorId, sectorName: pond.sectorName, aeratorCount: pond.aerators.length },
        stats: {
            uptimePct: dayTotal.uptimePct,
            // 2 dp so the tile (e.g. "2h 2m") matches the per-aerator rows to the minute.
            avgRunHours: pond.aerators.length ? round(dayTotal.runSec / 3600 / pond.aerators.length, 2) : null,
            faultMinutes: aerators.reduce((s, a) => s + a.faultMinutes, 0),
            hpHours: dayTotal.hpHours
        },
        aerators, hours, events
    });
});

// GET /export -- the report as .xlsx: summary, daily trend, pond x day, faults.
const exportReport = wrap('export', async (request, response) => {
    const p = parseRangeQuery(request, response);
    if (!p) return;
    const ctx = await loadRange(p);
    const faultRows = await loadFaultIntervals(p.farmId, ctx.tz, p.startDate, p.endDate);
    const faults = toFaultEvents(ctx, faultRows);
    const aerators = allAerators(ctx);
    const cur = aggregate(ctx, aerators, ctx.days);

    const excel = new ExcelHelper();

    excel.createSheet('Summary');
    excel.addHeaders([{ header: 'Metric', key: 'k', width: 34 }, { header: 'Value', key: 'v', width: 24 }]);
    excel.addRows([
        ['Range', `${p.startDate} to ${p.endDate} (${ctx.tz})`],
        ['Ponds / aerators', `${ctx.ponds.length} / ${aerators.length}`],
        ['Avg uptime %', cur.uptimePct],
        ['Run hours', cur.runHours],
        ['Aerator-hours lost', round((cur.expectedSec - cur.runSec) / 3600)],
        ['HP-hours', cur.hpHours],
        ['Faults logged', faults.length]
    ]);

    excel.createSheet('Daily trend');
    excel.addHeaders(['Date', 'Uptime %', 'Run hours', 'HP-hours', 'Avg aerators on'].map((h, i) => ({ header: h, key: `c${i}`, width: 16 })));
    excel.addRows(ctx.days.map(day => {
        const a = aggregate(ctx, aerators, [day]);
        const exp = expectedHoursFor(day, ctx.now);
        return [day, a.uptimePct, a.runHours, a.hpHours, exp ? round(a.runSec / 3600 / exp) : ''];
    }));

    excel.createSheet('Pond x day uptime');
    excel.addHeaders([{ header: 'Sector', key: 's', width: 16 }, { header: 'Pond', key: 'p', width: 14 }, { header: 'Avg %', key: 'a', width: 10 },
        ...ctx.days.map(d => ({ header: d.slice(5), key: d, width: 8 }))]);
    excel.addRows(ctx.ponds.map(pd => [
        pd.sectorName, pd.pondName, aggregate(ctx, pd.aerators, ctx.days).uptimePct,
        ...ctx.days.map(d => aggregate(ctx, pd.aerators, [d]).uptimePct ?? '')
    ]));

    excel.createSheet('Faults');
    excel.addHeaders(['Start (local)', 'Pond', 'Aerator', 'Fault', 'Severity', 'Duration (min)', 'Amps', 'Volts', 'Still active']
        .map((h, i) => ({ header: h, key: `f${i}`, width: 18 })));
    excel.addRows(faults
        .sort((a, b) => new Date(b.startAt) - new Date(a.startAt))
        .map(f => [f.localTime, f.pondNames.join(', '), f.aeratorName || 'whole starter', f.category, f.severity, round(f.durationSec / 60, 0), f.amps ?? '', f.volts ?? '', f.stillActive ? 'yes' : 'no']));

    await excel.sendFileToUser(response, `aeration-report-${p.startDate}-to-${p.endDate}.xlsx`);
});

starterV2ReportsRouter.get('/summary', getSummary);
starterV2ReportsRouter.get('/daily-trend', getDailyTrend);
starterV2ReportsRouter.get('/pond-daily', getPondDaily);
starterV2ReportsRouter.get('/pond-ranking', getPondRanking);
starterV2ReportsRouter.get('/pond-hourly', getPondHourly);
starterV2ReportsRouter.get('/faults', getFaults);
starterV2ReportsRouter.get('/pond-day', getPondDay);
starterV2ReportsRouter.get('/export', exportReport);
