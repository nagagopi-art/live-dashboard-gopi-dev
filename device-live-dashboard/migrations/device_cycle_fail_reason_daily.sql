-- =============================================================================
-- Per-device, per-day cycle_fail_reason breakdown for Category-A feeders.
--
-- iot.feeder_readings is a hypertable of raw packets; the "Category-A
-- Devices — Cycle Fail Reasons" table in the daily Feeder Issues Summary
-- WhatsApp report (workers/cron/feeder-issues-summary-whatsapp.js) is
-- computed from it fresh every day and never persisted, so once a chunk ages
-- out of that hypertable, that day's device-level reason breakdown is gone
-- for good. This table stores it durably, one row per
-- (report_date, farm_id, device_id, reason_code) — the same granularity as
-- api/feeder-issues-source.js's device_reason_breakdown CTE.
-- =============================================================================

CREATE TABLE IF NOT EXISTS iot.device_cycle_fail_reason_daily (
    id                  BIGSERIAL     PRIMARY KEY,
    report_date         DATE          NOT NULL,
    farm_id             VARCHAR       NOT NULL,
    farm_name           VARCHAR       NULL,
    device_id           VARCHAR       NOT NULL,
    feeder_location_id  VARCHAR       NULL,
    pond_name           VARCHAR       NULL,
    location_name       VARCHAR       NULL,
    motor_type          INTEGER       NULL,
    motor_type_label    VARCHAR       NULL,
    reason_code         INTEGER       NOT NULL,
    reason_label        VARCHAR       NULL,
    reason_count        INTEGER       NOT NULL DEFAULT 0,
    duration_seconds    INTEGER       NOT NULL DEFAULT 0,
    created_at          TIMESTAMPTZ   NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at          TIMESTAMPTZ   NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- One row per device+reason per day per farm — safe to re-run the daily save
-- (or a backfill) for the same date without duplicating rows.
CREATE UNIQUE INDEX IF NOT EXISTS uq_device_cycle_fail_reason_daily
    ON iot.device_cycle_fail_reason_daily (report_date, farm_id, device_id, reason_code);

CREATE INDEX IF NOT EXISTS idx_device_cycle_fail_reason_daily_date
    ON iot.device_cycle_fail_reason_daily (report_date);
CREATE INDEX IF NOT EXISTS idx_device_cycle_fail_reason_daily_farm
    ON iot.device_cycle_fail_reason_daily (farm_id);
CREATE INDEX IF NOT EXISTS idx_device_cycle_fail_reason_daily_device
    ON iot.device_cycle_fail_reason_daily (device_id);
