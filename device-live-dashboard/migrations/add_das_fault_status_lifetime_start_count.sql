-- DAS firmware now also reports faultStatus (engine fault code) and
-- lifetimeStartCount (cumulative engine-start count totalizer) on the
-- periodic reading packet.

ALTER TABLE iot.das
    ADD COLUMN IF NOT EXISTS fault_status         INTEGER,
    ADD COLUMN IF NOT EXISTS lifetime_start_count  INTEGER;
