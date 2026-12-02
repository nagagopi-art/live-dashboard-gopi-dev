import { pool } from "../db_context.js";

export async function insertFixedTemperatureReadingToDB({
    device_id, location_name, location_id, section_id, section_type, epoch, epoch_date, temp_tank, temp_ambiance, temp_th_limit
}) {
    const { rows } = await pool.query(
        `INSERT INTO processing_plant.fixed_temperature_readings
            (device_id, location_name, location_id, section_id, section_type, epoch, epoch_date, temp_tank, temp_ambiance, temp_th_limit)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING *`,
        [device_id, location_name, location_id, section_id, section_type, epoch, epoch_date, temp_tank, temp_ambiance, temp_th_limit]
    );
    return rows[0];
}

export async function getFixedTemperatureReadingsFromDB(sectionId) {
    const { rows } = await pool.query(
        `SELECT * FROM processing_plant.fixed_temperature_readings
         WHERE section_id = $1
         ORDER BY epoch DESC
         LIMIT 1`,
        [sectionId]
    );
    return rows[0] || null;
}

export async function getFixedTemperatureReadingsHistoryFromDB(tz, filters = {}) {
    try {
        const { section_type, start_date, end_date } = filters;
        const conditions = [];

        if (section_type) {
            conditions.push(`section_type = '${section_type}'`);
        }

        if (start_date && end_date) {
            conditions.push(`epoch_date::date >= '${start_date}' AND epoch_date::date <= '${end_date}'`);
        }

        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

        const sql = `
        SET time zone '${tz}';
        
        SELECT * FROM processing_plant.fixed_temperature_readings
            ${whereClause}
            ORDER BY epoch DESC;
        `;

        const result = await pool.query(sql, []);
        return result[1].rows;
    } catch (error) {
        console.error(error);
        throw error;
    }
}

export async function getLatestFixedTemperatureReadingsByLocationFromDB() {
    try {
        const sql = `
            SELECT DISTINCT ON (location_id)
                id,
                device_id,
                location_name,
                location_id,
                section_id,
                section_type,
                epoch,
                epoch_date,
                temp_tank,
                temp_ambiance,
                temp_th_limit,
                created_at
            FROM processing_plant.fixed_temperature_readings
            ORDER BY location_id, epoch_date DESC;
        `;
        
        const { rows } = await pool.query(sql);
        return rows;
    } catch (error) {
        console.error(error);
        throw error;
    }
}
