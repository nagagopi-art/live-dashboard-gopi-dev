import { pool } from "../db_context.js";

export async function insertHarvestQualityToDB({
    harvest_planning_id,
    packing_type,
    report_type,
    time,
    grade_id,
    colour,
    material_temp,
    quality,
    weight_analysed_kg,
    count_per_kg,
    no_of_pieces,
    large,
    small,
    ratio,
    normal_colour,
    abnormal_colour,
    molts,
    soft_shell,
    semi_soft,
    red_head,
    head_drop,
    necrosis,
    broken_membrane,
    broken_heads,
    yellow_gill,
    damage_shell,
    foreign_matter,
    frozen_weight_kg,
    de_frozen_weight_kg,
    product_core_temp,
    dehydration,
    total,
    filling_weight_kg,
    thawed_net_wt_kg,
    remarks,
    melanosis,
    black_gill
}) {
    const sql = `
        INSERT INTO processing_plant.harvest_quality (
            harvest_planning_id,
            packing_type,
            report_type,
            "time",
            grade_id,
            colour,
            material_temp,
            quality,
            weight_analysed_kg,
            count_per_kg,
            no_of_pieces,
            "large",
            small,
            ratio,
            normal_colour,
            abnormal_colour,
            molts,
            soft_shell,
            semi_soft,
            red_head,
            head_drop,
            necrosis,
            broken_membrane,
            broken_heads,
            yellow_gill,
            damage_shell,
            foreign_matter,
            frozen_weight_kg,
            de_frozen_weight_kg,
            product_core_temp,
            dehydration,
            total,
            filling_weight_kg,
            thawed_net_wt_kg,
            remarks,
            melanosis,
            black_gill,
            created_at,
            updated_at
        ) VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
            $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
            $21, $22, $23, $24, $25, $26, $27, $28, $29, $30,
            $31, $32, $33, $34, $35, $36, $37, now(), now()
        ) RETURNING *;
    `;

    const params = [
        harvest_planning_id,
        packing_type,
        report_type,
        time,
        grade_id,
        colour,
        material_temp,
        quality,
        weight_analysed_kg,
        count_per_kg,
        no_of_pieces,
        large,
        small,
        ratio,
        normal_colour,
        abnormal_colour,
        molts,
        soft_shell,
        semi_soft,
        red_head,
        head_drop,
        necrosis,
        broken_membrane,
        broken_heads,
        yellow_gill,
        damage_shell,
        foreign_matter,
        frozen_weight_kg,
        de_frozen_weight_kg,
        product_core_temp,
        dehydration,
        total,
        filling_weight_kg,
        thawed_net_wt_kg,
        remarks,
        melanosis,
        black_gill
    ];

    const result = await pool.query(sql, params);
    return result.rows[0];
}

export async function updateHarvestQualityToDB(payload) {
    const { id, ...fields } = payload;
    
    if (!id) {
        throw new Error("ID is required for update");
    }
    
    const setClauses = [];
    const params = [];
    let idx = 2;
    
    // Map of field names to handle quoted column names
    const columnMap = {
        'time': '"time"',
        'large': '"large"'
    };
    
    for (const [key, value] of Object.entries(fields)) {
        if (typeof value !== 'undefined') {
            const columnName = columnMap[key] || key;
            setClauses.push(`${columnName} = $${idx}`);
            params.push(value);
            idx++;
        }
    }
    
    if (setClauses.length === 0) {
        throw new Error("No fields to update");
    }
    
    const sql = `
        UPDATE processing_plant.harvest_quality
        SET ${setClauses.join(', ')}, updated_at = now()
        WHERE id = $1
        RETURNING *;
    `;
    
    const result = await pool.query(sql, [id, ...params]);
    
    if (result.rows.length === 0) {
        throw new Error("Record not found");
    }
    
    return result.rows[0];
}

