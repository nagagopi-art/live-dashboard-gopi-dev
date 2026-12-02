-- Who wrote each slot-dispense (S) frame row: 'feeder' for frames the device sent (the default,
-- so existing rows and workers/feeder-special-frames.js inserts need no change), 'server' for
-- frames built from feeder packets by POST /api/stats/slot-dispensed-vs-sframe/s-frame when the
-- device never sent one.
ALTER TABLE iot.feeder_slot_dispense_readings
    ADD COLUMN IF NOT EXISTS updated_by VARCHAR NOT NULL DEFAULT 'feeder';
