import 'dotenv/config'
import { AckPolicy, connect, JSONCodec } from "nats";
import { insertBulkApfcReadingsToDB } from '../interfaces/db/apfc.js';
import { ensureConsumer } from '../interfaces/nats/nats_context.js';
const nc = await connect({ servers: process.env.NATS_HOST || "localhost", reconnect: true, maxReconnectAttempts: -1, reconnectTimeWait: 2000 });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

await ensureConsumer(jsm, "APFC", {
    name: "sync-apfc-pg",
    durable_name: "sync-apfc-pg",
    ack_policy: AckPolicy.All,
});

const consumerA = await js.consumers.get("APFC", "sync-apfc-pg");

const pull = async () => {
    let iter = await consumerA.fetch({ max_messages: 100, expires: 1000 });
    let dataToInsert = [];
    let messages = [];
    try {
        for await (const m of iter) {
            messages.push(m)
            let item = jc.decode(m.msg.data);
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                const {
                    tenantId = 'ax', deviceId, name, siteId, fwVer, epoch, reasonForPacket,
                    locationId, isHistory,
                    // deviceType arrives as "DeviceType" (capital D) in the device packet
                    deviceType, DeviceType,
                    // connectivity
                    ssid, rssi, routerMac, apSwitchRsn, defaultBSSID, prefScanSt, prefSwSt,
                    prevApSwitchRsn, prevApBssid,
                    // electrical
                    volt, PF, lead, PFamp, KVAr, KVA, L1amp, L2amp, VoltR, phase_loss, totalLoad,
                    // energy counters
                    MWh, MVAh, MVArh, kW,
                    // apfc control / decision
                    isAPFC, enableApfc, targetPF, apfcSelKVAR, apfcOnKVAR, relayStatus, capStatus,
                    method, reqKvarLookup, reqKvarFormula, reqKvarUsed, totalKVAr,
                    apfcDecision, decision, decisionMsg, selectedCtrl, selectedKVAr,
                    forceLead, apfcBlock,
                    // diagnostics / status
                    diagDoneToday, diagStatus, fault, faultCodes, powerSense, powerStatus,
                    meterStatus, nvsSaveCount, bakQueued
                } = item;
                dataToInsert.push(
                    {
                        tenantId, deviceId, name, deviceType: deviceType ?? DeviceType, siteId, fwVer, epoch, epochDate,
                        reasonForPacket, locationId, isHistory,
                        ssid, rssi, routerMac, apSwitchRsn, defaultBSSID, prefScanSt, prefSwSt,
                        prevApSwitchRsn, prevApBssid,
                        volt, PF, lead, PFamp, KVAr, KVA, L1amp, L2amp, VoltR, phase_loss, totalLoad,
                        MWh, MVAh, MVArh, kW,
                        isAPFC, enableApfc, targetPF, apfcSelKVAR, apfcOnKVAR, relayStatus, capStatus,
                        method, reqKvarLookup, reqKvarFormula, reqKvarUsed, totalKVAr,
                        apfcDecision: apfcDecision ?? decision, decisionMsg, selectedCtrl, selectedKVAr,
                        forceLead, apfcBlock,
                        diagDoneToday, diagStatus, fault, faultCodes, powerSense, powerStatus,
                        meterStatus, nvsSaveCount, bakQueued
                    }
                );
            }
        }
        if (dataToInsert.length > 0) {
            await insertBulkApfcReadingsToDB(dataToInsert);
        }
        if (messages.length > 0) {
            await messages[messages.length - 1].ack();
            console.log(`Batch of ${messages.length} messages acknowledged.`);
        }
    } catch (error) {
        console.log(error);
    }
    finally {
        dataToInsert.length = 0;
        messages.length = 0;
        dataToInsert = null;
        messages = null;
    }


};
pull();
setInterval(pull, 2000);
