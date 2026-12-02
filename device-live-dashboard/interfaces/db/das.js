import { logger } from '../logger.js';
import { pool } from './db_context.js'
import { driver } from './neo4j_context.js';

const str = (v) => `'${String(v ?? '').replace(/'/g, "''")}'`;
const num = (v) => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? 'NULL' : Number(v));
const bool = (v) => (v === null || v === undefined ? 'NULL' : (v ? 'true' : 'false'));
const strOrNull = (v) => (v === null || v === undefined || v === '' ? 'NULL' : str(v));

export const insertBulkDASReadingsToDB = async (data) => {
  try {
      let sql = `
      insert into iot.das(frame_type, device_id, fw_version, last_firmware_update_epoch, ssid, bssid, rssi, battery_voltage, epoch, epoch_date, tz_hr, tz_min, is_history, backup_sequence, remaining_to_cloud, is_reboot, location_id, farm_id, pond_id, device_enabled, mode, engine_state, engine_sub_state, engine_status, fault_status, rpm, lifetime_hours, lifetime_start_count, session_active, session_start_time, session_end_time, session_duration, last_stop_reason, aerator_location_id)
      VALUES`+ data.map(x => {
          return `(${str(x.frameType)},${str(x.deviceId)},${str(x.fwVersion)},${num(x.lastFirmwareUpdateEpoch)},${str(x.ssid)},${str(x.bssid)},${num(x.rssi)},${num(x.batteryVoltage)},${num(x.epoch) === 'NULL' ? 0 : num(x.epoch)},'${x.epochDate}',${num(x.tzHr)},${num(x.tzMin)},${num(x.isHistory) === 'NULL' ? 0 : num(x.isHistory)},${num(x.backupSequence)},${num(x.remainingToCloud)},${num(x.isReboot)},${str(x.locationId)},${str(x.farmId)},${str(x.pondId)},${bool(x.deviceEnabled)},${num(x.mode)},${num(x.engineState)},${num(x.engineSubState)},${num(x.engineStatus)},${num(x.faultStatus)},${num(x.rpm)},${num(x.lifetimeHours)},${num(x.lifetimeStartCount)},${bool(x.sessionActive)},${num(x.sessionStartTime)},${num(x.sessionEndTime)},${num(x.sessionDuration)},${str(x.lastStopReason)},${strOrNull(x.aeratorLocationId)})`;
      }).join(',');
      await pool.query(sql, [])
  } catch (error) {
      logger.error(error.message);
      throw (error);
  }
}

