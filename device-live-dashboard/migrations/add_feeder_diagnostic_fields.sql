-- New diagnostic fields observed in feeder firmware packets (Wi-Fi AP switching
-- history and ESP32 heap/RAM stats): apSwitchRsn, prevApSwitchRsn, prevApBssid,
-- freeHeap, minHeap, maxBlock, prefSwSt, freeRam.
-- Mirrors iot.feeder_readings on TimescaleDB (Omarsa). See add_feeder_diagnostic_fields.clickhouse.sql for ClickHouse.

ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS ap_switch_rsn integer DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS prev_ap_switch_rsn integer DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS prev_ap_bssid varchar DEFAULT '';
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS free_heap integer DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS min_heap integer DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS max_block integer DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS pref_sw_st integer DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS free_ram integer DEFAULT 0;
