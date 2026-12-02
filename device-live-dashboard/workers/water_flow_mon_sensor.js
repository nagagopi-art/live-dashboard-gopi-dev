import 'dotenv/config'
import { AckPolicy, connect, JSONCodec } from "nats";
import { insertBulkWaterFlowReadingsToDB } from '../interfaces/db/water_flow_mon_sensor.js';
import { logger } from '../interfaces/logger.js';
import { ensureConsumer } from '../interfaces/nats/nats_context.js';
const nc = await connect({ servers: "localhost" });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

await ensureConsumer(jsm, "WATER_FLOW_MON", {
    name: "sync-water-flow-pg",
    durable_name: "sync-water-flow-pg",
    ack_policy: AckPolicy.Explicit,
});

const consumerA = await js.consumers.get("WATER_FLOW_MON", "sync-water-flow-pg");

const pull = async () => {
    let iter = await consumerA.fetch({ max_messages: 100, expires: 1000 });
    let dataToInsert = [];
    try {
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                const {
                    tenantId = "", farmId = "", monitoringStationId = "", deviceId = "", name = "", routerMacId = "", waterFlowLocationId = "", waterFlowLocationName = "", epoch = 0, waterFlow = 0, isHistory = false, rssi = 0, fwVer = 0, isReboot = 0, frameType = "", long = 0, lat = 0,
                    localIp = "", restartReason = 0, waterPumpLocationId = "", waterPumpLocationName = "", waterPumpingStationName = "", isConfig = 0, seqNo = 0, reasonForConfigUpdate = 0, isConfigUpdated = 0
                } = item;
                dataToInsert.push({
                    tenantId: tenantId,
                    farmId: farmId,
                    frameType: frameType,
                    monitoringStationId: monitoringStationId,
                    deviceId: deviceId,
                    name: name,
                    routerMacId: routerMacId,
                    localIp: localIp,
                    fwVer: fwVer,
                    isReboot: isReboot,
                    restartReason: restartReason,
                    rssi: rssi,
                    epoch: epoch,
                    epochDate: epochDate,
                    lat: lat,
                    long: long,
                    farmId: farmId,
                    waterFlowLocationId: waterFlowLocationId,
                    waterFlowLocationName: waterFlowLocationName,
                    waterPumpLocationId: waterPumpLocationId,
                    waterPumpLocationName: waterPumpLocationName,
                    monitoringStationId: monitoringStationId,
                    waterPumpingStationName: waterPumpingStationName,
                    tenantId: tenantId,
                    waterFlow: waterFlow,
                    isConfig: isConfig,
                    seqNo: seqNo,
                    isHistory: isHistory,
                    reasonForConfigUpdate: reasonForConfigUpdate,
                    isConfigUpdated: isConfigUpdated
                });
            }
            m.ack();
        }
        if (dataToInsert.length > 0) {
            await insertBulkWaterFlowReadingsToDB(dataToInsert);
        }
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
    finally {
        dataToInsert.length = 0;
        dataToInsert = null;
    }
};

pull();
setInterval(pull, 2000);