export async function getHarvestQualitySummaryFromDB(harvest_planning_id, report_type, packing_type) {
    // Build WHERE conditions for the CTE
    const conditions = [];
    const params = [];
    let paramIndex = 1;
    
    if (harvest_planning_id) {
        conditions.push(`hq.harvest_planning_id = $${paramIndex}`);
        params.push(harvest_planning_id);
        paramIndex++;
    }
    
    if (report_type) {
        conditions.push(`LOWER(hq.report_type) = LOWER($${paramIndex})`);
        params.push(report_type);
        paramIndex++;
    }

    if (packing_type) {
        conditions.push(`LOWER(hq.packing_type) = LOWER($${paramIndex})`);
        params.push(packing_type);
        paramIndex++;
    }
    
    if (packing_type) {
        conditions.push(`LOWER(hq.packing_type) = LOWER($${paramIndex})`);
        params.push(packing_type);
        paramIndex++;
    }
    
    const whereClause = conditions.length > 0 ? conditions.join(' AND ') : '1=1';
    
    // Build WHERE clause for harvest_planning
    const hpWhereClause = harvest_planning_id ? `hp.id = $1` : '1=1';
    
    const sql = `
        WITH hq_filtered AS (
            SELECT
                *,
                (
                    COALESCE(molts, 0)
                    + COALESCE(soft_shell, 0)
                    + COALESCE(semi_soft, 0)
                    + COALESCE(red_head, 0)
                    + COALESCE(head_drop, 0)
                    + COALESCE(necrosis, 0)
                    + COALESCE(broken_membrane, 0)
                    + COALESCE(broken_heads, 0)
                    + COALESCE(yellow_gill, 0)
                    + COALESCE(damage_shell, 0)
                    + COALESCE(black_gill, 0)
                ) AS defect_sum
            FROM processing_plant.harvest_quality hq
            WHERE ${whereClause}
        )
        SELECT
            hp.id AS harvest_planning_id,
            hp.lot_id,
            hp.pond_name,

            
            -- Total tubs
            (
                SELECT COUNT(*)
                FROM processing_plant.lot_tubs lt
                WHERE lt.harvest_planning_id = hp.id
            ) AS total_tubs,
            
            -- Moved to frozen count
            (
                SELECT COUNT(*)::int
                FROM processing_plant.lot_tubs lt2
                JOIN processing_plant.packing_styles ps2 ON ps2.id = lt2.packing_style_id
                WHERE lt2.harvest_planning_id = hp.id
                  AND LOWER(ps2.packing_style) = 'frozen'
            ) AS moved_to_frozen,
            
            -- Moved to chilled count
            (
                SELECT COUNT(*)::int
                FROM processing_plant.lot_tubs lt2
                JOIN processing_plant.packing_styles ps2 ON ps2.id = lt2.packing_style_id
                WHERE lt2.harvest_planning_id = hp.id
                  AND LOWER(ps2.packing_style) = 'chilled'
            ) AS moved_to_chilled,
            
            -- Samples count
            (SELECT COUNT(*) FROM hq_filtered WHERE hq_filtered.harvest_planning_id = hp.id) AS samples,
            
            -- Uniformity avg ratio
            (SELECT AVG(ratio) FROM hq_filtered WHERE hq_filtered.harvest_planning_id = hp.id) AS uniformity_avg_ratio,
            
            -- Only normal colour avg
            (SELECT AVG(normal_colour) FROM hq_filtered WHERE hq_filtered.harvest_planning_id = hp.id) AS normal_colour_avg,
            
            -- Defects min - max format
            (
                SELECT
                    CONCAT(
                        COALESCE(MIN(defect_sum), 0)::int,
                        '-',
                        COALESCE(MAX(defect_sum), 0)::int
                    )
                FROM hq_filtered
                WHERE hq_filtered.harvest_planning_id = hp.id
            ) AS defects_min_max
            
        FROM processing_plant.harvest_planning hp
        WHERE ${hpWhereClause}
        AND EXISTS (SELECT 1 FROM hq_filtered WHERE hq_filtered.harvest_planning_id = hp.id);
    `;
    
    const result = await pool.query(sql, params);
    return result.rows;
}

