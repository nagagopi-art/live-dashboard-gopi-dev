-- =============================================================================
-- Per-device, per-day Category-B fault-category breakdown.
--
-- iom.monitoring_alarms holds the raw alarm rows CAT_B_CONDITION
-- (api/feeder-issues-source.js) matches against; until now the daily Feeder
-- Issues Summary WhatsApp report only ever persisted the aggregate
-- cat_b_breakdown counts (iot.feeder_issues_summary_daily.cat_b_breakdown),
-- never which devices they came from — once a source alarm row aged out,
-- that day's device-level breakdown was gone for good. This table stores it
-- durably, one row per (report_date, farm_id, device_id, category_key) — the
-- same granularity/shape as iot.device_cycle_fail_reason_daily's Cat A
-- breakdown, with category_key (a string, e.g. 'fdcRestart', 'spinnerOther' —
-- see CAT_B_BREAKDOWN_COLUMNS in workers/cron/feeder-issues-summary-whatsapp.js)
-- in place of Cat A's numeric reason_code.
-- =============================================================================

CREATE TABLE IF NOT EXISTS iot.device_cat_b_reason_daily (
    id                  BIGSERIAL     PRIMARY KEY,
    report_date         DATE          NOT NULL,
    farm_id             VARCHAR       NOT NULL,
    farm_name           VARCHAR       NULL,
    device_id           VARCHAR       NOT NULL,
    feeder_location_id  VARCHAR       NULL,
    pond_name           VARCHAR       NULL,
    location_name       VARCHAR       NULL,
    category_key        VARCHAR       NOT NULL,
    category_label      VARCHAR       NULL,
    occurrence_count    INTEGER       NOT NULL DEFAULT 0,
    created_at          TIMESTAMPTZ   NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at          TIMESTAMPTZ   NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- One row per device+category per day per farm — safe to re-run the daily
-- save (or a backfill) for the same date without duplicating rows.
CREATE UNIQUE INDEX IF NOT EXISTS uq_device_cat_b_reason_daily
    ON iot.device_cat_b_reason_daily (report_date, farm_id, device_id, category_key);

CREATE INDEX IF NOT EXISTS idx_device_cat_b_reason_daily_date
    ON iot.device_cat_b_reason_daily (report_date);
CREATE INDEX IF NOT EXISTS idx_device_cat_b_reason_daily_farm
    ON iot.device_cat_b_reason_daily (farm_id);
CREATE INDEX IF NOT EXISTS idx_device_cat_b_reason_daily_device
    ON iot.device_cat_b_reason_daily (device_id);
