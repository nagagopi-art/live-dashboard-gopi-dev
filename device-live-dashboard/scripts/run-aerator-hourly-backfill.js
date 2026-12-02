#!/usr/bin/env node

import 'dotenv/config';
import { logger } from '../interfaces/logger.js';
import { processAeratorHourlyAggregationsBackfill } from '../workers/cron/aerator-aggregations.js';

const TIMEZONE = 'America/Guayaquil';

const main = async () => {
    try {
        console.log(`Starting aerator hourly backfill for timezone: ${TIMEZONE}`);
        console.log(`Execution time: ${new Date().toISOString()}`);

        await processAeratorHourlyAggregationsBackfill(TIMEZONE);

        console.log(`Backfill completed successfully for ${TIMEZONE}`);
        process.exit(0);
    } catch (error) {
        console.error('Error running aerator hourly backfill:', error.message);
        logger.error(`Aerator hourly backfill failed: ${error.message}`, { error: error.stack });
        process.exit(1);
    }
};

process.on('uncaughtException', (error) => {
    console.error('Uncaught Exception:', error.message);
    process.exit(1);
});

process.on('unhandledRejection', (reason) => {
    console.error('Unhandled Rejection:', reason);
    process.exit(1);
});

// main();
