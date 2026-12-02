import { pool } from '../db_context.js';
import { logger } from '../../logger.js';

// Helper function to add tanks to a session
const addTanksToSession = async (sessionId, tanks) => {
    if (!tanks || tanks.length === 0) return [];

    const values = [];
    const valuePlaceholders = [];
    let paramIndex = 1;

    tanks.forEach((tank, index) => {
        values.push(
            tank.tankId,
            tank.tankName || `Tank ${index + 1}`,
            tank.quantity || 0, // Default to 0 if quantity not provided
            sessionId
        );

        valuePlaceholders.push(
            `($${paramIndex++}, $${paramIndex++}, $${paramIndex++}, $${paramIndex++})`
        );
    });

    const query = `
    INSERT INTO hatchery.hatchery_session_tanks 
      (tank_id, tank_name, quantity, session_id)
    VALUES ${valuePlaceholders.join(', ')}
    RETURNING *
  `;

    const result = await pool.query(query, values);
    return result.rows;
};

export const createHatcherySessionFromDB = async (pondId,
    pondName, targetQuantity) => {
    try {
        const status = 'ACTIVE'; // Default status as per new schema
        const query = `
      INSERT INTO hatchery.hatchery_sessions (
        pond_id, pond_name, status, target_quantity
      ) VALUES ($1, $2, $3, $4)
      RETURNING *
    `;

        const result = await pool.query(query, [
            pondId,
            pondName,
            status,
            targetQuantity
        ]);

        const session = result.rows[0];
        return await getHatcherySessionByIdFromDB(session.id);
    } catch (error) {
        logger.error('Error creating hatchery session:', error);
        throw error;
    }
};

export const getHatcherySessionsFromDB = async (filters = {}) => {
    try {
        const { pondId, status } = filters;
        const queryParams = [];
        const whereClauses = [];
        let paramIndex = 1;

        if (pondId) {
            whereClauses.push(`hs.pond_id = $${paramIndex++}`);
            queryParams.push(pondId);
        }

        if (status) {
            whereClauses.push(`hs.status = $${paramIndex++}`);
            queryParams.push(status);
        }

        let query = `
      SELECT 
        hs.id,
        hs.pond_id as "pondId",
        hs.pond_name as "pondName",
        hs.status,
        hs.target_quantity as "targetQuantity",
        hs.created_at as "createdAt",
        hs.updated_at as "updatedAt",
        (
          SELECT jsonb_agg(jsonb_build_object(
            'id', hst.id,
            'tankId', hst.tank_id,
            'tankName', hst.tank_name,
            'quantity', hst.quantity
          ))
          FROM hatchery.hatchery_session_tanks hst
          WHERE hst.session_id = hs.id
        ) as "hatcheryTanks"
      FROM hatchery.hatchery_sessions hs
    `;

        if (whereClauses.length > 0) {
            query += ` WHERE ${whereClauses.join(' AND ')}`;
        }

        query += ' ORDER BY hs.created_at DESC';

        const result = await pool.query(query, queryParams);
        return result.rows;
    } catch (error) {
        logger.error('Error getting hatchery sessions:', error);
        throw error;
    }
};

export const getHatcherySessionByIdFromDB = async (id) => {
    try {
        const query = `
      SELECT 
        hs.id,
        hs.pond_id as "pondId",
        hs.pond_name as "pondName",
        hs.status,
        hs.target_quantity as "targetQuantity",
        hs.created_at as "createdAt",
        hs.updated_at as "updatedAt",
        (
          SELECT jsonb_agg(jsonb_build_object(
            'id', hst.id,
            'tankId', hst.tank_id,
            'tankName', hst.tank_name,
            'quantity', hst.quantity
          ))
          FROM hatchery.hatchery_session_tanks hst
          WHERE hst.session_id = hs.id
        ) as "hatcheryTanks"
      FROM hatchery.hatchery_sessions hs
      WHERE hs.id = $1
    `;

        const result = await pool.query(query, [id]);

        if (result.rows.length === 0) {
            return null;
        }

        return result.rows[0];
    } catch (error) {
        logger.error(`Error getting hatchery session ${id}:`, error);
        throw error;
    }
};

export const updateHatcherySessionFromDB = async (id, updates) => {
    try {
        const { status, hatcheryTanks, targetQuantity } = updates;

        // 1. Get the current session with a lock
        const currentSession = await getHatcherySessionByIdFromDB(id);
        if (!currentSession) {
            throw new Error(`Hatchery session with ID ${id} not found`);
        }

        // 2. Prepare updates for the session
        const setClauses = [];
        const values = [];
        let paramIndex = 1;

        // Update status if provided
        if (status !== undefined) {
            // Convert status to uppercase to match database constraint
            const normalizedStatus = status.toUpperCase();
            setClauses.push(`status = $${paramIndex++}`);
            values.push(normalizedStatus);
        }

        // Update target quantity if provided
        if (targetQuantity !== undefined) {
            setClauses.push(`target_quantity = $${paramIndex++}`);
            values.push(targetQuantity);
        }

        // 3. Handle hatchery tanks if provided
        if (Array.isArray(hatcheryTanks)) {
            // Get existing tanks to preserve them
            const existingTanks = (await client.query(
                'SELECT tank_id as "tankId", tank_name as "tankName", quantity FROM hatchery.hatchery_session_tanks WHERE session_id = $1',
                [id]
            )).rows;

            // Filter out any tanks that would be duplicates (same tankId)
            const newTanks = hatcheryTanks.filter(newTank =>
                !existingTanks.some(existing => existing.tankId === newTank.tankId)
            );

            // Add only the new tanks
            if (newTanks.length > 0) {
                await addTanksToSession(id, newTanks);
            }
        }

        // 4. Update session if there are any session fields to update
        if (setClauses.length > 0) {
            // Always update the updated_at timestamp
            setClauses.push(`updated_at = NOW()`);

            const updateQuery = `
        UPDATE hatchery.hatchery_sessions
        SET ${setClauses.join(', ')}
        WHERE id = $${paramIndex}
        RETURNING *
      `;
            values.push(id);

            await pool.query(updateQuery, values);
        }

        // Return the updated session with tanks
        return await getHatcherySessionByIdFromDB(id);
    } catch (error) {
        logger.error(`Error updating hatchery session ${id}:`, error);
        throw error;
    }
};

