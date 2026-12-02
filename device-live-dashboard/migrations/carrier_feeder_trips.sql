-- ============================================================
--  Carrier Feeder trips -- one row per completed FDC run (mirrors
--  iot.carrier_trips).
--
--  iot.carrier_feeder_readings holds every periodic reading of a trip;
--  frameType 'D' marks that trip as done. workers/carrier-feeder.js writes a
--  row here when it sees a 'D' frame, looking up the trip's start
--  (MIN(epoch)/MIN(epoch_date) from iot.carrier_feeder_readings for that
--  location_id + trip_id) since the 'D' frame itself only carries the end
--  state. A resent 'D' frame for the same trip upserts this row rather than
--  duplicating it.
-- ============================================================

CREATE TABLE IF NOT EXISTS iot.carrier_feeder_trips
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
    ON iot.carrier_feeder_trips (location_id, start_date DESC);
