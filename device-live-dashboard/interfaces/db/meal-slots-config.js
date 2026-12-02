import { pool } from './db_context.js';
import { logger } from '../logger.js';

export const createMealSlotsConfigInDB = async (config) => {
    try {
        const { farmName, farmId, sectorName, sectorId, mealSlots } = config;
        
        const query = `
            INSERT INTO bo.meal_slots_config 
                (farm_name, farm_id, sector_name, sector_id, meal_slots)
            VALUES ($1, $2, $3, $4, $5)
            RETURNING *
        `;
        
        const result = await pool.query(query, [farmName, farmId, sectorName, sectorId, mealSlots]);
        return result.rows[0];
    } catch (error) {
        logger.error('Error creating meal slots config:', error);
        throw error;
    }
};

export const getMealSlotsConfigFromDB = async (filters = {}) => {
    try {
        const { farmId, sectorId, farmName, sectorName } = filters;
        const queryParams = [];
        const whereClauses = [];
        let paramIndex = 1;

        if (farmId) {
            whereClauses.push(`farm_id = $${paramIndex++}`);
            queryParams.push(farmId);
        }

        if (sectorId) {
            whereClauses.push(`sector_id = $${paramIndex++}`);
            queryParams.push(sectorId);
        }

        if (farmName) {
            whereClauses.push(`farm_name = $${paramIndex++}`);
            queryParams.push(farmName);
        }

        if (sectorName) {
            whereClauses.push(`sector_name = $${paramIndex++}`);
            queryParams.push(sectorName);
        }

        let query = `
            SELECT 
                id,
                farm_name,
                farm_id,
                sector_name,
                sector_id,
                meal_slots,
                created_at as "createdAt",
                updated_at as "updatedAt"
            FROM bo.meal_slots_config
        `;

        if (whereClauses.length > 0) {
            query += ` WHERE ${whereClauses.join(' AND ')}`;
        }

        query += ' ORDER BY farm_name, sector_name';

        const result = await pool.query(query, queryParams);
        return result.rows;
    } catch (error) {
        logger.error('Error getting meal slots config:', error);
        throw error;
    }
};

export const getMealSlotsConfigByIdFromDB = async (id) => {
    try {
        const query = `
            SELECT 
                id,
                farm_name,
                farm_id,
                sector_name,
                sector_id,
                meal_slots,
                created_at as "createdAt",
                updated_at as "updatedAt"
            FROM bo.meal_slots_config
            WHERE id = $1
        `;

        const result = await pool.query(query, [id]);
        return result.rows[0] || null;
    } catch (error) {
        logger.error('Error getting meal slots config by ID:', error);
        throw error;
    }
};

export const updateMealSlotsConfigInDB = async (id, updates) => {
    try {
        const { farmName, farmId, sectorName, sectorId, mealSlots } = updates;
        
        const setClauses = [];
        const values = [];
        let paramIndex = 1;

        if (farmName !== undefined) {
            setClauses.push(`farm_name = $${paramIndex++}`);
            values.push(farmName);
        }

        if (farmId !== undefined) {
            setClauses.push(`farm_id = $${paramIndex++}`);
            values.push(farmId);
        }

        if (sectorName !== undefined) {
            setClauses.push(`sector_name = $${paramIndex++}`);
            values.push(sectorName);
        }

        if (sectorId !== undefined) {
            setClauses.push(`sector_id = $${paramIndex++}`);
            values.push(sectorId);
        }

        if (mealSlots !== undefined) {
            setClauses.push(`meal_slots = $${paramIndex++}`);
            values.push(mealSlots);
        }

        if (setClauses.length === 0) {
            throw new Error('No fields to update');
        }

        // Always update the updated_at timestamp
        setClauses.push(`updated_at = NOW()`);
        values.push(id);

        const query = `
            UPDATE bo.meal_slots_config
            SET ${setClauses.join(', ')}
            WHERE id = $${paramIndex}
            RETURNING *
        `;

        const result = await pool.query(query, values);
        return result.rows[0] || null;
    } catch (error) {
        logger.error('Error updating meal slots config:', error);
        throw error;
    }
};

export const deleteMealSlotsConfigFromDB = async (id) => {
    try {
        const query = 'DELETE FROM bo.meal_slots_config WHERE id = $1 RETURNING *';
        const result = await pool.query(query, [id]);
        return result.rowCount > 0;
    } catch (error) {
        logger.error('Error deleting meal slots config:', error);
        throw error;
    }
};
