import { pool } from './db_context.js';
import { logger } from '../logger.js';

// Session lifecycle + screen analytics over bo.user_sessions / bo.user_events.
// Schema, lifecycle and event-tree rules: migrations/new-db/04_user_analytics.sql.

// Hard stop for runaway parent links in the recursive walk.
const MAX_TREE_DEPTH = 20;

const SESSION_COLUMNS = `
    session_id AS "sessionId",
    display_device_id AS "displayDeviceId",
    device_type AS "deviceType",
    user_id AS "userId",
    user_name AS "userName",
    role,
    app_version AS "appVersion",
    platform,
    timezone,
    started_at AS "startedAt",
    ended_at AS "endedAt",
    end_reason AS "endReason",
    previous_session_id AS "previousSessionId"
`;

// Latest moment an event of the session reports (start, or end if it has one).
const LAST_EVENT_AT = `GREATEST(ev.started_at, COALESCE(ev.ended_at, ev.started_at))`;

// Wraps a query returning SESSION_COLUMNS (as `b`) with the figures derived
// from bo.user_events — nothing is counted on the session row itself.
//   eventCount      events incl. sub-events
//   lastActivityAt  latest event time
//   durationSec     ended_at (refresh) or, for a never-closed session, lastActivityAt
const withSessionStats = (innerSql) => `
    SELECT b.*, st."eventCount", st."lastActivityAt",
           ROUND(EXTRACT(EPOCH FROM (COALESCE(b."endedAt", st."lastActivityAt", b."startedAt") - b."startedAt")))::int AS "durationSec"
    FROM (${innerSql}) b
    LEFT JOIN LATERAL (
        SELECT COUNT(*)::int AS "eventCount", MAX(${LAST_EVENT_AT}) AS "lastActivityAt"
        FROM bo.user_events ev
        WHERE ev.session_id = b."sessionId"
    ) st ON true`;

// ---------------------------------------------------------------------------
// Session lifecycle
// ---------------------------------------------------------------------------

// withStats: also eventCount / lastActivityAt / durationSec (one extra join);
// event ingestion only needs the row.
export const getUserSessionFromDB = async (sessionId, { withStats = false } = {}) => {
    try {
        const base = `SELECT ${SESSION_COLUMNS} FROM bo.user_sessions WHERE session_id = $1`;
        const result = await pool.query(withStats ? withSessionStats(base) : base, [sessionId]);
        return result.rows[0] || null;
    } catch (error) {
        logger.error('Error getting user session:', error.message);
        throw error;
    }
};

export const createUserSessionToDB = async (session) => {
    try {
        const result = await pool.query(
            `INSERT INTO bo.user_sessions
                (display_device_id, device_type, user_id, user_name, role, app_version,
                 platform, timezone, previous_session_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             RETURNING ${SESSION_COLUMNS}`,
            [
                session.displayDeviceId, session.deviceType, session.userId, session.userName, session.role,
                session.appVersion, session.platform, session.timezone, session.previousSessionId || null
            ]
        );
        return result.rows[0];
    } catch (error) {
        logger.error('Error creating user session:', error.message);
        throw error;
    }
};

// The only way a session ends: the next /sessions/start of the same tab
// (refresh) sends its id. Scoped to the calling display device; returns the
// closed session id, or null if there was nothing open to close.
export const closeUserSessionToDB = async (sessionId, displayDeviceId, reason = 'refresh') => {
    try {
        const result = await pool.query(
            `UPDATE bo.user_sessions
             SET ended_at = now(), end_reason = $3
             WHERE session_id = $1 AND display_device_id = $2 AND ended_at IS NULL
             RETURNING session_id AS "sessionId"`,
            [sessionId, displayDeviceId, reason]
        );
        return result.rows[0]?.sessionId || null;
    } catch (error) {
        logger.error('Error closing user session:', error.message);
        throw error;
    }
};

// `events` are complete closed trees, flattened, validated and de-duplicated
// by the API layer (snake_case keys, parents before children, module already
// inherited). Insert-only: an event_id that already exists (a retried batch)
// is skipped. The session row is not touched.
export const insertUserEventsToDB = async (session, events) => {
    try {
        const result = await pool.query(
            `INSERT INTO bo.user_events
                (event_id, parent_event_id, session_id, event_type, module, screen, name, started_at, ended_at, props)
             SELECT e.event_id, e.parent_event_id, $1, e.event_type, e.module, e.screen, e.name,
                    e.started_at, e.ended_at, e.props
             FROM jsonb_to_recordset($2::jsonb) AS e(
                    event_id uuid, parent_event_id uuid, event_type text, module text,
                    screen text, name text, started_at timestamptz, ended_at timestamptz, props jsonb)
             ON CONFLICT (event_id) DO NOTHING`,
            [session.sessionId, JSON.stringify(events)]
        );
        return { inserted: result.rowCount, duplicates: events.length - result.rowCount };
    } catch (error) {
        logger.error('Error inserting user events:', error.message);
        throw error;
    }
};

