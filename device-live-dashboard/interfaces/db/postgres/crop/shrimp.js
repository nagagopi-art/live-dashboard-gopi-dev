import { pool } from '../../../db/db_context.js';

export const getFarmCurrentCropDetailsFromDBPost = async (farmId) => {
    const query = `
        SELECT
            cs.pond_id AS "pondId",
            cs.crop_id AS "cropId",
            cs.crop_name AS "cropName",
            CASE
                WHEN cs.stocking_date IS NOT NULL THEN
                    EXTRACT(DAY FROM NOW() - cs.stocking_date)::INT
                ELSE NULL
            END AS doc,
            cs.total_transferred_count AS "stockingNumber",
            cs.stocking_date AS "stockingDate",
            COALESCE(cs.latest_netting_abw, cs.stocking_average_abw) AS abw
        FROM crop.crop_summary cs
        WHERE cs.farm_id = $1 AND cs.crop_status = 'ACTIVE';
    `;

    const result = await pool.query(query, [farmId]);
    return result.rows;
};

export const getStockingAndLatestNettingByCropIdFromDBPost = async (cropId) => {
    const stockingQuery = `
        SELECT
            id,
            total_transferred_weight AS "totalTransferredWeight",
            average_abw AS "averageAbw",
            crop_id AS "cropId",
            created_at AS "createdAt",
            is_direct_stocking AS "isDirectStocking",
            name,
            EXTRACT(EPOCH FROM stocking_date)::INT AS "stockingDate",
            total_transferred_count::INT AS "totalTransferredCount",
            units
        FROM crop.stocking WHERE crop_id = $1;
    `;

    const nettingQuery = `
        SELECT
            id,
            crop_id AS "cropId",
            date,
            abw,
            sample_weight AS "sampleWeight",
            count,
            doc,
            awg,
            biomass,
            survival_rate AS "survivalRate",
            survival_number AS "survivalNumber",
            tcf,
            fcr,
            weekly_biomass AS "weeklyBiomass",
            weekly_tcf AS "weeklyTcf",
            weekly_awg AS "weeklyAwg",
            weekly_fcr AS "weeklyFcr",
            netting_img_url AS "nettingImgUrl",
            img_urls AS "imgUrls",
            gps_location AS "gpsLocation",
            created_from AS "createdFrom",
            created_date_time AS "createdDateTime",
            created_at AS "createdAt",
            updated_at AS "updatedAt"
        FROM crop.netting
        WHERE crop_id = $1
        ORDER BY created_date_time DESC
        LIMIT 1;
    `;

    const [stockingResult, nettingResult] = await Promise.all([
        pool.query(stockingQuery, [cropId]),
        pool.query(nettingQuery, [cropId])
    ]);

    if (stockingResult.rows.length === 0) {
        return null;
    }

    return {
        stocking: stockingResult.rows[0],
        latestNetting: nettingResult.rows[0] || null
    };
};

export const getFarmShrimpMetricsFromDBPost = async (farmId) => {
    const query = `
        WITH crop_data AS (
            SELECT
                c.id AS crop_id,
                c.pond_id,
                CASE
                    WHEN s.stocking_date IS NOT NULL THEN
                        EXTRACT(DAY FROM NOW() - s.stocking_date)::INT
                    ELSE NULL
                END AS doc,
                COALESCE(ln.abw, s.average_abw) AS abw,
                COALESCE(s.hectares, 0) AS hectares,
                COALESCE(ln.biomass, 0) AS biomass,
                COALESCE(ln.fcr, 0) AS fcr,
                COALESCE(ln.survival_rate, 0) AS survival_rate,
                CASE
                    WHEN COALESCE(ln.doc, 0) > 0 AND COALESCE(ln.abw, 0) > 0 THEN
                        COALESCE(ln.weekly_awg, 0)
                    ELSE COALESCE(ln.abw, s.average_abw)
                END AS awg
            FROM crop.crop c
            JOIN crop.stocking s ON s.crop_id = c.id
            LEFT JOIN LATERAL (
                SELECT * FROM crop.netting n
                WHERE n.crop_id = c.id
                ORDER BY n.created_date_time DESC NULLS LAST
                LIMIT 1
            ) ln ON true
            WHERE c.farm_id = $1 AND c.status = 'ACTIVE'
        )
        SELECT json_build_object(
            'totalActivePonds', COUNT(*),
            'docCategories', json_build_object(
                'less30', COUNT(CASE WHEN doc < 30 THEN 1 END),
                'between30And60', COUNT(CASE WHEN doc >= 30 AND doc < 61 THEN 1 END),
                'between61And90', COUNT(CASE WHEN doc >= 61 AND doc < 91 THEN 1 END),
                'more90', COUNT(CASE WHEN doc >= 91 THEN 1 END)
            ),
            'abwCategories', json_build_object(
                'less5', json_build_object(
                    'hectares', COALESCE(SUM(CASE WHEN abw < 5 THEN hectares ELSE 0 END), 0),
                    'biomass', COALESCE(SUM(CASE WHEN abw < 5 THEN biomass ELSE 0 END), 0)
                ),
                'between5And10', json_build_object(
                    'hectares', COALESCE(SUM(CASE WHEN abw >= 5 AND abw < 11 THEN hectares ELSE 0 END), 0),
                    'biomass', COALESCE(SUM(CASE WHEN abw >= 5 AND abw < 11 THEN biomass ELSE 0 END), 0)
                ),
                'between10And15', json_build_object(
                    'hectares', COALESCE(SUM(CASE WHEN abw >= 10 AND abw < 16 THEN hectares ELSE 0 END), 0),
                    'biomass', COALESCE(SUM(CASE WHEN abw >= 10 AND abw < 16 THEN biomass ELSE 0 END), 0)
                ),
                'between15And20', json_build_object(
                    'hectares', COALESCE(SUM(CASE WHEN abw >= 15 AND abw <= 20 THEN hectares ELSE 0 END), 0),
                    'biomass', COALESCE(SUM(CASE WHEN abw >= 15 AND abw <= 20 THEN biomass ELSE 0 END), 0)
                )
            ),
            'awg', COUNT(CASE WHEN awg < 1.5 THEN 1 END),
            'fcr', COUNT(CASE WHEN fcr > 1.3 THEN 1 END),
            'survivalRate', COUNT(CASE WHEN survival_rate < 50 THEN 1 END)
        ) AS result
        FROM crop_data;
    `;

    const result = await pool.query(query, [farmId]);
    return result.rows[0]?.result || {};
};

