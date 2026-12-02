import { pool } from '../db_context.js';

export async function getProductionReportFromDB(cycleId) {
    const res = await pool.query(`
        SELECT
            b.id                                                        AS "batchId",
            b.name                                                      AS "batchName",
            b.cycle_name                                                AS "cycleName",
            TO_CHAR(lrt.stocking_date, 'YYYY-MM-DD')                   AS "lrtStockingDate",

            lrt.id                                                      AS "lrtTransferId",
            lrt.tank_name                                               AS "lrtTankName",
            lrt.quantity                                                AS "lrtQuantity",

            nrt.id                                                      AS "nrtTransferId",
            nrt.tank_name                                               AS "nrtTankName",
            nrt.quantity                                                AS "nrtQuantity",
            nrt.stocking_stage                                          AS "nrtStockingStage",

            pt.pond_name                                                AS "pondName",
            TO_CHAR(pt.transfer_date, 'YYYY-MM-DD')                    AS "pondTransferDate",
            ptt.quantity                                                AS "pondQuantity",

            -- Days from NRT stocking to pond transfer, for stage calculation
            CASE
                WHEN nrt.stocking_date IS NOT NULL AND pt.transfer_date IS NOT NULL THEN
                    (pt.transfer_date::date - nrt.stocking_date::date)::int
                ELSE NULL
            END                                                         AS "daysAtTransfer"

        FROM hatchery.batches b
        JOIN hatchery.tank_transfers lrt
            ON  lrt.batch_id  = b.id
            AND lrt.tank_type = 'LRT'
        LEFT JOIN hatchery.tank_transfer_sources tts
            ON  tts.source_transfer_id = lrt.id
        LEFT JOIN hatchery.tank_transfers nrt
            ON  nrt.id        = tts.tank_transfer_id
            AND nrt.tank_type = 'NRT'
        LEFT JOIN hatchery.pond_transfer_tanks ptt
            ON  ptt.source_transfer_id = nrt.id
        LEFT JOIN hatchery.pond_transfers pt
            ON  pt.id = ptt.pond_transfer_id

        WHERE b.cycle_id = $1

        ORDER BY
            b.name,
            lrt.tank_name,
            nrt.tank_name   NULLS LAST,
            pt.transfer_date NULLS LAST,
            pt.pond_name    NULLS LAST
    `, [cycleId]);

    return res.rows;
}
