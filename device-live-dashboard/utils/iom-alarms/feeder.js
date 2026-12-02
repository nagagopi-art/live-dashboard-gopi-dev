import { SUB_CATEGORY, IOM_FEEDER_CATEGORY } from '../../enum.js';

const AX1_RESTARTED_SUBCATEGORIES = {
    0: SUB_CATEGORY.UNKNOWN_REASON,
    1: SUB_CATEGORY.POWER_ON_EVENT,
    2: SUB_CATEGORY.EXTERNAL_TRIGGER,
    3: SUB_CATEGORY.SYSTEM_REBOOT,
    4: SUB_CATEGORY.EXCEPTION_PANIC,
    5: SUB_CATEGORY.INTERRUPT_WATCHDOG,
    6: SUB_CATEGORY.TASK_WATCHDOG,
    7: SUB_CATEGORY.OTHER_WATCHDOGS,
    8: SUB_CATEGORY.DEEP_SLEEP_WAKEUP,
    9: SUB_CATEGORY.BROWNOUT_RESET,
    10: SUB_CATEGORY.SDIO,
};

const SPINNER_FAULT_SUBCATEGORIES = {
    101: SUB_CATEGORY.SPINNER_MOTOR_OVER_CURRENT_FAULT,
    102: SUB_CATEGORY.SPINNER_MOTOR_UNDER_CURRENT_FAULT,
    103: SUB_CATEGORY.SPINNER_MOTOR_OVER_VOLTAGE,
    104: SUB_CATEGORY.SPINNER_MOTOR_UNDER_VOLTAGE,
    105: SUB_CATEGORY.SPINNER_MOTOR_FLUX_ISSUE,
    106: SUB_CATEGORY.SPINNER_MOTOR_OVER_TEMPERATURE,
    107: SUB_CATEGORY.SPINNER_MOTOR_SHAFT_LOCK,
    108: SUB_CATEGORY.SPINNER_MOTOR_OUTPUT_LOSS,
    109: SUB_CATEGORY.SPINNER_DRIVE_GATE_KILL_FAULT,
    110: SUB_CATEGORY.SPINNER_DRIVE_EXECUTION_FAULT,
    111: SUB_CATEGORY.SPINNER_DRIVE_PARAMETER_LOAD_FAULT,
    112: SUB_CATEGORY.SPINNER_DRIVE_UART_LINK_BREAK,
    113: SUB_CATEGORY.SPINNER_DRIVE_HALL_TIMEOUT,
    114: SUB_CATEGORY.SPINNER_DRIVE_HALL_INVALID_FAULT,
    115: SUB_CATEGORY.SPINNER_DRIVE_COMMUNICATION_FAULT,
};

export const IOM_ALARM_SEVERITY = {
    EMPTY_BLOCKED_HOPPER: 'critical',
    AUGER_STUCK: 'critical',
    FDS_COMMUNICATION_FAULT: 'critical',
    AUGER_STALLED: 'critical',
    SPINNER_STOPPED: 'critical',
    AUGER_SLOW: 'warning',
    INVALID_CONFIG: 'warning',
    BATTERY_LOW: 'warning',
    WEAK_SIGNAL: 'warning',
    AX1_RESTARTED: 'info',
    FDS_RESTARTED: 'info',
    FIRMWARE_UPDATE: 'info',
    SOCKET_DISCONNECTED: 'info',
    MANUAL_RESET: 'info',
    LOOSE_CONNECTION: 'info'
};

export const INFO_ALARMS = ['AX1_RESTARTED', 'SOCKET_DISCONNECTED', 'FDS_RESTARTED', 'FIRMWARE_UPDATE', 'MANUAL_RESET', 'LOOSE_CONNECTION'];

