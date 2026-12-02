import 'dotenv/config'
import { AckPolicy, connect, JSONCodec } from "nats";
import { indexBulkDataToELK } from "../interfaces/elk.js";
import { config } from 'dotenv';
import { ensureConsumer } from '../interfaces/nats/nats_context.js';
const nc = await connect({ servers: process.env.NATS_HOST || "localhost", reconnect: true, maxReconnectAttempts: -1, reconnectTimeWait: 2000 });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

// await jsm.consumers.delete('DO',"sync-do-elk");
await ensureConsumer(jsm, "DO", {
    name: "sync-do-elk",
    durable_name: "sync-do-elk",
    ack_policy: AckPolicy.None,
});
const doConsumer = await js.consumers.get("DO", "sync-do-elk");

const syncDOToELK = async () => {
    const index = 'iot-do';
    let batch = []
    try {
        let iter = await doConsumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                batch.push({ index: { _index: index } });
                batch.push({ ...item, "@timestamp": epochDate });
            }
        }
        if (batch.length > 0) {
            await indexBulkDataToELK(index, batch);
            console.log('Synced DO batch of records to ELK')
        }
    } catch (error) {
        console.log(error);
    } finally {
        batch.length = 0;
        batch = null;
    }

};
syncDOToELK();
setInterval(syncDOToELK, 2000);

await ensureConsumer(jsm, "HATCHERY_DO", {
    name: "sync-hatchery-do-elk",
    durable_name: "sync-hatchery-do-elk",
    ack_policy: AckPolicy.None,
});
const hatcheryDoConsumer = await js.consumers.get("HATCHERY_DO", "sync-hatchery-do-elk");

const syncHatcheryDOToELK = async () => {
    const index = 'iot-hatchery-do';
    let batch = []
    try {
        let iter = await hatcheryDoConsumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                batch.push({ index: { _index: index } });
                batch.push({ ...item, "@timestamp": epochDate });
            }
        }
        if (batch.length > 0) {
            await indexBulkDataToELK(index, batch);
            console.log('Synced HATCHERY DO batch of records to ELK')
        }
    } catch (error) {
        console.log(error);
    } finally {
        batch.length = 0;
        batch = null;
    }

};
syncHatcheryDOToELK();
setInterval(syncHatcheryDOToELK, 2000);


await ensureConsumer(jsm, "STARTER", {
    name: "sync-starter-elk",
    durable_name: "sync-starter-elk",
    ack_policy: AckPolicy.None,
});
const starterConsumer = await js.consumers.get("STARTER", "sync-starter-elk");
const syncStarterToELK = async () => {
    const index = 'iot-starter';
    let batch = []
    try {
        let iter = await starterConsumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                batch.push({ index: { _index: index } });
                batch.push({ ...item, "@timestamp": epochDate });
            }
        }
        
        if (batch.length > 0) {
            await indexBulkDataToELK(index, batch);
            console.log('Synced STARTER batch of records to ELK')
        }
    } catch (error) {
        console.log(error);
    } finally {
        batch.length = 0;
        batch = null;
    }

};
syncStarterToELK();
setInterval(syncStarterToELK, 2000);




await ensureConsumer(jsm, "FEEDER", {
    name: "sync-feeder-elk",
    durable_name: "sync-feeder-elk",
    ack_policy: AckPolicy.None,
});
const feederConsumer = await js.consumers.get("FEEDER", "sync-feeder-elk");
const syncfeederToELK = async () => {
    const index = 'iot-feeder';
    let batch = []
    try {
        let iter = await feederConsumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                // Explicit _id so a resent packet for the same feeder location+epoch+frameType
                // overwrites instead of creating a duplicate doc.
                batch.push({ index: { _index: index, _id: `${item.feederLocationId}_${item.epoch}_${item.frameType || ''}` } });
                batch.push({ ...item, "@timestamp": epochDate });
            }
        }
        if (batch.length > 0) {
            await indexBulkDataToELK(index, batch);
            console.log('Synced FEEDER batch of records to ELK')
        }
    } catch (error) {
        console.log(error);
    } finally {
        batch.length = 0;
        batch = null;
    }

};
syncfeederToELK();
setInterval(syncfeederToELK, 2000);