export const deleteHatcherySessionFromDB = async (id) => {
    try {
        const query = 'DELETE FROM hatchery.hatchery_sessions WHERE id = $1 RETURNING *';
        const result = await pool.query(query, [id]);
        return result.rowCount > 0;
    } catch (error) {
        logger.error(`Error deleting hatchery session ${id}:`, error);
        throw error;
    }
};

export const checkHatcheryTankExists = async (sessionId, tankId) => {
    try {
        const query = `SELECT 1 FROM hatchery.hatchery_session_tanks WHERE session_id = $1 AND tank_id = $2 LIMIT 1`;
        const result = await pool.query(query, [sessionId, tankId]);
        return result.rows.length > 0;
    } catch (error) {
        logger.error(`Error checking if hatchery tank exists: ${error.message}`);
        throw error;
    }
};

export const createHatcheryTank = async (tankId, tankName, sessionId, quantity) => {
    try {
        const query = `
      INSERT INTO hatchery.hatchery_session_tanks (tank_id, tank_name, session_id, quantity)
      VALUES ($1, $2, $3, $4)
      RETURNING *
    `;
        const result = await pool.query(query, [tankId, tankName, sessionId, quantity]);
        return result.rows[0];
    } catch (error) {
        logger.error(`Error creating hatchery tank: ${error.message}`);
        throw error;
    }
};

export const updateHatcheryTankQuantityFromReadings = async (tankId, sessionId) => {
    try {
        console.log(`Updating quantity for tank ${tankId} in session ${sessionId}`);

        // Sum all quantities from readings for this specific tank in this session
        const sumQuery = `
            SELECT COALESCE(SUM(quantity), 0) as total_quantity
            FROM hatchery.hatchery_session_readings
            WHERE session_id = $1
        `;
        const sumResult = await pool.query(sumQuery, [sessionId]);
        const totalQuantityFromReadings = parseFloat(sumResult.rows[0].total_quantity);

        console.log(`Total quantity from readings for tank ${tankId} in session ${sessionId}: ${totalQuantityFromReadings}`);

        // Update the tank quantity to match the total from readings
        const updateQuery = `
            UPDATE hatchery.hatchery_session_tanks 
            SET quantity = $3, updated_at = NOW()
            WHERE session_id = $1 AND tank_id = $2
            RETURNING *
        `;
        const result = await pool.query(updateQuery, [sessionId, tankId, totalQuantityFromReadings]);

        if (result.rows.length === 0) {
            throw new Error(`Hatchery tank with ID ${tankId} in session ${sessionId} not found`);
        }

        return result.rows[0];
    } catch (error) {
        logger.error(`Error updating hatchery tank quantity from readings: ${error.message}`);
        throw error;
    }
};

export const updateHatcheryTankSurvivalQuantity = async (tankTransferId, quantity) => {
    try {
        console.log(`🔍 DEBUG: updateHatcheryTankSurvivalQuantity called with tankTransferId: ${tankTransferId}, quantity: ${quantity}`);
        
        // First, let's see what readings exist for this tank transfer
        const readingsQuery = `
            SELECT id, quantity, created_at
            FROM hatchery.hatchery_session_readings
            WHERE tank_transfer_id = $1
            ORDER BY created_at
        `;
        const readingsResult = await pool.query(readingsQuery, [tankTransferId]);
        console.log(`📊 DEBUG: Found ${readingsResult.rows.length} readings for tankTransferId ${tankTransferId}:`, readingsResult.rows);
        
        // Recalculate batch's survived_quantity from all readings across ALL tank transfers for this batch
        const updateQuery = `
            UPDATE hatchery.batches b
            SET survived_quantity = (
                SELECT COALESCE(SUM(hsr.quantity), 0)
                FROM hatchery.hatchery_session_readings hsr
                JOIN hatchery.tank_transfers tt ON hsr.tank_transfer_id = tt.id
                WHERE tt.batch_id = b.id
            )
            WHERE b.id = (
                SELECT tt.batch_id
                FROM hatchery.tank_transfers tt
                WHERE tt.id = $1
                LIMIT 1
            )
            RETURNING b.id, b.survived_quantity;
        `;
        const result = await pool.query(updateQuery, [tankTransferId]);

        if (result.rowCount === 0) {
            console.log(`❌ DEBUG: No batch found for tankTransferId: ${tankTransferId}`);
            logger.warn(`No batch found for tankTransferId: ${tankTransferId}`);
            return null;
        }
        
        console.log(`✅ DEBUG: Batch survival quantity updated:`, result.rows[0]);
        return result.rows[0];
    } catch (error) {
        console.log(`❌ DEBUG: Error in updateHatcheryTankSurvivalQuantity:`, error.message);
        logger.error(`Error updating batch survival quantity: ${error.message}`);
        throw error;
    }
};      