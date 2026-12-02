import { createClient } from 'redis';

const ENABLE_REDIS = process.env.ENABLE_REDIS !== 'false';

let redisClient = null;

if (ENABLE_REDIS) {
    // Create Redis client
    redisClient = createClient({
        url: process.env.REDIS_URL || 'redis://localhost:6379'
    });

    // Handle Redis connection events
    redisClient.on('error', (err) => console.error('Redis Client Error', err));
    redisClient.on('connect', () => console.log('Redis Client Connected'));
    redisClient.on('reconnecting', () => console.log('Redis Client Reconnecting'));
    redisClient.on('ready', () => console.log('Redis Client Ready'));
    
    // Connect to Redis
    await redisClient.connect();
} else {
    console.log('Redis is disabled (ENABLE_REDIS=false). Running without Redis.');
}

async function bulkUpdateSensorData(sensors) {
    if (!ENABLE_REDIS || !redisClient) return true;
    
    // sensors is array of objects: {id: 'sensor1', epoch: 123456, data: '...'}

    const luaScript = `
    for i = 1, #KEYS do
      local current_epoch = redis.call('GET', KEYS[i] .. ':epoch')
      local new_epoch = tonumber(ARGV[i * 2 - 1])
      local new_data = ARGV[i * 2]

      if (not current_epoch) or (new_epoch > tonumber(current_epoch)) then
        redis.call('SET', KEYS[i] .. ':epoch', new_epoch)
        redis.call('SET', KEYS[i] .. ':data', new_data)
      end
    end
    return true
  `;

    // Prepare keys and arguments for the script
    const keys = sensors.map(sensor => sensor.id);
    const args = [];
    for (const sensor of sensors) {
        args.push(sensor.epoch.toString(), sensor.data);
    }

    const result = await redisClient.eval(luaScript, {
        keys,
        arguments: args,
    });

    

    return result; // true
}


async function getValuesForKeys(keys) {
  if (!ENABLE_REDIS || !redisClient || keys.length === 0) return [];
  const values = await redisClient.mGet(keys);
  return values;
}

async function getKeysByPattern(pattern) {
  if (!ENABLE_REDIS || !redisClient) return [];
  
  let cursor = 0;
  let keys = [];

  do {
    const reply = await redisClient.scan(cursor, {
      MATCH: pattern,
      COUNT: 100
    });
    cursor = reply.cursor;
    keys = keys.concat(reply.keys);
  } while (cursor !== 0);

  return keys;
}


export const getAllReadingsFromKV = (async (pattern) => {
    try {
        const keys = await getKeysByPattern(pattern);
        const values = await getValuesForKeys(keys);
        return values.map(x => JSON.parse(x));

    } catch (error) {
        console.log('getAllReadingsFromKV error')
        console.log(error);
        throw error;
    }
});

export const getFeederReadingsByLocationIds = async (feederLocationIds) => {
    try {
        if (!ENABLE_REDIS || !redisClient) {
            console.log('Redis is disabled or not connected');
            return [];
        }

        if (!Array.isArray(feederLocationIds) || feederLocationIds.length === 0) {
            return [];
        }

        // Build keys for all feeder locations: feeder:{feederLocationId}:data
        const keys = feederLocationIds.map(id => `feeder:${id}:data`);
        
        // Fetch all values in bulk
        const values = await getValuesForKeys(keys);
        
        // Parse and filter out null values
        const readings = values
            .map((value, index) => {
                if (value) {
                    try {
                        return JSON.parse(value);
                    } catch (parseError) {
                        console.error(`Error parsing reading for feeder ${feederLocationIds[index]}:`, parseError);
                        return null;
                    }
                }
                return null;
            })
            .filter(reading => reading !== null);

        return readings;
    } catch (error) {
        console.log('getFeederReadingsByLocationIds error');
        console.log(error);
        throw error;
    }
};


export const getAeratorStatesByLocationIdsFromKV = async (locationIds) => {
    const keys = locationIds.map((id) => `aerator:${id}`);
    const values = await getValuesForKeys(keys);
    const stateMap = new Map();
    values.forEach((raw, i) => {
        if (raw) {
            const parsed = JSON.parse(raw);
            stateMap.set(locationIds[i], parsed.state);
        }
    });
    return stateMap;
};

