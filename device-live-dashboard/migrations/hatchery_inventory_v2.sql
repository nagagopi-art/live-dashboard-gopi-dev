-- ============================================================
-- hatchery_inventory V2  —  FRESH create-from-scratch schema.
--
-- Use this ONLY on a brand-new / empty database. Every statement here is
-- CREATE TABLE, so running it against a DB that already has these tables
-- will ERROR ("relation already exists").
--
-- To upgrade an EXISTING DB that already has data, run the incremental
-- counterpart instead:  hatchery_inventory_v2_upgrade.sql
-- ============================================================

-- =========================
-- MASTER DATA TABLES
-- =========================

CREATE TABLE hatchery.brands (
    id serial4 PRIMARY KEY,
    name varchar NOT NULL UNIQUE,
    created_at timestamptz DEFAULT now(),
    updated_at timestamptz DEFAULT now()
);

CREATE TABLE hatchery.uom (
    id serial4 PRIMARY KEY,
    name varchar NOT NULL,
    symbol varchar NOT NULL UNIQUE,
    created_at timestamptz DEFAULT now(),
    updated_at timestamptz DEFAULT now()
);

CREATE TABLE hatchery.feed_types (
    id serial4 PRIMARY KEY,
    brand_id int4,
    name varchar NOT NULL,
    uom_id int4 NOT NULL,
    created_at timestamptz DEFAULT now(),
    updated_at timestamptz DEFAULT now(),

    CONSTRAINT feed_types_brand_id_name_key UNIQUE (brand_id, name),

    CONSTRAINT fk_feed_types_brand
        FOREIGN KEY (brand_id)
        REFERENCES hatchery.brands(id),

    CONSTRAINT fk_feed_types_uom
        FOREIGN KEY (uom_id)
        REFERENCES hatchery.uom(id)
);

CREATE TABLE hatchery.chemicals (
    id serial4 PRIMARY KEY,
    brand_id int4,
    name varchar NOT NULL,
    uom_id int4 NOT NULL,
    created_at timestamptz DEFAULT now(),
    updated_at timestamptz DEFAULT now(),

    CONSTRAINT chemicals_brand_id_name_key UNIQUE (brand_id, name),

    CONSTRAINT fk_chemicals_brand
        FOREIGN KEY (brand_id)
        REFERENCES hatchery.brands(id),

    CONSTRAINT fk_chemicals_uom
        FOREIGN KEY (uom_id)
        REFERENCES hatchery.uom(id)
);

