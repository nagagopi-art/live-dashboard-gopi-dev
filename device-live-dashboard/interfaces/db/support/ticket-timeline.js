import { logger } from '../../logger.js';
import { pool } from '../db_context.js';

// Generic writer for support.support_ticket_timeline.
//
// Every tracked change on a support ticket funnels through here: the `action`
// names the field that changed (SUPPORT_TICKET_ACTION_TYPE in enum.js) and the
// values go into changed_from / changed_to, so new statuses or categories never
// need a schema or enum change.
//
// `changedBy` is the display name; `changedById` is the actor's
// user_nextvue_id — the same value support_ticket_assignees.user_id holds, not
// the SERIAL support.users.id. Both are optional: Periskope supplies a name
// (and often no matching support.users row) while API callers supply both.
//
// Pass the caller's `client` whenever the change happens inside a transaction —
// the timeline row then commits or rolls back with the change it describes.
// Without a client it writes on its own pool connection (fire-and-forget).
//
// Never throws: a failed timeline write must not roll back the ticket update it
// is only describing. Failures are logged and an empty array is returned.
//
// With a `client` the INSERT is wrapped in a SAVEPOINT. Postgres aborts the
// whole transaction on any error, so without this a failed timeline write would
// silently poison the caller's transaction — the caller would see [] and carry
// on, then have its own COMMIT rejected. The savepoint confines the failure to
// the INSERT and leaves the surrounding transaction usable.
export const logTicketTimeline = async ({
    ticketIds,
    action,
    changedFrom = null,
    changedTo = null,
    changedBy = 'System',
    changedById = null,
    source = 'API',
}, client = null) => {
    try {
        if (!action) {
            throw new Error('action is required');
        }

        const ids = (Array.isArray(ticketIds) ? ticketIds : [ticketIds])
            .map(id => Number(id))
            .filter(id => Number.isInteger(id));

        if (ids.length === 0) {
            throw new Error('ticketIds must contain at least one valid ticket id');
        }

        const executor = client || pool;

        // One INSERT for every sibling — UNNEST keeps the fan-out in SQL
        // instead of a per-sibling round trip.
        const insert = () => executor.query(`
            INSERT INTO support.support_ticket_timeline
                (ticket_id, action, changed_from, changed_to,
                 changed_by, changed_by_id, source)
            SELECT t, $2, $3, $4, $5, $6, $7
            FROM UNNEST($1::int[]) AS t
            RETURNING id;
        `, [
            ids,
            action,
            normalizeValue(changedFrom),
            normalizeValue(changedTo),
            changedBy || 'System',
            changedById ?? null,
            source || 'API',
        ]);

        let result;
        if (client) {
            await client.query('SAVEPOINT ticket_timeline_log');
            try {
                result = await insert();
                await client.query('RELEASE SAVEPOINT ticket_timeline_log');
            } catch (insertError) {
                await client.query('ROLLBACK TO SAVEPOINT ticket_timeline_log');
                throw insertError;
            }
        } else {
            result = await insert();
        }

        const insertedIds = result.rows.map(r => r.id);
        logger.info(`Ticket timeline logged [${action}] for ticket(s) ${ids.join(',')} — rows: ${insertedIds.join(',')}`);

        return insertedIds;
    } catch (error) {
        logger.error(`Error logging ticket timeline [${action}]: ${error.message}`);
        return [];
    }
};

// changed_from / changed_to are TEXT so any field can share them. Arrays (tags,
// assignees) are joined the way support_change_history already stores them.
//
// Dates are rendered as YYYY-MM-DD, matching the plain date strings the API
// receives, so a change reads '2026-09-09' -> '2026-09-11' rather than mixing
// formats depending on which side came from Postgres.
//
// Deliberately NOT toISOString(): estimation_date is a DATE column, and pg
// hands it back as a Date at local midnight. Converting that to UTC shifts it
// backwards in any timezone east of UTC — 2026-06-08 became
// '2026-06-07T21:00:00.000Z', reporting the wrong day. Reading the local
// parts keeps the calendar date the database actually stores.
const normalizeValue = (value) => {
    if (value === null || value === undefined) return null;
    if (Array.isArray(value)) return value.length ? value.join(', ') : null;
    if (value instanceof Date) return formatDateValue(value);
    if (typeof value === 'object') return JSON.stringify(value);
    return String(value);
};

// Date-only when the time component is local midnight (a DATE column), full ISO
// when there is a real time-of-day worth keeping.
const formatDateValue = (date) => {
    if (Number.isNaN(date.getTime())) return null;

    const ymd = [
        date.getFullYear(),
        String(date.getMonth() + 1).padStart(2, '0'),
        String(date.getDate()).padStart(2, '0'),
    ].join('-');

    const isMidnight = date.getHours() === 0
        && date.getMinutes() === 0
        && date.getSeconds() === 0
        && date.getMilliseconds() === 0;

    return isMidnight ? ymd : `${ymd} ${date.toTimeString().slice(0, 8)}`;
};

