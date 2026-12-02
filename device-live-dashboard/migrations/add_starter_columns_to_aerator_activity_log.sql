-- Add starter device columns to bo.aerator_activity_log
-- starter_location_id : StarterLocation id of the starter that operates this aerator location
-- starter_name         : name (or deviceId fallback) of the Starter device

ALTER TABLE bo.aerator_activity_log
    ADD COLUMN IF NOT EXISTS starter_location_id varchar,
    ADD COLUMN IF NOT EXISTS starter_name         varchar;
