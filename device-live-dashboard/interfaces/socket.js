import { SENSOR_TYPE } from "../enum.js";

export const broadcastStarterReadingsToSocket = async (starterData) => {
    try {
        await io.emit('live', { sensorType: SENSOR_TYPE.STARTER, ...starterData });
    } catch (error) {
        console.log(error);
    }
}

export const broadcastStarterV2ReadingsToSocket = async (starterData) => {
    try {
        await io.emit('live', { sensorType: SENSOR_TYPE.STARTER_V2, ...starterData });
    } catch (error) {
        console.log(error);
    }
}

export const broadcastFeederReadingsToSocket = async (feederData) => {
    try {
        await io.emit('live', { sensorType: SENSOR_TYPE.FEEDER, ...feederData });
    } catch (error) {
        console.log(error);
    }
}

// Feeder-app stream: emitted on the 'feeder' event, scoped to a per-farm room
// ("feeder:<farmId>") that clients join via the 'subscribeFeeder' handler in index.js.
// Packets with no resolved farmId (e.g. frameType 'C' or feeders with no config) are skipped.
export const broadcastFeederPacketToFeederSocket = async (feederData) => {
    try {
        if (!feederData.farmId) return;
        await io.to(`feeder:${feederData.farmId}`).emit('feeder', { sensorType: SENSOR_TYPE.FEEDER, ...feederData });
    } catch (error) {
        console.log(error);
    }
}

export const broadcastDoReadingsToSocket = async (doData) => {
    try {
        await io.emit('live', { sensorType: SENSOR_TYPE.DO, ...doData });
    } catch (error) {
        console.log(error);
    }
}

export const broadcastHatcheryDoReadingsToSocket = async (doData) => {
    try {
        await io.emit('live', { sensorType: SENSOR_TYPE.HATCHERY_DO, ...doData });
    } catch (error) {
        console.log(error);
    }
}

export const broadcastAquaBotReadingsToSocket = async (doData) => {
    try {
        await io.emit('live', { sensorType: SENSOR_TYPE.AQUA_BOT, ...doData });
    } catch (error) {
        console.log(error);
    }
}

export const broadcastShrimpCounterReadingsToSocket = async (smartScaleData) => {
    try {
        await io.emit('live', { sensorType: SENSOR_TYPE.SHRIMP_COUNTER, ...smartScaleData });
    } catch (error) {
        console.log(error);
    }
}

// export const broadcastInwardWeighingScaleReadingsToSocket = async (weighingScaleData) => {
//     try {
//         await io.emit('live', { sensorType: SENSOR_TYPE.INWARD_WEIGHING_SCALE, ...weighingScaleData });
//     } catch (error) {
//         console.log(error);
//     }
// }

// export const broadcastGradingAreaReadingsToSocket = async (gradingArea) => {
//     try {
//         await io.emit('live', { sensorType: SENSOR_TYPE.GRADING_WEIGHING_SCALE, ...gradingArea });
//     } catch (error) {
//         console.log(error);
//     }
// }

// export const broadcastSoackingReadingsToSocket = async (soaking) => {
//     try {
//         await io.emit('live', { sensorType: SENSOR_TYPE.SOAKING_WEIGHING_SCALE, ...soaking });
//     } catch (error) {
//         console.log(error);
//     }
// }

// export const broadcastCookingReadingsToSocket = async (soaking) => {
//     try {
//         await io.emit('live', { sensorType: SENSOR_TYPE.THERMOSENSE, ...soaking });
//     } catch (error) {
//         console.log(error);
//     }
// }

// export const broadcastLinePackingReadingsToSocket = async (linePacking) => {
//     try {
//         await io.emit('live', { sensorType: SENSOR_TYPE.LINE_PACKING, ...linePacking });
//     } catch (error) {
//         console.log(error);
//     }
// }


// export const broadcastLineThermoSenseReadingsToSocket = async (lineThermosense) => {
//     try {
//         await io.emit('live', { sensorType: SENSOR_TYPE.LINE_THERMOSENSE, ...lineThermosense });
//     } catch (error) {
//         console.log(error);
//     }
// }

export const broadcastWaterPumpingReadingsToSocket = async (waterPumping) => {
    try {
        await io.emit('live', { sensorType: SENSOR_TYPE.WATER_PUMPING, ...waterPumping });
    } catch (error) {
        console.log(error);
    }
}

export const broadcastPumpmonEReadingsToSocket = async (pumpmonE) => {
    try {
        await io.emit('live', { sensorType: SENSOR_TYPE.PUMPMON_E, ...pumpmonE });
    } catch (error) {
        console.log(error);
    }
}

