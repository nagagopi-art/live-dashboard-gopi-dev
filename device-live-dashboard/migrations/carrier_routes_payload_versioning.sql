-- Carrier routes: versioned per farm+pond+payloadType, with a single
-- "stable" version per group that device configuration always reads from.
-- Same stable-version convention as dc.firmware_version_control (see
-- interfaces/db/firmware_version_control.js) -- creating/promoting a stable
-- row demotes whatever was stable before it in that group, inside a
-- transaction, rather than enforcing it only via this constraint.
--
-- Until now there was at most one route per farm+pond (uq_carrier_routes_farm_pond).
-- This lets multiple route versions coexist per farm+pond+payloadType (e.g.
-- "Feeder") while only the stable one is ever served to devices.

ALTER TABLE iot.carrier_routes
    ADD COLUMN IF NOT EXISTS payload_type VARCHAR NOT NULL DEFAULT 'Feeder',
    ADD COLUMN IF NOT EXISTS version      INTEGER,
    ADD COLUMN IF NOT EXISTS stable       BOOLEAN NOT NULL DEFAULT FALSE;

-- Backfill: every pre-existing row was the only route for its farm+pond
-- under the old unique constraint, so it becomes version 1 and stable.
UPDATE iot.carrier_routes SET version = 1, stable = TRUE WHERE version IS NULL;

ALTER TABLE iot.carrier_routes
    ALTER COLUMN version SET NOT NULL;

-- Superseded by the versioned constraints below -- a farm+pond can now hold
-- many route versions (across payload types and within one).
DROP INDEX IF EXISTS iot.uq_carrier_routes_farm_pond;

-- Version numbers are unique within a farm+pond+payloadType route group.
CREATE UNIQUE INDEX IF NOT EXISTS uq_carrier_routes_farm_pond_payload_version
    ON iot.carrier_routes (farm_id, pond_id, payload_type, version);

-- At most one stable version per farm+pond+payloadType -- the one
-- getStableCarrierRouteFromDB (and device configuration) always fetches.
CREATE UNIQUE INDEX IF NOT EXISTS uq_carrier_routes_farm_pond_payload_stable
    ON iot.carrier_routes (farm_id, pond_id, payload_type)
    WHERE stable;

CREATE INDEX IF NOT EXISTS idx_carrier_routes_farm_pond_payload
    ON iot.carrier_routes (farm_id, pond_id, payload_type);
