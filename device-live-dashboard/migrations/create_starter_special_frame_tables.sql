-- Starter "special frames" posted by V2 starters to
-- POST /api/starter-v2/createStarterFrames.
--
-- One packet type per frameType, each with its own table:
--
--   frameType 'H' -> hourly aerator run-time frame
--                    -> iot.starter_hour_runtime  (one row per packet)
--                    -> iot.hourly_sessions       (one row per entry in ports[])
--   frameType 'S' -> aerator session frame (one completed run)
--                    -> iot.starter_aerator_sessions  (one row per packet)
--
-- The 'H' packet's "ports" array is kept whole as jsonb on the hour-runtime row
-- AND fanned out into iot.hourly_sessions, one row per port, so per-aerator
-- queries need no jsonb traversal. The 'S' packet is flat, so it maps 1:1.
--
-- Published to the STARTER_SPECIAL_FRAMES NATS stream by
-- pushStarterSpecialFrameToNATS and written by workers/starter-special-frames.js.
--
-- These are separate from iot.starter_v2 / iot.starter_v2_ports (the periodic
-- readings) and from iot.pumpmon_d_sessions (PUMPMON-D pump sessions).

-- ---------------------------------------------------------------------------
-- Hourly run-time frame (frameType 'H')
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS iot.starter_hour_runtime (
    id                      BIGSERIAL,

    -- starter context
    device_id               VARCHAR NOT NULL,
    starter_location_id     VARCHAR,
    farm_id                 VARCHAR,
    fw_version              VARCHAR,
    ss_id                   VARCHAR,
    frame_type              VARCHAR,
    epoch                   BIGINT NOT NULL,
    epoch_date              TIMESTAMPTZ NOT NULL,
    hour_of_day             SMALLINT,
    voltage                 NUMERIC,
    v_ryb                   JSONB,
    is_history              SMALLINT DEFAULT 0,

    -- the packet's "ports" array, stored whole:
    -- [{"aeratorLocationId": "...", "port": 2, "runTime": 120}, ...]
    ports                   JSONB,

    created_at              TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id, epoch_date)
);

SELECT create_hypertable(
    'iot.starter_hour_runtime',
    'epoch_date',
    if_not_exists => TRUE
);

CREATE INDEX IF NOT EXISTS idx_starter_hour_runtime_device_epoch
    ON iot.starter_hour_runtime (device_id, epoch_date DESC);

CREATE INDEX IF NOT EXISTS idx_starter_hour_runtime_location_epoch
    ON iot.starter_hour_runtime (starter_location_id, epoch_date DESC);

CREATE INDEX IF NOT EXISTS idx_starter_hour_runtime_farm_epoch
    ON iot.starter_hour_runtime (farm_id, epoch_date DESC);

-- Supports containment lookups into the ports array, e.g.
--   WHERE ports @> '[{"aeratorLocationId": "..."}]'
CREATE INDEX IF NOT EXISTS idx_starter_hour_runtime_ports
    ON iot.starter_hour_runtime USING GIN (ports);

-- ---------------------------------------------------------------------------
-- Hourly run-time, fanned out one row per port
-- ---------------------------------------------------------------------------
-- Same 'H' packet as above, but with the ports array expanded: one row per entry.
-- The hour's context (epoch, hour_of_day, voltage ...) is denormalised onto every
-- row so per-aerator queries need neither a join nor jsonb traversal.
CREATE TABLE IF NOT EXISTS iot.hourly_sessions (
    id                      BIGSERIAL,

    -- starter context, denormalised onto every port row
    device_id               VARCHAR NOT NULL,
    starter_location_id     VARCHAR,
    farm_id                 VARCHAR,
    fw_version              VARCHAR,
    ss_id                   VARCHAR,
    frame_type              VARCHAR,
    epoch                   BIGINT NOT NULL,
    epoch_date              TIMESTAMPTZ NOT NULL,
    hour_of_day             SMALLINT,
    voltage                 NUMERIC,
    is_history              SMALLINT DEFAULT 0,

    -- port payload (one entry of the packet's "ports" array)
    port                    INTEGER,
    aerator_location_id     VARCHAR,
    run_time                BIGINT,      -- seconds run in this hour

    created_at              TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id, epoch_date)
);