export const broadcastPumpmonDReadingsToSocket = async (pumpmonD) => {
    try {
        await io.emit('live', { sensorType: SENSOR_TYPE.PUMPMON_D, ...pumpmonD });
    } catch (error) {
        console.log(error);
    }
}

export const broadcastCarrierReadingsToSocket = async (carrier) => {
    try {
        await io.emit('live', { sensorType: SENSOR_TYPE.CARRIER, ...carrier });
    } catch (error) {
        console.log(error);
    }
}

export const broadcastCarrierFeederReadingsToSocket = async (carrierFeeder) => {
    try {
        await io.emit('live', { sensorType: SENSOR_TYPE.CARRIER_FEEDER, ...carrierFeeder });
    } catch (error) {
        console.log(error);
    }
}

export const broadcastDASReadingsToSocket = async (das) => {
    try {
        await io.emit('live', { sensorType: SENSOR_TYPE.DAS, ...das });
    } catch (error) {
        console.log(error);
    }
}

export const broadcastPondBotReadingsToSocket = async (pondBot) => {
    try {
        await io.emit('live', { sensorType: SENSOR_TYPE.AQUA_BOT2, ...pondBot });
    } catch (error) {
        console.log(error);
    }
}

export const broadcastWaterLevelMonReadingsToSocket = async (waterLevelMon) => {
    try {
        await io.emit('live', { sensorType: SENSOR_TYPE.WATER_LEVEL_MON, ...waterLevelMon });
    } catch (error) {
        console.log(error);
    }
}

export const broadcastWaterLevelSensorReadingsToSocket = async (data) => {
    try {
        await io.emit('live', { sensorType: SENSOR_TYPE.WATER_LEVEL_SENSOR, ...data });
    } catch (error) {
        console.log(error);
    }
}

export const broadcastWaterFlowReadingsToSocket = async (waterFlow) => {
    try {
        await io.emit('live', { sensorType: SENSOR_TYPE.WATER_FLOW, ...waterFlow });
    } catch (error) {
        console.log(error);
    }
}

export const broadcastPowerMonReadingsToSocket = async (powerMon) => {
    try {
        await io.emit('live', { sensorType: SENSOR_TYPE.POWER_MON, ...powerMon });
    } catch (error) {
        console.log(error);
    }
}

export const broadcastApfcReadingsToSocket = async (apfc) => {
    try {
        await io.emit('live', { sensorType: SENSOR_TYPE.APFC, ...apfc });
    } catch (error) {
        console.log(error);
    }
}

export const broadcasthydrophoneReadingsToSocket = async (Hyrdrophone) => {
    try {
        await io.emit('live',{ sensorType: SENSOR_TYPE.HYDROPHONE, ...Hyrdrophone });
    } catch (error) {
        console.log(error);
    }
}


//////////////////////// Processing Plant //////////////////////////

export const broadcastthermosensereadings = async (thermosense) => {
    try {
        await io.emit('processingPlant', { sensorType: SENSOR_TYPE.THERMOSENSE, ...thermosense });
    } catch (error) {
        console.log(error);
    }
}

export const broadcastTruckLoadDetails = async (data) => {
    try {
        await io.emit('processingPlant', { sensorType: SENSOR_TYPE.UHF, ...data });
    } catch (error) {
        console.log(error);
    }
}

export const broadcastTripTrackingReadingsToSocket = async (data) => {
    try {
        await io.emit('processingPlant', { sensorType: SENSOR_TYPE.TRIP_TRACKING, ...data });
    } catch (error) {
        console.log(error);
    }
}

export const broadcastCoreTemperatureReadingsToSocket = async (coreTemperature) => {
    try {
        await io.emit('processingPlant', { sensorType: SENSOR_TYPE.CORE_TEMPERATURE, ...coreTemperature });
    } catch (error) {
        console.log(error);
    }
}

export const broadcastFixedThermosenseReadingsToSocket = async (fixedThermosense) => {
    try {
        await io.emit('processingPlant', { sensorType: SENSOR_TYPE.FIXED_THERMOSENSE, ...fixedThermosense });
    } catch (error) {
        console.log(error);
    }
}

export const broadcastPackingWeighingScaleReadingsToSocket = async (weighingScaleData) => {
    try {
        await io.emit('processingPlant', { sensorType: SENSOR_TYPE.PACKING_WEIGHING_SCALE, ...weighingScaleData });
    } catch (error) {
        console.log(error);
    }
}