// ###################################### Aerator ######################################
export const processAeratorSensorReadingsAndSaveToKV = (async (reading) => {
    try {
        let dataToInsert = [];
        if (reading.epoch) {
            let dtFromEpoc = new Date(0);
            dtFromEpoc.setSeconds(reading.epoch);
            let epochDate = dtFromEpoc.toISOString();

            for (let index = 0; index < 8; index++) {
                let aeratorLocationId = (reading.aeratorLocationIds || [])[index] || '';
                let pondId = (reading.pondIds || [])[index] || '';
                let currentFault = (reading.currentFaults || [])[index] || 0;
                let onOffState = (reading.onOffStates || [])[index] || 0;
                let current = (reading.currents || [])[index] || 0;
                let hp = (reading.hps || [])[index] || 0;

                if (aeratorLocationId && pondId) {
                    dataToInsert.push({
                        locationid: aeratorLocationId,
                        pondid: pondId,
                        vtgfault: reading.vtgFault || 0,
                        voltage: reading.voltage || 0,
                        currentfault: currentFault,
                        current: current,
                        hp: hp,
                        state: onOffState,
                        epoch: reading.epoch + '',
                        epochdate: epochDate,
                        createdat: epochDate,
                        rssi: reading.rssi || 0,
                        deviceId: reading.deviceId || '',
                        noDIO: (reading.noDIO || false) === true
                    });
                }
            }
        }

        if (dataToInsert.length > 0) {
            let data = dataToInsert.map((reading) => {
                return { id: `aerator:${reading.locationid}`, epoch: reading.epoch, data: JSON.stringify(reading) }
            });
            await bulkUpdateSensorData(data);
        }
    } catch (error) {
        console.log('processAeratorSensorReadingsAndSaveToKV error')
        console.log(error);
    }
})

export const saveAeratorRedingToKV = (async (reading) => {
    try {
        if (!reading.locationid || !reading.epoch || !reading.locationid.trim()) {
            return;
        }
        await bulkUpdateSensorData([ { id: `aerator:${reading.locationid}`, epoch: reading.epoch, data: JSON.stringify(reading) }]);
    } catch (error) {
        console.log('saveAeratorRedingToKV error')
        console.log(error);
    }
});
// ###################################### Starter ######################################
export const saveStarterReadingToKV = (async (reading) => {
    try {
        if (!reading.locationId || !reading.epoch || !reading.locationId.trim()) {
            return;
        }
        const key = `starter:${reading.locationId}`;
        const result = await bulkUpdateSensorData([{ id: key, epoch: reading.epoch, data: JSON.stringify(reading) }]);
    } catch (error) {
        console.log('saveStarterReadingToKV error')
        console.log(error);
    }
});

// Latest reading for one starter. bulkUpdateSensorData only overwrites when the
// incoming epoch is higher, so this is always the freshest packet seen.
export const getStarterReadingFromKV = (async (locationId) => {
    try {
        if (!ENABLE_REDIS || !redisClient || !locationId) {
            return null;
        }
        const raw = await redisClient.get(`starter:${locationId}:data`);
        return raw ? JSON.parse(raw) : null;
    } catch (error) {
        console.log('getStarterReadingFromKV error')
        console.log(error);
        return null;
    }
});

// ###################################### Aquabot ######################################
export const saveAquabotRedingToKV = (async (reading) => {
    try {
        if (!reading.aquabotLocationId || !reading.epoch || !reading.aquabotLocationId.trim()) {
            return;
        }
        await bulkUpdateSensorData([ { id: `aquabot:${reading.aquabotLocationId}`, epoch: reading.epoch, data: JSON.stringify(reading) }]);
    } catch (error) {
        console.log('saveAquabotRedingToKV error')
        console.log(error);
    }
});
 
// ###################################### DO ######################################
export const saveDoRedingToKV = (async (reading) => {
    try {
        if (!reading.pondId || !reading.epoch || !reading.pondId.trim()) {
            return;
        }
        await bulkUpdateSensorData([ { id: `do:${reading.pondId}`, epoch: reading.epoch, data: JSON.stringify(reading) }]);
    } catch (error) {
        console.log('saveDoRedingToKV error')
        console.log(error);
    }
});

