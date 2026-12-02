import { logger } from "../../logger.js";
import { pool } from "../db_context.js";

export const createHarvestPlanningToDB = async ({
    farmId,
    pondId,
    pondName,
    cropId,
    cropName,
    userId,
    lotId,
    harvestDate,
    harvestTime,
    current_doc,
    current_biomass,
    current_abw,
    projectedDoc,
    projectedBiomass,
    projectedAbw,
    gateLiftEpoch,
    gateLiftEpochDate,
    reason,
    status,
    is_packing_completed,
    harvest_duration,
    is_partial_harvest
}) => {
    try {
        const sql = `
            INSERT INTO processing_plant.harvest_planning (
                farm_id,
                pond_id,
                pond_name,
                crop_id,
                crop_name,
                user_id,
                lot_id,
                harvest_date,
                harvest_time,
                current_doc,
                current_biomass,
                current_abw,
                projected_doc,
                projected_biomass,
                projected_abw,
                gate_lift_epoch,
                gate_lift_epoch_date,
                reason,
                status,
                is_packing_completed,
                harvest_duration,
                is_partial_harvest
            )
            VALUES (
                $1,$2,$3,$4,$5,
                $6,$7,$8,$9,$10,
                $11,$12,$13,$14,$15,
                $16,$17,$18,$19,$20,$21,$22
            )
            RETURNING *;
        `;

        const values = [
            farmId,
            pondId,
            pondName,
            cropId,
            cropName,
            userId,
            lotId,
            harvestDate,
            harvestTime,
            current_doc,
            current_biomass,
            current_abw,
            projectedDoc,
            projectedBiomass,
            projectedAbw,
            gateLiftEpoch,
            gateLiftEpochDate,
            reason,
            status,
            is_packing_completed,
            harvest_duration ?? 0,   // ✅ default safety
            is_partial_harvest ?? false
        ];

        const result = await pool.query(sql, values);
        return result.rows[0];

    } catch (error) {
        logger.error("createHarvestPlanningToDB error:", error.message);
        throw error;
    }
};

