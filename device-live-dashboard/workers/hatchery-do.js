import 'dotenv/config';
import { AckPolicy, connect, JSONCodec } from "nats";
import { bulkInsertHatcheryDoReadingsToDB } from "../interfaces/db/do.js";
import { ensureConsumer } from '../interfaces/nats/nats_context.js';

const nc = await connect({ servers: process.env.NATS_HOST || "localhost", reconnect: true, maxReconnectAttempts: -1, reconnectTimeWait: 2000 });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

await ensureConsumer(jsm, "HATCHERY_DO", {
    name: "sync-hatchery-do-pg",
    durable_name: "sync-hatchery-do-pg",
    ack_policy: AckPolicy.Explicit,
});
const consumerA = await js.consumers.get("HATCHERY_DO", "sync-hatchery-do-pg");
console.log(`[hatchery-do] worker started, connected to NATS (${process.env.NATS_HOST || "localhost"}), polling HATCHERY_DO...`);

const pull = async () => {
    let dataToInsert = [];
    try {
        const iter = await consumerA.fetch({ max_messages: 100, expires: 1000 });
        for await (const m of iter) {
            let item = jc.decode(m.msg.data);
            if (item.epoch && item.tankId) {
                let {
                    tankId = '',
                    TankName = '',
                    hatcheryId = '',
                    name = '',
                    deviceId = '',
                    fwVer = 0,
                    isReboot = 0,
                    wifiSSId = '',
                    rssi = 0,
                    reasonForPacket = '',
                    epoch = 0,
                    userName = '',
                    isRtcSynced = 0,
                    isHistory = 0,
                    lat = 0,
                    long = 0,
                    saturationPCT = 0,
                    temp = 0,
                    salinity = 0,
                    operationMode = 2,
                    localIp = "",
                    rfId = "",
                    routerMacId = "",
                    locationId = "",
                    tenantId = ""
                } = item;
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(epoch);
                let epochDate = dtFromEpoc.toISOString();
                dataToInsert.push({
                    tankId,
                    tankName: TankName,
                    hatcheryId,
                    name,
                    deviceId,
                    fwVer,
                    isReboot,
                    wifiSSId,
                    rssi,
                    reasonForPacket,
                    epoch,
                    epochDate,
                    userName,
                    isRtcSynced,
                    isHistory,
                    lat,
                    long,
                    do: item.do,
                    saturationPCT,
                    temp,
                    salinity,
                    operationMode,
                    localIp,
                    rfId,
                    routerMacId,
                    locationId,
                    tenantId
                });
            }
            m.ack();
        }
        if (dataToInsert.length > 0) {
            const inserted = await bulkInsertHatcheryDoReadingsToDB(dataToInsert);
            console.log(`[hatchery-do] inserted ${inserted} reading(s):`,
                dataToInsert.map(x => ({ tankId: x.tankId, tankName: x.tankName, do: x.do, salinity: x.salinity, epoch: x.epoch })));
        }
    } catch (error) {
        console.log(error);
    }
};

const schedule = async () => {
    await pull();
    setTimeout(schedule, 2000);
};
schedule();
