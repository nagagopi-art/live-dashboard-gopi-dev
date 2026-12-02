-- ============================================================
--  DAS -> aerator link
--  A DASLocation now OPERATES one AeratorLocation in Neo4j (same as a
--  StarterLocation). Each DAS reading records which aerator it drives.
--
--  Aerator state is derived from the DAS engine:
--    on  = engine_state = 1 (On) AND engine_sub_state = 3 (Running)
--    off = anything else (Off, Idle, Priming, Cranking)
-- ============================================================

ALTER TABLE iot.das
    ADD COLUMN IF NOT EXISTS aerator_location_id varchar;

CREATE INDEX IF NOT EXISTS idx_das_readings_aerator_location_epoch_date
    ON iot.das (aerator_location_id, epoch_date DESC);

-- ------------------------------------------------------------
--  iot.das_aerator -- one row per DAS reading for the aerator it drives
--  Written by workers/das.js alongside iot.das, only when the DAS is linked
--  to an AeratorLocation. Kept separate from iot.aerator (starter packets).
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS iot.das_aerator
(
    device_id            varchar     NOT NULL,   -- DAS.deviceId
    aerator_location_id  varchar     NOT NULL,   -- AeratorLocation.id the DAS operates
    das_location_id      varchar,                -- DASLocation.id
    farm_id              varchar,
    pond_id              varchar,
    hp                   numeric,                -- AeratorLocation.hp at the time of the reading
    sequence_number      integer,                -- AeratorLocation.sequenceNumber
    engine_state         integer,                -- 0 Off, 1 On
    engine_sub_state     integer,                -- 0 Idle, 1 Priming, 2 Cranking, 3 Running
    state                boolean     NOT NULL,   -- aerator running: engine_state = 1 AND engine_sub_state = 3
    rpm                  numeric,
    mode                 integer,
    epoch                bigint      NOT NULL,
    epoch_date           timestamptz NOT NULL,
    create_at            timestamptz NOT NULL DEFAULT now()
);

SELECT create_hypertable('iot.das_aerator', by_range('epoch_date'), migrate_data := true, if_not_exists => TRUE);

CREATE INDEX IF NOT EXISTS idx_das_aerator_aerator_location_epoch_date
    ON iot.das_aerator (aerator_location_id, epoch_date DESC);

CREATE INDEX IF NOT EXISTS idx_das_aerator_pond_epoch_date
    ON iot.das_aerator (pond_id, epoch_date DESC);
