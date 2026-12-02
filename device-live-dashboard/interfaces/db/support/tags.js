import { pool } from '../db_context.js';
import { logger } from '../../logger.js';

export const createTag = async (tagData) => {
    const { name, categories } = tagData;

    if (!name) throw new Error('name is required');

    const client = await pool.connect();
    try {
        const query = `
            INSERT INTO support.tags (name, categories)
            VALUES ($1, $2)
            RETURNING *;
        `;
        const result = await client.query(query, [name, categories || null]);
        logger.info(`Tag created successfully with ID: ${result.rows[0].id}`);
        return result.rows[0];
    } catch (error) {
        logger.error('Error creating tag:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const getTags = async (filters = {}) => {
    const { id, name, category } = filters;

    let query = `SELECT * FROM support.tags`;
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
    if (category) {
        whereClauses.push(`$${paramIndex++} = ANY(categories)`);
        values.push(category);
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
        logger.error('Error fetching tags:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const updateTag = async (id, updateData) => {
    const { name, categories } = updateData;

    const client = await pool.connect();
    try {
        const setClauses = [];
        const values = [];
        let paramIndex = 1;

        if (name !== undefined) {
            setClauses.push(`name = $${paramIndex++}`);
            values.push(name);
        }
        if (categories !== undefined) {
            setClauses.push(`categories = $${paramIndex++}`);
            values.push(categories);
        }

        if (setClauses.length === 0) {
            throw new Error('No fields to update');
        }

        values.push(id);
        const query = `
            UPDATE support.tags
            SET ${setClauses.join(', ')}, updated_at = CURRENT_TIMESTAMP
            WHERE id = $${paramIndex}
            RETURNING *;
        `;

        const result = await client.query(query, values);
        if (result.rows.length === 0) {
            throw new Error(`Tag with ID ${id} not found`);
        }
        logger.info(`Tag updated successfully with ID: ${id}`);
        return result.rows[0];
    } catch (error) {
        logger.error('Error updating tag:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const deleteTag = async (id) => {
    const client = await pool.connect();
    try {
        const query = `DELETE FROM support.tags WHERE id = $1 RETURNING *;`;
        const result = await client.query(query, [id]);
        if (result.rows.length === 0) {
            throw new Error(`Tag with ID ${id} not found`);
        }
        logger.info(`Tag deleted successfully with ID: ${id}`);
        return result.rows[0];
    } catch (error) {
        logger.error('Error deleting tag:', error);
        throw error;
    } finally {
        client.release();
    }
};
