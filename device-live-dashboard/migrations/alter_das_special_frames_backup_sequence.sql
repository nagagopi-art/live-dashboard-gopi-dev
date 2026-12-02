-- DAS firmware now reports backupSequence/remainingToCloud (local-storage backlog
-- counters, same as iot.das) on both special-frame packet types, and no longer
-- sends sectionStartEpoch on the hourly run-time frame ('H').

ALTER TABLE iot.das_hour_runtime
    ADD COLUMN IF NOT EXISTS backup_sequence    INTEGER,
    ADD COLUMN IF NOT EXISTS remaining_to_cloud  INTEGER,
    DROP COLUMN IF EXISTS section_start_epoch;

ALTER TABLE iot.das_sessions
    ADD COLUMN IF NOT EXISTS backup_sequence    INTEGER,
    ADD COLUMN IF NOT EXISTS remaining_to_cloud  INTEGER;
