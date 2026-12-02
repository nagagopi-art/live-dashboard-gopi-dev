import { logger } from '../../logger.js';
import { pool } from '../db_context.js'
import { driver } from '../neo4j_context.js';

const str = (v) => `'${String(v ?? '').replace(/'/g, "''")}'`;
const num = (v) => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? 'NULL' : Number(v));
const jsonb = (v) => (v === null || v === undefined ? 'NULL' : `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`);

export const insertBulkCarrierFeederReadingsToDB = async (data) => {
    try {
        let sql = `
        insert into carrier.feeder_readings(tenant_id, device_id, location_id, pond_id, farm_id, fdc_fw_version, epoch, epoch_date, frame_type, trip_id, trip_time, lat, lng, trip_health, distance_step, travelled_distance, distance_to_travel, target_cycle_cnt, with_feed_current, without_feed_current, each_spin_feed, dispensed_spin_feed, desired_auger_rotations, actual_auger_rotations, auger_on_time, max_cycle_time, grams_per_rotation, auger_motor_rpm, spinner_motor_rpm, cycles_failed, cycle_status, empty_cycles, cycle_fail_reason, fdc_stop_reason, fds_state, fdc_cmd_fail_cnt, fdc_com_flt_rsn, fdc_restart_reason, spnr_flt, agr_flt, fdc_fault, fault_codes, is_history, cycles_completed, dispensed_feed_kg, target_feed_kg)
        VALUES`+ data.map(x => {
            return `(${str(x.tenantId)},${str(x.deviceId)},${str(x.locationId)},${str(x.pondId)},${str(x.farmId)},${num(x.fdcFwVersion)},${num(x.epoch) === 'NULL' ? 0 : num(x.epoch)},'${x.epochDate}',${str(x.frameType)},${num(x.tripId)},${num(x.tripTime)},${num(x.lat)},${num(x.lng)},${num(x.tripHealth)},${num(x.distanceStep)},${num(x.travelledDistance)},${num(x.distanceToTravel)},${num(x.targetCycleCnt)},${num(x.withFeedCurrent)},${num(x.withoutFeedCurrent)},${num(x.eachSpinFeed)},${num(x.dispensedSpinFeed)},${num(x.desiredAugerRotations)},${num(x.actualAugerRotations)},${num(x.augerOnTime)},${num(x.maxCycleTime)},${num(x.gramsPerRotation)},${num(x.augerMotorRpm)},${num(x.spinnerMotorRpm)},${num(x.cyclesFailed)},${num(x.cycleStatus)},${num(x.emptyCycles)},${num(x.cycleFailReason)},${num(x.fdcStopReason)},${num(x.fdsState)},${num(x.fdcCmdFailCnt)},${num(x.fdcComFltRsn)},${num(x.fdcRestartReason)},${num(x.spnrFlt)},${num(x.agrFlt)},${num(x.fdcFault)},${jsonb(x.faultCodes)},${num(x.isHistory)},${num(x.cyclesCompleted)},${num(x.dispensedFeedKg)},${num(x.targetFeedKg)})`;
        }).join(',');
        await pool.query(sql, [])
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
}

// ---------------------------------------------------------------------------
// Carrier Feeder trips: one row per completed run (frameType 'D'). See
// migrations/carrier_schema.sql and workers/carrier-feeder.js, which
// upserts here on (location_id, trip_id) so a resent 'D' frame updates rather
// than duplicates the row.
// ---------------------------------------------------------------------------

const TRIP_COLUMNS = [
    'tenant_id', 'device_id', 'location_id', 'farm_id', 'pond_id',
    'trip_id', 'trip_time', 'trip_health', 'travelled_distance', 'distance_to_travel',
    'target_cycle_cnt', 'cycles_completed', 'cycles_failed', 'empty_cycles', 'dispensed_feed_kg', 'target_feed_kg',
    'fdc_stop_reason', 'fdc_fault', 'fault_codes',
    'start_epoch', 'start_date', 'end_epoch', 'end_date', 'duration_seconds'
];

export const insertBulkCarrierFeederTripsToDB = async (rows) => {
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
        // Everything but the trip's identity is refreshed, including its start:
        // duration_seconds is recomputed from it, and history frames can reach
        // carrier.feeder_readings after the first 'D' frame was processed.
        const sql = `
            INSERT INTO carrier.feeder_trips (${TRIP_COLUMNS.join(',')})
            VALUES ${valuePlaceholders.join(',')}
            ON CONFLICT (location_id, trip_id) DO UPDATE SET
                trip_time = EXCLUDED.trip_time,
                trip_health = EXCLUDED.trip_health,
                travelled_distance = EXCLUDED.travelled_distance,
                distance_to_travel = EXCLUDED.distance_to_travel,
                target_cycle_cnt = EXCLUDED.target_cycle_cnt,
                cycles_completed = EXCLUDED.cycles_completed,
                cycles_failed = EXCLUDED.cycles_failed,
                empty_cycles = EXCLUDED.empty_cycles,
                dispensed_feed_kg = EXCLUDED.dispensed_feed_kg,
                target_feed_kg = EXCLUDED.target_feed_kg,
                fdc_stop_reason = EXCLUDED.fdc_stop_reason,
                fdc_fault = EXCLUDED.fdc_fault,
                fault_codes = EXCLUDED.fault_codes,
                start_epoch = EXCLUDED.start_epoch,
                start_date = EXCLUDED.start_date,
                end_epoch = EXCLUDED.end_epoch,
                end_date = EXCLUDED.end_date,
                duration_seconds = EXCLUDED.duration_seconds
        `;
        await pool.query(sql, params);
    } catch (error) {
        logger.error(`[CARRIER_FEEDER] trips insert failed: ${error.message}`);
        throw error;
    }
};

