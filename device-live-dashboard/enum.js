export const FEEDER_MODE = {
    CHECKTRAY: "checktray",
    SCHEDULE: "schedule",
    HYDROPHONE: "hydrophone",
    MANUAL: "manual",
    TRUCK_FEED: "truckFeed",
    ADJUSTED_FEED: "adjustedFeed"
}

export const ALERT_TYPE = {
    FEEDER_EMPTY: "FEEDER_EMPTY"
}

export const STOCKING_TYPE = {
    DIRECT_STOCKING: "DIRECT_STOCKING",
    SHIFTING: "SHIFTING",
}

export const FAULT_GROUP = {
    NETWORK_ALARMS: "Network Alarms",
    FAULT: "Fault"
}

export const FAULT_CAUSE = {
    OFFLINE: "Offline",
    ONLINE: "Online",
    LowRSSI: "Low RSSI",
    LOW_DO: "Low DO",

}

export const CATEGORY = {
    NETWORK: "Network",
    DEVICE_REBOOT: "Device Reboot",
    FDS: "FDS",
    FEEDING: "Feeding",
    AUGER_STUCK: "Auger Stuck",
    CONFIG: "Config",
    BATTERY: "Battery",
    FIRMWARE_UPLOAD: "Firmware Upload"
}

export const IOM_FEEDER_CATEGORY = {
    EMPTY_BLOCKED_HOPPER:	"Empty or Blocked Hopper",
    AUGER_STALLED:	"Auger Stalled",
    AUGER_SLOW:	"Auger Slow",
    SPINNER_STOPPED:	"Spinner Stopped",
    FDS_COMMUNICATION_FAULT:	"FDS Communication Fault",
    OFFLINE_60M:	"Offline >60m",
    INVALID_CONFIG:	"Invalid Config",
    BATTERY_LOW:	"Battery Low",
    OFFLINE_15M:	"Offline >15m",
    WEAK_SIGNAL:	"Weak Signal",
    FIRMWARE_UPDATE:	"Firmware Update",
    CONTROLLER_REBOOT:	"Controller Reboot",
    DEVICE_REBOOT:	"Device Reboot",
    AX1_RESTARTED:	"AX1 Restarted",
    FDS_RESTARTED:	"FDS Restarted",
    MANUAL_RESET:	"Manual Reset",
    LOOSE_CONNECTION:	"Loose Connection",
    SOCKET_DISCONNECTED:	"Socket Disconnected",
    AUGER_STUCK:	"Auger Stuck"
}

export const IMAGE_SOURCE = {
    NETTING: "netting",
}


