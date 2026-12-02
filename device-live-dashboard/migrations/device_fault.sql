-- =============================================================================
-- Device faults (starter + aerator) derived directly from starter packet codes.
--   - fault_type = 'starter'  → from packet vtgFault (per device)
--   - fault_type = 'aerator'  → from packet currentFaults[i] (per aerator location)
--
-- Dedup rule (per location/device, ANY fault): while a fault is "open", repeat
-- packets do NOT create new rows. A packet reporting code 0 resolves the open fault.
-- A partial unique index enforces "only one OPEN fault per entity".
-- =============================================================================

CREATE TABLE IF NOT EXISTS bo.device_fault (
    id            BIGSERIAL    PRIMARY KEY,
    fault_type    VARCHAR(16)  NOT NULL,            -- 'starter' | 'aerator'
    device_id     VARCHAR      NOT NULL,            -- starter deviceId
    location_id   VARCHAR      NULL,                -- aerator location id (null for starter)
    pond_id       VARCHAR      NULL,
    pond_name     VARCHAR      NULL,
    location_name VARCHAR      NULL,                -- aerator name (null for starter)
    farm_id       VARCHAR      NULL,
    farm_name     VARCHAR      NULL,
    fault_code    INTEGER      NOT NULL,            -- the non-zero code from the packet
    fault_name    VARCHAR      NULL,                -- human label for the code
    status        VARCHAR(16)  NOT NULL DEFAULT 'open',  -- 'open' | 'resolved'
    epoch         BIGINT       NULL,
    epoch_date    TIMESTAMPTZ  NULL,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    resolved_at   TIMESTAMPTZ  NULL
);

-- Only ONE open aerator fault per location at a time (dedup for aerators).
CREATE UNIQUE INDEX IF NOT EXISTS uq_device_fault_open_aerator
    ON bo.device_fault (location_id)
    WHERE status = 'open' AND fault_type = 'aerator';

-- Only ONE open starter fault per device at a time (dedup for starters).
CREATE UNIQUE INDEX IF NOT EXISTS uq_device_fault_open_starter
    ON bo.device_fault (device_id)
    WHERE status = 'open' AND fault_type = 'starter';

CREATE INDEX IF NOT EXISTS idx_device_fault_farm_id  ON bo.device_fault (farm_id);
CREATE INDEX IF NOT EXISTS idx_device_fault_status   ON bo.device_fault (status);
CREATE INDEX IF NOT EXISTS idx_device_fault_created  ON bo.device_fault (created_at);