// Read the timeline for one ticket.
//
// Accepts either a numeric ticket_id or a Periskope parent_message_id — the
// Periskope-driven flows in this codebase identify tickets by message id, so
// requiring the numeric id would force those callers into two round trips.
//
// `includeSiblings` widens the read to every ticket sharing the same
// message_id: status changes fan out across siblings, so a single ticket's rows
// are the norm and the thread view is opt-in.
//
// Ordered by id, not created_at — sibling rows written in one transaction share
// the same CURRENT_TIMESTAMP, leaving id as the only stable tiebreaker.
export const getTicketTimeline = async ({
    ticket_id,
    parent_message_id,
    action,
    includeSiblings = false,
    limit,
}) => {
    let targetTicketId = Number(ticket_id);

    if (!Number.isInteger(targetTicketId) && parent_message_id) {
        const resolved = await pool.query(`
            SELECT id FROM support.support_tickets
            WHERE message_id = $1
               OR (CASE WHEN $1 ~ '^\\d+$' THEN id = $1::integer ELSE false END)
            LIMIT 1;
        `, [String(parent_message_id)]);

        if (resolved.rows.length === 0) {
            throw new Error(`Ticket with message_id ${parent_message_id} not found`);
        }
        targetTicketId = resolved.rows[0].id;
    }

    if (!Number.isInteger(targetTicketId)) {
        throw new Error('A valid ticket_id or parent_message_id is required');
    }

    // The ticket itself, so the caller can render the header without a second
    // call — and so a ticket with no timeline rows yet is distinguishable from
    // a ticket id that does not exist.
    const ticketRes = await pool.query(`
        SELECT id, message_id, status, priority, device_type, category,
               farm_name, pond_name, raised_by, raised_at, estimation_date
        FROM support.support_tickets
        WHERE id = $1;
    `, [targetTicketId]);

    if (ticketRes.rows.length === 0) {
        throw new Error(`Ticket with ID ${targetTicketId} not found`);
    }
    const ticket = ticketRes.rows[0];

    const params = [targetTicketId];
    let ticketFilter = 'tl.ticket_id = $1';

    if (includeSiblings) {
        ticketFilter = `tl.ticket_id IN (
            SELECT id FROM support.support_tickets
            WHERE message_id = (SELECT message_id FROM support.support_tickets WHERE id = $1)
        )`;
    }

    if (action) {
        params.push(action);
        ticketFilter += ` AND tl.action = $${params.length}`;
    }

    // changed_by (the display name) is all the response exposes. The update
    // functions in support_tickets.js only ever receive `changedBy`, so
    // changed_by_id is never populated and the support.users join it would need
    // has nothing to match on — both are omitted rather than returned as nulls.
    // The columns stay in the table for when callers start threading the
    // actor's user_nextvue_id through.
    let sql = `
        SELECT tl.id, tl.ticket_id, tl.action,
               tl.changed_from, tl.changed_to,
               tl.changed_by, tl.created_at
        FROM support.support_ticket_timeline tl
        WHERE ${ticketFilter}
        ORDER BY tl.id ASC
    `;

    const parsedLimit = Number(limit);
    if (Number.isInteger(parsedLimit) && parsedLimit > 0) {
        params.push(parsedLimit);
        sql += ` LIMIT $${params.length}`;
    }

    const res = await pool.query(sql, params);

    return {
        ticket_id: ticket.id,
        message_id: ticket.message_id,
        current_status: ticket.status,
        ticket: {
            priority: ticket.priority,
            product_type: ticket.device_type,
            category: ticket.category,
            farm_name: ticket.farm_name,
            pond_name: ticket.pond_name,
            raised_by: ticket.raised_by,
            raised_at: ticket.raised_at,
            estimation_date: ticket.estimation_date,
        },
        total: res.rows.length,
        timeline: res.rows,
    };
};

// Per-status dwell time, derived from the STATUS_CHANGED rows rather than
// stored: LEAD() pairs each transition with the next one, so the table stays
// append-only and no write path has to maintain an "exited_at" column.
// The newest row has no successor, so its exited_at is NULL and the duration is
// measured against now().
export const getTicketStatusDurations = async (ticketId) => {
    const res = await pool.query(`
        WITH transitions AS (
            SELECT changed_to AS status,
                   created_at AS entered_at,
                   LEAD(created_at) OVER (ORDER BY id) AS exited_at
            FROM support.support_ticket_timeline
            WHERE ticket_id = $1
              AND action = $2
        )
        SELECT status, entered_at, exited_at,
               EXTRACT(EPOCH FROM (COALESCE(exited_at, now()) - entered_at))::bigint AS duration_secs,
               exited_at IS NULL AS is_current
        FROM transitions
        ORDER BY entered_at ASC;
    `, [ticketId, 'STATUS_CHANGED']);

    return res.rows;
};
