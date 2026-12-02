#!/usr/bin/env node

/**
 * Script to run the runPumpmonESessionsJob
 * This script aggregates water pump amp session data incrementally
 *
 * Usage: node scripts/run-aggregate-waterpump-amp-sessions.js
 */

import 'dotenv/config';
import { logger } from '../interfaces/logger.js';
import { runPumpmonESessionsJob } from '../interfaces/db/aggregation_functions/pumpmon_e_sessions.js';

const main = async () => {
    try {
        console.log(`Starting runPumpmonESessionsJob...`);
        console.log(`Execution time: ${new Date().toISOString()}`);

        await runPumpmonESessionsJob();

        console.log(`\n🎉 runPumpmonESessionsJob completed successfully`);
        process.exit(0);
    } catch (error) {
        console.error('❌ Error running runPumpmonESessionsJob:', error.message);
        logger.error(`runPumpmonESessionsJob failed: ${error.message}`, { error: error.stack });
        process.exit(1);
    }
};

process.on('uncaughtException', (error) => {
    console.error('❌ Uncaught Exception:', error.message);
    logger.error(`Uncaught Exception in runAggregateWaterpumpAmpSessionsJob script: ${error.message}`, { error: error.stack });
    process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
    console.error('❌ Unhandled Rejection at:', promise, 'reason:', reason);
    logger.error(`Unhandled Rejection in runAggregateWaterpumpAmpSessionsJob script: ${reason}`, { promise, reason });
    process.exit(1);
});

main();