await ensureConsumer(jsm, "MDASH_FEEDER", {
    name: "sync-mdash-feeder-elk",
    durable_name: "sync-mdash-feeder-elk",
    ack_policy: AckPolicy.None,
});
const mdashFeederConsumer = await js.consumers.get("MDASH_FEEDER", "sync-mdash-feeder-elk");
const syncMdashFeederToELK = async () => {
    const index = 'iot-mdash-feeder';
    let batch = []
    try {
        let iter = await mdashFeederConsumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epochTime) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epochTime);
                let epochDate = dtFromEpoc.toISOString();
                batch.push({ index: { _index: index } });
                batch.push({ ...item, "@timestamp": epochDate });
            }
            await m.ack();
        }
        if (batch.length > 0) {
            await indexBulkDataToELK(index, batch);
            console.log('Synced FEEDER batch of records to ELK')
        }
    } catch (error) {
        console.log(error);
    } finally {
        batch.length = 0;
        batch = null;
    }

};
syncMdashFeederToELK();
setInterval(syncMdashFeederToELK, 2000);


await ensureConsumer(jsm, "AQUA_BOT", {
    name: "sync-aqua-bot-elk",
    durable_name: "sync-aqua-bot-elk",
    ack_policy: AckPolicy.None,
});
const aquaBotConsumer = await js.consumers.get("AQUA_BOT", "sync-aqua-bot-elk");
const syncAquaBotToELK = async () => {
    const index = 'iot-aqua-bot';
    let batch = []
    try {
        let iter = await aquaBotConsumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                batch.push({ index: { _index: index } });
                batch.push({ ...item, "@timestamp": epochDate });
            }
        }
        if (batch.length > 0) {
            await indexBulkDataToELK(index, batch);
            console.log('Synced AQUA_BOT batch of records to ELK')
        }
    } catch (error) {
        console.log(error);
    } finally {
        batch.length = 0;
        batch = null;
    }

};
syncAquaBotToELK();
setInterval(syncAquaBotToELK, 2000);




// Disabled: no longer pushing data to the iot-hydrophone ELK index.
// await ensureConsumer(jsm, "HYDROPHONE", {
//     name: "sync-hydrophone-elk",
//     durable_name: "sync-hydrophone-elk",
//     ack_policy: AckPolicy.None,
// });
// const hydrophoneConsumer = await js.consumers.get("HYDROPHONE", "sync-hydrophone-elk");
// const syncHydrophoneToELK = async () => {
//     const index = 'iot-hydrophone';
//     let batch = []
//     try {
//         let iter = await hydrophoneConsumer.fetch({ max_messages: 1000, expires: 5000 });
//         for await (const m of iter) {
//             let item = jc.decode(m.msg.data);
//             if (item.timestamp) {
//                 let dtFromEpoc = new Date(0);
//                 dtFromEpoc.setSeconds(item.timestamp);
//                 let epochDate = dtFromEpoc.toISOString();
//                 batch.push({ index: { _index: index } });
//                 batch.push({ ...item, "@timestamp": epochDate });
//                 await m.ack();
//             }
//         }
//         if (batch.length > 0) {
//             await indexBulkDataToELK(index, batch);
//             console.log(`Synced HYDROPHONE batch of ${ batch.length} records to ELK`)
//         }
//     } catch (error) {
//         console.log(error);
//     } finally {
//         batch.length = 0;
//         batch = null;
//     }

// };
// syncHydrophoneToELK();
// setInterval(syncHydrophoneToELK, 2000);

await ensureConsumer(jsm, "HYDROPHONE_TO_FEEDER_UPDATES", {
    name: "sync-hydrophone-to-feeder-updates-elk",
    durable_name: "sync-hydrophone-to-feeder-updates-elk",
    ack_policy: AckPolicy.None,
});
const hydrophoneToFeederUpdatesConsumer = await js.consumers.get("HYDROPHONE_TO_FEEDER_UPDATES", "sync-hydrophone-to-feeder-updates-elk");
const syncHydrophoneToFeederUpdatesToELK = async () => {
    const index = 'iot-hydrophone-to-feeder-updates';
    let batch = []
    try {
        let iter = await hydrophoneToFeederUpdatesConsumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                // slotPaused is mapped as long in this index; newer firmware sends a boolean
                if (typeof item.slotPaused === 'boolean') item.slotPaused = item.slotPaused ? 1 : 0;
                batch.push({ index: { _index: index, _id: `${item.hydrophoneLocationId}_${item.epoch}` } });
                batch.push({ ...item, "@timestamp": epochDate });
            }
        }
        if (batch.length > 0) {
            await indexBulkDataToELK(index, batch);
            console.log('Synced HYDROPHONE TO FEEDER UPDATES batch of records to ELK')
        }
    } catch (error) {
        console.log(error);
    } finally {
        batch.length = 0;
        batch = null;
    }

};
syncHydrophoneToFeederUpdatesToELK();
setInterval(syncHydrophoneToFeederUpdatesToELK, 2000);