CREATE TABLE hatchery.algae_chemicals (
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

CREATE TABLE hatchery.probiotics (
    id serial4 PRIMARY KEY,
    brand_id int4,
    name varchar NOT NULL,
    uom_id int4,
    created_at timestamptz DEFAULT now(),
    updated_at timestamptz DEFAULT now(),

    CONSTRAINT probiotics_brand_id_name_key UNIQUE (brand_id, name),

    CONSTRAINT fk_probiotics_brand
        FOREIGN KEY (brand_id)
        REFERENCES hatchery.brands(id),

    CONSTRAINT fk_probiotics_uom
        FOREIGN KEY (uom_id)
        REFERENCES hatchery.uom(id)
);

-- =========================
-- INVENTORY TABLES
-- =========================

CREATE TABLE hatchery.feed_inventory (
    id serial4 PRIMARY KEY,
    item_code varchar NOT NULL UNIQUE,
    date date NOT NULL,
    feed_type_id int4 NOT NULL,
    uom_id int4 NOT NULL,
    quantity numeric(12,2),
    consumed_quantity numeric(12,2) DEFAULT 0,
    status varchar DEFAULT 'ACTIVE',
    created_at timestamptz DEFAULT now(),
    updated_at timestamptz DEFAULT now(),

    CONSTRAINT fk_feed_inventory_feed_type
        FOREIGN KEY (feed_type_id)
        REFERENCES hatchery.feed_types(id),

    CONSTRAINT fk_feed_inventory_uom
        FOREIGN KEY (uom_id)
        REFERENCES hatchery.uom(id)
);

CREATE TABLE hatchery.algae_chemical_inventory (
    id serial4 PRIMARY KEY,
    item_code varchar NOT NULL UNIQUE,
    date date NOT NULL,
    chemical_id int4 NOT NULL,
    uom_id int4 NOT NULL,
    grade varchar,
    quantity numeric(12,2),
    consumed_quantity numeric(12,2) DEFAULT 0,
    status varchar DEFAULT 'ACTIVE',
    created_at timestamptz DEFAULT now(),
    updated_at timestamptz DEFAULT now(),

    CONSTRAINT fk_algae_chemical_inventory_chemical
        FOREIGN KEY (chemical_id)
        REFERENCES hatchery.algae_chemicals(id),

    CONSTRAINT fk_algae_chemical_inventory_uom
        FOREIGN KEY (uom_id)
        REFERENCES hatchery.uom(id)
);

CREATE TABLE hatchery.probiotics_inventory (
    id serial4 PRIMARY KEY,
    item_code varchar NOT NULL UNIQUE,
    date date NOT NULL,
    probiotic_id int4 NOT NULL,
    uom_id int4 NOT NULL,
    quantity numeric(12,2),
    consumed_quantity numeric(12,2) DEFAULT 0,
    status varchar DEFAULT 'ACTIVE',
    created_at timestamptz DEFAULT now(),
    updated_at timestamptz DEFAULT now(),

    CONSTRAINT fk_probiotics_inventory_probiotic
        FOREIGN KEY (probiotic_id)
        REFERENCES hatchery.probiotics(id),

    CONSTRAINT fk_probiotics_inventory_uom
        FOREIGN KEY (uom_id)
        REFERENCES hatchery.uom(id)
);

CREATE TABLE hatchery.chemicals_inventory (
    id serial4 PRIMARY KEY,
    item_code varchar NOT NULL UNIQUE,
    date date NOT NULL,
    chemical_id int4 NOT NULL,
    uom_id int4 NOT NULL,
    quantity numeric(12,2),
    consumed_quantity numeric(12,2) DEFAULT 0,
    status varchar DEFAULT 'ACTIVE',
    created_at timestamptz DEFAULT now(),
    updated_at timestamptz DEFAULT now(),

    CONSTRAINT fk_chemicals_inventory_chemical
        FOREIGN KEY (chemical_id)
        REFERENCES hatchery.chemicals(id),

    CONSTRAINT fk_chemicals_inventory_uom
        FOREIGN KEY (uom_id)
        REFERENCES hatchery.uom(id)
);

-- =========================
-- USAGE TABLES
-- item_code is FK to respective inventory table (unique there)
-- Unique on (tank_id, date, item_code) — one entry per item per tank per day
-- =========================

CREATE TABLE hatchery.feed_usage (
    id serial4 PRIMARY KEY,
    date date NOT NULL,
    tank_id varchar NOT NULL,
    tank_name varchar NOT NULL,
    item_code varchar NOT NULL,
    item_name varchar NOT NULL,
    quantity_used numeric(12,2) NOT NULL CHECK (quantity_used > 0),
    created_at timestamptz DEFAULT now(),
    updated_at timestamptz DEFAULT now(),

    CONSTRAINT uq_feed_usage_tank_date_item UNIQUE (tank_id, date, item_code),

    CONSTRAINT fk_feed_usage_item_code
        FOREIGN KEY (item_code)
        REFERENCES hatchery.feed_inventory(item_code)
);

CREATE TABLE hatchery.chemical_usage (
    id serial4 PRIMARY KEY,
    date date NOT NULL,
    tank_id varchar NOT NULL,
    tank_name varchar NOT NULL,
    item_code varchar NOT NULL,
    item_name varchar NOT NULL,
    quantity_used numeric(12,2) NOT NULL CHECK (quantity_used > 0),
    created_at timestamptz DEFAULT now(),
    updated_at timestamptz DEFAULT now(),

    CONSTRAINT uq_chemical_usage_tank_date_item UNIQUE (tank_id, date, item_code),

    CONSTRAINT fk_chemical_usage_item_code
        FOREIGN KEY (item_code)
        REFERENCES hatchery.chemicals_inventory(item_code)
);

CREATE TABLE hatchery.algae_chemical_usage (
    id serial4 PRIMARY KEY,
    date date NOT NULL,
    tank_id varchar NOT NULL,
    tank_name varchar NOT NULL,
    item_code varchar NOT NULL,
    item_name varchar NOT NULL,
    quantity_used numeric(12,2) NOT NULL CHECK (quantity_used > 0),
    created_at timestamptz DEFAULT now(),
    updated_at timestamptz DEFAULT now(),

    CONSTRAINT uq_algae_chemical_usage_tank_date_item UNIQUE (tank_id, date, item_code),

    CONSTRAINT fk_algae_chemical_usage_item_code
        FOREIGN KEY (item_code)
        REFERENCES hatchery.algae_chemical_inventory(item_code)
);

CREATE TABLE hatchery.probiotic_usage (
    id serial4 PRIMARY KEY,
    date date NOT NULL,
    tank_id varchar NOT NULL,
    tank_name varchar NOT NULL,
    item_code varchar NOT NULL,
    item_name varchar NOT NULL,
    quantity_used numeric(12,2) NOT NULL CHECK (quantity_used > 0),
    created_at timestamptz DEFAULT now(),
    updated_at timestamptz DEFAULT now(),

    CONSTRAINT uq_probiotic_usage_tank_date_item UNIQUE (tank_id, date, item_code),

    CONSTRAINT fk_probiotic_usage_item_code
        FOREIGN KEY (item_code)
        REFERENCES hatchery.probiotics_inventory(item_code)
);

-- =========================
-- POP COUNT TABLE
-- =========================

CREATE TABLE hatchery.pop_count (
    id serial4 PRIMARY KEY,
    date date NOT NULL,
    tank_id varchar NOT NULL,
    tank_name varchar NOT NULL,
    quantity int4 NOT NULL,
    sample_weight_1 numeric(12,4),
    sample_weight_2 numeric(12,4),
    created_at timestamptz DEFAULT now(),
    updated_at timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pop_count_tank_id ON hatchery.pop_count(tank_id);
CREATE INDEX IF NOT EXISTS idx_pop_count_date    ON hatchery.pop_count(date DESC);

-- =========================
-- INDEXES — INVENTORY
-- =========================

-- feed_inventory
CREATE INDEX IF NOT EXISTS idx_feed_inv_status_created       ON hatchery.feed_inventory(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_feed_inv_feed_type_id         ON hatchery.feed_inventory(feed_type_id);
CREATE INDEX IF NOT EXISTS idx_feed_inv_uom_id               ON hatchery.feed_inventory(uom_id);

-- algae_chemical_inventory
CREATE INDEX IF NOT EXISTS idx_algae_chem_inv_status_created ON hatchery.algae_chemical_inventory(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_algae_chem_inv_chemical_id    ON hatchery.algae_chemical_inventory(chemical_id);
CREATE INDEX IF NOT EXISTS idx_algae_chem_inv_uom_id         ON hatchery.algae_chemical_inventory(uom_id);

-- probiotics_inventory
CREATE INDEX IF NOT EXISTS idx_probiotics_inv_status_created ON hatchery.probiotics_inventory(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_probiotics_inv_probiotic_id   ON hatchery.probiotics_inventory(probiotic_id);
CREATE INDEX IF NOT EXISTS idx_probiotics_inv_uom_id         ON hatchery.probiotics_inventory(uom_id);

-- chemicals_inventory
CREATE INDEX IF NOT EXISTS idx_chemicals_inv_status_created  ON hatchery.chemicals_inventory(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_chemicals_inv_chemical_id     ON hatchery.chemicals_inventory(chemical_id);
CREATE INDEX IF NOT EXISTS idx_chemicals_inv_uom_id          ON hatchery.chemicals_inventory(uom_id);

-- =========================
-- INDEXES — USAGE
-- NOTE: UNIQUE (tank_id, date, item_code) already covers:
--   WHERE tank_id = $1  and  WHERE tank_id = $1 AND date = $1
-- =========================

-- feed_usage
CREATE INDEX IF NOT EXISTS idx_feed_usage_date               ON hatchery.feed_usage(date DESC);
CREATE INDEX IF NOT EXISTS idx_feed_usage_item_code          ON hatchery.feed_usage(item_code);

-- chemical_usage
CREATE INDEX IF NOT EXISTS idx_chemical_usage_date           ON hatchery.chemical_usage(date DESC);
CREATE INDEX IF NOT EXISTS idx_chemical_usage_item_code      ON hatchery.chemical_usage(item_code);

-- algae_chemical_usage
CREATE INDEX IF NOT EXISTS idx_algae_chem_usage_date         ON hatchery.algae_chemical_usage(date DESC);
CREATE INDEX IF NOT EXISTS idx_algae_chem_usage_item_code    ON hatchery.algae_chemical_usage(item_code);

-- probiotic_usage
CREATE INDEX IF NOT EXISTS idx_probiotic_usage_date          ON hatchery.probiotic_usage(date DESC);
CREATE INDEX IF NOT EXISTS idx_probiotic_usage_item_code     ON hatchery.probiotic_usage(item_code);
