-- PUMPMON-D session-summary frames (frameType 'S').
--
-- A PUMPMON-D device posts its regular telemetry to POST /createPumpmonDReadings,
-- which lands in iot.pumpmon_d. When an engine run ends the device also sends an
-- 'S' frame carrying the closed session's totals. Those totals are point-in-time
-- summaries rather than telemetry samples, so they get their own table here, keyed
-- by location_id + epoch / epoch_date.
--
-- The 'S' frame still writes its full row to iot.pumpmon_d as before -- this table
-- is an additional, narrower write, not a replacement.
--
-- Written by workers/pumpmon-d.js via insertBulkPumpmonDSessionsToDB.
--
-- Append-only: every 'S' frame becomes a row, including device resends and history
-- replays. Readers that need one row per session should de-duplicate on
-- (location_id, session_start_time), preferring the highest epoch.


CREATE TABLE IF NOT EXISTS iot.pumpmon_d_sessions (
    id                      BIGSERIAL,

    -- identity / routing
    tenant_id               VARCHAR,
    device_id               VARCHAR,
    device_type             VARCHAR,
    frame_type              VARCHAR,
    location_id             VARCHAR,
    location_name           VARCHAR,
    farm_id                 VARCHAR,
    farm_name               VARCHAR,
    pumping_station_id      VARCHAR,
    pumping_station_name    VARCHAR,

    -- frame arrival time
    epoch                   BIGINT NOT NULL,
    epoch_date              TIMESTAMPTZ NOT NULL,
    tz_hr                   INTEGER,
    tz_min                  INTEGER,
    is_history              INTEGER DEFAULT 0,

    -- session payload (the six 'S'-frame fields)
    session_start_time      BIGINT,      -- sessionST, epoch seconds
    session_end_time        BIGINT,      -- sessionET, epoch seconds
    session_start_date      TIMESTAMPTZ, -- sessionST converted, like epoch_date is for epoch
    session_end_date        TIMESTAMPTZ, -- sessionET converted, like epoch_date is for epoch
    session_duration        BIGINT,      -- sessionDurationSec
    session_fuel_used       NUMERIC,     -- sessionFuelUsed
    session_mileage         NUMERIC,     -- sessionMileage
    last_stop_reason        VARCHAR,     -- sessionLastStopReason, e.g. 'PWR'

    created_at              TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id, epoch_date)
);

-- Incremental upgrade for a DB where this table already exists without the
-- session_start_date / session_end_date columns above. Safe to re-run.
ALTER TABLE iot.pumpmon_d_sessions ADD COLUMN IF NOT EXISTS session_start_date TIMESTAMPTZ;
ALTER TABLE iot.pumpmon_d_sessions ADD COLUMN IF NOT EXISTS session_end_date   TIMESTAMPTZ;

SELECT create_hypertable(
    'iot.pumpmon_d_sessions',
    'epoch_date',
    if_not_exists => TRUE
);

CREATE INDEX IF NOT EXISTS idx_pumpmon_d_sessions_location_epoch
    ON iot.pumpmon_d_sessions (location_id, epoch_date DESC);

CREATE INDEX IF NOT EXISTS idx_pumpmon_d_sessions_device_epoch
    ON iot.pumpmon_d_sessions (device_id, epoch_date DESC);

CREATE INDEX IF NOT EXISTS idx_pumpmon_d_sessions_tenant_epoch
    ON iot.pumpmon_d_sessions (tenant_id, epoch_date DESC);

-- Supports "the session that started at T for this pump" lookups and the
-- de-duplication described above.
CREATE INDEX IF NOT EXISTS idx_pumpmon_d_sessions_location_session_start
    ON iot.pumpmon_d_sessions (location_id, session_start_time DESC);

CREATE INDEX IF NOT EXISTS idx_pumpmon_d_sessions_location_session_start_date
    ON iot.pumpmon_d_sessions (location_id, session_start_date DESC);

