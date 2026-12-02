import { pool } from '../db_context.js';
import { driver } from '../neo4j_context.js';
import { nanoid } from 'nanoid';
import { calculateCurrentStage, DOC_TO_STAGE } from '../../../utils/stageUtils.js';
import { logger } from '../../logger.js';

async function updateHatcheryTankStatusInNeo4j(tankId, isActive) {
    const session = driver.session();
    try {
        await session.run(`
            MATCH (ht:HatcheryTank {id: $tankId})
            SET ht.status = $status
        `, { tankId, status: isActive ? 'ACTIVE' : 'INACTIVE' });
    } catch (error) {
        logger.error(`Error updating hatchery tank status in Neo4j: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
}

export async function createTankTransferInDB(transferData) {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const {
            tankType,
            tankId,
            tankName,
            batchId,
            batchName,
            cycleName,
            cycleId,
            quantity,
            plAge,
            stockingDate,
            stockingStage,
            survivalRate,
            bucketIndex, // Which nauplii bucket of the batch this transfer consumes
            sources // For NRT transfers (source tanks)
        } = transferData;

        // Insert into tank_transfers table
        const tankTransferQuery = `
            INSERT INTO hatchery.tank_transfers (
                tank_id, tank_type, tank_name, batch_id, batch_name,
                cycle_id, cycle_name, quantity, available_quantity, stocking_pl_age,
                stocking_date, survival_rate, stocking_stage, bucket_index, is_active
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9, $10, $11, $12, $13, true)
            RETURNING *;
        `;

        const tankTransferValues = [
            tankId, tankType, tankName, batchId, batchName,
            cycleId, cycleName, quantity, plAge, stockingDate,
            survivalRate, stockingStage,
            bucketIndex ?? null
        ];

        const { rows: tankTransferRows } = await client.query(tankTransferQuery, tankTransferValues);
        const tankTransfer = tankTransferRows[0];

        if (tankType === 'LRT') {
            // Update the available quantity of the source tank
            const updateSourceQuery = `
                    UPDATE hatchery.batches 
                    SET harvested_quantity = harvested_quantity + $1,
                        available_quantity = available_quantity - $1,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE id = $2;
                `;

            const updateResult = await client.query(updateSourceQuery, [
                quantity,
                batchId
            ]);
        }

        // If it's an NRT transfer with source tanks, insert transfer sources and update source quantities
        if (tankType === 'NRT' && sources && sources.length > 0) {
            for (const transfer of sources) {
                // Insert the transfer source record
                const sourceQuery = `
                    INSERT INTO hatchery.tank_transfer_sources (
                        tank_transfer_id, source_transfer_id, source_tank_id, quantity
                    ) VALUES ($1, $2, $3, $4);
                `;

                await client.query(sourceQuery, [
                    tankTransfer.id,
                    transfer.sourceTransferId, // This should be the transfer ID, not tank ID
                    transfer.sourceTankId, // This should be the actual tank ID
                    transfer.quantity
                ]);

                // Update the available quantity of the source tank
                const updateSourceQuery = `
                    UPDATE hatchery.tank_transfers
                    SET 
                        available_quantity = available_quantity - $1,
                        survival_rate = ((quantity - (available_quantity - $1))::NUMERIC / quantity) * 100,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE id = $2;
                `;

                const updateResult = await client.query(updateSourceQuery, [
                    transfer.quantity,
                    transfer.sourceTransferId
                ]);
            }
        }

        await client.query('COMMIT');

        // Convert response to camelCase
        return convertTankTransferToCamelCase(tankTransfer);

    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

export async function checkIsTankActive(tankId) {
    try {
        const query = 'SELECT is_active FROM hatchery.tank_transfers WHERE tank_id = $1 ORDER BY created_at DESC LIMIT 1';
        const { rows } = await pool.query(query, [tankId]);
        return rows[0]?.is_active || false;
    } catch (error) {
        logger.error(`Error checking if tank is active: ${error.message}`);
        throw error;
    }
}

export async function getAllTankTransfersFromDB(filters = {}) {

    try {
        const { isActive, tankType, batchId, tankId } = filters;

        const queryParams = [];
        let predicate = '';
        let paramIndex = 1;

        if (isActive !== undefined) {
            const isActiveBoolean = isActive === 'true' || isActive === true;
            predicate += ` AND tt.is_active = $${paramIndex}`;
            queryParams.push(isActiveBoolean);
            paramIndex++;
        }

        if (tankType) {
            predicate += ` AND tt.tank_type = $${paramIndex}`;
            queryParams.push(tankType);
            paramIndex++;
        }

        if (batchId) {
            predicate += ` AND tt.batch_id = $${paramIndex}`;
            queryParams.push(batchId);
            paramIndex++;
        }

        if (tankId) {
            predicate += ` AND tt.tank_id = $${paramIndex}`;
            queryParams.push(tankId);
            paramIndex++;
        }


        let query = `
            SELECT
                tt.id,
                tt.tank_id,
                tt.tank_type,
                tt.tank_name,
                tt.batch_id,
                tt.batch_name,
                tt.cycle_id,
                tt.cycle_name,
                tt.quantity,
                tt.available_quantity,
                tt.stocking_pl_age,
                TO_CHAR(tt.stocking_date, 'YYYY-MM-DD') AS stocking_date,
                tt.survival_rate,
                tt.stocking_stage,
                tt.bucket_index,
                tt.is_active,
                tt.created_at,
                tt.updated_at,
                COALESCE(
                    json_agg(
                        json_build_object(
                            'id', tts.id,
                            'sourceTransferId', tts.source_transfer_id,
                            'sourceTankName', src.tank_name,
                            'sourceTankId', tts.source_tank_id,
                            'quantity', tts.quantity,
                            'createdAt', tts.created_at
                        )
                        ORDER BY tts.created_at ASC
                    ) FILTER (WHERE tts.id IS NOT NULL),
                    '[]'
                ) AS sources,
                lpc.id AS latest_pop_count_id,
                lpc.quantity AS latest_pop_count_quantity,
                TO_CHAR(lpc.date, 'YYYY-MM-DD') AS latest_pop_count_date,
                lpc.sample_weight_1 AS latest_pop_count_sample_weight_1,
                lpc.sample_weight_2 AS latest_pop_count_sample_weight_2,
                lpc.created_at AS latest_pop_count_created_at
            FROM hatchery.tank_transfers tt
            LEFT JOIN hatchery.tank_transfer_sources tts
                ON tt.id = tts.tank_transfer_id
            LEFT JOIN hatchery.tank_transfers src
                ON src.id = tts.source_transfer_id
            LEFT JOIN LATERAL (
                SELECT LEAST(
                    CASE
                        WHEN tt.tank_type = 'LRT' THEN (
                            SELECT MIN(nrt.stocking_date)
                            FROM hatchery.tank_transfer_sources tts
                            JOIN hatchery.tank_transfers nrt ON nrt.id = tts.tank_transfer_id
                            WHERE tts.source_transfer_id = tt.id
                        )
                        WHEN tt.tank_type = 'NRT' THEN (
                            SELECT MIN(ptt.created_at)::date
                            FROM hatchery.pond_transfer_tanks ptt
                            WHERE ptt.source_transfer_id = tt.id
                        )
                        ELSE NULL
                    END,
                    (
                        SELECT MIN(next_tt.stocking_date)
                        FROM hatchery.tank_transfers next_tt
                        WHERE next_tt.tank_id = tt.tank_id
                          AND next_tt.stocking_date > tt.stocking_date
                    )
                ) AS window_end
            ) win ON TRUE
            LEFT JOIN LATERAL (
                SELECT pc.id, pc.quantity, pc.date, pc.sample_weight_1, pc.sample_weight_2, pc.created_at
                FROM hatchery.pop_count pc
                WHERE pc.tank_id = tt.tank_id
                  AND pc.date >= tt.stocking_date
                  AND (
                      win.window_end IS NULL
                      OR (tt.tank_type = 'LRT' AND pc.date <  win.window_end)
                      OR (tt.tank_type = 'NRT' AND pc.date <= win.window_end)
                      OR (tt.tank_type NOT IN ('LRT', 'NRT'))
                  )
                ORDER BY pc.date DESC, pc.created_at DESC
                LIMIT 1
            ) lpc ON TRUE
            WHERE 1=1 ${predicate}
            GROUP BY
                tt.id, tt.tank_id, tt.tank_type, tt.tank_name,
                tt.batch_id, tt.batch_name, tt.cycle_id,
                tt.cycle_name, tt.quantity, tt.available_quantity,
                tt.stocking_pl_age, tt.stocking_date, tt.survival_rate,
                tt.stocking_stage, tt.bucket_index, tt.is_active, tt.created_at, tt.updated_at,
                lpc.id, lpc.quantity, lpc.date, lpc.sample_weight_1, lpc.sample_weight_2, lpc.created_at
            ORDER BY tt.created_at DESC;
        `;

        const result = await pool.query(query, queryParams);
        const processedRows = result.rows.map(row => convertTankTransferToCamelCase(row));
        return processedRows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export async function getTankTransferByIdFromDB(id) {

    try {
        const query = `
            SELECT
                tt.id,
                tt.tank_id,
                tt.tank_type,
                tt.tank_name,
                tt.batch_id,
                tt.batch_name,
                tt.cycle_id,
                tt.cycle_name,
                tt.quantity,
                tt.available_quantity,
                tt.stocking_pl_age,
                TO_CHAR(tt.stocking_date, 'YYYY-MM-DD') AS stocking_date,
                tt.survival_rate,
                tt.stocking_stage,
                tt.is_active,
                tt.created_at,
                tt.updated_at,
                COALESCE(
                    json_agg(
                        json_build_object(
                            'id', tts.id,
                            'sourceTransferId', tts.source_transfer_id,
                            'sourceTankName', src.tank_name,
                            'sourceTankId', tts.source_tank_id,
                            'quantity', tts.quantity,
                            'createdAt', tts.created_at
                        )
                        ORDER BY tts.created_at ASC
                    ) FILTER (WHERE tts.id IS NOT NULL),
                    '[]'
                ) AS sources
            FROM hatchery.tank_transfers tt
            LEFT JOIN hatchery.tank_transfer_sources tts
                ON tt.id = tts.tank_transfer_id
            LEFT JOIN hatchery.tank_transfers src
                ON src.id = tts.source_transfer_id
            WHERE tt.id = $1
            GROUP BY
                tt.id, tt.tank_id, tt.tank_type, tt.tank_name,
                tt.batch_id, tt.batch_name, tt.cycle_id,
                tt.cycle_name, tt.quantity, tt.available_quantity,
                tt.stocking_pl_age, tt.stocking_date, tt.survival_rate,
                tt.stocking_stage, tt.is_active, tt.created_at, tt.updated_at;
        `;

        const result = await pool.query(query, [id]);

        if (!result.rows[0]) return null;

        const tankTransfer = convertTankTransferToCamelCase(result.rows[0]);

        return tankTransfer;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export async function updateTankTransferInDB(id, updateFields) {

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // Map camelCase field names to database column names
        const fieldMapping = {
            'tankId': 'tank_id',
            'tankType': 'tank_type',
            'tankName': 'tank_name',
            'batchId': 'batch_id',
            'batchName': 'batch_name',
            'cycleId': 'cycle_id',
            'cycleName': 'cycle_name',
            'bucketIndex': 'bucket_index',
            'quantity': 'quantity',
            'availableQuantity': 'available_quantity',
            'plAge': 'stocking_pl_age',
            'stockingDate': 'stocking_date',
            'survivalRate': 'survival_rate',
            'stockingStage': 'stocking_stage',
            'isActive': 'is_active'
        };

        const allowedFields = Object.keys(fieldMapping);
        const setClauses = [];
        const values = [];
        let idx = 1;

        for (const key of Object.keys(updateFields)) {
            if (allowedFields.includes(key)) {
                const dbColumnName = fieldMapping[key];
                setClauses.push(`${dbColumnName} = $${idx}`);
                values.push(updateFields[key]);
                idx++;
            }
        }

        let updatedRow = null;
        if (setClauses.length > 0) {
            values.push(id);
            const query = `
                UPDATE hatchery.tank_transfers SET ${setClauses.join(', ')}, updated_at = CURRENT_TIMESTAMP
                WHERE id = $${idx}
                RETURNING *;
            `;
            const { rows } = await client.query(query, values);
            updatedRow = rows[0];
        }

        // Handle sources update for NRT transfers
        if (updateFields.sources !== undefined) {
            for (const transfer of updateFields.sources) {
                // Only update if the source entry has an id (existing row)
                if (transfer.id) {
                    // Update the quantity for the existing source
                    await client.query(
                        `UPDATE hatchery.tank_transfer_sources
                            SET quantity = $1
                            WHERE id = $2`,
                        [transfer.quantity, transfer.id]
                    );
                }
            }
        }

        await client.query('COMMIT');

        // Return the updated row (if updated), else fetch the row
        let resultRow = updatedRow;
        if (!resultRow) {
            const { rows } = await client.query('SELECT * FROM hatchery.tank_transfers WHERE id = $1', [id]);
            resultRow = rows[0];
        }

        if (updateFields.isActive !== undefined && resultRow) {
            await updateHatcheryTankStatusInNeo4j(resultRow.tank_id, updateFields.isActive);
        }

        return resultRow ? convertTankTransferToCamelCase(resultRow) : null;
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
}

export async function deleteTankTransferFromDB(id) {

    try {
        const query = 'DELETE FROM hatchery.tank_transfers WHERE id = $1 RETURNING *';
        const { rows } = await pool.query(query, [id]);

        return rows[0] ? convertTankTransferToCamelCase(rows[0]) : null;
    } catch (error) {
        throw error;
    }
}

export async function getTankTransferSourcesFromDB(tankTransferId) {
    try {
        const query = `
            SELECT 
                        tts.id, tts.source_transfer_id AS "sourceTransferId", tt.tank_name as "sourceTankName",
                        tts.source_tank_id AS "sourceTankId", tts.quantity,
                        tts.created_at AS "createdAt"
                    FROM hatchery.tank_transfer_sources tts 
                    left join hatchery.tank_transfers tt on tt.id = tts.tank_transfer_id
                    WHERE tts.tank_transfer_id = $1
                    ORDER BY tts.created_at ASC
        `;

        const { rows } = await pool.query(query, [tankTransferId]);
        return rows;
    } catch (error) {
        console.error('Error fetching tank transfer sources:', error);
        throw error;
    }
}

// Helper function to convert database response to camelCase
function convertTankTransferToCamelCase(row) {

    // Calculate current PL age based on stocking_pl_age + days elapsed since stocking_date
    const stockingDate = new Date(row.stocking_date);
    const currentDate = new Date();

    // Set time to midnight for both dates to calculate days based on date only, not time
    stockingDate.setHours(0, 0, 0, 0);
    currentDate.setHours(0, 0, 0, 0);

    const daysElapsed = Math.floor((currentDate - stockingDate) / (1000 * 60 * 60 * 24));
    const currentPlAge = (row.stocking_pl_age || 0) + daysElapsed;

    // Convert PL age to stage using stage utilities
    let plStage = calculateCurrentStage(row.stocking_stage || 'N3', daysElapsed);

    return {
        id: row.id,
        tankId: row.tank_id,
        tankType: row.tank_type,
        tankName: row.tank_name,
        batchId: row.batch_id,
        batchName: row.batch_name,
        cycleId: row.cycle_id,
        cycleName: row.cycle_name,
        bucketIndex: row.bucket_index,
        quantity: row.quantity,
        availableQuantity: row.available_quantity,
        harvestedQuantity: row.quantity - row.available_quantity,
        stockingDate: row.stocking_date,
        survivalRate: row.survival_rate || 0,
        stockingStage: row.stocking_stage,
        plStage: plStage,
        isActive: row.is_active,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        sources: row.sources || [],
        latestPopCount: row.latest_pop_count_id ? {
            id: row.latest_pop_count_id,
            quantity: row.latest_pop_count_quantity,
            date: row.latest_pop_count_date,
            sampleWeight1: row.latest_pop_count_sample_weight_1,
            sampleWeight2: row.latest_pop_count_sample_weight_2,
            createdAt: row.latest_pop_count_created_at
        } : null
    };
}
