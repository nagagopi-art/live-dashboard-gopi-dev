-- ============================================================
-- Hatchery Batches V2 — nauplii stocking worksheet (consolidated schema)
--
-- Single migration that brings an existing DB (with the V1 hatchery.batches
-- table) to the final V2 state for the "Create Batch" nauplii stocking
-- worksheet. Adds the scalar worksheet columns to hatchery.batches and creates
-- the child table hatchery.batch_nauplii_buckets (one row per counter).
--
-- The API stores worksheet values as-is — no server-side calculation. The
-- worksheet's TOTAL COUNT / AVERAGE and each counter's SAMPLE AVG / BUCKET COUNT
-- are computed on the frontend and stored verbatim.
--
-- Notes:
--   * name / quantity / epoch / genetics already exist on hatchery.batches (V1)
--     and are reused. The JAZADCO batch name is sent as `name`; available_quantity
--     mirrors quantity — so no V1 NOT NULL constraints need to change.
--   * Bucket volume / sample volume and the bucket/vol labels are frontend
--     display-only and are intentionally NOT stored.
--
-- Safe to re-run: guarded with IF NOT EXISTS. Single transaction — all-or-nothing.
-- ============================================================

BEGIN;

ALTER TABLE hatchery.batches
    ADD COLUMN IF NOT EXISTS naqua_batch_name      text,
    ADD COLUMN IF NOT EXISTS total_nauplii_bags    int4,
    ADD COLUMN IF NOT EXISTS nauplii_bag_temp      numeric(6,2),
    ADD COLUMN IF NOT EXISTS nauplii_salinity      numeric(6,2),
    ADD COLUMN IF NOT EXISTS naqua_count           int8,
    ADD COLUMN IF NOT EXISTS naqua_receiving_date  date,
    ADD COLUMN IF NOT EXISTS driver_name           text,
    ADD COLUMN IF NOT EXISTS vehicle_no            text,
    ADD COLUMN IF NOT EXISTS naqua_receiving_time  time,
    ADD COLUMN IF NOT EXISTS naqua_remarks         text,
    ADD COLUMN IF NOT EXISTS jazadco_date          date,
    ADD COLUMN IF NOT EXISTS jazadco_count         int8,
    ADD COLUMN IF NOT EXISTS stocking_tank_no      text,
    ADD COLUMN IF NOT EXISTS lrt_temp              numeric(6,2),
    ADD COLUMN IF NOT EXISTS total_count           int8,
    ADD COLUMN IF NOT EXISTS average_count         numeric(20,4),
    ADD COLUMN IF NOT EXISTS physical_observation     text,
    ADD COLUMN IF NOT EXISTS microscopic_observation  text,
    ADD COLUMN IF NOT EXISTS signoff_remarks       text,
    ADD COLUMN IF NOT EXISTS prepared_by           text,
    ADD COLUMN IF NOT EXISTS approved_by           text;
CREATE TABLE IF NOT EXISTS hatchery.batch_nauplii_buckets (
    id            serial4 PRIMARY KEY,
    batch_id      varchar NOT NULL
                    REFERENCES hatchery.batches(id) ON DELETE CASCADE,
    bucket_index  int4    NOT NULL,
    counter_index int4    NOT NULL,
    samples       jsonb,
    sample_avg    numeric(20,4), 
    bucket_count  numeric(20,4), 
    created_at    timestamptz DEFAULT now(),
    updated_at    timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_batch_nauplii_buckets_batch_id
    ON hatchery.batch_nauplii_buckets (batch_id, bucket_index, counter_index);

COMMIT;
