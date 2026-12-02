DROP TABLE IF EXISTS bo.pond_mortality;

CREATE TABLE bo.pond_mortality (
    id                    bigserial PRIMARY KEY,
    crop_id               varchar,
    pond_id               varchar NOT NULL,
    pond_name             varchar,
    acres                 numeric  DEFAULT 0,
    stocking              numeric  DEFAULT 0,
    doc                   numeric  DEFAULT 0,
    abw                   numeric  DEFAULT 0,
    fcr                   numeric  DEFAULT 0,
    biomass               numeric  DEFAULT 0,
    checktray_count       numeric  DEFAULT 0,
    shrimp_weight         numeric  DEFAULT 0,
    dead_piece_count      numeric  DEFAULT 0,
    total_dead_piece      numeric  DEFAULT 0,
    daily_mortality_pct   numeric  DEFAULT 0,
    observation_date      date     NOT NULL,
    created_at            timestamptz DEFAULT current_timestamp,
    updated_at            timestamptz DEFAULT current_timestamp,
    -- one row per pond per observation day; repeat posts UPDATE this row
    CONSTRAINT pond_mortality_unique_pond_date UNIQUE (pond_id, observation_date)
);

CREATE INDEX idx_pond_mortality_crop      ON bo.pond_mortality (crop_id);
CREATE INDEX idx_pond_mortality_pond_date ON bo.pond_mortality (pond_id, observation_date);