// The 'D' frame only carries the trip's end state -- its start is looked up
// from the trip's own readings already sitting in carrier.feeder_readings.
export const getCarrierFeederTripStartFromDB = async (locationId, tripId) => {
    try {
        const sql = `
            SELECT MIN(epoch) AS "startEpoch", MIN(epoch_date) AS "startDate"
            FROM carrier.feeder_readings
            WHERE location_id = $1 AND trip_id = $2
        `;
        const result = await pool.query(sql, [locationId, tripId]);
        return result.rows[0] || {};
    } catch (error) {
        logger.error(`[CARRIER_FEEDER] trip start lookup failed: ${error.message}`);
        throw error;
    }
};

// A location's trip summary rows from carrier.feeder_trips, whose start_date
// or end_date falls within [startUtc, endUtc). Uses
// idx_carrier_feeder_trips_location_start (location_id, start_date DESC).
export const getCarrierFeederTripsFromDB = async (locationId, startUtc, endUtc) => {
    try {
        const params = [locationId, startUtc, endUtc];
        const sql = `
            SELECT
                tenant_id                  AS "tenantId",
                device_id                  AS "deviceId",
                location_id                AS "locationId",
                farm_id                    AS "farmId",
                pond_id                    AS "pondId",
                trip_id::int               AS "tripId",
                trip_time                  AS "tripTime",
                trip_health                AS "tripHealth",
                travelled_distance         AS "travelledDistance",
                distance_to_travel         AS "distanceToTravel",
                target_cycle_cnt           AS "targetCycleCnt",
                cycles_completed           AS "cyclesCompleted",
                cycles_failed              AS "cyclesFailed",
                empty_cycles               AS "emptyCycles",
                dispensed_feed_kg          AS "dispensedFeedKg",
                target_feed_kg             AS "targetFeedKg",
                fdc_stop_reason            AS "fdcStopReason",
                fdc_fault                  AS "fdcFault",
                fault_codes                AS "faultCodes",
                start_epoch::int           AS "startEpoch",
                start_date                 AS "startDate",
                end_epoch::int             AS "endEpoch",
                end_date                   AS "endDate",
                duration_seconds           AS "durationSeconds"
            FROM carrier.feeder_trips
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
        logger.error(`[CARRIER_FEEDER] trips query failed: ${error.message}`);
        throw error;
    }
};

// The Carrier Feeder (FDC) has no device node of its own in Neo4j -- it is
// the "Feeder" payload operated by its carrying Carrier boat, so config is
// looked up by the Carrier's own deviceId and the Feeder payload node's own
// id becomes this function's locationId (distinct from the CarrierLocation's
// id, which is the Carrier boat's own location). Mirrors getCarrierConfigFromDB
// in ./carrier.js, narrowed to the OPERATES->Feeder payload.
export const getCarrierFeederConfigFromDB = async (deviceId) => {
    const session = driver.session()
    try {
        let query = `
          MATCH(cr:Carrier{deviceId:"${deviceId}"})<-[:HAS]-(crl:CarrierLocation)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
          OPTIONAL MATCH (crl)-[:OPERATES]->(fd:Payload{type:"Feeder"})
          RETURN {
            locationName:crl.name,farmId:frm.id,locationId:fd.id,pondId:p.id,
            gramsPerRotation:coalesce(fd.gramsPerRotation,25),augerMotorRpm:coalesce(fd.augerMotorRpm,120),spinnerMotorRpm:coalesce(fd.spinnerMotorRpm,3600),ampsLimit:fd.ampsLimit
          }
          `;

        let result = await session.run(query, {});
        return result.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

// Every reading belonging to one trip, in order. Scoped by trip_id +
// location_id -- trip_id alone is only unique per location. Uses
// idx_carrier_feeder_readings_trip_epoch (trip_id, epoch_date).
export const getCarrierFeederTripReadingsFromDB = async (tripId, locationId) => {
    try {
        const params = [tripId, locationId];
        const sql = `
            SELECT
                tenant_id AS "tenantId", device_id AS "deviceId", location_id AS "locationId",
                pond_id AS "pondId", farm_id AS "farmId", fdc_fw_version AS "fdcFwVersion",
                epoch::int AS epoch, epoch_date AS "epochDate", frame_type AS "frameType",
                trip_id::int AS "tripId", trip_time AS "tripTime", lat, lng, trip_health AS "tripHealth",
                distance_step AS "distanceStep", travelled_distance AS "travelledDistance",
                distance_to_travel AS "distanceToTravel", target_cycle_cnt AS "targetCycleCnt",
                with_feed_current AS "withFeedCurrent", without_feed_current AS "withoutFeedCurrent",
                each_spin_feed AS "eachSpinFeed", dispensed_spin_feed AS "dispensedSpinFeed",
                desired_auger_rotations AS "desiredAugerRotations", actual_auger_rotations AS "actualAugerRotations",
                auger_on_time AS "augerOnTime", max_cycle_time AS "maxCycleTime",
                grams_per_rotation AS "gramsPerRotation", auger_motor_rpm AS "augerMotorRpm",
                spinner_motor_rpm AS "spinnerMotorRpm", cycles_failed AS "cyclesFailed",
                cycle_status AS "cycleStatus", empty_cycles AS "emptyCycles", cycle_fail_reason AS "cycleFailReason",
                cycles_completed AS "cyclesCompleted", dispensed_feed_kg AS "dispensedFeedKg", target_feed_kg AS "targetFeedKg",
                fdc_stop_reason AS "fdcStopReason", fds_state AS "fdsState", fdc_cmd_fail_cnt::int AS "fdcCmdFailCnt",
                fdc_com_flt_rsn AS "fdcComFltRsn", fdc_restart_reason AS "fdcRestartReason",
                spnr_flt AS "spnrFlt", agr_flt AS "agrFlt", fdc_fault AS "fdcFault",
                fault_codes AS "faultCodes", is_history AS "isHistory"
            FROM carrier.feeder_readings
            WHERE trip_id = $1 AND location_id = $2
            ORDER BY epoch_date ASC;
        `;
        const result = await pool.query(sql, params);
        return result.rows || [];
    } catch (error) {
        logger.error(`[CARRIER_FEEDER] trip readings query failed: ${error.message}`);
        throw error;
    }
};
