import { logger } from "../../logger.js";
import { pool } from "../db_context.js";

export const insertLotTubsBulkToDB = async ({ harvestPlanningId, tripId, tubEntries }) => {
    // tubEntries: Array<{ tubId, tubNumber, remarks, additionalremarks, no_of_shrimps_taken, no_of_soft_pieces }>
    if (!Array.isArray(tubEntries) || !harvestPlanningId || !tripId) {
        throw new Error("Missing required fields for lot_tubs bulk insert");
    }

    // Helper: Calculate soft pieces percentage
    const calculateSoftPiecesPercentage = (shrimps, softPieces) => {
        return (typeof shrimps === 'number' && typeof softPieces === 'number' && shrimps > 0)
            ? (softPieces / shrimps) * 100
            : null;
    };

    try {
        const values = [];
        const params = [];
        let idx = 1;
        for (const entry of tubEntries) {
            const soft_pieces_percentage = calculateSoftPiecesPercentage(
                entry.no_of_shrimps_taken,
                entry.no_of_soft_pieces
            );

            // Convert remarks to JSON array if provided
            const remarksArray = entry.remarks
                ? (Array.isArray(entry.remarks) ? entry.remarks : [entry.remarks])
                : [];

            values.push(`($${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}::jsonb, $${idx++}, $${idx++}, $${idx++}, $${idx++}, now())`);
            params.push(
                harvestPlanningId,
                tripId,
                entry.tubId,
                entry.tubNumber,
                JSON.stringify(remarksArray),
                entry.additionalremarks || null,
                entry.no_of_shrimps_taken || null,
                entry.no_of_soft_pieces || null,
                soft_pieces_percentage
            );
        }
        const sql = `
            INSERT INTO processing_plant.lot_tubs (
                harvest_planning_id, trip_id, tub_id, tub_number, remarks, additionalremarks, no_of_shrimps_taken, no_of_soft_pieces, soft_pieces_percentage, created_at
            ) VALUES ${values.join(", ")}
            RETURNING id, harvest_planning_id, trip_id, tub_id, tub_number, remarks, additionalremarks, no_of_shrimps_taken, no_of_soft_pieces, soft_pieces_percentage, created_at;
        `;
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateLotTubsFieldsToDB = async (updates) => {
    // updates: Array<{ trip_id, tub_number, remarks?, additionalremarks?, no_of_shrimps_taken?, no_of_soft_pieces? }>
    if (!Array.isArray(updates) || updates.length === 0) {
        throw new Error("Missing required updates array");
    }

    // Helper: Calculate soft pieces percentage
    const calculateSoftPiecesPercentage = (shrimps, softPieces) => {
        return (typeof shrimps === 'number' && typeof softPieces === 'number' && shrimps > 0)
            ? (softPieces / shrimps) * 100
            : null;
    };

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const updatedRecords = [];

        for (const update of updates) {
            if (!update.trip_id || !update.tub_number) {
                throw new Error("Missing trip_id or tub_number in update");
            }

            // Get current values to calculate percentage if needed
            const currentResult = await client.query(
                `SELECT id, no_of_shrimps_taken, no_of_soft_pieces FROM processing_plant.lot_tubs WHERE trip_id = $1 AND tub_number = $2`,
                [update.trip_id, update.tub_number]
            );

            if (currentResult.rows.length === 0) {
                throw new Error(`Lot tub with trip_id ${update.trip_id} and tub_number ${update.tub_number} not found`);
            }

            const current = currentResult.rows[0];
            const lotTubId = current.id;
            const finalShrimps = update.no_of_shrimps_taken !== undefined ? update.no_of_shrimps_taken : current.no_of_shrimps_taken;
            const finalSoftPieces = update.no_of_soft_pieces !== undefined ? update.no_of_soft_pieces : current.no_of_soft_pieces;
            const soft_pieces_percentage = calculateSoftPiecesPercentage(finalShrimps, finalSoftPieces);

            // Convert remarks to JSON array if provided
            const remarksValue = update.remarks !== undefined
                ? JSON.stringify(Array.isArray(update.remarks) ? update.remarks : [update.remarks])
                : null;

            // Build dynamic UPDATE query
            const setClauses = [];
            const params = [];
            let paramIdx = 1;

            if (remarksValue !== null) {
                setClauses.push(`remarks = $${paramIdx++}::jsonb`);
                params.push(remarksValue);
            }
            if (update.additionalremarks !== undefined) {
                setClauses.push(`additionalremarks = $${paramIdx++}`);
                params.push(update.additionalremarks);
            }
            if (update.no_of_shrimps_taken !== undefined) {
                setClauses.push(`no_of_shrimps_taken = $${paramIdx++}`);
                params.push(update.no_of_shrimps_taken);
            }
            if (update.no_of_soft_pieces !== undefined) {
                setClauses.push(`no_of_soft_pieces = $${paramIdx++}`);
                params.push(update.no_of_soft_pieces);
            }

            // Always update soft_pieces_percentage and updated_at
            setClauses.push(`soft_pieces_percentage = $${paramIdx++}`);
            params.push(soft_pieces_percentage);
            setClauses.push(`updated_at = now()`);

            params.push(lotTubId);

            if (setClauses.length > 2) { // More than just percentage and updated_at
                const sql = `
                    UPDATE processing_plant.lot_tubs
                    SET ${setClauses.join(', ')}
                    WHERE id = $${paramIdx}
                    RETURNING id, harvest_planning_id, trip_id, tub_id, tub_number, remarks, additionalremarks, no_of_shrimps_taken, no_of_soft_pieces, soft_pieces_percentage, updated_at;
                `;
                const result = await client.query(sql, params);
                updatedRecords.push(result.rows[0]);
            }
        }

        await client.query('COMMIT');
        return updatedRecords;
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const updateLotTubsQc2StatusInDB = async (lotTubIds) => {
    const sql = `
        UPDATE processing_plant.lot_tubs
        SET qc2_status = true, updated_at = now()
        WHERE id = ANY($1::int[])
        RETURNING id, qc2_status;
    `;
    const result = await pool.query(sql, [lotTubIds]);
    return result.rows;
};

export const updateTruckCurrentTripAndPlan = async (truckId, tripId, planId) => {
    try {
        const sql = `
            UPDATE processing_plant.trucks
            SET current_trip_id = $1, current_plan_id = $2
            WHERE id = $3;
        `;
        await pool.query(sql, [tripId, planId, truckId]);
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateTubsCurrentTripAndPlan = async (tubIds, tripId, planId) => {
    if (!Array.isArray(tubIds) || tubIds.length === 0) return;
    try {
        const sql = `
            UPDATE processing_plant.tubs
            SET current_trip_id = $1, current_plan_id = $2
            WHERE id = ANY($3)
        `;
        await pool.query(sql, [tripId, planId, tubIds]);
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};


export const getLotTubsByTripId = async (tripId) => {
    try {
        const sql = `
            SELECT id, lot_id, trip_id, tub_id, tub_number, qc1_status, qc2_status, packing_style_id, to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS') AS "createdAt"
            FROM processing_plant.lot_tubs
            WHERE trip_id = $1
            ORDER BY id;
        `;
        const result = await pool.query(sql, [tripId]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
