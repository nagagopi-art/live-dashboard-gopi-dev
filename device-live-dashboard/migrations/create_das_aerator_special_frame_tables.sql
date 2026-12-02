-- DAS aerator "special frames" -- the aerator side of the DAS special frames,
-- mirroring what starter special frames do for starter-driven aerators:
--
--   starter 'H' -> iot.hourly_sessions            (one row per aerator per hour)
--   starter 'S' -> iot.starter_aerator_sessions   (one row per aerator run)
--
--   DAS 'H'     -> iot.das_aerator_hourly_sessions (one row per packet: a DAS
--                                                   drives exactly one aerator)
--   DAS 'S'     -> iot.das_aerator_sessions        (one row per packet)
--
-- Written by workers/das-special-frames.js alongside the existing per-device
-- tables (iot.das_hour_runtime / iot.das_sessions), only when the DAS is linked
-- to an AeratorLocation (DASLocation -[:OPERATES]-> AeratorLocation in Neo4j).
--
-- Column convention (same as iot.das_aerator and the starter special-frame tables):
--   aerator_location_id = AeratorLocation.id
--   das_location_id     = DASLocation.id

-- ---------------------------------------------------------------------------
-- Hourly aerator run-time (DAS frameType 'H')
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS iot.das_aerator_hourly_sessions (
    id                    BIGSERIAL,

    -- aerator / DAS context
    device_id             VARCHAR NOT NULL,   -- DAS.deviceId
    aerator_location_id   VARCHAR NOT NULL,   -- AeratorLocation.id
    das_location_id       VARCHAR,            -- DASLocation.id
    farm_id               VARCHAR,
    pond_id               VARCHAR,
    fw_version            VARCHAR,
    frame_type            VARCHAR,
    epoch                 BIGINT NOT NULL,
    epoch_date            TIMESTAMPTZ NOT NULL,
    tz_hr                 INTEGER,
    tz_min                INTEGER,
    is_history            SMALLINT DEFAULT 0,

    -- hour payload
    hour_of_day           SMALLINT,
    run_time              BIGINT,             -- seconds the aerator ran in this hour
    mode                  INTEGER,
    engine_state          INTEGER,            -- 0 Off, 1 On

    created_at            TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id, epoch_date)
);

SELECT create_hypertable('iot.das_aerator_hourly_sessions', by_range('epoch_date', INTERVAL '7 days'), migrate_data := true, if_not_exists => TRUE);

CREATE INDEX IF NOT EXISTS idx_das_aerator_hourly_sessions_aerator_epoch
    ON iot.das_aerator_hourly_sessions (aerator_location_id, epoch_date DESC);

CREATE INDEX IF NOT EXISTS idx_das_aerator_hourly_sessions_farm_epoch
    ON iot.das_aerator_hourly_sessions (farm_id, epoch_date DESC);

-- ---------------------------------------------------------------------------
-- Aerator session (DAS frameType 'S') -- one completed engine run
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS iot.das_aerator_sessions (
    id                    BIGSERIAL,

    -- aerator / DAS context
    device_id             VARCHAR NOT NULL,   -- DAS.deviceId
    aerator_location_id   VARCHAR NOT NULL,   -- AeratorLocation.id
    das_location_id       VARCHAR,            -- DASLocation.id
    farm_id               VARCHAR,
    pond_id               VARCHAR,
    fw_version            VARCHAR,
    frame_type            VARCHAR,
    epoch                 BIGINT NOT NULL,
    epoch_date            TIMESTAMPTZ NOT NULL,
    tz_hr                 INTEGER,
    tz_min                INTEGER,
    is_history            SMALLINT DEFAULT 0,

    -- session payload
    mode                  INTEGER,
    fault_status          INTEGER,
    engine_status         INTEGER,
    start_epoch           BIGINT,             -- startEpoch, run began
    stop_epoch            BIGINT,             -- stopEpoch, run ended
    start_date            TIMESTAMPTZ,        -- startEpoch converted, like epoch_date is for epoch
    stop_date             TIMESTAMPTZ,        -- stopEpoch converted
    run_time              BIGINT,             -- runTime, seconds

    created_at            TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id, epoch_date)
);

SELECT create_hypertable('iot.das_aerator_sessions', by_range('epoch_date', INTERVAL '7 days'), migrate_data := true, if_not_exists => TRUE);

CREATE INDEX IF NOT EXISTS idx_das_aerator_sessions_aerator_epoch
    ON iot.das_aerator_sessions (aerator_location_id, epoch_date DESC);

CREATE INDEX IF NOT EXISTS idx_das_aerator_sessions_farm_epoch
    ON iot.das_aerator_sessions (farm_id, epoch_date DESC);