export const getSectorShrimpMetricsFromDBPost = async (farmId) => {
    const query = `
        WITH crop_data AS (
            SELECT
                c.sector_id,
                c.sector_name,
                c.pond_id,
                CASE
                    WHEN s.stocking_date IS NOT NULL THEN
                        EXTRACT(DAY FROM NOW() - s.stocking_date)::INT
                    ELSE NULL
                END AS doc,
                COALESCE(ln.abw, 0) AS abw,
                COALESCE(s.hectares, 0) AS hectares,
                COALESCE(ln.fcr, 0) AS fcr,
                COALESCE(ln.biomass, 0) AS biomass,
                CASE
                    WHEN COALESCE(ln.doc, 0) > 0 AND COALESCE(ln.abw, 0) > 0 THEN
                        COALESCE(ln.weekly_awg, 0)
                    ELSE COALESCE(ln.abw, 0)
                END AS awg
            FROM crop.crop c
            JOIN crop.stocking s ON s.crop_id = c.id
            LEFT JOIN LATERAL (
                SELECT * FROM crop.netting n
                WHERE n.crop_id = c.id
                ORDER BY n.created_date_time DESC NULLS LAST
                LIMIT 1
            ) ln ON true
            WHERE c.farm_id = $1 AND c.status = 'ACTIVE'
        ),
        sector_agg AS (
            SELECT
                sector_id,
                sector_name,
                COUNT(pond_id) AS active_ponds,
                MAX(doc) AS max_doc,
                SUM(biomass) AS total_biomass,
                MIN(abw) AS min_abw,
                MAX(abw) AS max_abw,
                COUNT(CASE WHEN awg < 1.5 THEN 1 END) AS ponds_less_2g_awg,
                COUNT(CASE WHEN fcr > 1.3 THEN 1 END) AS ponds_more_than_1_3_fcr
            FROM crop_data
            GROUP BY sector_id, sector_name
        )
        SELECT json_agg(json_build_object(
            'sectorId', sector_id,
            'sectorName', sector_name,
            'activePonds', active_ponds,
            'maxDoc', max_doc,
            'totalBiomass', total_biomass,
            'minAbw', min_abw,
            'maxAbw', max_abw,
            'awg', ponds_less_2g_awg,
            'fcr', ponds_more_than_1_3_fcr
        )) AS result
        FROM sector_agg;
    `;

    const result = await pool.query(query, [farmId]);
    return result.rows[0]?.result || [];
};