// Maps a raw feeder fault to its iom alarm identity.
// Returns { alarmCode, category, subCategory, severity } or null if not tracked in iom.
// alarmCode  → iom.alarm_types.alarm_code (used for alarm_type_id lookup)
// category   → same CATEGORY enum values as the old bo.monitoring_alerts flow
// subCategory → same SUB_CATEGORY enum values as the old bo.monitoring_alerts flow
export const getIomAlarmCode = (faultCode, isReboot, fdcFault) => {
    const alarm = (() => {
        switch (faultCode) {
            case 'FE':
                return { alarmCode: 'EMPTY_BLOCKED_HOPPER', category: IOM_FEEDER_CATEGORY.EMPTY_BLOCKED_HOPPER, subCategory: SUB_CATEGORY.FEEDER_EMPTY };
            case 'FST':
                return { alarmCode: 'AUGER_STUCK', category: IOM_FEEDER_CATEGORY.AUGER_STUCK, subCategory: SUB_CATEGORY.AUGER_STUCK_FAULT };
            case 'PFD':
                return { alarmCode: 'AUGER_SLOW', category: IOM_FEEDER_CATEGORY.AUGER_SLOW, subCategory: SUB_CATEGORY.PARTIAL_FEED_DISPENSE };
            case 'FDC':
                return { alarmCode: 'FDS_COMMUNICATION_FAULT', category: IOM_FEEDER_CATEGORY.FDS_COMMUNICATION_FAULT, subCategory: SUB_CATEGORY.COMMUNICATION_FAULT };
            case 'ICF':
                return { alarmCode: 'INVALID_CONFIG', category: IOM_FEEDER_CATEGORY.INVALID_CONFIG, subCategory: SUB_CATEGORY.INVALID_CONFIGURATION };
            case 'LBT':
                return { alarmCode: 'BATTERY_LOW', category: IOM_FEEDER_CATEGORY.BATTERY_LOW, subCategory: SUB_CATEGORY.LOW_BATTERY };
            case 'SDC':
                return { alarmCode: 'SOCKET_DISCONNECTED', category: IOM_FEEDER_CATEGORY.SOCKET_DISCONNECTED, subCategory: SUB_CATEGORY.SOCKET_DISCONNECTED };
            case 'LR':
                return { alarmCode: 'WEAK_SIGNAL', category: IOM_FEEDER_CATEGORY.WEAK_SIGNAL, subCategory: SUB_CATEGORY.LOW_RSSI };
            case 'DR':
                return {
                    alarmCode: 'AX1_RESTARTED',
                    category: IOM_FEEDER_CATEGORY.AX1_RESTARTED,
                    subCategory: AX1_RESTARTED_SUBCATEGORIES[isReboot] ?? SUB_CATEGORY.UNKNOWN_REASON
                };
            case 'FDS':
                if (fdcFault === 1)
                    return { alarmCode: 'FDS_RESTARTED', category: IOM_FEEDER_CATEGORY.FDS_RESTARTED, subCategory: SUB_CATEGORY.FDS_RESTARTED };
                if (fdcFault === 203)
                    return { alarmCode: 'AUGER_STALLED', category: IOM_FEEDER_CATEGORY.AUGER_STALLED, subCategory: SUB_CATEGORY.AUGER_MOTOR_FAULT };
                if (fdcFault >= 101 && fdcFault <= 115)
                    return {
                        alarmCode: 'SPINNER_STOPPED',
                        category: IOM_FEEDER_CATEGORY.SPINNER_STOPPED,
                        subCategory: SPINNER_FAULT_SUBCATEGORIES[fdcFault] ?? `FDC ${fdcFault}`
                    };
                return {
                    alarmCode: 'SPINNER_STOPPED',
                    category: IOM_FEEDER_CATEGORY.SPINNER_STOPPED,
                    subCategory: 'UNKNOWN'
                };
            default:
                return null;
        }
    })();
    if (!alarm) return null;
    return { ...alarm, severity: IOM_ALARM_SEVERITY[alarm.alarmCode] ?? 'info' };
};
