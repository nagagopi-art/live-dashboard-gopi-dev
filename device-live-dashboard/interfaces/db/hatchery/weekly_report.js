import { pool } from '../db_context.js';

export async function getWeeklyReportFromDB(cycleId, endDate) {
    const res = await pool.query(`
        SELECT
            b.id                                                        AS "batchId",
            b.name                                                      AS "batchName",
            b.genetics                                                  AS "genetics",
            b.epoch                                                     AS "erpBatchId",
            b.quantity                                                  AS "batchQuantity",
            b.cycle_name                                                AS "cycleName",

            lrt.id                                                      AS "lrtTransferId",
            lrt.tank_name                                               AS "lrtTankName",
            lrt.tank_id                                                 AS "lrtTankId",
            lrt.quantity                                                AS "lrtQuantity",
            lrt.stocking_stage                                          AS "lrtStockingStage",
            TO_CHAR(lrt.stocking_date, 'YYYY-MM-DD')                   AS "lrtStockingDate",

            -- When the LRT was effectively harvested: earliest NRT stocking date from this LRT
            (SELECT TO_CHAR(MIN(nrt_inner.stocking_date), 'YYYY-MM-DD')
             FROM hatchery.tank_transfer_sources tts_inner
             JOIN hatchery.tank_transfers nrt_inner
                 ON nrt_inner.id = tts_inner.tank_transfer_id
             WHERE tts_inner.source_transfer_id = lrt.id)              AS "lrtHarvestDate",

            -- Days from LRT stocking to endDate (for stage display)
            ($2::date - lrt.stocking_date::date)::int                  AS "lrtDaysOnEndDate",

            -- Latest pop count for LRT tank on or before endDate
            (SELECT pc.quantity
             FROM hatchery.pop_count pc
             WHERE pc.tank_id = lrt.tank_id
               AND pc.date >= lrt.stocking_date
               AND pc.date <= $2::date
             ORDER BY pc.date DESC, pc.created_at DESC
             LIMIT 1)                                                   AS "lrtPopCount",

            nrt.id                                                      AS "nrtTransferId",
            nrt.tank_name                                               AS "nrtTankName",
            nrt.tank_id                                                 AS "nrtTankId",
            nrt.stocking_stage                                          AS "nrtStockingStage",
            TO_CHAR(nrt.stocking_date, 'YYYY-MM-DD')                   AS "nrtStockingDate",

            -- Latest pop count for NRT tank on or before endDate
            (SELECT pc.quantity
             FROM hatchery.pop_count pc
             WHERE pc.tank_id = nrt.tank_id
               AND pc.date >= nrt.stocking_date
               AND pc.date <= $2::date
             ORDER BY pc.date DESC, pc.created_at DESC
             LIMIT 1)                                                   AS "nrtPopCount",

            pt.pond_name                                                AS "pondName",
            TO_CHAR(pt.transfer_date, 'YYYY-MM-DD')                    AS "pondTransferDate",
            ptt.quantity                                                AS "pondQuantity",

            -- Days from NRT stocking to pond transfer (for stage-at-transfer)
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
            lrt.stocking_date,
            b.name,
            lrt.tank_name,
            nrt.tank_name    NULLS LAST,
            pt.transfer_date NULLS LAST,
            pt.pond_name     NULLS LAST
    `, [cycleId, endDate]);

    return res.rows;
}
