import { nc } from "./nats_context.js";
import nats from 'nats';
const { JSONCodec, StorageType } = nats;
const jsm = await nc.jetstreamManager();
const js = nc.jetstream();

let aeratorsKV, aeratorsKVPromise,aeratorsKVObj={},isaeratorsKVInitialized=false;
async function getAeratorsKV() {
    if (aeratorsKV) return aeratorsKV;
    if (!aeratorsKVPromise) {
        aeratorsKVPromise = (async () => {
            const kv = await js.views.kv("aerators", { history: 0 });
            const iter = await kv.watch({
                key: "location.*",
                initializedFn: () => {
                    isaeratorsKVInitialized = true;
                  },
            });
            (async () => {
                for await (const e of iter) {
                    if(e.string()){
                        aeratorsKVObj[e.key] = JSON.parse(e.string());
                    }
                }
            })();
            aeratorsKV = kv;
            return kv;
        })();
    }
    return await aeratorsKVPromise;
}
let aquabotKV,aquabotKVPromise,aquabotKVObj={},isaquabotKVInitialized=false;
async function getAquabotKV() {
    if (aquabotKV) return aquabotKV;
    if (!aquabotKVPromise) {
        aquabotKVPromise = (async () => {
            const kv = await js.views.kv("aquabot", { history: 0 });
            const iter = await kv.watch({
                key: "location.*",
                initializedFn: () => {
                    isaquabotKVInitialized = true;
                  },
            });
            (async () => {
                for await (const e of iter) {
                    if(e.string()){
                        aquabotKVObj[e.key] = JSON.parse(e.string());
                    }
                }
            })();
            aquabotKV = kv;
            return kv;
        })();
    }
    return await aquabotKVPromise;
}

let doKV,doKVPromise,doKVObj={},isdoKVInitialized=false;
async function getDoKV() {
    if (doKV) return doKV;
    if (!doKVPromise) {
        doKVPromise = (async () => {
            const kv = await js.views.kv("do", { history: 0 });
            const iter = await kv.watch({
                key: "pond.*",
                initializedFn: () => {
                    isdoKVInitialized = true;
                  },
            });
            (async () => {
                for await (const e of iter) {
                    if(e.string()){
                        doKVObj[e.key] = JSON.parse(e.string());
                    }
                }
            })();
            doKV = kv;
            return kv;
        })();
    }
    return await doKVPromise;
}
let feederKV,feederKVPromise,feederKVObj={},isfeederKVInitialized=false;
async function getFeederKV() {
    if (feederKV) return feederKV;
    if (!feederKVPromise) {
        feederKVPromise = (async () => {
            const kv = await js.views.kv("feeder", { history: 0 });
            const iter = await kv.watch({
                key: "location.*",
                initializedFn: () => {
                    isfeederKVInitialized = true;
                  },
            });
            (async () => {
                for await (const e of iter) {
                    if(e.string()){
                        feederKVObj[e.key] = JSON.parse(e.string());
                    }
                }
            })();
            feederKV = kv;
            return kv;
        })();
    }
    return await feederKVPromise;
}

let powerMonKV,powerMonKVPromise,powerMonKVObj={},ispowerMonKVInitialized=false;
async function getPowerMonKV() {
    if (powerMonKV) return powerMonKV;
    if (!powerMonKVPromise) {
        powerMonKVPromise = (async () => {
            const kv = await js.views.kv("powermon", { history: 0 });
            const iter = await kv.watch({
                key: "location.*",
                initializedFn: () => {
                    ispowerMonKVInitialized = true;
                  },
            });
            (async () => {
                for await (const e of iter) {
                    if(e.string()){
                        powerMonKVObj[e.key] = JSON.parse(e.string());
                    }
                }
            })();
            powerMonKV = kv;
            return kv;
        })();
    }
    return await powerMonKVPromise;
}
let waterFlowKV,waterFlowKVPromise,waterFlowKVObj={},iswaterFlowKVInitialized=false;
async function getWaterFlowKV() {
    if (waterFlowKV) return waterFlowKV;
    if (!waterFlowKVPromise) {
        waterFlowKVPromise = (async () => {
            const kv = await js.views.kv("waterflow", { history: 0 });
            const iter = await kv.watch({
                key: "location.*",
                initializedFn: () => {
                    iswaterFlowKVInitialized = true;
                  },
            });
            (async () => {
                for await (const e of iter) {
                    if(e.string()){
                        waterFlowKVObj[e.key] = JSON.parse(e.string());
                    }
                }
            })();
            waterFlowKV = kv;
            return kv;
        })();
    }
    return await waterFlowKVPromise;
}
let waterLevelKV,waterLevelKVPromise,waterLevelKVObj={},iswaterLevelKVInitialized=false;
async function getWaterLevelKV() {
    if (waterLevelKV) return waterLevelKV;
    if (!waterLevelKVPromise) {
        waterLevelKVPromise = (async () => {
            const kv = await js.views.kv("waterlevel", { history: 0 });
            const iter = await kv.watch({
                key: "location.*",
                initializedFn: () => {
                    iswaterLevelKVInitialized = true;
                  },
            });
            (async () => {
                for await (const e of iter) {
                    if(e.string()){
                        waterLevelKVObj[e.key] = JSON.parse(e.string());
                    }
                }
            })();
            waterLevelKV = kv;
            return kv;
        })();
    }
    return await waterLevelKVPromise;
}

