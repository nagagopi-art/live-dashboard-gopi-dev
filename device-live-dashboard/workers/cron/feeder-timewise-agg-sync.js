import 'dotenv/config';
import { pool } from "../../interfaces/db/db_context.js";

export const syncFeederReadings = async () => {
  const client = await pool.connect();
  try {
    console.log('Starting feeder readings sync');

    await client.query('TRUNCATE TABLE iot.feeder_readings_timewise_agg_sync');
    console.log('Truncated sync table');

    const batchSize = 10000;
    let offset = 0;
    let totalInserted = 0;

    while (true) {
      const insertQuery = `
        INSERT INTO iot.feeder_readings_timewise_agg_sync (
          tenant_id, farm_id, pond_id, pond_name, feeder_location_id, feed_type,
          dispensed_feed, total_feed, date, slot_id, mode, zone_id,
          mode_start_time, mode_end_time, schedule_start_time, schedule_end_time,
          created_at, updated_at
        )
        SELECT
          tenant_id, farm_id, pond_id, pond_name, feeder_location_id, feed_type,
          dispensed_feed, total_feed, date, slot_id, mode, zone_id,
          mode_start_time, mode_end_time, schedule_start_time, schedule_end_time,
          created_at, updated_at
        FROM iot.feeder_readings_timewise_agg
        LIMIT ${batchSize} OFFSET ${offset};
      `;

      const result = await client.query(insertQuery);
      const inserted = result.rowCount;

      if (inserted === 0) break;

      totalInserted += inserted;
      console.log(`Inserted ${inserted} records (total: ${totalInserted})`);

      offset += batchSize;
    }

    console.log(`Bulk sync completed. Total inserted: ${totalInserted} records`);
  } catch (error) {
    console.error(`Error in feeder readings sync: ${error.message}`, error);
    throw error;
  } finally {
    client.release();
    console.log('DB connection released');
  }
};

// syncFeederReadings();