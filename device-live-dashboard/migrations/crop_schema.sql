CREATE SCHEMA IF NOT EXISTS crop;

CREATE TABLE crop.crop (
    id                      VARCHAR PRIMARY KEY,
    name                    VARCHAR NOT NULL,
    pond_id                 VARCHAR,
    pond_name               VARCHAR,
    sector_id               VARCHAR,
    sector_name             VARCHAR,
    farm_id                 VARCHAR,
    farm_name               VARCHAR,
    genetic_code            VARCHAR,
    genetic_name            VARCHAR,
    batch_number            INTEGER,
    laboratory              VARCHAR,
    status                  VARCHAR NOT NULL DEFAULT 'ACTIVE',
    previous_crop_status    VARCHAR,
    harvest_requested       BOOLEAN DEFAULT FALSE,
    hatchery_session_id     VARCHAR,
    created_at              TIMESTAMPTZ,
    updated_at              TIMESTAMPTZ,
    ended_on                TIMESTAMPTZ
);

CREATE TABLE crop.stocking (
    id                        VARCHAR PRIMARY KEY,
    crop_id                   VARCHAR NOT NULL REFERENCES crop.crop(id),
    name                      VARCHAR,
    stocking_date             TIMESTAMPTZ,
    total_transferred_count   BIGINT DEFAULT 0,
    total_transferred_weight  NUMERIC DEFAULT 0,
    average_abw               NUMERIC DEFAULT 0,
    units                     VARCHAR,
    is_direct_stocking        BOOLEAN DEFAULT TRUE,
    hectares                  NUMERIC,
    shifted_from_pond_id      VARCHAR,
    shifted_from_crop_id      VARCHAR REFERENCES crop.crop(id),
    created_at                TIMESTAMPTZ,
    updated_at                TIMESTAMPTZ
);

CREATE TABLE crop.harvest (
    id                    VARCHAR PRIMARY KEY,
    crop_id               VARCHAR NOT NULL REFERENCES crop.crop(id),
    name                  VARCHAR,
    harvested_type        VARCHAR,
    harvested_weight      NUMERIC,
    harvested_shrimp      BIGINT,
    abw                   NUMERIC,
    fcr                   NUMERIC,
    survival_rate         NUMERIC,
    tcf                   NUMERIC,
    date                  DATE,
    created_date_time     TIMESTAMPTZ,
    attached_vehicle      VARCHAR,
    gps_location          VARCHAR,
    image_id              VARCHAR,
    image_url             TEXT,
    remarks               TEXT,
    size_variation        JSONB,
    created_at            TIMESTAMPTZ,
    updated_at            TIMESTAMPTZ
);

CREATE TABLE crop.netting (
    id                  VARCHAR PRIMARY KEY,
    crop_id             VARCHAR NOT NULL REFERENCES crop.crop(id),
    date                VARCHAR,
    abw                 NUMERIC,
    sample_weight       NUMERIC,
    count               INTEGER,
    doc                 INTEGER,
    awg                 NUMERIC,
    biomass             NUMERIC,
    survival_rate       NUMERIC,
    survival_number     NUMERIC,
    tcf                 NUMERIC,
    fcr                 NUMERIC,
    weekly_biomass      NUMERIC,
    weekly_tcf          NUMERIC,
    weekly_awg          NUMERIC,
    weekly_fcr          NUMERIC,
    netting_img_url     TEXT,
    img_urls            TEXT,
    gps_location        VARCHAR,
    created_from        VARCHAR,
    created_date_time   BIGINT,
    created_at          TIMESTAMPTZ,
    updated_at          TIMESTAMPTZ
);

CREATE TABLE crop.shifting (
    id                  VARCHAR PRIMARY KEY,
    crop_id             VARCHAR NOT NULL REFERENCES crop.crop(id),
    from_pond_id        VARCHAR,
    to_pond_id          VARCHAR,
    from_crop_id        VARCHAR,
    transferred_count   NUMERIC,
    transferred_weight  NUMERIC,
    created_at          TIMESTAMPTZ,
    updated_at          TIMESTAMPTZ
);

