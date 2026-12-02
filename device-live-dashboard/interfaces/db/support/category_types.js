import { pool } from '../db_context.js';
import { logger } from '../../logger.js';

export const createCategoryType = async (categoryTypeData) => {
    const { name, category_keys } = categoryTypeData;

    const client = await pool.connect();
    try {
        const query = `
            INSERT INTO support.category_type (name, category_keys)
            VALUES ($1, $2)
            RETURNING *;
        `;

        const result = await client.query(query, [name, category_keys]);
        logger.info(`Category type created successfully with ID: ${result.rows[0].id}`);
        return result.rows[0];

    } catch (error) {
        logger.error('Error creating category type:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const getCategoryTypes = async (filters = {}) => {
    const { id, name } = filters;

    let query = `SELECT id, name, category_keys, created_at, updated_at FROM support.category_type`;
    const whereClauses = [];
    const values = [];
    let paramIndex = 1;

    if (id) {
        whereClauses.push(`id = $${paramIndex++}`);
        values.push(id);
    }
    if (name) {
        whereClauses.push(`name ILIKE $${paramIndex++}`);
        values.push(`%${name}%`);
    }

    if (whereClauses.length > 0) {
        query += ` WHERE ${whereClauses.join(' AND ')}`;
    }

    query += ` ORDER BY created_at DESC;`;

    const client = await pool.connect();
    try {
        const result = await client.query(query, values);
        return result.rows;
    } catch (error) {
        logger.error('Error fetching category types:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const updateCategoryType = async (id, updateData) => {
    const { name, category_keys } = updateData;

    const client = await pool.connect();
    try {
        const setClauses = [];
        const values = [];
        let paramIndex = 1;

        if (name !== undefined) {
            setClauses.push(`name = $${paramIndex++}`);
            values.push(name);
        }

        if (category_keys !== undefined) {
            setClauses.push(`category_keys = $${paramIndex++}`);
            values.push(category_keys);
        }

        if (setClauses.length === 0) {
            throw new Error('No fields to update');
        }

        values.push(id);
        const query = `
            UPDATE support.category_type
            SET ${setClauses.join(', ')}, updated_at = CURRENT_TIMESTAMP
            WHERE id = $${paramIndex}
            RETURNING *;
        `;

        const result = await client.query(query, values);
        if (result.rows.length === 0) {
            throw new Error(`Category type with ID ${id} not found`);
        }
        logger.info(`Category type updated successfully with ID: ${id}`);
        return result.rows[0];

    } catch (error) {
        logger.error('Error updating category type:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const deleteCategoryType = async (id) => {
    const client = await pool.connect();
    try {
        const query = `DELETE FROM support.category_type WHERE id = $1 RETURNING *;`;
        const result = await client.query(query, [id]);
        if (result.rows.length === 0) {
            throw new Error(`Category type with ID ${id} not found`);
        }
        logger.info(`Category type deleted successfully with ID: ${id}`);
        return result.rows[0];
    } catch (error) {
        logger.error('Error deleting category type:', error);
        throw error;
    } finally {
        client.release();
    }
};
