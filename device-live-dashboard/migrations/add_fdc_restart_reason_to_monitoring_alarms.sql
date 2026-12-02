-- FdcRstTrigRsn (cause) and fdcRestartReason (effect, resolved to text per motor_type via
-- FDC_RESTART_TRIGGER_REASON / JKONG_MOTOR_RESTART_REASON / GREY_MOTOR_RESTART_REASON in enum.js
-- before insert) for the CONTROLLER_REBOOT alarm (fc='FDS', fdcFault=1).
ALTER TABLE iom.monitoring_alarms ADD COLUMN IF NOT EXISTS fdc_rst_trigger_reason TEXT;
ALTER TABLE iom.monitoring_alarms ADD COLUMN IF NOT EXISTS fdc_restart_reason TEXT;
