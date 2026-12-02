-- Feeder on/off "special frame" (frameType 'O') pushed by AF_AX1_FDC feeders to
-- POST /createFeederSpecialFrames whenever the feeder's on/off state changes.
-- Published to the FEEDER_SPECIAL_FRAMES NATS stream by pushFeederSpecialFrameToNATS and
-- inserted by workers/feeder-special-frames.js, alongside the 'H' and 'S' frames
-- (migrations/create_feeder_special_frame_readings_tables.sql).

CREATE TABLE IF NOT EXISTS iot.feeder_on_off_readings (
    id                      BIGSERIAL,
    device_id               VARCHAR NOT NULL,
    rssi                    INTEGER,
    device_type             VARCHAR,
    fw_version              INTEGER,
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
    current_state           SMALLINT,
    previous_state          SMALLINT,
    feeder_status           SMALLINT,
    prev_feeder_status      SMALLINT,
    on_off_by               SMALLINT,
    change_src              SMALLINT,
    is_reboot               SMALLINT DEFAULT -1,
    is_history              SMALLINT DEFAULT 0,
    created_at              TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id, epoch_date)
);

SELECT create_hypertable(
    'iot.feeder_on_off_readings',
    'epoch_date',
    if_not_exists => TRUE
);


CREATE INDEX IF NOT EXISTS idx_feeder_on_off_readings_location_id
    ON iot.feeder_on_off_readings (feeder_location_id, epoch_date DESC);