export const SUB_CATEGORY = {
    // Network subcategories
    OFFLINE: "Offline",
    SOCKET_DISCONNECTED: "Socket Disconnected",
    FDS_RESTARTED: "FDS Restarted",

    // Device Reboot subcategories
    UNKNOWN_REASON: "Unknown Reason",
    POWER_ON_EVENT: "Power on Event",
    EXTERNAL_TRIGGER: "External Trigger",
    SYSTEM_REBOOT: "System Reboot",
    EXCEPTION_PANIC: "Exception / Panic",
    INTERRUPT_WATCHDOG: "Interrupt Watchdog",
    TASK_WATCHDOG: "Task Watchdog",
    OTHER_WATCHDOGS: "Other watchdogs",
    DEEP_SLEEP_WAKEUP: "Deep sleep wakeup",
    BROWNOUT_RESET: "Brownout Reset",
    SDIO: "SDIO",

    // FDS subcategories
    SPINNER_MOTOR_OVER_CURRENT_FAULT: "Spinner Motor Over Current Fault",
    SPINNER_MOTOR_UNDER_CURRENT_FAULT: "Spinner Motor Under Current Fault",
    SPINNER_MOTOR_SHAFT_LOCK: "Spinner Motor Shaft Lock",
    SPINNER_MOTOR_OVER_VOLTAGE: "Spinner Motor Over Voltage",
    SPINNER_MOTOR_UNDER_VOLTAGE: "Spinner Motor Under Voltage",
    SPINNER_MOTOR_FLUX_ISSUE: "Spinner Motor Flux Issue",
    SPINNER_MOTOR_OVER_TEMPERATURE: "Spinner Motor Over Temperature",
    SPINNER_MOTOR_OUTPUT_LOSS: "Spinner Motor Output Loss",
    SPINNER_DRIVE_GATE_KILL_FAULT: "Spinner Drive Gate Kill Fault",
    SPINNER_DRIVE_EXECUTION_FAULT: "Spinner Drive Execution Fault",
    SPINNER_DRIVE_PARAMETER_LOAD_FAULT: "Spinner Drive Parameter Load Fault",
    SPINNER_DRIVE_UART_LINK_BREAK: "Spinner Drive Uart Link Break",
    SPINNER_DRIVE_HALL_TIMEOUT: "Spinner Drive Hall Timeout",
    SPINNER_DRIVE_HALL_INVALID_FAULT: "Spinner Drive Hall Invalid Fault",
    SPINNER_DRIVE_COMMUNICATION_FAULT: "Spinner Drive communcation Fault",
    AUGER_MOTOR_FAULT: "Auger Motor Fault",
    AUGER_STUCK_FAULT: "Auger Stuck Fault",
    CONTROLLER_RESTART: "Controller Restart",
    COMMUNICATION_FAULT: "Communication Fault",
    REPEATED_FDS_FAULT: "Repeated Fds Fault",

    // Feeding subcategories
    PARTIAL_FEED_DISPENSE: "Partial Feed Dispense",
    FEED_STUCK: "Feed Stuck",
    FEED_NOT_DISPENSING: "Feed not Dispensing",
    FEEDER_EMPTY: "Feeder Empty",

    // Low RSSI subcategories
    LOW_RSSI: "Low RSSI",
    // Config subcategories
    INVALID_CONFIGURATION: "Invalid configuration",

    // Battery subcategories
    LOW_BATTERY: "Low Battery",

    // Firmware upload subcategories
    FIRMWARE_UPLOAD: "Firmware Upload"
}

export const LOW_DO_THRESHOLD = 5;
export const HIGH_DO_THRESHOLD = 9;
export const SENSOR_TYPE = {
    STARTER: 'starter',
    STARTER_V2: 'StarterV2',
    FEEDER: 'feeder',
    DO: 'do',
    HATCHERY_DO: 'hatcheryDo',
    AQUA_BOT: 'aquaBot',
    HYDROPHONE: 'hydrophone',
    HYDROPHONE_RESPONSE: 'hydrophoneResponse',
    FEEDMON: 'feedmon',
    SHRIMP_COUNTER: 'shrimpCounter',
    INWARD_WEIGHING_SCALE: 'inwardWeighingScale',
    PACKING_WEIGHING_SCALE: 'packingWeighingScale',
    GRADING_WEIGHING_SCALE: 'gradingWeighingScale',
    SOAKING_WEIGHING_SCALE: 'soakingWeighingScale',
    THERMOSENSE: 'ThermoSense',
    FIXED_THERMOSENSE: 'FixedThermoSense',
    CORE_TEMPERATURE: 'CoreTemperature',
    LINE_PACKING: 'LinePacking',
    LINE_THERMOSENSE: 'LineThermosense',
    WATER_PUMPING: 'WaterPumping',
    PUMPMON_E: 'PumpmonE',
    PUMPMON_D: 'PumpmonD',
    WATER_LEVEL_MON: 'WaterLevelMon',
    WATER_LEVEL_SENSOR: 'WaterLevelSensor',
    WATER_FLOW: 'WaterFlow',
    POWER_MON: 'PowerMon',
    UHF: 'UHF',
    TRIP_TRACKING: 'TripTracking',
    APFC: 'APFC',
    CARRIER: 'Carrier',
    CARRIER_FEEDER: 'CarrierFeeder',
    AQUA_BOT2: 'AquaBot2',
    DAS: 'DAS'
}

export const FEEDER_FRAME_INFO = {
    DEVICE_RESTART: 0,
    FEEDER_ON: 1,
    FEEDER_OFF: 2,
    FEEDER_EMPTY: 3,
    FEED_DISPENSED: 4,
    PARTIAL_FEED_DISPENSE: 5,
    ETEST: 6,
    MOTOR_TEST: 7,
    TIMEOUT: 8,
    CONFIGURATION_UPDATE: 9,
    ROUTINE_UPDATE: 10,
    INVALID_CONFIGURATION: 11,
    FDS_FAULT: 12,
    FEED_STUCK: 13,
    FDS_COMMUNICATION_FAULT: 14,
    REPEATED_FDS_FAULT: 15,
}

