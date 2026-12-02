-- Reset all live_feed table sequences to MAX(id)
-- Run this after restoring data to prevent duplicate key errors on insert

SELECT setval('live_feed.feeder_modes_id_seq',           COALESCE((SELECT MAX(id) FROM live_feed.feeder_modes), 1));
SELECT setval('live_feed.feed_type_id_seq',               COALESCE((SELECT MAX(id) FROM live_feed.feed_type), 1));
SELECT setval('live_feed.feed_templates_id_seq',          COALESCE((SELECT MAX(id) FROM live_feed.feed_templates), 1));
SELECT setval('live_feed.feed_template_slots_id_seq',     COALESCE((SELECT MAX(id) FROM live_feed.feed_template_slots), 1));
SELECT setval('live_feed.hydrophone_controlls_id_seq',    COALESCE((SELECT MAX(id) FROM live_feed.hydrophone_controlls), 1));
SELECT setval('live_feed.daily_hydrophone_controlls_id_seq', COALESCE((SELECT MAX(id) FROM live_feed.daily_hydrophone_controlls), 1));
SELECT setval('live_feed.routine_template_id_seq',        COALESCE((SELECT MAX(id) FROM live_feed.routine_template), 1));
SELECT setval('live_feed.routine_template_daily_id_seq',  COALESCE((SELECT MAX(id) FROM live_feed.routine_template_daily), 1));
SELECT setval('live_feed.daily_routine_slots_id_seq',     COALESCE((SELECT MAX(id) FROM live_feed.daily_routine_slots), 1));
SELECT setval('live_feed.daily_routine_feeder_slots_id_seq', COALESCE((SELECT MAX(id) FROM live_feed.daily_routine_feeder_slots), 1));
SELECT setval('live_feed.feeder_running_mode_id_seq',     COALESCE((SELECT MAX(id) FROM live_feed.feeder_running_mode), 1));
SELECT setval('live_feed.routine_logs_id_seq',            COALESCE((SELECT MAX(id) FROM live_feed.routine_logs), 1));
