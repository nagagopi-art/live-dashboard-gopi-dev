import { logger } from "../../logger.js";
import { pool } from "../db_context.js";

export async function insertPackingSessionToDB(payload) {
    const {
        harvest_planning_id,
        packing_type,
        kgs,
        grade_id,
        packing_area,
        quality,
        status
    } = payload;

    try {
        const sql = `
            INSERT INTO processing_plant.packing_sessions (
                harvest_planning_id,
                packing_type,
                kgs,
                grade_id,
                packing_area,
                quality,
                status,
                created_at,
                updated_at
            ) VALUES (
                $1, $2, $3, $4, $5, $6, $7, now(), now()
            )
            RETURNING
                id,
                harvest_planning_id AS "harvestPlanningId",
                packing_type AS "packingType",
                kgs,
                grade_id AS "gradeId",
                packing_area AS "packingArea",
                quality,
                status,
                created_at AS "createdAt",
                updated_at AS "updatedAt";
        `;

        const params = [
            harvest_planning_id,
            packing_type,
            kgs,
            grade_id,
            packing_area,
            quality,
            status
        ];

        const result = await pool.query(sql, params);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

// Update packing_type for all sessions belonging to a harvest plan
export async function updatePackingSessionTypeByHarvestPlan(harvestPlanningId, packingType) {
    try {
        const sql = `
            UPDATE processing_plant.packing_sessions
            SET moved_to = 1,
                updated_at = now()
            WHERE harvest_planning_id = $1 and packing_type = $2
            RETURNING id;
        `;
        const result = await pool.query(sql, [harvestPlanningId, packingType]);
        return result.rowCount;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export async function updatePackingSessionToDB(id, payload) {
    const {
        harvest_planning_id,
        packing_type,
        kgs,
        grade_id,
        packing_area,
        quality,
        status
    } = payload;

    try {
        const sql = `
            UPDATE processing_plant.packing_sessions
            SET
                harvest_planning_id = COALESCE($1, harvest_planning_id),
                packing_type = COALESCE($2, packing_type),
                kgs = COALESCE($3, kgs),
                grade_id = COALESCE($4, grade_id),
                packing_area = COALESCE($5, packing_area),
                quality = COALESCE($6, quality),
                status = COALESCE($7, status),
                updated_at = now()
            WHERE id = $8
            RETURNING
                id,
                harvest_planning_id AS "harvestPlanningId",
                packing_type AS "packingType",
                kgs,
                grade_id AS "gradeId",
                packing_area AS "packingArea",
                quality,
                status,
                updated_at AS "updatedAt";
        `;

        const params = [
            harvest_planning_id,
            packing_type,
            kgs,
            grade_id,
            packing_area,
            quality,
            status,
            id
        ];

        const result = await pool.query(sql, params);

        if (result.rows.length === 0) {
            throw new Error("Packing session not found");
        }

        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export async function getPackingSessionSummaryByLotFromDB(harvestPlanningId = null, packingType = null) {
    try {
        // If specific harvest_planning_id is provided, return single object
        if (harvestPlanningId) {
            return await getSingleLotSummary(harvestPlanningId, packingType);
        }

        // Otherwise, return array of all lots with is_packing_completed = false
        return await getAllLotsSummary(packingType);
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

async function getSingleLotSummary(harvestPlanningId, packingType = null) {
    try {
        let whereClause = `ps.harvest_planning_id = $1 
            AND EXISTS (
                SELECT 1 FROM processing_plant.harvest_planning hp 
                WHERE hp.id = ps.harvest_planning_id 
                AND hp.is_packing_completed = false
            )`;
        const params = [harvestPlanningId];

        if (packingType) {
            whereClause += ` AND EXISTS (
                SELECT 1 FROM processing_plant.lot_tubs lt
                JOIN processing_plant.packing_styles pst ON pst.id = lt.packing_style_id
                WHERE lt.harvest_planning_id = ps.harvest_planning_id
                AND LOWER(pst.packing_style) = LOWER($2)
            )`;
            params.push(packingType);
        }

        // Get grade-wise summary
        const gradeWiseSql = `
            SELECT
                ps.packing_type AS "packingType",
                g.grade AS "grade",
                ps.kgs AS "totalKgs",
                ps.total_boxes AS "weightEntries",
                ps.total_weight AS "totalNetWeight"
            FROM processing_plant.packing_sessions ps
            LEFT JOIN processing_plant.packing_readings pr 
                ON pr.session_id = ps.id
            LEFT JOIN processing_plant.grades g 
                ON ps.grade_id = g.id  
            WHERE ${whereClause}
            GROUP BY ps.id, ps.packing_type, g.grade, ps.kgs, ps.total_boxes, ps.total_weight
            ORDER BY ps.packing_type, g.grade;
        `;

        // Get chilled total summary (horizontal - all grades for chilled)
        const chilledTotalSql = `
            SELECT
                SUM(session_total)::INTEGER AS "totalWeight",
                SUM(session_boxes)::INTEGER AS "totalEntries"
            FROM (
                SELECT
                    COALESCE(ps.total_weight, COALESCE(SUM(pr.weight)::INTEGER, 0))::INTEGER AS session_total,
                    COALESCE(ps.total_boxes, COUNT(pr.id)::int)::INTEGER AS session_boxes
                FROM processing_plant.packing_sessions ps
                LEFT JOIN processing_plant.packing_readings pr ON pr.session_id = ps.id
                WHERE ${whereClause} AND LOWER(ps.packing_type) = 'chilled'
                GROUP BY ps.id, ps.total_weight, ps.total_boxes
            ) sub
        `;

        // Get frozen total summary (horizontal - all grades for frozen)
        const frozenTotalSql = `
            SELECT
                SUM(session_total)::INTEGER AS "totalWeight",
                SUM(session_boxes)::INTEGER AS "totalEntries"
            FROM (
                SELECT
                    COALESCE(ps.total_weight, COALESCE(SUM(pr.weight)::INTEGER, 0))::INTEGER AS session_total,
                    COALESCE(ps.total_boxes, COUNT(pr.id)::int)::INTEGER AS session_boxes
                FROM processing_plant.packing_sessions ps
                LEFT JOIN processing_plant.packing_readings pr ON pr.session_id = ps.id
                WHERE ${whereClause} AND LOWER(ps.packing_type) = 'frozen'
                GROUP BY ps.id, ps.total_weight, ps.total_boxes
            ) sub
        `;

        // Get grade totals (vertical - chilled + frozen for each grade)
        const gradeTotalsSql = `
            SELECT
                grade,
                SUM(session_total)::INTEGER AS "totalWeight",
                SUM(session_boxes)::INTEGER AS "totalEntries"
            FROM (
                SELECT
                    g.grade,
                    COALESCE(ps.total_weight, COALESCE(SUM(pr.weight)::INTEGER, 0))::INTEGER AS session_total,
                    COALESCE(ps.total_boxes, COUNT(pr.id)::int)::INTEGER AS session_boxes
                FROM processing_plant.packing_sessions ps
                LEFT JOIN processing_plant.packing_readings pr ON pr.session_id = ps.id
                LEFT JOIN processing_plant.grades g ON ps.grade_id = g.id
                WHERE ${whereClause}
                GROUP BY g.grade, ps.id, ps.total_weight, ps.total_boxes
            ) sub
            GROUP BY grade
            ORDER BY grade;
        `;

        // Get grand total (bottom right - all packing types and grades)
        const grandTotalSql = `
            SELECT
                SUM(session_total)::INTEGER AS "totalWeight",
                SUM(session_boxes)::INTEGER AS "totalEntries"
            FROM (
                SELECT
                    COALESCE(ps.total_weight, COALESCE(SUM(pr.weight)::INTEGER, 0))::INTEGER AS session_total,
                    COALESCE(ps.total_boxes, COUNT(pr.id)::int)::INTEGER AS session_boxes
                FROM processing_plant.packing_sessions ps
                LEFT JOIN processing_plant.packing_readings pr ON pr.session_id = ps.id
                WHERE ${whereClause}
                GROUP BY ps.id, ps.total_weight, ps.total_boxes
            ) sub
        `;

        const [gradeWiseResult, chilledTotalResult, frozenTotalResult, gradeTotalsResult, grandTotalResult] = await Promise.all([
            pool.query(gradeWiseSql, params),
            pool.query(chilledTotalSql, params),
            pool.query(frozenTotalSql, params),
            pool.query(gradeTotalsSql, params),
            pool.query(grandTotalSql, params)
        ]);

        return {
            harvestPlanningId: harvestPlanningId,
            gradeWise: gradeWiseResult.rows,
            chilledTotal: chilledTotalResult.rows[0],
            frozenTotal: frozenTotalResult.rows[0],
            gradeTotals: gradeTotalsResult.rows,
            grandTotal: grandTotalResult.rows[0]
        };
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

async function getAllLotsSummary(packingType = null) {
    try {
        // Get all harvest_planning_ids that have packing sessions and is_packing_completed = false
        let lotsSql = `
            SELECT DISTINCT COALESCE(ps.harvest_planning_id, lt.harvest_planning_id) as harvest_planning_id, 
                   hp.lot_id, 
                   hp.pond_name
            FROM processing_plant.harvest_planning hp
            LEFT JOIN processing_plant.packing_sessions ps ON hp.id = ps.harvest_planning_id 
                AND ps.status != 'Closed'
            LEFT JOIN processing_plant.lot_tubs lt ON lt.harvest_planning_id = hp.id
                AND lt.packing_style_id IS NOT NULL`;

        if (packingType) {
            lotsSql += `
            LEFT JOIN processing_plant.packing_styles pst ON pst.id = lt.packing_style_id
            WHERE hp.is_packing_completed = false
            AND (ps.harvest_planning_id IS NOT NULL OR lt.harvest_planning_id IS NOT NULL)
            AND LOWER(pst.packing_style) = LOWER($1)`;
        } else {
            lotsSql += `
            WHERE hp.is_packing_completed = false
            AND (ps.harvest_planning_id IS NOT NULL OR lt.harvest_planning_id IS NOT NULL)`;
        }

        lotsSql += `
            ORDER BY COALESCE(ps.harvest_planning_id, lt.harvest_planning_id) DESC;
        `;

        const lotsResult = packingType
            ? await pool.query(lotsSql, [packingType])
            : await pool.query(lotsSql);

        // Get summary for each lot
        const summaries = await Promise.all(
            lotsResult.rows.map(row => getSingleLotSummary(row.harvest_planning_id, packingType))
        );

        // Add lot_id and pond_name to each summary
        return summaries.map((summary, index) => ({
            ...summary,
            lotId: lotsResult.rows[index].lot_id,
            pondName: lotsResult.rows[index].pond_name
        }));
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export async function getPackingSessionsByTypeFromDB(packingType, harvestPlanningId = null) {
    try {
        let sql = `
            SELECT
                ps.id,
                ps.harvest_planning_id AS "harvestPlanningId",
                ps.packing_type AS "packingType",
                ps.kgs,
                ps.grade_id AS "gradeId",
                g.grade,
                ps.packing_area AS "packingArea",
                ps.quality,
                ps.status,
                ps.created_at AS "createdAt",
                ps.updated_at AS "updatedAt",
                hp.lot_id AS "lotId",
                hp.pond_name AS "pondName",
                COALESCE(ps.total_weight, COALESCE(SUM(pr.weight)::INTEGER, 0))::INTEGER AS "totalWeight",
                COALESCE(ps.total_boxes, COUNT(pr.id)::int)::INTEGER AS "boxes"
            FROM processing_plant.packing_sessions ps
            LEFT JOIN processing_plant.packing_readings pr ON pr.session_id = ps.id
            LEFT JOIN processing_plant.grades g ON ps.grade_id = g.id
            LEFT JOIN processing_plant.harvest_planning hp ON ps.harvest_planning_id = hp.id
            WHERE ps.packing_type = $1`;

        const params = [packingType];
        if (harvestPlanningId) {
            sql += ` AND ps.harvest_planning_id = $2`;
            params.push(harvestPlanningId);
        }
        sql += `
            GROUP BY
                ps.id, ps.harvest_planning_id, ps.packing_type, ps.kgs, ps.grade_id,
                ps.packing_area, ps.quality, ps.created_at, ps.updated_at,
                ps.status, g.grade, hp.lot_id, hp.pond_name, ps.total_weight, ps.total_boxes
            ORDER BY ps.created_at DESC;`;

        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export async function getAllPackingSessionWeightsFromDB(sessionId = null) {
    try {
        const whereClause = sessionId ? 'WHERE pr.session_id = $1' : '';
        const params = sessionId ? [sessionId] : [];

        const sql = `
            SELECT *
            FROM processing_plant.packing_readings pr
            ${whereClause}
            ORDER BY pr.epoch DESC;
        `;

        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export async function getPackingWeightSummaryByLotFromDB() {
    try {
        const sql = `
            SELECT
                harvest_planning_id AS "harvestPlanningId",
                lot_id AS "lotId",
                pond_name AS "pondName",
                is_packing_completed,
                harvest_date::text AS "harvestDate",
                harvest_time AS "harvestTime",
                STRING_AGG(
			        DISTINCT session_kgs::text, ','
			    ) FILTER (WHERE lower(packing_type) = 'chilled') AS "chilledPackSizes",			
			    STRING_AGG(
			        DISTINCT session_kgs::text, ','
			    ) FILTER (WHERE lower(packing_type) = 'frozen') AS "frozenPackSizes",
                SUM( CASE WHEN lower(packing_type) = 'chilled' THEN session_boxes END )::INTEGER AS "chilledEntries",
                SUM( CASE WHEN lower(packing_type) = 'chilled' THEN session_total END )::INTEGER AS "chilledWeight",
                SUM( CASE WHEN lower(packing_type) = 'frozen' THEN session_boxes END )::INTEGER AS "frozenEntries",
                SUM( CASE WHEN lower(packing_type) = 'frozen' THEN session_total END )::INTEGER AS "frozenWeight",
                SUM(session_total)::INTEGER AS "totalWeight"
            FROM (
                SELECT
                    ps.harvest_planning_id,
                    hp.lot_id,
                    hp.pond_name,
                    hp.is_packing_completed,
                    hp.harvest_date,
                    hp.harvest_time,
                    ps.packing_type,
                    ps.kgs AS session_kgs,
                    COALESCE(ps.total_weight, COALESCE(SUM(pr.weight)::INTEGER, 0))::INTEGER AS session_total,
                    COALESCE(ps.total_boxes, COUNT(pr.id)::int)::INTEGER AS session_boxes
                FROM processing_plant.packing_sessions ps
                LEFT JOIN processing_plant.packing_readings pr ON pr.session_id = ps.id
                LEFT JOIN processing_plant.harvest_planning hp ON ps.harvest_planning_id = hp.id
                GROUP BY ps.harvest_planning_id, hp.lot_id, hp.pond_name, hp.is_packing_completed, hp.harvest_date, hp.harvest_time, ps.id, ps.packing_type, ps.kgs, ps.total_weight, ps.total_boxes
            ) sub
            GROUP BY harvest_planning_id, lot_id, pond_name, is_packing_completed, harvest_date, harvest_time
            ORDER BY harvest_planning_id DESC;
        `;

        const result = await pool.query(sql);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export async function updatePackingSessionTotalsToDB(sessionId, totalWeight, totalBoxes) {
    try {
        const sql = `
            UPDATE processing_plant.packing_sessions
            SET
                total_weight = $1,
                total_boxes = $2,
                updated_at = now()
            WHERE id = $3
            RETURNING
                id,
                harvest_planning_id AS "harvestPlanningId",
                packing_type AS "packingType",
                kgs,
                grade_id AS "gradeId",
                packing_area AS "packingArea",
                quality,
                status,
                total_weight,
                total_boxes,
                created_at AS "createdAt",
                updated_at AS "updatedAt";
        `;

        const params = [totalWeight, totalBoxes, sessionId];

        const result = await pool.query(sql, params);

        if (result.rows.length === 0) {
            throw new Error("Packing session not found");
        }

        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export async function getRecentActivePackingSessionIdFromDB(packingType) {
    try {
        const sql = `
            SELECT ps.id
            FROM processing_plant.packing_sessions ps
            WHERE ps.status IN ('Started', 'Inprogress')
              AND ps.packing_type = $1
            ORDER BY ps.updated_at DESC
            LIMIT 1;
        `;

        const result = await pool.query(sql, [packingType]);
        return result.rows.map(row => row.id);
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

// ==================== V2 FUNCTIONS ====================
// V2 versions remove lot_tubs and packing_styles logic
// Work directly with packing_type from packing_sessions

export async function getPackingSessionSummaryByLotV2FromDB(harvestPlanningId = null) {
    try {
        if (harvestPlanningId) {
            return await getSingleLotSummaryV2(harvestPlanningId);
        }
        return await getAllLotsSummaryV2();
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

async function getSingleLotSummaryV2(harvestPlanningId) {
    try {
        const whereClause = `ps.harvest_planning_id = $1 
            AND EXISTS (
                SELECT 1 FROM processing_plant.harvest_planning hp 
                WHERE hp.id = ps.harvest_planning_id 
                AND hp.is_packing_completed = false AND hp.status not in ('harvestPlanned', 'acknowledged', 'completed')
            )`;
        const params = [harvestPlanningId];

        // Get grade-wise summary
        const gradeWiseSql = `
            SELECT
                sub."grade",
                sub."packingType",
                CASE
                    WHEN COUNT(DISTINCT sub."kgs") = 1 THEN MAX(sub."kgs")
                    ELSE NULL
                END AS "totalKgs",
                SUM(sub."weightEntries")::INTEGER AS "weightEntries",
                SUM(sub."totalNetWeight")::INTEGER AS "totalNetWeight"
            FROM (
                SELECT
                    ps.id,
                    ps.packing_type AS "packingType",
                    g.grade AS "grade",
                    ps.quality AS "quality",
                    ps.kgs AS "kgs",
                    CASE 
                        WHEN COUNT(pr.id) > 0 THEN COUNT(pr.id)::INTEGER
                        ELSE COALESCE(ps.total_boxes, 0)::INTEGER
                    END AS "weightEntries",
                    CASE 
                        WHEN COUNT(pr.id) > 0 THEN SUM(pr.weight)::INTEGER
                        ELSE COALESCE(ps.total_weight, 0)::INTEGER
                    END AS "totalNetWeight"
                FROM processing_plant.packing_sessions ps
                LEFT JOIN processing_plant.packing_readings pr 
                    ON pr.session_id = ps.id
                LEFT JOIN processing_plant.grades g 
                    ON ps.grade_id = g.id  
                WHERE ${whereClause}
                GROUP BY ps.id, ps.packing_type, g.grade, ps.quality, ps.kgs, ps.total_boxes, ps.total_weight
            ) sub
            GROUP BY sub."packingType", sub."grade"
            ORDER BY sub."packingType", sub."grade";
        `;

        // Get chilled total summary
        const chilledTotalSql = `
            SELECT
                SUM(session_total)::INTEGER AS "totalWeight",
                SUM(session_boxes)::INTEGER AS "totalEntries"
            FROM (
                SELECT
                    CASE 
                        WHEN COUNT(pr.id) > 0 THEN SUM(pr.weight)::INTEGER
                        ELSE COALESCE(ps.total_weight, 0)::INTEGER
                    END AS session_total,
                    CASE 
                        WHEN COUNT(pr.id) > 0 THEN COUNT(pr.id)::INTEGER
                        ELSE COALESCE(ps.total_boxes, 0)::INTEGER
                    END AS session_boxes
                FROM processing_plant.packing_sessions ps
                LEFT JOIN processing_plant.packing_readings pr ON pr.session_id = ps.id
                WHERE ${whereClause} AND LOWER(ps.packing_type) = 'chilled'
                GROUP BY ps.id, ps.total_weight, ps.total_boxes
            ) sub
        `;

        // Get frozen total summary
        const frozenTotalSql = `
            SELECT
                SUM(session_total)::INTEGER AS "totalWeight",
                SUM(session_boxes)::INTEGER AS "totalEntries"
            FROM (
                SELECT
                    CASE 
                        WHEN COUNT(pr.id) > 0 THEN SUM(pr.weight)::INTEGER
                        ELSE COALESCE(ps.total_weight, 0)::INTEGER
                    END AS session_total,
                    CASE 
                        WHEN COUNT(pr.id) > 0 THEN COUNT(pr.id)::INTEGER
                        ELSE COALESCE(ps.total_boxes, 0)::INTEGER
                    END AS session_boxes
                FROM processing_plant.packing_sessions ps
                LEFT JOIN processing_plant.packing_readings pr ON pr.session_id = ps.id
                WHERE ${whereClause} AND LOWER(ps.packing_type) = 'frozen'
                GROUP BY ps.id, ps.total_weight, ps.total_boxes
            ) sub
        `;

        // Get grade totals
        const gradeTotalsSql = `
            SELECT
                grade,
                SUM(session_total)::INTEGER AS "totalWeight",
                SUM(session_boxes)::INTEGER AS "totalEntries"
            FROM (
                SELECT
                    g.grade,
                    CASE 
                        WHEN COUNT(pr.id) > 0 THEN SUM(pr.weight)::INTEGER
                        ELSE COALESCE(ps.total_weight, 0)::INTEGER
                    END AS session_total,
                    CASE 
                        WHEN COUNT(pr.id) > 0 THEN COUNT(pr.id)::INTEGER
                        ELSE COALESCE(ps.total_boxes, 0)::INTEGER
                    END AS session_boxes
                FROM processing_plant.packing_sessions ps
                LEFT JOIN processing_plant.packing_readings pr ON pr.session_id = ps.id
                LEFT JOIN processing_plant.grades g ON ps.grade_id = g.id
                WHERE ${whereClause}
                GROUP BY g.grade, ps.id, ps.total_weight, ps.total_boxes
            ) sub
            GROUP BY grade
            ORDER BY grade;
        `;

        // Get grand total
        const grandTotalSql = `
            SELECT
                SUM(session_total)::INTEGER AS "totalWeight",
                SUM(session_boxes)::INTEGER AS "totalEntries"
            FROM (
                SELECT
                    CASE 
                        WHEN COUNT(pr.id) > 0 THEN SUM(pr.weight)::INTEGER
                        ELSE COALESCE(ps.total_weight, 0)::INTEGER
                    END AS session_total,
                    CASE 
                        WHEN COUNT(pr.id) > 0 THEN COUNT(pr.id)::INTEGER
                        ELSE COALESCE(ps.total_boxes, 0)::INTEGER
                    END AS session_boxes
                FROM processing_plant.packing_sessions ps
                LEFT JOIN processing_plant.packing_readings pr ON pr.session_id = ps.id
                WHERE ${whereClause}
                GROUP BY ps.id, ps.total_weight, ps.total_boxes
            ) sub
        `;

        const [gradeWiseResult, chilledTotalResult, frozenTotalResult, gradeTotalsResult, grandTotalResult] = await Promise.all([
            pool.query(gradeWiseSql, params),
            pool.query(chilledTotalSql, params),
            pool.query(frozenTotalSql, params),
            pool.query(gradeTotalsSql, params),
            pool.query(grandTotalSql, params)
        ]);

        return {
            harvestPlanningId: harvestPlanningId,
            gradeWise: gradeWiseResult.rows,
            chilledTotal: chilledTotalResult.rows[0],
            frozenTotal: frozenTotalResult.rows[0],
            gradeTotals: gradeTotalsResult.rows,
            grandTotal: grandTotalResult.rows[0]
        };
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

async function getAllLotsSummaryV2() {
    try {
        const lotsSql = `
            SELECT DISTINCT hp.id as harvest_planning_id, 
                   hp.lot_id, 
                   hp.pond_name
            FROM processing_plant.harvest_planning hp
            WHERE hp.is_packing_completed = false and hp.status not in ('harvestPlanned', 'acknowledged', 'completed')
            ORDER BY hp.id DESC;
        `;

        const lotsResult = await pool.query(lotsSql);

        // Get summary for each lot
        const summaries = await Promise.all(
            lotsResult.rows.map(async (row) => {
                try {
                    return await getSingleLotSummaryV2(row.harvest_planning_id);
                } catch (error) {
                    // If no packing sessions exist, return default structure
                    return {
                        harvestPlanningId: row.harvest_planning_id,
                        gradeWise: [],
                        chilledTotal: { totalWeight: null, totalEntries: null },
                        frozenTotal: { totalWeight: null, totalEntries: null },
                        gradeTotals: [],
                        grandTotal: { totalWeight: null, totalEntries: null }
                    };
                }
            })
        );

        // Add lot_id and pond_name to each summary
        return summaries.map((summary, index) => ({
            ...summary,
            lotId: lotsResult.rows[index].lot_id,
            pondName: lotsResult.rows[index].pond_name
        }));
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}