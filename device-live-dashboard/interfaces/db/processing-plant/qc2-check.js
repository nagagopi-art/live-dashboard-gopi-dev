import { pool } from "../db_context.js";

export const updateQc2CheckToDB = async (payload) => {
    const { lot_tub_id, ...fields } = payload;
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
    const sql = `UPDATE processing_plant.qc2_check SET ${setClauses.join(', ')}, updated_at = now() WHERE lot_tub_id = $1 RETURNING *;`;
    const result = await pool.query(sql, [lot_tub_id, ...params]);
    return result.rows[0];
};

export const insertQc2CheckToDB = async ({
    lot_tub_id,
    count_per_2kg,
    soft_shell,
    red_head,
    necro_sis,
    yellow_gill,
    foreign_matter,
    major_colour,
    semi_soft,
    head_droop_less,
    broken_shrimp,
    black_gill,
    percent_defect
}) => {
    const sql = `
        INSERT INTO processing_plant.qc2_check (
            lot_tub_id, count_per_2kg, soft_shell, red_head, necro_sis, yellow_gill, foreign_matter, major_colour, semi_soft, head_droop_less, broken_shrimp, black_gill, percent_defect, created_at
        ) VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, now()
        ) RETURNING *;
    `;
    const params = [
        lot_tub_id,
        count_per_2kg,
        soft_shell,
        red_head,
        necro_sis,
        yellow_gill,
        foreign_matter,
        major_colour,
        semi_soft,
        head_droop_less,
        broken_shrimp,
        black_gill,
        percent_defect
    ];
    const result = await pool.query(sql, params);
    return result.rows[0];
};



export const updateQc2Checkv2ToDB = async (payload) => {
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
    const sql = `UPDATE processing_plant.qc2_check SET ${setClauses.join(', ')}, updated_at = now() WHERE id = $1 RETURNING id::int, trip_id::int, harvest_planning_id::int, count_per_2kg, soft_shell, red_head, necro_sis, yellow_gill, foreign_matter, major_colour, semi_soft, head_droop_less, broken_shrimp, black_gill, percent_defect, weight_analysed, tub_number, created_at, updated_at;`;
    const result = await pool.query(sql, [id, ...params]);
    return result.rows[0];
};

export const insertQc2Checkv2ToDB = async ({
    trip_id,
    harvest_planning_id,
    count_per_2kg,
    soft_shell,
    red_head,
    necro_sis,
    yellow_gill,
    foreign_matter,
    major_colour,
    semi_soft,
    head_droop_less,
    broken_shrimp,
    black_gill,
    percent_defect,
    weight_analysed,
    tub_number
}) => {
    const sql = `
        INSERT INTO processing_plant.qc2_check (
            trip_id, harvest_planning_id, count_per_2kg, soft_shell, red_head, necro_sis, yellow_gill, foreign_matter, major_colour, semi_soft, head_droop_less, broken_shrimp, black_gill, percent_defect, weight_analysed, tub_number, created_at
        ) VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, now()
        ) RETURNING id::int, trip_id::int, harvest_planning_id::int, count_per_2kg, soft_shell, red_head, necro_sis, yellow_gill, foreign_matter, major_colour, semi_soft, head_droop_less, broken_shrimp, black_gill, percent_defect, weight_analysed, tub_number, created_at, updated_at;
    `;
    const params = [
        trip_id,
        harvest_planning_id,
        count_per_2kg,
        soft_shell,
        red_head,
        necro_sis,
        yellow_gill,
        foreign_matter,
        major_colour,
        semi_soft,
        head_droop_less,
        broken_shrimp,
        black_gill,
        percent_defect,
        weight_analysed,
        tub_number
    ];
    const result = await pool.query(sql, params);
    return result.rows[0];
};

export const updateQc2CheckByTripIdToDB = async (payload) => {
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
    const sql = `UPDATE processing_plant.qc2_check SET ${setClauses.join(', ')}, updated_at = now() WHERE id = $1 RETURNING id::int, trip_id::int, harvest_planning_id::int, count_per_2kg, soft_shell, red_head, necro_sis, yellow_gill, foreign_matter, major_colour, semi_soft, head_droop_less, broken_shrimp, black_gill, percent_defect, weight_analysed, tub_number, created_at, updated_at;`;
    const result = await pool.query(sql, [id, ...params]);
    return result.rows[0];
};

export const getQc2CheckByTripIdFromDB = async (planId) => {
    let query = `
        SELECT 
            qc2.id, 
            qc2.count_per_2kg, 
            qc2.soft_shell, 
            qc2.red_head, 
            qc2.necro_sis, 
            qc2.yellow_gill, 
            qc2.foreign_matter, 
            qc2.major_colour, 
            qc2.semi_soft, 
            qc2.head_droop_less, 
            qc2.broken_shrimp, 
            qc2.black_gill, 
            qc2.percent_defect, 
            qc2.tub_number, 
            qc2.created_at, 
            qc2.updated_at, 
            qc2.trip_id::int,
            qc2.harvest_planning_id::int,
            qc2.weight_analysed,
            qc2.tub_number,
            t.id as truck_id,
            t.truck_number
        FROM processing_plant.qc2_check qc2
        LEFT JOIN processing_plant.trips tr ON qc2.trip_id = tr.id
        LEFT JOIN processing_plant.trucks t ON tr.truck_id = t.id
    `;
    let params = [];
    if (planId) {
        query += ` WHERE qc2.harvest_planning_id = $1`;
        params = [planId];
    }
    query += ` ORDER BY qc2.created_at DESC`;
    const result = await pool.query(query, params);
    return result.rows;
};
