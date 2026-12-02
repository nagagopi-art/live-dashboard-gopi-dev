-- Feeder "special frames" pushed by AF_AX1_FDC feeders to POST /createFeederSpecialFrames.
-- One packet type per frameType:
--   frameType 'H' -> hour-dispense frame  -> iot.feeder_hour_dispense_readings
--   frameType 'S' -> slot-dispense frame  -> iot.feeder_slot_dispense_readings
-- Published to the FEEDER_SPECIAL_FRAMES NATS stream by pushFeederSpecialFrameToNATS and
-- inserted by workers/feeder-special-frames.js.

-- ---------------------------------------------------------------------------
-- Hour-dispense frame (frameType 'H')
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS iot.feeder_hour_dispense_readings (
    id                      BIGSERIAL,
    device_id               VARCHAR NOT NULL,
    rssi                    INTEGER,
    device_type             VARCHAR,
    fdc_fw_version          INTEGER,
    epoch                   BIGINT NOT NULL,
    epoch_date              TIMESTAMPTZ NOT NULL,
    tz                      VARCHAR,
    feeder_location_id      VARCHAR,
    pond_id                 VARCHAR,
    farm_id                 VARCHAR,
    zone_id                 VARCHAR,
    frame_type              VARCHAR,
    frame_rsn               SMALLINT,
    hour_of_day             SMALLINT,
    hour_feed               DOUBLE PRECISION,
    operation_mode          VARCHAR,
    dispensed_feed_by_mode  JSONB,
    schedule_id             INTEGER,
    tdf_start_feed          DOUBLE PRECISION,
    tdf_end_feed            DOUBLE PRECISION,
    is_reboot               SMALLINT DEFAULT -1,
    today_dispensed_feed    DOUBLE PRECISION,
    today_expected_feed     DOUBLE PRECISION,
    is_history              SMALLINT DEFAULT 0,
    created_at              TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id, epoch_date)
);

SELECT create_hypertable(
    'iot.feeder_hour_dispense_readings',
    'epoch_date',
    if_not_exists => TRUE
);

CREATE INDEX IF NOT EXISTS idx_feeder_hour_dispense_readings_device_id
    ON iot.feeder_hour_dispense_readings (device_id, epoch_date DESC);

CREATE INDEX IF NOT EXISTS idx_feeder_hour_dispense_readings_location_id
    ON iot.feeder_hour_dispense_readings (feeder_location_id, epoch_date DESC);

CREATE INDEX IF NOT EXISTS idx_feeder_hour_dispense_readings_pond_id
    ON iot.feeder_hour_dispense_readings (pond_id, epoch_date DESC);

-- ---------------------------------------------------------------------------
-- Slot-dispense frame (frameType 'S')
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS iot.feeder_slot_dispense_readings (
    id                      BIGSERIAL,
    device_id               VARCHAR NOT NULL,
    rssi                    INTEGER,
    device_type             VARCHAR,
    fdc_fw_version          INTEGER,
    epoch                   BIGINT NOT NULL,
    epoch_date              TIMESTAMPTZ NOT NULL,
    tz                      VARCHAR,
    feeder_location_id      VARCHAR,
    pond_id                 VARCHAR,
    farm_id                 VARCHAR,
    zone_id                 VARCHAR,
    frame_type              VARCHAR,
    frame_rsn               SMALLINT,
    slot_id                 VARCHAR,
    slot_dispensed_feed     DOUBLE PRECISION,
    feed_dispensed          SMALLINT,
    slot_start_time         BIGINT,
    slot_end_time           BIGINT,
    schedule_id             INTEGER,
    tdf_start_feed          DOUBLE PRECISION,
    tdf_end_feed            DOUBLE PRECISION,
    is_reboot               SMALLINT DEFAULT -1,
    today_dispensed_feed    DOUBLE PRECISION,
    today_expected_feed     DOUBLE PRECISION,
    is_history              SMALLINT DEFAULT 0,
    created_at              TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id, epoch_date)
);

SELECT create_hypertable(
    'iot.feeder_slot_dispense_readings',
    'epoch_date',
    if_not_exists => TRUE
);

CREATE INDEX IF NOT EXISTS idx_feeder_slot_dispense_readings_device_id
    ON iot.feeder_slot_dispense_readings (device_id, epoch_date DESC);

CREATE INDEX IF NOT EXISTS idx_feeder_slot_dispense_readings_location_id
    ON iot.feeder_slot_dispense_readings (feeder_location_id, epoch_date DESC);

CREATE INDEX IF NOT EXISTS idx_feeder_slot_dispense_readings_pond_id
    ON iot.feeder_slot_dispense_readings (pond_id, epoch_date DESC);

CREATE INDEX IF NOT EXISTS idx_feeder_slot_dispense_readings_slot_id
    ON iot.feeder_slot_dispense_readings (slot_id, epoch_date DESC);
