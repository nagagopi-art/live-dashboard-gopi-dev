-- ============================================================
--  iot.carrier_feeder_readings: per-trip feed progress from the
--  FDC packet (cyclesCompleted, dispensedFeedKg, targetFeedKg)
-- ============================================================

ALTER TABLE iot.carrier_feeder_readings
    ADD COLUMN IF NOT EXISTS cycles_completed    integer,
    ADD COLUMN IF NOT EXISTS dispensed_feed_kg   numeric,
    ADD COLUMN IF NOT EXISTS target_feed_kg      numeric;
