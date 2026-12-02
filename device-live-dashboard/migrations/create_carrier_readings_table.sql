-- ============================================================
--  Carrier readings hypertable  (mirrors iot.pumpmon_d pattern)
--  Autonomous feed-carrier boat/robot: GPS navigation, thrusters,
--  battery, trip state and payload-bay telemetry
-- ============================================================

CREATE TABLE iot.carrier
(
    tenant_id                   varchar,
    device_id                   varchar,
    location_name                varchar,
    farm_id                     varchar,
    location_id                 varchar,
    pond_id                     varchar,
    tz                          varchar,
    update_interval_ms          integer,
    fw_version                  varchar,
    frame_type                  varchar,
    mode                        integer,
    epoch                       bigint,
    epoch_date                  timestamptz,
    cpu_usage                   numeric,
    memory_usage                numeric,

    -- docking point
    docking_lat                 double precision,
    docking_lng                 double precision,

    -- trip
    trip_id                     bigint,
    trip_status                 integer,
    trip_initiated_by           varchar,
    trip_initiator_mac_id       varchar,
    trip_initiator_location_id  varchar,

    -- battery
    battery_voltage              numeric,
    battery_current               numeric,
    battery_percent              numeric,

    -- GPS / navigation
    gps_connected                boolean,
    gps_mode                     varchar,
    satellites                   integer,
    hdop                         numeric,
    lat                          double precision,
    lng                          double precision,
    cog_deg                      numeric,
    sog_mps                      numeric,
    desired_cog_deg              numeric,
    desired_sog_mps              numeric,

    -- flight/motor controller
    fc_connected                 boolean,
    fc_last_heartbeat            bigint,

    -- nested telemetry
    payloads                     jsonb,
    thrusters                    jsonb,
    faults                       jsonb,

    created_at                   timestamptz default now()
);
SELECT create_hypertable('iot.carrier', by_range('epoch_date', INTERVAL '7 days'), migrate_data := true);

CREATE INDEX IF NOT EXISTS idx_carrier_location_epoch
    ON iot.carrier (location_id, epoch_date DESC);
CREATE INDEX IF NOT EXISTS idx_carrier_pond_epoch
    ON iot.carrier (pond_id, epoch_date DESC);
CREATE INDEX IF NOT EXISTS idx_carrier_trip_epoch
    ON iot.carrier (trip_id, epoch_date DESC);

