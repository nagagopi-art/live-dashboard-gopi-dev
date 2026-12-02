-- One row per (report_date, feeder_location_id): whether that feeder's
-- hopper still had feed by the end of its farm's feeding day. Derived from
-- iot.feeder_readings.feed_dispensed (1 = feed still in hopper, 0 = hopper
-- empty) on the FIRST reading reported after the feeder's scheduled last
-- slot of the day ends -- that slot resolved inside the farm's own day
-- window — [date @ farm resetTime local, date+1 @ farm resetTime local) —
-- not a plain UTC/calendar-date cut. epoch/epoch_date are that winning
-- reading's own epoch, kept for traceability back to the originating packet.
-- Computed/persisted by workers/cron/feeder-hopper-status-daily.js.

CREATE TABLE IF NOT EXISTS iot.feeder_hopper_status_daily (
    id                     BIGSERIAL     PRIMARY KEY,
    report_date            DATE          NOT NULL,
    farm_id                VARCHAR       NOT NULL,
    feeder_location_id     VARCHAR       NOT NULL,
    pond_id                VARCHAR       NULL,
    device_id              VARCHAR       NULL,
    epoch                  BIGINT        NULL,
    epoch_date             TIMESTAMPTZ   NULL,
    feed_dispensed         SMALLINT      NULL,
    is_hopper_empty        BOOLEAN       NULL,
    created_at             TIMESTAMPTZ   NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at             TIMESTAMPTZ   NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- One row per feeder per day -- safe to re-run the daily save (or a
-- backfill) for the same date without duplicating rows.
CREATE UNIQUE INDEX IF NOT EXISTS uq_feeder_hopper_status_daily
    ON iot.feeder_hopper_status_daily (report_date, feeder_location_id);
