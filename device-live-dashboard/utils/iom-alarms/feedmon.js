// Feedmon (hydrophone) fault code table — source: fault_codes.json.
//
// `alarm_code` is the row's `category`, upper snake-cased.
// `faultGroup` is kept as the returned `category` (the broad fault group).
export const FEEDMON_FAULT_GROUP = {
    AUDIO_FAILURE: 'Audio Failure',
    THREAD_CRASH: 'Thread Crash',
    SERVICE_CRASH: 'Service Crash',
    INVALID_CONFIGURATION: 'Invalid Configuration',
    CONFIG_MISMATCH: 'Config Mismatch',
    FEED_RATE: 'Feed Rate',
    LOW_RESPONSE: 'Low Response',
    UPLOAD_FAILURE: 'Upload Failure',
    STORAGE_LOW: 'Storage Low',
    PERFORMANCE_DEGRADATION: 'Performance Degradation',
    SOCKET_DISCONNECTED: 'Socket Disconnected',
    WEAK_SIGNAL: 'Weak Signal',
    THERMAL_ISSUE: 'Thermal Issue',
    GPS_ISSUE: 'GPS Issue',
    SERIAL_LINK_ISSUE: 'Serial Link Issue',
    RTC_ISSUE: 'RTC Issue',
    STORAGE_HARDWARE: 'Storage Hardware',
    CLOCK_SYNC: 'Clock Sync',
    PROVISIONING: 'Provisioning',
    DEVICE_REBOOT: 'Device Reboot',
};