let waterPumpKV,waterPumpKVPromise,waterPumpKVObj={},iswaterPumpKVInitialized=false;
async function getWaterPumpKV() {
    if (waterPumpKV) return waterPumpKV;
    if (!waterPumpKVPromise) {
        waterPumpKVPromise = (async () => {
            const kv = await js.views.kv("waterpump", { history: 0 });
            const iter = await kv.watch({
                key: "location.*",
                initializedFn: () => {
                    iswaterPumpKVInitialized = true;
                  },
            });
            (async () => {
                for await (const e of iter) {
                    if(e.string()){
                        waterPumpKVObj[e.key] = JSON.parse(e.string());
                    }
                }
            })();
            waterPumpKV = kv;
            return kv;
        })();
    }
    return await waterPumpKVPromise;
}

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

                if (aeratorLocationId && pondId) {
                    dataToInsert.push({
                        locationid: aeratorLocationId,
                        pondid: pondId,
                        vtgfault: reading.vtgFault || 0,
                        voltage: reading.voltage || 0,
                        currentfault: currentFault,
                        current: current,
                        state: onOffState,
                        epoch: reading.epoch+'',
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
            await Promise.all(dataToInsert.map((reading) => saveAeratorRedingToKV(reading)));
        }
    } catch (error) {
        console.log('processAeratorSensorReadingsAndSaveToKV error')
        console.log(error);
    }
})

export const saveAeratorRedingToKV = (async (reading) => {
    try {
        aeratorsKV = await getAeratorsKV();
        if (!reading.locationid || !reading.epoch) {
            return;
        }
        let key = `location.${reading.locationid}`, value = reading;
        
        if(aeratorsKVObj[key]){
            let obj=aeratorsKVObj[key];
            if(obj){
                const entryEpoch = parseInt(obj.epoch || 0);
                const valueEpoch = parseInt(value.epoch || 0);
                if (entryEpoch <= valueEpoch) {
                    console.log('saving to kv');
                    await aeratorsKV.put(key, JSON.stringify(value));
                }
            }
            return ;
        }

        const entry = await aeratorsKV.get(key);
        if (!entry) {
            await aeratorsKV.put(key, JSON.stringify(value));
        }
        else {
            const entryValue = entry.json();
            const entryEpoch = parseInt(entryValue.epoch || 0);
            const valueEpoch = parseInt(value.epoch || 0);

            if (entryEpoch <= valueEpoch) {
                console.log('saving to kv ');
                await aeratorsKV.put(key, JSON.stringify(value));
            }
        }
    } catch (error) {
        console.log('saveAeratorRedingToKV error')
        console.log(error);
    }
});


export const getAeratorReadingsFromKV = (async (locationId) => {
    try {
        aeratorsKV = await getAeratorsKV();
        if (!locationId) {
            return;
        }
        let key = `location.${locationId}`;
        const entry = await aeratorsKV.get(key);
        if (!entry) {
            return;
        }
        return entry.json();
    } catch (error) {
        console.log('getAeratorReadingsFromKV error')
        console.log(error);
        throw error;
    }
});