await ensureConsumer(jsm, "FEEDER_TO_HYDROPHONE_UPDATES", {
    name: "sync-feeder_to_hydrophone_updates-elk",
    durable_name: "sync-feeder_to_hydrophone_updates-elk",
    ack_policy: AckPolicy.None,
});
const feederTohydrophoneUpdatesConsumer = await js.consumers.get("FEEDER_TO_HYDROPHONE_UPDATES", "sync-feeder_to_hydrophone_updates-elk");
const syncFeederUpdatesToHydrophoneToELK = async () => {
    const index = 'iot-feeder-to-hydrophone-updates';
    let batch = []
    try {
        let iter = await feederTohydrophoneUpdatesConsumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                batch.push({ index: { _index: index } });
                batch.push({ ...item, isConsecutive: !!item.isConsecutive, "@timestamp": epochDate });
            }
        }
        if (batch.length > 0) {
            await indexBulkDataToELK(index, batch);
            console.log('Synced FEEDER TO HYDROPHONE UPDATES batch of records to ELK')
        }
    } catch (error) {
        console.log(error);
    } finally {
        batch.length = 0;
        batch = null;
    }

};
syncFeederUpdatesToHydrophoneToELK();
setInterval(syncFeederUpdatesToHydrophoneToELK, 2000);


await ensureConsumer(jsm, "WATER_PUMP", {
    name: "sync-water-pump-elk",
    durable_name: "sync-water-pump-elk",
    ack_policy: AckPolicy.None,
});
const waterPumpConsumer = await js.consumers.get("WATER_PUMP", "sync-water-pump-elk");
const syncwaterPumpToELK = async () => {
    const index = 'iot-water-pump';
    let batch = []
    try {
        let iter = await waterPumpConsumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                batch.push({ index: { _index: index } });
                batch.push({ ...item, "@timestamp": epochDate });
            }
        }
        if (batch.length > 0) {
            await indexBulkDataToELK(index, batch);
            console.log('Synced WATER PUMP batch of records to ELK')
        }
    } catch (error) {
        console.log(error);
    } finally {
        batch.length = 0;
        batch = null;
    }

};
syncwaterPumpToELK();
setInterval(syncwaterPumpToELK, 2000);

await ensureConsumer(jsm, "WATER_LEVEL_SENSOR", {
    name: "sync-water-level-sensor-elk",
    durable_name: "sync-water-level-sensor-elk",
    ack_policy: AckPolicy.None,
});
const waterLevelSensorConsumer = await js.consumers.get("WATER_LEVEL_SENSOR", "sync-water-level-sensor-elk");
const syncWaterLevelSensorToELK = async () => {
    const index = 'iot-water-level-sensor';
    let batch = [];
    try {
        let iter = await waterLevelSensorConsumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                batch.push({ index: { _index: index } });
                batch.push({ ...item, "@timestamp": epochDate });
            }
        }
        if (batch.length > 0) {
            await indexBulkDataToELK(index, batch);
            console.log('Synced Water Level Sensor batch of records to ELK');
        }
    } catch (error) {
        console.log(error);
    } finally {
        batch.length = 0;
        batch = null;
    }
};
syncWaterLevelSensorToELK();
setInterval(syncWaterLevelSensorToELK, 2000);

await ensureConsumer(jsm, "WATER_LEVEL_MON", {
    name: "sync-water-level-mon-elk",
    durable_name: "sync-water-level-mon-elk",
    ack_policy: AckPolicy.None,
});
const waterLevelMonConsumer = await js.consumers.get("WATER_LEVEL_MON", "sync-water-level-mon-elk");

const syncWaterLevelMonToELK = async () => {
    const index = 'iot-water-level-mon';
    let batch = []
    try {
        let iter = await waterLevelMonConsumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                batch.push({ index: { _index: index } });
                batch.push({ ...item, "@timestamp": epochDate });
            }
        }
        if (batch.length > 0) {
            await indexBulkDataToELK(index, batch);
            console.log('Synced Water Level Monitor batch of records to ELK')
        }
    } catch (error) {
        console.log(error);
    } finally {
        batch.length = 0;
        batch = null;
    }
};
syncWaterLevelMonToELK();
setInterval(syncWaterLevelMonToELK, 2000);


