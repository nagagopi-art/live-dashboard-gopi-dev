import { pool } from "../db_context.js";

export async function getDashboardLotReportFromDB() {
    const sql = `
        SELECT
            hp.id AS harvest_planning_id,
            hp.lot_id,
            TO_CHAR(hp.harvest_date, 'YYYY-MM-DD') AS harvest_date,
            true AS harvest_plan_raised,
            EXISTS (
                SELECT 1 FROM processing_plant.trips t
                WHERE t.harvest_planning_id = hp.id
            ) AS trip_status,
            EXISTS (
                SELECT 1 FROM processing_plant.inward_temperature_readings itr
                WHERE itr.plan_id = hp.id
            ) AS qc1,
            EXISTS (
                SELECT 1 FROM processing_plant.qc2_check qc
                WHERE qc.harvest_planning_id = hp.id
            ) AS qc2,
            EXISTS (
                SELECT 1 FROM processing_plant.harvest_quality hq
                WHERE hq.harvest_planning_id = hp.id
                  AND hq.report_type = 'postgrade_qc'
            ) AS post_grading,
            EXISTS (
                SELECT 1 FROM processing_plant.packing_sessions ps
                WHERE ps.harvest_planning_id = hp.id
                  AND ps.packing_type = 'chilled'
            ) AS chilled_packing,
            EXISTS (
                SELECT 1 FROM processing_plant.harvest_quality hq
                WHERE hq.harvest_planning_id = hp.id
                  AND hq.report_type = 'infeed_qc'
            ) AS online_qc,
            EXISTS (
                SELECT 1 FROM processing_plant.packing_sessions ps
                WHERE ps.harvest_planning_id = hp.id
                  AND ps.packing_type = 'frozen'
            ) AS frozen_packing,
            EXISTS (
                SELECT 1 FROM processing_plant.harvest_quality hq
                WHERE hq.harvest_planning_id = hp.id
                  AND hq.report_type = 'finished_product_qc'
            ) AS finished_product_qc,
            EXISTS (
                SELECT 1 FROM processing_plant.harvest_quality hq
                WHERE hq.harvest_planning_id = hp.id
                  AND hq.report_type = 'freezing_loss_qc'
            ) AS freezing_product_qc,
            EXISTS (
                SELECT 1 FROM processing_plant.inventory_finished_product_voucher v
                WHERE v.harvest_planning_id = hp.id
            ) AS finished_product,
            EXISTS (
                SELECT 1 FROM processing_plant.shawarma_cold_store_issue_voucher_items i
                WHERE i.harvest_planning_id = hp.id
            ) AS sawaramah_cold_store
        FROM processing_plant.harvest_planning hp
        WHERE hp.lot_id IS NOT NULL
        ORDER BY hp.harvest_date DESC NULLS LAST, hp.lot_id, hp.id DESC;
    `;
    const { rows } = await pool.query(sql);
    return rows;
}
