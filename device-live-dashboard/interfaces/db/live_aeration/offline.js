import { pool } from '../db_context.js';

// Currently-offline aerator count per pond, from iot.aerator_sessions
// (maintained every 15 min by computeAeratorSessionsJob -- see
// aggregations/aerator-offline-sessions-view.sql).
//
// Returns only ponds with at least one offline aerator. The caller compares
// offlineCount against the installed aerator count from the Neo4j aerator tree
// to decide whether the whole pond is down ("1 offline starter"), rather than
// joining iot.aerator_lr here -- Neo4j is the master for the hierarchy.
export const getOngoingAeratorOfflineCountsByFarmIdFromDB = async (farmId, pondIds = []) => {
    try {
        const sql = `
            SELECT
                pond_id                            AS "pondId",
                COUNT(DISTINCT location_id)::int   AS "offlineCount"
            FROM iot.aerator_sessions
            WHERE is_ongoing = true
              AND farm_id = $1::varchar
              AND pond_id IS NOT NULL
              AND ($2::varchar[] IS NULL OR pond_id = ANY($2::varchar[]))
            GROUP BY pond_id
        `;
        const result = await pool.query(sql, [farmId, pondIds.length ? pondIds : null]);
        return result.rows;
    } catch (error) {
        throw error;
    }
};
