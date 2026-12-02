-- ============================================================
--  Carrier schema -- moves every Carrier boat/robot table and its
--  payload (Feeder / FDC) tables out of iot into their own schema.
--
--    iot.carrier                  -> carrier.readings          (hypertable)
--    iot.carrier_trips            -> carrier.trips
--    iot.carrier_feeder_readings  -> carrier.feeder_readings   (hypertable)
--    iot.carrier_feeder_trips     -> carrier.feeder_trips
--    iot.carrier_routes           -> carrier.routes
--
--  Each table is created fresh with the final shape of all earlier
--  iot.carrier* migrations folded in (create_carrier_readings_table,
--  carrier_add_attitude_history_columns, carrier_trips,
--  create_carrier_feeder_readings_table, carrier_feeder_add_feed_progress_columns,
--  carrier_feeder_trips, carrier_routes, carrier_routes_payload_versioning,
--  rename_carrier_routes_stable_to_active), then the existing rows are
--  copied across with their ids, and the id sequences moved past them.
--
--  The iot.carrier* tables are left in place (not dropped) so the old
--  workers/APIs keep running until they are switched over -- drop them
--  separately once the cutover is verified.
--
--  Payload config (type/enabled/priority/gramsPerRotation...) still lives on
--  the Neo4j CarrierLocation-[:OPERATES]->(:Payload) nodes and is not moved here.
-- ============================================================

CREATE SCHEMA IF NOT EXISTS carrier;

-- ------------------------------------------------------------
--  carrier.readings  (was iot.carrier)
--  Periodic Carrier packets: GPS navigation, thrusters, battery,
--  trip state and payload-bay telemetry
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS carrier.readings
(
    tenant_id                   varchar,
    device_id                   varchar,
    device_type                 varchar,
    location_name               varchar,
    farm_id                     varchar,
    location_id                 varchar,
    pond_id                     varchar,
    tz                          varchar,
    update_interval_ms          integer,
    fw_version                  varchar,
    frame_type                  varchar,
    mode                        integer,
    epoch                       bigint,
    epoch_date                  timestamptz NOT NULL,
    cpu_usage                   numeric,
    memory_usage                numeric,

    -- docking / safe point
    docking_lat                 double precision,
    docking_lng                 double precision,
    safe_lat                    double precision,
    safe_lng                    double precision,

    -- trip
    trip_id                     bigint,
    trip_status                 integer,
    trip_initiated_by           varchar,
    trip_initiator_mac_id       varchar,
    trip_initiator_location_id  varchar,
    trip_total_distance         numeric,
    trip_distance_travelled     numeric,
    trip_time                   numeric,

    -- battery
    battery_voltage             numeric,
    battery_current             numeric,
    battery_percent             numeric,

    -- GPS / navigation / attitude
    gps_connected               boolean,
    gps_mode                    varchar,
    satellites                  integer,
    hdop                        numeric,
    lat                         double precision,
    lng                         double precision,
    altitude_m                  double precision,
    cog_deg                     numeric,
    sog_mps                     numeric,
    desired_cog_deg             numeric,
    desired_sog_mps             numeric,
    xtrack_m                    numeric,
    pitch_deg                   numeric,
    roll_deg                    numeric,

    -- flight/motor controller
    fc_connected                boolean,
    fc_last_heartbeat           bigint,

    -- nested telemetry
    payloads                    jsonb,
    thrusters                   jsonb,
    faults                      jsonb,

    is_history                  integer,
    created_at                  timestamptz default now()
);
SELECT create_hypertable('carrier.readings', by_range('epoch_date', INTERVAL '7 days'), if_not_exists => true);

CREATE INDEX IF NOT EXISTS idx_carrier_readings_location_epoch
    ON carrier.readings (location_id, epoch_date DESC);
CREATE INDEX IF NOT EXISTS idx_carrier_readings_pond_epoch
    ON carrier.readings (pond_id, epoch_date DESC);
CREATE INDEX IF NOT EXISTS idx_carrier_readings_trip_epoch
    ON carrier.readings (trip_id, epoch_date DESC);

