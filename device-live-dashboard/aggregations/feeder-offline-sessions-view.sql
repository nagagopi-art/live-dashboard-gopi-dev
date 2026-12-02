-- ============================================================
-- 1. Continuous Aggregate — 15 min buckets
-- ============================================================
CREATE MATERIALIZED VIEW iot.feeder_activity_15min
WITH (timescaledb.continuous) AS
SELECT
    feeder_location_id,
    time_bucket('15 minutes', epoch_date) AS bucket,
    MAX(epoch)       AS last_epoch,
    MAX(epoch_date)  AS last_epoch_date,
    MIN(epoch)       AS first_epoch,
    MIN(epoch_date)  AS first_epoch_date,
    COUNT(*)         AS packet_count
FROM iot.feeder_readings
WHERE is_history = false
GROUP BY feeder_location_id, time_bucket('15 minutes', epoch_date)
WITH NO DATA;

CREATE INDEX ON iot.feeder_activity_15min (feeder_location_id, bucket DESC);

SELECT add_continuous_aggregate_policy('iot.feeder_activity_15min',
    start_offset      => INTERVAL '1 day',
    end_offset        => INTERVAL '15 minutes',
    schedule_interval  => INTERVAL '15 minutes'
);

-- Backfill historical data for last 10 days
CALL refresh_continuous_aggregate('iot.feeder_activity_15min', now() - interval '10 days', now());


