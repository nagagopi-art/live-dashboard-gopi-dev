import 'dotenv/config'
import { AckPolicy, connect, JSONCodec } from "nats";
import { insertStartDataToDB, insertStartDataToLastReadingsToDB, getAeratorHpAndSeqByDeviceIdFromDB } from '../interfaces/db/starter.js';
import { insertFaultsToDB } from '../interfaces/db/bo.js';
import { getCurrentFaultNameFromFaultNo, getVoltageFaultNameFromFaultNo } from '../utils.js';
import { processPacketFaults } from '../api/live_aeration/aerator-fault-alert.js';
import { ensureConsumer } from '../interfaces/nats/nats_context.js';
const nc = await connect({ servers: process.env.NATS_HOST || "localhost", reconnect: true, maxReconnectAttempts: -1, reconnectTimeWait: 2000 });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

await ensureConsumer(jsm, "STARTER", {
    name: "sync-starter-pg",
    durable_name: "sync-starter-pg",
    ack_policy: AckPolicy.Explicit,
});

const consumerA = await js.consumers.get("STARTER", "sync-starter-pg");

// Cache aerator HP & sequenceNumber from Neo4j per deviceId
const aeratorHpCache = new Map();
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

const getAeratorHpLookup = async (deviceId) => {
    const cached = aeratorHpCache.get(deviceId);
    if (cached && (Date.now() - cached.fetchedAt) < CACHE_TTL) {
        return cached.data;
    }
    try {
        const records = await getAeratorHpAndSeqByDeviceIdFromDB(deviceId);
        const lookup = new Map();
        for (const record of records) {
            const item = record.get(0);
            lookup.set(item.alId, { hp: item.hp || 0, sequenceNumber: item.sequenceNumber || 0, farmId: item.farmId || '', farmName: item.farmName || '', alName: item.alName || '', pondName: item.pondName || '', sectorName: item.sectorName || '', starterName: item.starterName || '' });
        }
        aeratorHpCache.set(deviceId, { data: lookup, fetchedAt: Date.now() });
        return lookup;
    } catch (error) {
        console.error(`[SYNC-STARTER] Failed to fetch HP lookup for ${deviceId}:`, error.message);
        return cached ? cached.data : new Map();
    }
};