export const getAllAeratorReadingsFromKV = (async () => {
    try {
        if(isaeratorsKVInitialized){
            return Object.values(aeratorsKVObj)
        }

        aeratorsKV = await getAeratorsKV();

        const keysForValues = [];
        const keys = await aeratorsKV.keys("location.*"); // Returns array of keys
        for await (const key of keys) {
            keysForValues.push(key);
        }
       
        // const allValues = await Promise.all(
        //   keysForValues.map(async (key) => {
        //     return aeratorsKV.get(key);   // Step 3: Fetch value for each key
        //   })
        // );
        let allValuesJson=[];
        for await (const key of keysForValues) {
            if(aeratorsKVObj[key]){
                allValuesJson.push(aeratorsKVObj[key])
            }else{
                const entry = await aeratorsKV.get(key);
                aeratorsKVObj[key] = entry.json();
                allValuesJson.push(aeratorsKVObj[key])
            }
        }
        return allValuesJson;

    } catch (error) {
        console.log('getAllAeratorReadingsFromKV error')
        console.log(error);
        throw error;
    }
});

// ###################################### Aquabot ######################################
export const saveAquabotRedingToKV = (async (reading) => {
    try {
        aquabotKV = await getAquabotKV();
        if (!reading.aquabotLocationId || !reading.epoch) {
            return;
        }
        let key = `location.${reading.aquabotLocationId}`, value = reading;

        const entry = await aquabotKV.get(key);
        if (!entry) {
            await aquabotKV.put(key, JSON.stringify(value));
        }
        else {
            const entryValue = entry.json();
            const entryEpoch = parseInt(entryValue.epoch || 0);
            const valueEpoch = parseInt(value.epoch || 0);

            if (entryEpoch <= valueEpoch) {
                await aquabotKV.put(key, JSON.stringify(value));
            }
        }
    } catch (error) {
        console.log('saveAquabotRedingToKV error')
        console.log(error);
    }
});

export const getAllAquabotReadingsFromKV = (async () => {
    try {
        if(isaquabotKVInitialized){
            return Object.values(aquabotKVObj)
        }
        aquabotKV = await getAquabotKV();

        const keysForValues = [];
        const keys = await aquabotKV.keys("location.*"); // Returns array of keys
        for await (const key of keys) {
            keysForValues.push(key);
        }
        
        // const allValues = await Promise.all(
        //   keysForValues.map(async (key) => {
        //     return aquabotKV.get(key);   // Step 3: Fetch value for each key
        //   })
        // );
        let allValues=[];
        for await (const key of keysForValues) {
            if(aquabotKVObj[key]){
                allValues.push(aquabotKVObj[key])
            }else{
                const entry = await aquabotKV.get(key);
                aquabotKVObj[key] = entry.json();
                allValues.push(aquabotKVObj[key])
            }
        }
        return allValues;

    } catch (error) {
        console.log('getAllAquabotReadingsFromKV error')
        console.log(error);
        throw error;
    }
});

// ###################################### DO ######################################

export const saveDoRedingToKV = (async (reading) => {
    try {
        doKV = await getDoKV();
        if (!reading.pondId || !reading.epoch || !reading.pondId.trim()) {
            return;
        }
        let key = `pond.${reading.pondId}`, value = reading;

        const entry = await doKV.get(key);
        if (!entry) {
            await doKV.put(key, JSON.stringify(value));
        }
        else {
            const entryValue = entry.json();
            const entryEpoch = parseInt(entryValue.epoch || 0);
            const valueEpoch = parseInt(value.epoch || 0);

            if (entryEpoch <= valueEpoch) {
                await doKV.put(key, JSON.stringify(value));
            }
        }
    } catch (error) {
        console.log('saveDoRedingToKV error')
        console.log(error);
    }
});

export const getAllDoReadingsFromKV = (async () => {
    try {
        if(isdoKVInitialized){
            return Object.values(doKVObj)
        }
        doKV = await getDoKV();

        const keysForValues = [];
        const keys = await doKV.keys("pond.*"); // Returns array of keys
        for await (const key of keys) {
            keysForValues.push(key);
        }
        
        let allValues=[];
        for await (const key of keysForValues) {
            if(doKVObj[key]){
                allValues.push(doKVObj[key])
            }else{
                const entry = await doKV.get(key);
                doKVObj[key] = entry.json();
                allValues.push(doKVObj[key])
            }
        }
        return allValues;

    } catch (error) {
        console.log('getAllDoReadingsFromKV error')
        console.log(error);
        throw error;
    }
});

