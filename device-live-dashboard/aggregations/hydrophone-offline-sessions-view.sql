-- ============================================================
-- Hydrophone offline sessions -- same logic as
-- aggregations/feeder-offline-sessions-view.sql, built on the updateFeeder
-- packets in iot.hydrophone_feeder_updates
-- (migrations/create_hydrophone_feeder_updates_table.sql must run first).
--
-- Sessions only, no alarms yet.
--
-- NOTE: a hydrophone only sends updateFeeder packets while it is feeding, so
-- unlike the feeder, the >15 min gaps here also include normal quiet time:
-- nights (outside feedStartTime..feedStopTime) and feeding breaks
-- (break_duration 600s + ~340s cycle interval ~= 940s > 900s).
-- ============================================================


-- ============================================================
-- 1. Continuous Aggregate — 15 min buckets
-- ============================================================
CREATE MATERIALIZED VIEW iot.hydrophone_activity_15min
WITH (timescaledb.continuous) AS
SELECT
    hydrophone_location_id,
    time_bucket('15 minutes', epoch_date) AS bucket,
    MAX(epoch)       AS last_epoch,
    MAX(epoch_date)  AS last_epoch_date,
    MIN(epoch)       AS first_epoch,
    MIN(epoch_date)  AS first_epoch_date,
    COUNT(*)         AS packet_count
FROM iot.hydrophone_feeder_updates
GROUP BY hydrophone_location_id, time_bucket('15 minutes', epoch_date)
WITH NO DATA;

CREATE INDEX ON iot.hydrophone_activity_15min (hydrophone_location_id, bucket DESC);

SELECT add_continuous_aggregate_policy('iot.hydrophone_activity_15min',
    start_offset      => INTERVAL '1 day',
    end_offset        => INTERVAL '15 minutes',
    schedule_interval  => INTERVAL '15 minutes'
);

-- Backfill what iot.hydrophone_feeder_updates already holds (the NATS stream
-- only kept 2 days when the table was first filled)
CALL refresh_continuous_aggregate('iot.hydrophone_activity_15min', now() - interval '10 days', now());


