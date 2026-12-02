-- Schema changes for the truck-feed pond mortality feature.
-- Safe/idempotent: ADD ... IF NOT EXISTS, DROP ... IF EXISTS. Re-running is a no-op.
--
-- ADD daily_mortality_pct:
--   bo.truck_feed        -> PER-READING %: ((dead_piece_count + checktray_count) / stocking) * 100
--                           for that single reading. Returned by getTruckFeedReadings.
--   bo.pond_mortality    -> AGGREGATED DAY %: (SUM of the day's dead pieces / stocking) * 100.
--                           Returned (as the day total) by getLatestTruckFeedReadings.
--
-- DROP obsolete pond_mortality columns:
--   checktray_pieces     -> the mortality calc now uses checktray_count only.
--   ems_mortality_pct    -> no longer computed/stored/consumed (EMS % is computed at
--                           report time in the Excel export instead).

ALTER TABLE bo.truck_feed
    ADD COLUMN IF NOT EXISTS daily_mortality_pct numeric DEFAULT 0;

ALTER TABLE bo.pond_mortality
    ADD COLUMN IF NOT EXISTS daily_mortality_pct numeric DEFAULT 0;

ALTER TABLE bo.pond_mortality
    DROP COLUMN IF EXISTS checktray_pieces,
    DROP COLUMN IF EXISTS ems_mortality_pct;
