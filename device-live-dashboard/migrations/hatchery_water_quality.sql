-- ============================================================
-- hatchery.water_quality — per-tank PH / AMMONIA (AM & PM) readings
--
-- One row per (tank, date). A POST saves readings for one or more tanks of a
-- section for a given date. All four reading columns are optional so partial
-- data can be sent (e.g. AM values in the morning, PM values in the evening).
--
-- UNIQUE (tank_id, date) makes each tank's daily reading idempotent: a repeat
-- POST for the same tank/date upserts that row (the API only overwrites the
-- fields actually sent, keeping previously saved values).
--
-- Safe to re-run: guarded with IF NOT EXISTS. Single transaction.
-- ============================================================

BEGIN;

CREATE TABLE IF NOT EXISTS hatchery.water_quality (
    id           serial4 PRIMARY KEY,
    date         date    NOT NULL,
    section_id   varchar NOT NULL,
    section_name varchar,
    tank_id      varchar NOT NULL,
    tank_name    varchar,
    ph_am        numeric(12,4),
    ph_pm        numeric(12,4),
    ammonia_am   numeric(12,4),
    ammonia_pm   numeric(12,4),
    created_at   timestamptz DEFAULT now(),
    updated_at   timestamptz DEFAULT now(),
    CONSTRAINT uq_water_quality_tank_date UNIQUE (tank_id, date)
);

CREATE INDEX IF NOT EXISTS idx_water_quality_section_date
    ON hatchery.water_quality (section_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_water_quality_date
    ON hatchery.water_quality (date DESC);

COMMIT;