// ###################################### FEEDER ######################################
export const saveFeederRedingToKV = (async (reading) => {
    try {
        feederKV = await getFeederKV();
        if (!reading.feederLocationId || !reading.epoch || !reading.feederLocationId.trim()) {
            return;
        }
        let key = `location.${reading.feederLocationId}`, value = reading;

        const entry = await feederKV.get(key);
        if (!entry || !entry.string()) {
            await feederKV.put(key, JSON.stringify(value));
        }
        else {
            const entryValue = entry.json();
            const entryEpoch = parseInt(entryValue.epoch || 0);
            const valueEpoch = parseInt(value.epoch || 0);

            if (entryEpoch <= valueEpoch) {
                await feederKV.put(key, JSON.stringify(value));
            }
        }
    } catch (error) {
        console.log('saveFeederRedingToKV error')
        console.log(error);
    }
});

export const getAllFeederReadingsFromKV = (async () => {
    try {
        if(isfeederKVInitialized){
            return Object.values(feederKVObj)
        }
        feederKV = await getFeederKV();

        const keysForValues = [];
        const keys = await feederKV.keys("location.*"); // Returns array of keys
        for await (const key of keys) {
            keysForValues.push(key);
        }
        
        let allValues=[];
        for await (const key of keysForValues) {
            if(feederKVObj[key]){
                allValues.push(feederKVObj[key])
            }else{
                const entry = await feederKV.get(key);
                feederKVObj[key] = entry.json();
                allValues.push(feederKVObj[key])
            }
        }
        return allValues;

    } catch (error) {
        console.log('getAllFeederReadingsFromKV error')
        console.log(error);
        throw error;
    }
});

// ###################################### POWER MON ######################################
export const savePowerMonRedingToKV = (async (reading) => {
    try {
        powerMonKV = await getPowerMonKV();
        if (!reading.locationId || !reading.epoch || !reading.locationId.trim()) {
            return;
        }
        let key = `location.${reading.locationId}`, value = reading;

        const entry = await powerMonKV.get(key);
        if (!entry) {
            await powerMonKV.put(key, JSON.stringify(value));
        }
        else {
            const entryValue = entry.json();
            const entryEpoch = parseInt(entryValue.epoch || 0);
            const valueEpoch = parseInt(value.epoch || 0);

            if (entryEpoch <= valueEpoch) {
                await powerMonKV.put(key, JSON.stringify(value));
            }
        }
    } catch (error) {
        console.log('savePowerMonRedingToKV error')
        console.log(error);
    }
});

export const getAllPowerMonReadingsFromKV = (async () => {
    try {
        if(ispowerMonKVInitialized){
            return Object.values(powerMonKVObj)
        }
        powerMonKV = await getPowerMonKV();

        const keysForValues = [];
        const keys = await powerMonKV.keys("location.*"); // Returns array of keys
        for await (const key of keys) {
            keysForValues.push(key);
        }
        
        // const allValues = await Promise.all(
        //   keysForValues.map(async (key) => {
        //     return powerMonKV.get(key);   // Step 3: Fetch value for each key
        //   })
        // );
        let allValues=[];
        for await (const key of keysForValues) {
            if(powerMonKVObj[key]){
                allValues.push(powerMonKVObj[key])
            }else{
                const entry = await powerMonKV.get(key);
                powerMonKVObj[key] = entry.json();
                allValues.push(powerMonKVObj[key])
            }
        }
        return allValues;

    } catch (error) {
        console.log('getAllPowerMonReadingsFromKV error')
        console.log(error);
        throw error;
    }
});


//########## WATER FLOW ##########
export const saveWaterFlowRedingToKV = (async (reading) => {
    try {
        waterFlowKV = await getWaterFlowKV();
        if (!reading.waterFlowLocationId || !reading.epoch || !reading.waterFlowLocationId.trim()) {
            return;
        }
        let key = `location.${reading.waterFlowLocationId}`, value = reading;

        const entry = await waterFlowKV.get(key);
        if (!entry) {
            await waterFlowKV.put(key, JSON.stringify(value));
        }
        else {
            const entryValue = entry.json();
            const entryEpoch = parseInt(entryValue.epoch || 0);
            const valueEpoch = parseInt(value.epoch || 0);

            if (entryEpoch <= valueEpoch) {
                await waterFlowKV.put(key, JSON.stringify(value));
            }
        }
    } catch (error) {
        console.log('saveWaterFlowRedingToKV error')
        console.log(error);
    }
});

