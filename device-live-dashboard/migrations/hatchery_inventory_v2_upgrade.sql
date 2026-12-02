-- ============================================================
-- hatchery_inventory V2 UPGRADE  (incremental, for an EXISTING DB with data)
--
-- Run this top-to-bottom on a database that already has the V1
-- hatchery inventory schema. It is the incremental counterpart to
-- hatchery_inventory_v2.sql (which is the fresh CREATE-from-scratch version
-- and would ERROR here because the tables already exist).
--
-- Brings an existing DB up to V2:
--   1. Adds brand_id (+ composite unique + FK) to chemicals and probiotics
--   2. Creates the new hatchery.algae_chemicals master table
--   3. Seeds algae_chemicals from the chemicals referenced by algae inventory
--   4. Repoints algae_chemical_inventory.chemical_id FK -> algae_chemicals
--
-- Safe to re-run: guarded with IF NOT EXISTS / IF EXISTS / ON CONFLICT.
-- Wrapped in a single transaction — all-or-nothing.
--
-- NOTE on the DROP CONSTRAINT steps: Postgres auto-names a single-column
-- `name varchar UNIQUE` as <table>_name_key. If your DB used a different
-- name the DROP silently does nothing and you'd be left with BOTH the old
-- and new unique constraints. Verify first with:
--   SELECT conname, pg_get_constraintdef(oid)
--   FROM pg_constraint
--   WHERE conrelid IN ('hatchery.chemicals'::regclass,
--                      'hatchery.probiotics'::regclass,
--                      'hatchery.algae_chemical_inventory'::regclass);
-- ============================================================

BEGIN;

-- ------------------------------------------------------------
-- 1. chemicals: add brand_id, swap unique(name) -> unique(brand_id, name), add brand FK
-- ------------------------------------------------------------
ALTER TABLE hatchery.chemicals
    ADD COLUMN IF NOT EXISTS brand_id int4;

ALTER TABLE hatchery.chemicals
    DROP CONSTRAINT IF EXISTS chemicals_name_key;

ALTER TABLE hatchery.chemicals
    DROP CONSTRAINT IF EXISTS chemicals_brand_id_name_key;
ALTER TABLE hatchery.chemicals
    ADD CONSTRAINT chemicals_brand_id_name_key UNIQUE (brand_id, name);

ALTER TABLE hatchery.chemicals
    DROP CONSTRAINT IF EXISTS fk_chemicals_brand;
ALTER TABLE hatchery.chemicals
    ADD CONSTRAINT fk_chemicals_brand
        FOREIGN KEY (brand_id) REFERENCES hatchery.brands(id);

-- ------------------------------------------------------------
-- 2. probiotics: same changes
-- ------------------------------------------------------------
ALTER TABLE hatchery.probiotics
    ADD COLUMN IF NOT EXISTS brand_id int4;

ALTER TABLE hatchery.probiotics
    DROP CONSTRAINT IF EXISTS probiotics_name_key;

ALTER TABLE hatchery.probiotics
    DROP CONSTRAINT IF EXISTS probiotics_brand_id_name_key;
ALTER TABLE hatchery.probiotics
    ADD CONSTRAINT probiotics_brand_id_name_key UNIQUE (brand_id, name);

ALTER TABLE hatchery.probiotics
    DROP CONSTRAINT IF EXISTS fk_probiotics_brand;
ALTER TABLE hatchery.probiotics
    ADD CONSTRAINT fk_probiotics_brand
        FOREIGN KEY (brand_id) REFERENCES hatchery.brands(id);

-- ------------------------------------------------------------
-- 3. Create the new algae_chemicals master table
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS hatchery.algae_chemicals (
    id serial4 PRIMARY KEY,
    brand_id int4,
    name varchar NOT NULL,
    uom_id int4 NOT NULL,
    created_at timestamptz DEFAULT now(),
    updated_at timestamptz DEFAULT now(),

    CONSTRAINT algae_chemicals_brand_id_name_key UNIQUE (brand_id, name),

    CONSTRAINT fk_algae_chemicals_brand
        FOREIGN KEY (brand_id)
        REFERENCES hatchery.brands(id),

    CONSTRAINT fk_algae_chemicals_uom
        FOREIGN KEY (uom_id)
        REFERENCES hatchery.uom(id)
);

-- ------------------------------------------------------------
-- 4. Seed algae_chemicals from the chemicals that algae inventory references.
--    Same-DB copy; ids preserved so existing chemical_id values stay valid.
--    brand_id is intentionally omitted (defaults to NULL).
-- ------------------------------------------------------------
INSERT INTO hatchery.algae_chemicals (id, name, uom_id, created_at, updated_at)
SELECT c.id, c.name, c.uom_id, c.created_at, c.updated_at
FROM hatchery.chemicals c
WHERE c.id IN (SELECT DISTINCT chemical_id FROM hatchery.algae_chemical_inventory)
ON CONFLICT (id) DO NOTHING;

-- keep the serial sequence ahead of any copied ids
SELECT setval(
    pg_get_serial_sequence('hatchery.algae_chemicals', 'id'),
    COALESCE((SELECT MAX(id) FROM hatchery.algae_chemicals), 1)
);

-- ------------------------------------------------------------
-- 5. Repoint algae_chemical_inventory.chemical_id FK -> algae_chemicals
--    (was referencing hatchery.chemicals in V1)
-- ------------------------------------------------------------
ALTER TABLE hatchery.algae_chemical_inventory
    DROP CONSTRAINT IF EXISTS fk_algae_chemical_inventory_chemical;

ALTER TABLE hatchery.algae_chemical_inventory
    ADD CONSTRAINT fk_algae_chemical_inventory_chemical
        FOREIGN KEY (chemical_id) REFERENCES hatchery.algae_chemicals(id);

COMMIT;
