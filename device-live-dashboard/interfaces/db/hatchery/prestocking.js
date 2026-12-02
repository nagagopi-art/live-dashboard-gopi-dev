import { pool } from '../db_context.js';
import { logger } from '../../logger.js';

// Function to create a new prestocking entry in the database
export const createPrestockingInDB = async (
    date, pondId, pondName, farmId, noOfPcsPerHappa, countAfter, survivalRate, cycleId, epoch
) => {
    try {
        let dtFromEpoc = new Date(0);
        dtFromEpoc.setSeconds(epoch);
        let epochDate = dtFromEpoc.toISOString();

        const query = `
            INSERT INTO hatchery.prestocking (
                date, pond_id, pond_name, farm_id, no_of_pcs_per_happa, count_after, 
                survival_rate, cycle_id, epoch, created_at, updated_at
            ) VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), NOW()
            )
            RETURNING *;
        `;

        const values = [
            date, pondId, pondName, farmId, noOfPcsPerHappa,
            countAfter, survivalRate, cycleId, epoch
        ];

        const result = await pool.query(query, values);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Function to get all prestocking entries from the database
export const getAllPrestockingFromDB = async (farmId, pondId) => {
    try {
        let predicate = '';
        let values = [];
        let paramCount = 1;

        if (farmId) {
            predicate += `farm_id = $${paramCount}`;
            values.push(farmId);
            paramCount++;
            if (pondId) {
                predicate += ' AND ';
            }
        }
        if (pondId) {
            predicate += `pond_id = $${paramCount}`;
            values.push(pondId);
            paramCount++;
        }

        const query = `
            SELECT 
                id, 
                TO_CHAR(date, 'YYYY-MM-DD') AS date,
                pond_id AS "pondId", 
                pond_name AS "pondName", 
                farm_id AS "farmId", 
                no_of_pcs_per_happa AS "noOfPcsPerHappa", 
                count_after AS "countAfter", 
                survival_rate AS "survivalRate", 
                cycle_id AS "cycleId", 
                epoch, 
                created_at AS "createdAt", 
                updated_at AS "updatedAt"
            FROM hatchery.prestocking
            ${predicate ? `WHERE ${predicate}` : ''}
            ORDER BY date DESC, created_at DESC;
        `;

        const result = await pool.query(query, values);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Function to get prestocking entry by ID
export const getPrestockingByIdFromDB = async (id) => {
    try {
        const query = `
            SELECT 
                id, 
                TO_CHAR(date, 'YYYY-MM-DD') AS date,
                pond_id AS "pondId", 
                pond_name AS "pondName", 
                farm_id AS "farmId", 
                no_of_pcs_per_happa AS "noOfPcsPerHappa", 
                count_after AS "countAfter", 
                survival_rate AS "survivalRate", 
                cycle_id AS "cycleId", 
                epoch, 
                created_at AS "createdAt", 
                updated_at AS "updatedAt"
            FROM hatchery.prestocking
            WHERE id = $1;
        `;

        const result = await pool.query(query, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Function to update prestocking entry in the database
export const updatePrestockingInDB = async (id, updateFields) => {
    try {
        // Map frontend field names to database column names
        const fieldMapping = {
            date: 'date',
            pondId: 'pond_id',
            pondName: 'pond_name',
            farmId: 'farm_id',
            noOfPcsPerHappa: 'no_of_pcs_per_happa',
            countAfter: 'count_after',
            survivalRate: 'survival_rate',
            cycleId: 'cycle_id',
            epoch: 'epoch'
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
            UPDATE hatchery.prestocking 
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

// Function to delete prestocking entry from the database
export const deletePrestockingFromDB = async (id) => {
    try {
        const query = `
            DELETE FROM hatchery.prestocking 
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