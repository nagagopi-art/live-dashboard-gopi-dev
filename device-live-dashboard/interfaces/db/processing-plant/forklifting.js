import { pool } from "../db_context.js";

export async function updateLotTubPackingStyle(packing_style, tubNumber) {

    // 1️⃣ Fetch tub mapping FIRST
    const tubMap = await pool.query(
        `
        SELECT id, current_plan_id, current_trip_id
        FROM processing_plant.tubs
        WHERE tub_number = $1
        `,
        [String(tubNumber)]
    );

    if (tubMap.rows.length === 0) {
        return { error: "Invalid tub number" };
    }

    const { id: tub_id, current_plan_id, current_trip_id } = tubMap.rows[0];

    // 2️⃣ Pick lot_tub based on availability of mapping
    let lotTubQuery = ``;
    let params = [];

    if (current_plan_id && current_trip_id) {
        // ✅ FIRST TIME FLOW (STRICT)
        lotTubQuery = `
            SELECT id, qc1_status
            FROM processing_plant.lot_tubs
            WHERE tub_id = $1
              AND harvest_planning_id = $2
              AND trip_id = $3
            ORDER BY id DESC
            LIMIT 1
        `;
        params = [tub_id, current_plan_id, current_trip_id];

    } else {
        // ✅ SECOND TIME / REPACK FLOW (FALLBACK)
        lotTubQuery = `
            SELECT id, qc1_status
            FROM processing_plant.lot_tubs
            WHERE tub_id = $1
            ORDER BY id DESC
            LIMIT 1
        `;
        params = [tub_id];
    }

    const lotTubRes = await pool.query(lotTubQuery, params);

    if (lotTubRes.rows.length === 0) {
        return { error: "No active lot tub found for this tub" };
    }

    const { id: lot_tub_id, qc1_status } = lotTubRes.rows[0];

    if (!qc1_status) {
        return { 
            error: `QC pending for Tub ${tubNumber}. Cannot proceed.` 
        };
    }

    // 3️⃣ Update packing style (ALWAYS BY lot_tub_id)
    const updateResult = await pool.query(
        `
        UPDATE processing_plant.lot_tubs lt
        SET packing_style_id = ps.id
        FROM processing_plant.packing_styles ps
        WHERE LOWER(ps.packing_style) = LOWER($1)
          AND lt.id = $2
        RETURNING lt.id, lt.packing_style_id
        `,
        [packing_style, lot_tub_id]
    );

    if (updateResult.rows.length === 0) {
        return { error: "Invalid packing style" };
    }

    // 4️⃣ Clear mapping ONLY ON FIRST MOVE
    if (current_plan_id && current_trip_id) {
        await pool.query(
            `
            UPDATE processing_plant.tubs
            SET current_plan_id = NULL,
                current_trip_id = NULL
            WHERE tub_number = $1
            `,
            [tubNumber]
        );
    }

    return updateResult.rows[0];
}

export async function getLotTubTemperatureSummary(qrcode) {
    const { rows } = await pool.query(
        `SELECT 
            lt.id AS lot_tub_id,
            lt.tub_number,
            qc.percent_defect,
            hp.lot_id,
            hp.pond_name,
            lt.qc1_status,
            ps.packing_style ,
            MAX(tt.temp_top) AS level1_temp,
            MAX(tt.temp_middle) AS level2_temp,
            MAX(tt.temp_bottom) AS level3_temp
        FROM processing_plant.lot_tubs lt
        LEFT JOIN processing_plant.harvest_planning hp 
               ON hp.id = lt.harvest_planning_id 
        LEFT JOIN processing_plant.qc2_check qc 
               ON qc.lot_tub_id = lt.id
        LEFT JOIN processing_plant.tubs t 
              on t.id = lt.tub_id 
        LEFT JOIN processing_plant.inward_temperature_readings tt 
               ON tt.lot_tub_id = lt.id
        LEFT JOIN processing_plant.packing_styles ps 
         on lt.packing_style_id = ps.id 
        WHERE t.tub_number = $1 
          AND lt.id = (
            SELECT MAX(id) FROM processing_plant.lot_tubs lt2
            WHERE lt2.tub_number = t.tub_number
          )
        GROUP BY 
            lt.id, 
            lt.tub_number, 
            qc.percent_defect,
            hp.lot_id,
            hp.pond_name,
            ps.packing_style ;`,
        [qrcode]
    );
    return rows[0];
}

