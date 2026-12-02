import { pool } from "../db_context.js";
import { logger } from "../../logger.js";

// Insert voucher header and return row with store names
export async function createShawarmaIssueVoucherToDB(voucherData) {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");

        const toNumberOrNull = (v) => {
            if (v === undefined || v === null || v === '') return null;
            const n = Number(v);
            return Number.isNaN(n) ? null : n;
        };

        const {
            voucher_no,
            issue_date,
            package_type,
            production_type,
            serial_no,
            from_store_id = null,
            to_store_id = null,
            run_no,
            customer_name,
            destination,
            mobile_no,
            gross_weight,
            net_weight,
            total_cartons,
            total_kgs,
            total_qty_in_words,
            plate_no,
            departure_time,
            driver_name,
            driver_emp_id,
            driver_mobile,
            driver_signature,
            store_supervisor,
            supervisor_signature,
            prepared_by,
            store_keeper,
            approved_by,
            receiver_name,
            receiver_signature,
            received_datetime,
            remarks
        } = voucherData;

        const insertVoucherSql = `
            WITH inserted AS (
                INSERT INTO processing_plant.shawarma_cold_store_issue_voucher (
                    voucher_no, issue_date, package_type, production_type, serial_no,
                    from_store_id, to_store_id, run_no, customer_name, destination, mobile_no,
                    gross_weight, net_weight, total_cartons, total_kgs, total_qty_in_words,
                    plate_no, departure_time, driver_name, driver_emp_id, driver_mobile,
                    driver_signature, store_supervisor, supervisor_signature, prepared_by,
                    store_keeper, approved_by, receiver_name, receiver_signature,
                    received_datetime, remarks, created_at, updated_at
                ) VALUES (
                    $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,
                    $12,$13,$14,$15,$16,
                    $17,$18,$19,$20,$21,
                    $22,$23,$24,$25,
                    $26,$27,$28,$29,
                    $30,$31,NOW(),NOW()
                )
                RETURNING *
            )
            SELECT 
                i.*,
                s_from.store_name AS from_store_name,
                s_to.store_name AS to_store_name
            FROM inserted i
            LEFT JOIN processing_plant.store s_from ON i.from_store_id = s_from.id
            LEFT JOIN processing_plant.store s_to ON i.to_store_id = s_to.id;
        `;

        const params = [
            voucher_no, issue_date, package_type, production_type, serial_no,
            from_store_id, to_store_id, run_no, customer_name, destination, mobile_no,
            toNumberOrNull(gross_weight), toNumberOrNull(net_weight), toNumberOrNull(total_cartons), toNumberOrNull(total_kgs), total_qty_in_words,
            plate_no, departure_time, driver_name, driver_emp_id, driver_mobile,
            driver_signature, store_supervisor, supervisor_signature, prepared_by,
            store_keeper, approved_by, receiver_name, receiver_signature,
            received_datetime, remarks
        ];

        const voucherResult = await client.query(insertVoucherSql, params);
        const voucher = voucherResult.rows[0];

        await client.query("COMMIT");
        return voucher;
    } catch (error) {
        await client.query("ROLLBACK");
        logger.error("[DB] createShawarmaIssueVoucherToDB error", error);
        throw error;
    } finally {
        client.release();
    }
}

