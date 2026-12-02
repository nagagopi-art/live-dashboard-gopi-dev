-- Seeds iom.alarm_types with the Starter V2 fault code table.
--
-- Devices report faults in the `faultCodes` map of the packet posted to
-- POST /api/starter/v2/createStarterReadingsV2, keyed by the numeric code:
--   { "101": 0, "205": 1 }   -- 0 = no fault, 1 = fault present
--
-- The firmware defines 27 codes -- 9 device-level (101-109) and 18 per-port
-- (201-218, ports 1-6) -- but they collapse to 12 rows here: all six ports share
-- one alarm_code per fault type (201-206 are all OVER_CURRENT, and so on). The
-- port is carried on the alarm row's sub_category ("Over Current P3"), which is
-- what keeps the six ports deduping independently.
--
-- The numeric code is translated to an alarm_code by
-- utils/iom-alarms/starter-v2.js (205 -> OVER_CURRENT). The rows below must
-- therefore key on that alarm_code, not the number: iom.monitoring_alarms
-- resolves alarm_type_id / alarm_type / severity with
--   LEFT JOIN iom.alarm_types at
--     ON at.alarm_code = v.alarm_code AND at.sensor_type = v.sensor_type
-- so both columns have to match what the alarms worker sends -- sensor_type
-- 'starter' (SENSOR_TYPE.STARTER). A mismatch leaves those three columns NULL on
-- every alarm row.
--
-- Upsert on (alarm_code, sensor_type) so this is safe to re-run.

INSERT INTO iom.alarm_types (alarm_code, alarm_name, severity, sensor_type)
VALUES
    -- Device-level (101-109). Only one of 102-106 can be active at a time.
    ('DEVICE_RESET',         'Device Reset',         'Info',     'starter'),
    ('POWER_FAILURE',        'Power Failure',        'Critical', 'starter'),
    ('PHASE_FAULT',          'Phase Fault',          'Critical', 'starter'),
    ('PHASE_REVERSAL',       'Phase Reversal',       'Critical', 'starter'),
    ('UNDER_VOLTAGE',        'Under Voltage',        'Critical', 'starter'),
    ('OVER_VOLTAGE',         'Over Voltage',         'Critical', 'starter'),
    ('SERVER_DISCONNECTED',  'Server Disconnected',  'Warning',  'starter'),
    ('LOW_RSSI',             'Low RSSI',             'Warning',  'starter'),
    ('NO_IO_EXPANDER',       'No I/O Expander',      'Critical', 'starter'),

    -- Per-port (201-218): one row per fault type, the port lives on sub_category.
    ('OVER_CURRENT',         'Over Current',         'Critical', 'starter'),
    ('UNDER_CURRENT',        'Under Current',        'Warning',  'starter'),
    ('AERATOR_NOT_OPERATED', 'Aerator Not Operated', 'Warning',  'starter')
ON CONFLICT ON CONSTRAINT alarm_types_alarm_code_sensor_type_key
DO UPDATE SET
    alarm_name = EXCLUDED.alarm_name,
    severity   = EXCLUDED.severity,
    is_active  = TRUE;

-- Backfill alarm rows written before these types existed: their alarm_type_id /
-- alarm_type / severity were left NULL by the insert's LEFT JOIN. monitoring_alarms
-- does not store alarm_code, but `category` holds the same readable name as
-- alarm_types.alarm_name ("Over Current"), so match on that.
UPDATE iom.monitoring_alarms ma
SET alarm_type_id = at.id,
    alarm_type    = at.alarm_name,
    severity      = at.severity
FROM iom.alarm_types at
WHERE at.sensor_type = 'starter'
  AND ma.sensor_type = 'starter'
  AND ma.alarm_type_id IS NULL
  AND at.alarm_name = ma.category;
