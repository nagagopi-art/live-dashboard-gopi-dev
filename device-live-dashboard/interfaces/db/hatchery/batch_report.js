import { pool } from '../db_context.js';

const TANK_RANGES_CTE = `
    WITH tank_ranges AS (
        SELECT
            (r->>'tankId')        AS tank_id,
            (r->>'stockingDate')::date AS stocking_date,
            COALESCE((r->>'harvestDate')::date, CURRENT_DATE) AS harvest_date
        FROM json_array_elements($1::json) AS r
    )
`;

export async function getBatchInventoryReportFromDB(batchId, timezone) {
    try {
        // 1. Batch info
        const batchRes = await pool.query(`
            SELECT id, name, quantity, available_quantity AS "availableQuantity",
                   harvested_quantity AS "harvestedQuantity", survived_quantity AS "survivedQuantity",
                   cycle_id AS "cycleId", cycle_name AS "cycleName"
            FROM hatchery.batches WHERE id = $1
        `, [batchId]);

        const batch = batchRes.rows[0];
        if (!batch) return null;

        // 2. Tank transfers with computed harvest dates
        const ttRes = await pool.query(`
            SELECT
                tt.id,
                tt.tank_id   AS "tankId",
                tt.tank_name AS "tankName",
                tt.tank_type AS "tankType",
                tt.quantity,
                TO_CHAR(tt.stocking_date, 'YYYY-MM-DD') AS "stockingDate",
                COALESCE(
                    CASE
                        WHEN tt.tank_type = 'LRT' THEN
                            TO_CHAR(
                                (SELECT MIN(tts.created_at) AT TIME ZONE $2
                                 FROM hatchery.tank_transfer_sources tts
                                 WHERE tts.source_transfer_id = tt.id),
                                'YYYY-MM-DD'
                            )
                        WHEN tt.tank_type = 'NRT' THEN
                            TO_CHAR(
                                (SELECT MIN(ptt.created_at) AT TIME ZONE $2
                                 FROM hatchery.pond_transfer_tanks ptt
                                 WHERE ptt.source_transfer_id = tt.id),
                                'YYYY-MM-DD'
                            )
                    END,
                    CASE WHEN NOT b.is_active THEN
                        TO_CHAR(b.updated_at AT TIME ZONE $2, 'YYYY-MM-DD')
                    END
                ) AS "harvestDate"
            FROM hatchery.tank_transfers tt
            JOIN hatchery.batches b ON b.id = tt.batch_id
            WHERE tt.batch_id = $1
        `, [batchId, timezone]);

        const tankTransfers = ttRes.rows;
        if (tankTransfers.length === 0) {
            return { batch, tankTransfers: [], feedUsage: [], chemicalUsage: [], probioticUsage: [] };
        }

        // Build JSON array for CTE
        const tankRangesJson = JSON.stringify(
            tankTransfers.map(t => ({
                tankId: t.tankId,
                stockingDate: t.stockingDate,
                harvestDate: t.harvestDate,
            }))
        );

        // 3. Feed usage — aggregated by item
        const feedRes = await pool.query(`
            ${TANK_RANGES_CTE}
            SELECT
                fu.item_code                   AS "itemCode",
                fu.item_name                   AS "itemName",
                ft.name                        AS "feedTypeName",
                COALESCE(b.name, '')           AS "brandName",
                u.symbol                       AS "uomSymbol",
                SUM(fu.quantity_used)          AS "totalQuantity"
            FROM hatchery.feed_usage fu
            JOIN tank_ranges tr
                ON fu.tank_id = tr.tank_id
               AND fu.date   >= tr.stocking_date
               AND fu.date   <= tr.harvest_date
            JOIN hatchery.feed_inventory fi ON fi.item_code   = fu.item_code
            JOIN hatchery.feed_types     ft ON ft.id          = fi.feed_type_id
            LEFT JOIN hatchery.brands    b  ON b.id           = ft.brand_id
            JOIN hatchery.uom            u  ON u.id           = fi.uom_id
            GROUP BY fu.item_code, fu.item_name, ft.name, b.name, u.symbol
            ORDER BY fu.item_code
        `, [tankRangesJson]);

        // 4a. Algae chemical usage — aggregated by item
        const algaeChemRes = await pool.query(`
            ${TANK_RANGES_CTE}
            SELECT
                acu.item_code                  AS "itemCode",
                COALESCE(aci.grade, '')         AS "grade",
                c.name                          AS "chemicalName",
                u.symbol                        AS "uomSymbol",
                SUM(acu.quantity_used)          AS "totalQuantity"
            FROM hatchery.algae_chemical_usage acu
            JOIN tank_ranges tr
                ON acu.tank_id = tr.tank_id
               AND acu.date   >= tr.stocking_date
               AND acu.date   <= tr.harvest_date
            JOIN hatchery.algae_chemical_inventory aci ON aci.item_code = acu.item_code
            JOIN hatchery.chemicals                 c  ON c.id          = aci.chemical_id
            JOIN hatchery.uom                       u  ON u.id          = aci.uom_id
            GROUP BY acu.item_code, aci.grade, c.name, u.symbol
            ORDER BY acu.item_code
        `, [tankRangesJson]);

        // 4b. Regular chemical usage — aggregated by item
        const chemRes = await pool.query(`
            ${TANK_RANGES_CTE}
            SELECT
                cu.item_code                   AS "itemCode",
                c.name                          AS "chemicalName",
                u.symbol                        AS "uomSymbol",
                SUM(cu.quantity_used)           AS "totalQuantity"
            FROM hatchery.chemical_usage cu
            JOIN tank_ranges tr
                ON cu.tank_id = tr.tank_id
               AND cu.date   >= tr.stocking_date
               AND cu.date   <= tr.harvest_date
            JOIN hatchery.chemicals_inventory ci ON ci.item_code  = cu.item_code
            JOIN hatchery.chemicals           c  ON c.id          = ci.chemical_id
            JOIN hatchery.uom                 u  ON u.id          = ci.uom_id
            GROUP BY cu.item_code, c.name, u.symbol
            ORDER BY cu.item_code
        `, [tankRangesJson]);

        // 5. Probiotic usage — aggregated by item
        const probRes = await pool.query(`
            ${TANK_RANGES_CTE}
            SELECT
                pu.item_code                  AS "itemCode",
                pu.item_name                  AS "itemName",
                p.name                        AS "probioticName",
                u.symbol                      AS "uomSymbol",
                SUM(pu.quantity_used)         AS "totalQuantity"
            FROM hatchery.probiotic_usage pu
            JOIN tank_ranges tr
                ON pu.tank_id = tr.tank_id
               AND pu.date   >= tr.stocking_date
               AND pu.date   <= tr.harvest_date
            JOIN hatchery.probiotics_inventory pi2 ON pi2.item_code  = pu.item_code
            JOIN hatchery.probiotics           p   ON p.id           = pi2.probiotic_id
            JOIN hatchery.uom                  u   ON u.id           = pi2.uom_id
            GROUP BY pu.item_code, pu.item_name, p.name, u.symbol
            ORDER BY pu.item_code
        `, [tankRangesJson]);

        return {
            batch,
            tankTransfers,
            feedUsage:          feedRes.rows,
            algaeChemicalUsage: algaeChemRes.rows,
            chemicalUsage:      chemRes.rows,
            probioticUsage:     probRes.rows,
        };
    } catch (error) {
        console.error('Error generating batch inventory report:', error);
        throw error;
    }
}
