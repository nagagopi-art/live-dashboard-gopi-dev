import { pool } from "../db_context.js";
import { driver } from "../neo4j_context.js";

export async function insertInwardTemperatureReadingToDB({
    device_id, location_name, location_id, lot_tub_id, plan_id, tub_rfid, tub_number, epoch, epoch_date, temp_top, temp_middle, temp_bottom
}) {
    const { rows } = await pool.query(
        `INSERT INTO processing_plant.inward_temperature_readings
            (device_id, location_name, location_id, lot_tub_id, plan_id, tub_rfid, tub_number, epoch, epoch_date, temp_top, temp_middle, temp_bottom)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         ON CONFLICT (lot_tub_id, plan_id)
         DO UPDATE SET
            device_id = EXCLUDED.device_id,
            location_name = EXCLUDED.location_name,
            location_id = EXCLUDED.location_id,
            tub_rfid = EXCLUDED.tub_rfid,
            tub_number = EXCLUDED.tub_number,
            epoch = EXCLUDED.epoch,
            epoch_date = EXCLUDED.epoch_date,
            temp_top = EXCLUDED.temp_top,
            temp_middle = EXCLUDED.temp_middle,
            temp_bottom = EXCLUDED.temp_bottom,
            updated_at = CURRENT_TIMESTAMP
         RETURNING *`,
        [device_id, location_name, location_id, lot_tub_id, plan_id, tub_rfid, tub_number, epoch, epoch_date, temp_top, temp_middle, temp_bottom]
    );
    return rows[0];
}

export async function insertInwardManualTemperatureReadingToDB({
     lot_tub_id, plan_id, tub_number, epoch, epoch_date, temp_top, temp_middle, temp_bottom
}) {
    const { rows } = await pool.query(
        `INSERT INTO processing_plant.inward_temperature_readings
            (lot_tub_id, plan_id, tub_number, epoch, epoch_date, temp_top, temp_middle, temp_bottom)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (lot_tub_id, plan_id)
         DO UPDATE SET
            tub_number = EXCLUDED.tub_number,
            epoch = EXCLUDED.epoch,
            epoch_date = EXCLUDED.epoch_date,
            temp_top = EXCLUDED.temp_top,
            temp_middle = EXCLUDED.temp_middle,
            temp_bottom = EXCLUDED.temp_bottom,
            updated_at = CURRENT_TIMESTAMP
         RETURNING *`,
        [ lot_tub_id, plan_id, tub_number, epoch, epoch_date, temp_top, temp_middle, temp_bottom]
    );
    return rows[0];
}

export async function insertInwardManualTemperatureReadingv2ToDB({
     trip_id, plan_id, epoch, epoch_date, temp_top, temp_middle, temp_bottom, temp_slurry, tub_number, device_id, location_id, location_name
}) {
    const { rows } = await pool.query(
        `INSERT INTO processing_plant.inward_temperature_readings
            (trip_id, plan_id, epoch, epoch_date, temp_top, temp_middle, temp_bottom, temp_slurry, tub_number, device_id, location_id, location_name)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING *`,
        [ trip_id, plan_id, epoch, epoch_date, temp_top, temp_middle, temp_bottom, temp_slurry, tub_number, device_id, location_id, location_name]
    );
    
    // Update qc1_status to true in trips table
    if (trip_id) {
        await pool.query(
            `UPDATE processing_plant.trips SET qc1_status = true WHERE id = $1`,
            [trip_id]
        );

        const { rows: tripRows } = await pool.query(
            `SELECT harvest_planning_id FROM processing_plant.trips WHERE id = $1`,
            [trip_id]
        );

        const harvestPlanningId = tripRows?.[0]?.harvest_planning_id ?? null;

        if (harvestPlanningId) {
            const { rows: pendingRows } = await pool.query(
                `SELECT COUNT(*)::int AS pending_qc_count
                 FROM processing_plant.trips
                 WHERE harvest_planning_id = $1
                   AND LOWER(status) <> 'cancelled'
                   AND qc1_status IS DISTINCT FROM TRUE`,
                [harvestPlanningId]
            );

            const pendingQcCount = pendingRows?.[0]?.pending_qc_count ?? 0;

            if (pendingQcCount === 0) {
                await pool.query(
                    `UPDATE processing_plant.harvest_planning
                     SET is_qc_completed = TRUE
                     WHERE id = $1
                       AND is_trips_active = FALSE`,
                    [harvestPlanningId]
                );
            }
        }
    }
    
    return rows[0];
}

export async function getInwardTemperatureReadingsFromDB(planId) {
    let query = `SELECT * FROM processing_plant.inward_temperature_readings`;
    let params = [];
    if (planId) {
        query += ` WHERE plan_id = $1`;
        params = [planId];
    }
    const { rows } = await pool.query(query, params);
    return rows;
}

