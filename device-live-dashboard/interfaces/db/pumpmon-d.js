import { logger } from '../logger.js';
import { pool } from './db_context.js'
import { driver } from './neo4j_context.js';
import { getSqlTimeZoneFromTimezone } from '../../utils.js';

const str = (v) => `'${String(v ?? '').replace(/'/g, "''")}'`;
const num = (v) => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? 'NULL' : Number(v));
const bool = (v) => (v === null || v === undefined ? 'NULL' : (v ? 'true' : 'false'));
const jsonb = (v) => (v === null || v === undefined ? 'NULL' : `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`);

export const insertBulkPumpmonDReadingsToDB = async (data) => {
  try {
      let sql = `
      insert into iot.pumpmon_d(tenant_id, frame_type, device_type, device_id, fw_version, last_firmware_update_epoch, local_ip, wifi_ssid, rssi, battery_voltage, epoch, epoch_date, tz_hr, tz_min, local_offset_time_min, is_history, frames_in_backup, is_reboot, location_id, location_name, farm_id, farm_name, pumping_station_id, pumping_station_name, pump_model, engine_state, engine_sub_state, engine_rpm, temp1, temp2, pressure1, pressure2, diesel_in, diesel_out, diesel_used, lifetime_hours, lifetime_fuel_used, lifetime_start_count, lifetime_mileage, max_rpm, max_temperature, max_pressure, trip_hours, trip_fuel_used, trip_start_count, service_hours, remaining_service_hours, session_active, session_start_time, session_end_time, session_duration, session_fuel_used, session_mileage, last_stop_reason, shutdown_armed, fault_codes)
      VALUES`+ data.map(x => {
          return `(${str(x.tenantId)},${str(x.frameType)},${str(x.deviceType)},${str(x.deviceId)},${str(x.fwVersion)},${num(x.lastFirmwareUpdateEpoch)},${str(x.localIp)},${str(x.wifiSsid)},${num(x.rssi)},${num(x.batteryVoltage)},${num(x.epoch) === 'NULL' ? 0 : num(x.epoch)},'${x.epochDate}',${num(x.tzHr)},${num(x.tzMin)},${num(x.localOffsetTimeMin)},${num(x.isHistory) === 'NULL' ? 0 : num(x.isHistory)},${num(x.framesInBackup)},${num(x.isReboot)},${str(x.locationId)},${str(x.locationName)},${str(x.farmId)},${str(x.farmName)},${str(x.pumpingStationId)},${str(x.pumpingStationName)},${str(x.pumpModel)},${num(x.engineState)},${num(x.engineSubState)},${num(x.engineRpm)},${num(x.temp1)},${num(x.temp2)},${num(x.pressure1)},${num(x.pressure2)},${num(x.dieselIn)},${num(x.dieselOut)},${num(x.dieselUsed)},${num(x.lifetimeHours)},${num(x.lifetimeFuelUsed)},${num(x.lifetimeStartCount)},${num(x.lifetimeMileage)},${num(x.maxRpm)},${num(x.maxTemperature)},${num(x.maxPressure)},${num(x.tripHours)},${num(x.tripFuelUsed)},${num(x.tripStartCount)},${num(x.serviceHours)},${num(x.remainingServiceHours)},${bool(x.sessionActive)},${num(x.sessionStartTime)},${num(x.sessionEndTime)},${num(x.sessionDuration)},${num(x.sessionFuelUsed)},${num(x.sessionMileage)},${str(x.lastStopReason)},${bool(x.shutdownArmed)},${jsonb(x.faultCodes)})`;
      }).join(',');
      await pool.query(sql, [])
  } catch (error) {
      logger.error(error.message);
      throw (error);
  }
}

