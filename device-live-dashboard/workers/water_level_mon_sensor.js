import 'dotenv/config'
import { AckPolicy, connect, JSONCodec } from "nats";
import { insertBulkWaterLevelMonReadingsToDB } from '../interfaces/db/water_level_mon_sensor.js';
import { ensureConsumer } from '../interfaces/nats/nats_context.js';
const nc = await connect({ servers: "localhost" });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

await ensureConsumer(jsm, "WATER_LEVEL_MON", {
    name: "sync-water-level-mon-pg",
    durable_name: "sync-water-level-mon-pg",
    ack_policy: AckPolicy.Explicit,
});

const consumerA = await js.consumers.get("WATER_LEVEL_MON", "sync-water-level-mon-pg");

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
                const { tenantId = "", farmId = "",  monitoringStationId = "", deviceId = "",name="",routerMacId="", pondId="",pondName = "", locationId = "",locationName = "", epoch=0, waterLevel = 0,  isHistory = false, rssi = 0,fwVer = 0 ,isReboot=0,frameType="",long=0,lat=0} = item;
                dataToInsert.push(
                    {
                        tenantId, farmId,  monitoringStationId, deviceId,name,routerMacId, pondId,pondName, locationId,locationName ,epoch, epochDate, waterLevel,  isHistory, rssi,fwVer,isReboot,frameType,lat,long
                    }
                );
            }
            m.ack();
        }
        if (dataToInsert.length > 0) {
            await insertBulkWaterLevelMonReadingsToDB(dataToInsert);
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