// ---------------------------------------------------------------------------
// Analytics reads
// ---------------------------------------------------------------------------

// filters: { from, to, tz, userId, role, displayDeviceId, module, screen }
// from / to are inclusive local dates (YYYY-MM-DD) in tz; default = last 7 days.
// User / role / device filters always apply to the session row (alias s).
const buildFilters = (filters, { timeCol, sessionAlias = 's' }) => {
    const values = [];
    const add = (v) => { values.push(v); return `$${values.length}`; };
    const tz = add(filters.tz);
    const from = add(filters.from || null);
    const to = add(filters.to || null);

    const where = [
        `${timeCol} >= (COALESCE(${from}::date, (now() AT TIME ZONE ${tz})::date - 6))::timestamp AT TIME ZONE ${tz}`,
        `${timeCol} <  (COALESCE(${to}::date, (now() AT TIME ZONE ${tz})::date) + 1)::timestamp AT TIME ZONE ${tz}`
    ];
    if (filters.userId) where.push(`${sessionAlias}.user_id = ${add(filters.userId)}`);
    if (filters.role) where.push(`${sessionAlias}.role = ${add(filters.role)}`);
    if (filters.displayDeviceId) where.push(`${sessionAlias}.display_device_id = ${add(filters.displayDeviceId)}`);

    return { values, add, tz, where };
};

// CTEs `tree` + `seg`: every event under the roots that started in range, with
//   depth     0 = root (module + screen opened)
//   path      [module, screen, sub screen, ...]
//   eff_end   ended_at, clipped to the parent's end; point events (action /
//             error) end at their start
//   active_sec  eff_end - started_at
// The date range, user, role and module filters select ROOTS; whole
// subtrees come with them.
const treeCte = (filters) => {
    const f = buildFilters(filters, { timeCol: 'e.started_at' });
    if (filters.module) f.where.push(`e.module = ${f.add(filters.module)}`);
    const sql = `
        tree AS (
            SELECT e.event_id, e.parent_event_id, e.session_id, s.user_id, s.user_name, s.role,
                   e.event_type, e.module, e.screen, e.name, e.started_at,
                   0 AS depth,
                   array_remove(ARRAY[e.module, COALESCE(e.screen, e.name)], NULL) AS path,
                   COALESCE(e.ended_at, e.started_at) AS eff_end
            FROM bo.user_events e
            JOIN bo.user_sessions s ON s.session_id = e.session_id
            WHERE e.parent_event_id IS NULL AND ${f.where.join(' AND ')}
            UNION ALL
            SELECT c.event_id, c.parent_event_id, c.session_id, t.user_id, t.user_name, t.role,
                   c.event_type, COALESCE(c.module, t.module), c.screen, c.name, c.started_at,
                   t.depth + 1,
                   t.path || COALESCE(c.screen, c.name, c.event_type),
                   GREATEST(LEAST(COALESCE(c.ended_at, c.started_at), t.eff_end), c.started_at)
            FROM bo.user_events c
            JOIN tree t ON c.parent_event_id = t.event_id
            WHERE t.depth < ${MAX_TREE_DEPTH}
        ),
        seg AS (
            SELECT tree.*, EXTRACT(EPOCH FROM (eff_end - started_at))::numeric AS active_sec
            FROM tree
        )`;
    return { sql, f };
};

export const getUserSessionsFromDB = async (filters, { status, limit, offset }) => {
    try {
        const f = buildFilters(filters, { timeCol: 's.started_at' });
        if (status === 'open') f.where.push('s.ended_at IS NULL');
        if (status === 'closed') f.where.push('s.ended_at IS NOT NULL');
        // Page first, then join stats for that page only.
        const page = `
            SELECT ${SESSION_COLUMNS}, COUNT(*) OVER()::int AS "totalCount"
            FROM bo.user_sessions s
            WHERE ${f.where.join(' AND ')}
            ORDER BY s.started_at DESC
            LIMIT ${f.add(limit)} OFFSET ${f.add(offset)}`;
        const result = await pool.query(`${withSessionStats(page)} ORDER BY b."startedAt" DESC`, f.values);
        const total = result.rows[0]?.totalCount || 0;
        return { total, sessions: result.rows.map(({ totalCount, ...row }) => row) };
    } catch (error) {
        logger.error('Error getting user sessions:', error.message);
        throw error;
    }
};

