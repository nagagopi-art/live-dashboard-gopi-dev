import { pool } from "../../db/db_context.js";
import { logger } from "../../logger.js";

/**
 * Get harvest planning details
 */
export async function getHarvestPlanningDetails(harvest_plan_id) {
    const sql = `
        SELECT
            id,
            farm_id,
            pond_id,
            pond_name,
            crop_id,
            crop_name,
            lot_id,
            harvest_date,
            harvest_time,
            status
        FROM processing_plant.harvest_planning
        WHERE id = $1
    `;
    const result = await pool.query(sql, [harvest_plan_id]);
    return result.rows[0] || null;
}

/**
 * Get trips data for a harvest plan
 */
export async function getTripsData(harvest_plan_id) {
    const sql = `
        SELECT
            tr.id AS trip_id,
            t.truck_number,
            tr.trip_tracking,
            tr.trip_duration,
            tr.tubcount,
            tr.created_at AS trip_created_at,
            ROW_NUMBER() OVER (ORDER BY tr.created_at) AS trip_number,
            tr.no_of_shrimps_taken,
            tr.no_of_soft_pieces,
            tr.soft_pieces_percentage,
            tr.remarks,
            tr.additionalremarks,
            tr.waterlevel

        FROM processing_plant.trips tr
        LEFT JOIN processing_plant.trucks t ON tr.truck_id = t.id
        WHERE tr.harvest_planning_id = $1
        ORDER BY tr.created_at
    `;

    const result = await pool.query(sql, [harvest_plan_id]);
    return result.rows;
}

/**
 * Get merged inward QC data (QC1 temperature + QC2 quality data)
 */
export async function getMergedInwardQCData(harvest_plan_id) {
    const sql = `
        SELECT
            ROW_NUMBER() OVER (ORDER BY COALESCE(qc2.created_at, itr.created_at), COALESCE(qc2.tub_number, itr.tub_number)) AS sno,
            tk.truck_number,
            COALESCE(qc2.tub_number, itr.tub_number) AS tub_number,
            TO_CHAR(COALESCE(qc2.created_at, itr.created_at), 'HH:MI AM') AS time,
            TO_CHAR(t.trip_end_time, 'HH:MI AM') AS trip_end_time,
            qc2.weight_analysed,
            COALESCE(itr.temp_slurry, 0) AS water_ice_slurry_temp,
            ROUND((COALESCE(itr.temp_top, 0) + COALESCE(itr.temp_middle, 0) + COALESCE(itr.temp_bottom, 0)) / 
                NULLIF(
                    CASE WHEN itr.temp_top IS NOT NULL THEN 1 ELSE 0 END +
                    CASE WHEN itr.temp_middle IS NOT NULL THEN 1 ELSE 0 END +
                    CASE WHEN itr.temp_bottom IS NOT NULL THEN 1 ELSE 0 END
                , 0), 2) AS avg_shrimp_core_temp,
            qc2.count_per_2kg,
            qc2.foreign_matter,
            qc2.major_colour,
            qc2.soft_shell,
            qc2.semi_soft,
            qc2.red_head,
            qc2.head_droop_less,
            qc2.necro_sis,
            qc2.broken_shrimp,
            qc2.yellow_gill,
            qc2.black_gill
        FROM processing_plant.qc2_check qc2
        FULL OUTER JOIN processing_plant.inward_temperature_readings itr 
            ON qc2.trip_id = itr.trip_id 
            AND qc2.tub_number = itr.tub_number
        LEFT JOIN processing_plant.trips t ON COALESCE(qc2.trip_id, itr.trip_id) = t.id
        LEFT JOIN processing_plant.trucks tk ON t.truck_id = tk.id
        WHERE (qc2.harvest_planning_id = $1 OR itr.plan_id = $1) 
        AND (t.status IS NULL OR t.status != 'cancelled')
        ORDER BY COALESCE(qc2.created_at, itr.created_at), COALESCE(qc2.tub_number, itr.tub_number)
    `;

    const result = await pool.query(sql, [harvest_plan_id]);
    return result.rows;
}

/**
 * Get packing data for a harvest plan and packing type
 */
export async function getPackingData(harvest_plan_id, packingType) {
    const sql = `
        SELECT
            ps.id AS session_id,
            ps.packing_type,
            ps.kgs,
            g.grade,
            ps.quality,
            ps.packing_area,
            ps.status,
            COALESCE(ps.total_boxes, COUNT(pr.id))::INTEGER AS total_boxes,
            COALESCE(ps.total_weight, COALESCE(SUM(pr.weight)::INTEGER, 0))::INTEGER AS total_weight,
            (CASE WHEN COALESCE(ps.total_boxes, COUNT(pr.id)) > 0 THEN COALESCE(ps.total_weight, COALESCE(SUM(pr.weight)::INTEGER, 0)) / COALESCE(ps.total_boxes, COUNT(pr.id)) ELSE COALESCE(AVG(pr.weight)::INTEGER, 0) END)::INTEGER AS avg_weight,
            ps.created_at AS session_start,
            MAX(pr.created_at) AS last_reading
        FROM processing_plant.packing_sessions ps
        LEFT JOIN processing_plant.grades g ON ps.grade_id = g.id
        LEFT JOIN processing_plant.packing_readings pr ON pr.session_id = ps.id
        WHERE ps.harvest_planning_id = $1
        AND LOWER(ps.packing_type) = LOWER($2)
        GROUP BY ps.id, ps.packing_type, ps.kgs, g.grade, ps.quality, ps.packing_area, ps.status, ps.total_boxes, ps.total_weight, ps.created_at
        ORDER BY ps.created_at
    `;

    const result = await pool.query(sql, [harvest_plan_id, packingType]);
    return result.rows;
}
