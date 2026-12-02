-- ClickHouse counterpart to add_feeder_scan_and_hourly_fields.sql.
-- Run against the Omarsa ClickHouse instance (CH_HOST/CH_PORT/CH_USER/CH_PASS in .env).

ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS pref_scan_st Int32 DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS today_empty_cycles_feed Float64 DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS hour_of_day Int32 DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS hour_feed Float64 DEFAULT 0;
