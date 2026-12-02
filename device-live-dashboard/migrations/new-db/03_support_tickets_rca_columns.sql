-- ============================================================================
-- 03 — support.support_tickets: root cause / resolution columns
-- ============================================================================
-- Adds the RCA selection to the ticket itself.
--
-- Each field is stored TWICE, on purpose:
--   *_id   — FK into the master list; this is what reporting groups by
--   text   — a snapshot of the name at the moment it was chosen
--
-- The snapshot is what makes renaming or deactivating a master entry safe: it
-- can never silently rewrite what a past ticket appears to say happened. The
-- FKs are ON DELETE SET NULL rather than CASCADE, so deleting a master entry
-- clears the id but leaves the ticket and its text intact — deleting a root
-- cause must never delete tickets.
--
-- Only the LATEST values live here. Every revision is written to
-- support.support_ticket_timeline as ROOT_CAUSE_CHANGED / RESOLUTION_CHANGED,
-- whose changed_from -> changed_to carry the full history — a ticket that is
-- developer-closed, rejected back to 'reopen' and closed again keeps both
-- attempts there. That is why there is no separate RCA history table.
--
-- ENFORCEMENT (application-side, not a DB constraint): a ticket whose category
-- is in RCA_REQUIRED_CATEGORIES (enum.js — currently ['Bug']) cannot be moved
-- to 'developer_closed' from the dashboard until both fields are set. The
-- Periskope/WhatsApp path is deliberately NOT blocked, so support staff are
-- never stuck mid-conversation. This is not a CHECK constraint because the rule
-- depends on the target status of an in-flight transition, not on the row.
--
-- REQUIRES: 02_root_cause_resolution_masters.sql (FK targets)
-- SAFE TO RE-RUN: yes — columns are IF NOT EXISTS, constraints are guarded.
-- ============================================================================

ALTER TABLE support.support_tickets
    ADD COLUMN IF NOT EXISTS root_cause_id INTEGER;

ALTER TABLE support.support_tickets
    ADD COLUMN IF NOT EXISTS root_cause TEXT;

ALTER TABLE support.support_tickets
    ADD COLUMN IF NOT EXISTS resolution_id INTEGER;

ALTER TABLE support.support_tickets
    ADD COLUMN IF NOT EXISTS resolution_applied TEXT;

-- Optional free-text note accompanying the selection. Deliberately NOT the
-- existing support_tickets.comments column, which status changes already write —
-- reusing it would let an RCA save overwrite a status comment.
ALTER TABLE support.support_tickets
    ADD COLUMN IF NOT EXISTS rca_comment TEXT;

-- ADD CONSTRAINT has no IF NOT EXISTS, so guard on pg_constraint to keep the
-- script re-runnable.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fk_support_tickets_root_cause'
    ) THEN
        ALTER TABLE support.support_tickets
            ADD CONSTRAINT fk_support_tickets_root_cause
            FOREIGN KEY (root_cause_id)
            REFERENCES support.root_causes(id)
            ON DELETE SET NULL;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fk_support_tickets_resolution'
    ) THEN
        ALTER TABLE support.support_tickets
            ADD CONSTRAINT fk_support_tickets_resolution
            FOREIGN KEY (resolution_id)
            REFERENCES support.resolutions(id)
            ON DELETE SET NULL;
    END IF;
END $$;

COMMENT ON COLUMN support.support_tickets.root_cause_id IS
    'FK to support.root_causes. Cleared (not cascaded) if the master entry is deleted; root_cause keeps the text.';

COMMENT ON COLUMN support.support_tickets.root_cause IS
    'Snapshot of the chosen root cause name. Mandatory for Bug tickets before developer_closed. History in support_ticket_timeline (ROOT_CAUSE_CHANGED).';

COMMENT ON COLUMN support.support_tickets.resolution_id IS
    'FK to support.resolutions. Cleared (not cascaded) if the master entry is deleted; resolution_applied keeps the text.';

COMMENT ON COLUMN support.support_tickets.resolution_applied IS
    'Snapshot of the chosen resolution name. Mandatory for Bug tickets before developer_closed. History in support_ticket_timeline (RESOLUTION_CHANGED).';

COMMENT ON COLUMN support.support_tickets.rca_comment IS
    'Optional free-text note accompanying the root cause / resolution selection. Distinct from support_tickets.comments, which status changes write.';
