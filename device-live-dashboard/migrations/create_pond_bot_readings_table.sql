-- ============================================================
--  PondBot readings hypertable  (mirrors iot.carrier pattern)
--  Autonomous pond-route feeding robot: GPS navigation, route
--  progress, battery and feeding telemetry
-- ============================================================

CREATE TABLE iot.pond_bot
(
    tenant_id                   varchar,
    device_id                   varchar,
    location_name               varchar,
    farm_id                     varchar,
    location_id                 varchar,
    pond_id                     varchar,
    epoch                       bigint,
    epoch_date                  timestamptz,

    -- GPS / navigation
    latitude                    double precision,
    longitude                   double precision,
    heading_deg                 numeric,
    course_over_ground_deg      numeric,
    speed_mps                   numeric,
    drive_mode                  varchar,
    is_armed                    boolean,
    gps_fix_type                integer,
    gps_satellites              integer,
    gps_heading_valid           boolean,

    -- battery
    battery_voltage_v           numeric,
    battery_current_a           numeric,
    battery_percent             numeric,
    battery_used_mah            numeric,

    -- route / run progress
    run_id                      varchar,
    plan_version                integer,
    current_waypoint            integer,
    total_waypoints             integer,
    distance_travelled_m        numeric,
    route_length_m              numeric,
    cross_track_error_m         numeric,
    eta_seconds                 integer,

    -- feeding
    is_feeding                  boolean,
    feed_zone                   integer,
    feed_rate_g_per_s           numeric,
    feed_dispensed_kg           numeric,
    hopper_remaining_kg         numeric,

    -- system / network
    esc_temp_max_c               numeric,
    active_failsafes            jsonb,
    rssi                        integer,
    wifi_ap                     varchar,

    created_at                  timestamptz default now()
);
SELECT create_hypertable('iot.pond_bot', by_range('epoch_date', INTERVAL '7 days'), migrate_data := true);

CREATE INDEX IF NOT EXISTS idx_pond_bot_location_epoch
    ON iot.pond_bot (location_id, epoch_date DESC);
CREATE INDEX IF NOT EXISTS idx_pond_bot_run_epoch
    ON iot.pond_bot (run_id, epoch_date DESC);
