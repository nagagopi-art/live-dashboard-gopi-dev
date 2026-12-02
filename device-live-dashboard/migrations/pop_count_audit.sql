-- Audit trail for hand edits / deletes of a throws-derived pop count
-- (PUT /api/throws/updatePopCount, DELETE /api/throws/deletePopCount).
-- One row per call. The pop count itself lives on the Neo4j Netting node
-- (createdFrom = 'throws'), so the row carries both links:
--   pond_id + date  -> bo.throws (the throws the pop count was calculated from)
--   netting_id      -> Neo4j (:Netting {id}) that was edited / deleted
CREATE TABLE IF NOT EXISTS bo.pop_count_audit (
    id          bigserial PRIMARY KEY,
    action      varchar NOT NULL,
    netting_id  varchar,
    crop_id     varchar,
    farm_id     varchar,
    pond_id     varchar NOT NULL,
    pond_name   varchar,
    date        date    NOT NULL,
    -- who made the change; resolved by the authenticateUser middleware
    user_id     varchar NOT NULL,
    user_name   varchar,
    -- EDIT: the fields the edit changed, before and after.
    -- DELETE: old_values is the whole deleted netting, new_values is NULL.
    old_values  jsonb,
    new_values  jsonb,
    created_at  timestamptz DEFAULT current_timestamp,
    CONSTRAINT pop_count_audit_action_check CHECK (action IN ('EDIT', 'DELETE'))
);

-- joins to bo.throws (pond_id, date) and lists a pond's history
CREATE INDEX IF NOT EXISTS idx_pop_count_audit_pond_date ON bo.pop_count_audit (pond_id, date);
CREATE INDEX IF NOT EXISTS idx_pop_count_audit_netting   ON bo.pop_count_audit (netting_id);
CREATE INDEX IF NOT EXISTS idx_pop_count_audit_user      ON bo.pop_count_audit (user_id, created_at);
