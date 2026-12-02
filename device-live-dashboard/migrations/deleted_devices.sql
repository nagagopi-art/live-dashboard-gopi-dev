-- Snapshot of every device deleted through DELETE /api/provisioning/deleteDevice,
-- so POST /api/provisioning/restoreDevice can put it back with the same ids and links.
-- One row per delete. snapshot holds:
--   nodes           -> the location node + the device it HAS: labels, every property (Neo4j types kept)
--   relationships   -> every relationship touching those nodes: type, properties and both endpoints
--                      (by id; id-less containers like Aerators / PanelBoard by their parent's id)
--   propertyChanges -> properties the delete changed on other nodes (AeratorLocation.port on a
--                      starter delete, StarterLocation.portN on an aerator delete), old values
--   linkedLocations -> OPERATES neighbours (feeders of a hydrophone, aerators of a starter, ...)
CREATE TABLE IF NOT EXISTS bo.deleted_devices (
    id                      bigserial PRIMARY KEY,
    device_type             varchar NOT NULL,
    location_id             varchar NOT NULL,
    location_name           varchar,
    -- MACs of the deleted device node(s); empty for Aerator (location only)
    device_ids              text[]  NOT NULL DEFAULT '{}',
    farm_id                 varchar,
    pond_id                 varchar,
    -- farm / sector / pond / zone ids and names at delete time
    context                 jsonb,
    snapshot                jsonb   NOT NULL,
    -- who deleted / restored; resolved by the authenticateUser middleware
    deleted_by_user_id      varchar,
    deleted_by_user_name    varchar,
    deleted_at              timestamptz DEFAULT current_timestamp,
    restored_by_user_id     varchar,
    restored_by_user_name   varchar,
    restored_at             timestamptz
);

CREATE INDEX IF NOT EXISTS idx_deleted_devices_location ON bo.deleted_devices (location_id);
CREATE INDEX IF NOT EXISTS idx_deleted_devices_farm     ON bo.deleted_devices (farm_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_deleted_devices_device   ON bo.deleted_devices USING gin (device_ids);
