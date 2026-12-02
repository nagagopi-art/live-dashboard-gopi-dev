import express from 'express';
import { logger } from '../interfaces/logger.js';
import { authenticateUser } from './auth-platform.js';
import {
    getUserSessionFromDB,
    createUserSessionToDB,
    closeUserSessionToDB,
    insertUserEventsToDB,
    getUserSessionsFromDB,
    getUserSessionEventsFromDB,
    getModuleUsageFromDB,
    getScreenUsageFromDB,
    getUserUsageFromDB,
    getUsageTrendsFromDB,
    getScreenFlowsFromDB,
    getActionUsageFromDB
} from '../interfaces/db/user-analytics.js';

// Frontend screen / usage analytics.
//
// Ingestion (called by the web app; headers: displaydeviceid, appversion):
//   POST /sessions/start   on every page load / refresh: closes the sent
//                          sessionId (if any) and creates a new session
//   POST /events           batch of CLOSED event trees, sent every few minutes;
//                          also accepted for sessions that are already closed
//
// Reporting (query: from, to = YYYY-MM-DD inclusive, tz, userId, role, module, screen):
//   GET /sessions, /sessions/:sessionId, /modules, /screens, /users, /trends, /flows, /actions
//
// Lifecycle + table notes: migrations/new-db/04_user_analytics.sql.

const { Router } = express;
export const userAnalyticsApiRouter = Router();

const MAX_EVENTS_PER_BATCH = 5000;           // nodes, counted through all levels
const MAX_EVENT_DEPTH = 10;
const MAX_PROPS_BYTES = 4096;
// Event times are corrected by the batch's clock offset; anything still this
// far before the session started or after now is rejected as a bad clock.
const MAX_TIME_SLACK_MS = 10 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EVENT_TYPE_RE = /^[a-z][a-z0-9_]{0,49}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TREND_INTERVALS = ['hour', 'day', 'week', 'month'];

class BadRequest extends Error { }

const str = (v, max = 200) => (typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, max) : null);
const int = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.round(Number(v)) : null);
// session_id is a serial: accept a positive int (or its string form) in int4 range.
const toSessionId = (v) => {
    const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
    return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : null;
};
const toMs = (v) => (typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN);

const sendError = (response, error) => {
    if (error instanceof BadRequest) return response.status(400).send({ error: error.message });
    logger.error(error.message);
    response.status(500).send({ error: 'Internal server error' });
};

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

const startSession = async (request, response) => {
    try {
        const user = request.user;
        if (!user?.userId) {
            return response.status(401).send({ error: 'Unknown display device', code: 'UNKNOWN_DEVICE' });
        }
        const body = request.body || {};

        // Refresh: the tab sends its old sessionId -> close it, then always
        // create a new session (linked to the old one). No sessionId -> just new.
        const previousSessionId = toSessionId(body.sessionId);
        const closedPrevious = previousSessionId
            ? await closeUserSessionToDB(previousSessionId, user.displayDeviceId)
            : null;

        const session = await createUserSessionToDB({
            displayDeviceId: user.displayDeviceId,
            deviceType: user.deviceType,
            userId: user.userId,
            userName: user.userName,
            role: user.role,
            appVersion: user.appversion,
            platform: str(body.platform, 50),
            timezone: str(body.timezone, 64),
            previousSessionId
        });
        response.status(201).send({
            sessionId: session.sessionId,
            previousSessionId: session.previousSessionId,
            previousSessionClosed: Boolean(closedPrevious),
            startedAt: session.startedAt,
            user: {
                userId: session.userId,
                userName: session.userName,
                role: session.role,
                displayDeviceId: session.displayDeviceId,
                deviceType: session.deviceType
            }
        });
    } catch (error) {
        sendError(response, error);
    }
};

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

const countNodes = (nodes, depth = 0) => (Array.isArray(nodes) && depth <= MAX_EVENT_DEPTH + 1
    ? nodes.reduce((n, c) => n + 1 + countNodes(c?.children, depth + 1), 0)
    : 0);