export async function getLotTubTemperatureSummaryV2(truck_number) {
    const { rows } = await pool.query(
        `SELECT 
            lt.id AS trip_id,
            qc.percent_defect,
            hp.lot_id,
            hp.pond_name,
            lt.qc1_status,
            MAX(tt.temp_top) AS level1_temp,
            MAX(tt.temp_middle) AS level2_temp,
            MAX(tt.temp_bottom) AS level3_temp
        FROM processing_plant.trips lt
        LEFT JOIN processing_plant.trucks t 
              on t.id = lt.truck_id 
        LEFT JOIN processing_plant.harvest_planning hp 
               ON hp.id = lt.harvest_planning_id 
        LEFT JOIN processing_plant.qc2_check qc 
               ON qc.trip_id = lt.id
        LEFT JOIN processing_plant.inward_temperature_readings tt 
               ON tt.trip_id = lt.id
        WHERE t.truck_number = $1
        GROUP BY 
            lt.id, 
            qc.percent_defect,
            hp.lot_id,
            hp.pond_name ;`,
        [truck_number]
    );
    return rows[0];
}
export async function getHarvestPlanningForkLiftingSummary(harvest_planning_id, status) {
    // Build WHERE clause and parameters based on status
    let whereClause = `WHERE ($1::int IS NULL OR hp.id = $1)`;
    let params = [harvest_planning_id || null];
    
    if (status === 'activeHarvest') {
        // Exclude specific statuses for activeHarvest
        whereClause += `
          AND hp.status NOT IN (
                'harvestPlanned',
                'farmManagerAccepted',
                'harvestStarted',
                'acknowledged',
                'completed'
            )`;
    } else if (status === 'completed') {
        // Directly check for completed status
        whereClause += ` AND hp.status = $2`;
        params.push(status);
    } else if (status) {
        // Filter by specific status
        whereClause += ` AND hp.status = $2`;
        params.push(status);
    }
    
    const { rows } = await pool.query(
        `SELECT
            hp.id AS harvest_planning_id,
            hp.lot_id,
            hp.pond_name,
            hp.status,

            -- Harvest time from first trip
            (
                SELECT trip_start_time
                FROM processing_plant.trips t
                WHERE t.harvest_planning_id = hp.id and t.status = 'completed'
                ORDER BY t.trip_start_time ASC
                LIMIT 1
            ) AS harvest_time,

            -- AVG percent_defect for completed QC2
            (
                SELECT AVG(qc.percent_defect)
                FROM processing_plant.qc2_check qc
                JOIN processing_plant.lot_tubs lt2 ON lt2.id = qc.lot_tub_id
                left join processing_plant.trips t on lt2.trip_id = t.id
                WHERE lt2.harvest_planning_id = hp.id and t.status = 'completed'
                  AND lt2.qc2_status = true
            ) AS avg_percent_defect,

            -- Total tubs
            (
                SELECT COUNT(*)
                FROM processing_plant.lot_tubs lt2
                left join processing_plant.trips t on lt2.trip_id = t.id
                WHERE lt2.harvest_planning_id = hp.id and t.status = 'completed'
            ) AS total_tubs,

            -- QC pending (qc1_status = false)
            (
                SELECT COUNT(*)
                FROM processing_plant.lot_tubs lt2
                left join processing_plant.trips t on lt2.trip_id = t.id
                WHERE lt2.harvest_planning_id = hp.id
                  AND lt2.qc1_status = false and t.status != 'cancelled'
            ) AS qc_pending,

            -- QC completed (qc1_status = true AND packing_style_id is null)
            (               
                SELECT COUNT(*)
                FROM processing_plant.lot_tubs lt2
                left join processing_plant.trips t on lt2.trip_id = t.id
                WHERE lt2.harvest_planning_id = hp.id
                  AND lt2.qc1_status = true and t.status = 'completed'
                  AND lt2.packing_style_id IS NULL
            ) AS qc_completed,

            -- Frozen count
            (
                SELECT COUNT(*)
                FROM processing_plant.lot_tubs lt2
                JOIN processing_plant.packing_styles ps2 ON ps2.id = lt2.packing_style_id
                JOIN processing_plant.trips t on lt2.trip_id = t.id
                WHERE lt2.harvest_planning_id = hp.id
                  AND LOWER(ps2.packing_style) = 'frozen' and t.status = 'completed'
            ) AS frozen_count,

            -- Chilled count
            (
                SELECT COUNT(*)
                FROM processing_plant.lot_tubs lt2
                JOIN processing_plant.packing_styles ps2 ON ps2.id = lt2.packing_style_id
                JOIN processing_plant.trips t on lt2.trip_id = t.id
                WHERE lt2.harvest_planning_id = hp.id
                  AND LOWER(ps2.packing_style) = 'chilled' and t.status = 'completed'
            ) AS chilled_count

        FROM processing_plant.harvest_planning hp
        ${whereClause}`,
        params
    );
    return rows;
}
