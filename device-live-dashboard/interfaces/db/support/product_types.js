import { pool } from '../db_context.js';
import { logger } from '../../logger.js';

export const createProductType = async (productTypeData) => {
    const {
        product_type,
        product_keys,
        jira_board
    } = productTypeData;

    const client = await pool.connect();
    try {
        // jira_board omitted -> falls back to the column default (NXVFW).
        const query = `
            INSERT INTO support.product_types (
                product_type, product_keys, jira_board
            ) VALUES ($1, $2, COALESCE($3, 'NXVFW'))
            RETURNING *;
        `;

        const values = [product_type, product_keys, jira_board];

        const result = await client.query(query, values);
        logger.info(`Product type created successfully with ID: ${result.rows[0].id}`);
        return result.rows[0];

    } catch (error) {
        logger.error('Error creating product type:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const getProductTypes = async (filters = {}) => {
    const { id, product_type } = filters;

    let query = `SELECT * FROM support.product_types`;
    const whereClauses = [];
    const values = [];
    let paramIndex = 1;

    if (id) {
        whereClauses.push(`id = $${paramIndex++}`);
        values.push(id);
    }
    if (product_type) {
        whereClauses.push(`product_type ILIKE $${paramIndex++}`);
        values.push(`%${product_type}%`);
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
        logger.error('Error fetching product types:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const updateProductType = async (id, updateData) => {
    const { product_type, product_keys, jira_board } = updateData;

    const client = await pool.connect();
    try {
        const setClauses = [];
        const values = [];
        let paramIndex = 1;

        if (product_type !== undefined) {
            setClauses.push(`product_type = $${paramIndex++}`);
            values.push(product_type);
        }

        if (product_keys !== undefined) {
            setClauses.push(`product_keys = $${paramIndex++}`);
            values.push(product_keys);
        }

        if (jira_board !== undefined) {
            setClauses.push(`jira_board = $${paramIndex++}`);
            values.push(jira_board);
        }

        if (setClauses.length === 0) {
            throw new Error('No fields to update');
        }

        values.push(id);
        const query = `
            UPDATE support.product_types
            SET ${setClauses.join(', ')}, updated_at = CURRENT_TIMESTAMP
            WHERE id = $${paramIndex}
            RETURNING *;
        `;

        const result = await client.query(query, values);
        if (result.rows.length === 0) {
            throw new Error(`Product type with ID ${id} not found`);
        }
        logger.info(`Product type updated successfully with ID: ${id}`);
        return result.rows[0];

    } catch (error) {
        logger.error('Error updating product type:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const deleteProductType = async (id) => {
    const client = await pool.connect();
    try {
        const query = `DELETE FROM support.product_types WHERE id = $1 RETURNING *;`;
        const result = await client.query(query, [id]);
        if (result.rows.length === 0) {
            throw new Error(`Product type with ID ${id} not found`);
        }
        logger.info(`Product type deleted successfully with ID: ${id}`);
        return result.rows[0];
    } catch (error) {
        logger.error('Error deleting product type:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const getProductTypesWithOwners = async (filters = {}) => {
    const { id, product_type } = filters;

    let query = `
        SELECT 
            pt.*,
            json_agg(
                CASE WHEN po.id IS NOT NULL THEN json_build_object(
                    'id', po.id,
                    'user_id', po.user_id,
                    'is_primary', po.is_primary,
                    'user', json_build_object(
                        'id', u.id,
                        'user_nextvue_id', u.user_nextvue_id,
                        'user_name', u.user_name,
                        'mobile_number', u.mobile_number,
                        'country_code', u.country_code,
                        'chat_id', u.chat_id,
                        'role', u.role
                    )
                ) ELSE NULL END
            ) as owners
        FROM support.product_types pt
        LEFT JOIN support.product_owners po ON pt.id = po.product_type_id
        LEFT JOIN support.users u ON po.user_id = u.id
    `;

    const whereClauses = [];
    const values = [];
    let paramIndex = 1;

    if (id) {
        whereClauses.push(`pt.id = $${paramIndex++}`);
        values.push(id);
    }
    if (product_type) {
        whereClauses.push(`pt.product_type ILIKE $${paramIndex++}`);
        values.push(`%${product_type}%`);
    }

    if (whereClauses.length > 0) {
        query += ` WHERE ${whereClauses.join(' AND ')}`;
    }

    query += ` GROUP BY pt.id, pt.product_type, pt.created_at, pt.product_keys, pt.jira_board ORDER BY pt.created_at DESC;`;

    const client = await pool.connect();
    try {
        const result = await client.query(query, values);
        // Normalize empty owners array
        result.rows.forEach(row => {
            if (!row.owners || (Array.isArray(row.owners) && row.owners.length === 1 && row.owners[0] === null)) {
                row.owners = [];
            }
        });
        return result.rows;
    } catch (error) {
        logger.error('Error fetching product types with owners:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const createProductTypeWithOwners = async (typeWithOwnersData) => {
    const { product_type, product_keys, jira_board, owners } = typeWithOwnersData;

    if (!product_type) {
        throw new Error('product_type is required');
    }
    if (!owners || !Array.isArray(owners)) {
        throw new Error('owners array is required');
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // Insert product type
        const typeQuery = `
            INSERT INTO support.product_types (product_type, product_keys, jira_board)
            VALUES ($1, $2, COALESCE($3, 'NXVFW'))
            RETURNING *;
        `;
        const typeResult = await client.query(typeQuery, [product_type, product_keys, jira_board]);
        const newType = typeResult.rows[0];

        // Insert owners
        if (owners.length > 0) {
            const ownerQuery = `
                INSERT INTO support.product_owners (product_type_id, user_id, is_primary)
                VALUES ($1, $2, $3);
            `;
            for (const owner of owners) {
                if (!owner.user_id) {
                    throw new Error('Each owner must have user_id');
                }
                await client.query(ownerQuery, [newType.id, owner.user_id, owner.is_primary || false]);
            }
        }

        await client.query('COMMIT');
        logger.info(`Product type with owners created successfully with type ID: ${newType.id}`);
        return newType;

    } catch (error) {
        await client.query('ROLLBACK');
        logger.error('Error creating product type with owners:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const updateProductTypeWithOwners = async (typeWithOwnersData) => {
    const { id, product_type, product_keys, jira_board, owners } = typeWithOwnersData;

    if (!id) {
        throw new Error('id is required');
    }
    if (!owners || !Array.isArray(owners)) {
        throw new Error('owners array is required');
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // 1. Update product type if product_type or product_keys are provided
        const updateFields = [];
        const values = [];
        let paramIndex = 1;

        if (product_type !== undefined) {
            updateFields.push(`product_type = $${paramIndex++}`);
            values.push(product_type);
        }

        if (product_keys !== undefined) {
            updateFields.push(`product_keys = $${paramIndex++}`);
            values.push(product_keys);
        }

        if (jira_board !== undefined) {
            updateFields.push(`jira_board = $${paramIndex++}`);
            values.push(jira_board);
        }

        if (updateFields.length > 0) {
            values.push(id);
            const updateTypeQuery = `
                UPDATE support.product_types
                SET ${updateFields.join(', ')}
                WHERE id = $${paramIndex}
                RETURNING *;
            `;
            const typeResult = await client.query(updateTypeQuery, values);
            if (typeResult.rows.length === 0) {
                throw new Error(`Product type with ID ${id} not found`);
            }
        }

        // 2. Get existing owners for this product type
        const existingOwnersQuery = `SELECT id, user_id FROM support.product_owners WHERE product_type_id = $1`;
        const existingOwnersResult = await client.query(existingOwnersQuery, [id]);
        const existingOwnerIds = existingOwnersResult.rows.map(owner => owner.id);
        const existingOwnerUserIds = existingOwnersResult.rows.map(owner => owner.user_id);

        // 3. Categorize owners: update existing, insert new, collect keepers
        const ownersToUpdate = [];
        const ownersToInsert = [];
        const ownerIdsToKeep = [];

        for (const owner of owners) {
            if (owner.id) {
                // Existing owner - mark for update
                ownersToUpdate.push(owner);
                ownerIdsToKeep.push(owner.id);
            } else {
                // New owner - mark for insert
                if (!owner.user_id) {
                    throw new Error('Each owner must have user_id');
                }
                // Check if user is already an owner for this product type
                if (existingOwnerUserIds.includes(owner.user_id)) {
                    throw new Error(`User ${owner.user_id} is already an owner for this product type`);
                }
                ownersToInsert.push(owner);
            }
        }

        // 4. Bulk update existing owners using UPDATE FROM with UNNEST
        if (ownersToUpdate.length > 0) {
            const ownerIds = ownersToUpdate.map(o => o.id);
            const userIds = ownersToUpdate.map(o => o.user_id);
            const isPrimaryFlags = ownersToUpdate.map(o => o.is_primary || false);

            const bulkUpdateQuery = `
                UPDATE support.product_owners
                SET user_id = data.user_id, is_primary = data.is_primary
                FROM (
                    SELECT 
                        UNNEST($1::int[]) as id,
                        UNNEST($2::int[]) as user_id,
                        UNNEST($3::boolean[]) as is_primary
                ) AS data
                WHERE support.product_owners.id = data.id;
            `;
            await client.query(bulkUpdateQuery, [ownerIds, userIds, isPrimaryFlags]);
        }

        // 5. Bulk insert new owners
        if (ownersToInsert.length > 0) {
            const productTypeIds = ownersToInsert.map(() => id);
            const userIds = ownersToInsert.map(o => o.user_id);
            const isPrimaryFlags = ownersToInsert.map(o => o.is_primary || false);

            const bulkInsertQuery = `
                INSERT INTO support.product_owners (product_type_id, user_id, is_primary)
                SELECT * FROM UNNEST($1::int[], $2::int[], $3::boolean[]);
            `;
            await client.query(bulkInsertQuery, [productTypeIds, userIds, isPrimaryFlags]);
        }

        // 6. Remove owners not in the payload
        const ownerIdsToRemove = existingOwnerIds.filter(id => !ownerIdsToKeep.includes(id));
        if (ownerIdsToRemove.length > 0) {
            const deleteOwnerQuery = `DELETE FROM support.product_owners WHERE id = ANY($1::int[])`;
            await client.query(deleteOwnerQuery, [ownerIdsToRemove]);
        }

        await client.query('COMMIT');
        logger.info(`Product type with owners updated successfully for type ID: ${id}`);
        return { id, product_type, product_keys, jira_board, owners };

    } catch (error) {
        await client.query('ROLLBACK');
        logger.error('Error updating product type with owners:', error);
        throw error;
    } finally {
        client.release();
    }
};
