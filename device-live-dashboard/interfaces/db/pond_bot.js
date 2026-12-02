import { logger } from '../logger.js';
import { pool } from './db_context.js'
import { driver } from './neo4j_context.js';

const str = (v) => `'${String(v ?? '').replace(/'/g, "''")}'`;
const num = (v) => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? 'NULL' : Number(v));
const bool = (v) => (v === null || v === undefined ? 'NULL' : (v ? 'true' : 'false'));
const jsonb = (v) => (v === null || v === undefined ? 'NULL' : `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`);

// Reading keys arrive camelCase (the PondBot packet shape) -- mapped here onto
// the snake_case column names of iot.pond_bot, same as insertBulkCarrierReadingsToDB.
export const insertBulkPondBotReadingsToDB = async (data) => {
    try {
        let sql = `
      insert into iot.pond_bot(tenant_id, device_id, location_name, farm_id, location_id, pond_id, epoch, epoch_date, latitude, longitude, heading_deg, course_over_ground_deg, speed_mps, drive_mode, is_armed, gps_fix_type, gps_satellites, gps_heading_valid, battery_voltage_v, battery_current_a, battery_percent, battery_used_mah, run_id, plan_version, current_waypoint, total_waypoints, distance_travelled_m, route_length_m, cross_track_error_m, eta_seconds, is_feeding, feed_zone, feed_rate_g_per_s, feed_dispensed_kg, hopper_remaining_kg, esc_temp_max_c, active_failsafes, rssi, wifi_ap)
      VALUES` + data.map(x => {
            return `(${str(x.tenantId)},${str(x.deviceId)},${str(x.locationName)},${str(x.farmId)},${str(x.locationId)},${str(x.pondId)},${num(x.epoch) === 'NULL' ? 0 : num(x.epoch)},'${x.epochDate}',${num(x.latitude)},${num(x.longitude)},${num(x.headingDeg)},${num(x.courseOverGroundDeg)},${num(x.speedMps)},${str(x.driveMode)},${bool(x.isArmed)},${num(x.gpsFixType)},${num(x.gpsSatellites)},${bool(x.gpsHeadingValid)},${num(x.batteryVoltageV)},${num(x.batteryCurrentA)},${num(x.batteryPercent)},${num(x.batteryUsedMah)},${str(x.runId)},${num(x.planVersion)},${num(x.currentWaypoint)},${num(x.totalWaypoints)},${num(x.distanceTravelledM)},${num(x.routeLengthM)},${num(x.crossTrackErrorM)},${num(x.etaSeconds)},${bool(x.isFeeding)},${num(x.feedZone)},${num(x.feedRateGPerS)},${num(x.feedDispensedKg)},${num(x.hopperRemainingKg)},${num(x.escTempMaxC)},${jsonb(x.activeFailsafes)},${num(x.rssi)},${str(x.wifiAp)})`;
        }).join(',');
        await pool.query(sql, [])
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

// waypoints/pondBoundary/keepOutPolygons/keepOutCircles/returnPoints/feeding are
// stored as JSON strings on the AquaBot2Location Neo4j node (Neo4j can't hold
// nested maps/arrays as properties), same as dockingPoint on CarrierLocation --
// expanded back into real objects/arrays in the API layer.
export const getPondBotConfigFromDB = async (deviceId) => {
    const session = driver.session()
    try {
        let query = `
          MATCH(pb:AquaBot2{deviceId:$deviceId})<-[:HAS]-(pbl:AquaBot2Location)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
          RETURN {
            locationId:pbl.id,locationName:pbl.name,farmId:frm.id,pondId:p.id,
            cruiseSpeedMps:pbl.cruiseSpeedMps,routeLengthM:pbl.routeLengthM,totalDistanceM:pbl.totalDistanceM,estimatedDurationMin:pbl.estimatedDurationMin,totalFeedKg:pbl.totalFeedKg,
            waypointsJson:pbl.waypoints,pondBoundaryJson:pbl.pondBoundary,keepOutPolygonsJson:pbl.keepOutPolygons,keepOutCirclesJson:pbl.keepOutCircles,returnPointsJson:pbl.returnPoints,feedingJson:pbl.feeding
          }
          `;

        let reslut = await session.run(query, { deviceId });
        return reslut.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}
