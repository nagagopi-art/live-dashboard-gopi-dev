-- Split the day's single check-tray observation into one per meal slot.
--
-- bo.checktray_observation_v2 was keyed on farm+pond+DATE only, so every
-- image taken anywhere in a day landed on the same row regardless of which
-- feeding it followed. meal_slot (minutes since midnight, matching
-- bo.meal_slots_config.meal_slots) splits that back out: a new meal_slot
-- value creates a new observation, resolved by the writer from the image's
-- epoch against the pond's sector's meal_slots_config.
--
-- -1 is the sentinel for "no meal slot could be resolved" (pond has no
-- ACTIVE crop/sector, or that sector has no meal_slots_config row) - it keeps
-- farms not using meal slots behaving exactly as before: one observation per
-- pond per day.
ALTER TABLE bo.checktray_observation_v2
    ADD COLUMN IF NOT EXISTS meal_slot INTEGER NOT NULL DEFAULT -1;

DROP INDEX IF EXISTS bo.uq_checktray_observation_v2_farm_pond_date;

CREATE UNIQUE INDEX IF NOT EXISTS uq_checktray_observation_v2_farm_pond_date_meal
    ON bo.checktray_observation_v2 (farm_id, pond_id, observation_date, meal_slot);
