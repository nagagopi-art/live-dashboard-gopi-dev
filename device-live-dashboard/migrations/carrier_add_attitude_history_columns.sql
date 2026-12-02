-- ============================================================
--  iot.carrier: attitude, altitude, trip time, device type and
--  history flag from the Carrier packet (pitchDeg, rollDeg,
--  tripTime, altitudeM, deviceType, isHistory)
-- ============================================================

ALTER TABLE iot.carrier
    ADD COLUMN IF NOT EXISTS pitch_deg    numeric,
    ADD COLUMN IF NOT EXISTS roll_deg     numeric,
    ADD COLUMN IF NOT EXISTS trip_time    numeric,
    ADD COLUMN IF NOT EXISTS altitude_m   double precision,
    ADD COLUMN IF NOT EXISTS device_type  varchar,
    ADD COLUMN IF NOT EXISTS is_history   integer;