export async function updateInwardTemperatureReadingByTripIdToDB(payload) {
    const { id, ...fields } = payload;
    const setClauses = [];
    const params = [];
    let idx = 2;
    for (const [key, value] of Object.entries(fields)) {
        if (typeof value !== 'undefined') {
            setClauses.push(`${key} = $${idx}`);
            params.push(value);
            idx++;
        }
    }
    if (setClauses.length === 0) return null;
    const sql = `UPDATE processing_plant.inward_temperature_readings SET ${setClauses.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = $1 RETURNING *;`;
    const { rows } = await pool.query(sql, [id, ...params]);
    return rows[0];
}

export async function getInwardTemperatureReadingsByTripIdFromDB(planId) {
    let query = `
        SELECT 
            itr.id, 
            itr.device_id, 
            itr.location_name, 
            itr.location_id, 
            itr.plan_id::int, 
            itr.epoch, 
            itr.epoch_date, 
            itr.temp_top, 
            itr.temp_middle, 
            itr.temp_bottom, 
            itr.temp_slurry,
            itr.tub_number,
            itr.created_at, 
            itr.updated_at, 
            itr.trip_id::int,
            t.truck_id::int,
            tr.truck_number
        FROM processing_plant.inward_temperature_readings itr
        LEFT JOIN processing_plant.trips t ON itr.trip_id = t.id
        LEFT JOIN processing_plant.trucks tr ON t.truck_id = tr.id
    `;
    let params = [];
    if (planId) {
        query += ` WHERE itr.plan_id = $1`;
        params = [planId];
    }
    query += ` ORDER BY itr.created_at DESC`;
    const { rows } = await pool.query(query, params);
    return rows;
}

export async function getTubDetailsFromTubNumber(tubNumber) {
    const query = `
        SELECT t.current_plan_id as plan_id, lt.id as lot_tub_id
        FROM processing_plant.tubs t
        LEFT JOIN processing_plant.lot_tubs lt ON lt.tub_id = t.id AND lt.harvest_planning_id = t.current_plan_id
        WHERE t.tub_number = $1
    `;
    const { rows } = await pool.query(query, [tubNumber]);
    if (rows.length === 0) return null;
    return rows[0];
}
``
export const getTempConfigFromDB = async (deviceId) => {
    const session = driver.session()
    try {
        let query = `
        MATCH (c:Client)
            -[:CLIENT_CONTAINS]->
            (:ProcessingPlant)
            -[:PROCESSINGPLANT_CONTAINS]->
            (n:CommonDevices)
            -[]->
            (tl:ThermoSenseLocation)
            -[:HAS]->
            (ts:ThermoSenseDevice {deviceId: "${deviceId}"})
        RETURN {
        clientId: c.id,
        locationId: tl.id,
        locationName: tl.name,
        sectionId: n.id,
        sectionType: CASE labels(n)[0]
                        WHEN 'InwardSection'  THEN 'Inward'
                        WHEN 'SortingSection' THEN 'Sorting'
                        ELSE labels(n)[0]
                        END
        };
        `;
        let result = await session.run(query, {});
        return result.records;
    } catch (error) {
        throw error;
    }
    finally {
        session.close();
    }
}
export const getFixedTempConfigFromDB = async (deviceId) => {
    const session = driver.session()
    try {
        let query = `
         MATCH (c:Client)
            -[:CLIENT_CONTAINS]->
            (:ProcessingPlant)
            -[:PROCESSINGPLANT_CONTAINS]->
            (cd:CommonDevices)
            -[]->
            (fl:FixedTemperatureLocation)
            -[:HAS]->
            (fs:FixedTemperatureDevice {deviceId: "${deviceId}"})
        RETURN {
        locationId: fl.id,
        locationName: fl.name,
        sectionType: fl.area,
        tempThreshold: fl.tempThreshold
        };
        `;
        let result = await session.run(query, {});
        return result.records;
    } catch (error) {
        throw error;
    }
    finally {
        session.close();
    }
}

export const getFixedTempLocationsFromDB = async () => {
    const session = driver.session()
    try {
        let query = `
         MATCH (c:Client)
            -[:CLIENT_CONTAINS]->
            (:ProcessingPlant)
            -[:PROCESSINGPLANT_CONTAINS]->
            (cd:CommonDevices)
            -[]->
            (fl:FixedTemperatureLocation)
            -[:HAS]->
            (fs:FixedTemperatureDevice)
        RETURN {
        locationId: fl.id,
        locationName: fl.name,
        sectionType: fl.area,
        tempThreshold: fl.tempThreshold,
        showWaterTemp: fl.showWaterTemp
        };
        `;
        let result = await session.run(query, {});
        return result.records;
    } catch (error) {
        throw error;
    }
    finally {
        session.close();
    }
}
