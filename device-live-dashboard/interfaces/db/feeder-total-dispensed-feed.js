// Data access for the sector-grouped total-dispensed-feed Excel report
// (see api/feeder-hourly-dispensed-feed.js GET /excel-total).
//
// Grain: one row per pond per calendar date -- kg dispensed that day, summed
// straight off iot.feeder_readings_timewise_agg_sync (a date-grain table
// upserted by workers/interfaces/db/truck-feed.js and the feed-dispense job;
// see interfaces/db/reports.js getFeedDispenseReportDataFromDB for the same
// table used per-date). The caller sums these into each pond's range total,
// so both the day-wise columns and the total reconcile from one query.
// Pond/sector identity and hierarchy are Neo4j-sourced
// (feeder-hourly-dispensed-feed-graph.js); only the kg figures come from here.
import { logger } from '../logger.js';
import { pool } from './db_context.js';

export const getDailyDispensedFeedByPondsFromDB = async (pondIds, startDate, endDate) => {
    try {
        const sql = `
            SELECT
                pond_id AS "pondId",
                date::text AS "date",
                SUM(dispensed_feed)::float8 AS "totalDispensedFeed"
            FROM iot.feeder_readings_timewise_agg_sync
            WHERE pond_id = ANY($1)
              AND date >= $2::date
              AND date <= $3::date
            GROUP BY pond_id, date
            ORDER BY pond_id, date
        `;
        const result = await pool.query(sql, [pondIds, startDate, endDate]);
        return result.rows;
    } catch (error) {
        logger.error(`getDailyDispensedFeedByPondsFromDB failed: ${error.message}`);
        throw error;
    }
};
