-- New fields introduced by feeder firmware (fwVersion 29 / fdcFwVersion 116+):
-- tdfRstTime, totalCycleCnt, cyclesFailed, cycleStatus, emptyCycles, cycleFailReason,
-- continueFeed, todayExpectedFeed, mismatches.
-- Mirrors iot.feeder_readings on TimescaleDB (Omarsa). See feeder_new_packet_fields.clickhouse.sql for ClickHouse.

ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS tdf_rst_time integer DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS total_cycle_cnt integer DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS cycles_failed integer DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS cycle_status integer DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS empty_cycles integer DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS cycle_fail_reason integer DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS continue_feed boolean DEFAULT true;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS today_expected_feed numeric DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS mismatches jsonb DEFAULT '[]'::jsonb;
