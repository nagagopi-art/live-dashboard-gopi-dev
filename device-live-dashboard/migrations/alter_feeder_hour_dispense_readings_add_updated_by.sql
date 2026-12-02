-- Who wrote each hour-dispense (H) frame row: 'feeder' for frames the device sent (the default,
-- so existing rows and workers/feeder-special-frames.js inserts need no change), 'server' for
-- frames the server inserted or corrected from feeder packets (api/hourly-dispensed-vs-hframe.js).
ALTER TABLE iot.feeder_hour_dispense_readings
    ADD COLUMN IF NOT EXISTS updated_by VARCHAR NOT NULL DEFAULT 'feeder';
