// Starter V2 fault code table (27 codes).
//
// Devices report faults in the `faultCodes` map of the packet posted to
// POST /api/starter/v2/createStarterReadingsV2, keyed by the numeric code:
//   { "101": 0, "205": 1 }   -- 0 = no fault, 1 = fault present
//
// Two kinds of code:
//   101-109  device-level  -- the starter box itself
//   201-218  per-port      -- one of the 6 aerator ports, 3 fault types each
//
// Per-port faults are still raised against the STARTER's location id (the alarms
// table stores one sensor_location_id per row and iot.starter_v2 is keyed the same
// way), so the port is carried in `port` and named in the subCategory instead --
// "Over Current P3" rather than a bare "Over Current". Each port keeps its own
// numeric code, so the six ports open and resolve independently.
//
// Mirrors utils/iom-alarms/feedmon.js: `alarm_code` is the row's category upper
// snake-cased, `faultGroup` is the broad group the code belongs to.

export const STARTER_V2_FAULT_GROUP = {
    DEVICE: 'Device',
    POWER: 'Power',
    PHASE: 'Phase',
    VOLTAGE: 'Voltage',
    CONNECTIVITY: 'Connectivity',
    HARDWARE: 'Hardware',
    CURRENT: 'Current',
    AERATOR: 'Aerator',
};

// Device-level codes (101-109). Only one of 102-106 can be active at a time.
const DEVICE_FAULT_CODES = {
    101: { alarm_code: 'DEVICE_RESET', category: 'Device Reset', subCategory: 'Device Reset', severity: 'info', faultGroup: STARTER_V2_FAULT_GROUP.DEVICE },
    102: { alarm_code: 'POWER_FAILURE', category: 'Power Failure', subCategory: 'Power Failure', severity: 'critical', faultGroup: STARTER_V2_FAULT_GROUP.POWER },
    103: { alarm_code: 'PHASE_FAULT', category: 'Phase Fault', subCategory: 'Phase Fault', severity: 'critical', faultGroup: STARTER_V2_FAULT_GROUP.PHASE },
    104: { alarm_code: 'PHASE_REVERSAL', category: 'Phase Reversal', subCategory: 'Phase Reversal', severity: 'critical', faultGroup: STARTER_V2_FAULT_GROUP.PHASE },
    105: { alarm_code: 'UNDER_VOLTAGE', category: 'Under Voltage', subCategory: 'Under Voltage', severity: 'critical', faultGroup: STARTER_V2_FAULT_GROUP.VOLTAGE },
    106: { alarm_code: 'OVER_VOLTAGE', category: 'Over Voltage', subCategory: 'Over Voltage', severity: 'critical', faultGroup: STARTER_V2_FAULT_GROUP.VOLTAGE },
    107: { alarm_code: 'SERVER_DISCONNECTED', category: 'Server Disconnected', subCategory: 'Server Disconnected', severity: 'warning', faultGroup: STARTER_V2_FAULT_GROUP.CONNECTIVITY },
    108: { alarm_code: 'LOW_RSSI', category: 'Low RSSI', subCategory: 'Low RSSI', severity: 'warning', faultGroup: STARTER_V2_FAULT_GROUP.CONNECTIVITY },
    109: { alarm_code: 'NO_IO_EXPANDER', category: 'No I/O Expander', subCategory: 'No I/O Expander', severity: 'critical', faultGroup: STARTER_V2_FAULT_GROUP.HARDWARE },
};

// Per-port codes (201-218): three blocks of six, one code per port.
//   201-206  over current   (ports 1-6)
//   207-212  under current  (ports 1-6)
//   213-218  aerator not operated (ports 1-6)
const PORT_FAULT_TYPES = [
    { base: 201, alarm_code: 'OVER_CURRENT', category: 'Over Current', severity: 'critical', faultGroup: STARTER_V2_FAULT_GROUP.CURRENT },
    { base: 207, alarm_code: 'UNDER_CURRENT', category: 'Under Current', severity: 'warning', faultGroup: STARTER_V2_FAULT_GROUP.CURRENT },
    { base: 213, alarm_code: 'AERATOR_NOT_OPERATED', category: 'Aerator Not Operated', severity: 'warning', faultGroup: STARTER_V2_FAULT_GROUP.AERATOR },
];

const PORT_FAULT_CODES = {};
for (const type of PORT_FAULT_TYPES) {
    for (let port = 1; port <= 6; port++) {
        PORT_FAULT_CODES[type.base + port - 1] = {
            alarm_code: type.alarm_code,
            category: type.category,
            // Port in the subCategory keeps the six ports distinct in the alarms
            // table, which dedupes on (location, category, subCategory).
            subCategory: `${type.category} P${port}`,
            severity: type.severity,
            faultGroup: type.faultGroup,
            port,
        };
    }
}

const STARTER_V2_FAULT_CODES = { ...DEVICE_FAULT_CODES, ...PORT_FAULT_CODES };

// Codes stored as an event log only: inserted already-resolved, never left open.
// A reset is a point-in-time event -- the device never reports "reset is over".
export const INFO_ALARMS = ['DEVICE_RESET'];

export const getStarterV2AlarmCode = (faultCode) => STARTER_V2_FAULT_CODES[Number(faultCode)] || null;

export const STARTER_V2_FAULT_CODE_LIST = STARTER_V2_FAULT_CODES;