export const getPumpmonDConfigFromDB = async (deviceId) => {
    const session = driver.session()
    try {
        let query = `
          MATCH(pmd:PumpMonD{deviceId:"${deviceId}"})<-[:HAS]-(pmdl:PumpMonDLocation)<-[:WATERPUMPINGSTATION_CONTAINS]-(wps:WaterPumpingStation)<-[:FARM_CONTAINS]-(frm:Farm)
          return {
            periodicIntervalSec:coalesce(pmdl.periodicIntervalSec,60),tzHr:coalesce(pmdl.tzHr,frm.tzHr),tzMin:coalesce(pmdl.tzMin,frm.tzMin),farmId:frm.id,locationId:pmdl.id,locationName:pmdl.name,pumpingStationId:wps.id,pumpModel:pmdl.pumpModel,shutdownArmed:coalesce(pmdl.shutdownArmed,pmdl.shutdownEnabled,false),thresholdsJson:coalesce(pmdl.thresholds,pmdl.thresholdsJson),calibrationJson:coalesce(pmdl.calibration,pmdl.calibrationJson)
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


// ---------------------------------------------------------------------------
// Session-summary frames (frameType 'S')
// ---------------------------------------------------------------------------
// See migrations/create_pumpmon_d_sessions_table.sql. An 'S' frame writes its
// full row to iot.pumpmon_d like any other frame, plus a narrow summary row
// here keyed by location_id + epoch. Append-only -- resends and history
// replays each get their own row.

const SESSION_COLUMNS = [
  'tenant_id', 'device_id', 'device_type', 'frame_type',
  'location_id', 'location_name', 'farm_id', 'farm_name',
  'pumping_station_id', 'pumping_station_name',
  'epoch', 'epoch_date', 'tz_hr', 'tz_min', 'is_history',
  'session_start_time', 'session_end_time',
  'session_start_date', 'session_end_date', 'session_duration',
  'session_fuel_used', 'session_mileage', 'last_stop_reason'
];

export const insertBulkPumpmonDSessionsToDB = async (rows) => {
  if (!Array.isArray(rows) || rows.length === 0) return;
  try {
    const params = [];
    const values = rows.map(row => {
      const placeholders = SESSION_COLUMNS.map(col => {
        params.push(row[col] === undefined ? null : row[col]);
        return `$${params.length}`;
      });
      return `(${placeholders.join(',')})`;
    }).join(',');

    const sql = `INSERT INTO iot.pumpmon_d_sessions (${SESSION_COLUMNS.join(',')}) VALUES ${values}`;
    await pool.query(sql, params);
  } catch (error) {
    logger.error(error.message);
    throw (error);
  }
}

const buildSessionScopeClause = (locationId, farmId) => {
  const clauses = [];
  const params = [];
  if (locationId) {
    params.push(locationId);
    clauses.push(`location_id = $${params.length}`);
  }
  if (farmId) {
    params.push(farmId);
    clauses.push(`farm_id = $${params.length}`);
  }
  return { clause: clauses.join(' AND '), params };
};

// startDate/endDate are 'YYYY-MM-DD' calendar dates in the caller's tz. A session
// is included whenever its [session_start_date, session_end_date] span overlaps
// that range at all, not only when it started or ended inside it -- so a session
// still running (no session_end_date yet) or one that started the day before and
// ended inside the range is still returned.
export const getPumpmonDSessionsFromDB = async (locationId, startDate, endDate, farmId = '', tz = '') => {
  try {
    const { clause, params } = buildSessionScopeClause(locationId, farmId);
    const sqlTz = getSqlTimeZoneFromTimezone(tz);
    const hasDateRange = !!(startDate && endDate);
    const sql = `
      SELECT
        tenant_id             AS "tenantId",
        device_id             AS "deviceId",
        device_type           AS "deviceType",
        frame_type            AS "frameType",
        location_id           AS "locationId",
        location_name         AS "locationName",
        farm_id               AS "farmId",
        farm_name             AS "farmName",
        pumping_station_id    AS "pumpingStationId",
        pumping_station_name  AS "pumpingStationName",
        epoch,
        epoch_date            AS "epochDate",
        tz_hr                 AS "tzHr",
        tz_min                AS "tzMin",
        is_history            AS "isHistory",
        session_start_time    AS "sessionST",
        session_end_time      AS "sessionET",
        session_start_date    AS "sessionStartDate",
        session_end_date      AS "sessionEndDate",
        session_duration      AS "sessionDurationSec",
        session_fuel_used     AS "sessionFuelUsed",
        session_mileage       AS "sessionMileage",
        last_stop_reason      AS "sessionLastStopReason",
        created_at            AS "createdAt"
      FROM iot.pumpmon_d_sessions
      WHERE ${clause}
        ${hasDateRange ? `AND date(COALESCE(session_start_date, epoch_date) ${sqlTz}) <= '${endDate}'
        AND date(COALESCE(session_end_date, session_start_date, epoch_date) ${sqlTz}) >= '${startDate}'` : ''}
      ORDER BY COALESCE(session_start_date, epoch_date) ASC;
    `;
    const result = await pool.query(sql, params);
    return result.rows || [];
  } catch (error) {
    logger.error(`[PUMPMON-D] sessions query failed: ${error.message}`);
    throw (error);
  }
}

export const getPumpmonDFarmByLocationIdsFromDB = async (locationIds) => {
  const ids = [...new Set((locationIds || []).filter(Boolean))];
  if (ids.length === 0) return new Map();
  const session = driver.session();
  try {
    const result = await session.run(`
      MATCH (pmdl:PumpMonDLocation)<-[:WATERPUMPINGSTATION_CONTAINS]-(wps:WaterPumpingStation)<-[:FARM_CONTAINS]-(frm:Farm)
      WHERE pmdl.id IN $ids
      RETURN pmdl.id                    AS locationId,
             coalesce(pmdl.name, '')    AS locationName,
             frm.id                     AS farmId,
             coalesce(frm.name, '')     AS farmName,
             coalesce(frm.timezone, 'UTC') AS timezone,
             wps.id                     AS pumpingStationId,
             coalesce(wps.name, '')     AS pumpingStationName
    `, { ids });
    return new Map(result.records.map(r => [
      r.get('locationId'),
      {
        locationName: r.get('locationName'),
        farmId: r.get('farmId'),
        farmName: r.get('farmName'),
        timezone: r.get('timezone'),
        pumpingStationId: r.get('pumpingStationId'),
        pumpingStationName: r.get('pumpingStationName')
      }
    ]));
  } catch (error) {
    logger.error(`[PUMPMON-D] farm-by-location lookup failed: ${error.message}`);
    throw error;
  } finally {
    await session.close();
  }
}
