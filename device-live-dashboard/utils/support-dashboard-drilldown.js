// Support dashboard drill-downs — pure JS, no DB access.
// Two jobs, both over the raw tickets getSupportTickets() returns:
//   applyDashboardFilters  the dashboard's filter bar; applied before
//                          computeDashboard so every tile honours it
//   selectTileTickets      the tickets behind one tile / chart cell, using the
//                          same per-ticket rules computeDashboard counts with
//                          (utils/support-dashboard-metrics.js), so a tile's
//                          number and its click-through list always agree
//
// List-valued params are comma-separated.

import {
    ACTIVE, istDateKey, ageDays, cohortKeyOf, productOf, assigneesOf, farmOf,
    istWeekMondayKey, addDaysKey, resolutionClassOf, RESOLUTION_SLA,
    ackClassOf, estClassOf, canon,
} from './support-dashboard-metrics.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const COHORT_KEYS = ['0-1 day', '1-3 days', '3-7 days', '> 7 days'];

export class DrilldownError extends Error {}
const fail = (msg) => { throw new DrilldownError(msg); };

const parseList = (v) => String(v || '').split(',').map(s => s.trim()).filter(Boolean);

// Status values are matched case-insensitively (the RCA report always did),
// and the raw DB 'developer_closed' reaches the dashboard as 'Assignee Closed'.
const normStatus = (s) => {
    const k = s.toLowerCase().replace(/[\s_-]/g, '');
    return k === 'developerclosed' || k === 'assigneeclosed' ? 'Assignee Closed' : k;
};

const requireDate = (q, key) => {
    const v = q[key];
    if (!v) fail(`${key} is required (YYYY-MM-DD)`);
    if (!DATE_RE.test(v)) fail(`${key} must be YYYY-MM-DD`);
    return v;
};

const oneOf = (q, key, allowed, { required = false } = {}) => {
    const v = q[key];
    if (!v) {
        if (required) fail(`${key} is required (${allowed.join(' | ')})`);
        return null;
    }
    if (!allowed.includes(v)) fail(`${key} must be one of ${allowed.join(' | ')}`);
    return v;
};

// ─── Global filter (the dashboard's Filters panel) ──────────────────────────
//   range         Date Range preset: 1d | 2d | 5d | 1w | 2w | 1m — tickets
//                 raised in the last 24h / 48h / 5 / 7 / 14 / 30 days
//   startDate / endDate   Date Range "Custom": raised_at IST date, inclusive
//   status        open | acknowledged | inprogress | closed (also
//                 Assignee Closed), or 'active' for the non-closed ones
//   priority      SUPER CRITICAL | CRITICAL | NORMAL
//   sla           ACK BREACH | RESOLUTION BREACH | SLA HELD | ON TRACK — the
//                 ticket's sla_tags (callers attach them, see needsSlaTags)
//   farmId        t.farm_id;  farm = farm name as the Farms panel shows it
//   pondId        t.pond_id
//   productType   product as the panels show it (FeederSW+HW, Unspecified, ...)
//   category      ticket category
//   assignee      canon name as the panels show it; 'Unassigned' = no assignee
//   raisedBy      t.raised_by
// No params = "Clear Filters". Lists are comma-separated; values within one
// filter are OR-ed, different filters are AND-ed.
const RANGE_DAYS = { '1d': 1, '2d': 2, '5d': 5, '1w': 7, '2w': 14, '1m': 30 };

export const readDashboardFilters = (q, now = Date.now()) => {
    const f = {
        range: q.range || null,
        startDate: q.startDate || null,
        endDate: q.endDate || null,
        status: parseList(q.status).map(normStatus),
        priority: parseList(q.priority),
        sla: parseList(q.sla),
        farmId: parseList(q.farmId),
        farm: parseList(q.farm),
        pondId: parseList(q.pondId),
        productType: parseList(q.productType),
        category: parseList(q.category),
        // Normalised like assigneesOf() so 'sridhar' / 'SRIDHAR' match the
        // panel name 'Sridhar' (canon('unassigned') is still 'Unassigned').
        assignee: parseList(q.assignee).map(canon),
        raisedBy: parseList(q.raisedBy),
    };
    if (f.range && !RANGE_DAYS[f.range]) fail(`range must be one of ${Object.keys(RANGE_DAYS).join(' | ')}`);
    if (f.range && (f.startDate || f.endDate)) fail('Use either range or startDate / endDate, not both');
    if (f.startDate && !DATE_RE.test(f.startDate)) fail('startDate must be YYYY-MM-DD');
    if (f.endDate && !DATE_RE.test(f.endDate)) fail('endDate must be YYYY-MM-DD');
    if (f.startDate && f.endDate && f.startDate > f.endDate) fail('startDate must be on or before endDate');
    // The instant a preset reaches back to, echoed so the client can show it.
    f.raisedSince = f.range ? new Date(now - RANGE_DAYS[f.range] * 86400000).toISOString() : null;
    return f;
};

