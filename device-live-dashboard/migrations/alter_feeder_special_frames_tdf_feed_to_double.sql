-- AF_AX1_FDC feeders send fractional TDF feed weights (kg), e.g. tdfEndFeed = 4.5,
-- but iot.feeder_hour_dispense_readings / iot.feeder_slot_dispense_readings originally
-- declared tdf_start_feed / tdf_end_feed as INTEGER. Postgres rejects the bulk INSERT in
-- workers/feeder-special-frames.js ("invalid input syntax for type integer"), so the
-- whole batch of hour/slot frames is dropped. Widen the columns to DOUBLE PRECISION to
-- match hour_feed / today_dispensed_feed.

ALTER TABLE iot.feeder_hour_dispense_readings
    ALTER COLUMN tdf_start_feed TYPE DOUBLE PRECISION,
    ALTER COLUMN tdf_end_feed   TYPE DOUBLE PRECISION;

ALTER TABLE iot.feeder_slot_dispense_readings
    ALTER COLUMN tdf_start_feed TYPE DOUBLE PRECISION,
    ALTER COLUMN tdf_end_feed   TYPE DOUBLE PRECISION;
