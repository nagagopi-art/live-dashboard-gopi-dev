-- New fields observed in feeder firmware V-frame packets: prefScanSt (Wi-Fi scan
-- state, alongside existing prefSwSt), todayEmptyCyclesFeed, hourOfDay, hourFeed.
-- Mirrors iot.feeder_readings on TimescaleDB (Omarsa). See
-- add_feeder_scan_and_hourly_fields.clickhouse.sql for ClickHouse.

ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS pref_scan_st integer DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS today_empty_cycles_feed numeric DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS hour_of_day integer;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS hour_feed numeric;