// Validates one node of a closed tree; returns its row or a rejection reason.
// Screens need startTime AND endTime (only closed events are sent); actions /
// errors are points in time. A sub-event's end is kept within its parent.
const toRow = (node, parent, clock) => {
    if (!node || typeof node !== 'object') return { reason: 'not an object' };
    const type = str(node.type, 50) || 'screen';
    if (!EVENT_TYPE_RE.test(type)) return { reason: `invalid type '${type}'` };

    // Required: it is what makes a retried batch a no-op.
    if (typeof node.eventId !== 'string' || !UUID_RE.test(node.eventId)) return { reason: 'eventId (uuid) required' };
    const eventId = node.eventId.toLowerCase();
    const module = str(node.module) || parent?.module || null;
    const screen = str(node.screen);
    const name = str(node.name);

    if (type === 'screen' && !screen) return { reason: 'screen event needs screen', eventId };
    if (!parent && !module) return { reason: 'root event needs module', eventId };
    if (type !== 'screen' && !name) return { reason: `${type} event needs name`, eventId };

    const rawStart = toMs(node.startTime ?? node.time);
    if (!Number.isFinite(rawStart)) return { reason: 'missing / invalid startTime', eventId };
    const start = rawStart + clock.offsetMs;
    if (start < clock.minMs || start > clock.maxMs) return { reason: 'startTime outside the session', eventId };

    let end = null;
    if (type === 'screen') {
        const rawEnd = toMs(node.endTime);
        if (!Number.isFinite(rawEnd)) return { reason: 'screen event needs endTime (send only closed events)', eventId };
        end = Math.min(Math.max(rawEnd + clock.offsetMs, start), clock.maxMs);
    }

    let props = node.props && typeof node.props === 'object' && !Array.isArray(node.props) ? node.props : null;
    if (props && JSON.stringify(props).length > MAX_PROPS_BYTES) props = { truncated: true };

    return {
        row: {
            event_id: eventId,
            parent_event_id: parent?.event_id || null,
            event_type: type,
            module,
            screen,
            name,
            started_at: new Date(start).toISOString(),
            ended_at: end === null ? null : new Date(end).toISOString(),
            props
        }
    };
};

// Flattens the trees depth-first (parents before children). A rejected node
// drops its whole subtree (its children would have no parent). An eventId
// repeated inside the batch is kept once.
const flattenEvents = (roots, clock) => {
    const rows = new Map();
    const rejections = [];
    let rejected = 0;

    const walk = (node, parent, depth) => {
        const result = depth > MAX_EVENT_DEPTH ? { reason: `deeper than ${MAX_EVENT_DEPTH} levels` } : toRow(node, parent, clock);
        if (!result.row) {
            const dropped = 1 + countNodes(node?.children, depth + 1);
            rejected += dropped;
            if (rejections.length < 20) rejections.push({ eventId: result.eventId || node?.eventId || null, reason: result.reason, dropped });
            return;
        }
        if (!rows.has(result.row.event_id)) rows.set(result.row.event_id, result.row);
        if (Array.isArray(node.children)) node.children.forEach(c => walk(c, result.row, depth + 1));
    };
    roots.forEach(r => walk(r, null, 0));
    return { rows: [...rows.values()], rejected, rejections };
};

// Accepted for open AND closed sessions: after a refresh the new page sends
// the old page's buffered events with the old sessionId.
const ingestEvents = async (request, response) => {
    try {
        const { sentAt, events } = request.body || {};
        const sessionId = toSessionId(request.body?.sessionId);
        const displayDeviceId = request.headers.displaydeviceid;
        if (!displayDeviceId) return response.status(401).send({ error: 'displaydeviceid header required' });
        if (!sessionId) return response.status(400).send({ error: 'Valid sessionId required' });
        if (!Array.isArray(events) || events.length === 0) {
            return response.status(400).send({ error: 'events must be a non-empty array' });
        }
        const total = countNodes(events);
        if (total > MAX_EVENTS_PER_BATCH) {
            return response.status(400).send({ error: `At most ${MAX_EVENTS_PER_BATCH} events (incl. sub-events) per batch` });
        }

        const session = await getUserSessionFromDB(sessionId);
        if (!session || session.displayDeviceId !== displayDeviceId) {
            return response.status(404).send({ error: 'Session not found', code: 'SESSION_NOT_FOUND' });
        }

        // Client clock -> server clock, from when the client says it sent the batch.
        const nowMs = Date.now();
        const sentMs = toMs(sentAt);
        const offsetMs = Number.isFinite(sentMs) && Math.abs(nowMs - sentMs) > 1000 ? nowMs - sentMs : 0;
        const clock = {
            offsetMs,
            minMs: new Date(session.startedAt).getTime() - MAX_TIME_SLACK_MS,
            maxMs: nowMs + MAX_TIME_SLACK_MS
        };

        const { rows, rejected, rejections } = flattenEvents(events, clock);
        const result = rows.length > 0 ? await insertUserEventsToDB(session, rows) : { inserted: 0, duplicates: 0 };

        response.status(200).send({
            sessionId,
            sessionClosed: Boolean(session.endedAt),
            clockOffsetMs: offsetMs,
            received: total,
            inserted: result.inserted,
            duplicates: result.duplicates,  // eventId already stored (retried batch) — skipped
            rejected,
            rejections
        });
    } catch (error) {
        sendError(response, error);
    }
};

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