// Flat rows of one session, oldest first (the API nests them).
export const getUserSessionEventsFromDB = async (sessionId) => {
    try {
        const result = await pool.query(
            `SELECT event_id AS "eventId", parent_event_id AS "parentEventId", event_type AS "type",
                    module, screen, name, started_at AS "startTime", ended_at AS "endTime",
                    props, received_at AS "receivedAt"
             FROM bo.user_events
             WHERE session_id = $1
             ORDER BY started_at, received_at`,
            [sessionId]
        );
        return result.rows;
    } catch (error) {
        logger.error('Error getting user session events:', error.message);
        throw error;
    }
};

// Root level: one row per module.
export const getModuleUsageFromDB = async (filters) => {
    try {
        const { sql, f } = treeCte(filters);
        const result = await pool.query(
            `WITH RECURSIVE ${sql}
             SELECT module,
                    COUNT(*)::int AS opens,
                    COUNT(DISTINCT user_id)::int AS users,
                    COUNT(DISTINCT session_id)::int AS sessions,
                    ROUND(SUM(active_sec))::int AS "totalSec",
                    ROUND(AVG(active_sec))::int AS "avgSec",
                    MAX(started_at) AS "lastOpenedAt"
             FROM seg
             WHERE depth = 0 AND event_type = 'screen'
             GROUP BY module
             ORDER BY "totalSec" DESC NULLS LAST`,
            f.values
        );
        return result.rows;
    } catch (error) {
        logger.error('Error getting module usage:', error.message);
        throw error;
    }
};

// Every screen at every depth, one row per path. totalSec includes time in
// sub-screens; selfSec excludes it.
export const getScreenUsageFromDB = async (filters, maxDepth) => {
    try {
        const { sql, f } = treeCte(filters);
        const extra = [];
        if (filters.screen) extra.push(`seg.screen = ${f.add(filters.screen)}`);
        if (Number.isInteger(maxDepth)) extra.push(`seg.depth <= ${f.add(maxDepth)}`);
        const result = await pool.query(
            `WITH RECURSIVE ${sql},
             kids AS (
                SELECT parent_event_id, SUM(active_sec) AS sec
                FROM seg WHERE depth > 0 AND event_type = 'screen'
                GROUP BY parent_event_id
             )
             SELECT seg.module, seg.screen, seg.depth, seg.path,
                    array_to_string(seg.path, ' > ') AS "pathLabel",
                    COUNT(*)::int AS opens,
                    COUNT(DISTINCT seg.user_id)::int AS users,
                    COUNT(DISTINCT seg.session_id)::int AS sessions,
                    ROUND(SUM(seg.active_sec))::int AS "totalSec",
                    ROUND(SUM(GREATEST(seg.active_sec - COALESCE(k.sec, 0), 0)))::int AS "selfSec",
                    ROUND(AVG(seg.active_sec))::int AS "avgSec",
                    MAX(seg.started_at) AS "lastOpenedAt"
             FROM seg
             LEFT JOIN kids k ON k.parent_event_id = seg.event_id
             WHERE seg.event_type = 'screen' ${extra.map(x => `AND ${x}`).join(' ')}
             GROUP BY seg.module, seg.screen, seg.depth, seg.path
             ORDER BY seg.path`,
            f.values
        );
        return result.rows;
    } catch (error) {
        logger.error('Error getting screen usage:', error.message);
        throw error;
    }
};