export const saveHatcheryDoRedingToKV = (async (reading) => {
    try {
        if (!reading.tankId || !reading.epoch || !reading.tankId.trim()) {
            return;
        }
        await bulkUpdateSensorData([ { id: `hatcheryDo:${reading.tankId}`, epoch: reading.epoch, data: JSON.stringify(reading) }]);
    } catch (error) {
        console.log('saveHatcheryDoRedingToKV error')
        console.log(error);
    }
});
 
// ###################################### Feeder ######################################

export const saveFeederRedingToKV = (async (reading) => {
    try {
        if (!reading.feederLocationId || !reading.epoch || !reading.feederLocationId.trim()) {
            return;
        }        
        
        await bulkUpdateSensorData([ { id: `feeder:${reading.feederLocationId}`, epoch: reading.epoch, data: JSON.stringify(reading) }]);
    } catch (error) {
        console.log('saveFeederRedingToKV error')
        console.log(error);
    }
});

// ###################################### Trip Tracking ######################################

export const saveTripTrackingReadingToKV = (async (reading) => {
    try {
        if (reading.tripId == null || !reading.epoch) {
            return;
        }
        await bulkUpdateSensorData([{ id: `trip_tracking:${reading.tripId}`, epoch: reading.epoch, data: JSON.stringify(reading) }]);
    } catch (error) {
        console.log('saveTripTrackingReadingToKV error')
        console.log(error);
    }
});

// ###################################### Power Mon ######################################

export const savePowerMonRedingToKV = (async (reading) => {
    try {
        if (!reading.locationId || !reading.epoch || !reading.locationId.trim()) {
            return;
        }
        await bulkUpdateSensorData([ { id: `powermon:${reading.locationId}`, epoch: reading.epoch, data: JSON.stringify(reading) }]);
    } catch (error) {
        console.log('savePowerMonRedingToKV error')
        console.log(error);
    }
});

// ###################################### Pumpmon E ######################################

export const savePumpmonERedingToKV = (async (reading) => {
    try {
        if (!reading.locationId || !reading.epoch || !reading.locationId.trim()) {
            return;
        }
        await bulkUpdateSensorData([ { id: `pumpmon_e:${reading.locationId}`, epoch: reading.epoch, data: JSON.stringify(reading) }]);
    } catch (error) {
        console.log('savePumpmonERedingToKV error')
        console.log(error);
    }
});

// ###################################### Pumpmon D ######################################

export const savePumpmonDRedingToKV = (async (reading) => {
    try {
        if (!reading.locationId || !reading.epoch || !reading.locationId.trim()) {
            return;
        }
        await bulkUpdateSensorData([ { id: `pumpmon_d:${reading.locationId}`, epoch: reading.epoch, data: JSON.stringify(reading) }]);
    } catch (error) {
        console.log('savePumpmonDRedingToKV error')
        console.log(error);
    }
});

export const getPumpmonDReadingFromKV = (async (locationId) => {
    try {
        if (!ENABLE_REDIS || !redisClient || !locationId) {
            return null;
        }
        const raw = await redisClient.get(`pumpmon_d:${locationId}:data`);
        return raw ? JSON.parse(raw) : null;
    } catch (error) {
        console.log('getPumpmonDReadingFromKV error')
        console.log(error);
        return null;
    }
});

// ###################################### DAS ######################################

export const saveDASReadingToKV = (async (reading) => {
    try {
        if (!reading.locationId || !reading.epoch || !reading.locationId.trim()) {
            return;
        }
        await bulkUpdateSensorData([ { id: `das:${reading.locationId}`, epoch: reading.epoch, data: JSON.stringify(reading) }]);
    } catch (error) {
        console.log('saveDASReadingToKV error')
        console.log(error);
    }
});

export const getDASReadingFromKV = (async (locationId) => {
    try {
        if (!ENABLE_REDIS || !redisClient || !locationId) {
            return null;
        }
        const raw = await redisClient.get(`das:${locationId}:data`);
        return raw ? JSON.parse(raw) : null;
    } catch (error) {
        console.log('getDASReadingFromKV error')
        console.log(error);
        return null;
    }
});

