-- ============================================================
--  Drops the old iot.carrier* tables, superseded by the carrier schema
--  (see migrations/carrier_schema.sql).
--
--  Run only AFTER the code reading/writing carrier.* is deployed and the
--  workers have been restarted -- until then the old workers keep writing
--  into iot.carrier*.
--
--  Step 1 copies over anything the old code wrote into iot.carrier*
--  after carrier_schema.sql ran (rows not already in carrier.*), so no
--  readings/trips/routes from the cutover window are lost. Step 2 drops
--  the old tables (DROP TABLE on a hypertable also drops its chunks).
--  Both steps run in one transaction.
-- ============================================================

BEGIN;

-- ------------------------------------------------------------
--  Step 1: catch-up copy of the cutover window
-- ------------------------------------------------------------

-- Readings have no id -- a row is the same reading when location,
-- epoch_date and frame_type all match.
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
    o.tenant_id, o.device_id, o.device_type, o.location_name, o.farm_id, o.location_id, o.pond_id, o.tz, o.update_interval_ms,
    o.fw_version, o.frame_type, o.mode, o.epoch, o.epoch_date, o.cpu_usage, o.memory_usage,
    o.docking_lat, o.docking_lng, o.safe_lat, o.safe_lng,
    o.trip_id, o.trip_status, o.trip_initiated_by, o.trip_initiator_mac_id, o.trip_initiator_location_id,
    o.trip_total_distance, o.trip_distance_travelled, o.trip_time,
    o.battery_voltage, o.battery_current, o.battery_percent,
    o.gps_connected, o.gps_mode, o.satellites, o.hdop, o.lat, o.lng, o.altitude_m,
    o.cog_deg, o.sog_mps, o.desired_cog_deg, o.desired_sog_mps, o.xtrack_m, o.pitch_deg, o.roll_deg,
    o.fc_connected, o.fc_last_heartbeat, o.payloads, o.thrusters, o.faults, o.is_history, o.created_at
FROM iot.carrier o
WHERE NOT EXISTS (
    SELECT 1 FROM carrier.readings n
    WHERE n.epoch_date = o.epoch_date
      AND n.location_id IS NOT DISTINCT FROM o.location_id
      AND n.frame_type IS NOT DISTINCT FROM o.frame_type
);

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
    o.tenant_id, o.device_id, o.location_id, o.pond_id, o.farm_id, o.fdc_fw_version, o.epoch, o.epoch_date, o.frame_type,
    o.trip_id, o.trip_time, o.lat, o.lng, o.trip_health, o.distance_step, o.travelled_distance, o.distance_to_travel,
    o.target_cycle_cnt, o.cycles_completed, o.with_feed_current, o.without_feed_current, o.each_spin_feed,
    o.dispensed_spin_feed, o.dispensed_feed_kg, o.target_feed_kg, o.desired_auger_rotations, o.actual_auger_rotations,
    o.auger_on_time, o.max_cycle_time, o.grams_per_rotation, o.auger_motor_rpm, o.spinner_motor_rpm,
    o.cycles_failed, o.cycle_status, o.empty_cycles, o.cycle_fail_reason,
    o.fdc_stop_reason, o.fds_state, o.fdc_cmd_fail_cnt, o.fdc_com_flt_rsn, o.fdc_restart_reason,
    o.spnr_flt, o.agr_flt, o.fdc_fault, o.fault_codes, o.is_history, o.created_at
FROM iot.carrier_feeder_readings o
WHERE NOT EXISTS (
    SELECT 1 FROM carrier.feeder_readings n
    WHERE n.epoch_date = o.epoch_date
      AND n.location_id IS NOT DISTINCT FROM o.location_id
      AND n.frame_type IS NOT DISTINCT FROM o.frame_type
);

-- Trips are unique on (location_id, trip_id) -- a trip already written by
-- the new code wins. New ids come from carrier.*'s own sequences, since
-- the old and new sequences may have handed out the same ids.
INSERT INTO carrier.trips (
    tenant_id, device_id, location_id, location_name, farm_id, pond_id,
    trip_id, trip_status, trip_initiated_by, trip_initiator_mac_id, trip_initiator_location_id,
    trip_total_distance, trip_distance_travelled,
    start_epoch, start_date, end_epoch, end_date, duration_seconds, created_at
)
SELECT
    tenant_id, device_id, location_id, location_name, farm_id, pond_id,
    trip_id, trip_status, trip_initiated_by, trip_initiator_mac_id, trip_initiator_location_id,
    trip_total_distance, trip_distance_travelled,
    start_epoch, start_date, end_epoch, end_date, duration_seconds, created_at
FROM iot.carrier_trips
ON CONFLICT (location_id, trip_id) DO NOTHING;

INSERT INTO carrier.feeder_trips (
    tenant_id, device_id, location_id, farm_id, pond_id,
    trip_id, trip_time, trip_health, travelled_distance, distance_to_travel,
    target_cycle_cnt, cycles_completed, cycles_failed, empty_cycles, dispensed_feed_kg, target_feed_kg,
    fdc_stop_reason, fdc_fault, fault_codes,
    start_epoch, start_date, end_epoch, end_date, duration_seconds, created_at
)
SELECT
    tenant_id, device_id, location_id, farm_id, pond_id,
    trip_id, trip_time, trip_health, travelled_distance, distance_to_travel,
    target_cycle_cnt, cycles_completed, cycles_failed, empty_cycles, dispensed_feed_kg, target_feed_kg,
    fdc_stop_reason, fdc_fault, fault_codes,
    start_epoch, start_date, end_epoch, end_date, duration_seconds, created_at
FROM iot.carrier_feeder_trips
ON CONFLICT (location_id, trip_id) DO NOTHING;

-- Routes: copy only versions missing from carrier.routes, never as active
-- (an active version may already exist in the group on the new side).
INSERT INTO carrier.routes (farm_id, pond_id, payload_type, version, active, name, route, created_at, updated_at)
SELECT o.farm_id, o.pond_id, o.payload_type, o.version, false, o.name, o.route, o.created_at, o.updated_at
FROM iot.carrier_routes o
WHERE NOT EXISTS (
    SELECT 1 FROM carrier.routes n
    WHERE n.farm_id = o.farm_id AND n.pond_id = o.pond_id
      AND n.payload_type = o.payload_type AND n.version = o.version
);

-- ------------------------------------------------------------
--  Step 2: drop the old tables (their indexes, constraints and
--  id sequences go with them)
-- ------------------------------------------------------------
DROP TABLE IF EXISTS iot.carrier;
DROP TABLE IF EXISTS iot.carrier_trips;
DROP TABLE IF EXISTS iot.carrier_feeder_readings;
DROP TABLE IF EXISTS iot.carrier_feeder_trips;
DROP TABLE IF EXISTS iot.carrier_routes;

COMMIT;
