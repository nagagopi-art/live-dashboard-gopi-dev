import { pool } from '../db_context.js';
import { logger } from '../../logger.js';

export const createUser = async (userData) => {
    const {
        user_nextvue_id, user_name, mobile_number, country_code, chat_id, role
    } = userData;

    const client = await pool.connect();
    try {
        const query = `
            INSERT INTO support.users (
                user_nextvue_id, user_name, mobile_number, country_code, chat_id, role
            ) VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING *;
        `;

        const values = [
            user_nextvue_id, user_name, mobile_number, country_code, chat_id, role
        ];

        const result = await client.query(query, values);
        logger.info(`User created successfully with ID: ${result.rows[0].id}`);
        return result.rows[0];

    } catch (error) {
        logger.error('Error creating user:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const getUsers = async (filters = {}) => {
    const { id, mobile_number, user_nextvue_id, chat_id } = filters;

    let query = `SELECT * FROM support.users`;
    const whereClauses = [];
    const values = [];
    let paramIndex = 1;

    if (id) {
        whereClauses.push(`id = $${paramIndex++}`);
        values.push(id);
    }
    if (mobile_number) {
        whereClauses.push(`mobile_number = $${paramIndex++}`);
        values.push(mobile_number);
    }
    if (user_nextvue_id) {
        whereClauses.push(`user_nextvue_id = $${paramIndex++}`);
        values.push(user_nextvue_id);
    }
    if (chat_id) {
        whereClauses.push(`chat_id = $${paramIndex++}`);
        values.push(chat_id);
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
        logger.error('Error fetching users:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const updateUser = async (id, updateData) => {
    const { user_name, mobile_number, country_code, chat_id, role } = updateData;

    const client = await pool.connect();
    try {
        const setClauses = [];
        const values = [];
        let paramIndex = 1;

        if (user_name !== undefined) {
            setClauses.push(`user_name = $${paramIndex++}`);
            values.push(user_name);
        }
        if (mobile_number !== undefined) {
            setClauses.push(`mobile_number = $${paramIndex++}`);
            values.push(mobile_number);
        }
        if (country_code !== undefined) {
            setClauses.push(`country_code = $${paramIndex++}`);
            values.push(country_code);
        }
        if (chat_id !== undefined) {
            setClauses.push(`chat_id = $${paramIndex++}`);
            values.push(chat_id);
        }
        if (role !== undefined) {
            setClauses.push(`role = $${paramIndex++}`);
            values.push(role);
        }

        if (setClauses.length === 0) {
            throw new Error('No fields to update');
        }

        values.push(id);
        const query = `
            UPDATE support.users
            SET ${setClauses.join(', ')}, updated_at = CURRENT_TIMESTAMP
            WHERE id = $${paramIndex}
            RETURNING *;
        `;

        const result = await client.query(query, values);
        if (result.rows.length === 0) {
            throw new Error(`User with ID ${id} not found`);
        }
        logger.info(`User updated successfully with ID: ${id}`);
        return result.rows[0];

    } catch (error) {
        logger.error('Error updating user:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const deleteUser = async (id) => {
    const client = await pool.connect();
    try {
        const query = `DELETE FROM support.users WHERE id = $1 RETURNING *;`;
        const result = await client.query(query, [id]);
        if (result.rows.length === 0) {
            throw new Error(`User with ID ${id} not found`);
        }
        logger.info(`User deleted successfully with ID: ${id}`);
        return result.rows[0];
    } catch (error) {
        logger.error('Error deleting user:', error);
        throw error;
    } finally {
        client.release();
    }
};
