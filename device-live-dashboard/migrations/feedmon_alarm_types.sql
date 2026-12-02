-- Seeds iom.alarm_types with the feedmon fault code table --
-- see utils/iom-alarms/feedmon.js (source: fault_codes.json). alarm_name mirrors
-- each code's `category`; severity is Title Case to match the existing seed
-- rows further up this file. Upsert on (alarm_code, sensor_type) so this is
-- safe to re-run.
--
-- The trailing `_15M` rows mirror FEEDMON_ESCALATION_TARGETS in
-- utils/iom-alarms/feedmon.js — the alarm_type an open Thread Crash / Service
-- Crash alarm escalates to once it's stayed open 15+ minutes.
INSERT INTO iom.alarm_types (alarm_code, alarm_name, severity, sensor_type)
VALUES
    ('MICROPHONE_FAULT',    'Microphone Fault',        'Critical', 'feedmon'),
    ('CAPTURE_THREAD',      'Capture Thread',          'Critical', 'feedmon'),
    ('PROCESSING_THREAD',   'Processing Thread',       'Critical', 'feedmon'),
    ('RECORDING_THREAD',    'Recording Thread',        'Critical', 'feedmon'),
    ('INTAKE_CONTROLLER',   'Intake Controller',       'Critical', 'feedmon'),
    ('FEEDER_SETTINGS',     'Feeder Settings',         'Critical', 'feedmon'),
    ('SUPPORT_THREAD',      'Support Thread',          'Warning',  'feedmon'),
    ('MONITOR_THREAD',      'Monitor Thread',          'Info',     'feedmon'),
    ('SCHEDULE_REFRESH',    'Schedule Refresh',        'Critical', 'feedmon'),
    ('FEEDMON_DOWN',        'FeedMon Down',            'Critical', 'feedmon'),
    ('FEEDMON_CRASHING',    'FeedMon Crashing',        'Critical', 'feedmon'),
    ('SUPPORT_SERVICE',     'Support Service',         'Warning',  'feedmon'),
    ('MINOR_SERVICE',       'Minor Service',           'Info',     'feedmon'),
    ('INVALID_SETTINGS',    'Invalid Settings',        'Critical', 'feedmon'),
    ('OLD_SETTINGS',        'Old Settings',            'Info',     'feedmon'),
    ('RATE_ADJUSTED',       'Rate Adjusted',           'Warning',  'feedmon'),
    ('LOW_INTAKE',          'Low Intake',              'Warning',  'feedmon'),
    ('AUDIO_UPLOAD',        'Audio Upload',            'Warning',  'feedmon'),
    ('LOW_STORAGE',         'Low Storage',             'Warning',  'feedmon'),
    ('SLOW_PROCESSOR',      'Slow Processor',          'Warning',  'feedmon'),
    ('SOCKET_DISCONNECTED', 'Socket Disconnected',     'Info',     'feedmon'),
    ('WEAK_SIGNAL',         'Weak Signal',             'Warning',  'feedmon'),
    ('MANUAL_RESET',        'Manual Reset',            'Info',     'feedmon'),
    ('LOOSE_CONNECTION',    'Loose Connection',        'Info',     'feedmon'),
    ('SUPPORT_THREAD_15M',  'Support Thread 15m',      'Critical', 'feedmon'),
    ('MONITOR_THREAD_15M',  'Monitor Thread 15m',      'Critical', 'feedmon'),
    ('SUPPORT_SERVICE_15M', 'Support Service 15m',     'Critical', 'feedmon'),
    ('MINOR_SERVICE_15M',   'Minor Service 15m',       'Critical', 'feedmon'),
    ('PROCESSOR_TEMPERATURE', 'Processor Temperature', 'Warning',  'feedmon'),
    ('GPS_HARDWARE',        'GPS Hardware',            'Warning',  'feedmon'),
    ('MCU_LINK',            'MCU Link',                'Critical', 'feedmon'),
    ('REAL_TIME_CLOCK',     'Real Time Clock',         'Critical', 'feedmon'),
    ('FILESYSTEM',          'Filesystem',              'Warning',  'feedmon'),
    ('TIME_SYNC',           'Time Sync',               'Warning',  'feedmon'),
    ('PORTAL_MODE',         'Portal Mode',             'Info',     'feedmon'),
    ('REBOOT_REASON',       'Reboot Reason',           'Warning',  'feedmon'),
    ('SERVICE_RESTART',     'Service Restart',         'Warning',  'feedmon')
ON CONFLICT (alarm_code, sensor_type)
DO UPDATE SET alarm_name = EXCLUDED.alarm_name, severity = EXCLUDED.severity;
