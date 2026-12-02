import { logger } from '../logger.js';
import { pool } from './db_context.js';

// ==========================================
// GET POND WATER COLORS
// ==========================================

export const getPondWaterColorsFromDB = async () => {
    try {
        let sql = `
            SELECT
                id,
                name,
                description,
                is_active AS "isActive",
                created_at AS "createdAt",
                updated_at AS "updatedAt"
            FROM bo.pond_water_color
            WHERE is_active = true
            ORDER BY id;
        `;

        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// ==========================================
// GET SLUDGE COLORS
// ==========================================

export const getSludgeColorsFromDB = async () => {
    try {
        let sql = `
            SELECT
                id,
                name,
                description,
                is_active AS "isActive",
                created_at AS "createdAt",
                updated_at AS "updatedAt"
            FROM bo.sludge_color
            WHERE is_active = true
            ORDER BY id;
        `;

        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// ==========================================
// CREATE SLUDGE CHECK-TRAY OBSERVATION
// IMAGE URL IS STORED AS RECEIVED
// ==========================================

export const createSludgeChecktrayObservationToDB = async (
    farmId,
    pondId,
    sludgeColorId,
    imageUrl,
    comment,
    observedAt
) => {
    try {
        let sql = `
            INSERT INTO bo.sludge_checktray_observations
            (
                farm_id,
                pond_id,
                sludge_color_id,
                image_url,
                comment,
                observed_at
            )
            VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamp, CURRENT_TIMESTAMP))
            RETURNING
                id,
                farm_id AS "farmId",
                pond_id AS "pondId",
                sludge_color_id AS "sludgeColorId",
                image_url AS "imageUrl",
                comment,
                observed_at AS "observedAt",
                created_at AS "createdAt",
                updated_at AS "updatedAt";
        `;

        let values = [
            farmId,
            pondId,
            sludgeColorId,
            imageUrl,
            comment || '',
            observedAt || null
        ];

        let result = await pool.query(sql, values);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// ==========================================
// GET SLUDGE CHECK-TRAY OBSERVATIONS
// ==========================================

export const getSludgeChecktrayObservationsFromDB = async ({
    farmId,
    pondId,
    sludgeColorId,
    startDate,
    endDate,
    page = 1,
    limit = 20
}) => {
    try {
        let sql = `
            SELECT
                o.id,
                o.farm_id AS "farmId",
                o.pond_id AS "pondId",
                o.sludge_color_id AS "sludgeColorId",
                sc.name AS "sludgeColorName",
                o.image_url AS "imageUrl",
                o.comment,
                o.observed_at AS "observedAt",
                o.created_at AS "createdAt",
                o.updated_at AS "updatedAt"
            FROM bo.sludge_checktray_observations o
            LEFT JOIN bo.sludge_color sc
                ON sc.id = o.sludge_color_id
            WHERE
                ($1::varchar IS NULL OR o.farm_id = $1)
                AND ($2::varchar IS NULL OR o.pond_id = $2)
                AND ($3::bigint IS NULL OR o.sludge_color_id = $3)
                AND ($4::timestamp IS NULL OR o.observed_at >= $4)
                AND ($5::timestamp IS NULL OR o.observed_at <= $5)
            ORDER BY o.observed_at DESC
            LIMIT $6 OFFSET $7;
        `;

        let countSql = `
            SELECT COUNT(*)::integer AS count
            FROM bo.sludge_checktray_observations o
            WHERE
                ($1::varchar IS NULL OR o.farm_id = $1)
                AND ($2::varchar IS NULL OR o.pond_id = $2)
                AND ($3::bigint IS NULL OR o.sludge_color_id = $3)
                AND ($4::timestamp IS NULL OR o.observed_at >= $4)
                AND ($5::timestamp IS NULL OR o.observed_at <= $5);
        `;

        let values = [
            farmId || null,
            pondId || null,
            sludgeColorId || null,
            startDate || null,
            endDate || null,
            limit,
            (page - 1) * limit
        ];

        let countValues = values.slice(0, 5);

        let [dataResult, countResult] = await Promise.all([
            pool.query(sql, values),
            pool.query(countSql, countValues)
        ]);

        return {
            count: countResult.rows[0].count,
            page,
            limit,
            data: dataResult.rows
        };
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// ==========================================
// GET SLUDGE CHECK-TRAY OBSERVATION BY ID
// ==========================================

export const getSludgeChecktrayObservationByIdFromDB = async (id) => {
    try {
        let sql = `
            SELECT
                o.id,
                o.farm_id AS "farmId",
                o.pond_id AS "pondId",
                o.sludge_color_id AS "sludgeColorId",
                sc.name AS "sludgeColorName",
                o.image_url AS "imageUrl",
                o.comment,
                o.observed_at AS "observedAt",
                o.created_at AS "createdAt",
                o.updated_at AS "updatedAt"
            FROM bo.sludge_checktray_observations o
            LEFT JOIN bo.sludge_color sc
                ON sc.id = o.sludge_color_id
            WHERE o.id = $1;
        `;

        let result = await pool.query(sql, [id]);
        return result.rows.length > 0 ? result.rows[0] : null;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// ==========================================
// UPDATE SLUDGE CHECK-TRAY OBSERVATION
// IMAGE URL IS STORED AS RECEIVED
// ==========================================

export const updateSludgeChecktrayObservationToDB = async (
    id,
    farmId,
    pondId,
    sludgeColorId,
    imageUrl,
    comment,
    observedAt
) => {
    try {
        let sql = `
            UPDATE bo.sludge_checktray_observations
            SET
                farm_id = COALESCE($2, farm_id),
                pond_id = COALESCE($3, pond_id),
                sludge_color_id = COALESCE($4, sludge_color_id),
                image_url = COALESCE($5, image_url),
                comment = COALESCE($6, comment),
                observed_at = COALESCE($7::timestamp, observed_at),
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $1
            RETURNING
                id,
                farm_id AS "farmId",
                pond_id AS "pondId",
                sludge_color_id AS "sludgeColorId",
                image_url AS "imageUrl",
                comment,
                observed_at AS "observedAt",
                created_at AS "createdAt",
                updated_at AS "updatedAt";
        `;

        let values = [
            id,
            farmId ?? null,
            pondId ?? null,
            sludgeColorId ?? null,
            imageUrl ?? null,
            comment ?? null,
            observedAt ?? null
        ];

        let result = await pool.query(sql, values);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// ==========================================
// DELETE SLUDGE CHECK-TRAY OBSERVATION
// ==========================================

export const deleteSludgeChecktrayObservationFromDB = async (id) => {
    try {
        let sql = `
            DELETE FROM bo.sludge_checktray_observations
            WHERE id = $1
            RETURNING id;
        `;

        let result = await pool.query(sql, [id]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