// ###################################### APFC ######################################

export const saveApfcReadingToKV = (async (reading) => {
    try {
        if (!reading.locationId || !reading.epoch || !reading.locationId.trim()) {
            return;
        }
        await bulkUpdateSensorData([ { id: `apfc:${reading.locationId}`, epoch: reading.epoch, data: JSON.stringify(reading) }]);
    } catch (error) {
        console.log('saveApfcReadingToKV error')
        console.log(error);
    }
});

// ###################################### Water Flow ######################################

export const saveWaterFlowRedingToKV = (async (reading) => {
    try {
        if (!reading.waterFlowLocationId || !reading.epoch || !reading.waterFlowLocationId.trim()) {
            return;
        }
        await bulkUpdateSensorData([ { id: `waterflow:${reading.waterFlowLocationId}`, epoch: reading.epoch, data: JSON.stringify(reading) }]);
    } catch (error) {
        console.log('saveWaterFlowRedingToKV error')
        console.log(error);
    }
});

// ###################################### Water Level ######################################

export const saveWaterLevelRedingToKV = (async (reading) => {
    try {
        if (!reading.locationId || !reading.epoch || !reading.locationId.trim()) {
            return;
        }
        await bulkUpdateSensorData([ { id: `waterlevel:${reading.locationId}`, epoch: reading.epoch, data: JSON.stringify(reading) }]);
    } catch (error) {
        console.log('saveWaterLevelRedingToKV error')
        console.log(error);
    }
});

export const saveWaterLevelSensorReadingToKV = async (reading) => {
    try {
        if (!reading.waterlevelLocationId || !reading.epoch || !reading.waterlevelLocationId.trim()) {
            return;
        }
        await bulkUpdateSensorData([{ id: `waterlevelsensor:${reading.waterlevelLocationId}`, epoch: reading.epoch, data: JSON.stringify(reading) }]);
    } catch (error) {
        console.log('saveWaterLevelSensorReadingToKV error');
        console.log(error);
    }
};

// ###################################### Water Pump ######################################

export const saveWaterPumpRedingToKV = (async (reading) => {
    try {
        if (!reading.locationId || !reading.epoch || !reading.locationId.trim()) {
            return;
        }
        await bulkUpdateSensorData([ { id: `waterpump:${reading.locationId}`, epoch: reading.epoch, data: JSON.stringify(reading) }]);
    } catch (error) {
        console.log('saveWaterPumpRedingToKV error')
        console.log(error);
    }
});


export const saveHydrophoneRedingToKV = (async (reading) => {
    try {
        if (!reading.hydrophoneLocationId || !reading.epochTime || !reading.hydrophoneLocationId.trim()) {
            return;
        }

        await bulkUpdateSensorData([ { id: `hydrophone:${reading.hydrophoneLocationId}`, epoch: reading.epochTime, data: JSON.stringify(reading) }]);
    } catch (error) {
        console.log('ss error')
        console.log(error);
    }
});

export const saveHydrophoneIntakeToKV = async (reading) => {
    try {
        if (!reading.hydrophoneLocationId || !reading.hydrophoneLocationId.trim()) {
            return;
        }
        const epoch = reading.epochTime || Math.round(Date.now() / 1000);
        await bulkUpdateSensorData([{ id: `hydrophone:${reading.hydrophoneLocationId}:intake`, epoch, data: JSON.stringify(reading) }]);
    } catch (error) {
        console.log('saveHydrophoneIntakeToKV error');
        console.log(error);
    }
};

// ###################################### Carrier ######################################

export const saveCarrierReadingToKV = (async (reading) => {
    try {
        if (!reading.locationId || !reading.epoch) {
            return;
        }
        await bulkUpdateSensorData([{ id: `carrier:${reading.locationId}`, epoch: reading.epoch, data: JSON.stringify(reading) }]);
    } catch (error) {
        console.log('saveCarrierReadingToKV error');
        console.log(error);
    }
});

