-- DAS "special frames" posted by DAS devices to
-- POST /api/das/createDASSpecialFrames.
--
-- One packet type per frameType, each with its own table (DAS is a single-engine
-- device, so unlike starter's per-port ports[] fan-out, both frame types map
-- 1:1 onto a row):
--
--   frameType 'H' -> hourly engine run-time frame -> iot.das_hour_runtime
--   frameType 'S' -> one completed engine-run session -> iot.das_sessions
--
-- Published to the DAS_SPECIAL_FRAMES NATS stream by pushDASSpecialFrameToNATS
-- and written by workers/das-special-frames.js.
--
-- Separate from iot.das (the periodic readings) and from iot.pumpmon_d_sessions
-- (PUMPMON-D pump sessions).

-- ---------------------------------------------------------------------------
-- Hourly run-time frame (frameType 'H')
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS iot.das_hour_runtime (
    id                    BIGSERIAL,

    -- DAS context
    device_id             VARCHAR NOT NULL,
    location_id           VARCHAR,
    farm_id               VARCHAR,
    pond_id               VARCHAR,
    fw_version            VARCHAR,
    ssid                  VARCHAR,
    bssid                 VARCHAR,
    rssi                  INTEGER,
    frame_type            VARCHAR,
    epoch                 BIGINT NOT NULL,
    epoch_date            TIMESTAMPTZ NOT NULL,
    tz_hr                 INTEGER,
    tz_min                INTEGER,
    is_history            SMALLINT DEFAULT 0,

    -- hour payload
    hour_of_day           SMALLINT,
    section_start_epoch   BIGINT,
    run_time              BIGINT,     -- seconds run in this hour
    mode                  INTEGER,
    engine_state          INTEGER,

    created_at            TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id, epoch_date)
);

SELECT create_hypertable('iot.das_hour_runtime', by_range('epoch_date', INTERVAL '7 days'), migrate_data := true);

CREATE INDEX IF NOT EXISTS idx_das_hour_runtime_location_epoch
    ON iot.das_hour_runtime (location_id, epoch_date DESC);

-- ---------------------------------------------------------------------------
-- Engine-run session frame (frameType 'S')
-- ---------------------------------------------------------------------------
-- One completed engine run per packet: start, stop and duration. Flat payload,
-- so one packet becomes exactly one row.
CREATE TABLE IF NOT EXISTS iot.das_sessions (
    id                    BIGSERIAL,

    -- DAS context
    device_id             VARCHAR NOT NULL,
    location_id           VARCHAR,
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
    start_epoch           BIGINT,      -- startEpoch, run began
    stop_epoch            BIGINT,      -- stopEpoch, run ended
    start_date            TIMESTAMPTZ, -- startEpoch converted, like epoch_date is for epoch
    stop_date             TIMESTAMPTZ, -- stopEpoch converted, like epoch_date is for epoch
    run_time              BIGINT,      -- runTime, seconds

    created_at            TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id, epoch_date)
);

SELECT create_hypertable('iot.das_sessions', by_range('epoch_date', INTERVAL '7 days'), migrate_data := true);

CREATE INDEX IF NOT EXISTS idx_das_sessions_location_start
    ON iot.das_sessions (location_id, start_epoch DESC);
