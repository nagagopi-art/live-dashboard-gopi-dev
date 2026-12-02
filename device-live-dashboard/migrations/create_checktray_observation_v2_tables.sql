-- Check-tray observations, v2.
--
-- Two tables replacing the two-tray ceiling of bo.checktray_observation, whose
-- fixed column pairs (epoch_ct1, ct1_url, ...) and (epoch_ct2, ct2_url, ...)
-- meant a third tray had nowhere to go.
--
--   bo.checktray_observation_v2         one row per farm+pond+DATE
--   bo.checktray_observation_images     one row per image, any number per day
--
-- The parent is deliberately keyed on the DAY, not on the feeder and not on a
-- time window: the first image for a pond on a date creates it, every later
-- image that day attaches to the same row, whichever feeder sent it.
--
-- Nothing here touches bo.checktray_observation or bo.check_try_images. Those
-- keep running unchanged; this is a parallel path.

-- ---------------------------------------------------------------------------
-- Parent: one observation per pond per day
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bo.checktray_observation_v2 (
    id                BIGSERIAL PRIMARY KEY,
    farm_id           VARCHAR NOT NULL,
    pond_id           VARCHAR NOT NULL,
    -- The observation day. Derived from the image epoch, not from now(), so a
    -- late-arriving image is filed under the day it was actually taken.
    observation_date  DATE    NOT NULL,
    created_at        TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at        TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- This is what enforces "same pond, same date -> reuse, do not add". The writer
-- relies on it for ON CONFLICT DO NOTHING, so the upsert is atomic rather than
-- a check-then-insert that two concurrent images could both pass.
CREATE UNIQUE INDEX IF NOT EXISTS uq_checktray_observation_v2_farm_pond_date
    ON bo.checktray_observation_v2 (farm_id, pond_id, observation_date);

-- ---------------------------------------------------------------------------
-- Child: one row per check-tray image
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bo.checktray_observation_images (
    id               BIGSERIAL PRIMARY KEY,
    observation_id   BIGINT NOT NULL
        REFERENCES bo.checktray_observation_v2 (id) ON DELETE CASCADE,

    -- Where the image came from. checktray_id / check_try_name are the device's
    -- own identifiers ('CT1', 'CT2', 'CT3', ... - no two-tray limit here).
    checktray_id     VARCHAR,
    check_try_name   VARCHAR,
    image_url        TEXT NOT NULL,
    epoch            BIGINT,
    epoch_date       TIMESTAMPTZ,
    remarks          TEXT,

    -- Set false on insert; the AI worker flips it to true once the image has
    -- been sent to the predict service. This is the column the worker polls on,
    -- so it is NOT NULL with a default rather than nullable.
    image_processed  BOOLEAN NOT NULL DEFAULT false,
    processed_at     TIMESTAMPTZ,

    -- Predict-service output. Columns mirror the keys the service actually
    -- returns (lof_pct, final_class, shrimp_count, response_time_seconds,
    -- annotated_image_base64 - which holds a MinIO URL, not base64, once
    -- uploadFileToMinio has replaced it). ai_response keeps the raw payload so
    -- a new field can be read without a migration and a failed call keeps its
    -- error message.
    final_class      TEXT,
    shrimp_count     INTEGER,
    lof_pct          DOUBLE PRECISION,
    annotated_image_url TEXT,
    response_time_seconds DOUBLE PRECISION,
    ai_success       BOOLEAN,
    ai_response      JSONB,

    created_at       TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at       TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- The worker's poll: unprocessed images, oldest first. Partial index so it stays
-- small as processed rows accumulate.
CREATE INDEX IF NOT EXISTS idx_checktray_observation_images_pending
    ON bo.checktray_observation_images (created_at)
    WHERE image_processed = false;

-- Reading a day's images back from its observation.
CREATE INDEX IF NOT EXISTS idx_checktray_observation_images_observation
    ON bo.checktray_observation_images (observation_id);

-- Same image posted twice must not queue the AI twice.
CREATE UNIQUE INDEX IF NOT EXISTS uq_checktray_observation_images_obs_url
    ON bo.checktray_observation_images (observation_id, image_url);

-- Drop the per-image feeder/feed-rate columns. They were in the first cut of
-- this table but are not recorded: an observation is keyed on farm+pond+date,
-- and neither value is read anywhere. Written as ALTERs rather than removed
-- from the CREATE above so a database that already ran the earlier version
-- converges on the same shape.
ALTER TABLE bo.checktray_observation_images
    DROP COLUMN IF EXISTS feeder_id,
    DROP COLUMN IF EXISTS feed_rate;

-- remarks moves from the parent (one per pond+day) to the child (one per
-- image): a day's images can come from different feeders/trays and may each
-- warrant their own note. Backfill existing parent remarks onto their images
-- before dropping the parent column, so a database that already ran the
-- earlier version keeps the data rather than losing it.
ALTER TABLE bo.checktray_observation_images
    ADD COLUMN IF NOT EXISTS remarks TEXT;

UPDATE bo.checktray_observation_images i
SET remarks = o.remarks
FROM bo.checktray_observation_v2 o
WHERE o.id = i.observation_id
  AND o.remarks IS NOT NULL
  AND i.remarks IS NULL;

ALTER TABLE bo.checktray_observation_v2
    DROP COLUMN IF EXISTS remarks;