const FEEDMON_FAULT_CODES = {
    101: { alarm_code: 'MICROPHONE_FAULT', category: 'Microphone Fault', subCategory: 'No Audio', severity: 'critical', faultGroup: FEEDMON_FAULT_GROUP.AUDIO_FAILURE },
    102: { alarm_code: 'MICROPHONE_FAULT', category: 'Microphone Fault', subCategory: 'Microphone Disconnected', severity: 'critical', faultGroup: FEEDMON_FAULT_GROUP.AUDIO_FAILURE },
    103: { alarm_code: 'MICROPHONE_FAULT', category: 'Microphone Fault', subCategory: 'Microphone Busy', severity: 'critical', faultGroup: FEEDMON_FAULT_GROUP.AUDIO_FAILURE },
    104: { alarm_code: 'MICROPHONE_FAULT', category: 'Microphone Fault', subCategory: 'Analysis Failed', severity: 'critical', faultGroup: FEEDMON_FAULT_GROUP.AUDIO_FAILURE },
    201: { alarm_code: 'CAPTURE_THREAD', category: 'Capture Thread', subCategory: 'Capture Thread', severity: 'critical', faultGroup: FEEDMON_FAULT_GROUP.THREAD_CRASH },
    202: { alarm_code: 'PROCESSING_THREAD', category: 'Processing Thread', subCategory: 'Processing Thread', severity: 'critical', faultGroup: FEEDMON_FAULT_GROUP.THREAD_CRASH },
    203: { alarm_code: 'RECORDING_THREAD', category: 'Recording Thread', subCategory: 'Recording Thread', severity: 'critical', faultGroup: FEEDMON_FAULT_GROUP.THREAD_CRASH },
    204: { alarm_code: 'INTAKE_CONTROLLER', category: 'Intake Controller', subCategory: 'Intake Controller', severity: 'critical', faultGroup: FEEDMON_FAULT_GROUP.THREAD_CRASH },
    205: { alarm_code: 'FEEDER_SETTINGS', category: 'Feeder Settings', subCategory: 'Feeder Settings', severity: 'critical', faultGroup: FEEDMON_FAULT_GROUP.THREAD_CRASH },
    207: { alarm_code: 'SUPPORT_THREAD', category: 'Support Thread', subCategory: 'Audio Data', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.THREAD_CRASH },
    208: { alarm_code: 'SUPPORT_THREAD', category: 'Support Thread', subCategory: 'Intake Data', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.THREAD_CRASH },
    210: { alarm_code: 'SUPPORT_THREAD', category: 'Support Thread', subCategory: 'Service Monitor', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.THREAD_CRASH },
    211: { alarm_code: 'MONITOR_THREAD', category: 'Monitor Thread', subCategory: 'CPU Monitor', severity: 'info', faultGroup: FEEDMON_FAULT_GROUP.THREAD_CRASH },
    212: { alarm_code: 'MONITOR_THREAD', category: 'Monitor Thread', subCategory: 'Audio Recovery', severity: 'info', faultGroup: FEEDMON_FAULT_GROUP.THREAD_CRASH },
    213: { alarm_code: 'MONITOR_THREAD', category: 'Monitor Thread', subCategory: 'Feedrate Monitor', severity: 'info', faultGroup: FEEDMON_FAULT_GROUP.THREAD_CRASH },
    214: { alarm_code: 'SCHEDULE_REFRESH', category: 'Schedule Refresh', subCategory: 'Schedule Refresh', severity: 'critical', faultGroup: FEEDMON_FAULT_GROUP.THREAD_CRASH },
    215: { alarm_code: 'SUPPORT_THREAD', category: 'Support Thread', subCategory: 'Clock Check', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.THREAD_CRASH },
    216: { alarm_code: 'SUPPORT_THREAD', category: 'Support Thread', subCategory: 'Audio Cleanup', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.THREAD_CRASH },
    301: { alarm_code: 'FEEDMON_DOWN', category: 'FeedMon Down', subCategory: 'FeedMon Down', severity: 'critical', faultGroup: FEEDMON_FAULT_GROUP.SERVICE_CRASH },
    302: { alarm_code: 'FEEDMON_CRASHING', category: 'FeedMon Crashing', subCategory: 'FeedMon Crashing', severity: 'critical', faultGroup: FEEDMON_FAULT_GROUP.SERVICE_CRASH },
    303: { alarm_code: 'SUPPORT_SERVICE', category: 'Support Service', subCategory: 'Socket Down', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.SERVICE_CRASH },
    304: { alarm_code: 'SUPPORT_SERVICE', category: 'Support Service', subCategory: 'Socket Crashing', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.SERVICE_CRASH },
    305: { alarm_code: 'SUPPORT_SERVICE', category: 'Support Service', subCategory: 'Clock Down', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.SERVICE_CRASH },
    306: { alarm_code: 'SUPPORT_SERVICE', category: 'Support Service', subCategory: 'Clock Crashing', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.SERVICE_CRASH },
    307: { alarm_code: 'MINOR_SERVICE', category: 'Minor Service', subCategory: 'LED Down', severity: 'info', faultGroup: FEEDMON_FAULT_GROUP.SERVICE_CRASH },
    308: { alarm_code: 'MINOR_SERVICE', category: 'Minor Service', subCategory: 'LED Crashing', severity: 'info', faultGroup: FEEDMON_FAULT_GROUP.SERVICE_CRASH },
    309: { alarm_code: 'MINOR_SERVICE', category: 'Minor Service', subCategory: 'Log Down', severity: 'info', faultGroup: FEEDMON_FAULT_GROUP.SERVICE_CRASH },
    310: { alarm_code: 'MINOR_SERVICE', category: 'Minor Service', subCategory: 'Wi-Fi Down', severity: 'info', faultGroup: FEEDMON_FAULT_GROUP.SERVICE_CRASH },
    311: { alarm_code: 'MINOR_SERVICE', category: 'Minor Service', subCategory: 'Wi-Fi Crashing', severity: 'info', faultGroup: FEEDMON_FAULT_GROUP.SERVICE_CRASH },
    401: { alarm_code: 'INVALID_SETTINGS', category: 'Invalid Settings', subCategory: 'Wrong Date', severity: 'critical', faultGroup: FEEDMON_FAULT_GROUP.INVALID_CONFIGURATION },
    402: { alarm_code: 'INVALID_SETTINGS', category: 'Invalid Settings', subCategory: 'Feed Start', severity: 'critical', faultGroup: FEEDMON_FAULT_GROUP.INVALID_CONFIGURATION },
    403: { alarm_code: 'INVALID_SETTINGS', category: 'Invalid Settings', subCategory: 'Feed Stop', severity: 'critical', faultGroup: FEEDMON_FAULT_GROUP.INVALID_CONFIGURATION },
    501: { alarm_code: 'OLD_SETTINGS', category: 'Old Settings', subCategory: 'Old Settings', severity: 'info', faultGroup: FEEDMON_FAULT_GROUP.CONFIG_MISMATCH },
    601: { alarm_code: 'RATE_ADJUSTED', category: 'Rate Adjusted', subCategory: 'Too Low', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.FEED_RATE },
    602: { alarm_code: 'RATE_ADJUSTED', category: 'Rate Adjusted', subCategory: 'Too High', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.FEED_RATE },
    701: { alarm_code: 'LOW_INTAKE', category: 'Low Intake', subCategory: 'During Calling', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.LOW_RESPONSE },
    702: { alarm_code: 'LOW_INTAKE', category: 'Low Intake', subCategory: 'During Feeding', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.LOW_RESPONSE },
    801: { alarm_code: 'AUDIO_UPLOAD', category: 'Audio Upload', subCategory: 'Server Refused', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.UPLOAD_FAILURE },
    802: { alarm_code: 'AUDIO_UPLOAD', category: 'Audio Upload', subCategory: 'Nothing Recorded', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.UPLOAD_FAILURE },
    901: { alarm_code: 'LOW_STORAGE', category: 'Low Storage', subCategory: 'Low Storage', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.STORAGE_LOW },
    1001: { alarm_code: 'SLOW_PROCESSOR', category: 'Slow Processor', subCategory: 'Slow Processor', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.PERFORMANCE_DEGRADATION },
    1101: { alarm_code: 'SOCKET_DISCONNECTED', category: 'Socket Disconnected', subCategory: 'Socket Disconnected', severity: 'info', faultGroup: FEEDMON_FAULT_GROUP.SOCKET_DISCONNECTED },
    1201: { alarm_code: 'WEAK_SIGNAL', category: 'Weak Signal', subCategory: 'Weak Signal', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.WEAK_SIGNAL },
    1601: { alarm_code: 'PROCESSOR_TEMPERATURE', category: 'Processor Temperature', subCategory: 'Soft Limit Reached', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.THERMAL_ISSUE },
    1602: { alarm_code: 'PROCESSOR_TEMPERATURE', category: 'Processor Temperature', subCategory: 'Throttling Active', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.THERMAL_ISSUE },
    1701: { alarm_code: 'GPS_HARDWARE', category: 'GPS Hardware', subCategory: 'No Satellite Fix', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.GPS_ISSUE },
    1702: { alarm_code: 'GPS_HARDWARE', category: 'GPS Hardware', subCategory: 'Position Stale', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.GPS_ISSUE },
    1703: { alarm_code: 'GPS_HARDWARE', category: 'GPS Hardware', subCategory: 'Module Not Responding', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.GPS_ISSUE },
    1704: { alarm_code: 'GPS_HARDWARE', category: 'GPS Hardware', subCategory: 'Driver Unavailable', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.GPS_ISSUE },
    1801: { alarm_code: 'MCU_LINK', category: 'MCU Link', subCategory: 'Port Unavailable', severity: 'critical', faultGroup: FEEDMON_FAULT_GROUP.SERIAL_LINK_ISSUE },
    1802: { alarm_code: 'MCU_LINK', category: 'MCU Link', subCategory: 'MCU Not Responding', severity: 'critical', faultGroup: FEEDMON_FAULT_GROUP.SERIAL_LINK_ISSUE },
    1901: { alarm_code: 'REAL_TIME_CLOCK', category: 'Real Time Clock', subCategory: 'RTC Not Accessible', severity: 'critical', faultGroup: FEEDMON_FAULT_GROUP.RTC_ISSUE },
    1902: { alarm_code: 'REAL_TIME_CLOCK', category: 'Real Time Clock', subCategory: 'RTC Time Implausible', severity: 'critical', faultGroup: FEEDMON_FAULT_GROUP.RTC_ISSUE },
    2202: { alarm_code: 'FILESYSTEM', category: 'Filesystem', subCategory: 'Write Failure', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.STORAGE_HARDWARE },
    2601: { alarm_code: 'TIME_SYNC', category: 'Time Sync', subCategory: 'Sync Failed', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.CLOCK_SYNC },
    2901: { alarm_code: 'PORTAL_MODE', category: 'Portal Mode', subCategory: 'Provisioning Mode Active', severity: 'info', faultGroup: FEEDMON_FAULT_GROUP.PROVISIONING },
    3101: { alarm_code: 'REBOOT_REASON', category: 'Reboot Reason', subCategory: 'Unexpected Restart', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.DEVICE_REBOOT },
    3102: { alarm_code: 'REBOOT_REASON', category: 'Reboot Reason', subCategory: 'Wi-Fi Reconfiguration Reboot', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.DEVICE_REBOOT },
    3103: { alarm_code: 'REBOOT_REASON', category: 'Reboot Reason', subCategory: 'Power Loss / Brownout', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.DEVICE_REBOOT },
    3104: { alarm_code: 'REBOOT_REASON', category: 'Reboot Reason', subCategory: 'Watchdog Not Armed', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.DEVICE_REBOOT },
    3105: { alarm_code: 'REBOOT_REASON', category: 'Reboot Reason', subCategory: 'Maintenance Reboot', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.DEVICE_REBOOT },
    3106: { alarm_code: 'SERVICE_RESTART', category: 'Service Restart', subCategory: 'Audio Failure Restart Loop', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.DEVICE_REBOOT },
    3107: { alarm_code: 'SERVICE_RESTART', category: 'Service Restart', subCategory: 'Graph Upload Restart', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.DEVICE_REBOOT },
    3108: { alarm_code: 'SERVICE_RESTART', category: 'Service Restart', subCategory: 'Commanded Service Restart', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.DEVICE_REBOOT },
    3109: { alarm_code: 'SERVICE_RESTART', category: 'Service Restart', subCategory: 'Restart Limit Reached', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.DEVICE_REBOOT },
    3110: { alarm_code: 'SERVICE_RESTART', category: 'Service Restart', subCategory: 'Recording Watchdog (Dormant)', severity: 'warning', faultGroup: FEEDMON_FAULT_GROUP.DEVICE_REBOOT },
};