export const ROUTINE_lOG_TYPE = {
    ROUTINE_CREATION: "ROUTINE_CREATION",
    MODE_SWITCH: "MODE_SWITCH",
    ROUTINE_TEMPLATE_UPDATED: "ROUTINE_TEMPLATE_UPDATED",
    SCHEDULE_SLOTS_UPDATED: "SCHEDULE_SLOTS_UPDATED",
    ROUTINE_UPDATED: "ROUTINE_UPDATED",
    ZONE_SPLIT: "ZONE_SPLIT",
    ROUTINE_DELETED: "ROUTINE_DELETED"
}

export const AERATOR_ROUTINE_LOG_TYPE = {
    ROUTINE_CREATION: "ROUTINE_CREATION",
    ROUTINE_UPDATED: "ROUTINE_UPDATED",
    SLOTS_UPDATED: "SLOTS_UPDATED",
    TOGGLE_AERATOR: "TOGGLE_AERATOR",
    TOGGLE_AERATOR_ALL_SLOTS: "TOGGLE_AERATOR_ALL_SLOTS",
    SLOT_TIME_UPDATED: "SLOT_TIME_UPDATED"
}

export const STARTER_LOG_ACTION_TYPE = {
    ROUTINE_CREATION: "ROUTINE_CREATION",
    ROUTINE_UPDATED: "ROUTINE_UPDATED",
    SLOTS_UPDATED: "SLOTS_UPDATED",
    TOGGLE_AERATOR: "TOGGLE_AERATOR",
    TOGGLE_AERATOR_ALL_SLOTS: "TOGGLE_AERATOR_ALL_SLOTS",
    OPERATE_AERATOR: "OPERATE_AERATOR",
    SLOT_TIME_UPDATED: "SLOT_TIME_UPDATED",
    MODE_SWITCH: "MODE_SWITCH",
    RPC_OPERATE_PORTS: "RPC_OPERATE_PORTS",
    RPC_UPDATE_CONFIG: "RPC_UPDATE_CONFIG",
    RPC_UPDATE_ROUTINE: "RPC_UPDATE_ROUTINE",
    RPC_UPDATE_ROUTINE_BASED_ON_DO_VALUE: "RPC_UPDATE_ROUTINE_BASED_ON_DO_VALUE",
    GET_CONFIGURATION: "GET_CONFIGURATION",
    GET_ROUTINE: "GET_ROUTINE"
}

export const DAS_LOG_ACTION_TYPE = {
    ROUTINE_CREATION: "ROUTINE_CREATION",
    ROUTINE_UPDATED: "ROUTINE_UPDATED",
    MODE_SWITCH: "MODE_SWITCH",
    RPC_UPDATE_ROUTINE: "RPC_UPDATE_ROUTINE",
    RPC_UPDATE_ROUTINE_BASED_ON_DO_VALUE: "RPC_UPDATE_ROUTINE_BASED_ON_DO_VALUE",
    GET_CONFIGURATION: "GET_CONFIGURATION",
    GET_ROUTINE: "GET_ROUTINE"
}

export const FEEDER_LOG_ACTION_TYPE = {
    ROUTINE_CREATION: "ROUTINE_CREATION",
    MODE_SWITCH: "MODE_SWITCH",
    ROUTINE_TEMPLATE_UPDATE: "ROUTINE_TEMPLATE_UPDATE",
    ROUTINE_UPDATED: "ROUTINE_UPDATED",
    SCHEDULE_SLOTS_UPDATED: "SCHEDULE_SLOTS_UPDATED",
    RPC_UPDATE_ROUTINE: "RPC_UPDATE_ROUTINE",
    RPC_UPDATE_CONFIGURATION: "RPC_UPDATE_CONFIGURATION",
    HYDROPHONE_UPDATES: "HYDROPHONE_UPDATES",
    GET_CONFIGURATION: "GET_CONFIGURATION",
    GET_SCHEDULE_ROUTINE: "GET_SCHEDULE_ROUTINE",
    GET_CHECKTRAY_ROUTINE: "GET_CHECKTRAY_ROUTINE",
    GET_HYDROPHONE_ROUTINE: "GET_HYDROPHONE_ROUTINE",
    ZONE_SPLIT: "ZONE_SPLIT",
    WIFI_CRED_UPDATE: "WIFI_CRED_UPDATE",
    ROUTINE_DELETED: "ROUTINE_DELETED",
    FEEDER_STATUS_UPDATE: "FEEDER_STATUS_UPDATE",
    FEEDER_ON_OFF: "FEEDER_ON_OFF"
}

