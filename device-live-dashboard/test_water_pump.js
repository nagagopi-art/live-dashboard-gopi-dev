import 'dotenv/config';
import { runAggerateWaterpumpReadingsJobInLitres } from './interfaces/db/water_pump_sensor.js';

async function testWaterPumpAggregation() {
    try {
        console.log('Starting water pump session aggregation test...');
        await runAggerateWaterpumpReadingsJobInLitres();
        console.log('Water pump session aggregation completed successfully!');
    } catch (error) {
        console.error('Error during water pump aggregation:', error);
        process.exit(1);
    }
}

// Run the test
// testWaterPumpAggregation();
