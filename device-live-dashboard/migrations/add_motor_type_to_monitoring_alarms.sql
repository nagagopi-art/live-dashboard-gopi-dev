ALTER TABLE iom.monitoring_alarms ADD COLUMN IF NOT EXISTS motor_type INTEGER;

UPDATE iom.monitoring_alarms SET motor_type = 0 WHERE motor_type IS NULL;

ALTER TABLE iom.monitoring_alarms ALTER COLUMN motor_type SET DEFAULT 0;
ALTER TABLE iom.monitoring_alarms ALTER COLUMN motor_type SET NOT NULL;
