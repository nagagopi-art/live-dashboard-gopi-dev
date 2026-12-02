import { pool } from '../db_context.js';
import { logger } from '../../logger.js';

// Convert database fields to camelCase
const convertPondTransferToCamelCase = (transfer) => {
    if (!transfer) return null;

    return {
        id: transfer.id,
        pondName: transfer.pond_name,
        transferDate: transfer.transfer_date,
        isActive: transfer.is_active,
        createdAt: transfer.created_at,
        updatedAt: transfer.updated_at
    };
};

const convertPondTransferTankToCamelCase = (tank) => {
    if (!tank) return null;

    return {
        id: tank.id,
        pondTransferId: tank.pond_transfer_id,
        sourceTransferId: tank.source_transfer_id,
        sourceTankId: tank.source_tank_id,
        sourceTankName: tank.source_tank_name,
        quantity: parseFloat(tank.quantity),
        createdAt: tank.created_at,
        updatedAt: tank.updated_at
    };
};

// Pond Transfers CRUD Operations
export async function createPondTransferInDB(transferData) {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const {
            pondName,
            transferDate,
            sources // Array of transfer sources
        } = transferData;

        // Insert into pond_transfers table
        const pondTransferQuery = `
            INSERT INTO hatchery.pond_transfers (
                pond_name, transfer_date, is_active, created_at, updated_at
            ) VALUES ($1, $2, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            RETURNING *;
        `;

        const { rows: pondTransferRows } = await client.query(pondTransferQuery, [
            pondName, transferDate
        ]);
        const pondTransfer = pondTransferRows[0];

        // If sources are provided, insert them
        if (sources && sources.length > 0) {
            const insertedSources = [];

            for (const source of sources) {
                const sourceQuery = `
                    INSERT INTO hatchery.pond_transfer_tanks (
                        pond_transfer_id, source_transfer_id, source_tank_id, quantity, 
                        created_at, updated_at
                    ) VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                    RETURNING *;
                `;

                const { rows: sourceRows } = await client.query(sourceQuery, [
                    pondTransfer.id,
                    source.sourceTransferId,
                    source.sourceTankId,
                    source.quantity
                ]);

                insertedSources.push(convertPondTransferTankToCamelCase(sourceRows[0]));

                // Update the available quantity of the source tank transfer
                const updateSourceQuery = `
                    UPDATE hatchery.tank_transfers
                    SET 
                        available_quantity = available_quantity - $1,
                        survival_rate = ((quantity - (available_quantity - $1))::NUMERIC / quantity) * 100,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE id = $2;
                `;

                await client.query(updateSourceQuery, [
                    source.quantity,
                    source.sourceTransferId
                ]);
            }

            await client.query('COMMIT');

            const result = convertPondTransferToCamelCase(pondTransfer);
            result.sources = insertedSources;
            return result;
        }

        await client.query('COMMIT');
        return convertPondTransferToCamelCase(pondTransfer);

    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

export async function getAllPondTransfersFromDB(filters = {}) {
    try {
        let query = `
            SELECT pt.id, pt.pond_name AS "pondName",
                   TO_CHAR(pt.transfer_date, 'YYYY-MM-DD') AS "transferDate", pt.is_active AS "isActive", pt.created_at AS "createdAt", pt.updated_at AS "updatedAt",
                   COALESCE(SUM(ptt.quantity), 0) AS "targetQuantity",
                   COALESCE(
                       JSON_AGG(
                           JSON_BUILD_OBJECT(
                               'id', ptt.id,
                               'pondTransferId', ptt.pond_transfer_id,
                               'sourceTransferId', ptt.source_transfer_id,
                               'sourceTankId', ptt.source_tank_id,
                               'sourceTankName', tt.tank_name,
                               'quantity', ptt.quantity,
                               'createdAt', ptt.created_at,
                               'updatedAt', ptt.updated_at
                           )
                       ) FILTER (WHERE ptt.id IS NOT NULL), '[]'
                   ) AS sources
            FROM hatchery.pond_transfers pt
            LEFT JOIN hatchery.pond_transfer_tanks ptt ON pt.id = ptt.pond_transfer_id
            LEFT JOIN hatchery.tank_transfers tt ON tt.id = ptt.source_transfer_id
            WHERE 1=1
        `;
        const params = [];

        // Add isActive filter only if explicitly provided
        if (filters.isActive !== undefined) {
            query += ` AND pt.is_active = $${params.length + 1}`;
            params.push(filters.isActive);
        }
        // If isActive is undefined, don't filter by active status (get all transfers)

        if (filters.pondName) {
            query += ` AND pt.pond_name ILIKE $${params.length + 1}`;
            params.push(`%${filters.pondName}%`);
        }

        if (filters.transferDate) {
            query += ` AND DATE(pt.transfer_date) = $${params.length + 1}`;
            params.push(filters.transferDate);
        }

        query += ` GROUP BY pt.id ORDER BY pt.created_at DESC`;

        const { rows } = await pool.query(query, params);

        return rows;

    } catch (error) {
        console.log(error.message);
        throw error;
    }
}

export async function getPondTransferByIdFromDB(id) {
    try {
        const query = `
            SELECT pt.id, pt.pond_name AS "pondName",
                   TO_CHAR(pt.transfer_date, 'YYYY-MM-DD') AS "transferDate", pt.is_active AS "isActive", pt.created_at AS "createdAt", pt.updated_at AS "updatedAt",
                   COALESCE(
                       JSON_AGG(
                           JSON_BUILD_OBJECT(
                               'id', ptt.id,
                               'pondTransferId', ptt.pond_transfer_id,
                               'sourceTransferId', ptt.source_transfer_id,
                               'sourceTankId', ptt.source_tank_id,
                               'sourceTankName', tt.tank_name,
                               'quantity', ptt.quantity,
                               'createdAt', ptt.created_at,
                               'updatedAt', ptt.updated_at
                           )
                       ) FILTER (WHERE ptt.id IS NOT NULL), '[]'
                   ) AS sources,
                   COALESCE(SUM(ptt.quantity), 0) AS "totalQuantity"
            FROM hatchery.pond_transfers pt
            LEFT JOIN hatchery.pond_transfer_tanks ptt ON pt.id = ptt.pond_transfer_id
            LEFT JOIN hatchery.tank_transfers tt ON tt.id = ptt.source_transfer_id
            WHERE pt.id = $1 AND pt.is_active = true
            GROUP BY pt.id;
        `;

        const { rows } = await pool.query(query, [id]);

        if (rows.length === 0) {
            return null;
        }
        return rows[0];

    } catch (error) {
        console.log(error.message);
        throw error;
    }
}

export async function updatePondTransferInDB(id, updateData) {
    try {

        const {
            pondName,
            transferDate,
            isActive,
            sources
        } = updateData;

        // Update pond_transfers table
        const updateFields = [];
        const updateValues = [];
        let paramIndex = 1;

        if (pondName !== undefined) {
            updateFields.push(`pond_name = $${paramIndex++}`);
            updateValues.push(pondName);
        }

        if (transferDate !== undefined) {
            updateFields.push(`transfer_date = $${paramIndex++}`);
            updateValues.push(transferDate);
        }

        if (isActive !== undefined) {
            updateFields.push(`is_active = $${paramIndex++}`);
            updateValues.push(isActive);
        }

        updateFields.push(`updated_at = CURRENT_TIMESTAMP`);
        updateValues.push(id);

        const updateQuery = `
            UPDATE hatchery.pond_transfers 
            SET ${updateFields.join(', ')}
            WHERE id = $${paramIndex}
            RETURNING *;
        `;

        const { rows: updateRows } = await pool.query(updateQuery, updateValues);

        const updatedTransfer = updateRows[0];
        return convertPondTransferToCamelCase(updatedTransfer);

    } catch (error) {
        console.log(error.message);
        throw error;
    }
}

export async function deletePondTransferFromDB(id) {
    try {
        const deleteQuery = `
            delete FROM hatchery.pond_transfers 
            WHERE id = $1
            RETURNING *;
        `;
        const { rows } = await pool.query(deleteQuery, [id]);
        return convertPondTransferToCamelCase(rows[0]);

    } catch (error) {
        throw error;
    }
}

export async function getAllPondTransferTanksFromDB(pondTransferId) {
    try {
        const query = `
            SELECT * FROM hatchery.pond_transfer_tanks 
            WHERE pond_transfer_id = $1
            ORDER BY created_at DESC;
        `;

        const { rows } = await pool.query(query, [pondTransferId]);
        return rows.map(convertPondTransferTankToCamelCase);

    } catch (error) {
        throw error;
    }
}

export async function getPondTransfersByTankTodayFromDB(tankTransferId) {
    try {
        const query = `
           SELECT 
                ptt.source_transfer_id as "tankTransferId",
                ptt.source_tank_id AS "tankId",
                tt.tank_name AS "tankName",
                COALESCE(SUM(ptt.quantity), 0) AS "totalQuantity",
                COALESCE(
                    JSON_AGG(
                        JSON_BUILD_OBJECT(
                            'pondName', pt.pond_name,
                            'transferDate', TO_CHAR(pt.transfer_date, 'YYYY-MM-DD'),
                            'targetQuantity', (
                                SELECT COALESCE(SUM(ptt2.quantity), 0)
                                FROM hatchery.pond_transfer_tanks ptt2
                                WHERE ptt2.pond_transfer_id = pt.id
                            ),
                            'tankTargetQuantity', ptt.quantity,
                            'transferredQuantity', (
                                SELECT COALESCE(SUM(hsr.quantity), 0)
                                FROM hatchery.hatchery_session_readings hsr
                                LEFT JOIN hatchery.hatchery_sessions hs ON hsr.session_id = hs.id
                                WHERE hsr.tank_transfer_id = ptt.source_transfer_id and hs.pond_name = pt.pond_name
                            )
                        )
                    ) FILTER (WHERE pt.id IS NOT NULL), '[]'
                ) AS "ponds"
           FROM hatchery.pond_transfer_tanks ptt
           LEFT JOIN hatchery.pond_transfers pt ON ptt.pond_transfer_id = pt.id
           LEFT JOIN hatchery.tank_transfers tt ON ptt.source_transfer_id = tt.id
           WHERE ptt.source_transfer_id = $1
           GROUP BY ptt.source_transfer_id, ptt.source_tank_id, tt.tank_name;
        `;

        const { rows } = await pool.query(query, [tankTransferId]);
        const result = rows[0] || {};

        return result;

    } catch (error) {
        throw error;
    }
}

export async function getPondTransfersByTankFromDB() {
    try {
        const query = `
           SELECT 
                ptt.source_transfer_id as "tankTransferId",
                ptt.source_tank_id AS "tankId",
                tt.tank_name AS "tankName",
                COALESCE(SUM(ptt.quantity), 0) AS "totalQuantity",
                COALESCE(
                    JSON_AGG(
                        JSON_BUILD_OBJECT(
                            'pondTransferId', pt.id,
                            'pondName', pt.pond_name,
                            'transferDate', TO_CHAR(pt.transfer_date, 'YYYY-MM-DD'),
                            'targetQuantity', (
                                SELECT COALESCE(SUM(ptt2.quantity), 0)
                                FROM hatchery.pond_transfer_tanks ptt2
                                WHERE ptt2.pond_transfer_id = pt.id
                            ),
                            'tankTargetQuantity', ptt.quantity,
                            'transferredQuantity', (
                                SELECT COALESCE(SUM(hsr.quantity), 0)
                                FROM hatchery.hatchery_session_readings hsr
                                LEFT JOIN hatchery.hatchery_sessions hs ON hsr.session_id = hs.id
                                WHERE hsr.tank_transfer_id = ptt.source_transfer_id and hs.pond_name = pt.pond_name
                            )
                        )
                    ) FILTER (WHERE pt.id IS NOT NULL), '[]'
                ) AS "ponds"
           FROM hatchery.pond_transfer_tanks ptt
           LEFT JOIN hatchery.pond_transfers pt ON ptt.pond_transfer_id = pt.id
           LEFT JOIN hatchery.tank_transfers tt ON ptt.source_transfer_id = tt.id
           WHERE pt.is_active = true
           GROUP BY ptt.source_transfer_id, ptt.source_tank_id, tt.tank_name, pt.id;
        `;

        const { rows } = await pool.query(query, []);
        const result = rows || [];
        return result;

    } catch (error) {
        throw error;
    }
}