export async function getHarvestQualitySummaryWithSamplesFromDB(report_type, packing_type) {
    const hqConditions = [];
    const params = [];
    let paramIndex = 1;

    
    
    if (report_type) {
        hqConditions.push(`LOWER(hq.report_type) = LOWER($${paramIndex})`);
        params.push(report_type);
        paramIndex++;
    }
    
    if (packing_type) {
        hqConditions.push(`(hq.packing_type IS NULL OR LOWER(hq.packing_type) = LOWER($${paramIndex}))`);
        params.push(packing_type);
        paramIndex++;
    }
    
    const hqWhereClause = hqConditions.length > 0 ? hqConditions.join(' AND ') : '1=1';
    
    const sql = `
        WITH hq_filtered AS (
            SELECT
                hq.*,
                g.grade,
                (
                    COALESCE(hq.molts, 0)
                    + COALESCE(hq.soft_shell, 0)
                    + COALESCE(hq.semi_soft, 0)
                    + COALESCE(hq.red_head, 0)
                    + COALESCE(hq.head_drop, 0)
                    + COALESCE(hq.necrosis, 0)
                    + COALESCE(hq.broken_membrane, 0)
                    + COALESCE(hq.broken_heads, 0)
                    + COALESCE(hq.yellow_gill, 0)
                    + COALESCE(hq.damage_shell, 0)
                    + COALESCE(hq.black_gill, 0)
                ) AS defect_sum
            FROM processing_plant.harvest_quality hq
            LEFT JOIN processing_plant.grades g ON g.id = hq.grade_id
            WHERE ${hqWhereClause}
        )
        SELECT
            hp.id AS harvest_planning_id,
            hp.lot_id,
            hp.pond_name,
            
            -- Uniformity avg ratio (only from harvest_quality if exists)
            (SELECT AVG(ratio) FROM hq_filtered WHERE hq_filtered.harvest_planning_id = hp.id) AS uniformity_avg_ratio,
            
            -- Only normal colour avg (only from harvest_quality if exists)
            (SELECT AVG(normal_colour) FROM hq_filtered WHERE hq_filtered.harvest_planning_id = hp.id) AS normal_colour_avg,
            
            -- Defects min - max format (only from harvest_quality if exists)
            (
                SELECT
                    CASE 
                        WHEN COUNT(*) = 0 THEN NULL
                        ELSE CONCAT(
                            COALESCE(MIN(defect_sum), 0),
                            '-',
                            COALESCE(MAX(defect_sum), 0)
                        )
                    END
                FROM hq_filtered
                WHERE hq_filtered.harvest_planning_id = hp.id
            ) AS defects_min_max,
            
            -- Samples count
            (SELECT COUNT(*) FROM hq_filtered WHERE hq_filtered.harvest_planning_id = hp.id) AS samples_count,
            
            -- Samples as JSON array (returns empty array if no samples from harvest_quality)
            COALESCE(
                (
                    SELECT json_agg(
                        json_build_object(
                            'time', hqf."time"::text,
                            'grade', hqf.grade,
                            'colour', hqf.colour,
                            'material_temp', hqf.material_temp,
                            'quality', hqf.quality,
                            'weight_analysed_kg', hqf.weight_analysed_kg,
                            'count_per_kg', hqf.count_per_kg,
                            'no_of_pieces', hqf.no_of_pieces,
                            'large', hqf."large",
                            'small', hqf.small,
                            'ratio', hqf.ratio,
                            'normal_colour', hqf.normal_colour,
                            'abnormal_colour', hqf.abnormal_colour,
                            'molts', hqf.molts,
                            'soft_shell', hqf.soft_shell,
                            'semi_soft', hqf.semi_soft,
                            'red_head', hqf.red_head,
                            'head_drop', hqf.head_drop,
                            'necrosis', hqf.necrosis,
                            'broken_membrane', hqf.broken_membrane,
                            'broken_heads', hqf.broken_heads,
                            'yellow_gill', hqf.yellow_gill,
                            'damage_shell', hqf.damage_shell,
                            'foreign_matter', hqf.foreign_matter,
                            'frozen_weight_kg', hqf.frozen_weight_kg,
                            'de_frozen_weight_kg', hqf.de_frozen_weight_kg,
                            'product_core_temp', hqf.product_core_temp,
                            'dehydration', hqf.dehydration,
                            'filling_weight_kg',hqf.filling_weight_kg,
                            'thawed_net_wt_kg', hqf.thawed_net_wt_kg,
                            'remarks', hqf.remarks,
                            'total', hqf.total,
                            'black_gill', hqf.black_gill
                        )
                        ORDER BY hqf.created_at DESC
                    )
                    FROM hq_filtered hqf
                    WHERE hqf.harvest_planning_id = hp.id
                ),
                '[]'::json
            ) AS samples
            
        FROM processing_plant.harvest_planning hp
        ORDER BY hp.id DESC;
    `;
    
    const result = await pool.query(sql, params);
    return result.rows;
}