export async function createShawarmaIssueVoucherItemsToDB(voucherId, items) {
    if (!items || items.length === 0) {
        return [];
    }
    const client = await pool.connect();
    try {
        await client.query("BEGIN");

        const toNumberOrNull = (v) => {
            if (v === undefined || v === null || v === '') return null;
            const n = Number(v);
            return Number.isNaN(n) ? null : n;
        };

        const values = [];
        const params = [];
        let idx = 1;

        items.forEach((item) => {
            const {
                s_no,
                item_code,
                product_name,
                lot_no,
                fpv_no,
                filling_weight,
                count_per_kg,
                quality,
                no_of_boxes,
                net_qty_per_box,
                total_net_qty,
                harvest_planning_id
            } = item;

            values.push(
                `($${idx++},$${idx++},$${idx++},$${idx++},$${idx++},$${idx++},$${idx++},$${idx++},$${idx++},$${idx++},$${idx++},$${idx++},$${idx++},NOW())`
            );

            params.push(
                voucherId,
                s_no || null,
                item_code || null,
                product_name || null,
                lot_no || null,
                fpv_no || null,
                toNumberOrNull(filling_weight),
                count_per_kg || null,
                quality || null,
                toNumberOrNull(no_of_boxes),
                toNumberOrNull(net_qty_per_box),
                toNumberOrNull(total_net_qty),
                toNumberOrNull(harvest_planning_id)
            );
        });

        const sql = `
            INSERT INTO processing_plant.shawarma_cold_store_issue_voucher_items (
                voucher_id, s_no, item_code, product_name, lot_no, fpv_no,
                filling_weight, count_per_kg, quality, no_of_boxes, net_qty_per_box,
                total_net_qty, harvest_planning_id, created_at
            ) VALUES ${values.join(", ")}
            RETURNING id, voucher_id, s_no, item_code, product_name, lot_no, fpv_no,
                      filling_weight, count_per_kg, quality, no_of_boxes, net_qty_per_box,
                      total_net_qty, harvest_planning_id, created_at;
        `;

        const result = await client.query(sql, params);
        await client.query("COMMIT");
        return result.rows;
    } catch (error) {
        await client.query("ROLLBACK");
        logger.error("[DB] createShawarmaIssueVoucherItemsToDB error", error);
        throw error;
    } finally {
        client.release();
    }
}

export async function getShawarmaIssueVouchersFromDB(filters = {}) {
    try {
        const { package_type, from_store_id, to_store_id, id } = filters;
        const conditions = [];
        const params = [];
        let idx = 1;

        if (id) {
            conditions.push(`v.id = $${idx++}`);
            params.push(id);
        }

        if (package_type) {
            conditions.push(`v.package_type = $${idx++}`);
            params.push(package_type);
        }

        if (from_store_id) {
            conditions.push(`v.from_store_id = $${idx++}`);
            params.push(from_store_id);
        }

        if (to_store_id) {
            conditions.push(`v.to_store_id = $${idx++}`);
            params.push(to_store_id);
        }

        const whereClause = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

        const sql = `
            SELECT 
                v.*,
                s_from.store_name AS from_store_name,
                s_to.store_name AS to_store_name,
                COALESCE(
                    (
                        SELECT json_agg(item_row ORDER BY item_row.s_no NULLS FIRST)
                        FROM (
                            SELECT 
                                i.id,
                                i.voucher_id,
                                i.s_no,
                                i.item_code,
                                i.product_name,
                                i.lot_no,
                                i.fpv_no,
                                i.filling_weight,
                                i.count_per_kg,
                                i.no_of_boxes,
                                i.net_qty_per_box,
                                i.total_net_qty,
                                i.created_at
                            FROM processing_plant.shawarma_cold_store_issue_voucher_items i
                            WHERE i.voucher_id = v.id
                        ) AS item_row
                    ),
                    '[]'::json
                ) AS items
            FROM processing_plant.shawarma_cold_store_issue_voucher v
            LEFT JOIN processing_plant.store s_from ON v.from_store_id = s_from.id
            LEFT JOIN processing_plant.store s_to ON v.to_store_id = s_to.id
            ${whereClause}
            ORDER BY v.created_at DESC;
        `;

        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error("[DB] getShawarmaIssueVouchersFromDB error", error);
        throw error;
    }
}