// Device-log actions shared by every device type
export const DEVICE_LOG_ACTION_TYPE = {
    DEVICE_REPLACED: "DEVICE_REPLACED",
    DEVICE_DELETED: "DEVICE_DELETED",
    DEVICE_UNLINKED: "DEVICE_UNLINKED",
    DEVICE_RESTORED: "DEVICE_RESTORED",
    DEVICE_RELINKED: "DEVICE_RELINKED",
    RPC_SERVER_CONFIG_CHANGE: "RPC_SERVER_CONFIG_CHANGE"
}

export const HYDROPHONE_LOG_ACTION_TYPE = {
    RPC_UPDATE_CONFIGURATION: "RPC_UPDATE_CONFIGURATION",
    RPC_UPDATE_ROUTINE: "RPC_UPDATE_ROUTINE",
    GET_CONFIGURATION: "GET_CONFIGURATION",
    UPDATED_FEEDING_CONTROLS: "UPDATED_FEEDING_CONTROLS",
    HYDROPHONE_UPDATES: "HYDROPHONE_UPDATES",
    INTAKE_UPDATE: "INTAKE_UPDATE",
    GET_ROUTINE: "GET_ROUTINE",
    HYDROPHONE_STATUS_UPDATE: "HYDROPHONE_STATUS_UPDATE"
}

// cycleType on updateFeeder packets (iot.hydrophone_feeder_updates.cycle_type)
export const HYDROPHONE_CYCLE_TYPE = {
    CALLING: "calling",
    CALLING_END: "calling_end",
    CYCLE_END: "cycle_end",
    BREAK: "break"
}

// An intake packet counts when the zone's primary feeder sends a feeding packet within this many minutes after it
export const HYDROPHONE_INTAKE_FEEDING_BUFFER_MINUTES = 5;

export const MINIO = {
    ANNOTATION_FOLDER: "chedktry-feed-detection-annotation"

}
export const companyNodeTypeList = ["Tenant", "Company", "Farm", "Sector", "Pond", "Aerators", "Aerator", "Hydrophone", "HydrophoneLocation", "Feeder", "CommonDevices", "StarterDevices", "Starter", "AeratorLocation", "PanelBoard", "Warehouse", "Devices", "Equipments", "StarterLocation", "FeederLocation", "Feeders", "Routine", "DoLocation", "AquaBot", "AquaBotLocation", "Nursery", "WaterPumpingStation", "WaterPumpLocation", "WaterPump", "WaterLevelMon", "WaterLevelMonLocation", "WaterFlow", "WaterFlowLocation", "SamplingScale", "BiomassScale", "Crop", "Crops", "DO", "Stocking", "Netting", "Harvest", "CheckTrays", "CheckTray", "Zone", "Powermon", "PowermonLocation", "AccessPoints", "AccessPoint", "WaterLevelStation", "WaterLevelSensorLocation", "WaterLevelSensor", "PowerStation", "APFCLocation", "APFC", "PumpMonDLocation", "PumpMonD", "CarrierLocation", "Carrier", "Payload", "AquaBot2", "AquaBot2Location", "DASLocation", "DAS"];
export const companyNodeRelationList = [...companyNodeTypeList.map(x => x.toUpperCase() + "_CONTAINS"), "HAS", "OPERATES", "RUNS"];


export const organisationNodeTypeList = ["Organisation", "Director", "GeneralManager", "Manager", "AssitentManager", "Supervisor", "Operator", "User", "Widget", "DisplayDevice", "Tester"];
export const organisationRelationList = [...organisationNodeTypeList.map(x => x.toUpperCase() + "_HAS"), "ASSIGNED_TO", "ACCESS_TO", "DISPLAYDEVICE_CONTAINS", "USER_CONTAINS"];


