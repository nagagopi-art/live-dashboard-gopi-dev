import { logger } from '../../../interfaces/logger.js';
import { pool } from '../../../interfaces/db/db_context.js';
import { getLatestNettingAbwDocByPondIds } from '../../../interfaces/db/processing-plant/pond-abw-doc.js';

export const GRADE_ORDER = ['10/20', '20/30', '30/40', '40/50', '50/60', '60/70', '70/80', '80/100', '100/140', '100/200'];

const buildMultiWindowClauseTz = (windows, columnExpr, paramStartIdx) => {
    const parts = [];
    const params = [];
    let idx = paramStartIdx;
    for (const w of windows) {
        parts.push(`(${columnExpr} >= $${idx} AND ${columnExpr} < $${idx + 1})`);
        params.push(w.start, w.end);
        idx += 2;
    }
    return { fragment: `(${parts.join(' OR ')})`, params };
};

const buildMultiWindowClauseEpochSec = (utcWindows, columnExpr, paramStartIdx) => {
    const parts = [];
    const params = [];
    let idx = paramStartIdx;
    for (const w of utcWindows) {
        parts.push(`(${columnExpr} >= $${idx}::bigint AND ${columnExpr} < $${idx + 1}::bigint)`);
        params.push(Math.floor(w.start.getTime() / 1000), Math.floor(w.end.getTime() / 1000));
        idx += 2;
    }
    return { fragment: `(${parts.join(' OR ')})`, params };
};
export const getPPReportData = async (farmId, utcWindows) => {
    try {
        const buildTstzRangeOverlapClause = (windows, lowerExpr, upperExpr, paramStartIdx) => {
            const parts = [];
            const params = [];
            let idx = paramStartIdx;
            for (const w of windows) {
                parts.push(`(tstzrange(${lowerExpr}, ${upperExpr}, '[)') && tstzrange($${idx}::timestamptz, $${idx + 1}::timestamptz, '[)'))`);
                params.push(w.start, w.end);
                idx += 2;
            }
            return { fragment: `(${parts.join(' OR ')})`, params };
        };

        const pondsClause = buildMultiWindowClauseEpochSec(utcWindows, 'pr.epoch', 2);
        const pondsSql = `
            SELECT COALESCE(ARRAY_AGG(DISTINCT hp.pond_id) FILTER (WHERE hp.pond_id IS NOT NULL), '{}') AS pond_ids
            FROM processing_plant.packing_readings pr
            JOIN processing_plant.packing_sessions ps      ON ps.id = pr.session_id
            LEFT JOIN processing_plant.harvest_planning hp ON hp.id = ps.harvest_planning_id
            WHERE ($1::text IS NULL OR hp.farm_id = $1 OR hp.farm_id IS NULL)
              AND ${pondsClause.fragment}
        `;
        const pondsParams = [farmId, ...pondsClause.params];

        const biomassClause = buildMultiWindowClauseEpochSec(utcWindows, 'pr.epoch', 2);
        const overlapClause = buildTstzRangeOverlapClause(
            utcWindows,
            'aw.start_time',
            'COALESCE(aw.end_time, now())',
            2 + biomassClause.params.length
        );
        const biomassSql = `
            WITH active_windows AS (
                SELECT
                    harvest_planning_id,
                    MAX(CASE WHEN status = 'acknowledged' AND updated_status = 'activeHarvest' THEN created_at END) AS start_time,
                    MAX(CASE WHEN status = 'activeHarvest' AND updated_status = 'completed'    THEN created_at END) AS end_time
                FROM processing_plant.planning_status_logs
                WHERE harvest_planning_id IS NOT NULL
                GROUP BY harvest_planning_id
            ),
            eligible_harvests AS (
                SELECT aw.harvest_planning_id
                FROM active_windows aw
                WHERE aw.start_time IS NOT NULL
                  AND ${overlapClause.fragment}
            )
            SELECT COALESCE(SUM(pr.weight), 0)::float8 / 1000000.0 AS total_biomass
            FROM processing_plant.packing_readings pr
            JOIN processing_plant.packing_sessions ps ON ps.id = pr.session_id
            JOIN processing_plant.harvest_planning hp ON hp.id = ps.harvest_planning_id
            JOIN eligible_harvests eh ON eh.harvest_planning_id = hp.id
            WHERE ($1::text IS NULL OR hp.farm_id = $1)
              AND ${biomassClause.fragment}
        `;
        const biomassParams = [farmId, ...biomassClause.params, ...overlapClause.params];

        const gradeClause = buildMultiWindowClauseEpochSec(utcWindows, 'pr.epoch', 1);
        const gradeSql = `
            SELECT
                g.grade AS grade,
                COALESCE(SUM(pr.weight), 0)::float8 / 1000.0 AS kgs
            FROM processing_plant.packing_readings pr
            JOIN processing_plant.packing_sessions ps ON ps.id = pr.session_id
            JOIN processing_plant.grades g ON g.id = ps.grade_id
            WHERE ${gradeClause.fragment}
            GROUP BY g.grade
        `;
        const gradeParams = [...gradeClause.params];

        const qualityClause = buildMultiWindowClauseEpochSec(utcWindows, 'pr.epoch', 1);
        const qualitySql = `
            SELECT
                ps.quality AS quality,
                COALESCE(SUM(pr.weight), 0)::float8 / 1000.0 AS kgs
            FROM processing_plant.packing_readings pr
            JOIN processing_plant.packing_sessions ps ON ps.id = pr.session_id
            WHERE ${qualityClause.fragment}
              AND ps.quality IS NOT NULL
              AND ps.quality <> ''
            GROUP BY ps.quality
        `;
        const qualityParams = [...qualityClause.params];

        const truckEpochClause = buildMultiWindowClauseEpochSec(utcWindows, 'pr.epoch', 1);
        const truckSql = `
            WITH contributing_harvests AS (
                SELECT DISTINCT ps.harvest_planning_id
                FROM processing_plant.packing_readings pr
                JOIN processing_plant.packing_sessions ps ON ps.id = pr.session_id
                WHERE ${truckEpochClause.fragment}
                  AND ps.harvest_planning_id IS NOT NULL
            )
            SELECT
                COUNT(*)::int                                       AS sent,
                COUNT(*) FILTER (WHERE t.status = 'completed')::int AS received
            FROM processing_plant.trips t
            JOIN contributing_harvests ch ON ch.harvest_planning_id = t.harvest_planning_id
        `;
        const truckParams = [...truckEpochClause.params];

        const [pondsRes, biomassRes, gradeRes, qualityRes, truckRes] = await Promise.all([
            pool.query(pondsSql,   pondsParams),
            pool.query(biomassSql, biomassParams),
            pool.query(gradeSql,   gradeParams),
            pool.query(qualitySql, qualityParams),
            pool.query(truckSql,   truckParams),
        ]);

        const ponds = pondsRes.rows[0] || {};
        const biomass = biomassRes.rows[0] || {};
        const pondIds = Array.isArray(ponds.pond_ids) ? ponds.pond_ids : [];
        const grades = {};
        for (const g of GRADE_ORDER) grades[g] = 0;
        for (const row of gradeRes.rows) grades[row.grade] = Number(row.kgs) || 0;

        const qualities = {};
        for (const row of qualityRes.rows) {
            const key = (row.quality ?? '').toString().trim();
            if (key) qualities[key] = Number(row.kgs) || 0;
        }

        const trucks = truckRes.rows[0] || { sent: 0, received: 0 };
        const sent = Number(trucks.sent) || 0;
        const received = Number(trucks.received) || 0;
        const pending = Math.max(sent - received, 0);
        let avgAbw = 0;
        let avgDoc = 0;
        if (pondIds.length > 0) {
            const nettingRows = await getLatestNettingAbwDocByPondIds(pondIds);
            const abwValues = nettingRows.map(r => Number(r.abw)).filter(v => Number.isFinite(v) && v > 0);
            const docValues = nettingRows.map(r => Number(r.doc)).filter(v => Number.isFinite(v) && v > 0);
            if (abwValues.length > 0) avgAbw = abwValues.reduce((a, b) => a + b, 0) / abwValues.length;
            if (docValues.length > 0) avgDoc = docValues.reduce((a, b) => a + b, 0) / docValues.length;
        }

        return {
            pondsHarvested:  pondIds.length,
            totalBiomass:    Number(biomass.total_biomass)   || 0,
            avgAbw,
            avgDoc,
            grades,
            qualities,
            trucksSent:     sent,
            trucksReceived: received,
            trucksPending:  pending,
        };
    } catch (error) {
        logger.error(`[PPReport] getPPReportData failed for farm ${farmId || 'ALL'}: ${error.message}`);
        throw error;
    }
};