export const getGradesFromDB = async () => {
    try {
        const sql = `
            SELECT
                id,
                grade,
                created_at AS "createdAt"
            FROM "processing_plant"."grades"
            ORDER BY id;
        `;

        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
export const getHarvestPlanFullDetailsFromDB = async (harvestPlanningId) => {
  let sql = `
    SELECT 
      hp.id,
      hp.pond_name,
      hp.lot_id,

      COUNT(DISTINCT tr.id) FILTER (WHERE tr.status != 'cancelled')::int AS no_of_trips,

      COUNT(lt.id) FILTER (WHERE tr.status = 'completed')::int AS total_tubs,

      jsonb_agg(DISTINCT tr.*) FILTER (WHERE tr.status = 'completed') AS trips,

      jsonb_agg(DISTINCT
        jsonb_build_object(
          'lot_tub_id', lt.id,
          'trip_id', lt.trip_id,
          'tub_id', lt.tub_id,
          'tub_number', lt.tub_number,
          'qc1_status', lt.qc1_status,
          'qc2_status', lt.qc2_status,
          'packing_style_id', lt.packing_style_id,
          'created_at', lt.created_at,
          'updated_at', lt.updated_at,
          'qc2_check',
          (
            SELECT row_to_json(qc)
            FROM processing_plant.qc2_check qc
            WHERE qc.lot_tub_id = lt.id
            LIMIT 1
          ),
          'qc1check',
          (
            SELECT jsonb_build_object(
              'level1_temp', ROUND(AVG(tt.temp_top)::numeric, 2),
              'level2_temp', ROUND(AVG(tt.temp_middle)::numeric, 2),
              'level3_temp', ROUND(AVG(tt.temp_bottom)::numeric, 2)
            )
            FROM processing_plant.inward_temperature_readings tt
            WHERE tt.lot_tub_id = lt.id
              AND lt.qc1_status = true
          )
        )
      ) FILTER (WHERE lt.packing_style_id IS NULL AND lt.id IS NOT NULL AND tr.status = 'completed') AS lot_tubs,

      CONCAT(
        COUNT(*) FILTER (WHERE lt.qc1_status = true),
        '/',
        COUNT(*) FILTER (WHERE tr.status = 'completed')
      ) AS qc1completed,

      CONCAT(
        COUNT(*) FILTER (WHERE lt.qc2_status = true),
        '/',
        COUNT(*) FILTER (WHERE tr.status = 'completed')
      ) AS qc2completed,

      AVG(qc.percent_defect) AS avg_percent_defect,

      (
        SELECT jsonb_build_object(
          'avg_temp', ROUND(COALESCE(AVG(val), 0)::numeric, 2),
          'min_temp', ROUND(COALESCE(MIN(val), 0)::numeric, 2),
          'max_temp', ROUND(COALESCE(MAX(val), 0)::numeric, 2)
        )
        FROM (
          SELECT tt.temp_top AS val
          FROM processing_plant.inward_temperature_readings tt
          JOIN processing_plant.lot_tubs ltx ON ltx.id = tt.lot_tub_id
          JOIN processing_plant.trips trx ON trx.id = ltx.trip_id
          WHERE trx.harvest_planning_id = hp.id
            AND ltx.qc1_status = true

          UNION ALL

          SELECT tt.temp_middle
          FROM processing_plant.inward_temperature_readings tt
          JOIN processing_plant.lot_tubs ltx ON ltx.id = tt.lot_tub_id
          JOIN processing_plant.trips trx ON trx.id = ltx.trip_id
          WHERE trx.harvest_planning_id = hp.id
            AND ltx.qc1_status = true

          UNION ALL

          SELECT tt.temp_bottom
          FROM processing_plant.inward_temperature_readings tt
          JOIN processing_plant.lot_tubs ltx ON ltx.id = tt.lot_tub_id
          JOIN processing_plant.trips trx ON trx.id = ltx.trip_id
          WHERE trx.harvest_planning_id = hp.id
            AND ltx.qc1_status = true
        ) all_temps
      ) AS qc1_temp_stats,

      COUNT(*) FILTER (WHERE LOWER(ps.packing_style) = 'frozen')::int AS moved_to_frozen,
      COUNT(*) FILTER (WHERE LOWER(ps.packing_style) = 'chilled')::int AS moved_to_chilled

    FROM processing_plant.harvest_planning hp

    LEFT JOIN processing_plant.trips tr 
      ON tr.harvest_planning_id = hp.id

    LEFT JOIN processing_plant.lot_tubs lt 
      ON lt.trip_id = tr.id

    LEFT JOIN processing_plant.qc2_check qc 
      ON qc.lot_tub_id = lt.id

    LEFT JOIN processing_plant.packing_styles ps 
      ON ps.id = lt.packing_style_id

    WHERE hp.lot_id IS NOT NULL
  `;

  let params = [];

  if (harvestPlanningId) {
    sql += ` AND hp.id = $1`;
    params.push(harvestPlanningId);
  }

  sql += ` GROUP BY hp.id ORDER BY hp.id DESC`;

  const result = await pool.query(sql, params);
  return harvestPlanningId ? result.rows[0] : result.rows;
};


export const getHarvestPlanFullDetailsV2FromDB = async (harvestPlanningId) => {
  let sql = `
    SELECT 
      hp.id,
      hp.pond_name,
      hp.lot_id,

      COUNT(DISTINCT tr.id) FILTER (WHERE tr.status != 'cancelled')::int AS no_of_trips,

      COALESCE(SUM(tr.tubcount) FILTER (WHERE tr.status = 'completed'), 0)::int AS total_tubs,

      CONCAT(
        COUNT(DISTINCT tr.id) FILTER (WHERE tr.qc1_status = true AND tr.status = 'completed'),
        '/',
        COUNT(DISTINCT tr.id) FILTER (WHERE tr.status = 'completed')
      ) AS qc1completed,

      CONCAT(
        COUNT(DISTINCT tr.id) FILTER (WHERE tr.qc2_status = true AND tr.status = 'completed'),
        '/',
        COUNT(DISTINCT tr.id) FILTER (WHERE tr.status = 'completed')
      ) AS qc2completed,

      AVG(qc.percent_defect) AS avg_percent_defect,

      (
        SELECT jsonb_build_object(
          'avg_temp', ROUND(COALESCE(AVG(val), 0)::numeric, 2),
          'min_temp', ROUND(COALESCE(MIN(val), 0)::numeric, 2),
          'max_temp', ROUND(COALESCE(MAX(val), 0)::numeric, 2)
        )
        FROM (
          SELECT tt.temp_top AS val
          FROM processing_plant.inward_temperature_readings tt
          JOIN processing_plant.trips trx ON trx.id = tt.trip_id
          WHERE trx.harvest_planning_id = hp.id
            AND trx.qc1_status = true
            AND tt.temp_top IS NOT NULL

          UNION ALL

          SELECT tt.temp_middle
          FROM processing_plant.inward_temperature_readings tt
          JOIN processing_plant.trips trx ON trx.id = tt.trip_id
          WHERE trx.harvest_planning_id = hp.id
            AND trx.qc1_status = true
            AND tt.temp_middle IS NOT NULL

          UNION ALL

          SELECT tt.temp_bottom
          FROM processing_plant.inward_temperature_readings tt
          JOIN processing_plant.trips trx ON trx.id = tt.trip_id
          WHERE trx.harvest_planning_id = hp.id
            AND trx.qc1_status = true
            AND tt.temp_bottom IS NOT NULL
        ) all_temps
      ) AS qc1_temp_stats,

      jsonb_agg(DISTINCT
        jsonb_build_object(
          'tripId', tr.id,
          'truck_number', truck.truck_number,
          'status', tr.status
        )
      ) FILTER (WHERE tr.id IS NOT NULL AND tr.status = 'completed') AS trip_details

    FROM processing_plant.harvest_planning hp

    LEFT JOIN processing_plant.trips tr 
      ON tr.harvest_planning_id = hp.id

    LEFT JOIN processing_plant.trucks truck
      ON truck.id = tr.truck_id

    LEFT JOIN processing_plant.qc2_check qc 
      ON qc.trip_id = tr.id

    WHERE hp.lot_id IS NOT NULL and hp.status != 'completed' and hp.is_packing_completed = false
  `;

  let params = [];

  if (harvestPlanningId) {
    sql += ` AND hp.id = $1`;
    params.push(harvestPlanningId);
  }

  sql += ` GROUP BY hp.id, hp.pond_name, hp.lot_id ORDER BY hp.id DESC`;

  const result = await pool.query(sql, params);
  return harvestPlanningId ? result.rows[0] : result.rows;
};


export const getHarvestPlanningListWithCountDistributionFromDB = async (
    farmId,
    startDate,
    endDate,
    statuses = []
) => {
    try {
        const conditions = [];
        const params = [];
        let idx = 1;

        let effectiveStatuses = Array.isArray(statuses) ? [...statuses] : [];

        // completed → also include haltHarvest
        if (effectiveStatuses.includes("completed") && !effectiveStatuses.includes("haltHarvest")) {
            effectiveStatuses.push("haltHarvest");
        }

        // -------------------------
        // BASIC FILTERS
        // -------------------------
        if (farmId) {
            conditions.push(`hp.farm_id = $${idx++}`);
            params.push(farmId);
        }

        if (startDate) {
            conditions.push(`hp.harvest_date >= $${idx++}`);
            params.push(startDate);
        }

        if (endDate) {
            conditions.push(`hp.harvest_date <= $${idx++}`);
            params.push(endDate);
        }

        // -------------------------
        // STATUS LOGIC
        // -------------------------

        if (effectiveStatuses.includes("completed")) {
            // completed → OR logic
            conditions.push(`
                (
                    hp.status = ANY($${idx++})
                    OR hp.is_trips_active = false
                )
            `);
            params.push(effectiveStatuses);

        } else if (effectiveStatuses.includes("activeHarvest")) {
            // NEW RULE → return only trips where is_trips_active = true
            conditions.push(`hp.status = ANY($${idx++})`);
            params.push(effectiveStatuses);

            conditions.push(`hp.is_trips_active = true`);

        } else {
            // normal behavior
            if (effectiveStatuses.length > 0) {
                conditions.push(`hp.status = ANY($${idx++})`);
                params.push(effectiveStatuses);
            }
        }

        const whereClause = conditions.length ? conditions.join(" AND ") : "1=1";

        const sql = `
            WITH trip_stats AS (
                SELECT 
                    t.harvest_planning_id,
                    MIN(trip_start_time) AS first_trip_start_time,
                    MAX(trip_end_time) AS latest_trip_end_time,
                    AVG(lt.soft_pieces_percentage) AS avg_defect
                FROM processing_plant.trips t
                LEFT JOIN processing_plant.lot_tubs lt ON lt.trip_id = t.id
                WHERE t.status = 'completed'
                GROUP BY t.harvest_planning_id
            ),
            trip_statuses AS (
                SELECT 
                    t.harvest_planning_id,
                    json_agg(
                        json_build_object(
                            'id', t.id,
                            'status', t.status,
                            'truck_number', tr.truck_number
                        )
                        ORDER BY t.id ASC
                    ) AS statuses
                FROM processing_plant.trips t
                LEFT JOIN processing_plant.trucks tr ON t.truck_id = tr.id
                GROUP BY t.harvest_planning_id
            )
            SELECT
                hp.id,
                hp.farm_id AS "farmId",
                hp.pond_id AS "pondId",
                hp.pond_name AS "pondName",
                hp.crop_id AS "cropId",
                hp.crop_name AS "cropName",
                hp.user_id AS "userId",
                hp.lot_id AS "lotId",
                TO_CHAR(hp.harvest_date, 'YYYY-MM-DD') AS "harvestDate",
                hp.harvest_time AS "harvestTime",
                hp.current_doc AS "currentDoc",
                hp.current_biomass AS "currentBiomass",
                hp.current_abw AS "currentAbw",
                hp.projected_doc AS "projectedDoc",
                hp.projected_biomass AS "projectedBiomass",
                hp.projected_abw AS "projectedAbw",
                hp.gate_lift_epoch AS "gateLiftEpoch",
                hp.gate_lift_epoch_date AS "gateLiftEpochDate",
                ts.first_trip_start_time AS "harvestStartTime",
                hp.reason,
                hp.status,
                hp.harvest_duration,
                hp.created_at AS "createdAt",
                hp.is_trips_active AS "isTripsActive",
                hp.is_packing_completed AS "isPackingCompleted",
                hp.is_qc_completed AS "isQCCompleted",
                hp.is_partial_harvest AS "isPartialHarvest",
                hp.updated_at AS "updatedAt",
                ROUND(COALESCE(ts.avg_defect, 0)::numeric, 2) AS "defectPercentage",

                COALESCE((
                    SELECT COUNT(*) > 0
                    FROM processing_plant.trips t
                    LEFT JOIN processing_plant.lot_tubs lt ON lt.trip_id = t.id
                    WHERE t.harvest_planning_id = hp.id
                    AND lt.qc1_status = true
                ), false) AS "isQCstarted",

                COALESCE((
                    SELECT COUNT(*) > 0
                    FROM processing_plant.packing_sessions ps
                    WHERE ps.harvest_planning_id = hp.id
                ), false) AS "isPackingstarted",

                COALESCE(
                    (
                        SELECT json_agg(
                            json_build_object(
                                'gradeId', cd.grade_id,
                                'grade', g.grade,
                                'percentage', cd.percentage
                            )
                        )
                        FROM processing_plant.harvest_planning_count_distribution cd
                        LEFT JOIN processing_plant.grades g ON g.id = cd.grade_id
                        WHERE cd.harvest_planning_id = hp.id
                    ),
                    '[]'::json
                ) AS "countDistribution",
                
                COALESCE(ts2.statuses, NULL) AS "trip_statuses"

            FROM processing_plant.harvest_planning hp
            LEFT JOIN trip_stats ts ON ts.harvest_planning_id = hp.id
            LEFT JOIN trip_statuses ts2 ON ts2.harvest_planning_id = hp.id
            WHERE ${whereClause}
            ORDER BY hp.harvest_date DESC, hp.harvest_time DESC, hp.created_at DESC;
        `;

        const result = await pool.query(sql, params);
        return result.rows;

    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getHarvestPlanningListWithCountDistributionV2FromDB = async (
    farmId,
    startDate,
    endDate,
    statuses = []
) => {
    try {
        const conditions = [];
        const params = [];
        let idx = 1;

        let effectiveStatuses = Array.isArray(statuses) ? [...statuses] : [];

        // completed → also include haltHarvest
        if (effectiveStatuses.includes("completed") && !effectiveStatuses.includes("haltHarvest")) {
            effectiveStatuses.push("haltHarvest");
        }

        // -------------------------
        // BASIC FILTERS
        // -------------------------
        if (farmId) {
            conditions.push(`hp.farm_id = $${idx++}`);
            params.push(farmId);
        }

        if (startDate) {
            conditions.push(`hp.harvest_date >= $${idx++}`);
            params.push(startDate);
        }

        if (endDate) {
            conditions.push(`hp.harvest_date <= $${idx++}`);
            params.push(endDate);
        }

        // -------------------------
        // STATUS LOGIC
        // -------------------------

        if (effectiveStatuses.includes("completed")) {
            // completed → OR logic
            conditions.push(`
                (
                    hp.status = ANY($${idx++})
                    OR hp.is_trips_active = false
                )
            `);
            params.push(effectiveStatuses);

        } else if (effectiveStatuses.includes("activeHarvest")) {
            // NEW RULE → return only trips where is_trips_active = true
            conditions.push(`hp.status = ANY($${idx++})`);
            params.push(effectiveStatuses);

            conditions.push(`hp.is_trips_active = true`);

        } else {
            // normal behavior
            if (effectiveStatuses.length > 0) {
                conditions.push(`hp.status = ANY($${idx++})`);
                params.push(effectiveStatuses);
            }
        }

        const whereClause = conditions.length ? conditions.join(" AND ") : "1=1";

        const sql = `
            WITH trip_stats AS (
                SELECT 
                    t.harvest_planning_id,
                    MIN(trip_start_time) AS first_trip_start_time,
                    MAX(trip_end_time) AS latest_trip_end_time,
                    AVG(t.soft_pieces_percentage) AS avg_defect
                FROM processing_plant.trips t
                WHERE t.status = 'completed'
                GROUP BY t.harvest_planning_id
            ),
            trip_statuses AS (
                SELECT 
                    t.harvest_planning_id,
                    json_agg(
                        json_build_object(
                            'id', t.id,
                            'status', t.status,
                            'truck_number', tr.truck_number
                        )
                        ORDER BY t.id ASC
                    ) AS statuses
                FROM processing_plant.trips t
                LEFT JOIN processing_plant.trucks tr ON t.truck_id = tr.id
                GROUP BY t.harvest_planning_id
            )
            SELECT
                hp.id,
                hp.farm_id AS "farmId",
                hp.pond_id AS "pondId",
                hp.pond_name AS "pondName",
                hp.crop_id AS "cropId",
                hp.crop_name AS "cropName",
                hp.user_id AS "userId",
                hp.lot_id AS "lotId",
                TO_CHAR(hp.harvest_date, 'YYYY-MM-DD') AS "harvestDate",
                hp.harvest_time AS "harvestTime",
                hp.current_doc AS "currentDoc",
                hp.current_biomass AS "currentBiomass",
                hp.current_abw AS "currentAbw",
                hp.projected_doc AS "projectedDoc",
                hp.projected_biomass AS "projectedBiomass",
                hp.projected_abw AS "projectedAbw",
                hp.gate_lift_epoch AS "gateLiftEpoch",
                hp.gate_lift_epoch_date AS "gateLiftEpochDate",
                ts.first_trip_start_time AS "harvestStartTime",
                hp.reason,
                hp.status,
                hp.harvest_duration,
                hp.created_at AS "createdAt",
                hp.is_trips_active AS "isTripsActive",
                hp.is_packing_completed AS "isPackingCompleted",
                hp.is_qc_completed AS "isQCCompleted",
                hp.is_partial_harvest AS "isPartialHarvest",
                hp.updated_at AS "updatedAt",
                ROUND(COALESCE(ts.avg_defect, 0)::numeric, 2) AS "defectPercentage",

                COALESCE((
                    SELECT COUNT(*) > 0
                    FROM processing_plant.trips t
                    WHERE t.harvest_planning_id = hp.id
                    AND t.qc1_status = true
                ), false) AS "isQCstarted",

                COALESCE((
                    SELECT COUNT(*) > 0
                    FROM processing_plant.packing_sessions ps
                    WHERE ps.harvest_planning_id = hp.id
                ), false) AS "isPackingstarted",

                COALESCE(
                    (
                        SELECT json_agg(
                            json_build_object(
                                'gradeId', cd.grade_id,
                                'grade', g.grade,
                                'percentage', cd.percentage
                            )
                        )
                        FROM processing_plant.harvest_planning_count_distribution cd
                        LEFT JOIN processing_plant.grades g ON g.id = cd.grade_id
                        WHERE cd.harvest_planning_id = hp.id
                    ),
                    '[]'::json
                ) AS "countDistribution",
                
                COALESCE(ts2.statuses, NULL) AS "trip_statuses"

            FROM processing_plant.harvest_planning hp
            LEFT JOIN trip_stats ts ON ts.harvest_planning_id = hp.id
            LEFT JOIN trip_statuses ts2 ON ts2.harvest_planning_id = hp.id
            WHERE ${whereClause}
            ORDER BY hp.harvest_date DESC, hp.harvest_time DESC, hp.created_at DESC;
        `;

        const result = await pool.query(sql, params);
        return result.rows;

    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getHarvestPlanningListFromDB = async (
    farmId,
    startDate,
    endDate,
    statuses = [],
    isTripsActive = undefined
) => {
    try {
        const conditions = [];
        const params = [];
        let idx = 1;

        // -------------------------
        // STATUS HANDLING
        // -------------------------
        let effectiveStatuses = Array.isArray(statuses) ? [...statuses] : [];

        if (effectiveStatuses.includes("completed")) {
            if (!effectiveStatuses.includes("haltHarvest")) {
                effectiveStatuses.push("haltHarvest");
            }
        }

        // -------------------------
        // BASE FILTERS
        // -------------------------
        if (farmId) {
            conditions.push(`hp.farm_id = $${idx++}`);
            params.push(farmId);
        }

        if (startDate) {
            conditions.push(`hp.harvest_date >= $${idx++}`);
            params.push(startDate);
        }

        if (endDate) {
            conditions.push(`hp.harvest_date <= $${idx++}`);
            params.push(endDate);
        }

        // -------------------------
        // STATUS FILTERS
        // -------------------------
        if (effectiveStatuses.includes("completed")) {
            conditions.push(`
                (
                    hp.status = ANY($${idx++})
                    OR hp.is_trips_active = false
                )
            `);
            params.push(effectiveStatuses);
        } else {
            if (effectiveStatuses.length > 0) {
                conditions.push(`hp.status = ANY($${idx++})`);
                params.push(effectiveStatuses);

                if (effectiveStatuses.includes("activeHarvest") && isTripsActive === undefined) {
                    conditions.push(`(hp.is_trips_active = true OR hp.is_trips_active IS NULL)`);
                }
            }

            if (isTripsActive !== undefined) {
                conditions.push(`hp.is_trips_active = $${idx++}`);
                params.push(isTripsActive);
            }
        }

        const whereClause = conditions.length ? conditions.join(" AND ") : "1=1";

        // -------------------------
        // MAIN SQL
        // -------------------------
        const sql = `
            WITH trip_stats AS (
                SELECT 
                    t.harvest_planning_id,
                    COUNT(DISTINCT t.id) AS num_trips,
                    COUNT(lt.id) AS total_tubs,
                    MIN(trip_start_time) AS first_trip_start_time,
                    MAX(trip_end_time) AS latest_trip_end_time,
                    AVG(lt.soft_pieces_percentage) AS avg_defect
                FROM processing_plant.trips t
                LEFT JOIN processing_plant.lot_tubs lt ON lt.trip_id = t.id
                WHERE t.status != 'cancelled'
                GROUP BY t.harvest_planning_id
            ),
            trip_statuses AS (
                SELECT 
                    t.harvest_planning_id,
                    json_agg(
                        json_build_object(
                            'id', t.id,
                            'status', t.status,
                            'truck_number', tr.truck_number
                        ) ORDER BY t.id ASC
                    ) AS statuses
                FROM processing_plant.trips t
                LEFT JOIN processing_plant.trucks tr ON t.truck_id = tr.id
                GROUP BY t.harvest_planning_id
            )
            SELECT
                hp.id,
                hp.farm_id AS "farmId",
                hp.pond_id AS "pondId",
                hp.pond_name AS "pondName",
                hp.crop_id AS "cropId",
                hp.crop_name AS "cropName",
                hp.user_id AS "userId",
                hp.lot_id AS "lotId",
                TO_CHAR(hp.harvest_date, 'YYYY-MM-DD') AS "harvestDate",
                hp.harvest_time AS "harvestTime",
                hp.current_doc AS "currentDoc",
                hp.current_biomass AS "currentBiomass",
                hp.current_abw AS "currentAbw",
                hp.projected_doc AS "projectedDoc",
                hp.projected_biomass AS "projectedBiomass",
                hp.projected_abw AS "projectedAbw",
                hp.gate_lift_epoch AS "gateLiftEpoch",
                hp.gate_lift_epoch_date AS "gateLiftEpochDate",
                ts.first_trip_start_time AS "harvestStartTime",
                hp.duration AS "duration",
                hp.reason,
                hp.status,
                hp.harvest_duration,
                hp.created_at AS "createdAt",
                hp.updated_at AS "updatedAt",
                hp.is_trips_active AS "isTripsActive",
                hp.is_packing_completed AS "isPackingCompleted",
                hp.is_qc_completed AS "isQcCompleted",
                hp.is_partial_harvest AS "isPartialHarvest",

                COALESCE((
                    SELECT COUNT(*) > 0
                    FROM processing_plant.trips t
                    LEFT JOIN processing_plant.lot_tubs lt ON lt.trip_id = t.id
                    WHERE t.harvest_planning_id = hp.id
                    AND lt.qc1_status = true
                ), false) AS "isQCstarted",

                COALESCE((
                    SELECT COUNT(*) > 0
                    FROM processing_plant.packing_sessions ps
                    WHERE ps.harvest_planning_id = hp.id
                ), false) AS "isPackingstarted",

                -- ✅ FIXED: Always return total trips
                COALESCE(ts.num_trips, 0) AS number_of_trips,

                CASE 
                    WHEN hp.status = 'activeHarvest' OR hp.is_trips_active = false 
                    THEN COALESCE(ts.total_tubs, 0)
                    ELSE NULL
                END AS total_tubs,

                CASE 
                    WHEN hp.status = 'activeHarvest' OR hp.is_trips_active = false 
                    THEN tst.statuses
                    ELSE NULL
                END AS trip_statuses,

                CASE 
                    WHEN (hp.status = 'activeHarvest' OR hp.is_trips_active = false)
                         AND ts.first_trip_start_time IS NOT NULL 
                    THEN ts.latest_trip_end_time
                    ELSE NULL
                END AS "harvestEndTime",

                CASE 
                    WHEN (hp.status = 'activeHarvest' OR hp.is_trips_active = false)
                         AND ts.first_trip_start_time IS NOT NULL 
                         AND ts.latest_trip_end_time IS NOT NULL
                    THEN (EXTRACT(EPOCH FROM (ts.latest_trip_end_time - ts.first_trip_start_time)) / 60)::INT
                    ELSE hp.duration
                END AS calculated_duration,

                ROUND(COALESCE(ts.avg_defect, 0)::numeric, 2) AS defect_percentage

            FROM processing_plant.harvest_planning hp
            LEFT JOIN trip_stats ts ON ts.harvest_planning_id = hp.id
            LEFT JOIN trip_statuses tst ON tst.harvest_planning_id = hp.id
            WHERE ${whereClause}
            ORDER BY hp.harvest_date DESC, hp.harvest_time DESC, hp.created_at DESC;
        `;

        const result = await pool.query(sql, params);

        return result.rows.map(row => ({
            ...row,
            duration: row.calculated_duration
        }));

    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};


export const getHarvestPlanningListV2FromDB = async (
    farmId,
    startDate,
    endDate,
    statuses = [],
    isTripsActive = undefined
) => {
    try {
        const conditions = [];
        const params = [];
        let idx = 1;

        // -------------------------
        // STATUS HANDLING
        // -------------------------
        let effectiveStatuses = Array.isArray(statuses) ? [...statuses] : [];

        if (effectiveStatuses.includes("completed")) {
            if (!effectiveStatuses.includes("haltHarvest")) {
                effectiveStatuses.push("haltHarvest");
            }
        }

        // -------------------------
        // BASE FILTERS
        // -------------------------
        if (farmId) {
            conditions.push(`hp.farm_id = $${idx++}`);
            params.push(farmId);
        }

        if (startDate) {
            conditions.push(`hp.harvest_date >= $${idx++}`);
            params.push(startDate);
        }

        if (endDate) {
            conditions.push(`hp.harvest_date <= $${idx++}`);
            params.push(endDate);
        }

        // -------------------------
        // STATUS FILTERS
        // -------------------------
        if (effectiveStatuses.includes("completed")) {
            conditions.push(`
                (
                    hp.status = ANY($${idx++})
                    OR hp.is_trips_active = false
                )
            `);
            params.push(effectiveStatuses);
        } else {
            if (effectiveStatuses.length > 0) {
                conditions.push(`hp.status = ANY($${idx++})`);
                params.push(effectiveStatuses);

                if (effectiveStatuses.includes("activeHarvest") && isTripsActive === undefined) {
                    conditions.push(`(hp.is_trips_active = true OR hp.is_trips_active IS NULL)`);
                }
            }

            if (isTripsActive !== undefined) {
                conditions.push(`hp.is_trips_active = $${idx++}`);
                params.push(isTripsActive);
            }
        }

        const whereClause = conditions.length ? conditions.join(" AND ") : "1=1";

        // -------------------------
        // MAIN SQL
        // -------------------------
        const sql = `
            WITH trip_stats AS (
                SELECT 
                    t.harvest_planning_id,
                    COUNT(DISTINCT t.id) AS num_trips,
                    COALESCE(SUM(t.tubcount), 0) AS total_tubs,
                    MIN(trip_start_time) AS first_trip_start_time,
                    MAX(trip_end_time) AS latest_trip_end_time,
                    AVG(t.soft_pieces_percentage) AS avg_defect
                FROM processing_plant.trips t
                WHERE t.status != 'cancelled'
                GROUP BY t.harvest_planning_id
            ),
            trip_statuses AS (
                SELECT 
                    t.harvest_planning_id,
                    json_agg(
                        json_build_object(
                            'id', t.id,
                            'status', t.status,
                            'truck_number', tr.truck_number
                        ) ORDER BY t.id ASC
                    ) AS statuses
                FROM processing_plant.trips t
                LEFT JOIN processing_plant.trucks tr ON t.truck_id = tr.id
                GROUP BY t.harvest_planning_id
            )
            SELECT
                hp.id,
                hp.farm_id AS "farmId",
                hp.pond_id AS "pondId",
                hp.pond_name AS "pondName",
                hp.crop_id AS "cropId",
                hp.crop_name AS "cropName",
                hp.user_id AS "userId",
                hp.lot_id AS "lotId",
                TO_CHAR(hp.harvest_date, 'YYYY-MM-DD') AS "harvestDate",
                hp.harvest_time AS "harvestTime",
                hp.current_doc AS "currentDoc",
                hp.current_biomass AS "currentBiomass",
                hp.current_abw AS "currentAbw",
                hp.projected_doc AS "projectedDoc",
                hp.projected_biomass AS "projectedBiomass",
                hp.projected_abw AS "projectedAbw",
                hp.gate_lift_epoch AS "gateLiftEpoch",
                hp.gate_lift_epoch_date AS "gateLiftEpochDate",
                ts.first_trip_start_time AS "harvestStartTime",
                hp.duration AS "duration",
                hp.reason,
                hp.status,
                hp.harvest_duration,
                hp.created_at AS "createdAt",
                hp.updated_at AS "updatedAt",
                hp.is_trips_active AS "isTripsActive",
                hp.is_packing_completed AS "isPackingCompleted",
                hp.is_qc_completed AS "isQcCompleted",
                hp.is_partial_harvest AS "isPartialHarvest",

                COALESCE((
                    SELECT COUNT(*) > 0
                    FROM processing_plant.trips t
                    WHERE t.harvest_planning_id = hp.id
                    AND t.qc1_status = true
                ), false) AS "isQCstarted",

                COALESCE((
                    SELECT COUNT(*) > 0
                    FROM processing_plant.packing_sessions ps
                    WHERE ps.harvest_planning_id = hp.id
                ), false) AS "isPackingstarted",

                COALESCE(ts.num_trips, 0) AS number_of_trips,

                CASE 
                    WHEN hp.status = 'activeHarvest' OR hp.is_trips_active = false 
                    THEN COALESCE(ts.total_tubs, 0)
                    ELSE NULL
                END AS total_tubs,

                CASE 
                    WHEN hp.status = 'activeHarvest' OR hp.is_trips_active = false 
                    THEN tst.statuses
                    ELSE NULL
                END AS trip_statuses,

                CASE 
                    WHEN (hp.status = 'activeHarvest' OR hp.is_trips_active = false)
                         AND ts.first_trip_start_time IS NOT NULL 
                    THEN ts.latest_trip_end_time
                    ELSE NULL
                END AS "harvestEndTime",

                CASE 
                    WHEN (hp.status = 'activeHarvest' OR hp.is_trips_active = false)
                         AND ts.first_trip_start_time IS NOT NULL 
                         AND ts.latest_trip_end_time IS NOT NULL
                    THEN (EXTRACT(EPOCH FROM (ts.latest_trip_end_time - ts.first_trip_start_time)) / 60)::INT
                    ELSE hp.duration
                END AS calculated_duration,

                ROUND(COALESCE(ts.avg_defect, 0)::numeric, 2) AS defect_percentage

            FROM processing_plant.harvest_planning hp
            LEFT JOIN trip_stats ts ON ts.harvest_planning_id = hp.id
            LEFT JOIN trip_statuses tst ON tst.harvest_planning_id = hp.id
            WHERE ${whereClause}
            ORDER BY hp.harvest_date DESC, hp.harvest_time DESC, hp.created_at DESC;
        `;

        const result = await pool.query(sql, params);

        return result.rows.map(row => ({
            ...row,
            duration: row.calculated_duration
        }));

    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};


export const getHarvestPlanningStatusByIdFromDB = async (id) => {
    try {
        const sql = `
            SELECT 
                status,
                gate_lift_epoch_date AS "gateLiftEpochDate",
                harvest_duration AS "harvestDuration"
            FROM "processing_plant"."harvest_planning"
            WHERE id = $1
            LIMIT 1;
        `;

        const result = await pool.query(sql, [id]);
        return result.rows[0] || null;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
export const updateHarvestPlanningToDB = async (id, payload) => {
    try {
        const existingRecord = await pool.query(
            `SELECT lot_id FROM processing_plant.harvest_planning WHERE id = $1`,
            [id]
        );

        const existingLotId = existingRecord.rows[0]?.lot_id;

        // FULL FIELD MAP → supports complete or partial update
        const fieldMap = {
            farmId: "farm_id",
            pondId: "pond_id",
            pondName: "pond_name",
            cropId: "crop_id",
            cropName: "crop_name",
            userId: "user_id",
            lotId: "lot_id",
            harvestDate: "harvest_date",
            harvestTime: "harvest_time",
            current_doc: "current_doc",
            current_biomass: "current_biomass",
            current_abw: "current_abw",
            projectedDoc: "projected_doc",
            projectedBiomass: "projected_biomass",
            projectedAbw: "projected_abw",
            gateLiftEpoch: "gate_lift_epoch",
            gateLiftEpochDate: "gate_lift_epoch_date",
            harvestStartTime: "harveststarttime",
            reason: "reason",
            status: "status",
            harvest_duration: "harvest_duration",
            is_trips_active: "is_trips_active",
            is_packing_completed: "is_packing_completed",
            is_qc_completed: "is_qc_completed",
            is_partial_harvest: "is_partial_harvest"
        };

        const setClauses = ["updated_at = NOW()"];
        const params = [];
        let pIndex = 1;

        Object.entries(fieldMap).forEach(([key, column]) => {
            if (payload[key] === undefined || payload[key] === null) return;

            if (key === "lotId" && existingLotId) return;

            if (key === "gateLiftEpochDate") return;

            setClauses.push(`${column} = $${pIndex}`);
            params.push(payload[key]);
            pIndex++;
        });

        if (payload.gateLiftEpoch !== null && payload.gateLiftEpoch !== undefined) {
            setClauses.push(`gate_lift_epoch_date = NOW()`);
        }

        params.push(id);

        const sql = `
            UPDATE processing_plant.harvest_planning
            SET ${setClauses.join(", ")}
            WHERE id = $${pIndex}
            RETURNING 
                *;
        `;

        const result = await pool.query(sql, params);
        return result.rows[0];

    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};


export const insertHarvestPlanningCountDistributionToDB = async (harvestPlanningId, countDistribution = []) => {
    if (!countDistribution.length) {
        return;
    }

    try {
        const values = [];
        const params = [];
        let idx = 1;

        countDistribution.forEach((item) => {
            const { gradeId = null, percentage = null } = item;
            values.push(`($${idx++}, $${idx++}, $${idx++}, now())`);
            params.push(harvestPlanningId, gradeId, percentage);
        });

        const sql = `
            INSERT INTO "processing_plant"."harvest_planning_count_distribution" (
                harvest_planning_id,
                grade_id,
                percentage,
                created_at
            ) VALUES ${values.join(", ")};
        `;

        await pool.query(sql, params);
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const insertPlanningStatusLogToDB = async (harvestPlanningId, userId, status, updatedStatus) => {
    try {
        const sql = `
            INSERT INTO "processing_plant"."planning_status_logs" (
                harvest_planning_id,
                user_id,
                status,
                updated_status,
                created_at
            ) VALUES ($1, $2, $3, $4, now());
        `;

        const params = [harvestPlanningId, userId, status, updatedStatus];
        await pool.query(sql, params);
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getActiveHarvestLotsFromDB = async () => {
    try {
        const sql = `
            SELECT id, lot_id
            FROM processing_plant.harvest_planning 
            WHERE status = 'activeHarvest' and is_trips_active = true
            ORDER BY created_at DESC;
        `;
        const result = await pool.query(sql);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getHarvestPlanningStatusCountsFromDB = async () => {
    try {
        const sql = `
            SELECT
                COUNT(*) FILTER (WHERE is_trips_active = false or status = 'haltHarvest')::int AS completed_count,
                COUNT(*) FILTER (WHERE status = 'activeHarvest' AND is_trips_active = true)::int AS active_count,
                COUNT(*) FILTER (WHERE status IN ('harvestPlanned', 'acknowledged'))::int AS harvestplanned_count,
                COUNT(*) FILTER (WHERE status = 'harvestPlanned')::int AS newharvests_count,
                COUNT(*) FILTER (WHERE status = 'acknowledged')::int AS acknowledged_count
            FROM processing_plant.harvest_planning;
        `;
        const result = await pool.query(sql);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};



export const updateHarvestPlanningByIdDB = async (id, data, pool) => {
    const fields = Object.keys(data);
    const values = Object.values(data);

    if (!fields.length) throw new Error("NO_FIELDS");

    // ✅ Check existence
    const check = await pool.query(
        `SELECT id FROM processing_plant.harvest_planning WHERE id = $1`,
        [id]
    );

    if (check.rowCount === 0) {
        throw new Error("NOT_FOUND");
    }

    // ✅ Build dynamic update
    const setClause = fields
        .map((col, i) => `"${col}" = $${i + 1}`)
        .join(", ");

    const query = `
        UPDATE processing_plant.harvest_planning
        SET ${setClause}, updated_at = NOW()
        WHERE id = $${fields.length + 1}
        RETURNING *
    `;

    const result = await pool.query(query, [...values, id]);

    return result.rows[0];
};


// Clear plan assignments for trucks and tubs
export const clearPlanAssignmentsDB = async (planId, truckNumber) => {
    // If truckNumber is provided, clear only that truck and tubs linked to its trip
    if (truckNumber) {
        const sql = `
            WITH truck_info AS (
                SELECT 
                    t.id AS truck_id, 
                    t.current_trip_id AS trip_id,
                    tr.harvest_planning_id AS plan_id
                FROM processing_plant.trucks t
                LEFT JOIN processing_plant.trips tr 
                    ON tr.id = t.current_trip_id
                WHERE t.truck_number = $1
                LIMIT 1
            ),
            updated_trip AS (
                UPDATE processing_plant.trips
                SET 
                    status = 'cancelled',
                    trip_tracking = COALESCE(trip_tracking, '[]'::jsonb) || jsonb_build_object(
                        'status', 'cancelled',
                        'time', to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM-DD"T"HH24:MI:SS.MS"+05:30"')
                    ),
                    trip_end_time = now(),
                    trip_duration = CASE 
                        WHEN trip_start_time IS NOT NULL 
                            THEN CAST(EXTRACT(EPOCH FROM (now() - trip_start_time)) / 60 AS INTEGER)
                        ELSE trip_duration 
                    END
                FROM truck_info
                WHERE trips.id = truck_info.trip_id
                RETURNING trips.id
            ),
            cleared_truck AS (
                UPDATE processing_plant.trucks
                SET current_plan_id = NULL, current_trip_id = NULL
                FROM truck_info
                WHERE trucks.id = truck_info.truck_id
                RETURNING trucks.id
            ),
            cleared_tubs AS (
                UPDATE processing_plant.tubs
                SET current_plan_id = NULL, current_trip_id = NULL
                FROM truck_info
                WHERE tubs.current_trip_id = truck_info.trip_id
                RETURNING tubs.id
            ),
            cancelled_lot_tubs AS (
                UPDATE processing_plant.lot_tubs
                SET iscancelled = true
                FROM truck_info
                WHERE lot_tubs.trip_id = truck_info.trip_id
                RETURNING lot_tubs.id
            )
            SELECT 
                COALESCE((SELECT COUNT(*) FROM updated_trip), 0) AS trips_updated,
                COALESCE((SELECT COUNT(*) FROM cleared_truck), 0) AS trucks_updated,
                COALESCE((SELECT COUNT(*) FROM cleared_tubs), 0) AS tubs_updated,
                COALESCE((SELECT COUNT(*) FROM cancelled_lot_tubs), 0) AS lot_tubs_cancelled,
                (SELECT COUNT(*) FROM truck_info) AS truck_found;
        `;
        const result = await pool.query(sql, [truckNumber]);
        
        if (result.rows[0].truck_found === 0) {
            throw new Error("TRUCK_NOT_FOUND");
        }
        
        return result.rows[0];
    }

    // Default: clear all trucks and tubs for the plan
    const sql = `
        WITH updated_trips AS (
            UPDATE processing_plant.trips
            SET 
                status = 'cancelled',
                trip_tracking = COALESCE(trip_tracking, '[]'::jsonb) || jsonb_build_object(
                    'status', 'cancelled',
                    'time', to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM-DD"T"HH24:MI:SS.MS"+05:30"')
                ),
                trip_end_time = now(),
                trip_duration = CASE 
                    WHEN trip_start_time IS NOT NULL 
                        THEN CAST(EXTRACT(EPOCH FROM (now() - trip_start_time)) / 60 AS INTEGER)
                    ELSE trip_duration 
                END
            WHERE harvest_planning_id = $1
              AND status <> 'cancelled'
            RETURNING id
        ),
        updated_plan AS (
            UPDATE processing_plant.harvest_planning
            SET status = 'cancelled', updated_at = NOW()
            WHERE id = $1
            RETURNING id
        ),
        cleared_trucks AS (
            UPDATE processing_plant.trucks
            SET current_plan_id = NULL, current_trip_id = NULL
            WHERE current_plan_id = $1
            RETURNING id
        ),
        cleared_tubs AS (
            UPDATE processing_plant.tubs
            SET current_plan_id = NULL, current_trip_id = NULL
            WHERE current_plan_id = $1
            RETURNING id
        )
        SELECT 
            (SELECT COUNT(*) FROM updated_trips) AS trips_updated,
            (SELECT COUNT(*) FROM updated_plan) AS plans_updated,
            (SELECT COUNT(*) FROM cleared_trucks) AS trucks_updated,
            (SELECT COUNT(*) FROM cleared_tubs) AS tubs_updated;
    `;
    const result = await pool.query(sql, [planId]);
    return result.rows[0];
};

export const getCompletedHarvestLotsFromDB = async (lotId) => {
    try {
        const sql = `
            SELECT 
                id,
                lot_id
            FROM processing_plant.harvest_planning
            WHERE 
                LOWER(status) = 'completed'
                AND ($1::text IS NULL OR LOWER(lot_id) LIKE '%' || LOWER($1::text) || '%')
            ORDER BY id DESC
        `;
        
        const result = await pool.query(sql, [lotId || null]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getActiveLotsFromDB = async (status, id) => {
    try {
        const sql = `
                    WITH trip_agg AS (
                SELECT
                    t.harvest_planning_id,
                    COUNT(DISTINCT t.id) AS total_trips,
                    COUNT(DISTINCT t.truck_id) AS unique_truck_count,
                    MIN(t.trip_start_time) AS trip_start_time,
                    MAX(t.trip_end_time) AS trip_end_time,
                    JSON_AGG(
                        DISTINCT JSONB_BUILD_OBJECT(
                            'truck_number', tr.truck_number,
                            'trip_tracking', t.trip_tracking
                        )
                    ) FILTER (WHERE tr.id IS NOT NULL) AS trucks
                FROM processing_plant.trips t
                LEFT JOIN processing_plant.trucks tr
                    ON tr.id = t.truck_id
                WHERE t.status != 'cancelled'
                GROUP BY t.harvest_planning_id
            ),

            lot_tub_agg AS (
                SELECT
                    lt.harvest_planning_id,
                    COUNT(DISTINCT lt.id) AS total_tubs,
                    COUNT(CASE WHEN lt.qc1_status THEN 1 END) AS qc1_pass_count,
                    COUNT(CASE WHEN lt.qc2_status THEN 1 END) AS qc2_pass_count,
                    COUNT(CASE WHEN lt.packing_style_id = 1 THEN 1 END) AS frozen,
                    COUNT(CASE WHEN lt.packing_style_id = 2 THEN 1 END) AS chilled
                FROM processing_plant.lot_tubs lt
                LEFT JOIN processing_plant.trips t
                    ON t.id = lt.trip_id
                WHERE t.status != 'cancelled'
                GROUP BY lt.harvest_planning_id
            ),

            qc2_agg AS (
                SELECT
                    lt.harvest_planning_id,
                    AVG(qc.percent_defect) AS avg_defect_percentage
                FROM processing_plant.qc2_check qc
                JOIN processing_plant.lot_tubs lt
                    ON lt.id = qc.lot_tub_id
                GROUP BY lt.harvest_planning_id
            ),

            temp_agg AS (
                SELECT
                    lt.harvest_planning_id,
                    AVG((it.temp_top + it.temp_middle + it.temp_bottom) / 3.0) AS avg_temp,
                    MIN(LEAST(it.temp_top, it.temp_middle, it.temp_bottom)) AS min_temp,
                    MAX(GREATEST(it.temp_top, it.temp_middle, it.temp_bottom)) AS max_temp
                FROM processing_plant.inward_temperature_readings it
                JOIN processing_plant.lot_tubs lt
                    ON lt.id = it.lot_tub_id
                GROUP BY lt.harvest_planning_id
            ),

            defect_agg AS (
                SELECT 
                    lt.harvest_planning_id,
                    AVG(lt.soft_pieces_percentage) AS lot_defect_percentage
                FROM processing_plant.lot_tubs lt
                left join processing_plant.trips t
                    on t.id = lt.trip_id
                WHERE t.status != 'cancelled'
                GROUP BY lt.harvest_planning_id
            )

            SELECT
                hp.pond_name,
                hp.projected_abw,
                hp.projected_biomass,
                hp.harvest_date,
                hp.harvest_time,
                hp.harvest_duration,
                hp.lot_id,
                hp.id as plan_id,
                ta.total_trips,
                ta.unique_truck_count,
                ta.trip_start_time,
                ta.trip_end_time,

                TO_CHAR(
                    (EXTRACT(EPOCH FROM (ta.trip_end_time - ta.trip_start_time)) || ' seconds')::interval,
                    'HH24:MI:SS'
                ) AS trip_duration,

                lta.qc1_pass_count,
                lta.qc2_pass_count,
                lta.frozen,
                lta.chilled,
                lta.total_tubs,

                ROUND(qc.avg_defect_percentage, 2) AS avg_defect_percentage,

                ROUND(temp.avg_temp, 2) AS avg_temp,
                temp.min_temp,
                temp.max_temp,

                ROUND(da.lot_defect_percentage, 2) AS lot_defect_percentage,

                ta.trucks,

                -- Packing JSON
                (
                    SELECT JSONB_AGG(
                        JSONB_BUILD_OBJECT(
                            'itemNumber', item_number,
                            'lotId', lot_id,
                            'productName', product_name,
                            'packSize', pack_size,
                            'kgs', kgs,
                            'gradeName', grade,
                            'packingType', packing_type,
                            'totalWeight', total_weight,
                            'entriesCount', total_boxes
                        )
                        ORDER BY grade, packing_type
                    )
                    FROM (
                        SELECT
                            sub.lot_id,
                            sub.grade,
                            sub.packing_type,
                            CASE
                                WHEN COUNT(DISTINCT sub.item_number) = 1 THEN MAX(sub.item_number)
                                ELSE NULL
                            END AS item_number,
                            CASE
                                WHEN COUNT(DISTINCT sub.product_name) = 1 THEN MAX(sub.product_name)
                                ELSE NULL
                            END AS product_name,
                            CASE
                                WHEN COUNT(DISTINCT sub.pack_size) = 1 THEN MAX(sub.pack_size)
                                ELSE NULL
                            END AS pack_size,
                            CASE
                                WHEN COUNT(DISTINCT sub.kgs) = 1 THEN MAX(sub.kgs)
                                ELSE NULL
                            END AS kgs,
                            SUM(sub.total_weight)::INTEGER AS total_weight,
                            SUM(sub.total_boxes)::INTEGER AS total_boxes
                        FROM (
                            SELECT
                                pm.item_number,
                                hp2.lot_id,
                                pm.product_name,
                                pm.pack_size,
                                ps.kgs,
                                g.grade,
                                ps.quality,
                                ps.packing_type,
                                CASE 
                                    WHEN COUNT(pr.id) > 0 THEN SUM(pr.weight)::INTEGER
                                    ELSE COALESCE(ps.total_weight, 0)::INTEGER
                                END AS total_weight,
                                CASE 
                                    WHEN COUNT(pr.id) > 0 THEN COUNT(pr.id)::INTEGER
                                    ELSE COALESCE(ps.total_boxes, 0)::INTEGER
                                END AS total_boxes
                            FROM processing_plant.packing_sessions ps
                            LEFT JOIN processing_plant.packing_readings pr
                                ON ps.id = pr.session_id
                            JOIN processing_plant.grades g
                                ON ps.grade_id = g.id
                            JOIN processing_plant.harvest_planning hp2
                                ON hp2.id = ps.harvest_planning_id
                            LEFT JOIN processing_plant.product_packing_master pm 
                                ON pm.grade = g.grade
                                AND pm.quality = ps.quality
                                AND LOWER(pm.packing_type) = LOWER(ps.packing_type)
                                AND (
                                    LOWER(ps.packing_type) <> 'frozen'
                                    OR pm.pack_size = ps.kgs
                                )
                            WHERE hp2.id = hp.id
                            GROUP BY
                                ps.id,
                                pm.item_number,
                                hp2.lot_id,
                                pm.product_name,
                                pm.pack_size,
                                ps.kgs,
                                g.grade,
                                ps.quality,
                                ps.packing_type,
                                ps.total_weight,
                                ps.total_boxes
                        ) sub
                        GROUP BY sub.lot_id, sub.grade, sub.packing_type
                    ) p
                ) AS packing

            FROM processing_plant.harvest_planning hp
            LEFT JOIN trip_agg ta
                ON ta.harvest_planning_id = hp.id
            LEFT JOIN lot_tub_agg lta
                ON lta.harvest_planning_id = hp.id
            LEFT JOIN qc2_agg qc
                ON qc.harvest_planning_id = hp.id
            LEFT JOIN temp_agg temp
                ON temp.harvest_planning_id = hp.id
            LEFT JOIN defect_agg da
                ON da.harvest_planning_id = hp.id
            WHERE
                ($1::text IS NULL OR LOWER(hp.status) = LOWER($1::text))
            AND ($2::integer[] IS NULL OR hp.id = ANY($2::integer[]))
        `;
        
        const params = [status || null, id || null];    
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {           
        logger.error(error.message);
        throw error;
    }
};



export const getActiveLotsV2FromDB = async (status, id) => {
     try {
         const sql = `
                    WITH trip_agg AS (
                SELECT
                    t.harvest_planning_id,
                    COUNT(DISTINCT t.id) AS total_trips,
                    COUNT(DISTINCT t.truck_id) AS unique_truck_count,
                    MIN(t.trip_start_time) AS trip_start_time,
                    MAX(t.trip_end_time) AS trip_end_time,
                    COALESCE(SUM(t.tubcount), 0) AS total_tubs,
                    COUNT(CASE WHEN t.qc1_status THEN 1 END) AS qc1_pass_count,
                    COUNT(CASE WHEN t.qc2_status THEN 1 END) AS qc2_pass_count,
                    AVG(t.soft_pieces_percentage) AS lot_defect_percentage,
                    JSON_AGG(
                        DISTINCT JSONB_BUILD_OBJECT(
                            'truck_number', tr.truck_number,
                            'trip_tracking', t.trip_tracking
                        )
                    ) FILTER (WHERE tr.id IS NOT NULL) AS trucks
                FROM processing_plant.trips t
                LEFT JOIN processing_plant.trucks tr
                    ON tr.id = t.truck_id
                WHERE t.status != 'cancelled'
                GROUP BY t.harvest_planning_id
            ),

            qc2_agg AS (
                SELECT
                    qc.harvest_planning_id AS harvest_planning_id,
                    AVG(qc.percent_defect) AS avg_defect_percentage
                FROM processing_plant.qc2_check qc
                LEFT JOIN processing_plant.trips t
                    ON t.id = qc.trip_id
                WHERE (qc.harvest_planning_id IS NOT NULL)
                  AND (qc.trip_id IS NULL OR t.status != 'cancelled')
                GROUP BY qc.harvest_planning_id
            ),

            temp_agg AS (
                SELECT
                    it.plan_id AS harvest_planning_id,
                    AVG((it.temp_top + it.temp_middle + it.temp_bottom) / 3.0) AS avg_temp,
                    MIN(LEAST(it.temp_top, it.temp_middle, it.temp_bottom)) AS min_temp,
                    MAX(GREATEST(it.temp_top, it.temp_middle, it.temp_bottom)) AS max_temp
                FROM processing_plant.inward_temperature_readings it
                LEFT JOIN processing_plant.trips t
                    ON t.id = it.trip_id
                WHERE (it.plan_id IS NOT NULL)
                  AND (it.trip_id IS NULL OR t.status != 'cancelled')
                GROUP BY it.plan_id
            )

            SELECT
                hp.pond_name,
                hp.projected_abw,
                hp.projected_biomass,
                hp.harvest_date,
                hp.harvest_time,
                hp.harvest_duration,
                hp.lot_id,
                hp.id as plan_id,
                ta.total_trips,
                ta.unique_truck_count,
                ta.trip_start_time,
                ta.trip_end_time,

                TO_CHAR(
                    (EXTRACT(EPOCH FROM (ta.trip_end_time - ta.trip_start_time)) || ' seconds')::interval,
                    'HH24:MI:SS'
                ) AS trip_duration,

                COALESCE(ta.qc1_pass_count, 0) AS qc1_pass_count,
                COALESCE(ta.qc2_pass_count, 0) AS qc2_pass_count,
                NULL::integer AS frozen,
                NULL::integer AS chilled,
                COALESCE(ta.total_tubs, 0) AS total_tubs,

                ROUND(COALESCE(qc.avg_defect_percentage, 0), 2) AS avg_defect_percentage,

                ROUND(COALESCE(temp.avg_temp, 0), 2) AS avg_temp,
                COALESCE(temp.min_temp, 0) AS min_temp,
                COALESCE(temp.max_temp, 0) AS max_temp,

                ROUND(COALESCE(ta.lot_defect_percentage, 0), 2) AS lot_defect_percentage,

                ta.trucks,

                -- Packing JSON (unchanged logic, optimized)
                (
                    SELECT JSONB_AGG(
                        JSONB_BUILD_OBJECT(
                            'itemNumber', item_number,
                            'lotId', lot_id,
                            'productName', product_name,
                            'packSize', pack_size,
                            'kgs', kgs,
                            'gradeName', grade,
                            'packingType', packing_type,
                            'totalWeight', total_weight,
                            'entriesCount', p.total_boxes
                        )
                        ORDER BY grade, packing_type
                    )
                    FROM (
                        SELECT
                            sub.lot_id,
                            sub.grade,
                            sub.packing_type,
                            CASE
                                WHEN COUNT(DISTINCT sub.item_number) = 1 THEN MAX(sub.item_number)
                                ELSE NULL
                            END AS item_number,
                            CASE
                                WHEN COUNT(DISTINCT sub.product_name) = 1 THEN MAX(sub.product_name)
                                ELSE NULL
                            END AS product_name,
                            CASE
                                WHEN COUNT(DISTINCT sub.pack_size) = 1 THEN MAX(sub.pack_size)
                                ELSE NULL
                            END AS pack_size,
                            CASE
                                WHEN COUNT(DISTINCT sub.kgs) = 1 THEN MAX(sub.kgs)
                                ELSE NULL
                            END AS kgs,
                            CASE
                                WHEN COUNT(DISTINCT sub.quality) = 1 THEN MAX(sub.quality)
                                ELSE NULL
                            END AS quality,
                            SUM(sub.total_weight)::INTEGER AS total_weight,
                            SUM(sub.total_boxes)::INTEGER AS total_boxes
                        FROM (
                            SELECT
                                pm.item_number,
                                hp2.lot_id,
                                pm.product_name,
                                pm.pack_size,
                                ps.kgs,
                                g.grade,
                                ps.quality,
                                ps.packing_type,
                                CASE 
                                    WHEN COUNT(pr.id) > 0 THEN SUM(pr.weight)::INTEGER
                                    ELSE COALESCE(ps.total_weight, 0)::INTEGER
                                END AS total_weight,
                                CASE 
                                    WHEN COUNT(pr.id) > 0 THEN COUNT(pr.id)::INTEGER
                                    ELSE COALESCE(ps.total_boxes, 0)::INTEGER
                                END AS total_boxes
                            FROM processing_plant.packing_sessions ps
                            LEFT JOIN processing_plant.packing_readings pr
                                ON ps.id = pr.session_id
                            JOIN processing_plant.grades g
                                ON ps.grade_id = g.id
                            JOIN processing_plant.harvest_planning hp2
                                ON hp2.id = ps.harvest_planning_id
                            LEFT JOIN processing_plant.product_packing_master pm
                                ON pm.grade = g.grade
                                AND pm.quality = ps.quality
                                AND LOWER(pm.packing_type) = LOWER(ps.packing_type)
                                AND (
                                    LOWER(ps.packing_type) <> 'frozen'
                                    OR pm.pack_size = ps.kgs
                                )
                            WHERE hp2.id = hp.id
                            GROUP BY
                                ps.id,
                                pm.item_number,
                                hp2.lot_id,
                                pm.product_name,
                                pm.pack_size,
                                ps.kgs,
                                g.grade,
                                ps.quality,
                                ps.packing_type,
                                ps.total_weight,
                                ps.total_boxes
                        ) sub
                        GROUP BY sub.lot_id, sub.grade, sub.packing_type
                    ) p
                ) AS packing
            
            FROM processing_plant.harvest_planning hp
            LEFT JOIN trip_agg ta
                ON ta.harvest_planning_id = hp.id
            LEFT JOIN qc2_agg qc
                ON qc.harvest_planning_id = hp.id
            LEFT JOIN temp_agg temp
                ON temp.harvest_planning_id = hp.id
            WHERE
                ($1::text IS NULL OR LOWER(hp.status) = LOWER($1::text))
            AND ($2::integer[] IS NULL OR hp.id = ANY($2::integer[]))
            ORDER BY hp.updated_at DESC
        `;

        const params = [status || null, id || null];
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const deleteHarvestPlanningRowByIdFromDB = async (id) => {
    try {
        const existing = await pool.query(
            `SELECT id, lot_id, status
             FROM processing_plant.harvest_planning
             WHERE id = $1
             LIMIT 1`,
            [id]
        );

        if (existing.rowCount === 0) {
            return { deleted: false, reason: "NOT_FOUND", row: null };
        }

        const row = existing.rows[0];

        if (row.lot_id !== null && row.lot_id !== undefined) {
            return { deleted: false, reason: "HAS_LOT_ID", row };
        }

        const protectedStatuses = ["activeHarvest", "completed", "haltHarvest"];
        if (protectedStatuses.includes(row.status)) {
            return { deleted: false, reason: "PROTECTED_STATUS", row };
        }

        const result = await pool.query(
            `DELETE FROM processing_plant.harvest_planning
             WHERE id = $1
               AND lot_id IS NULL
               AND status <> ALL($2::text[])
             RETURNING *`,
            [id, protectedStatuses]
        );

        if (result.rowCount === 0) {
            return { deleted: false, reason: "PROTECTED_STATUS", row };
        }

        return { deleted: true, reason: "DELETED", row: result.rows[0] };
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};