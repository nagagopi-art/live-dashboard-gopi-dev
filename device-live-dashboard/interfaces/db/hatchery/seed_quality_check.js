import { pool } from '../db_context.js';
import { logger } from '../../logger.js';

// Function to create a new seed quality check entry in the database
export const createSeedQualityCheckInDB = async (
    date, tankId, tankName, tankTransferId, batchId, batchName, farmId, plStage, totalPlCount,
    avgBodyLength, avgBodyWeight, standardDeviation, coefficientVariation,
    imgUrl, jsonUrl
) => {
    try {
        const query = `
            INSERT INTO hatchery.seed_quality_check (
                date, tank_id, tank_name, tank_transfer_id, batch_id, batch_name, farm_id, pl_stage,
                total_pl_count, avg_body_length, avg_body_weight, standard_deviation,
                coefficient_variation, img_url, json_url
            ) VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15
            )
            RETURNING 
                id, 
                TO_CHAR(date, 'YYYY-MM-DD') AS date, 
                tank_id AS "tankId",
                tank_name AS "tankName",
                tank_transfer_id AS "tankTransferId", 
                batch_id AS "batchId", 
                batch_name AS "batchName",
                farm_id AS "farmId",
                pl_stage AS "plStage", 
                total_pl_count AS "totalPlCount", 
                avg_body_length AS "avgBodyLength",
                avg_body_weight AS "avgBodyWeight",
                standard_deviation AS "standardDeviation",
                coefficient_variation AS "coefficientVariation",
                img_url AS "imgUrl",
                json_url AS "jsonUrl",
                cold_challenge AS "coldChallenge",
                pcr,
                salinity_stress AS "salinityStress",
                salinity_stress_percentage AS "salinityStressPercentage",
                remarks,
                verified_by AS "verifiedBy",
                is_tested AS "isTested",
                created_at AS "createdAt", 
                updated_at AS "updatedAt"
            ;
        `;

        const values = [
            date, tankId, tankName, tankTransferId, batchId, batchName, farmId, plStage,
            totalPlCount, avgBodyLength, avgBodyWeight, standardDeviation,
            coefficientVariation, imgUrl, jsonUrl
        ];

        const result = await pool.query(query, values);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Function to get all seed quality check entries from the database
export const getAllSeedQualityCheckFromDB = async (farmId, isTested, startDate, endDate) => {
    try {
        let predicate = '';
        let values = [];
        let paramCount = 1;

        if (farmId) {
            predicate += `farm_id = $${paramCount}`;
            values.push(farmId);
            paramCount++;
        }
        if (isTested) {
            predicate += ` AND is_tested = $${paramCount}`;
            values.push(isTested);
            paramCount++;
        }
        if (startDate) {
            predicate += ` AND date >= $${paramCount}`;
            values.push(startDate);
            paramCount++;
        }
        if (endDate) {
            predicate += ` AND date <= $${paramCount}`;
            values.push(endDate);
            paramCount++;
        }

        const query = `
            SELECT 
                id, 
                TO_CHAR(date, 'YYYY-MM-DD') AS date, 
                tank_id AS "tankId", 
                tank_name AS "tankName",
                tank_transfer_id AS "tankTransferId", 
                batch_id AS "batchId", 
                batch_name AS "batchName", 
                farm_id AS "farmId",
                pl_stage AS "plStage", 
                total_pl_count AS "totalPlCount", 
                avg_body_length AS "avgBodyLength", 
                avg_body_weight AS "avgBodyWeight", 
                standard_deviation AS "standardDeviation", 
                coefficient_variation AS "coefficientVariation", 
                img_url AS "imgUrl", 
                json_url AS "jsonUrl", 
                cold_challenge AS "coldChallenge", 
                pcr, 
                salinity_stress AS "salinityStress", 
                salinity_stress_percentage AS "salinityStressPercentage",
                remarks, 
                verified_by AS "verifiedBy", 
                is_tested AS "isTested", 
                created_at AS "createdAt", 
                updated_at AS "updatedAt"
            FROM hatchery.seed_quality_check
            ${predicate ? `WHERE ${predicate}` : ''}
            ORDER BY date DESC;
        `;

        const result = await pool.query(query, values);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Function to get seed quality check entry by ID
export const getSeedQualityCheckByIdFromDB = async (id) => {
    try {
        const query = `
            SELECT 
                id, 
                TO_CHAR(date, 'YYYY-MM-DD') AS date,
                tank_id AS "tankId", 
                tank_name AS "tankName",
                tank_transfer_id AS "tankTransferId", 
                batch_id AS "batchId", 
                batch_name AS "batchName", 
                farm_id AS "farmId",
                pl_stage AS "plStage", 
                total_pl_count AS "totalPlCount", 
                avg_body_length AS "avgBodyLength", 
                avg_body_weight AS "avgBodyWeight", 
                standard_deviation AS "standardDeviation", 
                coefficient_variation AS "coefficientVariation", 
                img_url AS "imgUrl", 
                json_url AS "jsonUrl", 
                cold_challenge AS "coldChallenge", 
                pcr, 
                salinity_stress AS "salinityStress", 
                salinity_stress_percentage AS "salinityStressPercentage",
                remarks, 
                verified_by AS "verifiedBy", 
                is_tested AS "isTested", 
                created_at AS "createdAt", 
                updated_at AS "updatedAt"
            FROM hatchery.seed_quality_check
            WHERE id = $1;
        `;

        const result = await pool.query(query, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Function to update seed quality check entry in the database
export const updateSeedQualityCheckInDB = async (id, updateFields) => {
    try {
        // Map frontend field names to database column names
        const fieldMapping = {
            date: 'date',
            tankId: 'tank_id',
            tankName: 'tank_name',
            tankTransferId: 'tank_transfer_id',
            batchId: 'batch_id',
            batchName: 'batch_name',
            farmId: 'farm_id',
            plStage: 'pl_stage',
            totalPlCount: 'total_pl_count',
            avgBodyLength: 'avg_body_length',
            avgBodyWeight: 'avg_body_weight',
            standardDeviation: 'standard_deviation',
            coefficientVariation: 'coefficient_variation',
            imgUrl: 'img_url',
            jsonUrl: 'json_url',
            coldChallenge: 'cold_challenge',
            pcr: 'pcr',
            salinityStress: 'salinity_stress',
            salinityStressPercentage: 'salinity_stress_percentage',
            remarks: 'remarks',
            verifiedBy: 'verified_by',
            isTested: 'is_tested'
        };

        // Build dynamic SET clause and values array
        const setClauses = [];
        const values = [id]; // First parameter is always the ID
        let paramCount = 2; // Start from $2 since $1 is the ID

        for (const [frontendField, dbField] of Object.entries(fieldMapping)) {
            if (updateFields.hasOwnProperty(frontendField)) {
                setClauses.push(`${dbField} = $${paramCount}`);
                values.push(updateFields[frontendField]);
                paramCount++;
            }
        }

        // Always update the updated_at timestamp
        setClauses.push('updated_at = NOW()');

        if (setClauses.length === 1) { // Only updated_at was added
            throw new Error('No valid fields provided for update');
        }

        const query = `
            UPDATE hatchery.seed_quality_check 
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

// Function to delete seed quality check entry from the database
export const deleteSeedQualityCheckFromDB = async (id) => {
    try {
        const query = `
            DELETE FROM hatchery.seed_quality_check 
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
