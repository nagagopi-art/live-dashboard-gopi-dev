import { pool } from '../db_context.js';

export async function getActiveTankTransfersForDate(date, timezone, tankIds) {
    if (!tankIds?.length) return [];
    const res = await pool.query(`
        SELECT
            tt.id,
            tt.tank_id        AS "tankId",
            tt.tank_name      AS "tankName",
            tt.tank_type      AS "tankType",
            tt.batch_id       AS "batchId",
            tt.batch_name     AS "batchName",
            TO_CHAR(tt.stocking_date, 'YYYY-MM-DD') AS "stockingDate",
            tt.stocking_stage AS "stockingStage",
            tt.quantity,
            tt.available_quantity AS "availableQuantity",
            ($1::date - tt.stocking_date)::int AS "daysElapsed",
            COALESCE(
                CASE
                    WHEN tt.tank_type = 'LRT' THEN
                        TO_CHAR(
                            (SELECT MIN(tts.created_at) AT TIME ZONE $2
                             FROM hatchery.tank_transfer_sources tts
                             WHERE tts.source_transfer_id = tt.id),
                            'YYYY-MM-DD')
                    WHEN tt.tank_type = 'NRT' THEN
                        TO_CHAR(
                            (SELECT MIN(ptt.created_at) AT TIME ZONE $2
                             FROM hatchery.pond_transfer_tanks ptt
                             WHERE ptt.source_transfer_id = tt.id),
                            'YYYY-MM-DD')
                END,
                CASE WHEN NOT b.is_active THEN
                    TO_CHAR(b.updated_at AT TIME ZONE $2, 'YYYY-MM-DD')
                END
            ) AS "harvestDate"
        FROM hatchery.tank_transfers tt
        JOIN hatchery.batches b ON b.id = tt.batch_id
        WHERE tt.tank_id = ANY($3)
          AND tt.stocking_date <= $1::date
        ORDER BY tt.batch_name, tt.tank_name
    `, [date, timezone, tankIds]);

    // Keep only tanks that are still active on that date
    return res.rows.filter(t => !t.harvestDate || t.harvestDate >= date);
}

export async function getDailyFeedUsageForTanks(date, tankIds) {
    if (!tankIds?.length) return [];
    const res = await pool.query(`
        SELECT
            fu.tank_id        AS "tankId",
            ft.name           AS "feedTypeName",
            COALESCE(b.name, '') AS "brandName",
            SUM(fu.quantity_used) AS "totalQuantity"
        FROM hatchery.feed_usage fu
        JOIN hatchery.feed_inventory fi ON fi.item_code = fu.item_code
        JOIN hatchery.feed_types     ft ON ft.id = fi.feed_type_id
        LEFT JOIN hatchery.brands    b  ON b.id  = ft.brand_id
        WHERE fu.date = $1::date
          AND fu.tank_id = ANY($2)
        GROUP BY fu.tank_id, ft.name, b.name
    `, [date, tankIds]);
    return res.rows;
}

export async function getDailyAlgaeChemUsageForTanks(date, tankIds) {
    if (!tankIds?.length) return [];
    const res = await pool.query(`
        SELECT
            acu.tank_id        AS "tankId",
            c.name             AS "chemicalName",
            COALESCE(aci.grade, '') AS "grade",
            SUM(acu.quantity_used)  AS "totalQuantity"
        FROM hatchery.algae_chemical_usage acu
        JOIN hatchery.algae_chemical_inventory aci ON aci.item_code = acu.item_code
        JOIN hatchery.chemicals               c   ON c.id = aci.chemical_id
        WHERE acu.date = $1::date
          AND acu.tank_id = ANY($2)
        GROUP BY acu.tank_id, c.name, aci.grade
    `, [date, tankIds]);
    return res.rows;
}

export async function getDailyChemUsageForTanks(date, tankIds) {
    if (!tankIds?.length) return [];
    const res = await pool.query(`
        SELECT
            cu.tank_id        AS "tankId",
            c.name            AS "chemicalName",
            SUM(cu.quantity_used) AS "totalQuantity"
        FROM hatchery.chemical_usage cu
        JOIN hatchery.chemicals_inventory ci ON ci.item_code = cu.item_code
        JOIN hatchery.chemicals           c  ON c.id = ci.chemical_id
        WHERE cu.date = $1::date
          AND cu.tank_id = ANY($2)
        GROUP BY cu.tank_id, c.name
    `, [date, tankIds]);
    return res.rows;
}

export async function getDailyProbioticUsageForTanks(date, tankIds) {
    if (!tankIds?.length) return [];
    const res = await pool.query(`
        SELECT
            pu.tank_id        AS "tankId",
            p.name            AS "probioticName",
            SUM(pu.quantity_used) AS "totalQuantity"
        FROM hatchery.probiotic_usage pu
        JOIN hatchery.probiotics_inventory pi2 ON pi2.item_code = pu.item_code
        JOIN hatchery.probiotics           p   ON p.id = pi2.probiotic_id
        WHERE pu.date = $1::date
          AND pu.tank_id = ANY($2)
        GROUP BY pu.tank_id, p.name
    `, [date, tankIds]);
    return res.rows;
}

export async function getFeedMasterList() {
    const res = await pool.query(`
        SELECT DISTINCT
            COALESCE(b.name, '') AS "brandName",
            ft.name              AS "feedTypeName"
        FROM hatchery.feed_types ft
        LEFT JOIN hatchery.brands b ON b.id = ft.brand_id
        ORDER BY "brandName" NULLS LAST, "feedTypeName"
    `);
    return res.rows;
}

export async function getAlgaeChemMasterList() {
    const res = await pool.query(`
        SELECT DISTINCT
            c.name                          AS "chemicalName",
            COALESCE(aci.grade, '')         AS "grade"
        FROM hatchery.algae_chemical_inventory aci
        JOIN hatchery.chemicals c ON c.id = aci.chemical_id
        ORDER BY "grade", "chemicalName"
    `);
    return res.rows;
}

export async function getChemMasterList() {
    const res = await pool.query(`
        SELECT DISTINCT c.name AS "chemicalName"
        FROM hatchery.chemicals_inventory ci
        JOIN hatchery.chemicals c ON c.id = ci.chemical_id
        ORDER BY "chemicalName"
    `);
    return res.rows;
}

export async function getProbioticMasterList() {
    const res = await pool.query(`
        SELECT DISTINCT p.name AS "probioticName"
        FROM hatchery.probiotics_inventory pi2
        JOIN hatchery.probiotics p ON p.id = pi2.probiotic_id
        ORDER BY "probioticName"
    `);
    return res.rows;
}
