-- New diagnostic fields observed in feeder firmware packets (Wi-Fi AP switching
-- history and ESP32 heap/RAM stats): apSwitchRsn, prevApSwitchRsn, prevApBssid,
-- freeHeap, minHeap, maxBlock, prefSwSt, freeRam.
-- Mirrors add_feeder_diagnostic_fields.sql on TimescaleDB (Omarsa).

ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS ap_switch_rsn Int32 DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS prev_ap_switch_rsn Int32 DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS prev_ap_bssid String DEFAULT '';
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS free_heap Int32 DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS min_heap Int32 DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS max_block Int32 DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS pref_sw_st Int32 DEFAULT 0;
ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS free_ram Int32 DEFAULT 0;
