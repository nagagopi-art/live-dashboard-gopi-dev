import { pool } from '../../db_context.js';
import { logger } from '../../../logger.js';

// Function to get stocking by crop ID
export const getStockingByCropIdFromDB = async (cropId) => {
    try {
        const query = `
            SELECT
                id,
                crop_id AS "cropId",
                name,
                stocking_date AS "stockingDate",
                total_transferred_count AS "totalTransferredCount",
                total_transferred_weight AS "totalTransferredWeight",
                average_abw AS "averageAbw",
                units,
                is_direct_stocking AS "isDirectStocking",
                hectares,
                shifted_from_pond_id AS "shiftedFromPondId",
                shifted_from_crop_id AS "shiftedFromCropId",
                created_at AS "createdAt",
                updated_at AS "updatedAt"
            FROM crop.stocking
            WHERE crop_id = $1
            ORDER BY stocking_date DESC;
        `;

        const result = await pool.query(query, [cropId]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Function to create a new stocking entry in the database
export const createStockingInDB = async (data) => {
    try {
        const {
            id,
            cropId,
            name,
            stockingDate,
            totalTransferredCount,
            totalTransferredWeight,
            averageAbw,
            units,
            isDirectStocking,
            hectares,
            shiftedFromPondId,
            shiftedFromCropId
        } = data;

        const query = `
            INSERT INTO crop.stocking (
                id,
                crop_id,
                name,
                stocking_date,
                total_transferred_count,
                total_transferred_weight,
                average_abw,
                units,
                is_direct_stocking,
                hectares,
                shifted_from_pond_id,
                shifted_from_crop_id,
                created_at,
                updated_at
            ) VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW(), NOW()
            )
            RETURNING *;
        `;

        const values = [
            id,
            cropId,
            name,
            stockingDate,
            totalTransferredCount,
            totalTransferredWeight,
            averageAbw,
            units,
            isDirectStocking,
            hectares,
            shiftedFromPondId,
            shiftedFromCropId
        ];

        const result = await pool.query(query, values);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Function to update stocking entry in the database
export const updateStockingInDB = async (id, updateFields) => {
    try {
        const fieldMapping = {
            name: 'name',
            stockingDate: 'stocking_date',
            totalTransferredCount: 'total_transferred_count',
            totalTransferredWeight: 'total_transferred_weight',
            averageAbw: 'average_abw',
            units: 'units',
            isDirectStocking: 'is_direct_stocking',
            hectares: 'hectares',
            shiftedFromPondId: 'shifted_from_pond_id',
            shiftedFromCropId: 'shifted_from_crop_id'
        };

        const setClauses = [];
        const values = [id]; // $1 is always the ID
        let paramCount = 2;

        for (const [frontendField, dbField] of Object.entries(fieldMapping)) {
            if (updateFields.hasOwnProperty(frontendField)) {
                setClauses.push(`${dbField} = $${paramCount}`);
                values.push(updateFields[frontendField]);
                paramCount++;
            }
        }

        setClauses.push('updated_at = NOW()');

        if (setClauses.length === 1) {
            throw new Error('No valid fields provided for update');
        }

        const query = `
            UPDATE crop.stocking
            SET ${setClauses.join(', ')}
            WHERE id = $1
            RETURNING *;
        `;

        const result = await pool.query(query, values);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Function to delete stocking entry from the database
export const deleteStockingFromDB = async (id) => {
    try {
        const query = `
            DELETE FROM crop.stocking
            WHERE id = $1
            RETURNING *;
        `;

        const result = await pool.query(query, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
