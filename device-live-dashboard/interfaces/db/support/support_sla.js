// Assignee-wise SLA + estimation report for support tickets.
//
// SLA rules (acknowledgement, measured from support_tickets.raised_at):
//   - SUPER CRITICAL : 15 minutes after raised_at (every day, no exceptions).
//   - CRITICAL / NORMAL (everything else): if raised during office hours
//                 (10:00-20:00 IST, any day), 30 minutes after raised_at;
//                 if raised before 10:00 IST, same-day 10:30 IST;
//                 if raised at/after 20:00 IST, next-calendar-day 10:30 IST.
//                 Saturdays and Sundays are treated the same as weekdays.
//
// Acknowledgement event: earliest support_status_history row with
// new_status ILIKE 'acknowledged'.
//
// Attribution: tickets are grouped by their current active assignee
// (support_ticket_assignees.releaved_at IS NULL). Tickets without an active
// assignee are excluded.

import { pool } from '../db_context.js';

const TZ = 'Asia/Kolkata';

// Postgres expression that, given a timestamptz column `ts`, returns the SLA
// deadline as a timestamptz for a NORMAL-priority ticket.
//
// All wall-clock math is in IST. Day of week is irrelevant — Sat and Sun
// behave the same as weekdays:
//   - In-office (10:00 <= local time < 20:00)  => raised_at + 30 minutes
//   - Before 10:00                             => same-day 10:30 IST
//   - At or after 20:00                        => next-calendar-day 10:30 IST
//
// For SUPER CRITICAL priority, callers add 15 minutes directly; this helper is
// used for everything else (CRITICAL is treated as NORMAL).
const normalDeadlineSql = (tsExpr) => `
    (CASE
        WHEN (
            (((${tsExpr}) AT TIME ZONE '${TZ}')::time >= TIME '10:00:00')
            AND (((${tsExpr}) AT TIME ZONE '${TZ}')::time <  TIME '20:00:00')
        )
        THEN (${tsExpr}) + INTERVAL '30 minutes'
        ELSE (
            (
                DATE_TRUNC('day', (${tsExpr}) AT TIME ZONE '${TZ}')
                + CASE
                    WHEN (((${tsExpr}) AT TIME ZONE '${TZ}')::time < TIME '10:00:00')
                        THEN INTERVAL '0 day'
                    ELSE INTERVAL '1 day'
                  END
                + TIME '10:30:00'
            ) AT TIME ZONE '${TZ}'
        )
    END)
`;

// Common CTE: one row per current active assignee on a ticket. If a ticket has
// no active assignee, it does not appear in the SLA breakdown (matches the
// "current assignee for that ticket" rule).
const activeAssigneeCte = `
    WITH active_assignee AS (
        SELECT
            ta.ticket_id,
            ta.user_id,
            ta.user_name,
            ta.created_at AS assigned_at
        FROM support.support_ticket_assignees ta
        WHERE ta.releaved_at IS NULL
          AND ta.user_name IS NOT NULL
    ),
    first_ack AS (
        SELECT
            ssh.ticket_id,
            MIN(ssh.changed_at) AS acked_at
        FROM support.support_status_history ssh
        WHERE LOWER(ssh.new_status) = 'acknowledged'
        GROUP BY ssh.ticket_id
    )
`;

