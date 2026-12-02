#!/usr/bin/env node

/**
 * Script to update all hatchery batch survival quantities based on hatchery_session_readings
 * This script recalculates survived_quantity for all batches from their associated readings
 *
 * Usage: node scripts/update-hatchery-batch-survival-quantities.js
 */

import 'dotenv/config';
import { pool } from '../interfaces/db/db_context.js';
import { logger } from '../interfaces/logger.js';

const updateAllHatcheryBatchSurvivalQuantities = async () => {
    try {
        console.log('🔄 Starting update of all hatchery batch survival quantities...');

        // First, let's see how many batches and readings we have
        const statsQuery = `
            SELECT
                (SELECT COUNT(*) FROM hatchery.batches) as total_batches,
                (SELECT COUNT(*) FROM hatchery.hatchery_session_readings) as total_readings,
                (SELECT COUNT(DISTINCT tt.batch_id)
                 FROM hatchery.hatchery_session_readings hsr
                 JOIN hatchery.tank_transfers tt ON hsr.tank_transfer_id = tt.id) as batches_with_readings
        `;
        const statsResult = await pool.query(statsQuery);
        const stats = statsResult.rows[0];
        console.log(`📊 Stats: ${stats.total_batches} total batches, ${stats.total_readings} total readings, ${stats.batches_with_readings} batches with readings`);

        // Update all batches with their survival quantities calculated from readings
        const updateQuery = `
            UPDATE hatchery.batches b
            SET survived_quantity = sub.total_quantity
            FROM (
                SELECT tt.batch_id, COALESCE(SUM(hsr.quantity), 0) AS total_quantity
                FROM hatchery.hatchery_session_readings hsr
                JOIN hatchery.tank_transfers tt ON hsr.tank_transfer_id = tt.id
                GROUP BY tt.batch_id
            ) sub
            WHERE b.id = sub.batch_id
            RETURNING b.id, b.survived_quantity;
        `;

        const result = await pool.query(updateQuery);
        console.log(`✅ Updated ${result.rowCount} batches with new survival quantities.`);

        // Log some sample results
        if (result.rows.length > 0) {
            console.log(`📋 Sample updated batches:`, result.rows.slice(0, 5));
        }

        return result.rows;
    } catch (error) {
        console.log(`❌ Error in updateAllHatcheryBatchSurvivalQuantities:`, error.message);
        logger.error(`Error updating all hatchery batch survival quantities: ${error.message}`);
        throw error;
    }
};

const main = async () => {
    try {
        console.log(`🚀 Starting update-hatchery-batch-survival-quantities script...`);
        console.log(`Execution time: ${new Date().toISOString()}`);

        await updateAllHatcheryBatchSurvivalQuantities();

        console.log(`\n🎉 All hatchery batch survival quantities updated successfully`);
        process.exit(0);
    } catch (error) {
        console.error('❌ Error running update-hatchery-batch-survival-quantities script:', error.message);
        logger.error(`update-hatchery-batch-survival-quantities script failed: ${error.message}`, { error: error.stack });
        process.exit(1);
    }
};

process.on('uncaughtException', (error) => {
    console.error('❌ Uncaught Exception:', error.message);
    logger.error(`Uncaught Exception in update-hatchery-batch-survival-quantities script: ${error.message}`, { error: error.stack });
    process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
    console.error('❌ Unhandled Rejection at:', promise, 'reason:', reason);
    logger.error(`Unhandled Rejection in update-hatchery-batch-survival-quantities script: ${reason}`, { promise, reason });
    process.exit(1);
});

// main();
