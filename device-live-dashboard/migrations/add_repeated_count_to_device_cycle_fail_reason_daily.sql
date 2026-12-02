-- Persists the rolling "last 15 days" repeat count that
-- workers/cron/feeder-issues-summary-whatsapp.js's attachRepeatedDayCounts
-- already computes for the WhatsApp report's Cat A Devices table (prior 14
-- days from this same table's history, plus that day's own reason_count),
-- so /api/stats/cat-a-devices and /api/stats/cycle-fail-reasons-daily can
-- return it without recomputing it themselves.
ALTER TABLE iot.device_cycle_fail_reason_daily
    ADD COLUMN IF NOT EXISTS repeated_count_15d INTEGER NOT NULL DEFAULT 0;
