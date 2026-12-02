-- Records which nauplii bucket of the batch a tank transfer consumed.
-- bucket_index : matches hatchery.batch_nauplii_buckets.bucket_index; NULL when
--                the transfer is not tied to a specific bucket.
ALTER TABLE hatchery.tank_transfers
    ADD COLUMN IF NOT EXISTS bucket_index integer;
