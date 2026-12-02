import { pool } from "../db_context.js";



export async function insertTubTemperatureReadingToDB({
    lot_tub_id, tub_id, location_id, device_id, temperature, epoch, level
}) {
    const { rows } = await pool.query(
        `INSERT INTO processing_plant.tub_temperature_readings
            (lot_tub_id, tub_id, location_id, device_id, temperature, epoch, created_at, "level")
         VALUES ($1, $2, $3, $4, $5, $6, now(), $7)
         RETURNING id, lot_tub_id, tub_id, location_id, device_id, temperature, epoch, created_at, "level"`,
        [lot_tub_id, tub_id, location_id, device_id, temperature, epoch, level]
    );
    // Update qc1_status in lot_tubs
    await pool.query(
        `UPDATE processing_plant.lot_tubs SET qc1_status = true WHERE id = $1`,
        [lot_tub_id]
    );
    return rows[0];
}


export async function getTubTemperatureReadingsFromDB() {
    const { rows } = await pool.query(
        `SELECT id, lot_tub_id, tub_id, location_id, device_id, temperature, epoch, created_at, "level"
         FROM processing_plant.tub_temperature_readings`
    );
    return rows;
}
