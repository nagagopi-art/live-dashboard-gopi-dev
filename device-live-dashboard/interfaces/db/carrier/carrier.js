import { logger } from '../../logger.js';
import { pool } from '../db_context.js'
import { driver } from '../neo4j_context.js';

const str = (v) => `'${String(v ?? '').replace(/'/g, "''")}'`;
const num = (v) => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? 'NULL' : Number(v));
const bool = (v) => (v === null || v === undefined ? 'NULL' : (v ? 'true' : 'false'));
const toNumberOrNull = (v) => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? null : Number(v));
const jsonb = (v) => (v === null || v === undefined ? 'NULL' : `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`);

export const insertBulkCarrierReadingsToDB = async (data) => {
  try {
      let sql = `
      insert into carrier.readings(tenant_id, device_id, location_name, farm_id, location_id, pond_id, tz, update_interval_ms, fw_version, frame_type, mode, epoch, epoch_date, cpu_usage, memory_usage, docking_lat, docking_lng, safe_lat, safe_lng, trip_id, trip_status, trip_initiated_by, trip_initiator_mac_id, trip_initiator_location_id, trip_total_distance, trip_distance_travelled, battery_voltage, battery_current, battery_percent, gps_connected, gps_mode, satellites, hdop, lat, lng, cog_deg, sog_mps, desired_cog_deg, desired_sog_mps, xtrack_m, fc_connected, fc_last_heartbeat, payloads, thrusters, faults, pitch_deg, roll_deg, trip_time, altitude_m, device_type, is_history)
      VALUES`+ data.map(x => {
          return `(${str(x.tenantId)},${str(x.deviceId)},${str(x.locationName)},${str(x.farmId)},${str(x.locationId)},${str(x.pondId)},${str(x.tz)},${num(x.updateIntervalMs)},${str(x.fwVersion)},${str(x.frameType)},${num(x.mode)},${num(x.epoch) === 'NULL' ? 0 : num(x.epoch)},'${x.epochDate}',${num(x.cpuUsage)},${num(x.memoryUsage)},${num(x.dockingLat)},${num(x.dockingLng)},${num(x.safeLat)},${num(x.safeLng)},${num(x.tripId)},${num(x.tripStatus)},${str(x.tripInitiatedBy)},${str(x.tripInitiatorMacId)},${str(x.tripInitiatorLocationId)},${num(x.tripTotalDistance)},${num(x.tripDistanceTravelled)},${num(x.batteryVoltage)},${num(x.batteryCurrent)},${num(x.batteryPercent)},${bool(x.gpsConnected)},${str(x.gpsMode)},${num(x.satellites)},${num(x.hdop)},${num(x.lat)},${num(x.lng)},${num(x.cogDeg)},${num(x.sogMps)},${num(x.desiredCogDeg)},${num(x.desiredSogMps)},${num(x.xtrackM)},${bool(x.fcConnected)},${num(x.fcLastHeartbeat)},${jsonb(x.payloads)},${jsonb(x.thrusters)},${jsonb(x.faults)},${num(x.pitchDeg)},${num(x.rollDeg)},${num(x.tripTime)},${num(x.altitudeM)},${str(x.deviceType)},${num(x.isHistory)})`;
      }).join(',');
      await pool.query(sql, [])
  } catch (error) {
      logger.error(error.message);
      throw (error);
  }
}

// ---------------------------------------------------------------------------
// Carrier trips: one row per completed run (frameType 'D'). See
// migrations/carrier_schema.sql and workers/carrier.js, which upserts here
// on (location_id, trip_id) so a resent 'D' frame updates rather than
// duplicates the row.
// ---------------------------------------------------------------------------

const TRIP_COLUMNS = [
    'tenant_id', 'device_id', 'location_id', 'location_name', 'farm_id', 'pond_id',
    'trip_id', 'trip_status', 'trip_initiated_by', 'trip_initiator_mac_id', 'trip_initiator_location_id',
    'trip_total_distance', 'trip_distance_travelled',
    'start_epoch', 'start_date', 'end_epoch', 'end_date', 'duration_seconds'
];

