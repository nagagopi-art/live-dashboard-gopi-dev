-- =============================================================================
-- Farm-wise, per-day "Feeder Issues Summary" snapshot.
--
-- The daily Feeder Issues Summary WhatsApp report
-- (workers/cron/feeder-issues-summary-whatsapp.js) is computed fresh every day
-- by api/feeder-issues-summary.js's getFeederIssuesSummaryData — a cross-server
-- merge of per-farm rows built from iot.feeder_readings /
-- iom.monitoring_alarms, neither of which is kept forever (the feeder_readings
-- hypertable ages its chunks out). This table stores the merged/shaped
-- per-farm summary durably, one row per (report_date, farm_id), the same
-- idea as iot.device_cycle_fail_reason_daily but at farm rather than
-- device+reason granularity.
--
-- Each row keeps its farm's server_name (support.farms.server_name — see
-- migrations/add_server_name_to_farms.sql), since a farm's Neo4j record and
-- readings are authoritative on exactly one dashboard server and the report
-- is a fan-out merge across all of them.
--
-- Only the headline per-farm figures are stored, each its own column.
-- Deliberately NOT stored: the per-device Cat A breakdown (catADeviceDetails
-- — lives in iot.device_cycle_fail_reason_daily); the totalIssue union; and
-- every percentage / error % — those are derived from the raw counts and feed
-- figures stored here.
--
-- Cat A is split by severity tier: cat_a_count = cat_a_super_critical
-- (cycles failed > 5) + cat_a_critical (1..5) + offline_count (feeder offline
-- all day, folded into Cat A upstream). cat_a_cycles is the bracketed total
-- shown beside Cat A in the report (sum of those devices' own failed-cycle
-- counts); empty_alarm_cycles is the same idea for Empty Hoppers (sum of
-- affected devices' peak empty_cycles).
--
-- cat_b_breakdown (JSONB) holds the per-column Cat B fault breakdown,
-- farm-wise: every fault bucket that feeds CAT_B_CONDITION in
-- api/feeder-issues-source.js — all of them EXCEPT AFC Power-On resets, which
-- Cat B excludes — as { count, devices } keyed by column
-- (afcException, afcWatchdog, fdcRestart, spinnerUnderCurrent,
-- spinnerUnderVoltage, spinnerDriveComm, spinnerOther, augerFeedStuck,
-- augerPartialFeeding, augerEncoder, fdcComm). cat_b_count is the
-- distinct-device union across those columns, so it is <= the sum of their
-- per-column `devices`.
-- =============================================================================

CREATE TABLE IF NOT EXISTS iot.feeder_issues_summary_daily (
    id                    BIGSERIAL     PRIMARY KEY,
    report_date           DATE          NOT NULL,
    server_name           VARCHAR       NULL,
    farm_id               VARCHAR       NOT NULL,
    farm_name             VARCHAR       NULL,
    timezone              VARCHAR       NULL,
    reset_time            INTEGER       NOT NULL DEFAULT 0,

    total_feeders         INTEGER       NOT NULL DEFAULT 0,
    active_feeders        INTEGER       NOT NULL DEFAULT 0,
    feeders_fed           INTEGER       NOT NULL DEFAULT 0,

    cat_a_count           INTEGER       NOT NULL DEFAULT 0,
    cat_a_super_critical  INTEGER       NOT NULL DEFAULT 0,
    cat_a_critical        INTEGER       NOT NULL DEFAULT 0,
    cat_a_cycles          INTEGER       NOT NULL DEFAULT 0,
    cat_b_count           INTEGER       NOT NULL DEFAULT 0,
    empty_alarm_devices   INTEGER       NOT NULL DEFAULT 0,
    empty_alarm_cycles    INTEGER       NOT NULL DEFAULT 0,
    offline_count         INTEGER       NOT NULL DEFAULT 0,

    feed_dispensed_t      NUMERIC(14,2) NULL,
    feed_expected_t       NUMERIC(14,2) NULL,
    feed_empty_cycles_kg  NUMERIC(14,2) NULL,

    cat_b_breakdown       JSONB         NOT NULL DEFAULT '{}'::jsonb,

    created_at            TIMESTAMPTZ   NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at            TIMESTAMPTZ   NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- One row per farm per day — safe to re-run the daily save (or a backfill)
-- for the same date without duplicating rows.
CREATE UNIQUE INDEX IF NOT EXISTS uq_feeder_issues_summary_daily
    ON iot.feeder_issues_summary_daily (report_date, farm_id);

CREATE INDEX IF NOT EXISTS idx_feeder_issues_summary_daily_date
    ON iot.feeder_issues_summary_daily (report_date);
CREATE INDEX IF NOT EXISTS idx_feeder_issues_summary_daily_farm
    ON iot.feeder_issues_summary_daily (farm_id);
CREATE INDEX IF NOT EXISTS idx_feeder_issues_summary_daily_server
    ON iot.feeder_issues_summary_daily (server_name);
