import 'dotenv/config';
import { AckPolicy, connect, JSONCodec } from "nats";
import { logger } from '../interfaces/logger.js';
import { ensureConsumer } from '../interfaces/nats/nats_context.js';
import {
    insertBulkStarterV2ReadingsToDB,
    insertBulkStarterV2PortsToDB
} from '../interfaces/db/starter-v2.js';

// Consumes the nested Starter V2 packets published to the STARTER_V2 stream by
// /api/starter-v2/createStarterReadingsV2 and splits each one across two tables:
//
//   the packet itself -> iot.starter_v2        (one row per packet)
//   packet.ports[]    -> iot.starter_v2_ports  (one row per port)
//
// See migrations/create_starter_v2_tables.sql. V2 deliberately does not write to
// the V1 tables (iot.aerator / iot.aerator_lr), nor to iot.pumpmon_d_sessions
// (that table is for PUMPMON-D 'S' frames only).

const nc = await connect({ servers: process.env.NATS_HOST || "localhost", reconnect: true, maxReconnectAttempts: -1, reconnectTimeWait: 2000 });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

await ensureConsumer(jsm, "STARTER_V2", {
    name: "sync-starter-v2-pg",
    durable_name: "sync-starter-v2-pg",
    ack_policy: AckPolicy.Explicit,
});

const consumer = await js.consumers.get("STARTER_V2", "sync-starter-v2-pg");

const toEpochDate = (epoch) => {
    const d = new Date(0);
    d.setUTCSeconds(epoch);
    return d.toISOString();
};

// Devices send booleans for these, but a missing field should stay NULL rather
// than silently becoming false.
const toBool = (v) => (v === null || v === undefined ? null : v === true);

const toNum = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};

// v_ryb / phase_loss / faultCodes go in whole as jsonb.
const toJson = (v) => (v === null || v === undefined ? null : JSON.stringify(v));

// Starter-level context is denormalised onto every port row so aerator queries
// need no join back to a starter table.
const mapPortRow = (item, port, epochDate) => ({
    device_id: item.deviceId || '',
    starter_location_id: item.locationId || '',
    farm_id: item.farmId || '',
    epoch: item.epoch,
    epoch_date: epochDate,
    frame_type: item.frameType || '',
    fw_version: item.fwVersion || '',
    rssi: toNum(item.rssi),
    vtg_fault: toNum(item.vtgFault),
    voltage: toNum(item.voltage),
    total_hp: toNum(item.totalHp),
    no_dio: toBool(item.noDIO),

    port: toNum(port.port),
    aerator_location_id: port.aeratorLocationId || '',
    pond_id: port.pondId || '',
    mode: toNum(port.mode),
    on_off_state: toNum(port.onOffState),
    current: toNum(port.current),
    current_fault: toNum(port.currentFault),
    low_current_warning: toNum(port.lowCurrentWarning),
    port_operated: toNum(port.portOperated)
});

const mapStarterFrame = (item, epochDate) => ({
    device_id: item.deviceId || '',
    location_id: item.locationId || '',
    farm_id: item.farmId || '',
    fw_version: item.fwVersion || '',
    frame_type: item.frameType || '',

    epoch: item.epoch,
    epoch_date: epochDate,
    last_fw_upd_epoch: toNum(item.lastFwUpdEpoch),

    ss_id: item.ssId || '',
    bss_id: item.bssId || '',
    rssi: toNum(item.rssi),
    default_bssid: item.defaultBSSID || '',
    prev_ap_bssid: item.prevApBssid || '',
    ap_switch_rsn: toNum(item.apSwitchRsn),
    prev_ap_switch_rsn: toNum(item.prevApSwitchRsn),
    pref_scan_st: toNum(item.prefScanSt),
    pref_sw_st: toNum(item.prefSwSt),
    timeout_interval: toNum(item.timeoutInterval),
    offline_timeout_interval: toNum(item.offlineTimeoutInterval),
    bkp_sequence: toNum(item.bkpSequence),
    remaining_to_cloud: toNum(item.remainingToCloud),

    p_mode: toNum(item.p_Mode),
    vtg_fault: toNum(item.vtgFault),
    voltage: toNum(item.voltage),
    inp_supply_voltage: toNum(item.inpSupplyVoltage),
    temperature: toNum(item.temperature),
    total_hp: toNum(item.totalHp),
    no_dio: toBool(item.noDIO),
    routine_called: toBool(item.routineCalled),

    v_ryb: toJson(item.v_ryb),
    phase_loss: toJson(item.phase_loss),
    fault_codes: toJson(item.faultCodes),

    // The ports array kept whole, alongside the per-port rows written to
    // iot.starter_v2_ports.
    ports: toJson(Array.isArray(item.ports) ? item.ports : [])
});

const pull = async () => {
    const iter = await consumer.fetch({ max_messages: 100, expires: 1000 });
    const starterRows = [];
    const portRows = [];
    const messagesAck = [];

    for await (const m of iter) {
        messagesAck.push(m);
        try {
            const item = jc.decode(m.msg.data);
            if (!item || !item.epoch || !item.deviceId) continue;

            const epochDate = toEpochDate(item.epoch);
            starterRows.push(mapStarterFrame(item, epochDate));

            // A frame may legitimately carry no ports; only fan out when present.
            for (const port of (Array.isArray(item.ports) ? item.ports : [])) {
                if (!port || typeof port !== 'object') continue;
                portRows.push(mapPortRow(item, port, epochDate));
            }
        } catch (error) {
            logger.error(`[STARTER-V2] decode error: ${error.message}`);
        }
    }

    if (starterRows.length > 0) {
        try {
            await insertBulkStarterV2ReadingsToDB(starterRows);
            logger.info(`[STARTER-V2] inserted ${starterRows.length} starter rows`);
        } catch (error) {
            logger.error(`[STARTER-V2] starter insert failed: ${error.message}`);
        }
    }

    if (portRows.length > 0) {
        try {
            await insertBulkStarterV2PortsToDB(portRows);
            logger.info(`[STARTER-V2] inserted ${portRows.length} port rows`);
        } catch (error) {
            logger.error(`[STARTER-V2] ports insert failed: ${error.message}`);
        }
    }

    for (const m of messagesAck) {
        m.ack();
    }
};

pull();
setInterval(pull, 2000);
