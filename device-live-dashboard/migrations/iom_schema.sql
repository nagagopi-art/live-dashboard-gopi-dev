-- IoT Monitoring (iom) schema
-- Migrates alarm types, findings, and solutions from bo schema into a dedicated iom schema

CREATE SCHEMA IF NOT EXISTS iom;

-- alarm_types: mirrors bo.alarms with a renamed table to reflect its role as a lookup/master table
CREATE TABLE IF NOT EXISTS iom.alarm_types (
    id           BIGSERIAL PRIMARY KEY,
    alarm_code   VARCHAR(100) UNIQUE NOT NULL,
    alarm_name   VARCHAR(255) NOT NULL,
    severity     VARCHAR(20)  NOT NULL,
    sensor_type  VARCHAR(50)  NOT NULL DEFAULT 'feeder',
    is_active    BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at   TIMESTAMP    NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS iom.findings (
    id            BIGSERIAL PRIMARY KEY,
    alarm_type_id BIGINT       NOT NULL REFERENCES iom.alarm_types(id) ON DELETE CASCADE,
    finding_text  VARCHAR(500) NOT NULL,
    created_at    TIMESTAMP    NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS iom.solutions (
    id            BIGSERIAL PRIMARY KEY,
    alarm_type_id BIGINT       NOT NULL REFERENCES iom.alarm_types(id) ON DELETE CASCADE,
    solution_text VARCHAR(500) NOT NULL,
    created_at    TIMESTAMP    NOT NULL DEFAULT NOW()
);

-- monitoring_alarms: live alarm events raised by IoT devices
CREATE TABLE IF NOT EXISTS iom.monitoring_alarms (
    id                    SERIAL PRIMARY KEY,
    device_id             VARCHAR,
    sensor_type           VARCHAR,
    sensor_location_id    VARCHAR,
    sensor_location_name  VARCHAR,
    farm_id               VARCHAR,
    farm_name             VARCHAR,
    pond_id               VARCHAR,
    pond_name             VARCHAR,
    category              VARCHAR,
    sub_category          VARCHAR,
    alarm_type_id         INTEGER      REFERENCES iom.alarm_types(id),
    alarm_type            VARCHAR,
    severity              VARCHAR,
    alarm_occurred_at     TIMESTAMPTZ,
    fault_value           VARCHAR,
    is_alarm_resolved     BOOLEAN      NOT NULL DEFAULT FALSE,
    date                  DATE,
    created_at            TIMESTAMPTZ  NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE iom.monitoring_alarms ADD COLUMN IF NOT EXISTS date DATE;
ALTER TABLE iom.monitoring_alarms ADD COLUMN IF NOT EXISTS epoch BIGINT;
ALTER TABLE iom.monitoring_alarms ADD COLUMN IF NOT EXISTS alarm_resolved_at TIMESTAMPTZ;
ALTER TABLE iom.monitoring_alarms ADD COLUMN IF NOT EXISTS alarm_data JSONB;

CREATE INDEX IF NOT EXISTS idx_monitoring_alarms_device_id    ON iom.monitoring_alarms (device_id);
CREATE INDEX IF NOT EXISTS idx_monitoring_alarms_farm_id      ON iom.monitoring_alarms (farm_id);
CREATE INDEX IF NOT EXISTS idx_monitoring_alarms_pond_id      ON iom.monitoring_alarms (pond_id);
CREATE INDEX IF NOT EXISTS idx_monitoring_alarms_resolved     ON iom.monitoring_alarms (is_alarm_resolved);
CREATE INDEX IF NOT EXISTS idx_monitoring_alarms_occurred_at  ON iom.monitoring_alarms (alarm_occurred_at DESC);

-- alarm_resolutions: one record per resolved alarm capturing the operator's overall resolution.
-- Multiple findings and solutions are stored in the two child tables below.
CREATE TABLE IF NOT EXISTS iom.alarm_resolutions (
    id                   SERIAL PRIMARY KEY,
    monitoring_alarm_id  INTEGER      NOT NULL UNIQUE REFERENCES iom.monitoring_alarms(id) ON DELETE CASCADE,
    catalog_helpful         VARCHAR(50),
    notes                   TEXT,
    resolution_updated_by   VARCHAR      NOT NULL,
    resolution_updated_at   TIMESTAMPTZ  NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- alarm_resolution_findings: each finding selected or typed by the operator.
-- finding_id is set for catalog picks (green-dot items); custom_finding is set for free-text entries.
CREATE TABLE IF NOT EXISTS iom.alarm_resolution_findings (
    id              SERIAL PRIMARY KEY,
    resolution_id   INTEGER      NOT NULL REFERENCES iom.alarm_resolutions(id) ON DELETE CASCADE,
    finding_id      INTEGER      REFERENCES iom.findings(id),
    custom_finding  VARCHAR(500),
    CONSTRAINT chk_finding_source CHECK (
        (finding_id IS NOT NULL AND custom_finding IS NULL) OR
        (finding_id IS NULL     AND custom_finding IS NOT NULL)
    )
);

-- alarm_resolution_solutions: each solution selected or typed by the operator.
-- solution_id is set for catalog picks; custom_solution is set for free-text entries.
CREATE TABLE IF NOT EXISTS iom.alarm_resolution_solutions (
    id               SERIAL PRIMARY KEY,
    resolution_id    INTEGER      NOT NULL REFERENCES iom.alarm_resolutions(id) ON DELETE CASCADE,
    solution_id      INTEGER      REFERENCES iom.solutions(id),
    custom_solution  VARCHAR(500),
    CONSTRAINT chk_solution_source CHECK (
        (solution_id IS NOT NULL AND custom_solution IS NULL) OR
        (solution_id IS NULL     AND custom_solution IS NOT NULL)
    )
);

-- alarm_resolution_attachments: files (photos, documents) uploaded by the operator during resolution.
-- file_url points to the MinIO object; mime_type and file_size_bytes aid client-side rendering.
CREATE TABLE IF NOT EXISTS iom.alarm_resolution_attachments (
    id               SERIAL PRIMARY KEY,
    resolution_id    INTEGER       NOT NULL REFERENCES iom.alarm_resolutions(id) ON DELETE CASCADE,
    file_name        VARCHAR(255)  NOT NULL,
    file_url         TEXT          NOT NULL,
    uploaded_by      VARCHAR       NOT NULL,
    created_at       TIMESTAMPTZ   NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Drop the existing unique constraint on alarm_code
ALTER TABLE iom.alarm_types
    DROP CONSTRAINT alarm_types_alarm_code_key;

-- Add a composite unique constraint on (alarm_code, sensor_type)
ALTER TABLE iom.alarm_types
    ADD CONSTRAINT alarm_types_alarm_code_sensor_type_key
    UNIQUE (alarm_code, sensor_type);


-- Rename alarm_resolutions columns to disambiguate from monitoring_alarms.alarm_resolved_at
ALTER TABLE iom.alarm_resolutions RENAME COLUMN resolved_by TO resolution_updated_by;
ALTER TABLE iom.alarm_resolutions RENAME COLUMN resolved_at TO resolution_updated_at;

CREATE INDEX IF NOT EXISTS idx_arf_resolution_id ON iom.alarm_resolution_findings   (resolution_id);
CREATE INDEX IF NOT EXISTS idx_ars_resolution_id ON iom.alarm_resolution_solutions  (resolution_id);
CREATE INDEX IF NOT EXISTS idx_ara_resolution_id ON iom.alarm_resolution_attachments(resolution_id);
CREATE INDEX IF NOT EXISTS idx_arf_finding_id    ON iom.alarm_resolution_findings   (finding_id);
CREATE INDEX IF NOT EXISTS idx_ars_solution_id   ON iom.alarm_resolution_solutions  (solution_id);


INSERT INTO iom.alarm_types (alarm_code, alarm_name, severity, sensor_type)
VALUES
    ('SYSTEM', 'System', 'Critical', 'hydrophone'),
    ('COMMUNICATION',   'Communication', 'Warning',  'hydrophone'),
    ('WEAK_SIGNAL',   'Weak Signal', 'Warning',  'hydrophone'),
    ('SOCKET_DISCONNECTED',   'Socket Disconnected',        'Info', 'hydrophone'),
    ('CONFIGURATION', 'Configuration', 'Info', 'hydrophone'),
    ('INTAKE_DETECTION', 'Intake Detection', 'Info', 'hydrophone');


-- Resolution date / epoch / duration for monitoring_alarms. The farm-timezone-local date of
-- occurrence is already stored in the existing `date` column (every writer sets it via
-- formatInTimeZone(alarm_occurred_at, farmTimezone)), so there is no alarm_occurred_date --
-- read `date` for that.
-- alarm_resolved_date : (alarm_resolved_at in the farm's timezone)::date  -- set on resolve
-- alarm_resolved_epoch: EXTRACT(EPOCH FROM alarm_resolved_at)             -- set on resolve
-- duration            : alarm_resolved_epoch - epoch, in seconds          -- set on resolve
-- Timezone is looked up from support.farms.timezone (IANA name), falling back to UTC.
ALTER TABLE iom.monitoring_alarms ADD COLUMN IF NOT EXISTS alarm_resolved_date  DATE;
ALTER TABLE iom.monitoring_alarms ADD COLUMN IF NOT EXISTS alarm_resolved_epoch INTEGER;
ALTER TABLE iom.monitoring_alarms ADD COLUMN IF NOT EXISTS duration INTEGER;

-- closed_via: how the operator says the alarm was actually closed (e.g. "Auto-resolved",
-- "RPC command", "Technician visit", "Farm team"). Free text like catalog_helpful rather than
-- an enum/lookup table, so the UI's option list can grow without a migration.
ALTER TABLE iom.alarm_resolutions ADD COLUMN IF NOT EXISTS closed_via VARCHAR(50);

-- resolved_by: what closed the alarm, set only when it is resolved (NULL while open). 'Automatic' for
-- alarms cleared by the device pipeline / crons (resolveIomMonitoringAlarmsToDB,
-- resolveIomMonitoringAlarmToDB); 'crop_harvest' when POST /api/crop/markHarvest closes every open
-- feeder/feedmon alarm on the harvested crop's pond.
ALTER TABLE iom.monitoring_alarms ADD COLUMN IF NOT EXISTS resolved_by VARCHAR(50);
-- The column was first added with DEFAULT 'automatic', which backfilled every existing row, open ones
-- included. Drop the default and clear it on alarms that are still open.
ALTER TABLE iom.monitoring_alarms ALTER COLUMN resolved_by DROP DEFAULT;
UPDATE iom.monitoring_alarms SET resolved_by = NULL WHERE is_alarm_resolved = false;
UPDATE iom.monitoring_alarms SET resolved_by = 'Automatic' WHERE resolved_by = 'automatic';
