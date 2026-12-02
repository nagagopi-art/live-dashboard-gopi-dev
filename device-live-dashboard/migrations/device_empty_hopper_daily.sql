-- =============================================================================
-- Per-device, per-day Empty Hopper detail — NOT an alarm/exception event
-- (unlike Cat B's iom.monitoring_alarms rows); it's simply that device's own
-- daily peak empty_cycles reading, once it exceeds the threshold.
--
-- iot.feeder_readings holds the raw empty_cycles readings
-- api/feeder-issues-source.js's device_fe_stats/empty_feeder_alarms match
-- against (a device counts as affected once its own daily peak/MAX
-- empty_cycles reading exceeds 3); until now only the aggregate
-- empty_alarm_devices/empty_alarm_cycles counts
-- (iot.feeder_issues_summary_daily) were persisted, never which devices they
-- came from — once the source feeder_readings chunk aged out, that day's
-- device-level detail was gone for good. This table stores it durably, one
-- row per (report_date, farm_id, device_id) — same "durable snapshot" role
-- as iot.device_cycle_fail_reason_daily / iot.device_cat_b_reason_daily.
--
-- This table was originally created (and already has data) under the name
-- iot.device_empty_alarm_daily, before "empty hopper" was settled on as the
-- non-alarm-implying name. The block below renames that existing table (and
-- its indexes) in place — preserving its rows — rather than leaving them
-- behind in an abandoned table while a new, empty one gets created under the
-- new name. Guarded so it's a no-op on a fresh install that never had the
-- old table, and a no-op if the rename already happened.
-- =============================================================================

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'iot' AND table_name = 'device_empty_alarm_daily'
    ) AND NOT EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'iot' AND table_name = 'device_empty_hopper_daily'
    ) THEN
        ALTER TABLE iot.device_empty_alarm_daily RENAME TO device_empty_hopper_daily;
        ALTER INDEX IF EXISTS iot.uq_device_empty_alarm_daily RENAME TO uq_device_empty_hopper_daily;
        ALTER INDEX IF EXISTS iot.idx_device_empty_alarm_daily_date RENAME TO idx_device_empty_hopper_daily_date;
        ALTER INDEX IF EXISTS iot.idx_device_empty_alarm_daily_farm RENAME TO idx_device_empty_hopper_daily_farm;
        ALTER INDEX IF EXISTS iot.idx_device_empty_alarm_daily_device RENAME TO idx_device_empty_hopper_daily_device;
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS iot.device_empty_hopper_daily (
    id                  BIGSERIAL     PRIMARY KEY,
    report_date         DATE          NOT NULL,
    farm_id             VARCHAR       NOT NULL,
    farm_name           VARCHAR       NULL,
    device_id           VARCHAR       NOT NULL,
    feeder_location_id  VARCHAR       NULL,
    pond_name           VARCHAR       NULL,
    location_name       VARCHAR       NULL,
    empty_cycles        INTEGER       NOT NULL DEFAULT 0,
    created_at          TIMESTAMPTZ   NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at          TIMESTAMPTZ   NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- One row per device per day per farm — safe to re-run the daily save (or a
-- backfill) for the same date without duplicating rows.
CREATE UNIQUE INDEX IF NOT EXISTS uq_device_empty_hopper_daily
    ON iot.device_empty_hopper_daily (report_date, farm_id, device_id);

CREATE INDEX IF NOT EXISTS idx_device_empty_hopper_daily_date
    ON iot.device_empty_hopper_daily (report_date);
CREATE INDEX IF NOT EXISTS idx_device_empty_hopper_daily_farm
    ON iot.device_empty_hopper_daily (farm_id);
CREATE INDEX IF NOT EXISTS idx_device_empty_hopper_daily_device
    ON iot.device_empty_hopper_daily (device_id);
