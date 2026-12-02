#!/usr/bin/env node

/**
 * Script to run the runPumpmonGallonToleranceAggNewJob
 * This script aggregates water pump gallon tolerance agg new data incrementally
 *
 * Usage: node scripts/pump-gallon-tolerance-agg-new-runner.js
 */

import 'dotenv/config';
import { logger } from '../interfaces/logger.js';
import { runPumpmonGallonToleranceAggNewJob } from '../interfaces/db/aggregation_functions/water_pump_consemption_sessions.js';

const main = async () => {
    try {
        console.log(`Starting runPumpmonGallonToleranceAggNewJob...`);
        console.log(`Execution time: ${new Date().toISOString()}`);

        await runPumpmonGallonToleranceAggNewJob();

        console.log(`\n🎉 runPumpmonGallonToleranceAggNewJob completed successfully`);
        process.exit(0);
    } catch (error) {
        console.error('❌ Error running runPumpmonGallonToleranceAggNewJob:', error.message);
        logger.error(`runPumpmonGallonToleranceAggNewJob failed: ${error.message}`, { error: error.stack });
        process.exit(1);
    }
};

process.on('uncaughtException', (error) => {
    console.error('❌ Uncaught Exception:', error.message);
    logger.error(`Uncaught Exception in runPumpmonGallonToleranceAggNewJob script: ${error.message}`, { error: error.stack });
    process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
    console.error('❌ Unhandled Rejection at:', promise, 'reason:', reason);
    logger.error(`Unhandled Rejection in runPumpmonGallonToleranceAggNewJob script: ${reason}`, { promise, reason });
    process.exit(1);
});

// main();
