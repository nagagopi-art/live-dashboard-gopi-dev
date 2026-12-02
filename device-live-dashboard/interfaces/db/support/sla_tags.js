import { pool } from '../db_context.js';
import { logger } from '../../logger.js';
import { SUPPORT_SLA_TAG } from '../../../enum.js';

// Per-ticket SLA state tags for getSupportTickets.
//
// Derived on read — nothing is stored — from the SAME criteria the SLA reports
// use (interfaces/db/support/support_sla.js). The thresholds live in one place
// below so the tags and the reports cannot drift apart.
//
// ACK deadline, from raised_at:
//   SUPER CRITICAL     +15 minutes, every day
//   CRITICAL / NORMAL  +30 min when raised 10:00-20:00 IST; otherwise 10:30 IST
//                      (same day if raised before 10:00, next day if at/after 20:00)
//
// CLOSE deadline, from raised_at:
//   SUPER CRITICAL     +3 hours
//   CRITICAL           +24 hours, pushed another 24h if that lands on a Sunday IST
//   NORMAL             end of the estimation_date (IST calendar day); no
//                      estimation_date means no close deadline to breach
//
// SLA HOLD: a ticket with an open field support request (support_tickets
// .field_support) has its clock paused. Deadlines are evaluated against
// field_support_at instead of now, so time spent waiting on a field visit never
// causes a breach. A breach that had already happened before the hold started
// still shows — a hold cannot undo it.

const TZ = 'Asia/Kolkata';

// Mirrors normalDeadlineSql in support_sla.js.
const ackDeadlineSql = `
    (CASE
        WHEN t.priority = 'SUPER CRITICAL'
            THEN t.raised_at + INTERVAL '15 minutes'
        WHEN (
            ((t.raised_at AT TIME ZONE '${TZ}')::time >= TIME '10:00:00')
            AND ((t.raised_at AT TIME ZONE '${TZ}')::time <  TIME '20:00:00')
        )
            THEN t.raised_at + INTERVAL '30 minutes'
        ELSE (
            (
                DATE_TRUNC('day', t.raised_at AT TIME ZONE '${TZ}')
                + CASE
                    WHEN ((t.raised_at AT TIME ZONE '${TZ}')::time < TIME '10:00:00')
                        THEN INTERVAL '0 day'
                    ELSE INTERVAL '1 day'
                  END
                + TIME '10:30:00'
            ) AT TIME ZONE '${TZ}'
        )
    END)
`;

// Mirrors deadlineSql in getEstimationByAssignee, extended to NORMAL: that
// branch returns NULL there because the report compares calendar dates
// directly. Here NORMAL resolves to the end of the estimation_date in IST so
// every priority has a comparable timestamp.
const closeDeadlineSql = `
    (CASE
        WHEN t.priority = 'SUPER CRITICAL'
            THEN t.raised_at + INTERVAL '3 hours'
        WHEN t.priority = 'CRITICAL'
            THEN t.raised_at + INTERVAL '24 hours'
                 + CASE WHEN EXTRACT(
                                DOW FROM (t.raised_at + INTERVAL '24 hours') AT TIME ZONE '${TZ}'
                            ) = 0
                        THEN INTERVAL '24 hours'
                        ELSE INTERVAL '0'
                   END
        WHEN t.estimation_date IS NOT NULL
            THEN ((t.estimation_date + INTERVAL '1 day') AT TIME ZONE '${TZ}')
        ELSE NULL
    END)
`;

// Every ticket's SLA state in one query, keyed by ticket id.
//
// getSupportTickets returns hundreds of rows, so this is deliberately one
// round trip rather than a per-ticket evaluation.
export const getSlaTagsByTicketId = async () => {
    const sql = `
        WITH first_ack AS (
            SELECT ticket_id, MIN(changed_at) AS acked_at
            FROM support.support_status_history
            WHERE LOWER(new_status) = 'acknowledged'
            GROUP BY ticket_id
        ),
        first_close AS (
            SELECT ticket_id, MIN(changed_at) AS closed_at
            FROM support.support_status_history
            WHERE LOWER(new_status) IN ('closed', 'developer_closed')
            GROUP BY ticket_id
        )
        SELECT
            t.id AS ticket_id,

            -- Field support is its own column, not a tag: support_tickets.tags
            -- carries only ordinary user tags and the two are independent.
            t.field_support AS is_held,

            -- The instant to judge deadlines against: the moment the hold began
            -- when held (so the clock stops there), otherwise now.
            (CASE
                WHEN t.field_support AND t.field_support_at IS NOT NULL
                    THEN t.field_support_at
                ELSE NOW()
             END) AS eval_at,

            fa.acked_at,
            fc.closed_at,
            ${ackDeadlineSql}   AS ack_deadline,
            ${closeDeadlineSql} AS close_deadline
        FROM support.support_tickets t
        LEFT JOIN first_ack   fa ON fa.ticket_id = t.id
        LEFT JOIN first_close fc ON fc.ticket_id = t.id;
    `;

    try {
        const res = await pool.query(sql);

        const byTicketId = {};
        for (const row of res.rows) {
            byTicketId[row.ticket_id] = buildTags(row);
        }
        return byTicketId;
    } catch (error) {
        // SLA tags are decoration on the ticket list — a failure here must not
        // take the whole list down with it.
        logger.error(`Error computing SLA tags: ${error.message}`);
        return {};
    }
};

// Turns one row of raw timestamps into the tag list.
const buildTags = (row) => {
    const tags = [];

    const evalAt = row.eval_at ? new Date(row.eval_at).getTime() : Date.now();
    const ackedAt = row.acked_at ? new Date(row.acked_at).getTime() : null;
    const closedAt = row.closed_at ? new Date(row.closed_at).getTime() : null;
    const ackDeadline = row.ack_deadline ? new Date(row.ack_deadline).getTime() : null;
    const closeDeadline = row.close_deadline ? new Date(row.close_deadline).getTime() : null;

    // Acknowledged late, or not yet acknowledged and past the deadline. When
    // held, `evalAt` is the hold's start rather than now, so a ticket that goes
    // on hold before its deadline never accrues the breach.
    const ackBreached = ackDeadline !== null && (
        ackedAt !== null ? ackedAt > ackDeadline : evalAt > ackDeadline
    );

    // Same shape for the close deadline. A NORMAL ticket with no
    // estimation_date has no deadline, so it cannot breach.
    const resolutionBreached = closeDeadline !== null && (
        closedAt !== null ? closedAt > closeDeadline : evalAt > closeDeadline
    );

    if (ackBreached) tags.push(SUPPORT_SLA_TAG.ACK_BREACH);
    if (resolutionBreached) tags.push(SUPPORT_SLA_TAG.RESOLUTION_BREACH);

    // Mutually exclusive with the breach tags — the moment anything breaches,
    // ON TRACK drops off. It coexists with SLA HELD on purpose: a ticket paused
    // before its deadline has not breached, so it is still on track.
    if (!ackBreached && !resolutionBreached) tags.push(SUPPORT_SLA_TAG.ON_TRACK);

    if (row.is_held) tags.push(SUPPORT_SLA_TAG.SLA_HELD);

    return tags;
};