export const saveCarrierFeederReadingToKV = (async (reading) => {
    try {
        if (!reading.locationId || !reading.epoch) return;
        await bulkUpdateSensorData([{ id: `carrierFeeder:${reading.locationId}`, epoch: reading.epoch, data: JSON.stringify(reading) }]);
    } catch (error) {
        console.log('saveCarrierFeederReadingToKV error');
        console.log(error);
    }
});

export const getCarrierFeederReadingFromKV = (async (locationId) => {
    try {
        if (!ENABLE_REDIS || !redisClient || !locationId) return null;
        const raw = await redisClient.get(`carrierFeeder:${locationId}:data`);
        return raw ? JSON.parse(raw) : null;
    } catch (error) {
        console.log('getCarrierFeederReadingFromKV error');
        console.log(error);
        throw error;
    }
});

export const getCarrierReadingFromKV = (async (locationId) => {
    try {
        if (!ENABLE_REDIS || !redisClient || !locationId) {
            return null;
        }
        const raw = await redisClient.get(`carrier:${locationId}:data`);
        return raw ? JSON.parse(raw) : null;
    } catch (error) {
        console.log('getCarrierReadingFromKV error');
        console.log(error);
        return null;
    }
});

// ###################################### PondBot ######################################

export const savePondBotReadingToKV = (async (reading) => {
    try {
        if (!reading.locationId || !reading.epoch) {
            return;
        }
        await bulkUpdateSensorData([{ id: `pond_bot:${reading.locationId}`, epoch: reading.epoch, data: JSON.stringify(reading) }]);
    } catch (error) {
        console.log('savePondBotReadingToKV error');
        console.log(error);
    }
});

export const getPondBotReadingFromKV = (async (locationId) => {
    try {
        if (!ENABLE_REDIS || !redisClient || !locationId) {
            return null;
        }
        const raw = await redisClient.get(`pond_bot:${locationId}:data`);
        return raw ? JSON.parse(raw) : null;
    } catch (error) {
        console.log('getPondBotReadingFromKV error');
        console.log(error);
        return null;
    }
});

// ###################################### Feedrate Adjusted ######################################

export const saveFeedrateAdjustedToKV = (async (reading) => {
    try {
        if (!reading.hydrophoneLocationId || !reading.hydrophoneLocationId.trim()) {
            return;
        }
        const epoch = reading.epochTime || Math.round(Date.now() / 1000);
        await bulkUpdateSensorData([{ id: `feedrateAdjusted:${reading.hydrophoneLocationId}`, epoch, data: JSON.stringify(reading) }]);
    } catch (error) {
        console.log('saveFeedrateAdjustedToKV error');
        console.log(error);
    }
});

export const getAllFeedrateAdjustedFromKV = (async () => {
    try {
        if (!ENABLE_REDIS || !redisClient) {
            return [];
        }
        const keys = await getKeysByPattern('feedrateAdjusted:*:data');
        const values = await getValuesForKeys(keys);
        return values.filter(Boolean).map(x => JSON.parse(x));
    } catch (error) {
        console.log('getAllFeedrateAdjustedFromKV error');
        console.log(error);
        return [];
    }
});

// ###################################### Feeder On/Off State ######################################

// Last on/off state set through operateFeeders, per feeder location.
// details: { onOffState, user, userName, userId, epoch, updatedAt, operatedLevel, nodeId }
export const saveFeederOnOffStatesToKV = (async (feederLocationIds, details) => {
    try {
        if (!ENABLE_REDIS || !redisClient || feederLocationIds.length === 0) {
            return;
        }
        const value = JSON.stringify(details);
        await redisClient.mSet(feederLocationIds.map(id => [`feederOnOff:${id}:state`, value]));
    } catch (error) {
        console.log('saveFeederOnOffStatesToKV error');
        console.log(error);
    }
});

export const getFeederOnOffStateFromKV = (async (feederLocationId) => {
    try {
        if (!ENABLE_REDIS || !redisClient || !feederLocationId) {
            return null;
        }
        const raw = await redisClient.get(`feederOnOff:${feederLocationId}:state`);
        return raw != null ? JSON.parse(raw) : null;
    } catch (error) {
        console.log('getFeederOnOffStateFromKV error');
        console.log(error);
        return null;
    }
});
