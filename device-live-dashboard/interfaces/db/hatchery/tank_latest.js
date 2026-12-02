import { pool } from '../db_context.js';
import { logger } from '../../logger.js';

export const getLatestTankDataFromDB = async (tankId) => {
    try {
        const filterOne = tankId !== undefined && tankId !== null && tankId !== '';
        const baseCte = filterOne
            ? `base AS (SELECT $1::varchar AS tank_id, NULL::varchar AS tank_name)`
            : `base AS (
                    SELECT tank_id, MAX(tank_name) AS tank_name
                    FROM (
                        SELECT tank_id, tank_name FROM hatchery.pop_count
                        UNION ALL SELECT tank_id, tank_name FROM hatchery.tank_transfers
                        UNION ALL SELECT tank_id, tank_name FROM hatchery.feed_usage
                        UNION ALL SELECT tank_id, tank_name FROM hatchery.water_quality
                    ) u
                    WHERE tank_id IS NOT NULL
                    GROUP BY tank_id
               )`;

        const { rows } = await pool.query(`
            WITH ${baseCte}
            SELECT
                base.tank_id       AS "tankId",
                base.tank_name     AS "tankName",
                -- Latest population count
                pc.quantity        AS "popCount",
                pc.date            AS "popCountDate",
                -- Current stocking (latest active transfer)
                st.quantity        AS "stocking",
                st.available_quantity AS "availableQuantity",
                st.stocking_date   AS "stockingDate",
                -- Feed dispensed on the tank's most recent feed_usage day
                fd.total_feed      AS "feedDispensed",
                fd.feed_date       AS "feedDispensedDate",
                -- Latest water quality (pH + ammonia share one row)
                wq.ph_am           AS "phAm",
                wq.ph_pm           AS "phPm",
                wq.ammonia_am      AS "ammoniaAm",
                wq.ammonia_pm      AS "ammoniaPm",
                wq.date            AS "waterQualityDate"
            FROM base
            LEFT JOIN LATERAL (
                SELECT quantity, TO_CHAR(date, 'YYYY-MM-DD') AS date
                FROM hatchery.pop_count
                WHERE tank_id = base.tank_id
                ORDER BY date DESC, created_at DESC
                LIMIT 1
            ) pc ON TRUE
            LEFT JOIN LATERAL (
                SELECT quantity, available_quantity, TO_CHAR(stocking_date, 'YYYY-MM-DD') AS stocking_date
                FROM hatchery.tank_transfers
                WHERE tank_id = base.tank_id AND is_active = true
                ORDER BY created_at DESC
                LIMIT 1
            ) st ON TRUE
            LEFT JOIN LATERAL (
                SELECT SUM(quantity_used) AS total_feed, TO_CHAR(date, 'YYYY-MM-DD') AS feed_date
                FROM hatchery.feed_usage
                WHERE tank_id = base.tank_id
                  AND date = (SELECT MAX(date) FROM hatchery.feed_usage WHERE tank_id = base.tank_id)
                GROUP BY date
            ) fd ON TRUE
            LEFT JOIN LATERAL (
                SELECT ph_am, ph_pm, ammonia_am, ammonia_pm, TO_CHAR(date, 'YYYY-MM-DD') AS date
                FROM hatchery.water_quality
                WHERE tank_id = base.tank_id
                ORDER BY date DESC
                LIMIT 1
            ) wq ON TRUE
            ORDER BY base.tank_name, base.tank_id
        `, filterOne ? [tankId] : []);

        // Single-tank request -> one object (or null); all-tanks -> full array.
        return filterOne ? (rows[0] || null) : rows;
    } catch (error) {
        logger.error(`getLatestTankDataFromDB: ${error.message}`);
        throw error;
    }
};
