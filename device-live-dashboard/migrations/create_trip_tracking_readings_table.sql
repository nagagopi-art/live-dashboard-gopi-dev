-- Live truck trip-tracking telemetry packets (V3 /processing-plant/V3/trips ingest).
-- One row per packet received from a trip device. High-volume time-series data,
-- so it is registered as a TimescaleDB hypertable on epoch_date.

CREATE TABLE IF NOT EXISTS processing_plant.trip_tracking_readings (
    id           BIGSERIAL,
    device_id    VARCHAR,
    rssi         INTEGER,
    epoch        BIGINT,
    epoch_date   TIMESTAMPTZ NOT NULL,
    truck_number VARCHAR,
    truck_id     INTEGER,
    trip_id      INTEGER,
    lot_id       VARCHAR,
    pond_id      VARCHAR,
    pond_name    VARCHAR,
    lat          DOUBLE PRECISION,
    lng          DOUBLE PRECISION,
    trip_status  INTEGER,
    reason_for_packet        VARCHAR,
    hdop                     DOUBLE PRECISION,
    satellites               INTEGER,
    bat_percent              INTEGER,
    local_offset_time_in_min INTEGER,
    is_reboot                INTEGER,
    is_history               INTEGER,
    created_at   TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id, epoch_date)
);

-- Convert to a TimescaleDB hypertable partitioned on epoch_date.
SELECT create_hypertable(
    'processing_plant.trip_tracking_readings',
    'epoch_date',
    if_not_exists => TRUE
);

-- Common lookup patterns: by trip, by truck, by device.
CREATE INDEX IF NOT EXISTS idx_trip_tracking_readings_trip_id
    ON processing_plant.trip_tracking_readings (trip_id, epoch_date DESC);
CREATE INDEX IF NOT EXISTS idx_trip_tracking_readings_truck_number
    ON processing_plant.trip_tracking_readings (truck_number, epoch_date DESC);
CREATE INDEX IF NOT EXISTS idx_trip_tracking_readings_device_id
    ON processing_plant.trip_tracking_readings (device_id, epoch_date DESC);

-- For an existing table, add the truck_id column without recreating.
ALTER TABLE processing_plant.trip_tracking_readings
    ADD COLUMN IF NOT EXISTS truck_id INTEGER;

CREATE INDEX IF NOT EXISTS idx_trip_tracking_readings_truck_id
    ON processing_plant.trip_tracking_readings (truck_id, epoch_date DESC);

-- For an existing table, add the GPS / device telemetry columns without recreating.
ALTER TABLE processing_plant.trip_tracking_readings
    ADD COLUMN IF NOT EXISTS reason_for_packet        VARCHAR,
    ADD COLUMN IF NOT EXISTS hdop                     DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS satellites               INTEGER,
    ADD COLUMN IF NOT EXISTS bat_percent              INTEGER,
    ADD COLUMN IF NOT EXISTS local_offset_time_in_min INTEGER,
    ADD COLUMN IF NOT EXISTS is_reboot                INTEGER,
    ADD COLUMN IF NOT EXISTS is_history               INTEGER;
