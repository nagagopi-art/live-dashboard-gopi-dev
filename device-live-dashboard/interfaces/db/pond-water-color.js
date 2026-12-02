import { logger } from '../logger.js';
import { pool } from './db_context.js';

// ==========================================
// CREATE POND WATER COLOR OBSERVATION
// ==========================================

export const createPondWaterColorObservationToDB = async (
    farmId,
    pondId,
    pondWaterColorId,
    imageUrl,
    comment,
    observedAt
) => {
    try {
        let sql = `
            INSERT INTO bo.pond_water_color_observations
            (
                farm_id,
                pond_id,
                pond_water_color_id,
                image_url,
                comment,
                observed_at
            )
            VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamp, CURRENT_TIMESTAMP))
            RETURNING
                id,
                farm_id AS "farmId",
                pond_id AS "pondId",
                pond_water_color_id AS "pondWaterColorId",
                image_url AS "imageUrl",
                comment,
                observed_at AS "observedAt",
                created_at AS "createdAt",
                updated_at AS "updatedAt";
        `;

        let values = [
            farmId,
            pondId,
            pondWaterColorId,
            imageUrl || null,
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
// GET POND WATER COLOR OBSERVATIONS
// ==========================================

export const getPondWaterColorObservationsFromDB = async ({
    farmId,
    pondId,
    pondWaterColorId,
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
                o.pond_water_color_id AS "pondWaterColorId",
                pwc.name AS "pondWaterColorName",
                o.image_url AS "imageUrl",
                o.comment,
                o.observed_at AS "observedAt",
                o.created_at AS "createdAt",
                o.updated_at AS "updatedAt"
            FROM bo.pond_water_color_observations o
            LEFT JOIN bo.pond_water_color pwc
                ON pwc.id = o.pond_water_color_id
            WHERE
                ($1::varchar IS NULL OR o.farm_id = $1)
                AND ($2::varchar IS NULL OR o.pond_id = $2)
                AND ($3::bigint IS NULL OR o.pond_water_color_id = $3)
                AND ($4::timestamp IS NULL OR o.observed_at >= $4)
                AND ($5::timestamp IS NULL OR o.observed_at <= $5)
            ORDER BY o.observed_at DESC
            LIMIT $6 OFFSET $7;
        `;

        let countSql = `
            SELECT COUNT(*)::integer AS count
            FROM bo.pond_water_color_observations o
            WHERE
                ($1::varchar IS NULL OR o.farm_id = $1)
                AND ($2::varchar IS NULL OR o.pond_id = $2)
                AND ($3::bigint IS NULL OR o.pond_water_color_id = $3)
                AND ($4::timestamp IS NULL OR o.observed_at >= $4)
                AND ($5::timestamp IS NULL OR o.observed_at <= $5);
        `;

        let values = [
            farmId || null,
            pondId || null,
            pondWaterColorId || null,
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
// GET POND WATER COLOR OBSERVATION BY ID
// ==========================================

export const getPondWaterColorObservationByIdFromDB = async (id) => {
    try {
        let sql = `
            SELECT
                o.id,
                o.farm_id AS "farmId",
                o.pond_id AS "pondId",
                o.pond_water_color_id AS "pondWaterColorId",
                pwc.name AS "pondWaterColorName",
                o.image_url AS "imageUrl",
                o.comment,
                o.observed_at AS "observedAt",
                o.created_at AS "createdAt",
                o.updated_at AS "updatedAt"
            FROM bo.pond_water_color_observations o
            LEFT JOIN bo.pond_water_color pwc
                ON pwc.id = o.pond_water_color_id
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
// UPDATE POND WATER COLOR OBSERVATION
// ==========================================

export const updatePondWaterColorObservationToDB = async (
    id,
    farmId,
    pondId,
    pondWaterColorId,
    imageUrl,
    comment,
    observedAt
) => {
    try {
        let sql = `
            UPDATE bo.pond_water_color_observations
            SET
                farm_id = COALESCE($2, farm_id),
                pond_id = COALESCE($3, pond_id),
                pond_water_color_id = COALESCE($4, pond_water_color_id),
                image_url = COALESCE($5, image_url),
                comment = COALESCE($6, comment),
                observed_at = COALESCE($7::timestamp, observed_at),
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $1
            RETURNING
                id,
                farm_id AS "farmId",
                pond_id AS "pondId",
                pond_water_color_id AS "pondWaterColorId",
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
            pondWaterColorId ?? null,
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
// DELETE POND WATER COLOR OBSERVATION
// ==========================================

export const deletePondWaterColorObservationFromDB = async (id) => {
    try {
        let sql = `
            DELETE FROM bo.pond_water_color_observations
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
