// Schedule feed template usage. Lists every schedule-mode feed template, the routines
// (routine_template_daily) created from it per pond, and the slot-update API hits made on those
// routines — who changed what, and which template edits the changes point to.
//
//   GET /api/stats/schedule-template-usage?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD&farmId=X
//
// startDate/endDate filter on routine date; they default to the last 30 days. farmId is optional.
// Every schedule template is listed, including ones with no routines in range. Hits from every slot-update endpoint are included (updateScheduleSlot,
// updateScheduleSlots, updateScheduleSlots/v2), each tagged with the endpoint that made it.
//
// Where a hit comes from: every slot-update endpoint writes a SCHEDULE_SLOTS_UPDATED row to
// live_feed.routine_logs holding the routine snapshot *after* the update, but not the endpoint name.
// bo.user_log_activity holds the endpoint and the request body, but only for requests whose token has
// a displayDeviceId. A routine log is attributed to an endpoint when a user_log_activity row for the
// same routine (found through its slotIds) was written within MATCH_WINDOW_MS of it.
// The before state of a hit is the previous routine_logs snapshot of the same routine.

import express from 'express';
import { DateTime } from 'luxon';
import { driver } from '../interfaces/db/neo4j_context.js';
import { pool } from '../interfaces/db/db_context.js';
import { logger } from '../interfaces/logger.js';
import { ROUTINE_lOG_TYPE } from '../enum.js';

const { Router } = express;
export const scheduleTemplateUsageRouter = Router();

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_RANGE_DAYS = 30;
const MATCH_WINDOW_MS = 5000;
const SLOT_UPDATE_ENDPOINTS = ['updateScheduleSlot', 'updateScheduleSlots', 'updateScheduleSlots/v2'];
const SLOT_FIELDS = ['startTime', 'endTime', 'isActive', 'totalFeed', 'feedRate', 'esf', 'feedInterval'];
// Smallest gap (percentage points) between a slot's template share and its routine share worth reporting.
const MIN_RATIO_DIFF_PCT = 2;

// Original templates only (parent_template_id IS NULL); routines on a versioned copy roll up to it.
const TEMPLATES_SQL = `
    SELECT
        t.id, t.tenant_id, t.farm_id, t.template_name, t.is_fixed, t.reset_time,
        t.created_at, t.updated_at,
        COALESCE((
            SELECT JSON_AGG(jsonb_build_object('feedRatio', s.feed_ratio, 'startTime', s.start_time, 'endTime', s.end_time)
                   ORDER BY CASE WHEN t.reset_time IS NOT NULL AND s.start_time < t.reset_time THEN 1 ELSE 0 END, s.start_time)
            FROM live_feed.feed_template_slots s
            WHERE s.feed_template_id = t.id
        ), '[]') AS slots
    FROM live_feed.feed_templates t
    WHERE t.mode = 'schedule' AND t.parent_template_id IS NULL
      AND ($1::varchar IS NULL OR t.farm_id = $1)
    ORDER BY t.farm_id, t.id
`;

const ROUTINES_SQL = `
    SELECT
        rtd.id, COALESCE(ft.parent_template_id, ft.id) AS template_id,
        rtd.farm_id, rtd.pond_id, rtd.pond_name, rtd.zone_id, rtd.zone_name, rtd.level,
        TO_CHAR(rtd.routine_date, 'YYYY-MM-DD') AS routine_date, rtd.is_soft_deleted
    FROM live_feed.routine_template_daily rtd
    JOIN live_feed.feed_templates ft ON ft.id = rtd.feed_template_id
    WHERE COALESCE(ft.parent_template_id, ft.id) = ANY($1::int[])
      AND rtd.routine_date BETWEEN $2::date AND $3::date
`;

