-- ============================================================================
-- 02 — support.root_causes + support.resolutions
-- ============================================================================
-- Per-product-type master lists of root causes and applied resolutions.
--
-- Each product type keeps its own vocabulary: the root causes that make sense
-- for 'Planner' are not the ones that make sense for 'FeedMonHW'. The two lists
-- are INDEPENDENT — any root cause may be paired with any resolution belonging
-- to the same product type.
--
-- Selection on a ticket is LIST-ONLY. A cause or resolution that is not in the
-- master cannot be recorded; it has to be created here first and is then
-- available to select. resolveMasterEntry() in
-- interfaces/db/support/root_causes.js enforces three rules: the entry exists,
-- it is active, and it belongs to the ticket's own product type.
--
-- REQUIRES: support.product_types (FK target)
-- SAFE TO RE-RUN: yes.
-- NOTE: these tables start EMPTY. Until entries are added per product type, the
-- dropdowns are empty and a Bug ticket cannot be developer-closed (see 03).
-- Seed them via POST /api/support/masters/root-causes and /resolutions.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS support;

CREATE TABLE IF NOT EXISTS support.root_causes (
    id              SERIAL PRIMARY KEY,
    product_type_id INTEGER NOT NULL,
    name            VARCHAR NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_root_causes_product_type
        FOREIGN KEY (product_type_id)
        REFERENCES support.product_types(id)
        ON DELETE CASCADE,

    -- The same wording may exist under different product types, but not twice
    -- under one — otherwise the dropdown shows two identical options that then
    -- report separately.
    CONSTRAINT uq_root_causes_product_type_name
        UNIQUE (product_type_id, name)
);

CREATE TABLE IF NOT EXISTS support.resolutions (
    id              SERIAL PRIMARY KEY,
    product_type_id INTEGER NOT NULL,
    name            VARCHAR NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_resolutions_product_type
        FOREIGN KEY (product_type_id)
        REFERENCES support.product_types(id)
        ON DELETE CASCADE,

    CONSTRAINT uq_resolutions_product_type_name
        UNIQUE (product_type_id, name)
);

-- Primary read path: the list for one product type, which is what the ticket's
-- RCA dropdowns request.
CREATE INDEX IF NOT EXISTS idx_root_causes_product_type
ON support.root_causes(product_type_id);

CREATE INDEX IF NOT EXISTS idx_resolutions_product_type
ON support.resolutions(product_type_id);

COMMENT ON TABLE support.root_causes IS
    'Per-product-type master list of root causes. Selection on a ticket is list-only; add here first.';

COMMENT ON TABLE support.resolutions IS
    'Per-product-type master list of applied resolutions. Independent of root_causes — any pairing is valid.';