SELECT create_hypertable(
    'iot.hourly_sessions',
    'epoch_date',
    if_not_exists => TRUE
);

CREATE INDEX IF NOT EXISTS idx_hourly_sessions_aerator_epoch
    ON iot.hourly_sessions (aerator_location_id, epoch_date DESC);

CREATE INDEX IF NOT EXISTS idx_hourly_sessions_location_epoch
    ON iot.hourly_sessions (starter_location_id, epoch_date DESC);

CREATE INDEX IF NOT EXISTS idx_hourly_sessions_device_epoch
    ON iot.hourly_sessions (device_id, epoch_date DESC);

CREATE INDEX IF NOT EXISTS idx_hourly_sessions_farm_epoch
    ON iot.hourly_sessions (farm_id, epoch_date DESC);

-- ---------------------------------------------------------------------------
-- Aerator session frame (frameType 'S')
-- ---------------------------------------------------------------------------
-- One completed aerator run per packet: start, stop and duration for a single
-- port. Flat payload, so one packet becomes exactly one row.
CREATE TABLE IF NOT EXISTS iot.starter_aerator_sessions (
    id                      BIGSERIAL,

    -- starter context
    device_id               VARCHAR NOT NULL,
    starter_location_id     VARCHAR,
    farm_id                 VARCHAR,
    fw_version              VARCHAR,
    ss_id                   VARCHAR,
    frame_type              VARCHAR,
    epoch                   BIGINT NOT NULL,
    epoch_date              TIMESTAMPTZ NOT NULL,
    voltage                 NUMERIC,
    is_history              SMALLINT DEFAULT 0,

    -- session payload
    sframe_reason           INTEGER,     -- sframeReason: why the frame was sent
    port                    INTEGER,
    aerator_location_id     VARCHAR,
    mode                    INTEGER,
    port_operated           INTEGER,
    start_epoch             BIGINT,      -- startEpoch, run began
    stop_epoch              BIGINT,      -- stopEpoch, run ended
    start_date              TIMESTAMPTZ, -- startEpoch converted, like epoch_date is for epoch
    stop_date               TIMESTAMPTZ, -- stopEpoch converted, like epoch_date is for epoch
    run_time                BIGINT,      -- runTime, seconds

    created_at              TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id, epoch_date)
);

-- Incremental upgrade for a DB where this table already exists without the
-- start_date / stop_date columns above. Safe to re-run.
ALTER TABLE iot.starter_aerator_sessions ADD COLUMN IF NOT EXISTS start_date TIMESTAMPTZ;
ALTER TABLE iot.starter_aerator_sessions ADD COLUMN IF NOT EXISTS stop_date  TIMESTAMPTZ;

SELECT create_hypertable(
    'iot.starter_aerator_sessions',
    'epoch_date',
    if_not_exists => TRUE
);

CREATE INDEX IF NOT EXISTS idx_starter_aerator_sessions_aerator_epoch
    ON iot.starter_aerator_sessions (aerator_location_id, epoch_date DESC);

CREATE INDEX IF NOT EXISTS idx_starter_aerator_sessions_device_epoch
    ON iot.starter_aerator_sessions (device_id, epoch_date DESC);

CREATE INDEX IF NOT EXISTS idx_starter_aerator_sessions_farm_epoch
    ON iot.starter_aerator_sessions (farm_id, epoch_date DESC);

-- Supports "the run that started at T on this aerator" lookups and
-- de-duplication of device resends / history replays.
CREATE INDEX IF NOT EXISTS idx_starter_aerator_sessions_aerator_start
    ON iot.starter_aerator_sessions (aerator_location_id, start_epoch DESC);

CREATE INDEX IF NOT EXISTS idx_starter_aerator_sessions_aerator_start_date
    ON iot.starter_aerator_sessions (aerator_location_id, start_date DESC);