const parseFilters = (query) => {
    const tz = str(query.tz, 64) || 'Asia/Kolkata';
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: tz });
    } catch {
        throw new BadRequest(`Invalid tz: ${tz}`);
    }
    for (const key of ['from', 'to']) {
        if (query[key] && !DATE_RE.test(query[key])) throw new BadRequest(`${key} must be YYYY-MM-DD`);
    }
    if (query.from && query.to && query.from > query.to) throw new BadRequest('from must be on or before to');
    return {
        tz,
        from: query.from || null,
        to: query.to || null,
        userId: str(query.userId),
        role: str(query.role),
        module: str(query.module),
        screen: str(query.screen),
        displayDeviceId: str(query.displayDeviceId)
    };
};

const parseLimit = (v, def, max) => Math.min(Math.max(int(v) ?? def, 1), max);

// Flat rows (oldest first) -> nested trees via parentEventId.
const nestEvents = (rows) => {
    const byId = new Map(rows.map(r => [r.eventId, { ...r, children: [] }]));
    const roots = [];
    for (const node of byId.values()) {
        const parent = node.parentEventId && byId.get(node.parentEventId);
        (parent ? parent.children : roots).push(node);
    }
    return roots;
};

const listSessions = async (request, response) => {
    try {
        const filters = parseFilters(request.query);
        const status = ['open', 'closed'].includes(request.query.status) ? request.query.status : null;
        const limit = parseLimit(request.query.limit, 100, 1000);
        const offset = Math.max(int(request.query.offset) ?? 0, 0);
        const { total, sessions } = await getUserSessionsFromDB(filters, { status, limit, offset });
        response.status(200).send({ total, count: sessions.length, limit, offset, sessions });
    } catch (error) {
        sendError(response, error);
    }
};

const getSessionDetail = async (request, response) => {
    try {
        const sessionId = toSessionId(request.params.sessionId);
        if (!sessionId) return response.status(400).send({ error: 'Invalid sessionId' });
        const session = await getUserSessionFromDB(sessionId, { withStats: true });
        if (!session) return response.status(404).send({ error: 'Session not found' });
        const rows = await getUserSessionEventsFromDB(sessionId);
        response.status(200).send({ session, eventCount: rows.length, events: nestEvents(rows) });
    } catch (error) {
        sendError(response, error);
    }
};

const report = (load) => async (request, response) => {
    try {
        const filters = parseFilters(request.query);
        response.status(200).send({ filters, ...(await load(filters, request.query)) });
    } catch (error) {
        sendError(response, error);
    }
};

const moduleUsage = report(async (filters) => {
    const modules = await getModuleUsageFromDB(filters);
    return { count: modules.length, modules };
});

const screenUsage = report(async (filters, query) => {
    const maxDepth = query.maxDepth != null ? int(query.maxDepth) : null;
    if (query.maxDepth != null && (maxDepth === null || maxDepth < 0)) throw new BadRequest('maxDepth must be >= 0');
    const screens = await getScreenUsageFromDB(filters, maxDepth);
    return { count: screens.length, screens };
});

const userUsage = report(async (filters) => {
    const users = await getUserUsageFromDB(filters);
    return { count: users.length, users };
});

const usageTrends = report(async (filters, query) => {
    const interval = query.interval || 'day';
    if (!TREND_INTERVALS.includes(interval)) throw new BadRequest(`interval must be one of ${TREND_INTERVALS.join(', ')}`);
    return { interval, trends: await getUsageTrendsFromDB(filters, interval) };
});

const screenFlows = report(async (filters, query) => ({
    flows: await getScreenFlowsFromDB(filters, parseLimit(query.limit, 50, 500))
}));

const actionUsage = report(async (filters, query) => ({
    actions: await getActionUsageFromDB(filters, str(query.eventType, 50), parseLimit(query.limit, 100, 1000))
}));

// Only /sessions/start resolves the user (Neo4j); /events trusts the session
// row, checked against the displaydeviceid header.
userAnalyticsApiRouter.post('/sessions/start', authenticateUser, startSession);
userAnalyticsApiRouter.post('/events', ingestEvents);

userAnalyticsApiRouter.get('/sessions', listSessions);
userAnalyticsApiRouter.get('/sessions/:sessionId', getSessionDetail);
userAnalyticsApiRouter.get('/modules', moduleUsage);
userAnalyticsApiRouter.get('/screens', screenUsage);
userAnalyticsApiRouter.get('/users', userUsage);
userAnalyticsApiRouter.get('/trends', usageTrends);
userAnalyticsApiRouter.get('/flows', screenFlows);
userAnalyticsApiRouter.get('/actions', actionUsage);
