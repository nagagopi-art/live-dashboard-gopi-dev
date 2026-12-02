import { nc, ensureStream } from "./nats_context.js";
import nats from 'nats';
const { JSONCodec, StorageType } = nats;
const jc = JSONCodec();
const jsm = await nc.jetstreamManager();
const js = nc.jetstream({ timeout: 10000 });

const STREAM_MAX_AGE_NS = 2 * 24 * 3600 * 1e9;
const STREAM_MAX_BYTES = 500 * 1024 * 1024;

const starterJetstreamConfig = {
    name: "STARTER",
    subjects: ["starter.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
}

const hydrophoneJetStreamConfig = {
    name: "HYDROPHONE",
    subjects: ["hydrophone.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const hydrophoneV2JetStreamConfig = {
    name: "HYDROPHONE_V2",
    subjects: ["hydrophone_v2.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const feederJetStreamConfig = {
    name: "FEEDER",
    subjects: ["feeder.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const doJetStreamConfig = {
    name: "DO",
    subjects: ["do.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const hatcheryDoJetStreamConfig = {
    name: "HATCHERY_DO",
    subjects: ["hatchery_do.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const aquaBotJetStreamConfig = {
    name: "AQUA_BOT",
    subjects: ["aqua_bot.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const lineThermosenseJetStreamConfig = {
    name: "LINE_THERMOSENSE",
    subjects: ["line_thermosense.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const waterPumpingJetStreamConfig = {
    name: "WATER_PUMP",
    subjects: ["water_pump.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const waterLevelMonJetStreamConfig = {
    name: "WATER_LEVEL_MON",
    subjects: ["water_level_mon.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const hydrophoneToFeederUpdatesJetStreamConfig = {
    name: "HYDROPHONE_TO_FEEDER_UPDATES",
    subjects: ["hydrophone_to_feeder_updates.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const feederTohydroPhoneUpdatesJetStreamConfig = {
    name: "FEEDER_TO_HYDROPHONE_UPDATES",
    subjects: ["feeder_to_hydrophone_updates.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const mDashfeederJetStreamConfig = {
    name: "MDASH_FEEDER",
    subjects: ["mdash_feeder.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const waterFlowJetStreamConfig = {
    name: "WATER_FLOW_MON",
    subjects: ["water_flow_mon.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const feederUpdatesJetStreamConfig = {
    name: "FEEDER_UPDATES",
    subjects: ["feeder_updates.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const getConfigJetStreamConfig = {
    name: "GET_CONFIG",
    subjects: ["get_config.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const sensorAlertsJetStreamConfig = {
    name: "SENSOR_ALERTS",
    subjects: ["sensor_alerts.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const powerMonJetStreamConfig = {
    name: "POWER_MON",
    subjects: ["power_mon.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const monitoringAlertsJetStreamConfig = {
    name: "MONITORING_ALERTS",
    subjects: ["monitoring_alerts.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const faultsJetStreamConfig = {
    name: "FAULTS",
    subjects: ["faults.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const feederAlertsJetStreamConfig = {
    name: "FEEDER_ALERTS",
    subjects: ["feeder_alerts.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const feederConfigZoneJetStreamConfig = {
    name: "FEEDER_CONFIG_ZONE",
    subjects: ["feeder_config_zone.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const tripTrackingJetStreamConfig = {
    name: "TRIP_TRACKING",
    subjects: ["trip_tracking.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const apfcJetStreamConfig = {
    name: "APFC",
    subjects: ["apfc.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const pumpmonEJetStreamConfig = {
    name: "PUMPMON_E",
    subjects: ["pumpmon_e.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const pumpmonDJetStreamConfig = {
    name: "PUMPMON_D",
    subjects: ["pumpmon_d.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const waterLevelSensorJetStreamConfig = {
    name: "WATER_LEVEL_SENSOR",
    subjects: ["water_level_sensor.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const carrierJetStreamConfig = {
    name: "CARRIER",
    subjects: ["carrier.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const carrierFeederJetStreamConfig = {
    name: "CARRIER_FEEDER",
    subjects: ["carrier_feeder.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const pondBotJetStreamConfig = {
    name: "POND_BOT",
    subjects: ["pond_bot.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const dasJetStreamConfig = {
    name: "DAS",
    subjects: ["das.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const iomMonitoringAlarmsJetStreamConfig = {
    name: "IOM_MONITORING_ALARMS",
    subjects: ["iom_monitoring_alarms.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

// Starter V2 nested packets. Kept on their own stream so V2 traffic and its
// consumer are independent of the V1 STARTER stream.
const starterV2JetStreamConfig = {
    name: "STARTER_V2",
    subjects: ["starter_v2.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

// Starter 'H' (hourly run-time) and 'S' (aerator session) special frames.
// Kept on their own stream, separate from the periodic STARTER_V2 readings.
const starterSpecialFramesJetStreamConfig = {
    name: "STARTER_SPECIAL_FRAMES",
    subjects: ["starter_special_frames.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

const feederSpecialFramesJetStreamConfig = {
    name: "FEEDER_SPECIAL_FRAMES",
    subjects: ["feeder_special_frames.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};

// DAS 'H' (hourly run-time) and 'S' (engine session) special frames. Kept on
// their own stream, separate from the periodic DAS readings.
const dasSpecialFramesJetStreamConfig = {
    name: "DAS_SPECIAL_FRAMES",
    subjects: ["das_special_frames.>"],
    storage: StorageType.File,
    max_age: STREAM_MAX_AGE_NS,
    max_bytes: STREAM_MAX_BYTES
};


await Promise.all([
    ensureStream(jsm, hydrophoneJetStreamConfig),
    ensureStream(jsm, hydrophoneV2JetStreamConfig),
    ensureStream(jsm, starterJetstreamConfig),
    ensureStream(jsm, feederJetStreamConfig),
    ensureStream(jsm, doJetStreamConfig),
    ensureStream(jsm, hatcheryDoJetStreamConfig),
    ensureStream(jsm, aquaBotJetStreamConfig),
    ensureStream(jsm, lineThermosenseJetStreamConfig),
    ensureStream(jsm, waterPumpingJetStreamConfig),
    ensureStream(jsm, hydrophoneToFeederUpdatesJetStreamConfig),
    ensureStream(jsm, feederTohydroPhoneUpdatesJetStreamConfig),
    ensureStream(jsm, mDashfeederJetStreamConfig),
    ensureStream(jsm, waterFlowJetStreamConfig),
    ensureStream(jsm, waterLevelMonJetStreamConfig),
    ensureStream(jsm, feederUpdatesJetStreamConfig),
    ensureStream(jsm, getConfigJetStreamConfig),
    ensureStream(jsm, sensorAlertsJetStreamConfig),
    ensureStream(jsm, powerMonJetStreamConfig),
    ensureStream(jsm, monitoringAlertsJetStreamConfig),
    ensureStream(jsm, faultsJetStreamConfig),
    ensureStream(jsm, feederAlertsJetStreamConfig),
    ensureStream(jsm, feederConfigZoneJetStreamConfig),
    ensureStream(jsm, tripTrackingJetStreamConfig),
    ensureStream(jsm, apfcJetStreamConfig),
    ensureStream(jsm, pumpmonEJetStreamConfig),
    ensureStream(jsm, pumpmonDJetStreamConfig),
    ensureStream(jsm, iomMonitoringAlarmsJetStreamConfig),
    ensureStream(jsm, waterLevelSensorJetStreamConfig),
    ensureStream(jsm, feederSpecialFramesJetStreamConfig),
    ensureStream(jsm, starterV2JetStreamConfig),
    ensureStream(jsm, starterSpecialFramesJetStreamConfig),
    ensureStream(jsm, carrierJetStreamConfig),
    ensureStream(jsm, carrierFeederJetStreamConfig),
    ensureStream(jsm, pondBotJetStreamConfig),
    ensureStream(jsm, dasJetStreamConfig),
    ensureStream(jsm, dasSpecialFramesJetStreamConfig)
]);



export const pushStarterReadingsToNATS = (async (message) => {
    try {
        await js.publish(`starter.reading`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const pushHydrophoneReadingToNATS = (async (message) => {
    try {
        await js.publish(`hydrophone.reading`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const pushHydrophoneReadingV2ToNATS = (async (message) => {
    try {
        await js.publish(`hydrophone_v2.reading`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});


export const pushFeederReadingToNATS = (async (message) => {
    try {
        await js.publish(`feeder.reading`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const pushMDashFeederReadingToNATS = (async (message) => {
    try {
        await js.publish(`mdash_feeder.reading`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const pushDOReadingToNATS = (async (message) => {
    try {
        await js.publish(`do.reading`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const pushHatcheryDoReadingToNATS = (async (message) => {
    try {
        await js.publish(`hatchery_do.reading`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const pushAquaBotReadingToNATS = (async (message) => {
    try {
        await js.publish(`aqua_bot.reading`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});


export const pushLineThermoSenseReadingsToNATS = (async (message) => {
    try {
        await js.publish(`line_thermosense.reading`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});
export const waterPumpingReadingsToNATS = (async (message) => {
    try {
        await js.publish(`water_pump.reading`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const waterLevelMonReadingsToNATS = (async (message) => {
    try {
        await js.publish(`water_level_mon.reading`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const hydrophoneToFeederUpdatesToNATS = (async (message) => {
    try {
        await js.publish(`hydrophone_to_feeder_updates.reading`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const feederToHydrophoneUpdatesToNATS = (async (message) => {
    try {
        await js.publish(`feeder_to_hydrophone_updates.reading`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const waterFlowReadingsToNATS = async (waterFlowData) => {
    try {
        await js.publish(`water_flow_mon.reading`, jc.encode(waterFlowData));
    } catch (error) {
        console.log(error);
    }
}

export const feederUpdatesToNATS = (async (message) => {
    try {
        await js.publish(`feeder_updates.reading`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const logGetConfigToNATS = (async (message) => {
    try {
        await js.publish(`get_config.call`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const logFeederConfigZoneToNATS = (async (message) => {
    try {
        await js.publish(`feeder_config_zone.log`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const pushAlertsToNATS = (async (message) => {
    try {
        await js.publish(`sensor_alerts.alert`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const pushPowerMonReadingsToNATS = (async (message) => {
    try {
        await js.publish(`power_mon.reading`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const pushPumpmonEReadingsToNATS = (async (message) => {
    try {
        await js.publish(`pumpmon_e.reading`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const pushPumpmonDReadingsToNATS = (async (message) => {
    try {
        await js.publish(`pumpmon_d.reading`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const pushCarrierReadingsToNATS = (async (message) => {
    try {
        await js.publish(`carrier.reading`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const pushCarrierFeederReadingsToNATS = (async (message) => {
    try {
        await js.publish(`carrier_feeder.reading`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const pushDASReadingsToNATS = (async (message) => {
    try {
        await js.publish(`das.reading`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const pushPondBotReadingsToNATS = (async (message) => {
    try {
        await js.publish(`pond_bot.reading`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const pushApfcReadingsToNATS = (async (message) => {
    try {
        await js.publish(`apfc.reading`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const pushMonitoringAlertsToNATS = (async (message) => {
    try {
        await js.publish(`monitoring_alerts.alert`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const pushFaultsToNATS = (async (message) => {
    try {
        await js.publish(`faults.fault`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const pushFeederAlertsToNATS = (async (message) => {
    try {
        await js.publish(`feeder_alerts.alert`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const pushIomMonitoringAlarmToNATS = async (message) => {
    try {
        await js.publish(`iom_monitoring_alarms.alarm`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
};

export const pushTripTrackingReadingToNATS = async (message) => {
    try {
        await js.publish(`trip_tracking.reading`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
};

export const pushWaterLevelSensorReadingToNATS = async (message) => {
    try {
        await js.publish(`water_level_sensor.reading`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
};

// Feeder hour-dispense ('H') / slot-dispense ('S') special frames from
// POST /createFeederSpecialFrames. Subject carries the frameType so the
// worker can route without decoding first: feeder_special_frames.H / .S
export const pushStarterV2ReadingsToNATS = (async (message) => {
    try {
        await js.publish(`starter_v2.reading`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
});

export const pushStarterSpecialFrameToNATS = async (message) => {
    try {
        const frameType = (message && message.frameType) ? message.frameType : 'unknown';
        await js.publish(`starter_special_frames.${frameType}`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
};

export const pushDASSpecialFrameToNATS = async (message) => {
    try {
        const frameType = (message && message.frameType) ? message.frameType : 'unknown';
        await js.publish(`das_special_frames.${frameType}`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
};

export const pushFeederSpecialFrameToNATS = async (message) => {
    try {
        const frameType = (message && message.frameType) ? message.frameType : 'unknown';
        await js.publish(`feeder_special_frames.${frameType}`, jc.encode(message));
    } catch (error) {
        console.log(error);
        throw error;
    }
};

        