export const getUserUsageFromDB = async (filters) => {
    try {
        const { sql, f } = treeCte(filters);
        const result = await pool.query(
            `WITH RECURSIVE ${sql},
             per_module AS (
                SELECT user_id, module, SUM(active_sec) AS sec
                FROM seg WHERE depth = 0 AND event_type = 'screen'
                GROUP BY user_id, module
             ),
             top AS (
                SELECT DISTINCT ON (user_id) user_id, module FROM per_module ORDER BY user_id, sec DESC
             )
             SELECT seg.user_id AS "userId",
                    MAX(seg.user_name) AS "userName",
                    MAX(seg.role) AS role,
                    COUNT(DISTINCT seg.session_id)::int AS sessions,
                    COUNT(DISTINCT (seg.started_at AT TIME ZONE ${f.tz})::date)::int AS "activeDays",
                    COUNT(*) FILTER (WHERE seg.depth = 0 AND seg.event_type = 'screen')::int AS "moduleOpens",
                    COUNT(*) FILTER (WHERE seg.event_type = 'screen')::int AS "screenOpens",
                    COUNT(*) FILTER (WHERE seg.event_type <> 'screen')::int AS actions,
                    ROUND(SUM(seg.active_sec) FILTER (WHERE seg.depth = 0 AND seg.event_type = 'screen'))::int AS "activeSec",
                    MAX(top.module) AS "topModule",
                    MAX(seg.started_at) AS "lastActiveAt"
             FROM seg
             LEFT JOIN top ON top.user_id = seg.user_id
             GROUP BY seg.user_id
             ORDER BY "activeSec" DESC NULLS LAST`,
            f.values
        );
        return result.rows;
    } catch (error) {
        logger.error('Error getting user usage:', error.message);
        throw error;
    }
};

// interval: hour | day | week | month (validated by the API layer). Counted
// on roots, so a module open is attributed to the bucket it was opened in.
export const getUsageTrendsFromDB = async (filters, interval) => {
    try {
        const { sql, f } = treeCte(filters);
        const result = await pool.query(
            `WITH RECURSIVE ${sql}
             -- Text, not a timestamp: local wall-clock time in tz (pg would
             -- otherwise shift a zone-less timestamp by the server's offset).
             SELECT to_char(date_trunc(${f.add(interval)}, started_at AT TIME ZONE ${f.tz}), 'YYYY-MM-DD"T"HH24:MI:SS') AS bucket,
                    COUNT(DISTINCT user_id)::int AS "activeUsers",
                    COUNT(DISTINCT session_id)::int AS sessions,
                    COUNT(*)::int AS "moduleOpens",
                    ROUND(SUM(active_sec))::int AS "activeSec"
             FROM seg
             WHERE depth = 0 AND event_type = 'screen'
             GROUP BY bucket
             ORDER BY bucket`,
            f.values
        );
        return result.rows;
    } catch (error) {
        logger.error('Error getting usage trends:', error.message);
        throw error;
    }
};

// Navigation between siblings: module -> module at the root, screen -> screen
// inside the same parent below it.
export const getScreenFlowsFromDB = async (filters, limit) => {
    try {
        const { sql, f } = treeCte(filters);
        const result = await pool.query(
            `WITH RECURSIVE ${sql},
             v AS (
                SELECT session_id, depth, path,
                       LAG(path) OVER (PARTITION BY session_id, parent_event_id ORDER BY started_at) AS prev
                FROM seg WHERE event_type = 'screen'
             )
             SELECT depth,
                    array_to_string(prev, ' > ') AS "fromPath",
                    array_to_string(path, ' > ') AS "toPath",
                    COUNT(*)::int AS transitions,
                    COUNT(DISTINCT session_id)::int AS sessions
             FROM v
             WHERE prev IS NOT NULL AND prev <> path
             GROUP BY depth, prev, path
             ORDER BY transitions DESC
             LIMIT ${f.add(limit)}`,
            f.values
        );
        return result.rows;
    } catch (error) {
        logger.error('Error getting screen flows:', error.message);
        throw error;
    }
};

// Point events (action / error / custom), grouped by the screen they happened on.
export const getActionUsageFromDB = async (filters, eventType, limit) => {
    try {
        const { sql, f } = treeCte(filters);
        const extra = [`event_type <> 'screen'`];
        if (eventType) extra.push(`event_type = ${f.add(eventType)}`);
        if (filters.screen) extra.push(`path[array_length(path, 1) - 1] = ${f.add(filters.screen)}`);
        const result = await pool.query(
            `WITH RECURSIVE ${sql}
             SELECT event_type AS "eventType", module,
                    array_to_string(path[1:array_length(path, 1) - 1], ' > ') AS "screenPath",
                    name,
                    COUNT(*)::int AS count,
                    COUNT(DISTINCT user_id)::int AS users,
                    COUNT(DISTINCT session_id)::int AS sessions,
                    MAX(started_at) AS "lastAt"
             FROM seg
             WHERE ${extra.join(' AND ')}
             GROUP BY event_type, module, path, name
             ORDER BY count DESC
             LIMIT ${f.add(limit)}`,
            f.values
        );
        return result.rows;
    } catch (error) {
        logger.error('Error getting action usage:', error.message);
        throw error;
    }
};
