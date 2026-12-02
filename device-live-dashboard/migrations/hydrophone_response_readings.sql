-- Hydrophone response readings hypertable.
-- Structurally mirrors iot.hydrophone_readings (see migrations/1_create-table.sql /
-- DML.sql) but drops the surrogate `id` column: the id workers/hydrophone.js
-- builds is `${deviceId}-${algo}-${key}-${readingTs}` (deviceid, algo,
-- frequency, timestamp), so those four columns become the unique constraint
-- instead, doubling as the ON CONFLICT target for idempotent bulk inserts.
CREATE TABLE IF NOT EXISTS iot.hydrophone_response_readings (
    deviceid    varchar                  NOT NULL,
    epoch       bigint                   NOT NULL,
    frequency   varchar                  NOT NULL,
    "timestamp" timestamptz              NOT NULL,
    reading     numeric                  NOT NULL,
    createdat   timestamptz              DEFAULT now(),
    location_id varchar,
    algo        varchar                  DEFAULT 'FMC'::varchar,
    is_history  bool                     NOT NULL DEFAULT false,

    CONSTRAINT hydrophone_response_readings_unique
        UNIQUE (deviceid, algo, frequency, "timestamp")
);

SELECT create_hypertable('iot.hydrophone_response_readings', by_range('timestamp', INTERVAL '7 days'), migrate_data := true, if_not_exists => TRUE);

-- No separate (deviceid, frequency, algo, timestamp) index needed: the unique
-- constraint above already backs a btree index on (deviceid, algo, frequency,
-- timestamp). Since deviceid/algo/frequency are all equality filters in
-- getFixedPointsHydrophoneReadingsFromDB / getHydrophoneDataFromDB and
-- timestamp is last in both, that index already covers those lookups --
-- column order among the leading equality columns doesn't matter.

-- Covers getRecentHydrophoneDevicesFromHydrophoneDB / getHydrphoneReadingsGap-style
-- per-device recency scans that don't filter by frequency.
CREATE INDEX IF NOT EXISTS idx_hydrophone_response_readings_deviceid_timestamp
    ON iot.hydrophone_response_readings (deviceid, "timestamp" DESC);