await ensureConsumer(jsm, "WATER_FLOW_MON", {
    name: "sync-water-flow-mon-elk",
    durable_name: "sync-water-flow-mon-elk",
    ack_policy: AckPolicy.None,
});
const waterFlowMonConsumer = await js.consumers.get("WATER_FLOW_MON", "sync-water-flow-mon-elk");

const syncWaterFlowMonToELK = async () => {
    const index = 'iot-water-flow-mon';
    let batch = []
    try {
        let iter = await waterFlowMonConsumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                batch.push({ index: { _index: index } });
                batch.push({ ...item, "@timestamp": epochDate });
            }
        }
        if (batch.length > 0) {
            await indexBulkDataToELK(index, batch);
            console.log('Synced Water Flow Monitor batch of records to ELK')
        }
    } catch (error) {
        console.log(error);
    } finally {
        batch.length = 0;
        batch = null;
    }
};
syncWaterFlowMonToELK();
setInterval(syncWaterFlowMonToELK, 2000);
 


await ensureConsumer(jsm, "FEEDER_UPDATES", {
    name: "sync-feeder-updates-elk",
    durable_name: "sync-feeder-updates-elk",
    ack_policy: AckPolicy.None,
});
const feederUpdatesConsumer = await js.consumers.get("FEEDER_UPDATES", "sync-feeder-updates-elk");
const syncFeederUpdatesToELK = async () => {
    const index = 'iot-feeder-updates';
    let batch = []
    try {
        let iter = await feederUpdatesConsumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                batch.push({ index: { _index: index } });
                batch.push({ ...item, "@timestamp": epochDate });
            }
        }
        if (batch.length > 0) {
            await indexBulkDataToELK(index, batch);
            console.log('Synced FEEDER UPDATES batch of records to ELK')
        }
    } catch (error) {
        console.log(error);
    } finally {
        batch.length = 0;
        batch = null;
    }

};
syncFeederUpdatesToELK();
setInterval(syncFeederUpdatesToELK, 2000);




await ensureConsumer(jsm, "GET_CONFIG", {
    name: "sync-config-elk",
    durable_name: "sync-config-elk",
    ack_policy: AckPolicy.None,
});
const getconfigConsumer = await js.consumers.get("GET_CONFIG", "sync-config-elk");
const syncGetConfigToELK = async () => {
    const index = 'iot-get-config';
    let batch = []
    try {
        let iter = await getconfigConsumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
             if(item.deviceId){
                let dtFromEpoc = new Date();
                let epochDate = dtFromEpoc.toISOString();
                batch.push({ index: { _index: index } });
                batch.push({device:item.device, deviceId:item.deviceId, "@timestamp": epochDate,config:JSON.stringify(item) });
             }
        }
        if (batch.length > 0) {
            await indexBulkDataToELK(index, batch);
            console.log('Synced GET CONFIG batch of records to ELK')
        }
    } catch (error) {
        console.log(error);
    } finally {
        batch.length = 0;
        batch = null;
    }

};
syncGetConfigToELK();
setInterval(syncGetConfigToELK, 2000);


await ensureConsumer(jsm, "POWER_MON", {
    name: "sync-power-mon-elk",
    durable_name: "sync-power-mon-elk",
    ack_policy: AckPolicy.None,
});
const powermonConsumer = await js.consumers.get("POWER_MON", "sync-power-mon-elk");
const syncPowerMonToELK = async () => {
    const index = 'iot-power-mon';
    let batch = []
    try {
        let iter = await powermonConsumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                batch.push({ index: { _index: index } });
                batch.push({ ...item, "@timestamp": epochDate });
            }
        }
        if (batch.length > 0) {
            await indexBulkDataToELK(index, batch);
            console.log('Synced POWER MON batch of records to ELK')
        }
    } catch (error) {
        console.log(error);
    } finally {
        batch.length = 0;
        batch = null;
    }

};
syncPowerMonToELK();
setInterval(syncPowerMonToELK, 2000);


