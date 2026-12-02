import { pool } from '../db_context.js';
import { logger } from '../../logger.js';

export const createGroup = async (groupData) => {
    const {
        group_name, group_chat_id, farm_id
    } = groupData;

    const client = await pool.connect();
    try {
        const query = `
            INSERT INTO support.groups (
                group_name, group_chat_id, farm_id
            ) VALUES ($1, $2, $3)
            RETURNING *;
        `;

        const values = [
            group_name, group_chat_id, farm_id
        ];

        const result = await client.query(query, values);
        logger.info(`Group created successfully with ID: ${result.rows[0].id}`);
        return result.rows[0];

    } catch (error) {
        logger.error('Error creating group:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const getGroups = async (filters = {}) => {
    const { id, group_chat_id, farm_id } = filters;

    let query = `SELECT g.*, f.farm_name, f.server_name FROM support.groups g LEFT JOIN support.farms f ON g.farm_id = f.farm_id`;
    const whereClauses = [];
    const values = [];
    let paramIndex = 1;

    if (id) {
        whereClauses.push(`g.id = $${paramIndex++}`);
        values.push(id);
    }
    if (group_chat_id) {
        whereClauses.push(`g.group_chat_id = $${paramIndex++}`);
        values.push(group_chat_id);
    }
    if (farm_id) {
        whereClauses.push(`g.farm_id = $${paramIndex++}`);
        values.push(farm_id);
    }

    if (whereClauses.length > 0) {
        query += ` WHERE ${whereClauses.join(' AND ')}`;
    }

    query += ` ORDER BY g.created_at DESC;`;

    const client = await pool.connect();
    try {
        const result = await client.query(query, values);
        return result.rows;
    } catch (error) {
        logger.error('Error fetching groups:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const updateGroup = async (id, updateData) => {
    const { group_name, group_chat_id, farm_id } = updateData;

    const client = await pool.connect();
    try {
        const setClauses = [];
        const values = [];
        let paramIndex = 1;

        if (group_name !== undefined) {
            setClauses.push(`group_name = $${paramIndex++}`);
            values.push(group_name);
        }
        if (group_chat_id !== undefined) {
            setClauses.push(`group_chat_id = $${paramIndex++}`);
            values.push(group_chat_id);
        }
        if (farm_id !== undefined) {
            setClauses.push(`farm_id = $${paramIndex++}`);
            values.push(farm_id);
        }

        if (setClauses.length === 0) {
            throw new Error('No fields to update');
        }

        values.push(id);
        const query = `
            UPDATE support.groups
            SET ${setClauses.join(', ')}, updated_at = CURRENT_TIMESTAMP
            WHERE id = $${paramIndex}
            RETURNING *;
        `;

        const result = await client.query(query, values);
        if (result.rows.length === 0) {
            throw new Error(`Group with ID ${id} not found`);
        }
        logger.info(`Group updated successfully with ID: ${id}`);
        return result.rows[0];

    } catch (error) {
        logger.error('Error updating group:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const deleteGroup = async (id) => {
    const client = await pool.connect();
    try {
        const query = `DELETE FROM support.groups WHERE id = $1 RETURNING *;`;
        const result = await client.query(query, [id]);
        if (result.rows.length === 0) {
            throw new Error(`Group with ID ${id} not found`);
        }
        logger.info(`Group deleted successfully with ID: ${id}`);
        return result.rows[0];
    } catch (error) {
        logger.error('Error deleting group:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const deleteGroupsByFarmId = async (farmId) => {
    if (!farmId) {
        throw new Error('farmId is required');
    }

    const client = await pool.connect();
    try {
        const query = `DELETE FROM support.groups WHERE farm_id = $1 RETURNING *;`;
        const result = await client.query(query, [farmId]);
        logger.info(`Groups deleted successfully for farm_id: ${farmId}, count: ${result.rows.length}`);
        return result.rows;
    } catch (error) {
        logger.error('Error deleting groups by farmId:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const createMultipleGroups = async (farm_id, groups) => {
    if (!farm_id || !Array.isArray(groups) || groups.length === 0) {
        throw new Error('Invalid input: farm_id and non-empty groups array required');
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // Validate all groups before inserting
        for (const group of groups) {
            if (!group.group_name || !group.group_chat_id) {
                throw new Error('Each group must have group_name and group_chat_id');
            }
        }

        // Build bulk insert query
        const values = [];
        const valuePlaceholders = [];

        groups.forEach((group, index) => {
            const baseIndex = index * 3;
            valuePlaceholders.push(`($${baseIndex + 1}, $${baseIndex + 2}, $${baseIndex + 3})`);
            values.push(group.group_name, group.group_chat_id, farm_id);
        });

        const query = `
            INSERT INTO support.groups (
                group_name, group_chat_id, farm_id
            ) VALUES ${valuePlaceholders.join(', ')}
            RETURNING *;
        `;

        const result = await client.query(query, values);

        await client.query('COMMIT');
        logger.info(`Multiple groups created successfully for farm_id: ${farm_id}, count: ${groups.length}`);
        return result.rows;

    } catch (error) {
        await client.query('ROLLBACK');
        logger.error('Error creating multiple groups:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const getGroupChatIdsByFarmIds = async (farmIds) => {
    try {
        const sql = `
            SELECT farm_id AS "farmId", group_chat_id AS "groupChatId"
            FROM support.groups
            WHERE farm_id = ANY($1)
        `;
        const result = await pool.query(sql, [farmIds]);
        return result.rows;
    } catch (error) {
        logger.error('Error fetching group chat IDs by farm IDs:', error);
        throw error;
    }
};

export const upsertGroupsByFarmId = async (farmId, groups) => {
    if (!farmId || !Array.isArray(groups)) {
        throw new Error('Invalid input: farmId and groups array required');
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // Validate all groups
        for (const group of groups) {
            if (!group.group_name || !group.group_chat_id) {
                throw new Error('Each group must have group_name and group_chat_id');
            }
        }

        // Collect ids from the input list for deletion later
        const providedIds = groups.filter(g => g.id).map(g => g.id);

        // Delete groups for this farm that are not in the provided list
        if (providedIds.length > 0) {
            const deleteQuery = `DELETE FROM support.groups WHERE farm_id = $1 AND id != ANY($2) RETURNING *;`;
            await client.query(deleteQuery, [farmId, providedIds]);
        } else {
            // If no ids provided, delete all groups for this farm
            const deleteAllQuery = `DELETE FROM support.groups WHERE farm_id = $1 RETURNING *;`;
            await client.query(deleteAllQuery, [farmId]);
        }

        // Now upsert: update existing or insert new
        const upserted = [];
        for (const group of groups) {
            if (group.id) {
                // Update existing
                const updateQuery = `
                    UPDATE support.groups
                    SET group_name = $1, group_chat_id = $2, updated_at = CURRENT_TIMESTAMP
                    WHERE id = $3 AND farm_id = $4
                    RETURNING *;
                `;
                const updateResult = await client.query(updateQuery, [group.group_name, group.group_chat_id, group.id, farmId]);
                if (updateResult.rows.length > 0) {
                    upserted.push(updateResult.rows[0]);
                } else {
                    // If update affected 0 rows, perhaps the id doesn't exist, but since we deleted others, insert
                    const insertQuery = `
                        INSERT INTO support.groups (group_name, group_chat_id, farm_id)
                        VALUES ($1, $2, $3)
                        RETURNING *;
                    `;
                    const insertResult = await client.query(insertQuery, [group.group_name, group.group_chat_id, farmId]);
                    upserted.push(insertResult.rows[0]);
                }
            } else {
                // Insert new
                const insertQuery = `
                    INSERT INTO support.groups (group_name, group_chat_id, farm_id)
                    VALUES ($1, $2, $3)
                    RETURNING *;
                `;
                const insertResult = await client.query(insertQuery, [group.group_name, group.group_chat_id, farmId]);
                upserted.push(insertResult.rows[0]);
            }
        }

        await client.query('COMMIT');
        logger.info(`Groups upserted successfully for farm_id: ${farmId}, count: ${upserted.length}`);
        return upserted;

    } catch (error) {
        await client.query('ROLLBACK');
        logger.error('Error upserting groups by farmId:', error);
        throw error;
    } finally {
        client.release();
    }
};
