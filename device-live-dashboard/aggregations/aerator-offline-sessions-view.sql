-- ############################################################
-- HOW TO RUN THIS FILE
--
-- Run each statement INDIVIDUALLY with autocommit ON. Do NOT use
-- "Execute Script" / "Run All" and do not wrap any of it in BEGIN..COMMIT.
--   * DBeaver / DataGrip: put the cursor in a statement, Ctrl+Enter.
--   * psql: run it interactively, one statement at a time.
--
-- Sending the file as one batch fails with:
--   ERROR [25001]: refresh_continuous_aggregate() cannot be executed within a pipeline
-- CALL refresh_continuous_aggregate() manages its own transactions internally,
-- so it cannot run inside a transaction block or a pipelined statement batch.
-- CREATE MATERIALIZED VIEW ... WITH (timescaledb.continuous) and
-- add_continuous_aggregate_policy() have the same restriction.
--
-- Sections 1-3 create objects (run once per environment). Sections 5-7 are
-- one-off maintenance/verification queries.
--
-- Section 6 is a table-wide DELETE. It is safe immediately after the section 5
-- backfill (it can only remove that backfill's lag artifacts), but do NOT
-- re-run it once real session history has accumulated -- a genuine sub-15-min
-- closed session would be deleted too.
-- ############################################################

-- 1a.
CREATE MATERIALIZED VIEW iot.aerator_activity_15min
WITH (timescaledb.continuous) AS
SELECT
    location_id,
    time_bucket('15 minutes', epoch_date) AS bucket,
    MAX(epoch)       AS last_epoch,
    MAX(epoch_date)  AS last_epoch_date,
    MIN(epoch)       AS first_epoch,
    MIN(epoch_date)  AS first_epoch_date,
    COUNT(*)         AS packet_count
FROM iot.aerator
GROUP BY location_id, time_bucket('15 minutes', epoch_date)
WITH NO DATA;

-- 1b.
CREATE INDEX ON iot.aerator_activity_15min (location_id, bucket DESC);

-- 1c.
SELECT add_continuous_aggregate_policy('iot.aerator_activity_15min',
    start_offset      => INTERVAL '1 day',
    end_offset        => INTERVAL '15 minutes',
    schedule_interval  => INTERVAL '15 minutes'
);

-- 1d. Backfill the last 10 days. MUST be its own execution with autocommit ON --
-- this is the statement that raises 25001 "cannot be executed within a pipeline"
-- if the file is run as a batch or inside a transaction. On a large iot.aerator
-- this can take a while; that is expected.
CALL refresh_continuous_aggregate('iot.aerator_activity_15min', now() - interval '10 days', now());


-- ============================================================
-- 2. aerator_sessions table
--    pond_id / farm_id are denormalised in so the dashboard can count
--    offline ponds ("offline starters") without a Neo4j round-trip.
-- ============================================================
CREATE TABLE iot.aerator_sessions (
    id                  bigserial PRIMARY KEY,
    location_id         varchar NOT NULL,
    pond_id             varchar,
    farm_id             varchar,
    went_offline_epoch  int8 NOT NULL,
    went_offline_at     timestamptz NOT NULL,
    came_online_epoch   int8,
    came_online_at      timestamptz,
    duration_seconds    int8,
    is_ongoing          boolean NOT NULL DEFAULT true,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX aerator_sessions_location_offline_uidx
    ON iot.aerator_sessions (location_id, went_offline_epoch);

CREATE INDEX aerator_sessions_ongoing_idx
    ON iot.aerator_sessions (location_id) WHERE is_ongoing = true;

CREATE INDEX aerator_sessions_location_time_idx
    ON iot.aerator_sessions (location_id, went_offline_at DESC);

-- Supports the dashboard's per-farm offline count (WHERE farm_id = $1 AND is_ongoing = true).
CREATE INDEX aerator_sessions_farm_ongoing_idx
    ON iot.aerator_sessions (farm_id, pond_id) WHERE is_ongoing = true;


-- ============================================================
-- 3. Processing function — Steps A, B, C
-- ============================================================
CREATE OR REPLACE FUNCTION iot.compute_aerator_sessions(p_lookback interval DEFAULT '1 day')
RETURNS void AS $$
BEGIN
    -- STEP A: detect gaps between consecutive buckets -> new offline->online sessions
    WITH ordered AS (
        SELECT
            location_id,
            first_epoch,
            first_epoch_date,
            last_epoch,
            last_epoch_date,
            LAG(last_epoch)      OVER (PARTITION BY location_id ORDER BY last_epoch) AS prev_epoch,
            LAG(last_epoch_date) OVER (PARTITION BY location_id ORDER BY last_epoch) AS prev_epoch_date
        FROM iot.aerator_activity_15min
        WHERE last_epoch_date >= now() - p_lookback
          AND location_id IS NOT NULL
    ),
    gaps AS (
        SELECT
            location_id,
            prev_epoch       AS went_offline_epoch,
            prev_epoch_date  AS went_offline_at,
            first_epoch      AS came_online_epoch,
            first_epoch_date AS came_online_at
        FROM ordered
        WHERE prev_epoch IS NOT NULL
          AND (first_epoch - prev_epoch) > 900
    )
    INSERT INTO iot.aerator_sessions
        (location_id, pond_id, farm_id, went_offline_epoch, went_offline_at,
         came_online_epoch, came_online_at, duration_seconds, is_ongoing)
    SELECT
        g.location_id, lr.pond_id, lr.farm_id,
        g.went_offline_epoch, g.went_offline_at,
        g.came_online_epoch, g.came_online_at,
        g.came_online_epoch - g.went_offline_epoch,
        false
    FROM gaps g
    LEFT JOIN iot.aerator_lr lr ON lr.location_id = g.location_id
    ON CONFLICT (location_id, went_offline_epoch)
    DO UPDATE SET
        came_online_epoch = EXCLUDED.came_online_epoch,
        came_online_at    = EXCLUDED.came_online_at,
        duration_seconds  = EXCLUDED.duration_seconds,
        is_ongoing        = false,
        updated_at        = now()
    WHERE aerator_sessions.is_ongoing = true
       OR aerator_sessions.came_online_epoch IS DISTINCT FROM EXCLUDED.came_online_epoch;

    -- STEP B: close any "ongoing" session if a newer packet has since arrived,
    -- regardless of how old the session is (not limited by p_lookback).
    -- Per-session lookup (first bucket strictly after that session's own
    -- went_offline_epoch, picked via DISTINCT ON) instead of a per-aerator
    -- MIN() over the whole p_lookback window, which could pick up an
    -- earlier packet and never satisfy first_epoch > went_offline_epoch —
    -- leaving the session stuck is_ongoing = true forever even after the
    -- aerator reconnected. (UPDATE ... FROM can't use LATERAL to reference
    -- the update target, so this matches back by session id instead.)
    UPDATE iot.aerator_sessions s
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
        FROM iot.aerator_sessions s2
        JOIN iot.aerator_activity_15min f
          ON f.location_id = s2.location_id
         AND f.first_epoch > s2.went_offline_epoch
        WHERE s2.is_ongoing = true
        ORDER BY s2.id, f.first_epoch ASC
    ) a
    WHERE s.id = a.session_id;

    -- STEP C: open a new "ongoing offline" session for aerators silent for >15 min right now,
    -- that don't already have an open session.
    -- iot.aerator_activity_15min is a continuous aggregate with end_offset/schedule_interval
    -- of 15 min each, so its last_epoch_date can lag the true last packet by up to ~30 min.
    -- Relying on it alone caused false positives in the feeder equivalent: a device reporting
    -- normally would appear "silent" here, get flagged offline, then get closed a few minutes
    -- later once the aggregate caught up -- producing bogus few-minute-long "offline events"
    -- every ~15 min.
    -- The NOT EXISTS against the raw table confirms silence in real time before opening a session.
    -- It checks for any packet AFTER the aggregate's own last-known epoch (not just "in the
    -- last 15 minutes") -- the aggregate can lag by more than 15 minutes, and a fixed
    -- lookback window can miss a real packet that already proves the aerator wasn't silent.
    INSERT INTO iot.aerator_sessions
        (location_id, pond_id, farm_id, went_offline_epoch, went_offline_at, is_ongoing)
    SELECT
        last_seen.location_id,
        lr.pond_id,
        lr.farm_id,
        last_seen.last_epoch,
        last_seen.last_epoch_date,
        true
    FROM (
        SELECT location_id, MAX(last_epoch) AS last_epoch, MAX(last_epoch_date) AS last_epoch_date
        FROM iot.aerator_activity_15min
        WHERE location_id IS NOT NULL
        GROUP BY location_id
    ) last_seen
    LEFT JOIN iot.aerator_lr lr ON lr.location_id = last_seen.location_id
    WHERE last_seen.last_epoch_date < now() - interval '15 minutes'
      AND NOT EXISTS (
          SELECT 1 FROM iot.aerator_sessions s
          WHERE s.location_id = last_seen.location_id
            AND s.is_ongoing = true
      )
      AND NOT EXISTS (
          SELECT 1 FROM iot.aerator ar
          WHERE ar.location_id = last_seen.location_id
            AND ar.epoch_date > last_seen.last_epoch_date
      )
    ON CONFLICT (location_id, went_offline_epoch) DO NOTHING;

END;
$$ LANGUAGE plpgsql;


-- ============================================================
-- 4. Scheduling — handled by node-schedule (computeAeratorSessionsJob)
--    in workers/cron/aerator-offline-sessions.js, wired up every
--    15 minutes in workers/cron.js alongside computeFeederSessionsJob.
-- ============================================================


-- ============================================================
-- 5. One-time backfill of sessions (covers the 10-day cagg backfill)
-- ============================================================
SELECT iot.compute_aerator_sessions(interval '10 days');


-- ============================================================
-- 6. One-time cleanup of bogus short sessions. Any closed session
--    under the 15-min offline threshold is an artifact of aggregate
--    lag, not a real outage. Should be a no-op with the STEP C guard
--    above in place — run it once after the backfill, and use it as
--    the regression check described in 7.
-- ============================================================
DELETE FROM iot.aerator_sessions
WHERE is_ongoing = false
  AND duration_seconds < 900;

-- ============================================================
-- 7. Verification
-- ============================================================
-- Aggregate populated?
SELECT location_id, COUNT(*) AS bucket_count
FROM iot.aerator_activity_15min
GROUP BY location_id
ORDER BY bucket_count DESC
LIMIT 10;

-- Sessions per aerator, and how many are currently offline.
SELECT location_id, pond_id, COUNT(*) AS session_count,
       COUNT(*) FILTER (WHERE is_ongoing) AS ongoing_count
FROM iot.aerator_sessions
GROUP BY location_id, pond_id
ORDER BY session_count DESC;

-- Regression check: must stay 0 after running compute_aerator_sessions twice
-- a few minutes apart. Anything here means STEP C's raw-table guard regressed.
SELECT COUNT(*) AS bogus_short_sessions
FROM iot.aerator_sessions
WHERE is_ongoing = false
  AND duration_seconds < 900;

-- "Offline starters": ponds where EVERY installed aerator is currently offline.
-- The API does this comparison in JS against the Neo4j aerator tree
-- (getOngoingAeratorOfflineCountsByFarmIdFromDB); this query is the SQL-only
-- equivalent using iot.aerator_lr as the installed-aerator source.
SELECT o.pond_id, o.offline_count, i.installed_count
FROM (
    SELECT pond_id, COUNT(DISTINCT location_id) AS offline_count
    FROM iot.aerator_sessions
    WHERE is_ongoing = true AND pond_id IS NOT NULL
    GROUP BY pond_id
) o
JOIN (
    SELECT pond_id, COUNT(DISTINCT location_id) AS installed_count
    FROM iot.aerator_lr
    WHERE pond_id IS NOT NULL
    GROUP BY pond_id
) i ON i.pond_id = o.pond_id
WHERE o.offline_count >= i.installed_count
ORDER BY o.pond_id;
