import { pool } from "../db_context.js";

export async function createAreaToDB({ section_type, area_name, rfid }) {
    const { rows } = await pool.query(
        `INSERT INTO processing_plant.areas (section_type, area_name, rfid) VALUES ($1, $2, $3) RETURNING *`,
        [section_type, area_name, rfid]
    );
    return rows[0];
}

export async function getAreasFromDB(id = null) {
    let query = `SELECT * FROM processing_plant.areas`;
    let params = [];
    if (id) {
        query += ` WHERE id = $1 AND rfid IS NOT NULL`;
        params = [id];
    }
    query += ` ORDER BY created_at DESC`;
    const { rows } = await pool.query(query, params);
    return id ? rows[0] || null : rows;
}

export async function updateAreaToDB(id, { section_type, area_name, rfid }) {
    const { rows } = await pool.query(
        `UPDATE processing_plant.areas SET section_type = $1, area_name = $2, rfid = $3 WHERE id = $4 RETURNING *`,
        [section_type, area_name, rfid, id]
    );
    return rows[0];
}

export async function deleteAreaFromDB(id) {
    const { rows } = await pool.query(
        `DELETE FROM processing_plant.areas WHERE id = $1 RETURNING *`,
        [id]
    );
    return rows[0];
}