await ensureConsumer(jsm, "APFC", {
    name: "sync-apfc-elk",
    durable_name: "sync-apfc-elk",
    ack_policy: AckPolicy.None,
});
const apfcConsumer = await js.consumers.get("APFC", "sync-apfc-elk");
const syncApfcToELK = async () => {
    const index = 'iot-apfc';
    let batch = []
    try {
        let iter = await apfcConsumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                batch.push({ index: { _index: index } });
                batch.push({ ...item, "@timestamp": epochDate });
            }
        }
        if (batch.length > 0) {
            await indexBulkDataToELK(index, batch);
            console.log('Synced APFC batch of records to ELK')
        }
    } catch (error) {
        console.log(error);
    } finally {
        batch.length = 0;
        batch = null;
    }

};
syncApfcToELK();
setInterval(syncApfcToELK, 2000);


await ensureConsumer(jsm, "FEEDER_CONFIG_ZONE", {
    name: "sync-feeder-config-zone-elk",
    durable_name: "sync-feeder-config-zone-elk",
    ack_policy: AckPolicy.None,
});
const feederConfigZoneConsumer = await js.consumers.get("FEEDER_CONFIG_ZONE", "sync-feeder-config-zone-elk");
const syncFeederConfigZoneToELK = async () => {
    const index = 'iot-feeder-config-zone';
    let batch = []
    try {
        let iter = await feederConfigZoneConsumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            let epochDate = new Date().toISOString();
            batch.push({ index: { _index: index } });
            batch.push({ ...item, "@timestamp": epochDate });
        }
        if (batch.length > 0) {
            await indexBulkDataToELK(index, batch);
            console.log('Synced FEEDER CONFIG ZONE batch of records to ELK')
        }
    } catch (error) {
        console.log(error);
    } finally {
        batch.length = 0;
        batch = null;
    }

};
syncFeederConfigZoneToELK();
setInterval(syncFeederConfigZoneToELK, 2000);

await ensureConsumer(jsm, 'TRIP_TRACKING', {
    name: 'sync-trip-tracking-elk',
    durable_name: 'sync-trip-tracking-elk',
    ack_policy: AckPolicy.None,
});
const tripTrackingElkConsumer = await js.consumers.get('TRIP_TRACKING', 'sync-trip-tracking-elk');

const syncTripTrackingToELK = async () => {
    const index = 'iot-trip-tracking';
    let batch = [];
    try {
        const iter = await tripTrackingElkConsumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            const item = jc.decode(m.msg.data);
            if (item.epoch) {
                const dtFromEpoch = new Date(0);
                dtFromEpoch.setSeconds(item.epoch);
                const epochDate = dtFromEpoch.toISOString();
                batch.push({ index: { _index: index, _id: `${item.deviceId}_${item.epoch}` } });
                batch.push({ ...item, '@timestamp': epochDate });
            }
        }
        if (batch.length > 0) {
            await indexBulkDataToELK(index, batch);
            console.log(`Synced trip-tracking batch of ${batch.length / 2} records to ELK`);
        }
    } catch (error) {
        console.log('[trip-tracking-elk]', error);
    } finally {
        batch = null;
    }
};
syncTripTrackingToELK();
setInterval(syncTripTrackingToELK, 2000);

await ensureConsumer(jsm, "PUMPMON_D", {
    name: "sync-pumpmon-d-elk",
    durable_name: "sync-pumpmon-d-elk",
    ack_policy: AckPolicy.None,
});
const pumpmonDConsumer = await js.consumers.get("PUMPMON_D", "sync-pumpmon-d-elk");
const syncPumpmonDToELK = async () => {
    const index = 'iot-pumpmon-d';
    let batch = []
    try {
        let iter = await pumpmonDConsumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                batch.push({ index: { _index: index } });
                batch.push({ ...item, epochDate, "@timestamp": epochDate });
            }
        }
        if (batch.length > 0) {
            await indexBulkDataToELK(index, batch);
            console.log('Synced PUMPMON_D batch of records to ELK')
        }
    } catch (error) {
        console.log(error);
    } finally {
        batch.length = 0;
        batch = null;
    }
};
syncPumpmonDToELK();
setInterval(syncPumpmonDToELK, 2000);


await ensureConsumer(jsm, "CARRIER", {
    name: "sync-carrier-elk",
    durable_name: "sync-carrier-elk",
    ack_policy: AckPolicy.None,
});
const carrierConsumer = await js.consumers.get("CARRIER", "sync-carrier-elk");
const syncCarrierToELK = async () => {
    const index = 'iot-carrier';
    let batch = []
    try {
        let iter = await carrierConsumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                batch.push({ index: { _index: index } });
                batch.push({ ...item, epochDate, "@timestamp": epochDate });
            }
        }
        if (batch.length > 0) {
            await indexBulkDataToELK(index, batch);
            console.log('Synced CARRIER batch of records to ELK')
        }
    } catch (error) {
        console.log(error);
    } finally {
        batch.length = 0;
        batch = null;
    }
};
syncCarrierToELK();
setInterval(syncCarrierToELK, 2000);


