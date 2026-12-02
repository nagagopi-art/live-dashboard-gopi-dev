#!/usr/bin/env node

import 'dotenv/config';
import { logger } from '../interfaces/logger.js';
import { backfillFeederHourlyModeFeedJob } from '../workers/cron/sensor.js';

const MONTHS = 3;

const main = async () => {
    try {
        console.log(`Starting feeder hourly mode feed backfill: trailing ${MONTHS} months, all farm timezones`);
        console.log(`Execution time: ${new Date().toISOString()}`);

        await backfillFeederHourlyModeFeedJob(MONTHS);

        console.log('Backfill completed successfully');
        process.exit(0);
    } catch (error) {
        console.error('Error running feeder hourly mode feed backfill:', error.message);
        logger.error(`Feeder hourly mode feed backfill failed: ${error.message}`, { error: error.stack });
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
