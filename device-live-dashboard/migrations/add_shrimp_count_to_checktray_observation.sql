-- Add AI shrimp-count columns to bo.checktray_observation
-- ct1_shrimp_count : shrimp_count returned by the check-tray predict service for the CT1 image
-- ct2_shrimp_count : shrimp_count returned by the check-tray predict service for the CT2 image
--
-- These are kept as separate per-tray columns rather than being packed into
-- ai_observation, which is a positional "<ct1_class>,<ct2_class>" string that is
-- split on comma by the writer and substring-matched by the WhatsApp alert
-- renderer. Both would break if a count were embedded in it.
--
-- Nullable with no default: the predict service returns shrimp_count as
-- integer|null, and NULL must stay distinguishable from a genuine count of 0.

ALTER TABLE bo.checktray_observation
    ADD COLUMN IF NOT EXISTS ct1_shrimp_count integer,
    ADD COLUMN IF NOT EXISTS ct2_shrimp_count integer;