await ensureConsumer(jsm, "CARRIER_FEEDER", {
    name: "sync-carrier-feeder-elk",
    durable_name: "sync-carrier-feeder-elk",
    ack_policy: AckPolicy.None,
});
const carrierFeederConsumer = await js.consumers.get("CARRIER_FEEDER", "sync-carrier-feeder-elk");
const syncCarrierFeederToELK = async () => {
    const index = 'iot-carrier-feeder';
    let batch = []
    try {
        let iter = await carrierFeederConsumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                batch.push({ index: { _index: index } });
                batch.push({ ...item, epochDate, "@timestamp": epochDate });
            }
        }
        if (batch.length > 0) {
            await indexBulkDataToELK(index, batch);
            console.log('Synced CARRIER_FEEDER batch of records to ELK')
        }
    } catch (error) {
        console.log(error);
    } finally {
        batch.length = 0;
        batch = null;
    }
};
syncCarrierFeederToELK();
setInterval(syncCarrierFeederToELK, 2000);


await ensureConsumer(jsm, "POND_BOT", {
    name: "sync-pond-bot-elk",
    durable_name: "sync-pond-bot-elk",
    ack_policy: AckPolicy.None,
});
const pondBotConsumer = await js.consumers.get("POND_BOT", "sync-pond-bot-elk");
const syncPondBotToELK = async () => {
    const index = 'iot-aqua-bot2';
    let batch = []
    try {
        let iter = await pondBotConsumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epoch && item.epochDate) {
                batch.push({ index: { _index: index } });
                batch.push({ ...item, "@timestamp": item.epochDate });
            }
        }
        if (batch.length > 0) {
            await indexBulkDataToELK(index, batch);
            console.log('Synced POND_BOT batch of records to ELK')
        }
    } catch (error) {
        console.log(error);
    } finally {
        batch.length = 0;
        batch = null;
    }
};
syncPondBotToELK();
setInterval(syncPondBotToELK, 2000);


// ###################################### STARTER V2 ######################################
// Own consumer on the STARTER_V2 stream, independent of the Postgres consumer in
// workers/starter-v2.js, so ELK indexing and DB writes can fail apart.
await ensureConsumer(jsm, "STARTER_V2", {
    name: "sync-starter-v2-elk",
    durable_name: "sync-starter-v2-elk",
    ack_policy: AckPolicy.None,
});
const starterV2Consumer = await js.consumers.get("STARTER_V2", "sync-starter-v2-elk");
const syncStarterV2ToELK = async () => {
    const index = 'iot-starter-v2';
    let batch = []
    try {
        let iter = await starterV2Consumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                // The whole packet goes in, ports array included -- Elasticsearch
                // handles the nested objects natively.
                batch.push({ index: { _index: index } });
                batch.push({ ...item, epochDate, "@timestamp": epochDate });
            }
        }
        if (batch.length > 0) {
            await indexBulkDataToELK(index, batch);
            console.log('Synced STARTER_V2 batch of records to ELK')
        }
    } catch (error) {
        console.log(error);
    } finally {
        batch.length = 0;
        batch = null;
    }
};
syncStarterV2ToELK();
setInterval(syncStarterV2ToELK, 2000);


await ensureConsumer(jsm, "DAS", {
    name: "sync-das-elk",
    durable_name: "sync-das-elk",
    ack_policy: AckPolicy.None,
});
const dasConsumer = await js.consumers.get("DAS", "sync-das-elk");
const syncDASToELK = async () => {
    const index = 'iot-das';
    let batch = []
    try {
        let iter = await dasConsumer.fetch({ max_messages: 100, expires: 5000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                // Explicit _id so a resent/history-replay frame for the same
                // location+epoch overwrites instead of creating a duplicate doc.
                batch.push({ index: { _index: index, _id: `${item.locationId}_${item.epoch}` } });
                batch.push({ ...item, epochDate, "@timestamp": epochDate });
            }
        }
        if (batch.length > 0) {
            await indexBulkDataToELK(index, batch);
            console.log('Synced DAS batch of records to ELK')
        }
    } catch (error) {
        console.log(error);
    } finally {
        batch.length = 0;
        batch = null;
    }
};
syncDASToELK();
setInterval(syncDASToELK, 2000);
