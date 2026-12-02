-- The check-tray's type (e.g. feed/growth tray), read from the farm graph
-- (Pond -[POND_CONTAINS]-> Checktrays -[CHECKTRAYS_CONTAINS]-> Checktray) and
-- stored alongside the image, since the graph node a given checktray_id
-- refers to can be renamed or deleted later - the image should keep the type
-- it actually had when it was taken.
ALTER TABLE bo.checktray_observation_images
    ADD COLUMN IF NOT EXISTS checktray_type varchar;
