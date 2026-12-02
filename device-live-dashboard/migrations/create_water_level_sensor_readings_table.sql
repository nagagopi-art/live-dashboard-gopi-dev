CREATE TABLE IF NOT EXISTS iot.water_level_sensor_readings (
    id                      BIGSERIAL,
    device_id               VARCHAR NOT NULL,
    name                    VARCHAR,
    router_mac_id           VARCHAR,
    local_ip                VARCHAR,
    fw_ver                  SMALLINT,
    is_reboot               SMALLINT,
    wifi_ssid               VARCHAR,
    rssi                    INTEGER,
    epoch                   BIGINT NOT NULL,
    epoch_date              TIMESTAMPTZ NOT NULL,
    local_offset_time_min   SMALLINT,
    local_offset_time_hour  SMALLINT,
    waterlevel_location_id  VARCHAR,
    distance                DOUBLE PRECISION,
    current_ma              DOUBLE PRECISION,
    sensor_status           VARCHAR,
    is_history              SMALLINT DEFAULT 0,
    is_rtc_synced           SMALLINT DEFAULT 0,
    reason_for_packet       VARCHAR,
    created_at              TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id, epoch_date)
);

SELECT create_hypertable(
    'iot.water_level_sensor_readings',
    'epoch_date',
    if_not_exists => TRUE
);

CREATE INDEX IF NOT EXISTS idx_water_level_sensor_readings_device_id
    ON iot.water_level_sensor_readings (device_id, epoch_date DESC);

CREATE INDEX IF NOT EXISTS idx_water_level_sensor_readings_location_id
    ON iot.water_level_sensor_readings (waterlevel_location_id, epoch_date DESC);