// export const hatcheryNodeTypeList=["ProcessingPlant","ProcessingLine","InwardArea","OutwardArea","GradingArea","PackingArea","WeighingMachine","TemperatureSensor","Hatcheries","Hatchery","Tank","WeighingLocation","WeighingScale"];
export const hatcheryNodeTypeList = ["ProcessingPlant", "PlantLocation", "PlantUnit", "InwardSection", "GradingSection", "PackingSection", "SoakingSection", "CookingSection", "WeighingLocation", "WeighingScale", "Devices", "WeighingScales", "TubLocation", "ThermoSenseLocation", "ThermoSenseDevice", "PlantLine", "Hatcheries", "Hatchery", "HatcheryUnit", "HatcherySection", "HatcheryTank", "Client", "FrozenSection", "ChilledSection", "Floor", "FixedTemperatureLocation", "FixedTemperatureDevice"];
export const hatcheryRelationList = [...hatcheryNodeTypeList.map(x => x.toUpperCase() + "_CONTAINS")];


export const nodeTypeList = [...companyNodeTypeList, ...organisationNodeTypeList, ...hatcheryNodeTypeList];
export const relationList = [...companyNodeRelationList, ...organisationRelationList, ...hatcheryRelationList];

// gzipResponse middleware (utils.js): smaller bodies are sent uncompressed
export const GZIP_MIN_BYTES = 1024;

// Canvas coordinates added to getFarmFlatHierarchy nodes (pixels per degree, relative to Farm reference)
export const CANVAS_SCALE = 200000;
export const CANVAS_DEVICE_POSITION_LABELS = ['FeederLocation', 'HydrophoneLocation', 'AeratorLocation', 'StarterLocation', 'DoLocation'];

// deleteDevice (api/device-provisioning.js): every deviceType addDevice can create ->
// Neo4j location label and the device label it HAS (Aerator is a location only)
export const DELETE_DEVICE_NODE_TYPES = {
    Feeder: { locationLabel: 'FeederLocation', deviceLabel: 'Feeder' },
    Hydrophone: { locationLabel: 'HydrophoneLocation', deviceLabel: 'Hydrophone' },
    DO: { locationLabel: 'DoLocation', deviceLabel: 'DO' },
    Aerator: { locationLabel: 'AeratorLocation', deviceLabel: null },
    Starter: { locationLabel: 'StarterLocation', deviceLabel: 'Starter' }
};

// iot.feeder_readings.cycle_fail_reason codes (see migrations/add_feeder_new_packet_fields.sql)
export const CYCLE_FAIL_REASON = {
    0: "No fault",
    1: "FDC controller restarted",
    101: "Spinner - Over-current",
    102: "Spinner - Under-current",
    103: "Spinner - Over-voltage",
    104: "Spinner - Under-voltage",
    105: "Spinner - Flux issue",
    106: "Spinner - Over-temperature",
    107: "Spinner - Shaft locked",
    108: "Spinner - Output loss",
    109: "Spinner - Motor gate kill fault",
    110: "Spinner - Execution fault",
    111: "Spinner - Parameter load fault",
    112: "Spinner - UART link break",
    113: "Spinner - Hall sensor timeout",
    114: "Spinner - Hall sensor invalid",
    115: "Spinner - Drive communication fault",
    201: "Auger - Rotation fault",
    202: "Auger - Feed stuck",
    203: "Auger - Zero rotations",
    301: "FDS communication fault",
    302: "Low battery",
}

// FdcRstTrigRsn - reason the Feeder Controller (FC) triggered a restart of the FDC (the cause)
export const FDC_RESTART_TRIGGER_REASON = {
    0: "No Reset",
    1: "AX1 Restarted",
    2: "RS-485 Communication Lost",
    3: "RPC Reset",
    4: "Self Restart",
    5: "Spinner Drive Communication Fault",
}

// fdcRestartReason on Motor Type-3 (Jkong · ESP32) - hardware reset reason reported by the ESP32 (the effect)
export const JKONG_MOTOR_RESTART_REASON = {
    0: "ESP_RST_UNKNOWN",
    1: "ESP_RST_POWERON",
    2: "ESP_RST_EXT",
    3: "ESP_RST_SW",
    4: "ESP_RST_PANIC",
    5: "ESP_RST_INT_WDT",
    6: "ESP_RST_TASK_WDT",
    7: "ESP_RST_WDT",
    8: "ESP_RST_DEEPSLEEP",
    9: "ESP_RST_BROWNOUT",
    10: "ESP_RST_SDIO",
}

