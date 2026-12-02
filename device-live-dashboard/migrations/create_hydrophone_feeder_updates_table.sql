-- ============================================================
--  Hydrophone -> feeder updates hypertable
--  One row per POST /updateFeeder (and /updateFeeder/v2) body. Same packets
--  that land in the iot-hydrophone-to-feeder-updates ELK index -- written by
--  workers/hydrophone.js off the HYDROPHONE_TO_FEEDER_UPDATES NATS stream.
-- ============================================================

CREATE TABLE IF NOT EXISTS iot.hydrophone_feeder_updates
(
    hydrophone_location_id          varchar     not null,
    device_id                       varchar,
    epoch                           bigint      not null,
    epoch_date                      timestamptz not null,
    epoch_time                      bigint,
    date                            date,
    local_time                      varchar,
    timezone                        varchar,
    fw_version                      integer,
    version                         bigint,

    -- packet identity
    frame_info                      varchar,
    frame_type                      varchar,
    packet_type                     varchar,
    cycle_type                      varchar,
    what_changed                    varchar,
    mode                            varchar,
    feeding_mode                    varchar,
    status                          varchar,
    constraint_status               varchar,

    -- feeder command
    rotations_per_dose              integer,
    till_what_time                  numeric,
    change                          numeric,
    each_spin_feed                  numeric,
    current_feed_interval           numeric,
    current_till_what_time          numeric,
    feed_rate                       numeric,
    feed_start_time                 bigint,
    feed_stop_time                  bigint,
    send_by_app                     integer,

    -- intake / decision
    decision_taken                  boolean,
    cycles_for_trend                integer,
    cycle_in_episode                integer,
    intake                          numeric,
    feeding_present                 numeric,
    trend                           numeric,
    slope                           numeric,
    episode_start                   varchar,
    time_till_break                 bigint,
    insufficient_response           boolean,
    intake_sufficient               boolean,

    -- algorithm settings
    episode_duration                numeric,
    calling_spin_duration           numeric,
    calling_interval                numeric,
    calling_threshold               numeric,
    initial_cycle_spin_duration     numeric,
    initial_cycle_interval_duration numeric,
    cycle_threshold                 numeric,
    break_duration                  numeric,
    feed_trend_decision_cycles      integer,
    esf                             numeric,
    fi                              numeric,
    tau_threshold                   numeric,
    min_spin_time                   numeric,
    max_spin_time                   numeric,
    min_interval_time               numeric,
    max_interval_time               numeric,
    highpositive_spintime           numeric,
    highpositive_interval           numeric,
    mediumpositive_spintime         numeric,
    mediumpositive_interval         numeric,
    flat_spintime                   numeric,
    flat_interval                   numeric,
    mediumnegative_spintime         numeric,
    mediumnegative_interval         numeric,
    highnegative_spintime           numeric,
    highnegative_interval           numeric,
    constraints                     jsonb,
    adjustments                     jsonb,

    -- faults
    fault_codes                     jsonb,
    fault_active                    boolean,
    active_fault_count              integer,

    -- network / gps
    rssi                            integer,
    router_mac_id                   varchar,
    is_socket_connected             boolean,
    satellites                      integer,
    gps_time                        varchar,
    latitude                        double precision,
    longitude                       double precision,

    created_at                      timestamptz default now()
);
SELECT create_hypertable('iot.hydrophone_feeder_updates', by_range('epoch_date', INTERVAL '7 days'), migrate_data := true, if_not_exists => TRUE);

-- Same dedupe key as the ELK _id (`${hydrophoneLocationId}_${epoch}`) so NATS
-- redeliveries don't double-insert.
CREATE UNIQUE INDEX IF NOT EXISTS uq_hydrophone_feeder_updates_location_epoch
    ON iot.hydrophone_feeder_updates (hydrophone_location_id, epoch_date);
CREATE INDEX IF NOT EXISTS idx_hydrophone_feeder_updates_device_epoch
    ON iot.hydrophone_feeder_updates (device_id, epoch_date DESC);
