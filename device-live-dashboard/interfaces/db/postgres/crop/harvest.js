import { pool } from '../../db_context.js';
import { logger } from '../../../logger.js';

export const getHarvestByCropIdFromDB = async (cropId) => {
    try {
        const query = `
            SELECT
                id,
                crop_id AS "cropId",
                name,
                harvested_type AS "harvestedType",
                harvested_weight AS "harvestedWeight",
                harvested_shrimp AS "harvestedShrimp",
                abw,
                fcr,
                survival_rate AS "survivalRate",
                tcf,
                date,
                created_date_time AS "createdDateTime",
                attached_vehicle AS "attachedVehicle",
                gps_location AS "gpsLocation",
                image_id AS "imageId",
                image_url AS "imageUrl",
                remarks,
                size_variation AS "sizeVariation",
                created_at AS "createdAt",
                updated_at AS "updatedAt"
            FROM crop.harvest
            WHERE crop_id = $1
            ORDER BY created_date_time DESC NULLS LAST, created_at DESC NULLS LAST;
        `;

        const result = await pool.query(query, [cropId]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const createHarvestInDB = async (data) => {
    try {
        const {
            id,
            cropId,
            name,
            harvestedType,
            harvestedWeight,
            harvestedShrimp,
            abw,
            fcr,
            survivalRate,
            tcf,
            date,
            createdDateTime,
            attachedVehicle,
            gpsLocation,
            imageId,
            imageUrl,
            remarks,
            sizeVariation
        } = data;

        const query = `
            INSERT INTO crop.harvest (
                id,
                crop_id,
                name,
                harvested_type,
                harvested_weight,
                harvested_shrimp,
                abw,
                fcr,
                survival_rate,
                tcf,
                date,
                created_date_time,
                attached_vehicle,
                gps_location,
                image_id,
                image_url,
                remarks,
                size_variation,
                created_at,
                updated_at
            ) VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, NOW(), NOW()
            )
            RETURNING *;
        `;

        const values = [
            id,
            cropId,
            name,
            harvestedType,
            harvestedWeight,
            harvestedShrimp,
            abw,
            fcr,
            survivalRate,
            tcf,
            date,
            createdDateTime,
            attachedVehicle,
            gpsLocation,
            imageId,
            imageUrl,
            remarks,
            sizeVariation ? JSON.stringify(sizeVariation) : null
        ];

        const result = await pool.query(query, values);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateHarvestInDB = async (id, updateFields) => {
    try {
        const fieldMapping = {
            name: 'name',
            harvestedType: 'harvested_type',
            harvestedWeight: 'harvested_weight',
            harvestedShrimp: 'harvested_shrimp',
            abw: 'abw',
            fcr: 'fcr',
            survivalRate: 'survival_rate',
            tcf: 'tcf',
            date: 'date',
            createdDateTime: 'created_date_time',
            attachedVehicle: 'attached_vehicle',
            gpsLocation: 'gps_location',
            imageId: 'image_id',
            imageUrl: 'image_url',
            remarks: 'remarks',
            sizeVariation: 'size_variation'
        };

        const setClauses = [];
        const values = [id]; // $1 is always the ID
        let paramCount = 2;

        for (const [frontendField, dbField] of Object.entries(fieldMapping)) {
            if (updateFields.hasOwnProperty(frontendField)) {
                setClauses.push(`${dbField} = $${paramCount}`);
                const val = frontendField === 'sizeVariation' && updateFields[frontendField] != null
                    ? JSON.stringify(updateFields[frontendField])
                    : updateFields[frontendField];
                values.push(val);
                paramCount++;
            }
        }

        setClauses.push('updated_at = NOW()');

        if (setClauses.length === 1) {
            throw new Error('No valid fields provided for update');
        }

        const query = `
            UPDATE crop.harvest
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

export const deleteHarvestInDB = async (id) => {
    try {
        const query = `
            DELETE FROM crop.harvest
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
