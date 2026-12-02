-- ============================================================
-- TimescaleDB replacement for the iot-feeder ES query:
--   feeders (terms feederLocationId)
--     > daily_buckets (date_histogram, calendar_interval hour)
--         > max_dispensed_source   (top_hits, sort epoch desc, size 1)
--         > prev_feed_frame        (filter frameInfo in [4,5] -> top_hits)
--         > mode_distribution      (filter frameInfo in [4,5] -> terms
--                                    operationMode -> sum dispensedSpinFeed)
--
-- Field mapping ES -> iot.feeder_readings (see
-- scripts/migrate-elk-feeder-to-postgres.js for the authoritative mapping):
--   feederLocationId  -> feeder_location_id
--   pondId            -> pond_id
--   @timestamp        -> epoch_date (timestamptz, the hypertable's time dim)
--   epoch             -> epoch
--   todayDispensedFeed-> today_dispensed_feed
--   frameInfo         -> frame_info
--   operationMode     -> operation_mode
--   dispensedSpinFeed -> dispensed_spin_feed
--
-- Two continuous aggregates:
--   1. iot.feeder_hourly_stats           -- latest-reading figures, one
--                                            row per feeder per hour.
--   2. iot.feeder_hourly_mode_spin_feed  -- mode_distribution, one row per
--                                            feeder per hour per
--                                            operation_mode.
-- Kept separate (rather than pivoting modes into fixed esf_<mode>
-- columns) because operation_mode isn't a closed set going forward --
-- new modes may be introduced later, and a GROUP BY operation_mode picks
-- those up automatically, the same way ES's terms agg does. A pivoted
-- design would need a schema migration (new column) every time a mode is
-- added; this design doesn't.
--
-- Both carry pond_id alongside feeder_location_id (functionally
-- dependent on feeder_location_id, so it doesn't change either view's
-- grain) so pond-level rollups can query them directly without joining
-- back to a lookup table.
--
-- Follows the same shape as aggregations/feeder-offline-sessions-view.sql
-- (iot.feeder_activity_15min): WITH NO DATA + explicit backfill, index on
-- (feeder_location_id, bucket DESC) / (pond_id, bucket DESC), refresh
-- policy.
--
-- Bucketing note: time_bucket() below buckets in UTC (session timezone),
-- same as ES's date_histogram since the original query didn't pass a
-- "time_zone" param -- only the outer @timestamp range filter used a
-- -05:00 offset. If hour boundaries need to align to local time instead,
-- pass a timezone explicitly, e.g.
--   time_bucket('1 hour', epoch_date, 'America/Guayaquil')
-- ============================================================


-- ============================================================
-- 1. iot.feeder_hourly_stats
--    latest_* mirrors max_dispensed_source (any frame_info).
--    feed_frame_* mirrors prev_feed_frame (frame_info IN (4,5) only).
-- ============================================================
CREATE MATERIALIZED VIEW iot.feeder_hourly_stats
WITH (timescaledb.continuous) AS
SELECT
    feeder_location_id,
    pond_id,
    time_bucket('1 hour', epoch_date)                                    AS bucket,

    -- max_dispensed_source: latest todayDispensedFeed reading in the hour,
    -- any frame_info (ES: top_hits sort epoch desc, size 1)
    last(today_dispensed_feed, epoch)                                    AS latest_dispensed_feed,
    last(epoch, epoch)                                                   AS latest_epoch,

    -- prev_feed_frame: same, restricted to frame_info IN (4,5)
    last(today_dispensed_feed, epoch) FILTER (WHERE frame_info IN (4,5)) AS feed_frame_dispensed_feed,
    last(epoch, epoch)                FILTER (WHERE frame_info IN (4,5)) AS feed_frame_epoch,

    COUNT(*)                                                             AS packet_count
FROM iot.feeder_readings
WHERE feeder_location_id IS NOT NULL
  AND is_history IS NOT TRUE
GROUP BY feeder_location_id, pond_id, time_bucket('1 hour', epoch_date)
WITH NO DATA;

CREATE INDEX ON iot.feeder_hourly_stats (feeder_location_id, bucket DESC);
CREATE INDEX ON iot.feeder_hourly_stats (pond_id, bucket DESC);

SELECT add_continuous_aggregate_policy('iot.feeder_hourly_stats',
    start_offset      => INTERVAL '3 days',
    end_offset        => INTERVAL '1 hour',
    schedule_interval  => INTERVAL '1 hour'
);

-- Backfill historical data (adjust window to taste)
CALL refresh_continuous_aggregate('iot.feeder_hourly_stats', now() - interval '30 days', now());


-- ============================================================
-- 2. iot.feeder_hourly_mode_spin_feed
--    Mirrors mode_distribution: frame_info IN (4,5), grouped by
--    operation_mode, summing dispensed_spin_feed (ES's total_esf).
--    operation_mode is left as a GROUP BY column (not pivoted), so any
--    new mode value that shows up in the future gets its own row
--    automatically -- no view/schema change required.
-- ============================================================
CREATE MATERIALIZED VIEW iot.feeder_hourly_mode_spin_feed
WITH (timescaledb.continuous) AS
SELECT
    feeder_location_id,
    pond_id,
    time_bucket('1 hour', epoch_date) AS bucket,
    operation_mode,
    SUM(dispensed_spin_feed)          AS total_esf,
    COUNT(*)                          AS packet_count
FROM iot.feeder_readings
WHERE feeder_location_id IS NOT NULL
  AND is_history IS NOT TRUE
  AND frame_info IN (4, 5)
GROUP BY feeder_location_id, pond_id, time_bucket('1 hour', epoch_date), operation_mode
WITH NO DATA;

CREATE INDEX ON iot.feeder_hourly_mode_spin_feed (feeder_location_id, bucket DESC);
CREATE INDEX ON iot.feeder_hourly_mode_spin_feed (pond_id, bucket DESC);

SELECT add_continuous_aggregate_policy('iot.feeder_hourly_mode_spin_feed',
    start_offset      => INTERVAL '3 days',
    end_offset        => INTERVAL '1 hour',
    schedule_interval  => INTERVAL '1 hour'
);

CALL refresh_continuous_aggregate('iot.feeder_hourly_mode_spin_feed', now() - interval '30 days', now());


-- ============================================================
-- Read queries -- reproduce the original ES response shape, at either
-- grain, from the two materialized views (no raw-table scans needed).
-- ============================================================

-- Feeder-level. Params: $1 = feeder_location_id[], $2 = range start,
-- $3 = range end (timestamptz). One row per feeder/hour/mode, same shape
-- as ES's nested daily_buckets -> mode_distribution -> by_mode buckets --
-- the app zips latest_dispensed_feed/feed_frame_* (repeated per mode row)
-- with operation_mode/total_esf the same way it would've unpacked the ES
-- response.
SELECT
    s.feeder_location_id,
    s.pond_id,
    s.bucket,
    s.latest_dispensed_feed,
    s.latest_epoch,
    s.feed_frame_dispensed_feed,
    s.feed_frame_epoch,
    m.operation_mode,
    m.total_esf
FROM iot.feeder_hourly_stats s
LEFT JOIN iot.feeder_hourly_mode_spin_feed m
    ON m.feeder_location_id = s.feeder_location_id
   AND m.bucket = s.bucket
WHERE s.feeder_location_id = ANY($1::varchar[])
  AND s.bucket >= $2
  AND s.bucket <= $3
ORDER BY s.feeder_location_id, s.bucket, m.operation_mode;

-- Pond-level. Params: $1 = pond_id[], $2 = range start, $3 = range end.
-- Two result sets -- pond totals (no mode breakdown) and pond totals BY
-- mode -- since pond-level "latest reading" figures aren't mode-scoped
-- but the ESF totals are; combining them into one row per pond/hour would
-- either duplicate the totals per mode or lose the per-mode breakdown.

-- 2a. Pond totals for the hour (dispensed feed), summed across feeders.
SELECT
    pond_id,
    bucket,
    SUM(latest_dispensed_feed)      AS pond_dispensed_feed,
    SUM(feed_frame_dispensed_feed)  AS pond_feed_frame_dispensed_feed,
    SUM(packet_count)               AS packet_count,
    COUNT(*)                        AS feeder_rows
FROM iot.feeder_hourly_stats
WHERE pond_id = ANY($1::varchar[])
  AND bucket >= $2
  AND bucket <= $3
GROUP BY pond_id, bucket
ORDER BY pond_id, bucket;

-- 2b. Pond totals for the hour BY operation_mode, summed across feeders.
SELECT
    pond_id,
    bucket,
    operation_mode,
    SUM(total_esf)    AS total_esf,
    SUM(packet_count) AS packet_count
FROM iot.feeder_hourly_mode_spin_feed
WHERE pond_id = ANY($1::varchar[])
  AND bucket >= $2
  AND bucket <= $3
GROUP BY pond_id, bucket, operation_mode
ORDER BY pond_id, bucket, operation_mode;
