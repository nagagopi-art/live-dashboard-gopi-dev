-- Renames iot.carrier_routes.stable to active.
--
-- Builds on migrations/carrier_routes_payload_versioning.sql, which already
-- ran against the live database and added the `stable` column plus the
-- uq_carrier_routes_farm_pond_payload_stable partial unique index. This
-- migration only renames that column (and its index) -- ALTER TABLE ...
-- RENAME COLUMN keeps the column's data, NOT NULL/default, and the partial
-- index's `WHERE` predicate intact (Postgres tracks them by attnum, not
-- name), so no backfill or index rebuild is needed.

ALTER TABLE iot.carrier_routes
    RENAME COLUMN stable TO active;

DROP INDEX IF EXISTS iot.uq_carrier_routes_farm_pond_payload_stable;    

CREATE UNIQUE INDEX IF NOT EXISTS uq_carrier_routes_farm_pond_payload_active
    ON iot.carrier_routes (farm_id, pond_id, payload_type)
    WHERE active;
