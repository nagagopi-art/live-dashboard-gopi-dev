import 'dotenv/config'
import { AckPolicy, connect, JSONCodec } from "nats";
import { insertBulkWaterLevelSensorReadingsToDB } from '../interfaces/db/water_level_sensor.js';
import { ensureConsumer } from '../interfaces/nats/nats_context.js';

const nc = await connect({ servers: "localhost" });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

await ensureConsumer(jsm, "WATER_LEVEL_SENSOR", {
    name: "sync-water-level-sensor-pg",
    durable_name: "sync-water-level-sensor-pg",
    ack_policy: AckPolicy.Explicit,
});

const consumer = await js.consumers.get("WATER_LEVEL_SENSOR", "sync-water-level-sensor-pg");

const pull = async () => {
    let iter = await consumer.fetch({ max_messages: 100, expires: 1000 });
    let dataToInsert = [];
    try {
        for await (const m of iter) {
            const item = jc.decode(m.msg.data);
            if (item.epoch) {
                const dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                const epochDate = dtFromEpoc.toISOString();
                const {
                    deviceId = "", name = "", routerMacId = "", localIp = "",
                    fwVer = 0, isReboot = 0, wifiSSId = "", rssi = 0,
                    epoch = 0, localOffsetTimeMin = 0, LocalOffsetTimeHour = 0,
                    waterlevelLocationId = "", distance = 0, current_mA = 0,
                    sensorStatus = "", isHistory = 0, isRtcSynced = 0,
                    reasonForPacket = ""
                } = item;
                dataToInsert.push({
                    deviceId, name, routerMacId, localIp,
                    fwVer, isReboot, wifiSSId, rssi,
                    epoch, epochDate, localOffsetTimeMin,
                    localOffsetTimeHour: LocalOffsetTimeHour,
                    waterlevelLocationId, distance,
                    currentMa: current_mA, sensorStatus,
                    isHistory, isRtcSynced, reasonForPacket
                });
            }
            m.ack();
        }
        if (dataToInsert.length > 0) {
            await insertBulkWaterLevelSensorReadingsToDB(dataToInsert);
        }
    } catch (error) {
        console.log(error);
    } finally {
        dataToInsert.length = 0;
        dataToInsert = null;
    }
};

pull();
setInterval(pull, 2000);
