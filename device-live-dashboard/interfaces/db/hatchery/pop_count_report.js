import { pool } from '../db_context.js';

export async function getPopCountReportFromDB(date, timezone) {
    const res = await pool.query(`
        SELECT
            b.id                                            AS "batchId",
            b.name                                          AS "batchName",
            b.quantity                                      AS "batchQuantity",

            lrt.id                                          AS "lrtTransferId",
            lrt.tank_id                                     AS "lrtTankId",
            lrt.tank_name                                   AS "lrtTankName",
            lrt.quantity                                    AS "lrtQuantity",
            TO_CHAR(lrt.stocking_date, 'YYYY-MM-DD')       AS "naupliStockingDate",
            lrt.stocking_stage                              AS "lrtStockingStage",

            nrt.id                                          AS "nrtTransferId",
            nrt.tank_id                                     AS "nrtTankId",
            nrt.tank_name                                   AS "nrtTankName",
            nrt.quantity                                    AS "nrtQuantity",
            TO_CHAR(nrt.stocking_date, 'YYYY-MM-DD')       AS "pl2StockingDate",
            nrt.stocking_stage                              AS "nrtStockingStage",

            -- Days elapsed: prefer from NRT stocking date; fall back to LRT stocking date
            ($1::date - COALESCE(nrt.stocking_date, lrt.stocking_date))::int AS "daysElapsed",

            -- Latest LRT pop count: only within LRT stocking period (ends when NRT starts)
            (SELECT pc.quantity
             FROM hatchery.pop_count pc
             WHERE pc.tank_id = lrt.tank_id
               AND pc.date >= lrt.stocking_date
               AND pc.date <  COALESCE(nrt.stocking_date, $1::date + interval '1 day')
             ORDER BY pc.date DESC, pc.created_at DESC
             LIMIT 1)                                       AS "lrtLatestPopCount",

            (SELECT TO_CHAR(pc.date, 'YYYY-MM-DD')
             FROM hatchery.pop_count pc
             WHERE pc.tank_id = lrt.tank_id
               AND pc.date >= lrt.stocking_date
               AND pc.date <  COALESCE(nrt.stocking_date, $1::date + interval '1 day')
             ORDER BY pc.date DESC, pc.created_at DESC
             LIMIT 1)                                       AS "lrtLatestPopCountDate",

            -- Latest NRT pop count: within NRT stocking period (stocking date to pond transfer date, or report date if not yet harvested)
            (SELECT pc.quantity
             FROM hatchery.pop_count pc
             WHERE pc.tank_id = nrt.tank_id
               AND pc.date >= nrt.stocking_date
               AND pc.date <= COALESCE(
                   (SELECT MIN(ptt.created_at)::date
                    FROM hatchery.pond_transfer_tanks ptt
                    WHERE ptt.source_transfer_id = nrt.id),
                   $1::date
               )
             ORDER BY pc.date DESC, pc.created_at DESC
             LIMIT 1)                                       AS "nrtLatestPopCount",

            (SELECT TO_CHAR(pc.date, 'YYYY-MM-DD')
             FROM hatchery.pop_count pc
             WHERE pc.tank_id = nrt.tank_id
               AND pc.date >= nrt.stocking_date
               AND pc.date <= COALESCE(
                   (SELECT MIN(ptt.created_at)::date
                    FROM hatchery.pond_transfer_tanks ptt
                    WHERE ptt.source_transfer_id = nrt.id),
                   $1::date
               )
             ORDER BY pc.date DESC, pc.created_at DESC
             LIMIT 1)                                       AS "nrtLatestPopCountDate",

            -- Total quantity transferred to pond from this NRT
            COALESCE(
                (SELECT SUM(ptt.quantity)
                 FROM hatchery.pond_transfer_tanks ptt
                 WHERE ptt.source_transfer_id = nrt.id),
                0
            )                                               AS "totalHarvested",

            -- NRT harvest date (pond transfer)
            COALESCE(
                TO_CHAR(
                    (SELECT MIN(ptt2.created_at) AT TIME ZONE $2
                     FROM hatchery.pond_transfer_tanks ptt2
                     WHERE ptt2.source_transfer_id = nrt.id),
                    'YYYY-MM-DD'
                ),
                CASE WHEN NOT b.is_active THEN
                    TO_CHAR(b.updated_at AT TIME ZONE $2, 'YYYY-MM-DD')
                END
            )                                               AS "nrtHarvestDate"

        FROM hatchery.batches b
        JOIN hatchery.tank_transfers lrt
            ON  lrt.batch_id   = b.id
            AND lrt.tank_type  = 'LRT'
            AND lrt.stocking_date <= $1::date
        LEFT JOIN hatchery.tank_transfer_sources tts
            ON  tts.source_transfer_id = lrt.id
        LEFT JOIN hatchery.tank_transfers nrt
            ON  nrt.id          = tts.tank_transfer_id
            AND nrt.stocking_date <= $1::date

        WHERE b.is_active = true

        ORDER BY b.name, lrt.tank_name, nrt.tank_name NULLS FIRST
    `, [date, timezone]);

    return res.rows;
}
