import { logger } from "../../logger.js";
import { pool } from "../db_context.js";

export async function getProductPackingMasterFromDB(filters = {}) {
    try {
        const { packing_type, grade, quality, pack_size } = filters;
        const conditions = [];
        const params = [];
        let paramIndex = 1;

        if (packing_type) {
            conditions.push(`LOWER(packing_type) = LOWER($${paramIndex++})`);
            params.push(packing_type);
        }

        if (grade) {
            conditions.push(`grade = $${paramIndex++}`);    
            params.push(grade);
        }

        if (quality) {
            conditions.push(`LOWER(quality) = LOWER($${paramIndex++})`);
            params.push(quality);
        }

        if (pack_size) {
            conditions.push(`pack_size = $${paramIndex++}`);
            params.push(pack_size);
        }

        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

        const sql = `
            SELECT 
                id,
                item_number,
                quality,
                packing_type,
                grade,
                product_name,
                pack_size,
                created_at,
                updated_at
            FROM processing_plant.product_packing_master
            ${whereClause}
            ORDER BY created_at DESC;
        `;

        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}
