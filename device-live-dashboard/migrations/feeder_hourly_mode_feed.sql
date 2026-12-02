-- iot.feeder_hourly_mode_feed -- mode_distribution rollup, one row per feeder per hour per
-- operation_mode. Upserted by runFeederHourlyModeFeedJob, see
-- interfaces/db/aggregation_functions/feeder_hourly_mode_feed.js and the "2. iot.feeder_hourly_mode_feed"
-- section of aggregations/feeder-hourly-dispensed-feed-view.sql for the full spec.
CREATE TABLE iot.feeder_hourly_mode_feed (
    feeder_location_id varchar      NOT NULL,
    pond_id             varchar,
    bucket              timestamptz NOT NULL,
    operation_mode      varchar     NOT NULL DEFAULT '',
    total_esf           numeric     NOT NULL DEFAULT 0,
    updated_at          timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (feeder_location_id, bucket, operation_mode)
);

CREATE INDEX ON iot.feeder_hourly_mode_feed (feeder_location_id, bucket DESC);
CREATE INDEX ON iot.feeder_hourly_mode_feed (pond_id, bucket DESC);
