-- Starter V2 packet tables.
--
-- V2 devices POST the nested packet to /api/starter-v2/createStarterReadings.
-- Where the V1 packet carried parallel arrays (aeratorLocationIds[], currents[],
-- onOffStates[] ...), V2 nests one object per port under "ports". The packet is
-- therefore split across two tables:
--
--   iot.starter_v2         -- one row per packet: the starter/device-level fields,
--                             plus the whole "ports" array as jsonb
--   iot.starter_v2_ports   -- one row per entry in the packet's "ports" array
--
-- Published to the STARTER_V2 NATS stream by pushStarterV2ReadingsToNATS and
-- written by workers/starter-v2.js. V2 traffic does NOT write to the V1 tables
-- (iot.aerator / iot.aerator_lr); the two paths are kept separate on purpose.
--
-- Redis/KV additionally holds the starter-level reading (latest per starter).

-- ---------------------------------------------------------------------------
-- Starter-level frame (one row per packet)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS iot.starter_v2 (
    id                          BIGSERIAL,

    -- identity
    device_id                   VARCHAR NOT NULL,
    location_id                 VARCHAR,
    farm_id                     VARCHAR,
    fw_version                  VARCHAR,
    frame_type                  VARCHAR,

    -- time
    epoch                       BIGINT NOT NULL,
    epoch_date                  TIMESTAMPTZ NOT NULL,
    last_fw_upd_epoch           BIGINT,

    -- network
    ss_id                       VARCHAR,
    bss_id                      VARCHAR,
    rssi                        INTEGER,
    default_bssid               VARCHAR,
    prev_ap_bssid               VARCHAR,
    ap_switch_rsn               INTEGER,
    prev_ap_switch_rsn          INTEGER,
    pref_scan_st                INTEGER,
    pref_sw_st                  INTEGER,
    timeout_interval            INTEGER,
    offline_timeout_interval    INTEGER,
    bkp_sequence                BIGINT,
    remaining_to_cloud          INTEGER,

    -- electrical
    p_mode                      INTEGER,
    vtg_fault                   INTEGER,
    voltage                     NUMERIC,
    inp_supply_voltage          NUMERIC,
    temperature                 NUMERIC,
    total_hp                    NUMERIC,
    no_dio                      BOOLEAN,
    routine_called              BOOLEAN,

    -- per-phase arrays kept whole: v_ryb is 3 phase voltages, phase_loss is 4 flags
    v_ryb                       JSONB,
    phase_loss                  JSONB,

    -- device fault map, e.g. {"101":0,"205":1,"211":0}
    fault_codes                 JSONB,

    -- the packet's "ports" array, stored whole. The same ports are also written
    -- as individual rows to iot.starter_v2_ports below; this column keeps the
    -- packet readable as it arrived.
    ports                       JSONB,

    created_at                  TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id, epoch_date)
);

SELECT create_hypertable(
    'iot.starter_v2',
    'epoch_date',
    if_not_exists => TRUE
);

CREATE INDEX IF NOT EXISTS idx_starter_v2_device_epoch
    ON iot.starter_v2 (device_id, epoch_date DESC);

CREATE INDEX IF NOT EXISTS idx_starter_v2_location_epoch
    ON iot.starter_v2 (location_id, epoch_date DESC);

CREATE INDEX IF NOT EXISTS idx_starter_v2_farm_epoch
    ON iot.starter_v2 (farm_id, epoch_date DESC);

-- Supports containment lookups into the ports array, e.g.
--   WHERE ports @> '[{"aeratorLocationId": "..."}]'
CREATE INDEX IF NOT EXISTS idx_starter_v2_ports_jsonb
    ON iot.starter_v2 USING GIN (ports);

-- ---------------------------------------------------------------------------
-- Port-level rows (one row per entry in the packet's "ports" array)
-- ---------------------------------------------------------------------------
-- Starter-level context (device_id, epoch, voltage, vtg_fault, farm_id) is
-- denormalised onto each port row so aerator queries do not need to join back
-- to iot.starter_v2.
CREATE TABLE IF NOT EXISTS iot.starter_v2_ports (
    id                      BIGSERIAL,

    -- starter context, denormalised onto every port row
    device_id               VARCHAR NOT NULL,
    starter_location_id     VARCHAR,
    farm_id                 VARCHAR,
    epoch                   BIGINT NOT NULL,
    epoch_date              TIMESTAMPTZ NOT NULL,
    frame_type              VARCHAR,
    fw_version              VARCHAR,
    rssi                    INTEGER,
    vtg_fault               INTEGER,
    voltage                 NUMERIC,
    total_hp                NUMERIC,
    no_dio                  BOOLEAN,

    -- port payload
    port                    INTEGER,
    aerator_location_id     VARCHAR,
    pond_id                 VARCHAR,
    mode                    INTEGER,
    on_off_state            INTEGER,
    current                 NUMERIC,
    current_fault           INTEGER,
    low_current_warning     INTEGER,
    port_operated           INTEGER,

    created_at              TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id, epoch_date)
);

SELECT create_hypertable(
    'iot.starter_v2_ports',
    'epoch_date',
    if_not_exists => TRUE
);

CREATE INDEX IF NOT EXISTS idx_starter_v2_ports_aerator_epoch
    ON iot.starter_v2_ports (aerator_location_id, epoch_date DESC);

CREATE INDEX IF NOT EXISTS idx_starter_v2_ports_pond_epoch
    ON iot.starter_v2_ports (pond_id, epoch_date DESC);

CREATE INDEX IF NOT EXISTS idx_starter_v2_ports_device_epoch
    ON iot.starter_v2_ports (device_id, epoch_date DESC);

CREATE INDEX IF NOT EXISTS idx_starter_v2_ports_farm_epoch
    ON iot.starter_v2_ports (farm_id, epoch_date DESC);