// Every snapshot of the routines in range, oldest first, so each update can be diffed against
// the snapshot before it (creation, a previous update, a routine template update...).
const ROUTINE_LOGS_SQL = `
    SELECT rl.id, rl.action, rl.user_id, rl.user_name, rl.created_at,
           (rl.data->>'id')::int AS routine_id, rl.data->'slots' AS slots
    FROM live_feed.routine_logs rl
    WHERE rl.mode = 'schedule'
      AND rl.date BETWEEN $2::date AND $3::date
      AND (rl.data->>'id')::int = ANY($1::int[])
    ORDER BY rl.created_at, rl.id
`;

const ACTIVITY_SQL = `
    SELECT id, end_point, user_name, created_at, log_data
    FROM bo.user_log_activity
    WHERE end_point = ANY($1::varchar[])
      AND created_at BETWEEN $2::timestamptz AND $3::timestamptz
`;

const SLOT_ROUTINE_SQL = `
    SELECT id, routine_template_daily_id FROM live_feed.daily_routine_slots WHERE id = ANY($1::int[])
`;

const toHHMM = (minutes) => {
    if (minutes === null || minutes === undefined || !Number.isFinite(Number(minutes))) return null;
    const m = ((Number(minutes) % 1440) + 1440) % 1440;
    return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

const round = (n, dp = 2) => (Number.isFinite(n) ? Number(n.toFixed(dp)) : null);

function parseQuery(query) {
    const today = DateTime.utc().toISODate();
    const endDate = query.endDate || today;
    const startDate = query.startDate || DateTime.fromISO(endDate).minus({ days: DEFAULT_RANGE_DAYS - 1 }).toISODate();
    for (const [name, value] of [['startDate', startDate], ['endDate', endDate]]) {
        if (!ISO_DATE.test(value) || !DateTime.fromISO(value).isValid) throw new Error(`${name} must be YYYY-MM-DD`);
    }
    if (startDate > endDate) throw new Error('startDate must be on or before endDate');
    return {
        startDate, endDate,
        farmId: query.farmId || null
    };
}

async function getFarmNames(farmIds) {
    if (farmIds.length === 0) return {};
    const session = driver.session();
    try {
        const result = await session.run(`MATCH (f:Farm) WHERE f.id IN $farmIds RETURN f.id AS id, f.name AS name`, { farmIds });
        return Object.fromEntries(result.records.map(r => [r.get('id'), r.get('name')]));
    } catch (error) {
        logger.error(`schedule-template-usage farm names: ${error.message}`);
        return {};
    } finally {
        await session.close();
    }
}

// Slot ids sent in a user_log_activity body: one slot object for updateScheduleSlot, or the
// slots array spread into {"0": {...}, "1": {...}} for the batch endpoints.
function slotIdsFromActivity(logData) {
    if (!logData || typeof logData !== 'object') return [];
    if (logData.slotId) return [Number(logData.slotId)];
    return Object.values(logData).map(s => Number(s?.slotId)).filter(Number.isFinite);
}

// Links each SCHEDULE_SLOTS_UPDATED routine log to the user_log_activity request behind it.
async function attributeEndpoints(updateLogs, startDate, endDate) {
    const from = DateTime.fromISO(startDate).minus({ days: 1 }).toISO();
    const to = DateTime.fromISO(endDate).plus({ days: 3 }).toISO();
    const { rows: activities } = await pool.query(ACTIVITY_SQL, [SLOT_UPDATE_ENDPOINTS, from, to]);

    const slotIds = [...new Set(activities.flatMap(a => slotIdsFromActivity(a.log_data)))];
    const slotRoutine = new Map();
    if (slotIds.length > 0) {
        const { rows } = await pool.query(SLOT_ROUTINE_SQL, [slotIds]);
        rows.forEach(r => slotRoutine.set(Number(r.id), Number(r.routine_template_daily_id)));
    }

    const activitiesByRoutine = new Map();
    for (const a of activities) {
        const routineId = slotIdsFromActivity(a.log_data).map(id => slotRoutine.get(id)).find(Boolean);
        if (!routineId) continue;
        if (!activitiesByRoutine.has(routineId)) activitiesByRoutine.set(routineId, []);
        activitiesByRoutine.get(routineId).push({ ...a, time: new Date(a.created_at).getTime(), used: false });
    }

    const attribution = new Map();
    for (const log of updateLogs) {
        const time = new Date(log.created_at).getTime();
        let best = null;
        for (const a of activitiesByRoutine.get(log.routine_id) || []) {
            const gap = Math.abs(time - a.time);
            if (!a.used && gap <= MATCH_WINDOW_MS && (!best || gap < best.gap)) best = { a, gap };
        }
        if (best) {
            best.a.used = true;
            attribution.set(log.id, { endpoint: best.a.end_point, activityId: best.a.id, request: best.a.log_data });
        }
    }
    return attribution;
}

// Field-level differences between two snapshots of a routine's slots, matched by slotId.
function diffSlots(beforeSlots, afterSlots, templateIndexBySlot) {
    const before = new Map((beforeSlots || []).map(s => [Number(s.slotId), s]));
    const after = new Map((afterSlots || []).map(s => [Number(s.slotId), s]));
    const changes = [];
    for (const [slotId, a] of after) {
        const b = before.get(slotId);
        const base = { slotId, templateSlotIndex: templateIndexBySlot.get(slotId) ?? null, slot: `${toHHMM(a.startTime)}-${toHHMM(a.endTime)}` };
        if (!b) {
            changes.push({ ...base, type: 'added', to: pickSlot(a) });
            continue;
        }
        for (const field of SLOT_FIELDS) {
            if (!sameValue(b[field], a[field])) {
                changes.push({ ...base, type: 'changed', field, from: b[field] ?? null, to: a[field] ?? null, ...timeLabels(field, b[field], a[field]) });
            }
        }
    }
    for (const [slotId, b] of before) {
        if (!after.has(slotId)) changes.push({ slotId, templateSlotIndex: templateIndexBySlot.get(slotId) ?? null, slot: `${toHHMM(b.startTime)}-${toHHMM(b.endTime)}`, type: 'removed', from: pickSlot(b) });
    }
    return changes;
}

const sameValue = (x, y) => (typeof x === 'number' || typeof y === 'number') ? Math.abs(Number(x) - Number(y)) < 1e-6 : x === y;
const pickSlot = (s) => Object.fromEntries(SLOT_FIELDS.map(f => [f, s[f] ?? null]));
const timeLabels = (field, from, to) => (field === 'startTime' || field === 'endTime') ? { fromLabel: toHHMM(from), toLabel: toHHMM(to) } : {};

// Template slot index of every routine slot. Routine creation copies the template's slots in
// order, so the creation snapshot gives the mapping; without one, fall back to matching start times.
function templateSlotIndexes(creationSlots, firstSlots, templateSlots) {
    const map = new Map();
    if (creationSlots && creationSlots.length === templateSlots.length) {
        creationSlots.forEach((s, i) => map.set(Number(s.slotId), i));
        return map;
    }
    (firstSlots || []).forEach(s => {
        const i = templateSlots.findIndex(t => Number(t.startTime) === Number(s.startTime));
        if (i >= 0) map.set(Number(s.slotId), i);
    });
    return map;
}

// Compares a routine's slots after its last attributed update with the template, field by field.
// Returns one entry per template field that the routine no longer matches.
function deviationsFromTemplate(finalSlots, templateSlots, templateIndexBySlot) {
    const deviations = [];
    const activeTotal = (finalSlots || []).filter(s => s.isActive !== false).reduce((sum, s) => sum + (Number(s.totalFeed) || 0), 0);
    const ratioTotal = templateSlots.reduce((sum, t) => sum + (Number(t.feedRatio) || 0), 0);
    const seen = new Set();
    for (const s of finalSlots || []) {
        const i = templateIndexBySlot.get(Number(s.slotId));
        if (i === undefined) {
            deviations.push({ templateSlotIndex: null, field: 'extraSlot', to: `${toHHMM(s.startTime)}-${toHHMM(s.endTime)}` });
            continue;
        }
        seen.add(i);
        const t = templateSlots[i];
        if (Number(s.startTime) !== Number(t.startTime)) deviations.push({ templateSlotIndex: i, field: 'startTime', from: t.startTime, to: Number(s.startTime) });
        if (Number(s.endTime) !== Number(t.endTime)) deviations.push({ templateSlotIndex: i, field: 'endTime', from: t.endTime, to: Number(s.endTime) });
        if (s.isActive === false) deviations.push({ templateSlotIndex: i, field: 'isActive', from: true, to: false });
        if (s.isActive !== false && activeTotal > 0 && ratioTotal > 0 && t.feedRatio !== null) {
            const templatePct = (Number(t.feedRatio) / ratioTotal) * 100;
            const routinePct = (Number(s.totalFeed) / activeTotal) * 100;
            if (Math.abs(templatePct - routinePct) >= MIN_RATIO_DIFF_PCT) deviations.push({ templateSlotIndex: i, field: 'feedRatio', from: round(templatePct, 1), to: round(routinePct, 1) });
        }
    }
    templateSlots.forEach((t, i) => { if (!seen.has(i)) deviations.push({ templateSlotIndex: i, field: 'missingSlot', from: `${toHHMM(t.startTime)}-${toHHMM(t.endTime)}` }); });
    return deviations;
}

// Turns per-routine deviations into template edit suggestions: a field/value that the updated
// routines keep moving to. share = routines with that exact value / routines updated.
function suggestTemplateChanges(deviationsByRoutine, templateSlots) {
    const updatedRoutines = deviationsByRoutine.length;
    if (updatedRoutines === 0) return [];
    const groups = new Map();
    for (const deviations of deviationsByRoutine) {
        const counted = new Set();
        for (const d of deviations) {
            // feedRatio is compared as a whole-percent bucket so near-identical shares group together.
            const value = d.field === 'feedRatio' ? Math.round(d.to) : d.to;
            const key = `${d.templateSlotIndex}|${d.field}|${value}`;
            if (counted.has(key)) continue;
            counted.add(key);
            if (!groups.has(key)) groups.set(key, { ...d, to: value, routines: 0 });
            groups.get(key).routines++;
        }
    }
    return [...groups.values()]
        .map(g => {
            const t = g.templateSlotIndex !== null ? templateSlots[g.templateSlotIndex] : null;
            const share = round(g.routines / updatedRoutines, 2);
            return {
                templateSlotIndex: g.templateSlotIndex,
                templateSlot: t ? `${toHHMM(t.startTime)}-${toHHMM(t.endTime)}` : null,
                field: g.field,
                from: g.from ?? null,
                to: g.to ?? null,
                routines: g.routines,
                updatedRoutines,
                share,
                suggestion: describeSuggestion(g, t, share)
            };
        })
        .sort((a, b) => b.routines - a.routines || (a.templateSlotIndex ?? 99) - (b.templateSlotIndex ?? 99));
}

function describeSuggestion(g, t, share) {
    const slot = t ? `slot ${g.templateSlotIndex + 1} (${toHHMM(t.startTime)}-${toHHMM(t.endTime)})` : 'template';
    const where = `${g.routines} of the updated routines (${Math.round(share * 100)}%)`;
    switch (g.field) {
        case 'startTime': return `Move ${slot} start ${toHHMM(g.from)} -> ${toHHMM(g.to)}: ${where} changed it`;
        case 'endTime': return `Move ${slot} end ${toHHMM(g.from)} -> ${toHHMM(g.to)}: ${where} changed it`;
        case 'isActive': return `Consider removing ${slot}: ${where} deactivated it`;
        case 'feedRatio': return `Set ${slot} share ${g.from}% -> ~${g.to}% of the day's feed: ${where} reweighted it`;
        case 'extraSlot': return `Consider adding a slot ${g.to}: ${where} added it`;
        case 'missingSlot': return `${slot} was missing in ${where}`;
        default: return `${slot} ${g.field} changed in ${where}`;
    }
}

// What the hits on a template's routines changed, per template slot and field: how many hits and
// routines touched it, and the most common new value. Covers fields the template doesn't hold
// (esf, feedRate, feedInterval, totalFeed) as well as times and on/off.
function summariseEdits(updatedRoutines, templateSlots) {
    const groups = new Map();
    for (const routine of updatedRoutines) {
        for (const hit of routine.hits) {
            for (const c of hit.changes || []) {
                const field = c.type === 'changed' ? c.field : c.type;
                const key = `${c.templateSlotIndex}|${field}`;
                if (!groups.has(key)) groups.set(key, { templateSlotIndex: c.templateSlotIndex, field, hits: 0, routines: new Set(), values: new Map() });
                const g = groups.get(key);
                g.hits++;
                g.routines.add(routine.routineTemplateDailyId);
                const value = c.type === 'changed' ? c.to : c.slot;
                g.values.set(value, (g.values.get(value) || 0) + 1);
            }
        }
    }
    return [...groups.values()].map(g => {
        const t = g.templateSlotIndex !== null ? templateSlots[g.templateSlotIndex] : null;
        const [mostCommonValue, mostCommonCount] = [...g.values].sort((a, b) => b[1] - a[1])[0];
        return {
            templateSlotIndex: g.templateSlotIndex,
            templateSlot: t ? `${toHHMM(t.startTime)}-${toHHMM(t.endTime)}` : null,
            field: g.field,
            hits: g.hits,
            routines: g.routines.size,
            mostCommonValue,
            mostCommonValueLabel: (g.field === 'startTime' || g.field === 'endTime') ? toHHMM(mostCommonValue) : undefined,
            mostCommonCount
        };
    }).sort((a, b) => b.routines - a.routines || b.hits - a.hits);
}

async function getReport({ startDate, endDate, farmId }) {
    const startedAt = Date.now();
    const { rows: templates } = await pool.query(TEMPLATES_SQL, [farmId]);
    const templateIds = templates.map(t => t.id);
    const { rows: routines } = templateIds.length ? await pool.query(ROUTINES_SQL, [templateIds, startDate, endDate]) : { rows: [] };
    const routineIds = routines.map(r => r.id);
    const { rows: logs } = routineIds.length ? await pool.query(ROUTINE_LOGS_SQL, [routineIds, startDate, endDate]) : { rows: [] };

    const updateLogs = logs.filter(l => l.action === ROUTINE_lOG_TYPE.SCHEDULE_SLOTS_UPDATED);
    const attribution = await attributeEndpoints(updateLogs, startDate, endDate);

    const logsByRoutine = new Map();
    logs.forEach(l => {
        if (!logsByRoutine.has(l.routine_id)) logsByRoutine.set(l.routine_id, []);
        logsByRoutine.get(l.routine_id).push(l);
    });


    const templateById = new Map(templates.map(t => [t.id, t]));
    const farmNames = await getFarmNames([...new Set(templates.map(t => t.farm_id).filter(Boolean))]);

    // template -> pond/zone -> routines with their updates
    const usage = new Map();
    for (const routine of routines) {
        const template = templateById.get(routine.template_id);
        const routineLogs = logsByRoutine.get(routine.id) || [];
        const creation = routineLogs.find(l => l.action === ROUTINE_lOG_TYPE.ROUTINE_CREATION);
        const templateIndexBySlot = templateSlotIndexes(creation?.slots, routineLogs[0]?.slots, template.slots);

        const hits = [];
        let previous = null;
        for (const log of routineLogs) {
            const attributed = attribution.get(log.id);
            if (log.action === ROUTINE_lOG_TYPE.SCHEDULE_SLOTS_UPDATED) {
                hits.push({
                    routineLogId: log.id,
                    at: log.created_at,
                    userName: log.user_name,
                    endpoint: attributed?.endpoint || 'unattributed',
                    userActivityId: attributed?.activityId ?? null,
                    changes: previous ? diffSlots(previous.slots, log.slots, templateIndexBySlot) : null,
                    slotsAfter: log.slots
                });
            }
            previous = log;
        }

        const key = `${routine.pond_id}|${routine.zone_id || ''}`;
        if (!usage.has(routine.template_id)) usage.set(routine.template_id, new Map());
        const ponds = usage.get(routine.template_id);
        if (!ponds.has(key)) {
            ponds.set(key, {
                pondId: routine.pond_id, pondName: routine.pond_name,
                zoneId: routine.zone_id, zoneName: routine.zone_name, level: routine.level,
                routineCount: 0, softDeletedRoutines: 0, routinesUpdated: 0, updateHits: 0,
                firstRoutineDate: routine.routine_date, lastRoutineDate: routine.routine_date,
                routines: []
            });
        }
        const pond = ponds.get(key);
        pond.routineCount++;
        if (routine.is_soft_deleted) pond.softDeletedRoutines++;
        if (routine.routine_date < pond.firstRoutineDate) pond.firstRoutineDate = routine.routine_date;
        if (routine.routine_date > pond.lastRoutineDate) pond.lastRoutineDate = routine.routine_date;
        if (hits.length > 0) {
            pond.routinesUpdated++;
            pond.updateHits += hits.length;
            pond.routines.push({
                routineTemplateDailyId: routine.id,
                routineDate: routine.routine_date,
                updateHits: hits.length,
                deviationsFromTemplate: deviationsFromTemplate(hits[hits.length - 1].slotsAfter, template.slots, templateIndexBySlot),
                hits: hits.map(({ slotsAfter, ...h }) => h)
            });
        }
    }

    const templateRows = templates.map(t => {
        const ponds = [...(usage.get(t.id)?.values() || [])]
            .map(p => ({ ...p, routines: p.routines.sort((a, b) => a.routineDate.localeCompare(b.routineDate)) }))
            .sort((a, b) => b.updateHits - a.updateHits || b.routineCount - a.routineCount || String(a.pondName).localeCompare(String(b.pondName)));
        const updatedRoutines = ponds.flatMap(p => p.routines);
        return {
            templateId: t.id,
            templateName: t.template_name,
            farmId: t.farm_id,
            farmName: farmNames[t.farm_id] || null,
            isFixed: t.is_fixed,
            resetTime: t.reset_time,
            createdAt: t.created_at,
            updatedAt: t.updated_at,
            slots: t.slots.map((s, i) => ({ index: i, ...s, start: toHHMM(s.startTime), end: toHHMM(s.endTime) })),
            routineCount: ponds.reduce((n, p) => n + p.routineCount, 0),
            pondCount: ponds.length,
            routinesUpdated: updatedRoutines.length,
            updateHits: ponds.reduce((n, p) => n + p.updateHits, 0),
            editSummary: summariseEdits(updatedRoutines, t.slots),
            suggestedChanges: suggestTemplateChanges(updatedRoutines.map(r => r.deviationsFromTemplate), t.slots),
            ponds
        };
    })
        .sort((a, b) => b.updateHits - a.updateHits || b.routineCount - a.routineCount || a.templateId - b.templateId);

    const report = {
        filters: { startDate, endDate, farmId },
        summary: {
            templates: templates.length,
            templatesUsed: templateRows.filter(t => t.routineCount > 0).length,
            templatesUpdated: templateRows.filter(t => t.updateHits > 0).length,
            routines: routines.length,
            routinesUpdated: templateRows.reduce((n, t) => n + t.routinesUpdated, 0),
            updateHits: templateRows.reduce((n, t) => n + t.updateHits, 0)
        },
        templates: templateRows
    };
    logger.info(`schedule-template-usage ${startDate}..${endDate}:${report.summary.updateHits} hits on ${report.summary.routinesUpdated} routines (${Date.now() - startedAt}ms)`);
    return report;
}

scheduleTemplateUsageRouter.get('/schedule-template-usage', async (req, res) => {
    let params;
    try {
        params = parseQuery(req.query);
    } catch (error) {
        return res.status(400).json({ error: error.message });
    }
    try {
        const report = await getReport(params);
        res.set('Cache-Control', 'no-store').json(report);
    } catch (error) {
        logger.error(`schedule-template-usage failed: ${error.stack || error.message}`);
        res.status(500).json({ error: error.message });
    }
});
