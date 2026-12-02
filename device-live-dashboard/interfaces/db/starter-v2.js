import { logger } from '../logger.js';
import { pool } from './db_context.js';
import { driver } from './neo4j_context.js';

// Writers/readers for the Starter V2 tables. See
// migrations/create_starter_v2_tables.sql and workers/starter-v2.js.
//
// The nested V2 packet is split in two:
//   packet            -> iot.starter_v2        (one row per packet)
//   packet.ports[]    -> iot.starter_v2_ports  (one row per port)
//
// V2 deliberately does not write to the V1 tables (iot.aerator / iot.aerator_lr),
// nor to iot.pumpmon_d_sessions (that table is for PUMPMON-D 'S' frames only).

const STARTER_COLUMNS = [
    'device_id', 'location_id', 'farm_id', 'fw_version', 'frame_type',
    'epoch', 'epoch_date', 'last_fw_upd_epoch',
    'ss_id', 'bss_id', 'rssi', 'default_bssid', 'prev_ap_bssid',
    'ap_switch_rsn', 'prev_ap_switch_rsn', 'pref_scan_st', 'pref_sw_st',
    'timeout_interval', 'offline_timeout_interval', 'bkp_sequence', 'remaining_to_cloud',
    'p_mode', 'vtg_fault', 'voltage', 'inp_supply_voltage', 'temperature',
    'total_hp', 'no_dio', 'routine_called',
    'v_ryb', 'phase_loss', 'fault_codes', 'ports'
];

const PORT_COLUMNS = [
    'device_id', 'starter_location_id', 'farm_id', 'epoch', 'epoch_date', 'frame_type',
    'fw_version', 'rssi', 'vtg_fault', 'voltage', 'total_hp', 'no_dio',
    'port', 'aerator_location_id', 'pond_id', 'mode', 'on_off_state',
    'current', 'current_fault', 'low_current_warning', 'port_operated'
];

// jsonb columns need an explicit cast -- node-postgres sends them as text otherwise.
const JSONB_COLUMNS = new Set(['v_ryb', 'phase_loss', 'fault_codes', 'ports']);

const buildBulkInsert = (table, columns, rows) => {
    const params = [];
    const valuePlaceholders = rows.map(row => {
        const rowPlaceholders = columns.map(col => {
            params.push(row[col] === undefined ? null : row[col]);
            return JSONB_COLUMNS.has(col) ? `$${params.length}::jsonb` : `$${params.length}`;
        });
        return `(${rowPlaceholders.join(',')})`;
    });
    const sql = `INSERT INTO ${table} (${columns.join(',')}) VALUES ${valuePlaceholders.join(',')}`;
    return { sql, params };
};

export const insertBulkStarterV2ReadingsToDB = async (rows) => {
    if (!Array.isArray(rows) || rows.length === 0) return;
    try {
        const { sql, params } = buildBulkInsert('iot.starter_v2', STARTER_COLUMNS, rows);
        await pool.query(sql, params);
    } catch (error) {
        logger.error(`[STARTER-V2] starter insert failed: ${error.message}`);
        throw error;
    }
};

export const insertBulkStarterV2PortsToDB = async (rows) => {
    if (!Array.isArray(rows) || rows.length === 0) return;
    try {
        const { sql, params } = buildBulkInsert('iot.starter_v2_ports', PORT_COLUMNS, rows);
        await pool.query(sql, params);
    } catch (error) {
        logger.error(`[STARTER-V2] ports insert failed: ${error.message}`);
        throw error;
    }
};