// Maps a raw feedmon fault code (numeric `faultCode` from the device's fault frame)
// to its alarm identity. Returns { alarmCode, category, subCategory, severity, faultGroup } or
// null if not tracked.
export const getFeedmonAlarmCode = (faultCode) => {
    const entry = FEEDMON_FAULT_CODES[faultCode];
    if (!entry) return null;
    const { category, faultGroup, alarm_code, subCategory, severity } = entry;
    return {
        alarmCode: alarm_code,
        category,
        subCategory,
        severity,
        faultGroup,
    };
};

// Fault groups whose non-critical alarms get escalated to critical once they've
// stayed open 15+ minutes.
const ESCALATABLE_FAULT_GROUPS = [FEEDMON_FAULT_GROUP.THREAD_CRASH, FEEDMON_FAULT_GROUP.SERVICE_CRASH];

// alarm_codes whose severity is 'info' — event log only, no open alarm (mirrors
// INFO_ALARMS in utils/iom-alarms/feeder.js). Auto-built from FEEDMON_FAULT_CODES
// so it can't drift from the table above. Escalatable groups are excluded even when
// 'info' (e.g. MONITOR_THREAD, MINOR_SERVICE) — those must stay open to accumulate
// time toward the 15-minute escalation below, not get auto-resolved as an event log.
export const INFO_ALARMS = [...new Set(
    Object.values(FEEDMON_FAULT_CODES)
        .filter(entry => entry.severity === 'info' && !ESCALATABLE_FAULT_GROUPS.includes(entry.faultGroup))
        .map(entry => entry.alarm_code)
), 'MANUAL_RESET', 'LOOSE_CONNECTION'];