export const insertBulkCarrierTripsToDB = async (rows) => {
    if (!Array.isArray(rows) || rows.length === 0) return;
    try {
        const params = [];
        const valuePlaceholders = rows.map(row => {
            const rowPlaceholders = TRIP_COLUMNS.map(col => {
                params.push(row[col] === undefined ? null : row[col]);
                return `$${params.length}`;
            });
            return `(${rowPlaceholders.join(',')})`;
        });
        const sql = `
            INSERT INTO carrier.trips (${TRIP_COLUMNS.join(',')})
            VALUES ${valuePlaceholders.join(',')}
            ON CONFLICT (location_id, trip_id) DO UPDATE SET
                trip_status = EXCLUDED.trip_status,
                trip_total_distance = EXCLUDED.trip_total_distance,
                trip_distance_travelled = EXCLUDED.trip_distance_travelled,
                end_epoch = EXCLUDED.end_epoch,
                end_date = EXCLUDED.end_date,
                duration_seconds = EXCLUDED.duration_seconds
        `;
        await pool.query(sql, params);
    } catch (error) {
        logger.error(`[CARRIER] trips insert failed: ${error.message}`);
        throw error;
    }
};

// The 'D' frame only carries the trip's end state -- its start is looked up
// from the trip's own readings already sitting in carrier.readings.
export const getCarrierTripStartFromDB = async (locationId, tripId) => {
    try {
        const sql = `
            SELECT MIN(epoch) AS "startEpoch", MIN(epoch_date) AS "startDate"
            FROM carrier.readings
            WHERE location_id = $1 AND trip_id = $2
        `;
        const result = await pool.query(sql, [locationId, tripId]);
        return result.rows[0] || {};
    } catch (error) {
        logger.error(`[CARRIER] trip start lookup failed: ${error.message}`);
        throw error;
    }
};

// A location's trip summary rows from carrier.trips, whose start_date or
// end_date falls within [startUtc, endUtc). Uses idx_carrier_trips_location_start
// (location_id, start_date DESC).
export const getCarrierTripsFromDB = async (locationId, startUtc, endUtc) => {
    try {
        const params = [locationId, startUtc, endUtc];
        const sql = `
            SELECT
                tenant_id                    AS "tenantId",
                device_id                    AS "deviceId",
                location_id                  AS "locationId",
                location_name                AS "locationName",
                farm_id                      AS "farmId",
                pond_id                      AS "pondId",
                trip_id::int                 AS "tripId",
                trip_status                  AS "tripStatus",
                trip_initiated_by            AS "tripInitiatedBy",
                trip_initiator_mac_id        AS "tripInitiatorMacId",
                trip_initiator_location_id   AS "tripInitiatorLocationId",
                trip_total_distance          AS "tripTotalDistance",
                trip_distance_travelled      AS "tripDistanceTravelled",
                start_epoch::int              AS "startEpoch",
                start_date                    AS "startDate",
                end_epoch::int                AS "endEpoch",
                end_date                      AS "endDate",
                duration_seconds             AS "durationSeconds"
            FROM carrier.trips
            WHERE location_id = $1
                AND (
                    (start_date >= $2 AND start_date < $3) OR
                    (end_date >= $2 AND end_date < $3)
                )
            ORDER BY start_date DESC;
        `;
        const result = await pool.query(sql, params);
        return result.rows || [];
    } catch (error) {
        logger.error(`[CARRIER] trips query failed: ${error.message}`);
        throw error;
    }
};

