-- ############################################################
-- HOW TO RUN THIS FILE
--
-- Run each statement INDIVIDUALLY with autocommit ON. Do NOT use
-- "Execute Script" / "Run All" and do not wrap any of it in BEGIN..COMMIT.
--   * DBeaver / DataGrip: put the cursor in a statement, Ctrl+Enter.
--   * psql: run it interactively, one statement at a time.
--
-- Sections 1-2 create objects (run once per environment). Section 3 is the
-- one-off backfill; section 4 is verification.
--
-- Requires iot.aerator (the raw starter packets) only. Unlike
-- aerator-offline-sessions-view.sql this file needs NO continuous aggregate and
-- NO hypertable, so it works on any server regardless of Timescale setup.
-- ############################################################


-- ============================================================
-- 1. Table -- one row per ON session, per aerator, per local day
--
-- "ON" is onOffStates[i] = 1 in the starter packet, stored as
-- iot.aerator.state. Faults are deliberately NOT part of that test: a session
-- tracks the switch only. Faulted seconds are recorded alongside so a consumer
-- can still exclude them to match iot.aerator_hourly_aggregations, which does
-- exclude faulted time.
--
-- date is the LOCAL day (farm timezone from Neo4j Farm.timezone, passed in by
-- the cron), so a session is attributed to the day the farmer saw it. Sessions
-- crossing local midnight are split into two rows -- one per day -- so daily
-- rollups never double count.
-- ============================================================
CREATE TABLE iot.aerator_sessions_bucket (
    id                  bigserial PRIMARY KEY,
    location_id         varchar     NOT NULL,
    pond_id             varchar,
    farm_id             varchar,
    device_id           varchar,
    date                date        NOT NULL,        -- local day, farm timezone
    timezone            varchar     NOT NULL,        -- tz used to derive `date`
    started_at          timestamptz NOT NULL,
    ended_at            timestamptz,                 -- NULL while still running
    started_epoch       int8        NOT NULL,
    ended_epoch         int8,
    duration_seconds    int8,
    is_ongoing          boolean     NOT NULL DEFAULT true,
    hp                  numeric     DEFAULT 0,
    -- Seconds within this session whose packets also carried a fault. Lets a
    -- consumer subtract faulted time without re-reading iot.aerator.
    fault_seconds       int8        DEFAULT 0,
    -- true when this row is one part of a session that crossed local midnight.
    is_split            boolean     NOT NULL DEFAULT false,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX aerator_sessions_bucket_uidx
    ON iot.aerator_sessions_bucket (location_id, started_epoch, date, timezone);

-- Per-pond / per-day reads (the day sheet and daily rollups).
CREATE INDEX aerator_sessions_bucket_pond_date_idx
    ON iot.aerator_sessions_bucket (pond_id, date);

CREATE INDEX aerator_sessions_bucket_farm_date_idx
    ON iot.aerator_sessions_bucket (farm_id, date);

CREATE INDEX aerator_sessions_bucket_location_date_idx
    ON iot.aerator_sessions_bucket (location_id, date);

-- "Which aerators are running right now".
CREATE INDEX aerator_sessions_bucket_ongoing_idx
    ON iot.aerator_sessions_bucket (farm_id, pond_id) WHERE is_ongoing = true;


-- ============================================================
-- 2. Processing function
--
-- p_date     : the local day to (re)compute. Recomputing is safe -- rows are
--              upserted on (location_id, started_epoch, date, timezone).
-- p_timezone : farm-local timezone, used for the `date` column and midnight
--              splitting. The cron passes Farm.timezone from Neo4j.
-- p_farm_ids : the farms that actually live in p_timezone. Without it every
--              cron iteration clips EVERY farm's aerators to a foreign local-day
--              window, so a pond accumulates segments belonging to days it never
--              had. Pass NULL to process every farm (single-timezone
--              deployments and manual backfills).
-- p_stale_seconds : how fresh the last packet must be for an unfinished session
--              to count as still running. Matches the 15 min offline threshold
--              used by iot.aerator_sessions.
--
-- Session rule (chosen deliberately):
--   start = first packet with state = true
--   end   = the FIRST packet with state = false (that packet's own timestamp)
--   A packet gap of >= 1 hour also closes the session: the device was offline
--   and we will not assume it kept running across the outage.
--
-- A session with no OFF packet is only "ongoing" when the aerator is still
-- reporting ON *now* (last packet within p_stale_seconds) AND the day being
-- computed is the one still in progress. Otherwise the run is closed at its
-- last ON packet: a day that is already over cannot still be running, and a
-- device that fell silent mid-run did not run on to midnight.
--
-- NOTE when upgrading an existing database: this function gained parameters, so
-- CREATE OR REPLACE below ADDS AN OVERLOAD rather than replacing the earlier
-- 2-argument version, and any surviving 2-arg call would silently run the old
-- body. Drop the stale signature once:
--     DROP FUNCTION IF EXISTS iot.compute_aerator_sessions_bucket(date, varchar);
-- The unique index must also be rebuilt to include (date, timezone) -- see
-- section 1 -- or this function's ON CONFLICT target will not exist.
-- ============================================================
CREATE OR REPLACE FUNCTION iot.compute_aerator_sessions_bucket(
    p_date           date,
    p_timezone       varchar DEFAULT 'UTC',
    p_farm_ids       varchar[] DEFAULT NULL,
    p_stale_seconds  int DEFAULT 900
)
RETURNS int AS $$
DECLARE
    v_rows int;
BEGIN
    -- Scan a day either side so a session starting before local midnight, or
    -- ending after it, is seen whole before being clipped.
    WITH bounds AS (
        SELECT (p_date::timestamp AT TIME ZONE p_timezone)       AS day_start,
               ((p_date + 1)::timestamp AT TIME ZONE p_timezone) AS day_end,
               ((p_date - 1)::timestamp AT TIME ZONE p_timezone) AS scan_start,
               ((p_date + 2)::timestamp AT TIME ZONE p_timezone) AS scan_end
    ),
    samples AS (
        SELECT
            a.location_id,
            a.pond_id,
            a.farm_id,
            a.device_id,
            a.epoch,
            a.epoch_date,
            a.state,
            COALESCE(a.hp1, a.hp, 0) AS hp,
            (COALESCE(a.vtg_fault, 0) > 0 OR COALESCE(a.current_fault, 0) > 0) AS has_fault,
            LAG(a.epoch)      OVER w AS prev_epoch,
            LAG(a.epoch_date) OVER w AS prev_epoch_date,
            LAG(a.state)      OVER w AS prev_state
        FROM iot.aerator a, bounds b
        WHERE a.epoch_date >= b.scan_start
          AND a.epoch_date <  b.scan_end
          AND a.location_id <> ''
          AND a.pond_id <> ''
          -- Only the farms that live in p_timezone; see the note above.
          AND (p_farm_ids IS NULL OR a.farm_id = ANY (p_farm_ids))
        WINDOW w AS (PARTITION BY a.location_id ORDER BY a.epoch_date)
    ),
    -- A new session begins where state flips OFF->ON, at the first sample, or
    -- where the previous packet is >= 1 h old (an offline gap breaks the run).
    marked AS (
        SELECT *,
            CASE
                WHEN state = true
                 AND (prev_state IS DISTINCT FROM true
                      OR prev_epoch_date IS NULL
                      OR EXTRACT(epoch FROM (epoch_date - prev_epoch_date)) >= 3600)
                THEN 1 ELSE 0
            END AS new_session
        FROM samples
    ),
    grouped AS (
        SELECT *,
               SUM(new_session) OVER (PARTITION BY location_id ORDER BY epoch_date) AS session_no
        FROM marked
    ),
    -- One row per ON session. ended_at is the first OFF packet inside the group;
    -- NULL means no OFF packet was seen, which `resolved` below turns into
    -- either a genuinely running session or one closed at its last ON packet.
    sessions AS (
        SELECT
            g.location_id,
            MAX(g.pond_id)   FILTER (WHERE g.state)      AS pond_id,
            MAX(g.farm_id)   FILTER (WHERE g.state)      AS farm_id,
            MAX(g.device_id) FILTER (WHERE g.state)      AS device_id,
            MAX(g.hp)        FILTER (WHERE g.state)      AS hp,
            MIN(g.epoch_date) FILTER (WHERE g.state)     AS started_at,
            MIN(g.epoch)      FILTER (WHERE g.state)     AS started_epoch,
            MIN(g.epoch_date) FILTER (WHERE NOT g.state) AS ended_at,
            MIN(g.epoch)      FILTER (WHERE NOT g.state) AS ended_epoch,
            MAX(g.epoch_date) FILTER (WHERE g.state)     AS last_on_at,
            COUNT(*) FILTER (WHERE g.state AND g.has_fault) AS fault_samples,
            COUNT(*) FILTER (WHERE g.state)                 AS on_samples
        FROM grouped g
        WHERE g.session_no > 0
        GROUP BY g.location_id, g.session_no
        HAVING COUNT(*) FILTER (WHERE g.state) > 0
    ),
    -- Decide what an OFF-less session means BEFORE clipping.
    --   still_running : no OFF packet and the last ON packet is fresh, so the
    --                   aerator really is running now -> open-ended bar.
    --   otherwise     : close it at last_on_at. The device stopped reporting or
    --                   the scan window ended; assuming it ran on to midnight is
    --                   what produced the 24 h phantom segments.
    resolved AS (
        SELECT
            s.*,
            (s.ended_at IS NULL
             AND s.last_on_at > (now() - make_interval(secs => p_stale_seconds))) AS still_running,
            COALESCE(s.ended_at, s.last_on_at) AS closed_end
        FROM sessions s
    ),
    -- Clip each session to the requested local day and keep only the overlap.
    -- A session spanning midnight produces one row here and another when the
    -- neighbouring day is computed.
    clipped AS (
        SELECT
            r.*,
            b.day_start,
            b.day_end,
            CASE WHEN r.still_running THEN b.day_end ELSE r.closed_end END AS session_end,
            GREATEST(r.started_at, b.day_start)                            AS clip_start,
            LEAST(CASE WHEN r.still_running THEN b.day_end ELSE r.closed_end END,
                  b.day_end)                                               AS clip_end,
            -- Open-ended only on the day that is actually still in progress.
            (r.still_running AND b.day_end > now())                        AS is_ongoing,
            (r.started_at < b.day_start
             OR (CASE WHEN r.still_running THEN b.day_end ELSE r.closed_end END) > b.day_end)
                                                                           AS is_split
        FROM resolved r, bounds b
        WHERE r.started_at < b.day_end
          AND (CASE WHEN r.still_running THEN b.day_end ELSE r.closed_end END) > b.day_start
    )
    INSERT INTO iot.aerator_sessions_bucket
        (location_id, pond_id, farm_id, device_id, date, timezone,
         started_at, ended_at, started_epoch, ended_epoch,
         duration_seconds, is_ongoing, hp, fault_seconds, is_split)
    SELECT
        c.location_id,
        c.pond_id,
        c.farm_id,
        c.device_id,
        p_date,
        p_timezone,
        c.clip_start,
        -- Open-ended (NULL) only while genuinely running. Every closed session
        -- gets a real timestamp, so the timeline never draws an endless bar on a
        -- day that has already finished.
        CASE WHEN c.is_ongoing THEN NULL ELSE c.clip_end END,
        -- epochs mirror the clipped timestamps so the unique index stays stable
        EXTRACT(epoch FROM c.clip_start)::int8,
        CASE WHEN c.is_ongoing THEN NULL
             ELSE EXTRACT(epoch FROM c.clip_end)::int8 END,
        ROUND(EXTRACT(epoch FROM (c.clip_end - c.clip_start)))::int8,
        c.is_ongoing,
        COALESCE(c.hp, 0),
        -- Faulted seconds apportioned by the share of ON samples carrying a
        -- fault. Sample-rate based, so an estimate rather than an exact interval.
        CASE WHEN c.on_samples > 0
             THEN ROUND(EXTRACT(epoch FROM (c.clip_end - c.clip_start))
                        * c.fault_samples::numeric / c.on_samples)::int8
             ELSE 0 END,
        c.is_split
    FROM clipped c
    -- A zero-length overlap is not a run (e.g. a session whose last ON packet
    -- lands exactly on local midnight).
    WHERE c.clip_end > c.clip_start
    -- Keyed on (date, timezone) too, so a pass only ever updates its OWN rows
    -- rather than restamping another timezone's.
    ON CONFLICT (location_id, started_epoch, date, timezone)
    DO UPDATE SET
        pond_id          = EXCLUDED.pond_id,
        farm_id          = EXCLUDED.farm_id,
        device_id        = EXCLUDED.device_id,
        ended_at         = EXCLUDED.ended_at,
        ended_epoch      = EXCLUDED.ended_epoch,
        duration_seconds = EXCLUDED.duration_seconds,
        is_ongoing       = EXCLUDED.is_ongoing,
        hp               = EXCLUDED.hp,
        fault_seconds    = EXCLUDED.fault_seconds,
        is_split         = EXCLUDED.is_split,
        updated_at       = now();

    GET DIAGNOSTICS v_rows = ROW_COUNT;
    RETURN v_rows;
END;
$$ LANGUAGE plpgsql;


-- ============================================================
-- 3. Repair + backfill. Run per timezone, per day, with that timezone's farms.
--    Replace the timezone and the farm-id array with the farm being backfilled.
-- ============================================================

-- 3a. ONE-OFF REPAIR (run once, before the backfill below).
--
-- Rows written before the unique index gained (date, timezone) are unreliable:
-- each timezone pass collided with the previous pass's row and the ON CONFLICT
-- DO UPDATE restamped its date/timezone, so a pond/day read returned other
-- timezones' segments -- typically a bogus local-midnight start and
-- duration_seconds = 86400. A restamped row cannot be told from a good one, so
-- delete and recompute; the table is a derived cache of iot.aerator, so nothing
-- is lost.
--
-- Scope it to the days you will recompute below (iot.aerator retention bounds
-- how far back a recompute can reach).
DELETE FROM iot.aerator_sessions_bucket
WHERE date >= CURRENT_DATE - 30;

-- 3b. Backfill, per timezone. Pass the farms that live in that timezone --
--     omitting them re-creates exactly the duplication 3a just cleaned up.
-- Single day:
SELECT iot.compute_aerator_sessions_bucket(
           CURRENT_DATE - 1,
           'Asia/Kolkata',
           ARRAY['90I-Yq6okgfKR71ibixpC']::varchar[]
       );

-- Last 10 days:
SELECT d::date AS day,
       iot.compute_aerator_sessions_bucket(
           d::date,
           'Asia/Kolkata',
           ARRAY['90I-Yq6okgfKR71ibixpC']::varchar[]
       ) AS rows_written
FROM generate_series(CURRENT_DATE - 10, CURRENT_DATE, interval '1 day') d;

-- The cron does this for every timezone automatically (it reads the farm list
-- from Neo4j), so in practice the repair above plus one cron run is enough:
--   node -e "import('./workers/cron/aerator-sessions-bucket.js').then(m => m.computeAeratorSessionsBucketJob({ daysBack: 30 }))"


-- ============================================================
-- 4. Verification
-- ============================================================
-- Sessions per pond for a day, with total run time.
SELECT pond_id, location_id,
       COUNT(*)                                AS sessions,
       SUM(duration_seconds)                   AS run_seconds,
       ROUND(SUM(duration_seconds)/3600.0, 2)  AS run_hours,
       SUM(fault_seconds)                      AS fault_seconds,
       COUNT(*) FILTER (WHERE is_ongoing)      AS ongoing
FROM iot.aerator_sessions_bucket
WHERE date = CURRENT_DATE - 1
GROUP BY pond_id, location_id
ORDER BY pond_id, location_id;

-- No session may exceed 24 h once clipped to a local day. Must be 0.
SELECT COUNT(*) AS sessions_over_24h
FROM iot.aerator_sessions_bucket
WHERE duration_seconds > 86400;

-- Sessions must never overlap for the same aerator: next_start should always be
-- >= ended_at on the row above.
SELECT location_id, started_at, ended_at,
       LEAD(started_at) OVER (PARTITION BY location_id ORDER BY started_at) AS next_start
FROM iot.aerator_sessions_bucket
WHERE date = CURRENT_DATE - 1
ORDER BY location_id, started_at;

-- Cross-check against the existing hourly aggregation. These will NOT match
-- exactly: hourly EXCLUDES faulted time, this table does not. Subtract
-- fault_seconds to compare like with like.
SELECT b.pond_id,
       ROUND(SUM(b.duration_seconds)/3600.0, 2)                   AS bucket_hours,
       ROUND(SUM(b.duration_seconds - b.fault_seconds)/3600.0, 2) AS bucket_hours_ex_fault,
       (SELECT ROUND(SUM(h.uptime)/3600.0, 2)
          FROM iot.aerator_hourly_aggregations h
         WHERE h.pond_id = b.pond_id AND h.date = b.date)         AS hourly_agg_hours
FROM iot.aerator_sessions_bucket b
WHERE b.date = CURRENT_DATE - 1
GROUP BY b.pond_id, b.date
ORDER BY b.pond_id;
