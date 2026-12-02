import { pool } from "../db_context.js";

export async function insertAreaTemperatureReadingToDB({
    device_id, location_name, location_id, section_name, area_name, epoch, epoch_date, temperature, harvest_plan_id
}) {
    const { rows } = await pool.query(
        `INSERT INTO processing_plant.area_temperature_readings
            (device_id, location_name, location_id, section_name, area_name, epoch, epoch_date, temperature, harvest_plan_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING *`,
        [device_id, location_name, location_id, section_name, area_name, epoch, epoch_date, temperature, harvest_plan_id]
    );
    return rows[0];
}

export async function getAreaTemperatureReadingsFromDB() {
    const { rows } = await pool.query(
        `SELECT * FROM processing_plant.area_temperature_readings`
    );
    return rows;
}

export async function getAreaTemperatureReadingsHistoryFromDB(tz, filters = {}) {
    try {
        const { section_name, area_name, start_date, end_date } = filters;
        const conditions = [];  

        if (section_name) {
            conditions.push(`section_name = '${section_name}'`);
        }

        if (area_name) {
            conditions.push(`area_name = '${area_name}'`);
        }

        if (start_date && end_date) {
            conditions.push(`epoch_date::date >= '${start_date}' AND epoch_date::date <= '${end_date}'`);
        }

        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

        const sql = `
        SET time zone '${tz}';
        
        SELECT atr.*, hp.lot_id
        FROM processing_plant.area_temperature_readings atr
        LEFT JOIN processing_plant.harvest_planning hp ON atr.harvest_plan_id = hp.id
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

export async function getLastHarvestPlanIdForSection(sectionName) {
    const { rows } = await pool.query(
        `SELECT lt.harvest_planning_id, hp.status
         FROM processing_plant.lot_tubs lt
         JOIN processing_plant.packing_styles ps ON ps.id = lt.packing_style_id
         JOIN processing_plant.harvest_planning hp ON hp.id = lt.harvest_planning_id
         WHERE LOWER(ps.packing_style) = LOWER($1)
         ORDER BY lt.updated_at DESC
         LIMIT 1`,
        [sectionName]
    );
    if (!rows[0]) return null;
    const { harvest_planning_id, status } = rows[0];
    if (status === 'completed' || status === 'haltHarvest') {
        return null;
    }
    return harvest_planning_id;
}

export async function getLatestAreaTemperatureReadingsByLocationFromDB() {
    try {
        const sql = `
            SELECT DISTINCT ON (atr.location_id, atr.section_name, atr.area_name)
                atr.id,
                atr.device_id,
                atr.location_id,
                atr.location_name,
                atr.section_name,
                atr.area_name,
                atr.epoch,
                atr.epoch_date,
                atr.temperature,
                atr.created_at,
                atr.harvest_plan_id
            FROM processing_plant.area_temperature_readings atr
            JOIN processing_plant.areas a
                ON a.area_name = atr.area_name
            ORDER BY
                atr.location_id,
                atr.section_name,
                atr.area_name,
                atr.epoch_date DESC;
        `;
        
        const { rows } = await pool.query(sql);
        return rows;
    } catch (error) {
        console.error(error);
        throw error;
    }
}
