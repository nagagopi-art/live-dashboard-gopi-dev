import { pool } from "../db_context.js";
import { logger } from "../../logger.js";

export async function getPackingInventoryByLotFromDB(harvestPlanningId, packingType) {
    try {
        const sql = `
            SELECT 
                item_number AS "itemNumber",
                lot_id AS "lotId",
                product_name AS "productName",
                pack_size AS "packSize",
                kgs,
                grade AS "gradeName",
                quality,
                SUM(session_total)::INTEGER AS "totalWeight",
                SUM(session_boxes)::INTEGER AS "entriesCount"
            FROM (
                SELECT
                    pm.item_number,
                    hp.lot_id,
                    pm.product_name,
                    pm.pack_size,
                    ps.kgs,
                    g.grade,
                    ps.quality,
                    COALESCE(ps.total_weight, COALESCE(SUM(pr.weight)::INTEGER, 0))::INTEGER AS session_total,
                    COALESCE(ps.total_boxes, COUNT(pr.id)::int)::INTEGER AS session_boxes
                FROM processing_plant.packing_sessions ps
                LEFT JOIN processing_plant.packing_readings pr ON ps.id = pr.session_id
                JOIN processing_plant.grades g ON ps.grade_id = g.id
                JOIN processing_plant.harvest_planning hp on hp.id = ps.harvest_planning_id
                LEFT JOIN processing_plant.product_packing_master pm 
                    ON pm.grade = g.grade
                    AND pm.quality = ps.quality
                    AND LOWER(pm.packing_type) = LOWER(ps.packing_type)
                    AND (
                        CASE
                            WHEN LOWER(ps.packing_type) = 'frozen'
                            THEN pm.pack_size IS NOT NULL AND pm.pack_size != '' AND pm.pack_size::int = 12
                            ELSE TRUE
                        END
                    )
                WHERE ps.harvest_planning_id = $1
                    AND LOWER(ps.packing_type) = LOWER($2)
                    AND ps.moved_to IS NULL
                GROUP BY pm.item_number, pm.product_name, pm.pack_size, g.grade, ps.kgs, hp.lot_id, ps.quality, ps.id, ps.total_weight, ps.total_boxes
            ) sub
            GROUP BY item_number, lot_id, product_name, pack_size, kgs, grade, quality
            ORDER BY grade, quality;
        `;

        const result = await pool.query(sql, [harvestPlanningId, packingType]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export async function createInventoryFinishedProductVoucherToDB(voucherData) {
    try {
        const {
            harvest_planning_id,
            package_type,
            production_type,
            voucher_no,
            from_location,
            to_location,
            run_no,
            farm_pond_no,
            lot,
            harvested_on,
            dn_no,
            total_gross_weight,
            total_net_weight,
            total_boxes,
            total_quantity_in_words,
            prepared_by,
            received_by,
            approved_by,
            packing_type,
            comment1,
            comment2,
            comment3
        } = voucherData;

        const sql = `
            WITH inserted AS (
                INSERT INTO processing_plant.inventory_finished_product_voucher (
                    harvest_planning_id, package_type, production_type, voucher_no, 
                    from_location, to_location, run_no, farm_pond_no, lot, harvested_on, 
                    dn_no, total_gross_weight, total_net_weight, total_boxes, 
                    total_quantity_in_words, prepared_by, received_by, approved_by, 
                    packing_type, comment1, comment2, comment3, created_at, updated_at
                ) VALUES (
                    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 
                    $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, NOW(), NOW()
                ) RETURNING *
            )
            SELECT 
                i.*,
                s1.store_name AS from_location_name,
                s2.store_name AS to_location_name
            FROM inserted i
            LEFT JOIN processing_plant.store s1 ON i.from_location = s1.id
            LEFT JOIN processing_plant.store s2 ON i.to_location = s2.id;
        `;

        const params = [
            harvest_planning_id, package_type, production_type, voucher_no,
            from_location, to_location, run_no, farm_pond_no, lot, harvested_on,
            dn_no, total_gross_weight, total_net_weight, total_boxes,
            total_quantity_in_words, prepared_by, received_by, approved_by,
            packing_type, comment1, comment2, comment3
        ];

        const result = await pool.query(sql, params);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export async function transferInventoryBoxesByInventoryItemId(inventoryItemId, transferBoxes) {
    try {
        const sql = `
            UPDATE processing_plant.inventory_finished_product_voucher_items
            SET 
                no_of_boxes_left = GREATEST(no_of_boxes_left - $2, 0),
                total_net_qty_left = GREATEST(no_of_boxes_left - $2, 0) * COALESCE(net_qty_per_box, 0)
            WHERE id = $1
            RETURNING *
        `;
        const result = await pool.query(sql, [inventoryItemId, transferBoxes]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export async function transferInventoryBoxesByHarvestPlan(harvestPlanningId, packingType, countPerKg, transferBoxes, quality = null) {
    try {
        // Use a recursive CTE to deduct boxes sequentially from available inventory
        const sql = `
            WITH RECURSIVE available_inventory AS (
                SELECT 
                    i.id,
                    i.voucher_id,
                    i.no_of_boxes_left,
                    i.net_qty_per_box,
                    i.total_net_qty_left,
                    v.harvest_planning_id,
                    v.packing_type,
                    i.count_per_kg,
                    i.quality,
                    i.created_at
                FROM processing_plant.inventory_finished_product_voucher_items i
                JOIN processing_plant.inventory_finished_product_voucher v ON i.voucher_id = v.id
                WHERE v.harvest_planning_id = $1
                  AND v.packing_type = $2
                  AND (
                        $4::text IS NULL
                     OR i.count_per_kg::text = $4::text
                     OR i.count_per_kg IS NULL
                  )
                  AND (
                        $5::text IS NULL
                     OR i.quality = $5::text
                     OR i.quality IS NULL
                  )
                  AND COALESCE(i.no_of_boxes_left, 0) > 0
                ORDER BY i.created_at ASC, i.id ASC
                FOR UPDATE OF i SKIP LOCKED
            ),
            numbered_inventory AS (
                SELECT 
                    id,
                    no_of_boxes_left,
                    net_qty_per_box,
                    ROW_NUMBER() OVER (ORDER BY created_at ASC, id ASC) as rn
                FROM available_inventory
            ),
            deduction AS (
                SELECT 
                    id,
                    no_of_boxes_left,
                    net_qty_per_box,
                    LEAST(no_of_boxes_left, $3) as boxes_to_deduct,
                    $3 as remaining_to_transfer,
                    1 as iteration
                FROM numbered_inventory
                WHERE rn = 1
                
                UNION ALL
                
                SELECT 
                    ni.id,
                    ni.no_of_boxes_left,
                    ni.net_qty_per_box,
                    LEAST(ni.no_of_boxes_left, d.remaining_to_transfer - d.boxes_to_deduct) as boxes_to_deduct,
                    d.remaining_to_transfer - d.boxes_to_deduct as remaining_to_transfer,
                    d.iteration + 1
                FROM deduction d
                JOIN numbered_inventory ni ON ni.rn = d.iteration + 1
                WHERE d.remaining_to_transfer - d.boxes_to_deduct > 0
            ),
            updated AS (
                UPDATE processing_plant.inventory_finished_product_voucher_items i
                SET 
                    no_of_boxes_left = GREATEST(i.no_of_boxes_left - d.boxes_to_deduct, 0),
                    total_net_qty_left = GREATEST(i.no_of_boxes_left - d.boxes_to_deduct, 0) * COALESCE(i.net_qty_per_box, 0)
                FROM deduction d
                WHERE i.id = d.id AND d.boxes_to_deduct > 0
                RETURNING i.*
            )
            SELECT * FROM updated;
        `;
        const result = await pool.query(sql, [harvestPlanningId, packingType, transferBoxes, countPerKg, quality]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export async function getInventoryFinishedProductVouchersFromDB(filters = {}) {
    try {
        const { store, packing_type, harvest_planning_id } = filters;
        const conditions = [
            'COALESCE(i.no_of_boxes_left, 0) <> 0',
            'COALESCE(i.total_net_qty_left, 0) <> 0'
        ];
        const params = [];
        let paramIndex = 1;

        if (harvest_planning_id) {
            conditions.push(`v.harvest_planning_id = $${paramIndex++}`);
            params.push(harvest_planning_id);
        }

        if (packing_type) {
            conditions.push(`v.packing_type = $${paramIndex++}`);
            params.push(packing_type);
        }

        if (store) {
            conditions.push(`(v.to_location = $${paramIndex})`);
            params.push(store);
            paramIndex++;
        }

        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

        const sql = `
            SELECT 
                i.id,
                i.voucher_id,
                i.item_code,
                i.product_pack_type,
                i.filling_weight_kg,
                i.count_per_kg,
                i.no_of_boxes_left,
                i.net_qty_per_box,
                i.total_net_qty_left,
                i.packing_type,
                i.created_at,
                i.quality,
                v.lot AS lot_id,
                v.harvest_planning_id
            FROM processing_plant.inventory_finished_product_voucher_items i
            JOIN processing_plant.inventory_finished_product_voucher v ON i.voucher_id = v.id
            ${whereClause}
            ORDER BY i.created_at DESC;
        `;

        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export async function getInventoryFinishedProductVoucherHistoryFromDB() {
    try {
        const sql = `
            SELECT 
                v.voucher_no,
                v.created_at,
                v.packing_type,
                hp.lot_id as lotId
            FROM processing_plant.inventory_finished_product_voucher v
            LEFT JOIN processing_plant.inventory_finished_product_voucher_items i ON i.voucher_id = v.id
            LEFT JOIN processing_plant.harvest_planning hp ON hp.id = v.harvest_planning_id
            GROUP BY v.id, v.voucher_no, v.created_at, v.packing_type, hp.lot_id
            ORDER BY v.created_at DESC;
        `;

        const result = await pool.query(sql);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export async function getInventoryFinishedProductVoucherByNumberFromDB(voucherNo, harvestPlanningId, packingType) {
    try {
        const sql = `
            WITH voucher_data AS (
                SELECT 
                    v.*,
                    s1.store_name AS from_location_name,
                    s2.store_name AS to_location_name
                FROM processing_plant.inventory_finished_product_voucher v
                LEFT JOIN processing_plant.store s1 ON v.from_location = s1.id
                LEFT JOIN processing_plant.store s2 ON v.to_location = s2.id
                WHERE (($1::text IS NOT NULL AND v.voucher_no = $1) OR ($2::bigint IS NOT NULL AND v.harvest_planning_id = $2))
                  AND ($3::text IS NULL OR v.packing_type = $3)
                LIMIT 1
            )
            SELECT 
                vd.*,
                COALESCE(
                    (SELECT json_agg(
                        json_build_object(
                            'id', i.id,
                            'voucher_id', i.voucher_id,
                            'item_code', i.item_code,
                            'product_pack_type', i.product_pack_type,
                            'filling_weight_kg', i.filling_weight_kg,
                            'count_per_kg', i.count_per_kg,
                            'quality', i.quality,
                            'no_of_boxes', i.no_of_boxes,
                            'no_of_boxes_left', i.no_of_boxes_left,
                            'net_qty_per_box', i.net_qty_per_box,
                            'total_net_qty', i.total_net_qty,
                            'total_net_qty_left', i.total_net_qty_left,
                            'packing_type', i.packing_type,
                            'created_at', i.created_at
                        )
                        ORDER BY i.created_at
                    )
                    FROM processing_plant.inventory_finished_product_voucher_items i
                    WHERE i.voucher_id = vd.id),
                    '[]'::json
                ) AS items
            FROM voucher_data vd;
        `;

        const result = await pool.query(sql, [voucherNo, harvestPlanningId, packingType]);
        return result.rows[0] || null;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export async function createInventoryFinishedProductVoucherItemsToDB(voucherId, items) {
    try {
        if (!items || items.length === 0) {
            return [];
        }

        // Build bulk insert query
        const values = [];
        const params = [];
        let paramIndex = 1;

        items.forEach((item) => {
            const {
                item_code,
                product_pack_type,
                filling_weight_kg,
                count_per_kg,
                quality,
                no_of_boxes,
                net_qty_per_box,
                total_net_qty,
                no_of_boxes_left = no_of_boxes,
                total_net_qty_left = total_net_qty,
                packing_type
            } = item;

            values.push(
                `($${paramIndex++}, $${paramIndex++}, $${paramIndex++}, $${paramIndex++}, $${paramIndex++}, $${paramIndex++}, $${paramIndex++}, $${paramIndex++}, $${paramIndex++}, $${paramIndex++}, $${paramIndex++}, $${paramIndex++}, NOW())`
            );

            params.push(
                voucherId, item_code, product_pack_type, filling_weight_kg,
                count_per_kg, quality, no_of_boxes, no_of_boxes_left, net_qty_per_box, total_net_qty, total_net_qty_left, packing_type
            );
        });

        const sql = `
            INSERT INTO processing_plant.inventory_finished_product_voucher_items (
                voucher_id, item_code, product_pack_type, filling_weight_kg, 
                count_per_kg, quality, no_of_boxes, no_of_boxes_left, net_qty_per_box, total_net_qty, 
                total_net_qty_left, packing_type, created_at
            ) VALUES ${values.join(', ')}
            RETURNING id, item_code, product_pack_type, filling_weight_kg, 
                      count_per_kg, quality, no_of_boxes, no_of_boxes_left, net_qty_per_box, total_net_qty, total_net_qty_left, packing_type;
        `;

        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}
