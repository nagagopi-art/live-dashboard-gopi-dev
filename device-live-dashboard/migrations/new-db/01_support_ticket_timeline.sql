-- ============================================================================
-- 01 — support.support_ticket_timeline
-- ============================================================================
-- Append-only audit timeline of support ticket changes.
--
-- One row per tracked change, written by logTicketTimeline() in
-- interfaces/db/support/ticket-timeline.js. `action` names the FIELD that
-- changed (SUPPORT_TICKET_ACTION_TYPE in enum.js) and the values live in
-- changed_from / changed_to — so a new status or category needs no schema or
-- enum change, only a STATUS_CHANGED row with different values.
--
-- Actions written today:
--   RAISED_BY, STATUS_CHANGED, ESTIMATION_DATE_CHANGED, PRODUCT_TYPE_CHANGED,
--   CATEGORY_CHANGED, TAGS_CHANGED, PRIORITY_CHANGED, ASSIGNEE_CHANGED,
--   ROOT_CAUSE_CHANGED, RESOLUTION_CHANGED
--
-- REQUIRES: support.support_tickets (FK target)
-- SAFE TO RE-RUN: yes — every statement is IF NOT EXISTS / guarded.
-- NOT BACKFILLED: tickets that exist before this runs have no rows until their
-- next change. That is deliberate; an empty timeline on an old ticket is
-- expected, not an error.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS support;

CREATE TABLE IF NOT EXISTS support.support_ticket_timeline (
    id            BIGSERIAL PRIMARY KEY,

    ticket_id     INTEGER NOT NULL,

    action        VARCHAR NOT NULL,
    changed_from  TEXT,
    changed_to    TEXT,

    -- changed_by is the free-text display name the caller supplied (Periskope
    -- sends a name with no support.users row). changed_by_id holds
    -- support.users.user_nextvue_id — the same value
    -- support_ticket_assignees.user_id stores — NOT the SERIAL users.id, and is
    -- deliberately left without a FK because Periskope actors often have no
    -- support.users row at all.
    changed_by    VARCHAR,
    changed_by_id VARCHAR,
    source        VARCHAR,

    created_at    TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_ticket_timeline_ticket
        FOREIGN KEY (ticket_id)
        REFERENCES support.support_tickets(id)
        ON DELETE CASCADE
);

-- Primary read path: the full timeline for one ticket, oldest first.
-- Ordered by id, NOT created_at — sibling rows written in a single transaction
-- all share the same CURRENT_TIMESTAMP, so id is the only stable tiebreaker.
CREATE INDEX IF NOT EXISTS idx_ticket_timeline_ticket_id
ON support.support_ticket_timeline(ticket_id, id);

-- "Every status transition for this ticket" — drives dwell-time reporting via
-- the LEAD() window function in getTicketStatusDurations().
CREATE INDEX IF NOT EXISTS idx_ticket_timeline_ticket_action
ON support.support_ticket_timeline(ticket_id, action);

-- Cross-ticket reporting windows (daily report, dashboard).
CREATE INDEX IF NOT EXISTS idx_ticket_timeline_created_at
ON support.support_ticket_timeline(created_at DESC);

COMMENT ON TABLE support.support_ticket_timeline IS
    'Append-only audit timeline of support ticket changes. action = field changed, changed_from/changed_to = values.';

COMMENT ON COLUMN support.support_ticket_timeline.changed_by_id IS
    'support.users.user_nextvue_id of the actor (not the SERIAL id). Null for Periskope actors with no user row.';
