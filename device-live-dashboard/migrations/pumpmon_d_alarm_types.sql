-- Seeds iom.alarm_types with the PUMPMON-D fault code table (18 faults).
--
-- Devices report faults in the `faultCodes` map of the packet posted to
-- POST /api/pumpmond/createPumpmonDReadings, keyed by the numeric code:
--   { "201": 0, "202": 1 }   -- 0 = no fault, 1 = fault present
--
-- The numeric code is translated to an alarm_code by
-- utils/iom-alarms/pumpmon-d.js (201 -> ENGINE_OVERHEAT). The rows below must
-- therefore key on that alarm_code, not the number: iom.monitoring_alarms
-- resolves alarm_type_id / alarm_type / severity with
--   LEFT JOIN iom.alarm_types at
--     ON at.alarm_code = v.alarm_code AND at.sensor_type = v.sensor_type
-- so both columns have to match what workers/pumpmon-d-alarms.js sends --
-- sensor_type 'PumpmonD' (SENSOR_TYPE.PUMPMON_D), alarm_code the mnemonic-free
-- name. A mismatch leaves those three columns NULL on every alarm row.
--
-- Severity is collapsed onto the three values this table uses elsewhere:
--   "Shutdown-Latch/Critical" -> Critical
--   "Warning/Sensor Fault"    -> Warning
--
-- Upsert on (alarm_code, sensor_type) so this is safe to re-run.

INSERT INTO iom.alarm_types (alarm_code, alarm_name, severity, sensor_type)
VALUES
    -- Speed
    ('ENGINE_OVERSPEED',         'Engine Overspeed',         'Critical', 'PumpmonD'),
    ('ENGINE_UNDERSPEED',        'Engine Underspeed',        'Warning',  'PumpmonD'),
    ('ENGINE_STALLED',           'Engine Stalled',           'Critical', 'PumpmonD'),
    ('RPM_SENSOR_FAULT',         'RPM Sensor Fault',         'Warning',  'PumpmonD'),

    -- Temperature
    ('HIGH_TEMPERATURE',         'High Temperature',         'Warning',  'PumpmonD'),
    ('ENGINE_OVERHEAT',          'Engine Overheat',          'Critical', 'PumpmonD'),
    ('TEMPERATURE_SENSOR_FAULT', 'Temperature Sensor Fault', 'Warning',  'PumpmonD'),

    -- Pressure
    ('LOW_PRESSURE',             'Low Pressure',             'Critical', 'PumpmonD'),
    ('HIGH_PRESSURE',            'High Pressure',            'Warning',  'PumpmonD'),
    ('PRESSURE_SENSOR_FAULT',    'Pressure Sensor Fault',    'Warning',  'PumpmonD'),
    ('PRESSURE_NOT_BUILDING',    'Pressure Not Building',    'Warning',  'PumpmonD'),

    -- Start / power / service
    ('ENGINE_START_FAILED',      'Engine Start Failed',      'Warning',  'PumpmonD'),
    ('POWER_LOSS_DURING_RUN',    'Power Loss During Run',    'Info',     'PumpmonD'),
    ('SERVICE_DUE',              'Service Due',              'Info',     'PumpmonD'),

    -- Fuel
    ('DIESEL_IN_SENSOR_FAULT',   'Diesel IN Sensor Fault',   'Warning',  'PumpmonD'),
    ('DIESEL_OUT_SENSOR_FAULT',  'Diesel OUT Sensor Fault',  'Warning',  'PumpmonD'),
    ('HIGH_FUEL_CONSUMPTION',    'High Fuel Consumption',    'Warning',  'PumpmonD'),
    ('FUEL_FLOW_WHILE_OFF',      'Fuel Flow While OFF',      'Warning',  'PumpmonD')
ON CONFLICT ON CONSTRAINT alarm_types_alarm_code_sensor_type_key
DO UPDATE SET
    alarm_name = EXCLUDED.alarm_name,
    severity   = EXCLUDED.severity,
    is_active  = TRUE;

-- Backfill alarm rows written before these types existed: their alarm_type_id /
-- alarm_type / severity were left NULL by the insert's LEFT JOIN. monitoring_alarms
-- does not store alarm_code, but `category` holds the same readable name as
-- alarm_types.alarm_name ("Engine Overheat"), so match on that.
UPDATE iom.monitoring_alarms ma
SET alarm_type_id = at.id,
    alarm_type    = at.alarm_name,
    severity      = at.severity
FROM iom.alarm_types at
WHERE at.sensor_type = 'PumpmonD'
  AND ma.sensor_type = 'PumpmonD'
  AND ma.alarm_type_id IS NULL
  AND at.alarm_name = ma.category;
