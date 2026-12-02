import { logger } from '../logger.js';
import { pool } from './db_context.js';

export const upsertPondDailyFeedToDB = async (records) => {
    try {
        const seen = new Map();
        for (const r of records) seen.set(`${r.pondId}_${r.date}`, r);
        const deduped = [...seen.values()];

        const farmIds = deduped.map(r => r.farmId ?? null);
        const pondIds = deduped.map(r => r.pondId);
        const dates = deduped.map(r => r.date);
        const adjustedFeeds = deduped.map(r => r.adjustedFeed);

        const sql = `
            INSERT INTO iot.pond_daily_feed (farm_id, pond_id, date, adjusted_feed, created_at, updated_at)
            SELECT farm_id, pond_id, date, adjusted_feed, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
            FROM unnest($1::varchar[], $2::varchar[], $3::date[], $4::numeric[]) AS t(farm_id, pond_id, date, adjusted_feed)
            ON CONFLICT ON CONSTRAINT unique_pond_date
            DO UPDATE SET
                adjusted_feed = EXCLUDED.adjusted_feed,
                updated_at = CURRENT_TIMESTAMP
            RETURNING id, farm_id AS "farmId", pond_id AS "pondId", cast(date as varchar) AS date,
                      adjusted_feed AS "adjustedFeed", created_at AS "createdAt", updated_at AS "updatedAt"
        `;
        const result = await pool.query(sql, [farmIds, pondIds, dates, adjustedFeeds]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getPondDailyFeedByPondIdsFromDB = async (pondIds, startDate, endDate) => {
    try {
        if (!pondIds || pondIds.length === 0) return [];
        const sql = `
            SELECT pond_id AS "pondId", cast(date as varchar) AS date,
                   adjusted_feed AS "adjustedFeed"
            FROM iot.pond_daily_feed
            WHERE pond_id = ANY($1::varchar[]) AND date BETWEEN $2 AND $3
        `;
        const result = await pool.query(sql, [pondIds, startDate, endDate]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getPondDailyFeedFromDB = async (pondId, farmId, startDate, endDate) => {
    try {
        let sql = `
            SELECT id, farm_id AS "farmId", pond_id AS "pondId", cast(date as varchar) AS date,
                   adjusted_feed AS "adjustedFeed"
            FROM iot.pond_daily_feed
            WHERE pond_id = $1 AND date BETWEEN $2 AND $3
            ORDER BY date
        `;
        let params = [pondId, startDate, endDate];

        if (!pondId && farmId) {
            sql = `
                SELECT id, farm_id AS "farmId", pond_id AS "pondId", cast(date as varchar) AS date,
                       adjusted_feed AS "adjustedFeed"
                FROM iot.pond_daily_feed
                WHERE farm_id = $1 AND date BETWEEN $2 AND $3
                ORDER BY date
            `;
            params = [farmId, startDate, endDate];
        }

        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