// The sla filter reads t.sla_tags, which the plain ticket query doesn't carry.
export const needsSlaTags = (f) => f.sla.length > 0;

const statusMatches = (t, wanted) => wanted.some(s => (s === 'active' ? ACTIVE.has(t.status) : t.status === s));

const assigneeMatches = (t, wanted) => {
    const devs = assigneesOf(t);
    return wanted.some(w => (w === 'Unassigned' ? devs.length === 0 : devs.includes(w)));
};

export const applyDashboardFilters = (tickets, f) => tickets.filter(t =>
    (!f.raisedSince || (t.raised_at && new Date(t.raised_at) >= new Date(f.raisedSince)))
    && (!f.sla.length || f.sla.some(s => (t.sla_tags || []).includes(s)))
    && (!f.raisedBy.length || f.raisedBy.includes(t.raised_by))
    && (!f.farmId.length || f.farmId.includes(String(t.farm_id)))
    && (!f.farm.length || f.farm.includes(farmOf(t)))
    && (!f.pondId.length || f.pondId.includes(String(t.pond_id)))
    && (!f.priority.length || f.priority.includes(t.priority))
    && (!f.category.length || f.category.includes(t.category))
    && (!f.assignee.length || assigneeMatches(t, f.assignee))
    && (!f.productType.length || f.productType.includes(productOf(t)))
    && (!f.status.length || statusMatches(t, f.status))
    && (!f.startDate || (t.raised_at && istDateKey(t.raised_at) >= f.startDate))
    && (!f.endDate || (t.raised_at && istDateKey(t.raised_at) <= f.endDate))
);

// ─── Tiles ──────────────────────────────────────────────────────────────────
// Each tile returns a predicate built from its own params. Names follow the
// getDashboardReport payload keys.

const isActive = (t) => ACTIVE.has(t.status);
const activeWithPriority = (priority) => (t) => isActive(t) && t.priority === priority;

// The weekly panels cover this IST week + the previous one.
const weekKeysFor = (now) => {
    const current = istWeekMondayKey(now);
    return [addDaysKey(current, -7), current];
};

// Weekly SLA tiles: `week` (Monday key, one of the two shown) and `result`
// (within | breach; pending only when asked, as the bars leave it out).
const weeklyTile = (classify, { needsAssignee }) => (q, now) => {
    const weeks = weekKeysFor(now);
    const week = oneOf(q, 'week', weeks);
    const result = oneOf(q, 'result', ['within', 'breach', 'pending']);
    return (t) => {
        const c = classify(t, now);
        if (!c) return false;
        const wk = istWeekMondayKey(c.atMs);
        if (!(week ? wk === week : weeks.includes(wk))) return false;
        if (needsAssignee && assigneesOf(t).length === 0) return false;
        return result ? c.cls === result : c.cls !== 'pending';
    };
};

const resolutionClassifier = (priority) => (t, now) => {
    if (t.priority !== priority) return null;
    const { slaSecs, skipSunday } = RESOLUTION_SLA[priority];
    return resolutionClassOf(t, slaSecs, skipSunday, now);
};

// Root Cause & Resolution panel scope: closed Bug tickets (see
// buildRootCauseReport). Optional `product_type` is the raw device_type, sent
// exactly as the panel sends it to getRootCauseResolutionReport.
const closedBug = (q) => (t) => t.status === 'closed' && t.category === 'Bug'
    && (!q.product_type || t.device_type === q.product_type);

const requireParam = (q, key) => q[key] || fail(`${key} is required`);

