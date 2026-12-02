// PUMPMON-D fault code table (18 faults).
//
// Devices report faults in the `faultCodes` map of the packet posted to
// POST /api/pumpmond/createPumpmonDReadings, keyed by the numeric code:
//   { "201": 0, "202": 1 }   -- 0 = no fault, 1 = fault present
//
// Mirrors utils/iom-alarms/feedmon.js: `alarm_code` is the row's category upper
// snake-cased, `faultGroup` is the broad group the code belongs to.

export const PUMPMON_D_FAULT_GROUP = {
    SPEED: 'Speed',
    TEMPERATURE: 'Temperature',
    PRESSURE: 'Pressure',
    FUEL: 'Fuel',
    START: 'Start',
    POWER: 'Power',
    SERVICE: 'Service',
};

const PUMPMON_D_FAULT_CODES = {
    // Speed
    100: { alarm_code: 'ENGINE_OVERSPEED', category: 'Engine Overspeed', subCategory: 'Engine Overspeed', severity: 'critical', faultGroup: PUMPMON_D_FAULT_GROUP.SPEED },
    101: { alarm_code: 'ENGINE_UNDERSPEED', category: 'Engine Underspeed', subCategory: 'Engine Underspeed', severity: 'warning', faultGroup: PUMPMON_D_FAULT_GROUP.SPEED },
    102: { alarm_code: 'ENGINE_STALLED', category: 'Engine Stalled', subCategory: 'Engine Stalled', severity: 'critical', faultGroup: PUMPMON_D_FAULT_GROUP.SPEED },
    103: { alarm_code: 'RPM_SENSOR_FAULT', category: 'RPM Sensor Fault', subCategory: 'RPM Sensor Fault', severity: 'warning', faultGroup: PUMPMON_D_FAULT_GROUP.SPEED },

    // Temperature
    200: { alarm_code: 'HIGH_TEMPERATURE', category: 'High Temperature', subCategory: 'High Temperature', severity: 'warning', faultGroup: PUMPMON_D_FAULT_GROUP.TEMPERATURE },
    201: { alarm_code: 'ENGINE_OVERHEAT', category: 'Engine Overheat', subCategory: 'Engine Overheat', severity: 'critical', faultGroup: PUMPMON_D_FAULT_GROUP.TEMPERATURE },
    202: { alarm_code: 'TEMPERATURE_SENSOR_FAULT', category: 'Temperature Sensor Fault', subCategory: 'Temperature Sensor Fault', severity: 'warning', faultGroup: PUMPMON_D_FAULT_GROUP.TEMPERATURE },

    // Pressure
    300: { alarm_code: 'LOW_PRESSURE', category: 'Low Pressure', subCategory: 'Low Pressure', severity: 'critical', faultGroup: PUMPMON_D_FAULT_GROUP.PRESSURE },
    301: { alarm_code: 'HIGH_PRESSURE', category: 'High Pressure', subCategory: 'High Pressure', severity: 'warning', faultGroup: PUMPMON_D_FAULT_GROUP.PRESSURE },
    302: { alarm_code: 'PRESSURE_SENSOR_FAULT', category: 'Pressure Sensor Fault', subCategory: 'Pressure Sensor Fault', severity: 'warning', faultGroup: PUMPMON_D_FAULT_GROUP.PRESSURE },
    303: { alarm_code: 'PRESSURE_NOT_BUILDING', category: 'Pressure Not Building', subCategory: 'Pressure Not Building', severity: 'warning', faultGroup: PUMPMON_D_FAULT_GROUP.PRESSURE },

    // Start / power / service
    400: { alarm_code: 'ENGINE_START_FAILED', category: 'Engine Start Failed', subCategory: 'Engine Start Failed', severity: 'warning', faultGroup: PUMPMON_D_FAULT_GROUP.START },
    401: { alarm_code: 'POWER_LOSS_DURING_RUN', category: 'Power Loss During Run', subCategory: 'Power Loss During Run', severity: 'info', faultGroup: PUMPMON_D_FAULT_GROUP.POWER },
    402: { alarm_code: 'SERVICE_DUE', category: 'Service Due', subCategory: 'Service Due', severity: 'info', faultGroup: PUMPMON_D_FAULT_GROUP.SERVICE },

    // Fuel
    500: { alarm_code: 'DIESEL_IN_SENSOR_FAULT', category: 'Diesel IN Sensor Fault', subCategory: 'Diesel IN Sensor Fault', severity: 'warning', faultGroup: PUMPMON_D_FAULT_GROUP.FUEL },
    501: { alarm_code: 'DIESEL_OUT_SENSOR_FAULT', category: 'Diesel OUT Sensor Fault', subCategory: 'Diesel OUT Sensor Fault', severity: 'warning', faultGroup: PUMPMON_D_FAULT_GROUP.FUEL },
    502: { alarm_code: 'HIGH_FUEL_CONSUMPTION', category: 'High Fuel Consumption', subCategory: 'High Fuel Consumption', severity: 'warning', faultGroup: PUMPMON_D_FAULT_GROUP.FUEL },
    503: { alarm_code: 'FUEL_FLOW_WHILE_OFF', category: 'Fuel Flow While OFF', subCategory: 'Fuel Flow While OFF', severity: 'warning', faultGroup: PUMPMON_D_FAULT_GROUP.FUEL },
};

// Codes stored as an event log only: inserted already-resolved, never left open.
// Both are point-in-time notices rather than conditions that later clear.
export const INFO_ALARMS = ['POWER_LOSS_DURING_RUN', 'SERVICE_DUE'];

export const getPumpmonDAlarmCode = (faultCode) => PUMPMON_D_FAULT_CODES[Number(faultCode)] || null;

export const PUMPMON_D_FAULT_CODE_LIST = PUMPMON_D_FAULT_CODES;