export async function getShawarmaIssueVoucherByNumberFromDB(voucherNo) {
    try {
        const sql = `
            SELECT 
                v.*,
                s_from.store_name AS from_store_name,
                s_to.store_name AS to_store_name,
                COALESCE(
                    (
                        SELECT json_agg(item_row ORDER BY item_row.s_no NULLS FIRST)
                        FROM (
                            SELECT 
                                i.id,
                                i.voucher_id,
                                i.s_no,
                                i.item_code,
                                i.product_name,
                                i.lot_no,
                                i.fpv_no,
                                i.filling_weight,
                                i.count_per_kg,
                                i.quality,
                                i.no_of_boxes,
                                i.net_qty_per_box,
                                i.total_net_qty,
                                i.harvest_planning_id,
                                i.created_at
                            FROM processing_plant.shawarma_cold_store_issue_voucher_items i
                            WHERE i.voucher_id = v.id
                        ) AS item_row
                    ),
                    '[]'::json
                ) AS items
            FROM processing_plant.shawarma_cold_store_issue_voucher v
            LEFT JOIN processing_plant.store s_from ON v.from_store_id = s_from.id
            LEFT JOIN processing_plant.store s_to ON v.to_store_id = s_to.id
            WHERE v.voucher_no = $1
            ORDER BY v.created_at DESC
            LIMIT 1;
        `;

        const result = await pool.query(sql, [voucherNo]);
        return result.rows[0] || null;
    } catch (error) {
        logger.error("[DB] getShawarmaIssueVoucherByNumberFromDB error", error);
        throw error;
    }
}

export async function getShawarmaIssueVoucherHistoryFromDB(packing_type) {
    try {
        const sql = `
            SELECT
                v.voucher_no,
                v.package_type AS packing_type,
                v.customer_name,
                v.serial_no,
                v.created_at,
                STRING_AGG(DISTINCT hp.lot_id, ', ') AS lot_id
            FROM processing_plant.shawarma_cold_store_issue_voucher v
            LEFT JOIN processing_plant.shawarma_cold_store_issue_voucher_items i ON v.id = i.voucher_id
            LEFT JOIN processing_plant.harvest_planning hp ON i.harvest_planning_id = hp.id
            WHERE v.package_type = $1
            GROUP BY v.id, v.voucher_no, v.package_type, v.customer_name, v.serial_no, v.created_at
            ORDER BY v.created_at DESC;
        `;

        const result = await pool.query(sql, [packing_type]);
        return result.rows;
    } catch (error) {
        logger.error("[DB] getShawarmaIssueVoucherHistoryFromDB error", error);
        throw error;
    }
}

// Joined query: voucher header + items with optional filters
export async function getShawarmaIssueVoucherItemsJoined(filters = {}) {
    try {
        const {
            to_store_id,
            harvest_planning_id, // mapped to run_no in voucher
            count_per_kg
        } = filters;

        if (!to_store_id) {
            throw new Error("to_store_id is required");
        }

        const conditions = ["v.to_store_id = $1"];
        const params = [to_store_id];
        let idx = 2;

        if (harvest_planning_id) {
            conditions.push(`i.harvest_planning_id = $${idx++}`);
            params.push(harvest_planning_id);
        }

        if (count_per_kg) {
            conditions.push(`i.count_per_kg = $${idx++}`);
            params.push(count_per_kg);
        }

        const whereClause = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

        const sql = `
            SELECT
                i.item_code,
                i.product_name,
                i.lot_no,
                i.fpv_no,
                i.filling_weight,
                i.count_per_kg,
                i.no_of_boxes,
                i.net_qty_per_box,
                i.total_net_qty,
                i.created_at,
                i.quality,
                i.harvest_planning_id
            FROM processing_plant.shawarma_cold_store_issue_voucher_items i
            JOIN processing_plant.shawarma_cold_store_issue_voucher v
              ON i.voucher_id = v.id
            ${whereClause}
            ORDER BY i.created_at DESC;
        `;

        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error("[DB] getShawarmaIssueVoucherItemsJoined error", error);
        throw error;
    }
}