// One entry per dashboard section; names follow the getDashboardReport keys.
const TILES = {
    // Summary. ACTIVE / CRITICAL / NORMAL and their OPEN / ACK / IN-PROG
    // boxes are `active` narrowed by the priority and status filters.
    total: () => () => true,
    active: () => isActive,
    closed: () => (t) => t.status === 'closed',
    // AGED · ACTIVE: days=1|7|14.
    aged: (q, now) => {
        const days = Number(q.days);
        if (!q.days || !Number.isFinite(days) || days < 0) fail('days is required (1 | 7 | 14)');
        return (t) => isActive(t) && ageDays(t, now) >= days;
    },

    // Daily Trend · Created vs Closed vs Backlog: `date` + `series`.
    //   created  raised that IST day
    //   closed   closed tickets whose updated_at falls that day (as the trend)
    //   backlog  raised on/before the day and not closed by its end
    trend: (q) => {
        const date = requireDate(q, 'date');
        const series = oneOf(q, 'series', ['created', 'closed', 'backlog'], { required: true });
        const closedBy = (t) => t.status === 'closed' && t.updated_at && istDateKey(t.updated_at) <= date;
        if (series === 'created') return (t) => t.raised_at && istDateKey(t.raised_at) === date;
        if (series === 'closed') return (t) => t.status === 'closed' && t.updated_at && istDateKey(t.updated_at) === date;
        return (t) => t.raised_at && istDateKey(t.raised_at) <= date && !closedBy(t);
    },

    // Ticket Aging Cohort: `bucket`; a bar segment adds the status filter.
    cohort: (q, now) => {
        const bucket = oneOf(q, 'bucket', COHORT_KEYS, { required: true });
        return (t) => isActive(t) && cohortKeyOf(t, now) === bucket;
    },

    // Category × Assignee (All / · Critical / · Super Critical), By Product
    // Type, Active Tickets · Category × Assignee (treemap), Active tickets ·
    // by Farm: active tickets, the clicked cell / bar / segment / total passed
    // as filters (category, assignee, productType, farm, status). A ticket with
    // several assignees sits in each of their cells.
    matrix: () => isActive,
    matrixCritical: () => activeWithPriority('CRITICAL'),
    matrixSuperCritical: () => activeWithPriority('SUPER CRITICAL'),
    pts: () => isActive,
    treemap: () => isActive,
    farms: () => isActive,

    // The four "· last 2 weeks" panels — optional `week`, `result`.
    ackByWeek: weeklyTile(ackClassOf, { needsAssignee: true }),
    estByWeek: weeklyTile((t) => estClassOf(t), { needsAssignee: true }),
    closeSlaSuperByWeek: weeklyTile(resolutionClassifier('SUPER CRITICAL'), { needsAssignee: false }),
    closeSlaCritByWeek: weeklyTile(resolutionClassifier('CRITICAL'), { needsAssignee: false }),

    // Root Cause & Resolution: the "closed bugs" badge, a Root Cause bar
    // (`rootCause`) and a Resolution bar (`resolution`).
    closedBugs: (q) => closedBug(q),
    rootCause: (q) => {
        const name = requireParam(q, 'rootCause');
        const inScope = closedBug(q);
        return (t) => inScope(t) && t.root_cause === name;
    },
    resolution: (q) => {
        const name = requireParam(q, 'resolution');
        const inScope = closedBug(q);
        return (t) => inScope(t) && t.resolution_applied === name;
    },
};

export const DASHBOARD_TILES = Object.keys(TILES);

// Root Cause & Resolution panel from already-filtered tickets: closed Bug
// tickets, optionally one raw `product_type`. Root causes and resolutions are
// two independent lists (a ticket counts once on each side), most first.
//   withProductTypes   also return the product-type list with its counts
//   productTypeTickets tickets that list counts over (default: `tickets`)
export const buildRootCauseReport = (tickets, q, { withProductTypes = false, productTypeTickets = tickets } = {}) => {
    const scope = tickets.filter(closedBug(q));
    const countBy = (key) => {
        const m = {};
        for (const t of scope) if (t[key]) m[t[key]] = (m[t[key]] || 0) + 1;
        return Object.entries(m).map(([name, count]) => ({ name, count }))
            .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    };
    const report = {
        product_type: q.product_type || null,
        total_tickets: scope.length,
        // how many of them actually carry each field, so the UI can tell "no
        // data recorded" apart from "no tickets"
        root_cause_count: scope.filter(t => t.root_cause != null).length,
        resolution_count: scope.filter(t => t.resolution_applied != null).length,
        root_causes: countBy('root_cause'),
        resolutions: countBy('resolution_applied'),
    };
    if (withProductTypes) {
        const m = {};
        for (const t of productTypeTickets.filter(closedBug({}))) if (t.device_type) m[t.device_type] = (m[t.device_type] || 0) + 1;
        report.product_types = Object.entries(m).map(([product_type, count]) => ({ product_type, count }))
            .sort((a, b) => b.count - a.count || a.product_type.localeCompare(b.product_type));
    }
    return report;
};

// Tickets behind `tile` from already-filtered tickets, newest first.
export const selectTileTickets = (tickets, tile, q, now = Date.now()) => {
    const build = TILES[tile];
    if (!build) fail(`tile must be one of ${DASHBOARD_TILES.join(', ')}`);
    const match = build(q, now);
    return tickets
        .filter(t => match(t))
        .sort((a, b) => new Date(b.raised_at) - new Date(a.raised_at));
};
