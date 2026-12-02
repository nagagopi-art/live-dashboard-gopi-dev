import 'dotenv/config'
import { AckPolicy, connect, JSONCodec } from "nats";
import { insertBulkLineThermoSenseReadingsToDB } from '../interfaces/db/processing-plant/line-thermo-sense.js';
import { ensureConsumer } from '../interfaces/nats/nats_context.js';
const nc = await connect({ servers: "localhost" });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

await ensureConsumer(jsm, "LINE_THERMOSENSE", {
    name: "sync-line-thermosense-pg",
    durable_name: "sync-line-thermosense-pg",
    ack_policy: AckPolicy.Explicit,
});

const consumerA = await js.consumers.get("LINE_THERMOSENSE", "sync-line-thermosense-pg");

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
                    const { tenantId="",deviceId = "", locationId = "", lineId = "", locationName = "", temperature = 0, temperatureType = "", temperatureFault = 0, periodicCheckFault = 0,epoch } = item;
                    dataToInsert.push(
                        {
                            tenantId,  deviceId, locationId, lineId, locationName, temperature, temperatureType, temperatureFault, periodicCheckFault, epoch, epochDate
                        }
                    );
            }
            m.ack();
        }
        if (dataToInsert.length > 0) {
            await insertBulkLineThermoSenseReadingsToDB(dataToInsert);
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

