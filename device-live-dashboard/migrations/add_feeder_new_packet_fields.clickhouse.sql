-- ClickHouse counterpart to add_feeder_new_packet_fields.sql.
-- `continue_feed` (UInt8) and `mismatches` (Array(String)) already exist on iot.feeder_readings
-- but were never populated by createFeederReadingsToClickHouse — no ALTER needed for those two.
-- Run against the Omarsa ClickHouse instance (CH_HOST/CH_PORT/CH_USER/CH_PASS in .env).

ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS tdf_rst_time Int32 DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS total_cycle_cnt Int32 DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS cycles_failed Int32 DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS cycle_status Int32 DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS empty_cycles Int32 DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS cycle_fail_reason Int32 DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS today_expected_feed Float64 DEFAULT 0;
