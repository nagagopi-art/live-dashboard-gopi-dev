-- ============================================================
--  Pumpmon-D readings hypertable  (mirrors iot.pumpmon_e pattern)
--  Diesel pumping-station monitor: engine, temperature, pressure,
--  fuel, relays, totalizers, session and fault telemetry
-- ============================================================

CREATE TABLE iot.pumpmon_d
(
    tenant_id                   varchar,
    frame_type                  varchar,
    device_type                 varchar,
    device_id                   varchar,
    fw_version                  varchar,
    last_firmware_update_epoch  bigint,
    local_ip                    varchar,
    wifi_ssid                   varchar,
    rssi                        integer,
    battery_voltage             numeric,
    epoch                       bigint,
    epoch_date                  timestamp with time zone,
    tz_hr                       integer,
    tz_min                      integer,
    local_offset_time_min       integer,
    is_history                  integer,
    frames_in_backup            integer,
    is_reboot                   integer,
    location_id                 varchar,
    location_name               varchar,
    farm_id                     varchar,
    farm_name                   varchar,
    pumping_station_id          varchar,
    pumping_station_name        varchar,
    pump_model                  varchar,

    -- engine
    engine_state                integer,
    engine_sub_state            integer,
    engine_rpm                  numeric,

    -- temperature / pressure
    temp1                       numeric,
    temp2                       numeric,
    pressure1                   numeric,
    pressure2                   numeric,

    -- fuel
    diesel_in                   numeric,
    diesel_out                  numeric,
    diesel_used                 numeric,

    -- totalizers
    lifetime_hours              numeric,
    lifetime_fuel_used          numeric,
    lifetime_start_count        integer,
    lifetime_mileage            numeric,
    max_rpm                     numeric,
    max_temperature             numeric,
    max_pressure                numeric,
    trip_hours                  numeric,
    trip_fuel_used              numeric,
    trip_start_count            integer,
    service_hours               numeric,
    remaining_service_hours     numeric,

    -- session
    session_active              boolean,
    session_start_time          bigint,
    session_end_time            bigint,
    session_duration            bigint,
    session_fuel_used           numeric,
    session_mileage             numeric,
    last_stop_reason            varchar,

    -- faults
    shutdown_armed              boolean,
    fault_codes                 jsonb,

    created_at                  timestamptz default now()
);
-- Incremental upgrade for a DB where this table already exists without the
-- battery_voltage column above. Safe to re-run.
ALTER TABLE iot.pumpmon_d ADD COLUMN IF NOT EXISTS battery_voltage numeric;

SELECT create_hypertable('iot.pumpmon_d', by_range('epoch_date'), migrate_data := true);

CREATE INDEX IF NOT EXISTS idx_pumpmon_d_device_epoch
    ON iot.pumpmon_d (device_id, epoch_date DESC);
CREATE INDEX IF NOT EXISTS idx_pumpmon_d_location_epoch
    ON iot.pumpmon_d (location_id, epoch_date DESC);
CREATE INDEX IF NOT EXISTS idx_pumpmon_d_tenant_epoch
    ON iot.pumpmon_d (tenant_id, epoch_date DESC);

-- NOTE: no iot.pumpmon_d_lr latest-reading table, same as pumpmon_e.
-- Live/latest readings are served from Redis KV (key: pumpmon_d:<locationId>).