-- ============================================================
-- 2. feeder_sessions table
-- ============================================================
CREATE TABLE iot.feeder_sessions (
    id                  bigserial PRIMARY KEY,
    feeder_location_id  varchar NOT NULL,
    went_offline_epoch  int8 NOT NULL,
    went_offline_at     timestamptz NOT NULL,
    came_online_epoch   int8,
    came_online_at      timestamptz,
    duration_seconds    int8,
    is_ongoing          boolean NOT NULL DEFAULT true,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX feeder_sessions_feeder_location_offline_uidx
    ON iot.feeder_sessions (feeder_location_id, went_offline_epoch);

CREATE INDEX feeder_sessions_ongoing_idx
    ON iot.feeder_sessions (feeder_location_id) WHERE is_ongoing = true;

CREATE INDEX feeder_sessions_feeder_location_time_idx
    ON iot.feeder_sessions (feeder_location_id, went_offline_at DESC);


-- ============================================================
-- 3. Processing function — Steps A, B, C
-- ============================================================
CREATE OR REPLACE FUNCTION iot.compute_feeder_sessions(p_lookback interval DEFAULT '1 day')
RETURNS void AS $$
BEGIN
    -- STEP A: detect gaps between consecutive buckets -> new offline->online sessions
    WITH ordered AS (
        SELECT
            feeder_location_id,
            first_epoch,
            first_epoch_date,
            last_epoch,
            last_epoch_date,
            LAG(last_epoch)      OVER (PARTITION BY feeder_location_id ORDER BY last_epoch) AS prev_epoch,
            LAG(last_epoch_date) OVER (PARTITION BY feeder_location_id ORDER BY last_epoch) AS prev_epoch_date
        FROM iot.feeder_activity_15min
        WHERE last_epoch_date >= now() - p_lookback
          AND feeder_location_id IS NOT NULL          -- 👈 exclude nulls
    ),
    gaps AS (
        SELECT
            feeder_location_id,
            prev_epoch       AS went_offline_epoch,
            prev_epoch_date  AS went_offline_at,
            first_epoch      AS came_online_epoch,
            first_epoch_date AS came_online_at
        FROM ordered
        WHERE prev_epoch IS NOT NULL
          AND (first_epoch - prev_epoch) > 900
    )
    INSERT INTO iot.feeder_sessions
        (feeder_location_id, went_offline_epoch, went_offline_at,
         came_online_epoch, came_online_at, duration_seconds, is_ongoing)
    SELECT
        feeder_location_id, went_offline_epoch, went_offline_at,
        came_online_epoch, came_online_at,
        came_online_epoch - went_offline_epoch,
        false
    FROM gaps
    ON CONFLICT (feeder_location_id, went_offline_epoch)
    DO UPDATE SET
        came_online_epoch = EXCLUDED.came_online_epoch,
        came_online_at    = EXCLUDED.came_online_at,
        duration_seconds  = EXCLUDED.duration_seconds,
        is_ongoing        = false,
        updated_at        = now()
    WHERE feeder_sessions.is_ongoing = true
       OR feeder_sessions.came_online_epoch IS DISTINCT FROM EXCLUDED.came_online_epoch;

    -- STEP B: close any "ongoing" session if a newer packet has since arrived,
    -- regardless of how old the session is (not limited by p_lookback).
    -- Per-session lookup (first bucket strictly after that session's own
    -- went_offline_epoch, picked via DISTINCT ON) instead of a per-feeder
    -- MIN() over the whole p_lookback window, which could pick up an
    -- earlier packet and never satisfy first_epoch > went_offline_epoch —
    -- leaving the session stuck is_ongoing = true forever even after the
    -- feeder reconnected. (UPDATE ... FROM can't use LATERAL to reference
    -- the update target, so this matches back by session id instead.)
    UPDATE iot.feeder_sessions s
    SET came_online_epoch = a.first_epoch,
        came_online_at    = a.first_epoch_date,
        duration_seconds  = a.first_epoch - s.went_offline_epoch,
        is_ongoing        = false,
        updated_at        = now()
    FROM (
        SELECT DISTINCT ON (s2.id)
            s2.id AS session_id,
            f.first_epoch,
            f.first_epoch_date
        FROM iot.feeder_sessions s2
        JOIN iot.feeder_activity_15min f
          ON f.feeder_location_id = s2.feeder_location_id
         AND f.first_epoch > s2.went_offline_epoch
        WHERE s2.is_ongoing = true
        ORDER BY s2.id, f.first_epoch ASC
    ) a
    WHERE s.id = a.session_id;

    -- STEP C: open a new "ongoing offline" session for feeders silent for >15 min right now,
    -- that don't already have an open session.
    -- iot.feeder_activity_15min is a continuous aggregate with end_offset/schedule_interval
    -- of 15 min each, so its last_epoch_date can lag the true last packet by up to ~30 min.
    -- Relying on it alone caused false positives: a feeder reporting normally would appear
    -- "silent" here, get flagged offline, then get closed a few minutes later once the
    -- aggregate caught up -- producing bogus few-minute-long "offline events" every ~15 min.
    -- The NOT EXISTS against the raw table confirms silence in real time before opening a session.
    -- It checks for any packet AFTER the aggregate's own last-known epoch (not just "in the
    -- last 15 minutes") -- the aggregate can lag by more than 15 minutes, and a fixed
    -- lookback window can miss a real packet that already proves the feeder wasn't silent.
    INSERT INTO iot.feeder_sessions
        (feeder_location_id, went_offline_epoch, went_offline_at, is_ongoing)
    SELECT
        last_seen.feeder_location_id,
        last_seen.last_epoch,
        last_seen.last_epoch_date,
        true
    FROM (
        SELECT feeder_location_id, MAX(last_epoch) AS last_epoch, MAX(last_epoch_date) AS last_epoch_date
        FROM iot.feeder_activity_15min
        WHERE feeder_location_id IS NOT NULL          -- 👈 exclude nulls
        GROUP BY feeder_location_id
    ) last_seen
    WHERE last_seen.last_epoch_date < now() - interval '15 minutes'
      AND NOT EXISTS (
          SELECT 1 FROM iot.feeder_sessions s
          WHERE s.feeder_location_id = last_seen.feeder_location_id
            AND s.is_ongoing = true
      )
      AND NOT EXISTS (
          SELECT 1 FROM iot.feeder_readings fr
          WHERE fr.feeder_location_id = last_seen.feeder_location_id
            AND fr.is_history = false
            AND fr.epoch_date > last_seen.last_epoch_date
      )
    ON CONFLICT (feeder_location_id, went_offline_epoch) DO NOTHING;

END;
$$ LANGUAGE plpgsql;


-- ============================================================
-- 4. Scheduling — handled by node-schedule (computeFeederSessionsJob)
--    in workers/cron/feeder-offline-sessions.js, wired up every
--    15 minutes in workers/cron.js.
-- ============================================================


-- ============================================================
-- 5. One-time backfill of sessions (covers the 10-day cagg backfill)
-- ============================================================
SELECT iot.compute_feeder_sessions(interval '10 days');


-- ============================================================
-- 6. One-time cleanup of bogus short sessions created by the
--    aggregate-lag bug in old STEP C (fixed above). Any closed
--    session under the 15-min offline threshold is an artifact,
--    not a real outage — run once after deploying the fixed
--    function, before re-generating the report.
-- ============================================================
DELETE FROM iot.feeder_sessions
WHERE is_ongoing = false
  AND duration_seconds < 900;


-- ============================================================
-- 7. Verification — feeders and session counts
-- ============================================================
SELECT feeder_location_id, COUNT(*) AS session_count
FROM iot.feeder_sessions
GROUP BY feeder_location_id
ORDER BY session_count DESC;