// thresholds/calibration are stored as JSON strings on the DASLocation node
// (Neo4j cannot hold nested maps as properties) -- expanded back into real
// objects in the API layer.
export const getDASConfigFromDB = async (deviceId) => {
    const session = driver.session()
    try {
        let query = `
          MATCH(das:DAS{deviceId:"${deviceId}"})<-[:HAS]-(dasl:DASLocation)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
          OPTIONAL MATCH (dasl)-[:OPERATES]->(al:AeratorLocation)
          RETURN {
            tz:frm.timezone,farmId:frm.id,locationId:dasl.id,locationName:dasl.name,pondId:p.id,deviceEnabled:coalesce(dasl.deviceEnabled,true),thresholdsJson:coalesce(dasl.thresholds,dasl.thresholdsJson),calibrationJson:coalesce(dasl.calibration,dasl.calibrationJson),aeratorLocationId:coalesce(al.id,'')
          }
          `;

        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

// iot.das_aerator -- the aerator side of each DAS reading (one row per reading
// for a DAS that OPERATES an AeratorLocation). state is precomputed with
// isDASAeratorRunning so queries can treat it like iot.aerator.state.
// aerator_location_id = AeratorLocation.id; das_location_id = DASLocation.id
// (x.locationId on a DAS reading is the DASLocation).
export const insertBulkDASAeratorReadingsToDB = async (data) => {
  try {
      let sql = `
      insert into iot.das_aerator(device_id, aerator_location_id, das_location_id, farm_id, pond_id, hp, sequence_number, engine_state, engine_sub_state, state, rpm, mode, epoch, epoch_date)
      VALUES`+ data.map(x => {
          return `(${str(x.deviceId)},${str(x.aeratorLocationId)},${strOrNull(x.locationId)},${strOrNull(x.farmId)},${strOrNull(x.pondId)},${num(x.hp)},${num(x.sequenceNumber)},${num(x.engineState)},${num(x.engineSubState)},${bool(isDASAeratorRunning(x.engineState, x.engineSubState))},${num(x.rpm)},${num(x.mode)},${num(x.epoch) === 'NULL' ? 0 : num(x.epoch)},'${x.epochDate}')`;
      }).join(',');
      await pool.query(sql, [])
  } catch (error) {
      logger.error(error.message);
      throw (error);
  }
}

// The AeratorLocation a DAS drives: DAS <-HAS- DASLocation -OPERATES-> AeratorLocation
// (same shape as Starter <-HAS- StarterLocation -OPERATES-> AeratorLocation).
// Used by the DAS worker to tag readings that arrive without aeratorLocationId
// and to fill hp / sequenceNumber on iot.das_aerator rows.
export const getDASAeratorLookupFromDB = async (deviceId) => {
    const session = driver.session();
    try {
        const result = await session.run(`
            MATCH (das:DAS {deviceId: $deviceId})<-[:HAS]-(:DASLocation)-[:OPERATES]->(al:AeratorLocation)
                  <-[:AERATORS_CONTAINS]-(:Aerators)<-[:POND_CONTAINS|ZONE_CONTAINS*1..2]-(p:Pond)
                  <-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(f:Farm)
            RETURN {
                aeratorLocationId: al.id,
                aeratorName: coalesce(al.name, al.id),
                hp: coalesce(al.hp, 0),
                sequenceNumber: coalesce(al.sequenceNumber, 0),
                pondId: p.id,
                farmId: f.id
            } AS aerator
            LIMIT 1
        `, { deviceId });
        return result.records.length ? result.records[0].get('aerator') : null;
    } finally {
        await session.close();
    }
};

// Every enabled DAS in a pond with the aerator it drives. A disabled DAS is left
// out: it never runs, so its aerator would always look out of step with a routine.
export const getDASAeratorsForPondFromDB = async (pondId) => {
    const session = driver.session();
    try {
        const result = await session.run(`
            MATCH (p:Pond {id: $pondId})-[:POND_CONTAINS]->(:Aerators)-[:AERATORS_CONTAINS]->(al:AeratorLocation)
                  <-[:OPERATES]-(dasl:DASLocation)-[:HAS]->(das:DAS)
            WHERE coalesce(dasl.deviceEnabled, true) = true
            RETURN DISTINCT das.deviceId AS deviceId, al.id AS locationId, coalesce(al.sequenceNumber, 0) AS sequenceNumber
        `, { pondId });
        return result.records.map(r => ({
            deviceId: r.get('deviceId'),
            locationId: r.get('locationId'),
            sequenceNumber: r.get('sequenceNumber'),
        })).filter(d => d.deviceId && d.locationId);
    } finally {
        await session.close();
    }
};

export const getDASDevicesByPondId = async (pondId) => {
    const aerators = await getDASAeratorsForPondFromDB(pondId);
    return [...new Set(aerators.map(d => d.deviceId))];
};

// Latest state of DAS-driven aerators, keyed by AeratorLocation.id
// (the iot.das_aerator counterpart of getAeratorStatesByLocationIdsFromDB).
export const getDASAeratorStatesByLocationIdsFromDB = async (locationIds) => {
    const sql = `
        SELECT DISTINCT ON (aerator_location_id)
            aerator_location_id AS "locationId",
            state
        FROM iot.das_aerator
        WHERE aerator_location_id = ANY($1)
        ORDER BY aerator_location_id, epoch_date DESC
    `;
    const result = await pool.query(sql, [locationIds]);
    return result.rows;
};

// DAS engine -> aerator on/off.
//   engineState:    0 Off, 1 On
//   engineSubState: 0 Idle, 1 Priming, 2 Cranking, 3 Running
// The aerator only counts as running once the engine is On and Running;
// priming and cranking are start-up phases, not aeration.
export const isDASAeratorRunning = (engineState, engineSubState) =>
    Number(engineState) === 1 && Number(engineSubState) === 3;