-- ------------------------------------------------------------
--  carrier.trips  (was iot.carrier_trips)
--  One row per completed Carrier run (frameType 'D')
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS carrier.trips
(
    id                           BIGSERIAL PRIMARY KEY,
    tenant_id                    varchar,
    device_id                    varchar NOT NULL,

    -- carrier's home location, pond, farm
    location_id                  varchar NOT NULL,
    location_name                varchar,
    farm_id                      varchar,
    pond_id                      varchar,

    trip_id                      bigint NOT NULL,
    trip_status                  integer,
    trip_initiated_by            varchar,
    trip_initiator_mac_id        varchar,
    trip_initiator_location_id   varchar,
    trip_total_distance          numeric,
    trip_distance_travelled      numeric,

    start_epoch                  bigint,
    start_date                   timestamptz,
    end_epoch                    bigint,
    end_date                     timestamptz,
    duration_seconds             integer,

    created_at                   timestamptz default now(),

    CONSTRAINT uq_carrier_trips_location_trip UNIQUE (location_id, trip_id)
);

CREATE INDEX IF NOT EXISTS idx_carrier_trips_location_start
    ON carrier.trips (location_id, start_date DESC);

-- ------------------------------------------------------------
--  carrier.feeder_readings  (was iot.carrier_feeder_readings)
--  Feeder payload (FDC) telemetry: per-cycle auger/spinner dispense,
--  trip feed progress and fault state
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS carrier.feeder_readings
(
    tenant_id                   varchar,
    device_id                   varchar,
    location_id                 varchar,
    pond_id                     varchar,
    farm_id                     varchar,
    fdc_fw_version              integer,
    epoch                       bigint,
    epoch_date                  timestamptz NOT NULL,
    frame_type                  varchar,

    -- trip
    trip_id                     bigint,
    trip_time                   integer,
    lat                         double precision,
    lng                         double precision,
    trip_health                 integer,
    distance_step               numeric,
    travelled_distance          numeric,
    distance_to_travel          numeric,

    -- dispense cycle
    target_cycle_cnt            integer,
    cycles_completed            integer,
    with_feed_current           numeric,
    without_feed_current        numeric,
    each_spin_feed              numeric,
    dispensed_spin_feed         numeric,
    dispensed_feed_kg           numeric,
    target_feed_kg              numeric,
    desired_auger_rotations     integer,
    actual_auger_rotations      integer,
    auger_on_time               integer,
    max_cycle_time              integer,
    grams_per_rotation          numeric,
    auger_motor_rpm             integer,
    spinner_motor_rpm           integer,
    cycles_failed               integer,
    cycle_status                integer,
    empty_cycles                integer,
    cycle_fail_reason           integer,

    -- fault/status codes
    fdc_stop_reason             integer,
    fds_state                   integer,
    fdc_cmd_fail_cnt            bigint,
    fdc_com_flt_rsn             integer,
    fdc_restart_reason          integer,
    spnr_flt                    integer,
    agr_flt                     integer,
    fdc_fault                   integer,
    fault_codes                 jsonb,

    is_history                  integer,
    created_at                  timestamptz default now()
);
SELECT create_hypertable('carrier.feeder_readings', by_range('epoch_date', INTERVAL '7 days'), if_not_exists => true);

CREATE INDEX IF NOT EXISTS idx_carrier_feeder_readings_location_epoch
    ON carrier.feeder_readings (location_id, epoch_date DESC);
CREATE INDEX IF NOT EXISTS idx_carrier_feeder_readings_trip_epoch
    ON carrier.feeder_readings (trip_id, epoch_date);

-- ------------------------------------------------------------
--  carrier.feeder_trips  (was iot.carrier_feeder_trips)
--  One row per completed Feeder payload (FDC) run (frameType 'D')
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS carrier.feeder_trips
(
    id                     BIGSERIAL PRIMARY KEY,
    tenant_id              varchar,
    device_id              varchar NOT NULL,

    -- Feeder payload's own location, pond, farm
    location_id            varchar NOT NULL,
    farm_id                varchar,
    pond_id                varchar,

    trip_id                bigint NOT NULL,
    trip_time              integer,
    trip_health            integer,
    travelled_distance     numeric,
    distance_to_travel     numeric,

    -- feed totals as of the 'D' frame
    target_cycle_cnt       integer,
    cycles_completed       integer,
    cycles_failed          integer,
    empty_cycles           integer,
    dispensed_feed_kg      numeric,
    target_feed_kg         numeric,

    -- why the trip ended
    fdc_stop_reason        integer,
    fdc_fault              integer,
    fault_codes            jsonb,

    start_epoch            bigint,
    start_date             timestamptz,
    end_epoch              bigint,
    end_date               timestamptz,
    duration_seconds       integer,

    created_at             timestamptz default now(),

    CONSTRAINT uq_carrier_feeder_trips_location_trip UNIQUE (location_id, trip_id)
);