export const getAllWaterFlowReadingsFromKV = (async () => {
    try {
        if(iswaterFlowKVInitialized){
            return Object.values(waterFlowKVObj)
        }
        waterFlowKV = await getWaterFlowKV();

        const keysForValues = [];
        const keys = await waterFlowKV.keys("location.*"); // Returns array of keys
        for await (const key of keys) {
            keysForValues.push(key);
        }
        
        // const allValues = await Promise.all(
        //   keysForValues.map(async (key) => {
        //     return waterFlowKV.get(key);   // Step 3: Fetch value for each key
        //   })
        // );
        let allValues=[];
        for await (const key of keysForValues) {
            if(waterFlowKVObj[key]){
                allValues.push(waterFlowKVObj[key])
            }else{
                const entry = await waterFlowKV.get(key);
                waterFlowKVObj[key] = entry.json();
                allValues.push(waterFlowKVObj[key])
            }
        }
        return allValues;

    } catch (error) {
        console.log('getAllWaterFlowReadingsFromKV error')
        console.log(error);
        throw error;
    }
});

// ########################## water level ##########################


export const saveWaterLevelRedingToKV = (async (reading) => {
    try {
        waterLevelKV = await getWaterLevelKV();
        if (!reading.locationId || !reading.epoch || !reading.locationId.trim()) {
            return;
        }
        let key = `location.${reading.locationId}`, value = reading;

        const entry = await waterLevelKV.get(key);
        if (!entry) {
            await waterLevelKV.put(key, JSON.stringify(value));
        }
        else {
            const entryValue = entry.json();
            const entryEpoch = parseInt(entryValue.epoch || 0);
            const valueEpoch = parseInt(value.epoch || 0);

            if (entryEpoch <= valueEpoch) {
                await waterLevelKV.put(key, JSON.stringify(value));
            }
        }
    } catch (error) {
        console.log('saveWaterLevelRedingToKV error')
        console.log(error);
    }
});

export const getAllWaterLevelReadingsFromKV = (async () => {
    try {
        if(iswaterLevelKVInitialized){
            return Object.values(waterLevelKVObj)
        }
        waterLevelKV = await getWaterLevelKV();

        const keysForValues = [];
        const keys = await waterLevelKV.keys("location.*"); // Returns array of keys
        for await (const key of keys) {
            keysForValues.push(key);
        }
        
        // const allValues = await Promise.all(
        //   keysForValues.map(async (key) => {
        //     return waterLevelKV.get(key);   // Step 3: Fetch value for each key
        //   })
        // );
        let allValues=[];
        for await (const key of keysForValues) {
            if(waterLevelKVObj[key]){
                allValues.push(waterLevelKVObj[key])
            }else{
                const entry = await waterLevelKV.get(key);
                waterLevelKVObj[key] = entry.json();
                allValues.push(waterLevelKVObj[key])
            }
        }
        return allValues;

    } catch (error) {
        console.log('getAllWaterLevelReadingsFromKV error')
        console.log(error);
        throw error;
    }
});

// ########################## water pump ##########################


export const saveWaterPumpRedingToKV = (async (reading) => {
    try {
        waterPumpKV = await getWaterPumpKV();
        if (!reading.locationId || !reading.epoch || !reading.locationId.trim()) {
            return;
        }
        let key = `location.${reading.locationId}`, value = reading;

        const entry = await waterPumpKV.get(key);
        if (!entry) {
            await waterPumpKV.put(key, JSON.stringify(value));
        }
        else {
            const entryValue = entry.json();
            const entryEpoch = parseInt(entryValue.epoch || 0);
            const valueEpoch = parseInt(value.epoch || 0);

            if (entryEpoch <= valueEpoch) {
                await waterPumpKV.put(key, JSON.stringify(value));
            }
        }
    } catch (error) {
        console.log('saveWaterPumpRedingToKV error')
        console.log(error);
    }
});

export const getAllWaterPumpReadingsFromKV = (async () => {
    try {
        if(iswaterPumpKVInitialized){
            return Object.values(waterPumpKVObj)
        }
        waterPumpKV = await getWaterPumpKV();

        const keysForValues = [];
        const keys = await waterPumpKV.keys("location.*"); // Returns array of keys
        for await (const key of keys) { 
            keysForValues.push(key);
        }
        
        let allValues=[];
        for await (const key of keysForValues) {
            if(waterPumpKVObj[key]){
                allValues.push(waterPumpKVObj[key])
            }else{
                const entry = await waterPumpKV.get(key);
                waterPumpKVObj[key] = entry.json();
                allValues.push(waterPumpKVObj[key])
            }
        }
        return allValues;

    } catch (error) {
        console.log('getAllWaterPumpReadingsFromKV error')
        console.log(error);
        throw error;
    }
});
    