// Acknowledgement SLA per assignee, for all currently-open tickets
// (status != CLOSED) that have a current active assignee.
export const getAckSlaByAssignee = async () => {
    const sql = `
        ${activeAssigneeCte}
        SELECT
            aa.user_id   AS "assigneeId",
            aa.user_name AS "assigneeName",

            -- Super Critical (response keys keep "critical*" for frontend compat)
            -- Total excludes pending (open + within 15-min window) so the bar
            -- doesn't visually count freshly created tickets as breached.
            COUNT(*) FILTER (
                WHERE t.priority = 'SUPER CRITICAL'
                  AND (fa.acked_at IS NOT NULL OR NOW() > t.raised_at + INTERVAL '15 minutes')
            ) AS "criticalTotal",
            COUNT(*) FILTER (
                WHERE t.priority = 'SUPER CRITICAL'
                  AND fa.acked_at IS NOT NULL
                  AND fa.acked_at <= t.raised_at + INTERVAL '15 minutes'
            ) AS "criticalAckInSla",
            COUNT(*) FILTER (
                WHERE t.priority = 'SUPER CRITICAL'
                  AND (
                       (fa.acked_at IS NOT NULL AND fa.acked_at >  t.raised_at + INTERVAL '15 minutes')
                    OR (fa.acked_at IS NULL     AND NOW() > t.raised_at + INTERVAL '15 minutes')
                  )
            ) AS "criticalBreached",
            COUNT(*) FILTER (
                WHERE t.priority = 'SUPER CRITICAL'
                  AND fa.acked_at IS NULL
                  AND NOW() <= t.raised_at + INTERVAL '15 minutes'
            ) AS "criticalPending",

            -- Normal (anything not SUPER CRITICAL — CRITICAL now follows normal SLA)
            -- Total excludes pending (no ack + still within normal deadline) for the same
            -- reason as Super Critical above.
            COUNT(*) FILTER (
                WHERE t.priority IS DISTINCT FROM 'SUPER CRITICAL'
                  AND (fa.acked_at IS NOT NULL OR NOW() > ${normalDeadlineSql('t.raised_at')})
            ) AS "normalTotal",
            COUNT(*) FILTER (
                WHERE t.priority IS DISTINCT FROM 'SUPER CRITICAL'
                  AND fa.acked_at IS NOT NULL
                  AND fa.acked_at <= ${normalDeadlineSql('t.raised_at')}
            ) AS "normalAckInSla",
            COUNT(*) FILTER (
                WHERE t.priority IS DISTINCT FROM 'SUPER CRITICAL'
                  AND (
                       (fa.acked_at IS NOT NULL AND fa.acked_at >  ${normalDeadlineSql('t.raised_at')})
                    OR (fa.acked_at IS NULL     AND NOW() > ${normalDeadlineSql('t.raised_at')})
                  )
            ) AS "normalBreached",
            COUNT(*) FILTER (
                WHERE t.priority IS DISTINCT FROM 'SUPER CRITICAL'
                  AND fa.acked_at IS NULL
                  AND NOW() <= ${normalDeadlineSql('t.raised_at')}
            ) AS "normalPending"
        FROM support.support_tickets t
        JOIN active_assignee aa ON aa.ticket_id = t.id
        LEFT JOIN first_ack fa  ON fa.ticket_id = t.id
        WHERE UPPER(t.status) <> 'CLOSED'
        GROUP BY aa.user_id, aa.user_name
        ORDER BY aa.user_name;
    `;
    const res = await pool.query(sql);
    return res.rows;
};

// Estimation vs Actual per active assignee.
// Counts CLOSED tickets that had an estimation_date set, classified per priority:
//   • SUPER CRITICAL → on-time if closed within 3 hours of raised_at.
//   • CRITICAL       → on-time if closed within 24 hours of raised_at; if the
//                       resulting deadline lands on Sunday IST, it shifts forward
//                       by 24h (Sunday is non-working — matches closeSla rule).
//   • Other          → on-time if closed_at's IST calendar date is on or before
//                       the assignee-set estimation_date.
// closed_at comes from the earliest support_status_history row with new_status = 'closed'.
// Response field names stay openOnTrack / openOverdue for frontend compatibility.
export const getEstimationByAssignee = async () => {
    const deadlineSql = `
        CASE
            WHEN t.priority = 'SUPER CRITICAL'
                THEN t.raised_at + INTERVAL '3 hours'
            WHEN t.priority = 'CRITICAL'
                THEN t.raised_at + INTERVAL '24 hours'
                     + CASE WHEN EXTRACT(
                                    DOW FROM (t.raised_at + INTERVAL '24 hours')
                                              AT TIME ZONE '${TZ}'
                                ) = 0
                            THEN INTERVAL '24 hours'
                            ELSE INTERVAL '0'
                       END
            ELSE NULL
        END
    `;
    const onTimeSql = `
        CASE
            WHEN t.priority IN ('SUPER CRITICAL', 'CRITICAL')
                THEN fc.closed_at <= (${deadlineSql})
            ELSE ((fc.closed_at AT TIME ZONE '${TZ}')::date) <= t.estimation_date
        END
    `;

    const sql = `
        ${activeAssigneeCte},
        first_close AS (
            SELECT
                ssh.ticket_id,
                MIN(ssh.changed_at) AS closed_at
            FROM support.support_status_history ssh
            WHERE LOWER(ssh.new_status) = 'closed'
            GROUP BY ssh.ticket_id
        )
        SELECT
            aa.user_id   AS "assigneeId",
            aa.user_name AS "assigneeName",

            COUNT(*) AS "totalWithEstimate",

            COUNT(*) FILTER (WHERE NOT (${onTimeSql})) AS "openOverdue",
            COUNT(*) FILTER (WHERE      (${onTimeSql})) AS "openOnTrack"
        FROM support.support_tickets t
        JOIN active_assignee aa ON aa.ticket_id = t.id
        JOIN first_close      fc ON fc.ticket_id = t.id
        WHERE t.estimation_date IS NOT NULL
          AND UPPER(t.status) = 'CLOSED'
        GROUP BY aa.user_id, aa.user_name
        ORDER BY aa.user_name;
    `;
    const res = await pool.query(sql);
    return res.rows;
};