const pull = async () => {
    let iter = await consumerA.fetch({ max_messages: 100, expires: 1000 });
    for await (const m of iter) {
        try {
            let item = jc.decode(m.msg.data);
            console.log(`[SYNC-STARTER] Processing message: deviceId=${item.deviceId}, epoch=${item.epoch}, aeratorLocationIds=${JSON.stringify(item.aeratorLocationIds)}, pondIds=${JSON.stringify(item.pondIds)}`);

            let dataToInsert = [];
            const aeratorsForFaultCheck = [];
            let packetFarmName = '';
            let packetStarterName = '';
            let packetSectorName = '';
            const CurrentFaults = [];
            const VolateFaults = [];
            if (item.epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(item.epoch);
                let epochDate = dtFromEpoc.toISOString();
                if (!isNaN(item.vtgFault) && item.vtgFault != 0) {
                    VolateFaults.push({
                        deviceType: "Starter",
                        deviceId: item.deviceId,
                        locationId: "",
                        pondId: "",
                        type: getVoltageFaultNameFromFaultNo(item.vtgFault),
                        epoch: item.epoch,
                        epochDate: epochDate
                    });
                }

                // Get HP & sequenceNumber from Neo4j
                const hpLookup = await getAeratorHpLookup(item.deviceId);

                for (let index = 0; index < 8; index++) {
                    let aeratorLocationId = (item.aeratorLocationIds || [])[index] || '';
                    let pondId = (item.pondIds || [])[index] || '';
                    let currentFault = (item.currentFaults || [])[index] || 0;
                    let onOffState = (item.onOffStates || [])[index] || 0;
                    let current = (item.currents || [])[index] || 0;
                    // let hp = (item.hps || [])[index] || 0;

                    // hp1, sequenceNumber from Neo4j AeratorLocation node
                    const neo4jData = hpLookup.get(aeratorLocationId) || {};
                    let hp1 = neo4jData.hp || 0;
                    let sequenceNumber = neo4jData.sequenceNumber || 0;

                    if (aeratorLocationId && pondId) {
                        if (neo4jData.farmName) packetFarmName = neo4jData.farmName;
                        if (neo4jData.starterName) packetStarterName = neo4jData.starterName;
                        if (neo4jData.sectorName) packetSectorName = neo4jData.sectorName;
                        aeratorsForFaultCheck.push({
                            locationId: aeratorLocationId,
                            locationName: neo4jData.alName || '',
                            pondId: pondId,
                            pondName: neo4jData.pondName || '',
                            sequenceNumber: sequenceNumber,
                            onOffState: onOffState,
                            currentFault: currentFault,
                        });
                        const modeVal = (item.modes || [])[index];
                        dataToInsert.push({
                            vtgFault: item.vtgFault || 0,
                            voltage: item.voltage || 0,
                            epoch: item.epoch,
                            epochDate: epochDate,
                            aeratorLocationId: aeratorLocationId,
                            pondId: pondId,
                            currentFault: currentFault,
                            onOffState: onOffState,
                            rssi: item.rssi || 0,
                            deviceId: item.deviceId || '',
                            current: current,
                            // hp: hp,
                            hp1: hp1,
                            sequenceNumber: sequenceNumber,
                            noDIO: (item.noDIO || false) === true,
                            farmId: item.farmId || neo4jData.farmId || '',
                            mode: modeVal != null ? modeVal : null
                        });

                        if (!VolateFaults.length > 0 && (item.frameType || '').toUpperCase() === 'F' && currentFault !== 0) {
                            CurrentFaults.push({
                                deviceType: "Aerator",
                                deviceId: item.deviceId,
                                locationId: aeratorLocationId,
                                pondId: pondId,
                                type: getCurrentFaultNameFromFaultNo(currentFault),
                                epoch: item.epoch,
                                epochDate: epochDate
                            });
                        }
                    }
                }
            }
            console.log(`[SYNC-STARTER] dataToInsert.length=${dataToInsert.length}`);
            if (dataToInsert.length > 0) {
                console.log(`[SYNC-STARTER] Inserting ${dataToInsert.length} records:`, JSON.stringify(dataToInsert[0]));
                try {
                    await Promise.all([insertStartDataToDB(dataToInsert),insertStartDataToLastReadingsToDB(dataToInsert)]);
                    console.log(`[SYNC-STARTER] Successfully inserted ${dataToInsert.length} records`);
                } catch (insertError) {
                    console.error(`[SYNC-STARTER] Insert failed:`, insertError.message);
                    console.error(`[SYNC-STARTER] Sample data:`, JSON.stringify(dataToInsert[0]));
                    throw insertError;
                }
            } else {
                console.log(`[SYNC-STARTER] Skipping insert - no valid aeratorLocationId/pondId pairs found`);
            }
            if (CurrentFaults.length > 0 || VolateFaults.length > 0) {
                await insertFaultsToDB([...CurrentFaults, ...VolateFaults]);
            }

            // Device-fault tracking + WhatsApp alert (starter vtgFault + aerator currentFaults).
            // Stores newly-opened faults in bo.device_fault (deduped per entity, resolved on
            // code 0) and reports per packet, clubbed by farm. Best-effort — never blocks ack.
            if (item.epoch && aeratorsForFaultCheck.length > 0) {
                processPacketFaults({
                    deviceId: item.deviceId || '',
                    farmId: item.farmId || dataToInsert[0]?.farmId || '',
                    farmName: packetFarmName,
                    starterName: packetStarterName,
                    sectorName: packetSectorName,
                    vtgFault: item.vtgFault || 0,
                    aerators: aeratorsForFaultCheck,
                    epoch: item.epoch,
                })
                    .then(r => {
                        if (r.opened > 0) {
                            console.log(`[SYNC-STARTER][DEVICE-FAULT] stored: farm=${packetFarmName || item.farmId} module=${packetSectorName || '—'} new=${r.opened} realtimeSent=${r.sent}`);
                        }
                    })
                    .catch(err => console.error(`[SYNC-STARTER] device fault processing failed: ${err.message}`));
            }

            m.ack()
        } catch (error) {
            console.log(error);
        }
    }
};
pull();
setInterval(pull, 2000);