// Reader behind GET /api/starter-v2/getStarterHistory. Returns the starter-level
// rows with their ports nested back under `ports`, mirroring the packet shape.
export const getStarterV2ReadingsFromDB = async (deviceId, limit) => {
    try {
        const sql = `
            WITH frames AS (
                SELECT
                    device_id, location_id, farm_id, fw_version, frame_type,
                    epoch, epoch_date, last_fw_upd_epoch,
                    ss_id, bss_id, rssi, p_mode, vtg_fault, voltage,
                    inp_supply_voltage, temperature, total_hp, no_dio, routine_called,
                    v_ryb, phase_loss, fault_codes, created_at
                FROM iot.starter_v2
                WHERE device_id = $1
                ORDER BY epoch_date DESC
                LIMIT $2
            )
            SELECT
                f.device_id             AS "deviceId",
                f.location_id           AS "locationId",
                f.farm_id               AS "farmId",
                f.fw_version            AS "fwVersion",
                f.frame_type            AS "frameType",
                f.epoch,
                f.epoch_date            AS "epochDate",
                f.last_fw_upd_epoch     AS "lastFwUpdEpoch",
                f.ss_id                 AS "ssId",
                f.bss_id                AS "bssId",
                f.rssi,
                f.p_mode                AS "p_Mode",
                f.vtg_fault             AS "vtgFault",
                f.voltage,
                f.inp_supply_voltage    AS "inpSupplyVoltage",
                f.temperature,
                f.total_hp              AS "totalHp",
                f.no_dio                AS "noDIO",
                f.routine_called        AS "routineCalled",
                f.v_ryb                 AS "v_ryb",
                f.phase_loss            AS "phase_loss",
                f.fault_codes           AS "faultCodes",
                f.created_at            AS "createdAt",
                COALESCE(p.ports, '[]'::jsonb) AS "ports"
            FROM frames f
            LEFT JOIN LATERAL (
                SELECT jsonb_agg(
                           jsonb_build_object(
                               'aeratorLocationId', sp.aerator_location_id,
                               'port',              sp.port,
                               'pondId',            sp.pond_id,
                               'mode',              sp.mode,
                               'onOffState',        sp.on_off_state,
                               'current',           sp.current,
                               'currentFault',      sp.current_fault,
                               'lowCurrentWarning', sp.low_current_warning,
                               'portOperated',      sp.port_operated
                           ) ORDER BY sp.port
                       ) AS ports
                FROM iot.starter_v2_ports sp
                WHERE sp.device_id = f.device_id
                  AND sp.epoch = f.epoch
                  AND sp.epoch_date = f.epoch_date
            ) p ON TRUE
            ORDER BY f.epoch_date DESC;
        `;
        const result = await pool.query(sql, [deviceId, limit]);
        return result.rows || [];
    } catch (error) {
        logger.error(`[STARTER-V2] readings query failed: ${error.message}`);
        throw error;
    }
};

// Latest state of V2 starter-driven aerators, keyed by AeratorLocation.id
// (the iot.starter_v2_ports counterpart of getAeratorStatesByLocationIdsFromDB).
export const getStarterV2PortStatesByLocationIdsFromDB = async (locationIds) => {
    try {
        const sql = `
            SELECT DISTINCT ON (aerator_location_id)
                aerator_location_id AS "locationId",
                on_off_state = 1 AS state
            FROM iot.starter_v2_ports
            WHERE aerator_location_id = ANY($1)
            ORDER BY aerator_location_id, epoch_date DESC
        `;
        const result = await pool.query(sql, [locationIds]);
        return result.rows;
    } catch (error) {
        logger.error(`[STARTER-V2] port state query failed: ${error.message}`);
        throw error;
    }
};

// Config for a V2 starter. Same Neo4j aerator chain as V1, but returns the port
// list shaped for the nested packet (one entry per port, min/max current inline).
export const getStarterV2ConfigFromDB = async (deviceId) => {
    const session = driver.session();
    try {
        const query = `
          MATCH(s:Starter{deviceId:"${deviceId}"})<-[:HAS]-(sl:StarterLocation)-[:OPERATES]->(al:AeratorLocation)<-[:AERATORS_CONTAINS]-(a:Aerators)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(sec:Sector)<-[:FARM_CONTAINS]-(f:Farm)
          RETURN {
            portNo:al.port, alId:al.id, alName:al.name, pndId:p.id, pondName:p.name,
            hp:coalesce(al.hp,0), sequenceNumber:coalesce(al.sequenceNumber,0),
            minVoltage:coalesce(sl.minVoltage,0), maxVoltage:coalesce(sl.maxVoltage,0),
            minCurrents:coalesce(sl.minCurrents,"[]"), maxCurrents:coalesce(sl.maxCurrents,"[]"),
            locationId:sl.id, farmId:f.id, tz:coalesce(f.timezone,"")
          }
          ORDER BY al.port
        `;
        const result = await session.run(query, {});
        return result.records;
    } catch (error) {
        logger.error(`[STARTER-V2] config query failed: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

