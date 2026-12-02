import { pool } from '../db_context.js';

export async function getMasterDataCountsFromDB() {
    const query = `
        SELECT
            (SELECT COUNT(*) FROM hatchery.chemicals) AS chemicals_count,
            (SELECT COUNT(*) FROM hatchery.probiotics) AS probiotics_count,
            (SELECT COUNT(*) FROM hatchery.brands) AS brands_count,
            (SELECT COUNT(*) FROM hatchery.feed_types) AS feed_types_count,
            (SELECT COUNT(*) FROM hatchery.uom) AS uom_count
    `;
    const result = await pool.query(query);
    return result.rows[0];
}
