import { pool } from '../db_context.js';
import { logger } from '../../logger.js';

export const createProductOwner = async (ownerData) => {
    const {
        product_type_id, user_id, is_primary
    } = ownerData;

    const client = await pool.connect();
    try {
        const query = `
            INSERT INTO support.product_owners (
                product_type_id, user_id, is_primary
            ) VALUES ($1, $2, $3)
            RETURNING *;
        `;

        const values = [
            product_type_id, user_id, is_primary || false
        ];

        const result = await client.query(query, values);
        logger.info(`Product owner created successfully with ID: ${result.rows[0].id}`);
        return result.rows[0];

    } catch (error) {
        logger.error('Error creating product owner:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const getProductOwners = async (filters = {}) => {
    const { id, product_type_id, user_id } = filters;

    let query = `SELECT * FROM support.product_owners`;
    const whereClauses = [];
    const values = [];
    let paramIndex = 1;

    if (id) {
        whereClauses.push(`id = $${paramIndex++}`);
        values.push(id);
    }
    if (product_type_id) {
        whereClauses.push(`product_type_id = $${paramIndex++}`);
        values.push(product_type_id);
    }
    if (user_id) {
        whereClauses.push(`user_id = $${paramIndex++}`);
        values.push(user_id);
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
        logger.error('Error fetching product owners:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const updateProductOwner = async (id, updateData) => {
    const { product_type_id, user_id, is_primary } = updateData;

    const client = await pool.connect();
    try {
        const setClauses = [];
        const values = [];
        let paramIndex = 1;

        if (product_type_id !== undefined) {
            setClauses.push(`product_type_id = $${paramIndex++}`);
            values.push(product_type_id);
        }
        if (user_id !== undefined) {
            setClauses.push(`user_id = $${paramIndex++}`);
            values.push(user_id);
        }
        if (is_primary !== undefined) {
            setClauses.push(`is_primary = $${paramIndex++}`);
            values.push(is_primary);
        }

        if (setClauses.length === 0) {
            throw new Error('No fields to update');
        }

        values.push(id);
        const query = `
            UPDATE support.product_owners
            SET ${setClauses.join(', ')}, updated_at = CURRENT_TIMESTAMP
            WHERE id = $${paramIndex}
            RETURNING *;
        `;

        const result = await client.query(query, values);
        if (result.rows.length === 0) {
            throw new Error(`Product owner with ID ${id} not found`);
        }
        logger.info(`Product owner updated successfully with ID: ${id}`);
        return result.rows[0];

    } catch (error) {
        logger.error('Error updating product owner:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const deleteProductOwner = async (id) => {
    const client = await pool.connect();
    try {
        const query = `DELETE FROM support.product_owners WHERE id = $1 RETURNING *;`;
        const result = await client.query(query, [id]);
        if (result.rows.length === 0) {
            throw new Error(`Product owner with ID ${id} not found`);
        }
        logger.info(`Product owner deleted successfully with ID: ${id}`);
        return result.rows[0];
    } catch (error) {
        logger.error('Error deleting product owner:', error);
        throw error;
    } finally {
        client.release();
    }
};
