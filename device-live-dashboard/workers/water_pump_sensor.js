import 'dotenv/config'
import { AckPolicy, connect, JSONCodec } from "nats";
import { insertBulkWaterPumpingReadingsToDB } from '../interfaces/db/water_pump_sensor.js';
import { ensureConsumer } from '../interfaces/nats/nats_context.js';
const nc = await connect({ servers: "localhost" });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

await ensureConsumer(jsm, "WATER_PUMP", {
    name: "sync-water-pump-pg",
    durable_name: "sync-water-pump-pg",
    ack_policy: AckPolicy.Explicit,
});

const consumerA = await js.consumers.get("WATER_PUMP", "sync-water-pump-pg");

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
                const { tenantId = "", farmId = "", pumpingStationId = "", deviceId = "", locationId = "", epoch, inLitres = 0, outLitres = 0, useLitres = 0, inFlow = 0, outFlow = 0, useFlow = 0, inTime = 0, outTime = 0, useTime = 0, locationName = "", oilPressure = 0, engineTemp = 0, engineRpm = 0, runHrs = 0, engineState = 0, isHistory = 0, rssi = 0, controllerMode = 0, onOffSince = 0, controllersConnected = 0, type = 0, amps = 0, voltage = 0, pumpState = 0, LLVoltage = 0, Voltage_R = 0, Voltage_Y = 0, Voltage_B = 0 } = item;
                dataToInsert.push(
                    {
                        tenantId, farmId, pumpingStationId, deviceId, locationId, epoch, epochDate, inLitres, outLitres, useLitres, inFlow, outFlow, useFlow, inTime, outTime, useTime, locationName, oilPressure, engineTemp, engineRpm, runHrs, engineState, isHistory, rssi,controllerMode, onOffSince,  controllersConnected,type,amps,voltage, pumpState, LLVoltage, Voltage_R, Voltage_Y, Voltage_B
                    }
                );
            }
            m.ack();
        }
        if (dataToInsert.length > 0) {
            await insertBulkWaterPumpingReadingsToDB(dataToInsert);
        }
    } catch (error) {
        console.log(error);
    }
    finally {
        dataToInsert.length = 0;
        dataToInsert = null;
    }


};
pull();
setInterval(pull, 2000);

