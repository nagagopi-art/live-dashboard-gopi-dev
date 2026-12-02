-- ============================================================
--  Carrier Feeder readings hypertable (mirrors iot.carrier pattern)
--  FDC (feed-dispense controller) telemetry carried by the Carrier
--  boat/robot: per-cycle auger/spinner dispense, trip and fault state
-- ============================================================

CREATE TABLE iot.carrier_feeder_readings
(
    tenant_id                   varchar,
    device_id                   varchar,
    location_id                 varchar,
    pond_id                     varchar,
    farm_id                     varchar,
    fdc_fw_version              integer,
    epoch                       bigint,
    epoch_date                  timestamptz,
    frame_type                  varchar,

    -- trip
    trip_id                     bigint,
    trip_time                   integer,
    lat                         double precision,
    lng                         double precision,
    trip_health                 integer,
    distance_step                numeric,
    travelled_distance           numeric,
    distance_to_travel           numeric,

    -- dispense cycle
    target_cycle_cnt             integer,
    with_feed_current            numeric,
    without_feed_current         numeric,
    each_spin_feed                numeric,
    dispensed_spin_feed           numeric,
    desired_auger_rotations       integer,
    actual_auger_rotations        integer,
    auger_on_time                 integer,
    max_cycle_time                 integer,
    grams_per_rotation             numeric,
    auger_motor_rpm                integer,
    spinner_motor_rpm              integer,
    cycles_failed                   integer,
    cycle_status                    integer,
    empty_cycles                     integer,
    cycle_fail_reason                integer,

    -- fault/status codes
    fdc_stop_reason                  integer,
    fds_state                        integer,
    fdc_cmd_fail_cnt                  bigint,
    fdc_com_flt_rsn                    integer,
    fdc_restart_reason                  integer,
    spnr_flt                             integer,
    agr_flt                              integer,
    fdc_fault                            integer,
    fault_codes                          jsonb,

    is_history                           integer,

    created_at                           timestamptz default now()
);
SELECT create_hypertable('iot.carrier_feeder_readings', by_range('epoch_date', INTERVAL '7 days'), migrate_data := true);

CREATE INDEX IF NOT EXISTS idx_carrier_feeder_readings_location_epoch
    ON iot.carrier_feeder_readings (location_id, epoch_date DESC);
CREATE INDEX IF NOT EXISTS idx_carrier_feeder_readings_trip_epoch
    ON iot.carrier_feeder_readings (trip_id, epoch_date);
