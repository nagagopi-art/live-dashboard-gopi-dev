import 'dotenv/config';
import { pool } from '../interfaces/db/db_context.js';

const START_DATE = '2026-09-26';
const END_DATE = '2026-09-28';

async function run() {
    const sql = `
        WITH daily AS (
            SELECT
                farm_id,
                pond_id,
                pond_name,
                date,
                SUM(dispensed_feed) AS day_dispensed
            FROM iot.feeder_readings_timewise_agg_sync
            WHERE date >= $1 AND date <= $2
            GROUP BY farm_id, pond_id, pond_name, date
        ),
        pond_days AS (
            SELECT
                farm_id,
                pond_id,
                pond_name,
                COUNT(DISTINCT CASE WHEN day_dispensed > 0 THEN date END) AS active_days
            FROM daily
            GROUP BY farm_id, pond_id, pond_name
        )
        SELECT
            COALESCE(NULLIF(TRIM(f.farm_name), ''), pd.farm_id) AS "farmName",
            pd.pond_name AS "pondName",
            pd.active_days AS "activeDays",
            CASE WHEN pd.active_days >= 3 THEN 'Active' ELSE 'Inactive' END AS "status"
        FROM pond_days pd
        LEFT JOIN support.farms f ON f.farm_id = pd.farm_id
        ORDER BY "farmName", pd.pond_name;
    `;
    const result = await pool.query(sql, [START_DATE, END_DATE]);
    console.log(JSON.stringify(result.rows, null, 2));
    console.log(`\nTotal ponds: ${result.rows.length}`);
    console.log(`Active: ${result.rows.filter(r => r.status === 'Active').length}`);
    console.log(`Inactive: ${result.rows.filter(r => r.status === 'Inactive').length}`);
    process.exit(0);
}

run().catch(err => {
    console.error(err);
    process.exit(1);
});