CREATE OR REPLACE VIEW crop.crop_summary AS
WITH latest_harvest AS (
    SELECT DISTINCT ON (crop_id) *
    FROM crop.harvest
    ORDER BY crop_id, created_date_time DESC NULLS LAST
),
latest_netting AS (
    SELECT DISTINCT ON (crop_id) *
    FROM crop.netting
    ORDER BY crop_id, created_at DESC NULLS LAST, created_date_time DESC NULLS LAST
)
SELECT
    c.id                            AS crop_id,
    c.name                          AS crop_name,
    c.batch_number,
    c.genetic_code,
    c.genetic_name,
    c.laboratory,
    c.status                        AS crop_status,
    c.previous_crop_status,
    c.harvest_requested,
    c.hatchery_session_id,
    c.created_at,
    c.updated_at,
    c.ended_on,

    c.pond_id,
    c.pond_name,
    c.sector_id,
    c.sector_name,
    c.farm_id,
    c.farm_name,

    s.id                            AS stocking_id,
    s.name                          AS stocking_name,
    s.stocking_date,
    s.total_transferred_count,
    s.total_transferred_weight,
    s.average_abw                   AS stocking_average_abw,
    s.units                         AS stocking_units,
    s.is_direct_stocking,
    s.hectares                      AS stocking_hectares,
    s.shifted_from_pond_id,
    s.shifted_from_crop_id,

    lh.id                           AS latest_harvest_id,
    lh.name                         AS latest_harvest_name,
    lh.harvested_type               AS "harvestedType",
    lh.date                         AS latest_harvest_date,
    lh.created_date_time            AS latest_harvest_timestamp,
    lh.harvested_weight             AS "harvestedWeight",
    lh.harvested_shrimp             AS "harvestedShrimp",
    lh.abw                          AS latest_harvest_abw,
    lh.fcr                          AS latest_harvest_fcr,
    lh.survival_rate                AS latest_harvest_survival_rate,
    lh.tcf                          AS latest_harvest_tcf,
    lh.attached_vehicle             AS "attachedVehicle",
    lh.gps_location                 AS "gpsLocation",
    lh.image_url                    AS "imageUrl",
    lh.remarks                      AS latest_harvest_remarks,

    ln.id                           AS latest_netting_id,
    ln.date                         AS latest_netting_date,
    ln.abw                          AS latest_netting_abw,
    ln.awg                          AS latest_netting_awg,
    ln.biomass                      AS latest_netting_biomass,
    ln.survival_rate                AS latest_netting_survival_rate,
    ln.fcr                          AS latest_netting_fcr,
    ln.tcf                          AS latest_netting_tcf,
    ln.doc                          AS latest_doc

FROM crop.crop c
LEFT JOIN crop.stocking    s   ON s.crop_id  = c.id
LEFT JOIN latest_harvest   lh  ON lh.crop_id = c.id
LEFT JOIN latest_netting   ln  ON ln.crop_id = c.id;

-- INDEXES

CREATE INDEX idx_crop_pond_id         ON crop.crop(pond_id);
CREATE INDEX idx_crop_sector_id       ON crop.crop(sector_id);
CREATE INDEX idx_crop_farm_id         ON crop.crop(farm_id);
CREATE INDEX idx_crop_status          ON crop.crop(status);
CREATE INDEX idx_crop_pond_status     ON crop.crop(pond_id, status);
CREATE INDEX idx_crop_ended_on        ON crop.crop(ended_on);

CREATE INDEX idx_stocking_crop_id     ON crop.stocking(crop_id);
CREATE INDEX idx_stocking_date        ON crop.stocking(stocking_date DESC NULLS LAST);
CREATE INDEX idx_stocking_from_crop   ON crop.stocking(shifted_from_crop_id);

CREATE INDEX idx_harvest_crop_id      ON crop.harvest(crop_id);
CREATE INDEX idx_harvest_crop_date    ON crop.harvest(crop_id, created_date_time DESC NULLS LAST);
CREATE INDEX idx_harvest_type         ON crop.harvest(crop_id, harvested_type);
CREATE INDEX idx_harvest_date         ON crop.harvest(date DESC NULLS LAST);

CREATE INDEX idx_netting_crop_id      ON crop.netting(crop_id);
CREATE INDEX idx_netting_crop_created ON crop.netting(crop_id, created_at DESC NULLS LAST);

CREATE INDEX idx_shifting_crop_id     ON crop.shifting(crop_id);
