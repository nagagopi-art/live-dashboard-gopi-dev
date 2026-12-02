-- Throws captured from the mobile app: one row per location+pond+date.
-- abw is DERIVED, not supplied: throw_weight is stored in kg (as shown in the UI),
-- so abw (grams per piece) = (throw_weight * 1000) / throw_count.
CREATE TABLE IF NOT EXISTS bo.throws (
    id            bigserial PRIMARY KEY,
    farm_id       varchar NOT NULL,
    pond_id       varchar NOT NULL,
    location      varchar NOT NULL,
    pond_name     varchar,
    -- who recorded the throw; resolved by the authenticateUser middleware from the
    -- displaydeviceid header. Required: the max-6-per-user-per-day cap keys on user_id.
    user_id       varchar NOT NULL,
    -- denormalised for display, so listing throws needs no Neo4j user lookup
    user_name     varchar,
    throw_count   numeric NOT NULL DEFAULT 0,
    throw_weight  numeric NOT NULL DEFAULT 0,
    abw           numeric          DEFAULT 0,
    date          date    NOT NULL,
    created_at    timestamptz DEFAULT current_timestamp,
    updated_at    timestamptz DEFAULT current_timestamp,
    -- one row per farm+pond+location per day; a repeat POST is rejected as a duplicate
    CONSTRAINT throws_unique_farm_pond_location_date UNIQUE (farm_id, pond_id, location, date)
);

CREATE INDEX IF NOT EXISTS idx_throws_farm_date ON bo.throws (farm_id, date);
CREATE INDEX IF NOT EXISTS idx_throws_pond_date ON bo.throws (pond_id, date);
-- backs the per-user daily cap check on every insert (max 8 throws per pond per day)
CREATE INDEX IF NOT EXISTS idx_throws_user_date ON bo.throws (user_id, date);

-- throw_weight is optional: NULL = not weighed. ABW is pooled only over throws
-- that have both weight and count; pieces/m2 still uses every throw's count.
ALTER TABLE bo.throws ALTER COLUMN throw_weight DROP NOT NULL;
ALTER TABLE bo.throws ALTER COLUMN throw_weight DROP DEFAULT;