// Every periodic reading belonging to one trip, in order. carrier.readings'
// idx_carrier_readings_trip_epoch index (trip_id, epoch_date DESC) covers this lookup.
// Scoped by trip_id + location_id -- trip_id alone is only unique per location.
export const getCarrierTripReadingsFromDB = async (tripId, locationId) => {
    try {
        const params = [tripId, locationId];
        const sql = `
            SELECT
                tenant_id AS "tenantId", device_id AS "deviceId", device_type AS "deviceType", location_name AS "locationName",
                farm_id AS "farmId", location_id AS "locationId", pond_id AS "pondId", tz,
                update_interval_ms AS "updateIntervalMs", fw_version AS "fwVersion", frame_type AS "frameType",
                mode, epoch::int AS epoch, epoch_date AS "epochDate", cpu_usage AS "cpuUsage", memory_usage AS "memoryUsage",
                docking_lat AS "dockingLat", docking_lng AS "dockingLng", safe_lat AS "safeLat", safe_lng AS "safeLng",
                trip_id::int AS "tripId", trip_status AS "tripStatus", trip_initiated_by AS "tripInitiatedBy",
                trip_initiator_mac_id AS "tripInitiatorMacId", trip_initiator_location_id AS "tripInitiatorLocationId",
                trip_total_distance AS "tripTotalDistance", trip_distance_travelled AS "tripDistanceTravelled", trip_time AS "tripTime",
                battery_voltage AS "batteryVoltage", battery_current AS "batteryCurrent", battery_percent AS "batteryPercent",
                gps_connected AS "gpsConnected", gps_mode AS "gpsMode", satellites, hdop, lat, lng,
                cog_deg AS "cogDeg", sog_mps AS "sogMps", desired_cog_deg AS "desiredCogDeg", desired_sog_mps AS "desiredSogMps",
                xtrack_m AS "XtrackM", pitch_deg AS "pitchDeg", roll_deg AS "rollDeg", altitude_m AS "altitudeM",
                fc_connected AS "fcConnected", fc_last_heartbeat AS "fcLastHeartbeat",
                payloads, thrusters, faults, is_history AS "isHistory"
            FROM carrier.readings
            WHERE trip_id = $1 AND location_id = $2
            ORDER BY epoch_date ASC;
        `;
        const result = await pool.query(sql, params);
        // Reshaped to match the live/history packet: docking/safe points as
        // {lat, lng} objects, and fwVersion (varchar) / fcLastHeartbeat (bigint)
        // as numbers rather than the strings pg hands back.
        return (result.rows || []).map(({ dockingLat, dockingLng, safeLat, safeLng, ...row }) => ({
            ...row,
            fwVersion: toNumberOrNull(row.fwVersion),
            fcLastHeartbeat: toNumberOrNull(row.fcLastHeartbeat),
            dockingPoint: { lat: dockingLat, lng: dockingLng },
            safePoint: { lat: safeLat, lng: safeLng }
        }));
    } catch (error) {
        logger.error(`[CARRIER] trip readings query failed: ${error.message}`);
        throw error;
    }
};

// dockingPoint is stored as a JSON string on the CarrierLocation node (Neo4j
// can't hold nested maps as properties), same as thresholds/calibration on
// PumpMonDLocation -- expanded back into a real object in the API layer.
// Payloads are whatever nodes CarrierLocation OPERATES (MovingFeeder today,
// other Moving* labels later) rather than a JSON blob -- the node's own label
// is its payload "type", so no per-label matching is needed.
// deviceIds of every Carrier boat placed in a pond (via its CarrierLocation)
export const getCarrierDeviceIdsByPondFromDB = async (pondId) => {
    const session = driver.session()
    try {
        const query = `
          MATCH (p:Pond {id: $pondId})-[:POND_CONTAINS]->(:CarrierLocation)-[:HAS]->(cr:Carrier)
          WHERE cr.deviceId IS NOT NULL AND cr.deviceId <> ''
          RETURN DISTINCT cr.deviceId AS deviceId
          `;
        const result = await session.run(query, { pondId });
        return result.records.map(r => r.get('deviceId'));
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
    finally {
        await session.close();
    }
}

export const getCarrierConfigFromDB = async (deviceId) => {
    const session = driver.session()
    try {
        let query = `
          MATCH(cr:Carrier{deviceId:"${deviceId}"})<-[:HAS]-(crl:CarrierLocation)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
          OPTIONAL MATCH (crl)-[:OPERATES]->(pl)
          WITH cr, crl, p, frm, collect(pl) AS plNodes
          RETURN {
            deviceId:cr.deviceId,locationName:crl.name,farmId:frm.id,locationId:crl.id,pondId:p.id,tz:frm.timezone,updateIntervalMs:coalesce(crl.updateIntervalMs,1000),
            payloads:[x IN plNodes WHERE x IS NOT NULL | {locationId:x.id, type:x.type, enabled:x.enabled, priority:x.priority, portConfig:x.portConfig}]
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