export const getSectorShrimpMetricsBasedOnCategoryFromDBPost = async (farmId, categories) => {
    const categoryArray = Array.isArray(categories) ? categories : [categories];

    const categoryMap = new Map();
    categoryMap.set('less30', { condition: 'doc < 30', type: 'doc' });
    categoryMap.set('between30And60', { condition: '(doc >= 30 AND doc < 61)', type: 'doc' });
    categoryMap.set('between61And90', { condition: '(doc >= 61 AND doc < 91)', type: 'doc' });
    categoryMap.set('more90', { condition: 'doc >= 91', type: 'doc' });
    categoryMap.set('less5', { condition: 'abw < 5', type: 'abw' });
    categoryMap.set('between5And10', { condition: '(abw >= 5 AND abw < 10)', type: 'abw' });
    categoryMap.set('between10And15', { condition: '(abw >= 10 AND abw < 15)', type: 'abw' });
    categoryMap.set('between15And20', { condition: '(abw >= 15 AND abw <= 20)', type: 'abw' });
    categoryMap.set('awg', { condition: 'awg < 1.5', type: 'awg' });
    categoryMap.set('fcr', { condition: 'fcr > 1.3', type: 'fcr' });
    categoryMap.set('survivalRate', { condition: 'survival_rate < 50', type: 'survivalRate' });

    const groupedConditions = {};
    categoryArray.forEach(category => {
        const mapping = categoryMap.get(category);
        if (mapping) {
            if (!groupedConditions[mapping.type]) {
                groupedConditions[mapping.type] = [];
            }
            groupedConditions[mapping.type].push(mapping.condition);
        }
    });

    const typeConditions = Object.values(groupedConditions).map(conditions => {
        if (conditions.length === 1) return conditions[0];
        return `(${conditions.join(' OR ')})`;
    });

    const whereClause = typeConditions.length > 0 ? `WHERE ${typeConditions.join(' AND ')}` : '';

    const query = `
        WITH crop_data AS (
            SELECT
                c.sector_id,
                c.sector_name,
                c.pond_id,
                CASE
                    WHEN s.stocking_date IS NOT NULL THEN
                        EXTRACT(DAY FROM NOW() - s.stocking_date)::INT
                    ELSE NULL
                END AS doc,
                COALESCE(ln.abw, 0) AS abw,
                COALESCE(s.hectares, 0) AS hectares,
                COALESCE(ln.biomass, 0) AS biomass,
                COALESCE(ln.fcr, 0) AS fcr,
                COALESCE(ln.survival_rate, 0) AS survival_rate,
                CASE
                    WHEN COALESCE(ln.doc, 0) > 0 AND COALESCE(ln.abw, 0) > 0 THEN
                        COALESCE(ln.weekly_awg, 0)
                    ELSE COALESCE(ln.abw, 0)
                END AS awg
            FROM crop.crop c
            JOIN crop.stocking s ON s.crop_id = c.id
            LEFT JOIN LATERAL (
                SELECT * FROM crop.netting n
                WHERE n.crop_id = c.id
                ORDER BY n.created_date_time DESC NULLS LAST
                LIMIT 1
            ) ln ON true
            WHERE c.farm_id = $1 AND c.status = 'ACTIVE'
        ),
        filtered_data AS (
            SELECT * FROM crop_data ${whereClause}
        ),
        sector_agg AS (
            SELECT
                sector_id,
                sector_name,
                COUNT(pond_id) AS active_ponds,
                MAX(doc) AS max_doc,
                SUM(biomass) AS total_biomass,
                MIN(abw) AS min_abw,
                MAX(abw) AS max_abw,
                COUNT(CASE WHEN awg < 1.5 THEN 1 END) AS ponds_less_2g_awg,
                COUNT(CASE WHEN fcr > 1.3 THEN 1 END) AS ponds_more_than_1_3_fcr
            FROM filtered_data
            GROUP BY sector_id, sector_name
        )
        SELECT COALESCE(json_agg(json_build_object(
            'sectorId', sector_id,
            'sectorName', sector_name,
            'activePonds', active_ponds,
            'maxDoc', max_doc,
            'totalBiomass', total_biomass,
            'minAbw', min_abw,
            'maxAbw', max_abw,
            'awg', ponds_less_2g_awg,
            'fcr', ponds_more_than_1_3_fcr
        )), '[]') AS result
        FROM sector_agg;
    `;

    const result = await pool.query(query, [farmId]);
    return result.rows[0]?.result || [];
};

export const getAllNettingsForCurrentCropByPondIdFromDBPost = async (pondId) => {
    const stockingQuery = `
        SELECT
            id,
            total_transferred_weight AS "totalTransferredWeight",
            average_abw AS "averageAbw",
            crop_id AS "cropId",
            created_at AS "createdAt",
            is_direct_stocking AS "isDirectStocking",
            name,
            EXTRACT(EPOCH FROM stocking_date)::INT AS "stockingDate",
            total_transferred_count::INT AS "totalTransferredCount",
            units
        FROM crop.stocking
        WHERE crop_id = (
            SELECT id FROM crop.crop
            WHERE pond_id = $1 AND status = 'ACTIVE'
            LIMIT 1
        );
    `;

    const nettingsQuery = `
        SELECT
            id,
            date,
            doc,
            abw,
            awg,
            biomass,
            survival_rate AS "survivalRate",
            survival_number AS "survivalNumber",
            tcf,
            fcr,
            sample_weight AS "sampleWeight",
            gps_location AS "gpsLocation",
            netting_img_url AS image,
            created_date_time::BIGINT AS "createdDateTime",
            weekly_biomass AS "weeklyBiomass",
            weekly_tcf AS "weeklyTcf",
            weekly_awg AS "weeklyAwg",
            weekly_fcr AS "weeklyFcr",
            count,
            img_urls AS "imgUrls"
        FROM crop.netting
        WHERE crop_id = (
            SELECT id FROM crop.crop
            WHERE pond_id = $1 AND status = 'ACTIVE'
            LIMIT 1
        )
        ORDER BY created_date_time DESC;
    `;

    const [stockingResult, nettingsResult] = await Promise.all([
        pool.query(stockingQuery, [pondId]),
        pool.query(nettingsQuery, [pondId])
    ]);

    return {
        stocking: stockingResult.rows[0] || null,
        nettings: nettingsResult.rows
    };
};