// fdcRestartReason on Motor Type-2 (Grey · STM32) - hardware reset reason reported by the STM32 (the effect)
export const GREY_MOTOR_RESTART_REASON = {
    1: "Watchdog Reset",
    2: "External Watchdog Reset",
    3: "Software Reset",
    4: "Option Bytes Reset",
    5: "BrownOut Reset / Power Cycle",
    6: "External Reset",
    7: "Low Power Reset",
}

// motor_type reported by the feeder packet - which hardware platform runs the FDC (selects
// between JKONG_MOTOR_RESTART_REASON / GREY_MOTOR_RESTART_REASON above for that same packet's
// fdcRestartReason code).
export const MOTOR_TYPE = {
    0: "Unknown",
    1: "SSN Black",
    2: "SSN Grey",
    3: "JKONG MASH"
}

// Support ticket timeline actions — one row per tracked change in
// support.support_ticket_timeline. The action names the FIELD that changed;
// the specific values live in changed_from / changed_to, so adding a new
// status (see ALLOWED_STATUSES in api/support/support_tickets.js) needs no
// enum change here.
export const SUPPORT_TICKET_ACTION_TYPE = {
    RAISED_BY: "RAISED_BY",
    STATUS_CHANGED: "STATUS_CHANGED",
    ESTIMATION_DATE_CHANGED: "ESTIMATION_DATE_CHANGED",
    PRODUCT_TYPE_CHANGED: "PRODUCT_TYPE_CHANGED",
    CATEGORY_CHANGED: "CATEGORY_CHANGED",
    TAGS_CHANGED: "TAGS_CHANGED",
    PRIORITY_CHANGED: "PRIORITY_CHANGED",
    ASSIGNEE_CHANGED: "ASSIGNEE_CHANGED",
    // Root cause, resolution and the note are one editorial act and share a
    // single row — changed_from / changed_to each carry a
    // "Root Cause: x | Resolution: y | Note: z" summary, so saving all three at
    // once no longer produces three consecutive entries saying the same thing.
    ROOT_CAUSE_RESOLUTION_UPDATED: "ROOT_CAUSE_RESOLUTION_UPDATED",
    FIELD_SUPPORT_REQUESTED: "FIELD_SUPPORT_REQUESTED",
    FIELD_SUPPORT_CLOSED: "FIELD_SUPPORT_CLOSED",
}
export const RCA_REQUIRED_CATEGORIES = [];

// SLA state tags surfaced per ticket in getSupportTickets, alongside the
// existing `tags` array. Derived on read from the same criteria the SLA reports
// use (interfaces/db/support/support_sla.js) — nothing is stored.
//
//   ACK_BREACH        acknowledged later than its ack deadline, or still
//                     unacknowledged past it
//   RESOLUTION_BREACH closed later than its close deadline, or still open
//                     past it
//   SLA_HELD          currently tagged FIELD SUPPORT. The hold PREVENTS new
//                     breaches: while held, deadlines are measured against the
//                     moment the hold began rather than now, so waiting on a
//                     field visit never breaches. A breach that had already
//                     occurred before the hold started stays visible.
//   ON_TRACK          nothing breached. Mutually exclusive with the three
//                     breach tags — it disappears the moment any of them
//                     appears — but it can sit alongside SLA_HELD, since a
//                     ticket paused before its deadline is still on track.
export const SUPPORT_SLA_TAG = {
    ACK_BREACH: "ACK BREACH",
    RESOLUTION_BREACH: "RESOLUTION BREACH",
    SLA_HELD: "SLA HELD",
    ON_TRACK: "ON TRACK",
}

// The tag whose presence pauses SLA accrual. Matches FIELD_SUPPORT_TAG in
// api/support/support_tickets.js, which also locks the ticket's status.
export const SLA_HOLD_TAG = 'FIELD SUPPORT';

// Public base URLs of the dashboard servers, keyed by server name. Used by
// api/alarm-heatmap.js to list active farms and fetch alarms from each server.
export const NEXTVUE_SERVER_BASE_URLS = {
    nextvue: 'https://dev-api.nextvue.io',
    omarsa: 'https://api-omarsa.nextvue.io',
};
