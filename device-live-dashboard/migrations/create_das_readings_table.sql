-- ============================================================
--  DAS readings hypertable  (mirrors iot.pumpmon_d pattern)
--  Diesel aerator starter: engine/ignition state, RPM, battery,
--  totalizers and session telemetry
-- ============================================================

CREATE TABLE iot.das
(
    frame_type                  varchar,
    device_id                   varchar,
    fw_version                  varchar,
    last_firmware_update_epoch  bigint,
    ssid                        varchar,
    bssid                       varchar,
    rssi                        integer,
    battery_voltage             numeric,
    epoch                       bigint,
    epoch_date                  timestamp with time zone,
    tz_hr                       integer,
    tz_min                      integer,
    is_history                  integer,
    backup_sequence             integer,
    remaining_to_cloud          integer,
    is_reboot                   integer,
    location_id                 varchar,
    farm_id                     varchar,
    pond_id                     varchar,
    device_enabled              boolean,

    -- engine / ignition
    mode                        integer,
    engine_state                integer,
    engine_sub_state            integer,
    engine_status               integer,
    rpm                         numeric,

    -- totalizers
    lifetime_hours              numeric,

    -- session
    session_active              boolean,
    session_start_time          bigint,
    session_end_time            bigint,
    session_duration            bigint,
    last_stop_reason            varchar,

    created_at                  timestamptz default now()
);

SELECT create_hypertable('iot.das', by_range('epoch_date', INTERVAL '7 days'), migrate_data := true);


-- NOTE: no iot.das_lr latest-reading table, same as pumpmon_d.
-- Live/latest readings are served from Redis KV (key: das:<locationId>).
