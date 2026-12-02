-- ============================================================
--  Carrier trips -- one row per completed carrier run.
--
--  iot.carrier holds every periodic reading of a trip (frameType 'V' while
--  under way); frameType 'D' marks that trip as done. workers/carrier.js
--  writes a row here when it sees a 'D' frame, looking up the trip's
--  start (MIN(epoch)/MIN(epoch_date) from iot.carrier for that
--  location_id + trip_id) since the 'D' frame itself only carries the end
--  state. A resent 'D' frame for the same trip upserts this row rather than
--  duplicating it.
-- ============================================================

CREATE TABLE IF NOT EXISTS iot.carrier_trips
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
    ON iot.carrier_trips (location_id, start_date DESC);