// ==================== V2 FUNCTIONS ====================
// V2 versions remove packing_type parameter and lot_tubs/packing_styles logic

export async function getHarvestQualitySummaryV2FromDB(harvest_planning_id, report_type, packing_type) {
    const conditions = [];
    const params = [];
    let paramIndex = 1;
    
    if (harvest_planning_id) {
        conditions.push(`hq.harvest_planning_id = $${paramIndex}`);
        params.push(harvest_planning_id);
        paramIndex++;
    }
    
    if (report_type) {
        conditions.push(`LOWER(hq.report_type) = LOWER($${paramIndex})`);
        params.push(report_type);
        paramIndex++;
    }

    if (packing_type) {
        conditions.push(`LOWER(hq.packing_type) = LOWER($${paramIndex})`);
        params.push(packing_type);
        paramIndex++;
    }
    
    const whereClause = conditions.length > 0 ? conditions.join(' AND ') : '1=1';
    const hpWhereClause = harvest_planning_id ? `hp.id = $1` : '1=1';

    const includeForeignMatter = packing_type && packing_type.toLowerCase().trim() === 'chilled';
    
    const sql = `
        WITH hq_filtered AS (
            SELECT
                *,
                (
                    COALESCE(molts, 0)
                    + COALESCE(soft_shell, 0)
                    + COALESCE(semi_soft, 0)
                    + COALESCE(red_head, 0)
                    + COALESCE(head_drop, 0)
                    + COALESCE(necrosis, 0)
                    + COALESCE(broken_membrane, 0)
                    + COALESCE(broken_heads, 0)
                    + COALESCE(yellow_gill, 0)
                    + COALESCE(damage_shell, 0)
                    + COALESCE(melanosis, 0)
                    + COALESCE(black_gill, 0)
                ) AS defect_sum
            FROM processing_plant.harvest_quality hq
            WHERE ${whereClause}
        )
        SELECT
            hp.id AS harvest_planning_id,
            hp.lot_id,
            hp.pond_name,
            
            -- Samples count
            (SELECT COUNT(*) FROM hq_filtered WHERE hq_filtered.harvest_planning_id = hp.id) AS samples,
            
            -- Uniformity avg ratio
            (SELECT AVG(ratio) FROM hq_filtered WHERE hq_filtered.harvest_planning_id = hp.id) AS uniformity_avg_ratio,
            
            -- Only normal colour avg
            (SELECT AVG(normal_colour) FROM hq_filtered WHERE hq_filtered.harvest_planning_id = hp.id) AS normal_colour_avg,
            
            -- Defects min - max format
            (
                SELECT
                    CONCAT(
                        COALESCE(MIN(defect_sum), 0),
                        '-',
                        COALESCE(MAX(defect_sum), 0)
                    )
                FROM hq_filtered
                WHERE hq_filtered.harvest_planning_id = hp.id
            ) AS defects_min_max
            
        FROM processing_plant.harvest_planning hp
        WHERE ${hpWhereClause}
        AND EXISTS (SELECT 1 FROM hq_filtered WHERE hq_filtered.harvest_planning_id = hp.id);
    `;
    
    const result = await pool.query(sql, params);
    return result.rows;
}