// Escalation target per alarm_code, auto-built from FEEDMON_FAULT_CODES rather than
// hand-duplicated: one entry for every alarm_code that belongs to an escalatable
// fault group and isn't already critical (e.g. SUPPORT_THREAD, MONITOR_THREAD,
// SUPPORT_SERVICE, MINOR_SERVICE). subCategory is deliberately left out — it varies
// per fault code under the same alarm_code (SUPPORT_THREAD alone covers Audio Data/
// Intake Data/Service Monitor/Clock Check/Audio Cleanup), so whatever escalates the
// open alarm row keeps its existing subCategory, same as escalateIomMonitoringAlarmToDB
// in interfaces/db/alarms/monitoring_alarms.js (category moves, subCategory doesn't).
const FEEDMON_ESCALATION_TARGETS = Object.values(FEEDMON_FAULT_CODES).reduce((acc, entry) => {
    if (!ESCALATABLE_FAULT_GROUPS.includes(entry.faultGroup)) return acc;
    if (entry.severity === 'critical') return acc;
    if (!acc[entry.alarm_code]) {
        acc[entry.alarm_code] = {
            alarm_code: `${entry.alarm_code}_15M`,
            category: `${entry.category} 15m`,
            severity: 'critical',
        };
    }
    return acc;
}, {});

// Escalation target for an open Thread Crash / Service Crash feedmon alarm that's
// stayed open 15+ minutes without being closed. Returns null when currentAlarmCode
// isn't escalatable (outside those two fault groups, already critical, or unknown).
export const getFeedmonEscalationDetails = (currentAlarmCode) => FEEDMON_ESCALATION_TARGETS[currentAlarmCode] || null;