CREATE INDEX IF NOT EXISTS idx_carrier_feeder_trips_location_start
    ON carrier.feeder_trips (location_id, start_date DESC);

-- ------------------------------------------------------------
--  carrier.routes  (was iot.carrier_routes)
--  {lat, lng} waypoint routes per farm + pond + payload type. version is
--  the route content's hash -- JSON.stringify(route || {}).hashCode()
--  -- and not unique (a group can hold the same route twice). The group's
--  most recently saved route is the one devices get, see
--  getLatestCarrierRouteFromDB in interfaces/db/carrier/routes.js.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS carrier.routes
(
    id            SERIAL      PRIMARY KEY,
    farm_id       VARCHAR     NOT NULL,
    pond_id       VARCHAR     NOT NULL,
    payload_type  VARCHAR     NOT NULL DEFAULT 'Feeder',
    version       INTEGER     NOT NULL,
    name          VARCHAR     NOT NULL,
    route         JSONB       NOT NULL,
    created_at    TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_carrier_routes_farm_pond_payload
    ON carrier.routes (farm_id, pond_id, payload_type);

-- ============================================================
--  Data migration: iot.carrier* -> carrier.*
--  Explicit column lists (the iot tables' column order differs from
--  the new tables'), ids kept as-is so trip/route ids stay stable for
--  API callers. Re-runnable: each copy only runs into an empty target.
-- ============================================================
BEGIN;

INSERT INTO carrier.readings (
    tenant_id, device_id, device_type, location_name, farm_id, location_id, pond_id, tz, update_interval_ms,
    fw_version, frame_type, mode, epoch, epoch_date, cpu_usage, memory_usage,
    docking_lat, docking_lng, safe_lat, safe_lng,
    trip_id, trip_status, trip_initiated_by, trip_initiator_mac_id, trip_initiator_location_id,
    trip_total_distance, trip_distance_travelled, trip_time,
    battery_voltage, battery_current, battery_percent,
    gps_connected, gps_mode, satellites, hdop, lat, lng, altitude_m,
    cog_deg, sog_mps, desired_cog_deg, desired_sog_mps, xtrack_m, pitch_deg, roll_deg,
    fc_connected, fc_last_heartbeat, payloads, thrusters, faults, is_history, created_at
)
SELECT
    tenant_id, device_id, device_type, location_name, farm_id, location_id, pond_id, tz, update_interval_ms,
    fw_version, frame_type, mode, epoch, epoch_date, cpu_usage, memory_usage,
    docking_lat, docking_lng, safe_lat, safe_lng,
    trip_id, trip_status, trip_initiated_by, trip_initiator_mac_id, trip_initiator_location_id,
    trip_total_distance, trip_distance_travelled, trip_time,
    battery_voltage, battery_current, battery_percent,
    gps_connected, gps_mode, satellites, hdop, lat, lng, altitude_m,
    cog_deg, sog_mps, desired_cog_deg, desired_sog_mps, xtrack_m, pitch_deg, roll_deg,
    fc_connected, fc_last_heartbeat, payloads, thrusters, faults, is_history, created_at
FROM iot.carrier
WHERE NOT EXISTS (SELECT 1 FROM carrier.readings);

INSERT INTO carrier.trips (
    id, tenant_id, device_id, location_id, location_name, farm_id, pond_id,
    trip_id, trip_status, trip_initiated_by, trip_initiator_mac_id, trip_initiator_location_id,
    trip_total_distance, trip_distance_travelled,
    start_epoch, start_date, end_epoch, end_date, duration_seconds, created_at
)
SELECT
    id, tenant_id, device_id, location_id, location_name, farm_id, pond_id,
    trip_id, trip_status, trip_initiated_by, trip_initiator_mac_id, trip_initiator_location_id,
    trip_total_distance, trip_distance_travelled,
    start_epoch, start_date, end_epoch, end_date, duration_seconds, created_at
FROM iot.carrier_trips
WHERE NOT EXISTS (SELECT 1 FROM carrier.trips);

INSERT INTO carrier.feeder_readings (
    tenant_id, device_id, location_id, pond_id, farm_id, fdc_fw_version, epoch, epoch_date, frame_type,
    trip_id, trip_time, lat, lng, trip_health, distance_step, travelled_distance, distance_to_travel,
    target_cycle_cnt, cycles_completed, with_feed_current, without_feed_current, each_spin_feed,
    dispensed_spin_feed, dispensed_feed_kg, target_feed_kg, desired_auger_rotations, actual_auger_rotations,
    auger_on_time, max_cycle_time, grams_per_rotation, auger_motor_rpm, spinner_motor_rpm,
    cycles_failed, cycle_status, empty_cycles, cycle_fail_reason,
    fdc_stop_reason, fds_state, fdc_cmd_fail_cnt, fdc_com_flt_rsn, fdc_restart_reason,
    spnr_flt, agr_flt, fdc_fault, fault_codes, is_history, created_at
)
SELECT
    tenant_id, device_id, location_id, pond_id, farm_id, fdc_fw_version, epoch, epoch_date, frame_type,
    trip_id, trip_time, lat, lng, trip_health, distance_step, travelled_distance, distance_to_travel,
    target_cycle_cnt, cycles_completed, with_feed_current, without_feed_current, each_spin_feed,
    dispensed_spin_feed, dispensed_feed_kg, target_feed_kg, desired_auger_rotations, actual_auger_rotations,
    auger_on_time, max_cycle_time, grams_per_rotation, auger_motor_rpm, spinner_motor_rpm,
    cycles_failed, cycle_status, empty_cycles, cycle_fail_reason,
    fdc_stop_reason, fds_state, fdc_cmd_fail_cnt, fdc_com_flt_rsn, fdc_restart_reason,
    spnr_flt, agr_flt, fdc_fault, fault_codes, is_history, created_at
FROM iot.carrier_feeder_readings
WHERE NOT EXISTS (SELECT 1 FROM carrier.feeder_readings);

INSERT INTO carrier.feeder_trips (
    id, tenant_id, device_id, location_id, farm_id, pond_id,
    trip_id, trip_time, trip_health, travelled_distance, distance_to_travel,
    target_cycle_cnt, cycles_completed, cycles_failed, empty_cycles, dispensed_feed_kg, target_feed_kg,
    fdc_stop_reason, fdc_fault, fault_codes,
    start_epoch, start_date, end_epoch, end_date, duration_seconds, created_at
)
SELECT
    id, tenant_id, device_id, location_id, farm_id, pond_id,
    trip_id, trip_time, trip_health, travelled_distance, distance_to_travel,
    target_cycle_cnt, cycles_completed, cycles_failed, empty_cycles, dispensed_feed_kg, target_feed_kg,
    fdc_stop_reason, fdc_fault, fault_codes,
    start_epoch, start_date, end_epoch, end_date, duration_seconds, created_at
FROM iot.carrier_feeder_trips
WHERE NOT EXISTS (SELECT 1 FROM carrier.feeder_trips);

-- iot.carrier_routes' version is the old per-group integer and Postgres
-- can't run the JS hashCode, so it's carried over as-is here -- the
-- hashes are filled in by scripts/backfill-carrier-route-versions.js
-- (see carrier_routes_drop_active_hash_version.sql), and the API recomputes
-- version on every route update.
INSERT INTO carrier.routes (
    id, farm_id, pond_id, payload_type, version, name, route, created_at, updated_at
)
SELECT
    id, farm_id, pond_id, payload_type, version, name, route, created_at, updated_at
FROM iot.carrier_routes
WHERE NOT EXISTS (SELECT 1 FROM carrier.routes);

-- Copied rows kept their ids -- move each sequence past them so new
-- inserts don't collide.
SELECT setval(pg_get_serial_sequence('carrier.trips', 'id'),        COALESCE((SELECT MAX(id) FROM carrier.trips), 0) + 1, false);
SELECT setval(pg_get_serial_sequence('carrier.feeder_trips', 'id'), COALESCE((SELECT MAX(id) FROM carrier.feeder_trips), 0) + 1, false);
SELECT setval(pg_get_serial_sequence('carrier.routes', 'id'),       COALESCE((SELECT MAX(id) FROM carrier.routes), 0) + 1, false);

COMMIT;

-- Verify (row counts should match pairwise):
-- SELECT 'readings', (SELECT count(*) FROM iot.carrier), (SELECT count(*) FROM carrier.readings)
-- UNION ALL SELECT 'trips', (SELECT count(*) FROM iot.carrier_trips), (SELECT count(*) FROM carrier.trips)
-- UNION ALL SELECT 'feeder_readings', (SELECT count(*) FROM iot.carrier_feeder_readings), (SELECT count(*) FROM carrier.feeder_readings)
-- UNION ALL SELECT 'feeder_trips', (SELECT count(*) FROM iot.carrier_feeder_trips), (SELECT count(*) FROM carrier.feeder_trips)
-- UNION ALL SELECT 'routes', (SELECT count(*) FROM iot.carrier_routes), (SELECT count(*) FROM carrier.routes);