export async function getHarvestQualitySummaryWithSamplesV2FromDB(report_type, packing_type) {
    const hqConditions = [];
    const params = [];
    let paramIndex = 1;
    
    if (report_type) {
        hqConditions.push(`LOWER(TRIM(hq.report_type)) = LOWER(TRIM($${paramIndex}))`);
        params.push(report_type);
        paramIndex++;
    }

    if (packing_type) {
        hqConditions.push(`LOWER(TRIM(hq.packing_type)) = LOWER(TRIM($${paramIndex}))`);
        params.push(packing_type);
        paramIndex++;
    }
    
    const hqWhereClause = hqConditions.length > 0 ? hqConditions.join(' AND ') : '1=1';

    const includeForeignMatter = packing_type && packing_type.toLowerCase().trim() === 'chilled';
    
    const sql = `
        WITH hq_filtered AS (
            SELECT
                hq.*,
                g.grade,
                (
                    COALESCE(hq.molts, 0)
                    + COALESCE(hq.soft_shell, 0)
                    + COALESCE(hq.semi_soft, 0)
                    + COALESCE(hq.red_head, 0)
                    + COALESCE(hq.head_drop, 0)
                    + COALESCE(hq.necrosis, 0)
                    + COALESCE(hq.broken_membrane, 0)
                    + COALESCE(hq.broken_heads, 0)
                    + COALESCE(hq.yellow_gill, 0)
                    + COALESCE(hq.damage_shell, 0)
                    + COALESCE(hq.melanosis, 0)
                    + COALESCE(hq.black_gill, 0)
                ) AS defect_sum
            FROM processing_plant.harvest_quality hq
            LEFT JOIN processing_plant.grades g ON g.id = hq.grade_id
            WHERE ${hqWhereClause}
        )
        SELECT
            hp.id AS harvest_planning_id,
            hp.lot_id,
            hp.pond_name,
            
            -- Total tubs from completed trips
            COALESCE((
                SELECT SUM(t.tubcount)
                FROM processing_plant.trips t
                WHERE t.harvest_planning_id = hp.id
                  AND t.status = 'completed'
                  AND t.qc1_status = true
            ), 0) AS total_tubs,
            
            -- Uniformity avg ratio
            COALESCE((SELECT AVG(ratio) FROM hq_filtered WHERE hq_filtered.harvest_planning_id = hp.id), 0) AS uniformity_avg_ratio,
            
            -- Only normal colour avg
            COALESCE((SELECT AVG(normal_colour) FROM hq_filtered WHERE hq_filtered.harvest_planning_id = hp.id), 0) AS normal_colour_avg,
            
            -- Defects min - max format
            (
                SELECT
                    CASE 
                        WHEN COUNT(*) = 0 THEN NULL
                        ELSE CONCAT(
                            COALESCE(MIN(defect_sum), 0)::int,
                            '-',
                            COALESCE(MAX(defect_sum), 0)::int
                        )
                    END
                FROM hq_filtered
                WHERE hq_filtered.harvest_planning_id = hp.id
            ) AS defects_min_max,
            
            -- Samples count
            COALESCE((SELECT COUNT(*) FROM hq_filtered WHERE hq_filtered.harvest_planning_id = hp.id), 0) AS samples_count,
            
            -- Samples as JSON array
            COALESCE(
                (
                    SELECT json_agg(
                        json_build_object(
                            'id', hqf.id,
                            'time', hqf."time"::text,
                            'packing_type', hqf.packing_type,
                            'report_type', hqf.report_type,
                            'grade', hqf.grade,
                            'colour', hqf.colour,
                            'material_temp', hqf.material_temp,
                            'quality', hqf.quality,
                            'weight_analysed_kg', hqf.weight_analysed_kg,
                            'count_per_kg', hqf.count_per_kg,
                            'no_of_pieces', hqf.no_of_pieces,
                            'large', hqf."large",
                            'small', hqf.small,
                            'ratio', hqf.ratio,
                            'normal_colour', hqf.normal_colour,
                            'abnormal_colour', hqf.abnormal_colour,
                            'molts', hqf.molts,
                            'soft_shell', hqf.soft_shell,
                            'semi_soft', hqf.semi_soft,
                            'red_head', hqf.red_head,
                            'head_drop', hqf.head_drop,
                            'necrosis', hqf.necrosis,
                            'broken_membrane', hqf.broken_membrane,
                            'broken_heads', hqf.broken_heads,
                            'yellow_gill', hqf.yellow_gill,
                            'damage_shell', hqf.damage_shell,
                            'foreign_matter', hqf.foreign_matter,
                            'frozen_weight_kg', hqf.frozen_weight_kg,
                            'de_frozen_weight_kg', hqf.de_frozen_weight_kg,
                            'product_core_temp', hqf.product_core_temp,
                            'dehydration', hqf.dehydration,
                            'filling_weight_kg', hqf.filling_weight_kg,
                            'thawed_net_wt_kg', hqf.thawed_net_wt_kg,
                            'remarks', hqf.remarks,
                            'total', hqf.total,
                            'melanosis', hqf.melanosis,
                            'black_gill', hqf.black_gill
                        )
                        ORDER BY hqf.created_at DESC
                    )
                    FROM hq_filtered hqf
                    WHERE hqf.harvest_planning_id = hp.id
                ),
                '[]'::json
            ) AS samples
            
        FROM processing_plant.harvest_planning hp
        WHERE hp.is_packing_completed = false and hp.status not in ('harvestPlanned', 'acknowledged', 'completed')
        ORDER BY hp.id DESC;
    `;
    
    const result = await pool.query(sql, params);
    return result.rows;
}



