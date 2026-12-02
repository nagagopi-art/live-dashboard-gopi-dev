import 'dotenv/config';
import { processAeratorHourlyAggregationsBackfill } from './cron/aerator-aggregations.js';

const run = async () => {
    try {
        console.log('Starting aerator hourly aggregations backfill job...');
        await processAeratorHourlyAggregationsBackfill();
        console.log('Done.');
        process.exit(0);
    } catch (error) {
        console.error('Error:', error);
        process.exit(1);
    }
}

// run();