-- ============================================================
-- 2. hydrophone_sessions table
-- ============================================================
CREATE TABLE iot.hydrophone_sessions (
    id                      bigserial PRIMARY KEY,
    hydrophone_location_id  varchar NOT NULL,
    went_offline_epoch      int8 NOT NULL,
    went_offline_at         timestamptz NOT NULL,
    came_online_epoch       int8,
    came_online_at          timestamptz,
    duration_seconds        int8,
    is_ongoing              boolean NOT NULL DEFAULT true,
    created_at              timestamptz NOT NULL DEFAULT now(),
    updated_at              timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX hydrophone_sessions_location_offline_uidx
    ON iot.hydrophone_sessions (hydrophone_location_id, went_offline_epoch);

CREATE INDEX hydrophone_sessions_ongoing_idx
    ON iot.hydrophone_sessions (hydrophone_location_id) WHERE is_ongoing = true;

CREATE INDEX hydrophone_sessions_location_time_idx
    ON iot.hydrophone_sessions (hydrophone_location_id, went_offline_at DESC);


-- ============================================================
-- 3. Processing function — Steps A, B, C
--    (see iot.compute_feeder_sessions for the reasoning behind each step)
-- ============================================================
CREATE OR REPLACE FUNCTION iot.compute_hydrophone_sessions(p_lookback interval DEFAULT '1 day')
RETURNS void AS $$
BEGIN
    -- STEP A: detect gaps between consecutive buckets -> new offline->online sessions
    WITH ordered AS (
        SELECT
            hydrophone_location_id,
            first_epoch,
            first_epoch_date,
            last_epoch,
            last_epoch_date,
            LAG(last_epoch)      OVER (PARTITION BY hydrophone_location_id ORDER BY last_epoch) AS prev_epoch,
            LAG(last_epoch_date) OVER (PARTITION BY hydrophone_location_id ORDER BY last_epoch) AS prev_epoch_date
        FROM iot.hydrophone_activity_15min
        WHERE last_epoch_date >= now() - p_lookback
          AND hydrophone_location_id IS NOT NULL
    ),
    gaps AS (
        SELECT
            hydrophone_location_id,
            prev_epoch       AS went_offline_epoch,
            prev_epoch_date  AS went_offline_at,
            first_epoch      AS came_online_epoch,
            first_epoch_date AS came_online_at
        FROM ordered
        WHERE prev_epoch IS NOT NULL
          AND (first_epoch - prev_epoch) > 900
    )
    INSERT INTO iot.hydrophone_sessions
        (hydrophone_location_id, went_offline_epoch, went_offline_at,
         came_online_epoch, came_online_at, duration_seconds, is_ongoing)
    SELECT
        hydrophone_location_id, went_offline_epoch, went_offline_at,
        came_online_epoch, came_online_at,
        came_online_epoch - went_offline_epoch,
        false
    FROM gaps
    ON CONFLICT (hydrophone_location_id, went_offline_epoch)
    DO UPDATE SET
        came_online_epoch = EXCLUDED.came_online_epoch,
        came_online_at    = EXCLUDED.came_online_at,
        duration_seconds  = EXCLUDED.duration_seconds,
        is_ongoing        = false,
        updated_at        = now()
    WHERE hydrophone_sessions.is_ongoing = true
       OR hydrophone_sessions.came_online_epoch IS DISTINCT FROM EXCLUDED.came_online_epoch;

    -- STEP B: close any "ongoing" session if a newer packet has since arrived,
    -- regardless of how old the session is (not limited by p_lookback).
    UPDATE iot.hydrophone_sessions s
    SET came_online_epoch = a.first_epoch,
        came_online_at    = a.first_epoch_date,
        duration_seconds  = a.first_epoch - s.went_offline_epoch,
        is_ongoing        = false,
        updated_at        = now()
    FROM (
        SELECT DISTINCT ON (s2.id)
            s2.id AS session_id,
            h.first_epoch,
            h.first_epoch_date
        FROM iot.hydrophone_sessions s2
        JOIN iot.hydrophone_activity_15min h
          ON h.hydrophone_location_id = s2.hydrophone_location_id
         AND h.first_epoch > s2.went_offline_epoch
        WHERE s2.is_ongoing = true
        ORDER BY s2.id, h.first_epoch ASC
    ) a
    WHERE s.id = a.session_id;

    -- STEP C: open a new "ongoing offline" session for hydrophones silent for >15 min
    -- right now, that don't already have an open session. The NOT EXISTS against the
    -- raw table guards against the continuous aggregate's ~30 min lag (same as feeder).
    INSERT INTO iot.hydrophone_sessions
        (hydrophone_location_id, went_offline_epoch, went_offline_at, is_ongoing)
    SELECT
        last_seen.hydrophone_location_id,
        last_seen.last_epoch,
        last_seen.last_epoch_date,
        true
    FROM (
        SELECT hydrophone_location_id, MAX(last_epoch) AS last_epoch, MAX(last_epoch_date) AS last_epoch_date
        FROM iot.hydrophone_activity_15min
        WHERE hydrophone_location_id IS NOT NULL
        GROUP BY hydrophone_location_id
    ) last_seen
    WHERE last_seen.last_epoch_date < now() - interval '15 minutes'
      AND NOT EXISTS (
          SELECT 1 FROM iot.hydrophone_sessions s
          WHERE s.hydrophone_location_id = last_seen.hydrophone_location_id
            AND s.is_ongoing = true
      )
      AND NOT EXISTS (
          SELECT 1 FROM iot.hydrophone_feeder_updates hu
          WHERE hu.hydrophone_location_id = last_seen.hydrophone_location_id
            AND hu.epoch_date > last_seen.last_epoch_date
      )
    ON CONFLICT (hydrophone_location_id, went_offline_epoch) DO NOTHING;

END;
$$ LANGUAGE plpgsql;


-- ============================================================
-- 4. Scheduling — handled by node-schedule (computeHydrophoneSessionsJob)
--    in workers/cron/hydrophone-offline-sessions.js, wired up every
--    15 minutes in workers/cron.js.
-- ============================================================


-- ============================================================
-- 5. One-time backfill of sessions (covers the cagg backfill above)
-- ============================================================
SELECT iot.compute_hydrophone_sessions(interval '10 days');


-- ============================================================
-- 6. Verification — hydrophones and session counts
-- ============================================================
SELECT hydrophone_location_id, COUNT(*) AS session_count
FROM iot.hydrophone_sessions
GROUP BY hydrophone_location_id
ORDER BY session_count DESC;