export async function getHarvestQualitySummaryWithSamplesV3fromDB(report_type, packing_type) {
    const hqConditions = [];
    const params = [];
    let paramIndex = 1;
    
    if (report_type) {
        hqConditions.push(`LOWER(TRIM(hq.report_type)) = LOWER(TRIM($${paramIndex}))`);
        params.push(report_type);
        paramIndex++;
    }

    if (packing_type) {
        hqConditions.push(`LOWER(TRIM(hq.packing_type)) = LOWER(TRIM($${paramIndex}))`);
        params.push(packing_type);
        paramIndex++;
    }
    
    const hqWhereClause = hqConditions.length > 0 ? hqConditions.join(' AND ') : '1=1';

    const includeForeignMatter = packing_type && packing_type.toLowerCase().trim() === 'chilled';
    
    const sql = `
        WITH hq_filtered AS (
            SELECT
                hq.*,
                g.grade,
                (
                    COALESCE(hq.molts, 0)
                    + COALESCE(hq.soft_shell, 0)
                    + COALESCE(hq.semi_soft, 0)
                    + COALESCE(hq.red_head, 0)
                    + COALESCE(hq.head_drop, 0)
                    + COALESCE(hq.necrosis, 0)
                    + COALESCE(hq.broken_membrane, 0)
                    + COALESCE(hq.broken_heads, 0)
                    + COALESCE(hq.yellow_gill, 0)
                    + COALESCE(hq.damage_shell, 0)
                    + COALESCE(hq.melanosis, 0)
                    + COALESCE(hq.black_gill, 0)
                ) AS defect_sum
            FROM processing_plant.harvest_quality hq
            LEFT JOIN processing_plant.grades g ON g.id = hq.grade_id
            WHERE ${hqWhereClause}
        )
        SELECT
            hp.id AS harvest_planning_id,
            hp.lot_id,
            hp.pond_name,
            
            -- Total tubs from completed trips
            COALESCE((
                SELECT SUM(t.tubcount)
                FROM processing_plant.trips t
                WHERE t.harvest_planning_id = hp.id
                  AND t.status = 'completed'
                  AND t.qc1_status = true
            ), 0) AS total_tubs,
            
            -- Uniformity avg ratio
            COALESCE((SELECT AVG(ratio) FROM hq_filtered WHERE hq_filtered.harvest_planning_id = hp.id), 0) AS uniformity_avg_ratio,
            
            -- Only normal colour avg
            COALESCE((SELECT AVG(normal_colour) FROM hq_filtered WHERE hq_filtered.harvest_planning_id = hp.id), 0) AS normal_colour_avg,
            
            -- Defects min - max format
            (
                SELECT
                    CASE 
                        WHEN COUNT(*) = 0 THEN NULL
                        ELSE CONCAT(
                            COALESCE(MIN(defect_sum), 0)::int,
                            '-',
                            COALESCE(MAX(defect_sum), 0)::int
                        )
                    END
                FROM hq_filtered
                WHERE hq_filtered.harvest_planning_id = hp.id
            ) AS defects_min_max,
            
            -- Samples count
            COALESCE((SELECT COUNT(*) FROM hq_filtered WHERE hq_filtered.harvest_planning_id = hp.id), 0) AS samples_count,
            
            -- Samples as JSON array
            COALESCE(
                (
                    SELECT json_agg(
                        json_build_object(
                            'time', hqf."time"::text,
                            'packing_type', hqf.packing_type,
                            'report_type', hqf.report_type,
                            'grade', hqf.grade,
                            'colour', hqf.colour,
                            'material_temp', hqf.material_temp,
                            'quality', hqf.quality,
                            'weight_analysed_kg', hqf.weight_analysed_kg,
                            'count_per_kg', hqf.count_per_kg,
                            'no_of_pieces', hqf.no_of_pieces,
                            'large', hqf."large",
                            'small', hqf.small,
                            'ratio', hqf.ratio,
                            'normal_colour', hqf.normal_colour,
                            'abnormal_colour', hqf.abnormal_colour,
                            'molts', hqf.molts,
                            'soft_shell', hqf.soft_shell,
                            'semi_soft', hqf.semi_soft,
                            'red_head', hqf.red_head,
                            'head_drop', hqf.head_drop,
                            'necrosis', hqf.necrosis,
                            'broken_membrane', hqf.broken_membrane,
                            'broken_heads', hqf.broken_heads,
                            'yellow_gill', hqf.yellow_gill,
                            'damage_shell', hqf.damage_shell,
                            'foreign_matter', hqf.foreign_matter,
                            'frozen_weight_kg', hqf.frozen_weight_kg,
                            'de_frozen_weight_kg', hqf.de_frozen_weight_kg,
                            'product_core_temp', hqf.product_core_temp,
                            'dehydration', hqf.dehydration,
                            'filling_weight_kg', hqf.filling_weight_kg,
                            'thawed_net_wt_kg', hqf.thawed_net_wt_kg,
                            'remarks', hqf.remarks,
                            'total', hqf.total,
                            'melanosis', hqf.melanosis,
                            'black_gill', hqf.black_gill
                        )
                        ORDER BY hqf.created_at DESC
                    )
                    FROM hq_filtered hqf
                    WHERE hqf.harvest_planning_id = hp.id
                ),
                '[]'::json
            ) AS samples
            
        FROM processing_plant.harvest_planning hp
    `;
    
    const result = await pool.query(sql, params);
    return result.rows;
}