export const getPondShrimpMetricsBasedOnCategoryFromDBPost = async (farmId, sectorId, categories) => {
    const categoryArray = Array.isArray(categories) ? categories : [categories];

    const categoryMap = new Map();
    categoryMap.set('less30', { condition: 'doc < 30', type: 'doc' });
    categoryMap.set('between30And60', { condition: '(doc >= 30 AND doc < 61)', type: 'doc' });
    categoryMap.set('between61And90', { condition: '(doc >= 61 AND doc < 91)', type: 'doc' });
    categoryMap.set('more90', { condition: 'doc >= 91', type: 'doc' });
    categoryMap.set('less5', { condition: 'abw < 5', type: 'abw' });
    categoryMap.set('between5And10', { condition: '(abw >= 5 AND abw < 10)', type: 'abw' });
    categoryMap.set('between10And15', { condition: '(abw >= 10 AND abw < 15)', type: 'abw' });
    categoryMap.set('between15And20', { condition: '(abw >= 15 AND abw <= 20)', type: 'abw' });
    categoryMap.set('awg', { condition: 'awg < 1.5', type: 'awg' });
    categoryMap.set('fcr', { condition: 'fcr > 1.3', type: 'fcr' });
    categoryMap.set('survivalRate', { condition: 'survival_rate < 50', type: 'survivalRate' });

    const groupedConditions = {};
    categoryArray.forEach(category => {
        const mapping = categoryMap.get(category);
        if (mapping) {
            if (!groupedConditions[mapping.type]) {
                groupedConditions[mapping.type] = [];
            }
            groupedConditions[mapping.type].push(mapping.condition);
        }
    });

    const typeConditions = Object.values(groupedConditions).map(conditions => {
        if (conditions.length === 1) return conditions[0];
        return `(${conditions.join(' OR ')})`;
    });

    const whereClause = typeConditions.length > 0 ? `WHERE ${typeConditions.join(' AND ')}` : '';
    const sectorFilter = sectorId ? `AND c.sector_id = $2` : '';
    const params = sectorId ? [farmId, sectorId] : [farmId];

    const query = `
        WITH crop_data AS (
            SELECT
                c.pond_id,
                c.pond_name,
                CASE
                    WHEN s.stocking_date IS NOT NULL THEN
                        EXTRACT(DAY FROM NOW() - s.stocking_date)::INT
                    ELSE NULL
                END AS doc,
                COALESCE(ln.abw, 0) AS abw,
                COALESCE(s.hectares, 0) AS hectares,
                COALESCE(ln.biomass, 0) AS biomass,
                COALESCE(ln.fcr, 0) AS fcr,
                COALESCE(ln.survival_rate, 0) AS survival_rate,
                CASE
                    WHEN COALESCE(ln.doc, 0) > 0 AND COALESCE(ln.abw, 0) > 0 THEN
                        COALESCE(ln.weekly_awg, 0)
                    ELSE COALESCE(ln.abw, 0)
                END AS awg
            FROM crop.crop c
            JOIN crop.stocking s ON s.crop_id = c.id
            LEFT JOIN LATERAL (
                SELECT * FROM crop.netting n
                WHERE n.crop_id = c.id
                ORDER BY n.created_date_time DESC NULLS LAST
                LIMIT 1
            ) ln ON true
            WHERE c.farm_id = $1 AND c.status = 'ACTIVE' ${sectorFilter}
        ),
        filtered_data AS (
            SELECT * FROM crop_data ${whereClause}
        )
        SELECT COALESCE(json_agg(json_build_object(
            'pondId', pond_id,
            'pondName', pond_name,
            'doc', doc,
            'biomass', biomass,
            'abw', abw,
            'awg', awg,
            'hectares', hectares,
            'fcr', fcr,
            'survivalRate', survival_rate
        )), '[]') AS result
        FROM filtered_data;
    `;

    const result = await pool.query(query, params);
    return result.rows[0]?.result || [];
};
