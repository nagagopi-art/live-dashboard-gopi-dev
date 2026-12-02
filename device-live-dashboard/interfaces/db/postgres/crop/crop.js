import { nanoid } from 'nanoid';
import moment from 'moment-timezone';
import { logger } from '../../../logger.js';
import { getTotalCumulativeFeedFromTimewiseAgg } from '../../feeder-sensor.js';
import { pool } from '../../db_context.js';
import { driver } from '../../neo4j_context.js';

const buildCropSelect = () => `
    SELECT
        c.id,
        c.name,
        c.pond_id AS "pondId",
        c.pond_name AS "pondName",
        c.sector_id AS "sectorId",
        c.sector_name AS "sectorName",
        c.farm_id AS "farmId",
        c.farm_name AS "farmName",
        c.genetic_code AS "geneticCode",
        c.genetic_name AS "geneticName",
        c.batch_number AS "batchNumber",
        c.laboratory,
        c.status,
        c.previous_crop_status AS "previousCropStatus",
        c.harvest_requested AS "harvestRequested",
        c.hatchery_session_id AS "hatcherySessionId",
        c.created_at AS "createdAt",
        c.updated_at AS "updatedAt",
        c.ended_on AS "endedOn",
        CASE
            WHEN s.id IS NULL THEN NULL
            ELSE json_build_object(
                'id', s.id,
                'cropId', s.crop_id,
                'name', s.name,
                'stockingDate', EXTRACT(EPOCH FROM s.stocking_date)::INT,
                'totalTransferredCount', s.total_transferred_count::INT,
                'totalTransferredWeight', s.total_transferred_weight,
                'averageAbw', s.average_abw,
                'units', s.units,
                'isDirectStocking', s.is_direct_stocking,
                'hectares', s.hectares,
                'shiftedFromPondId', s.shifted_from_pond_id,
                'shiftedFromCropId', s.shifted_from_crop_id,
                'createdAt', s.created_at,
                'updatedAt', s.updated_at
            )
        END AS stocking,
        COALESCE(h.harvests, '[]'::json) AS harvests,
        COALESCE(n.nettings, '[]'::json) AS nettings,
        COALESCE(sh.shiftings, '[]'::json) AS shiftings
    FROM crop.crop c
    LEFT JOIN crop.stocking s
        ON s.crop_id = c.id
    LEFT JOIN LATERAL (
        SELECT json_agg(
            json_build_object(
                'id', h.id,
                'cropId', h.crop_id,
                'name', h.name,
                'harvestedType', h.harvested_type,
                'harvestedWeight', h.harvested_weight,
                'harvestedShrimp', h.harvested_shrimp::INT,
                'abw', h.abw,
                'fcr', h.fcr,
                'survivalRate', h.survival_rate,
                'tcf', h.tcf,
                'date', h.date,
                'createdDateTime', EXTRACT(EPOCH FROM h.created_date_time)::BIGINT,
                'attachedVehicle', h.attached_vehicle,
                'gpsLocation', h.gps_location,
                'imageId', h.image_id,
                'imageUrl', h.image_url,
                'remarks', h.remarks,
                'sizeVariation', h.size_variation,
                'createdAt', h.created_at,
                'updatedAt', h.updated_at
            )
            ORDER BY h.created_at DESC NULLS LAST, h.created_date_time DESC NULLS LAST
        ) AS harvests
        FROM crop.harvest h
        WHERE h.crop_id = c.id
    ) h ON true
    LEFT JOIN LATERAL (
        SELECT json_agg(
            json_build_object(
                'id', n.id,
                'cropId', n.crop_id,
                'date', n.date,
                'abw', n.abw,
                'sampleWeight', n.sample_weight,
                'count', n.count,
                'doc', n.doc,
                'awg', n.awg,
                'biomass', n.biomass,
                'survivalRate', n.survival_rate,
                'survivalNumber', n.survival_number,
                'tcf', n.tcf,
                'fcr', n.fcr,
                'weeklyBiomass', n.weekly_biomass,
                'weeklyTcf', n.weekly_tcf,
                'weeklyAwg', n.weekly_awg,
                'weeklyFcr', n.weekly_fcr,
                'nettingImgUrl', n.netting_img_url,
                'imgUrls', n.img_urls,
                'gpsLocation', n.gps_location,
                'createdFrom', n.created_from,
                'createdDateTime', n.created_date_time,
                'createdAt', n.created_at,
                'updatedAt', n.updated_at
            )
            ORDER BY n.created_at DESC NULLS LAST, n.created_date_time DESC NULLS LAST
        ) AS nettings
        FROM crop.netting n
        WHERE n.crop_id = c.id
    ) n ON true
    LEFT JOIN LATERAL (
        SELECT json_agg(
            json_build_object(
                'id', sh.id,
                'cropId', sh.crop_id,
                'fromPondId', sh.from_pond_id,
                'toPondId', sh.to_pond_id,
                'fromCropId', sh.from_crop_id,
                'transferredCount', sh.transferred_count,
                'transferredWeight', sh.transferred_weight,
                'createdAt', sh.created_at,
                'updatedAt', sh.updated_at
            )
            ORDER BY sh.created_at DESC NULLS LAST
        ) AS shiftings
        FROM crop.shifting sh
        WHERE sh.crop_id = c.id
    ) sh ON true
`;

export const getCropDetailsWithHierarchyFromDBPost = async (isActive) => {
    const query = `
        ${buildCropSelect()}
        WHERE c.status = $1
        ORDER BY c.created_at DESC NULLS LAST, c.updated_at DESC NULLS LAST;
    `;

    const result = await pool.query(query, [isActive ? 'ACTIVE' : 'HARVESTED']);
    return result.rows;
};

export const getLatestCropDetailsFromDBPost = async (isActive) => {
    const query = `
        SELECT
            details.id,
            details.name,
            details."pondId",
            details."pondName",
            details."sectorId",
            details."sectorName",
            details."farmId",
            details."farmName",
            details."geneticCode",
            details."geneticName",
            details."batchNumber",
            details.laboratory,
            details.status,
            details."previousCropStatus",
            details."harvestRequested",
            details."hatcherySessionId",
            details."createdAt",
            details."updatedAt",
            details."endedOn",
            details.stocking,
            CASE
                WHEN json_array_length(details.harvests) > 0
                    THEN json_build_array(details.harvests -> 0)
                ELSE '[]'::json
            END AS harvests,
            CASE
                WHEN json_array_length(details.nettings) > 0
                    THEN json_build_array(details.nettings -> 0)
                ELSE '[]'::json
            END AS nettings,
            CASE
                WHEN json_array_length(details.shiftings) > 0
                    THEN json_build_array(details.shiftings -> 0)
                ELSE '[]'::json
            END AS shiftings
        FROM (
            ${buildCropSelect()}
            WHERE c.status = $1
        ) details
        ORDER BY details."createdAt" DESC NULLS LAST, details."updatedAt" DESC NULLS LAST;
    `;

    const result = await pool.query(query, [isActive ? 'ACTIVE' : 'HARVESTED']);
    return result.rows;
};

export const createCropInDB = async (data) => {
    try {
        const {
            id,
            name,
            pondId,
            pondName,
            sectorId,
            sectorName,
            farmId,
            farmName,
            geneticCode,
            geneticName,
            batchNumber,
            laboratory,
            status,
            previousCropStatus,
            harvestRequested,
            hatcherySessionId,
            endedOn
        } = data;

        const query = `
            INSERT INTO crop.crop (
                id,
                name,
                pond_id,
                pond_name,
                sector_id,
                sector_name,
                farm_id,
                farm_name,
                genetic_code,
                genetic_name,
                batch_number,
                laboratory,
                status,
                previous_crop_status,
                harvest_requested,
                hatchery_session_id,
                ended_on,
                created_at,
                updated_at
            ) VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, NOW(), NOW()
            )
            RETURNING *;
        `;

        const values = [
            id,
            name,
            pondId,
            pondName,
            sectorId,
            sectorName,
            farmId,
            farmName,
            geneticCode,
            geneticName,
            batchNumber,
            laboratory,
            status ?? 'ACTIVE',
            previousCropStatus,
            harvestRequested ?? false,
            hatcherySessionId,
            endedOn
        ];

        const result = await pool.query(query, values);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateCropInDB = async (id, updateFields) => {
    try {
        const fieldMapping = {
            name: 'name',
            pondId: 'pond_id',
            pondName: 'pond_name',
            sectorId: 'sector_id',
            sectorName: 'sector_name',
            farmId: 'farm_id',
            farmName: 'farm_name',
            geneticCode: 'genetic_code',
            geneticName: 'genetic_name',
            batchNumber: 'batch_number',
            laboratory: 'laboratory',
            status: 'status',
            previousCropStatus: 'previous_crop_status',
            harvestRequested: 'harvest_requested',
            hatcherySessionId: 'hatchery_session_id',
            endedOn: 'ended_on'
        };

        const setClauses = [];
        const values = [id]; // $1 is always the ID
        let paramCount = 2;

        for (const [frontendField, dbField] of Object.entries(fieldMapping)) {
            if (updateFields.hasOwnProperty(frontendField)) {
                setClauses.push(`${dbField} = $${paramCount}`);
                values.push(updateFields[frontendField]);
                paramCount++;
            }
        }

        setClauses.push('updated_at = NOW()');

        if (setClauses.length === 1) {
            throw new Error('No valid fields provided for update');
        }

        const query = `
            UPDATE crop.crop
            SET ${setClauses.join(', ')}
            WHERE id = $1
            RETURNING *;
        `;

        const result = await pool.query(query, values);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const deleteCropInDB = async (id) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        await client.query(`DELETE FROM crop.shifting WHERE crop_id = $1`, [id]);
        await client.query(`DELETE FROM crop.netting  WHERE crop_id = $1`, [id]);
        await client.query(`DELETE FROM crop.harvest  WHERE crop_id = $1`, [id]);
        await client.query(`DELETE FROM crop.stocking WHERE crop_id = $1 OR shifted_from_crop_id = $1`, [id]);

        const result = await client.query(
            `DELETE FROM crop.crop WHERE id = $1 RETURNING *;`,
            [id]
        );

        await client.query('COMMIT');
        return result.rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const createCropNettingToDBPost = async (
    pondId,
    date,
    abw,
    count,
    sampleWeight,
    nettingImgUrl,
    detectedJson,
    imgUrls,
    survivalRate
) => {
    const client = await pool.connect();

    try {
        const cropDetailsQuery = `
            SELECT
                c.id AS "cropId",
                c.farm_name AS "farmName",
                EXTRACT(EPOCH FROM s.stocking_date)::BIGINT AS "stockingDateEpoch",
                s.total_transferred_count::NUMERIC AS "totalTransferredCount",
                s.average_abw AS "stockingAverageAbw",
                ln.created_date_time AS "lastNettingEpoch",
                ln.abw AS "latestNettingAbw"
            FROM crop.crop c
            JOIN crop.stocking s
                ON s.crop_id = c.id
            LEFT JOIN LATERAL (
                SELECT created_date_time, abw
                FROM crop.netting n
                WHERE n.crop_id = c.id
                ORDER BY n.created_date_time DESC NULLS LAST, n.created_at DESC NULLS LAST
                LIMIT 1
            ) ln ON true
            WHERE c.pond_id = $1
              AND c.status = 'ACTIVE'
            LIMIT 1;
        `;

        const cropDetailsResult = await client.query(cropDetailsQuery, [pondId]);
        if (cropDetailsResult.rows.length === 0) {
            throw new Error(`No active crop with stocking found for pondId ${pondId}`);
        }

        const cropDetails = cropDetailsResult.rows[0];
        const currentDate = moment().format('YYYY-MM-DD');
        const currentEpochSeconds = Math.floor(Date.now() / 1000);
        const lastNettingEpoch = Number(cropDetails.lastNettingEpoch ?? cropDetails.stockingDateEpoch ?? 0);
        const totalTransferredCount = Number(cropDetails.totalTransferredCount ?? 0);
        const stockingDateEpoch = Number(cropDetails.stockingDateEpoch ?? 0);
        const farmName = cropDetails.farmName ?? '';
        const previousAbw = Number(cropDetails.latestNettingAbw ?? cropDetails.stockingAverageAbw ?? 0);

        const survivalNumber = totalTransferredCount * (Number(survivalRate) / 100);
        const AWG = Number(abw) - previousAbw;
        const biomass = (survivalNumber * Number(abw)) / 1000;

        const { totalDispensedFeed: totalCumulativeFeed = 0 } =
            await getTotalCumulativeFeedFromTimewiseAgg(
                pondId,
                undefined,
                moment(stockingDateEpoch * 1000).format('YYYY-MM-DD'),
                moment(currentEpochSeconds * 1000).format('YYYY-MM-DD')
            );

        const FCR = biomass > 0 ? totalCumulativeFeed / biomass : 0;

        let weeklyTCF = 0;
        if (farmName === 'JAZADCO') {
            const startDate = moment(currentDate).subtract(1, 'days').day(5).format('YYYY-MM-DD');
            const endDate = moment(currentDate).subtract(1, 'days').day(4).format('YYYY-MM-DD');
            const result = await getTotalCumulativeFeedFromTimewiseAgg(
                pondId,
                null,
                moment(startDate).subtract(1, 'day').format('YYYY-MM-DD'),
                moment(endDate).add(1, 'day').format('YYYY-MM-DD')
            );
            weeklyTCF = Number(result.totalDispensedFeed ?? 0);
        } else {
            const startDate = moment(currentDate).subtract(7, 'days').format('YYYY-MM-DD');
            const endDate = moment(currentDate).subtract(1, 'days').format('YYYY-MM-DD');
            const result = await getTotalCumulativeFeedFromTimewiseAgg(
                pondId,
                null,
                moment(startDate).subtract(1, 'day').format('YYYY-MM-DD'),
                moment(endDate).format('YYYY-MM-DD')
            );
            weeklyTCF = Number(result.totalDispensedFeed ?? 0);
        }

        const differenceInSeconds = lastNettingEpoch - stockingDateEpoch;
        const differenceInDays = differenceInSeconds / 86400;
        const doc = Number.isFinite(differenceInDays) ? parseInt(differenceInDays, 10) : 0;
        const weeklyAWG = differenceInDays > 0 ? (AWG / differenceInDays) * 7 : 0;
        const weeklyBiomass = (survivalNumber * AWG) / 1000;
        const weeklyFCR = weeklyBiomass > 0 && weeklyTCF > 0 ? weeklyTCF / weeklyBiomass : 0;

        const insertQuery = `
            INSERT INTO crop.netting (
                id,
                crop_id,
                date,
                abw,
                sample_weight,
                count,
                doc,
                awg,
                biomass,
                survival_rate,
                survival_number,
                tcf,
                fcr,
                weekly_biomass,
                weekly_tcf,
                weekly_awg,
                weekly_fcr,
                netting_img_url,
                img_urls,
                gps_location,
                created_from,
                created_date_time,
                created_at,
                updated_at
            ) VALUES (
                $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,NOW(),NOW()
            )
            RETURNING *;
        `;

        const nettingId = nanoid();
        const insertValues = [
            nettingId,
            cropDetails.cropId,
            date,
            Number(abw).toFixed(2),
            Number(sampleWeight).toFixed(2),
            Number(count),
            doc,
            AWG.toFixed(2),
            biomass.toFixed(2),
            Number(survivalRate),
            survivalNumber.toFixed(2),
            totalCumulativeFeed.toFixed(2),
            FCR.toFixed(2),
            weeklyBiomass.toFixed(2),
            weeklyTCF.toFixed(2),
            weeklyAWG.toFixed(2),
            weeklyFCR.toFixed(2),
            nettingImgUrl,
            JSON.stringify(Array.isArray(imgUrls) ? imgUrls : imgUrls ? [imgUrls] : []),
            '',
            'app',
            currentEpochSeconds
        ];

        const result = await client.query(insertQuery, insertValues);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const getCropSummaries = async ({ farmId, sectorId, pondId, statuses, includes }) => {
    const conditions = [];
    const params = [];

    if (farmId) {
        params.push(farmId);
        conditions.push(`c.farm_id = $${params.length}`);
    }
    if (sectorId) {
        params.push(sectorId);
        conditions.push(`c.sector_id = $${params.length}`);
    }
    if (pondId) {
        params.push(pondId);
        conditions.push(`c.pond_id = $${params.length}`);
    }
    if (statuses && statuses.length > 0) {
        params.push(statuses);
        conditions.push(`c.status = ANY($${params.length}::text[])`);
    }

    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const wantsAll = !includes || includes.length === 0;
    const wantStockings = wantsAll || includes.includes('stockings');
    const wantHarvests  = wantsAll || includes.includes('harvests');
    const wantNettings  = wantsAll || includes.includes('nettings');
    const wantShiftings = wantsAll || includes.includes('shiftings');

    const stockingsSelect = wantStockings ? `COALESCE(s.stockings, '[]'::json) AS stockings,` : '';
    const harvestsSelect  = wantHarvests  ? `COALESCE(h.harvests,  '[]'::json) AS harvests,`  : '';
    const nettingsSelect  = wantNettings  ? `COALESCE(n.nettings,  '[]'::json) AS nettings,`  : '';
    const shiftingsSelect = wantShiftings ? `COALESCE(sh.shiftings, '[]'::json) AS shiftings,` : '';

    const stockingsJoin = wantStockings ? `
        LEFT JOIN LATERAL (
            SELECT json_agg(
                json_build_object(
                    'id', s.id,
                    'cropId', s.crop_id,
                    'name', s.name,
                    'stockingDate', EXTRACT(EPOCH FROM s.stocking_date)::INT,
                    'totalTransferredCount', s.total_transferred_count::INT,
                    'totalTransferredWeight', s.total_transferred_weight,
                    'averageAbw', s.average_abw,
                    'units', s.units,
                    'isDirectStocking', s.is_direct_stocking,
                    'hectares', s.hectares,
                    'shiftedFromPondId', s.shifted_from_pond_id,
                    'shiftedFromCropId', s.shifted_from_crop_id,
                    'createdAt', s.created_at,
                    'updatedAt', s.updated_at
                )
                ORDER BY s.stocking_date DESC NULLS LAST, s.created_at DESC NULLS LAST
            ) AS stockings
            FROM crop.stocking s
            WHERE s.crop_id = c.id
        ) s ON true` : '';

    const harvestsJoin = wantHarvests ? `
        LEFT JOIN LATERAL (
            SELECT json_agg(
                json_build_object(
                    'id', h.id,
                    'cropId', h.crop_id,
                    'name', h.name,
                    'harvestedType', h.harvested_type,
                    'harvestedWeight', h.harvested_weight,
                    'harvestedShrimp', h.harvested_shrimp::INT,
                    'abw', h.abw,
                    'fcr', h.fcr,
                    'survivalRate', h.survival_rate,
                    'tcf', h.tcf,
                    'date', h.date,
                    'createdDateTime', EXTRACT(EPOCH FROM h.created_date_time)::BIGINT,
                    'attachedVehicle', h.attached_vehicle,
                    'gpsLocation', h.gps_location,
                    'imageId', h.image_id,
                    'imageUrl', h.image_url,
                    'remarks', h.remarks,
                    'sizeVariation', h.size_variation,
                    'createdAt', h.created_at,
                    'updatedAt', h.updated_at
                )
                ORDER BY h.created_at DESC NULLS LAST, h.created_date_time DESC NULLS LAST
            ) AS harvests
            FROM crop.harvest h
            WHERE h.crop_id = c.id
        ) h ON true` : '';

    const nettingsJoin = wantNettings ? `
        LEFT JOIN LATERAL (
            SELECT json_agg(
                json_build_object(
                    'id', n.id,
                    'cropId', n.crop_id,
                    'date', n.date,
                    'abw', n.abw,
                    'sampleWeight', n.sample_weight,
                    'count', n.count,
                    'doc', n.doc,
                    'awg', n.awg,
                    'biomass', n.biomass,
                    'survivalRate', n.survival_rate,
                    'survivalNumber', n.survival_number,
                    'tcf', n.tcf,
                    'fcr', n.fcr,
                    'weeklyBiomass', n.weekly_biomass,
                    'weeklyTcf', n.weekly_tcf,
                    'weeklyAwg', n.weekly_awg,
                    'weeklyFcr', n.weekly_fcr,
                    'nettingImgUrl', n.netting_img_url,
                    'imgUrls', n.img_urls,
                    'gpsLocation', n.gps_location,
                    'createdFrom', n.created_from,
                    'createdDateTime', n.created_date_time,
                    'createdAt', n.created_at,
                    'updatedAt', n.updated_at
                )
                ORDER BY n.created_at DESC NULLS LAST, n.created_date_time DESC NULLS LAST
            ) AS nettings
            FROM crop.netting n
            WHERE n.crop_id = c.id
        ) n ON true` : '';

    const shiftingsJoin = wantShiftings ? `
        LEFT JOIN LATERAL (
            SELECT json_agg(
                json_build_object(
                    'id', sh.id,
                    'cropId', sh.crop_id,
                    'fromPondId', sh.from_pond_id,
                    'toPondId', sh.to_pond_id,
                    'fromCropId', sh.from_crop_id,
                    'transferredCount', sh.transferred_count,
                    'transferredWeight', sh.transferred_weight,
                    'createdAt', sh.created_at,
                    'updatedAt', sh.updated_at
                )
                ORDER BY sh.created_at DESC NULLS LAST
            ) AS shiftings
            FROM crop.shifting sh
            WHERE sh.crop_id = c.id
        ) sh ON true` : '';

    const query = `
        SELECT
            c.id,
            c.name,
            c.pond_id AS "pondId",
            c.pond_name AS "pondName",
            c.sector_id AS "sectorId",
            c.sector_name AS "sectorName",
            c.farm_id AS "farmId",
            c.farm_name AS "farmName",
            c.genetic_code AS "geneticCode",
            c.genetic_name AS "geneticName",
            c.batch_number AS "batchNumber",
            c.laboratory,
            c.status,
            c.previous_crop_status AS "previousCropStatus",
            c.harvest_requested AS "harvestRequested",
            c.hatchery_session_id AS "hatcherySessionId",
            c.created_at AS "createdAt",
            c.updated_at AS "updatedAt",
            c.ended_on AS "endedOn",
            ${stockingsSelect}
            ${harvestsSelect}
            ${nettingsSelect}
            ${shiftingsSelect}
            c.id AS "_id"
        FROM crop.crop c
        ${stockingsJoin}
        ${harvestsJoin}
        ${nettingsJoin}
        ${shiftingsJoin}
        ${whereClause}
        ORDER BY c.pond_id, c.created_at DESC NULLS LAST;
    `;

    const result = await pool.query(query, params);
    const crops = result.rows;

    const pondIds = [...new Set(crops.map(r => r.pondId).filter(Boolean))];
    const pondDetailsMap = await getPondDetailsFromNeo4j(pondIds);

    const farmMap = new Map();
    for (const crop of crops) {
        if (!crop.pondId) continue;

        const {
            _id,
            farmId, farmName,
            sectorId, sectorName,
            pondId, pondName,
            previousCropStatus, harvestRequested, hatcherySessionId,
            ...cropFields
        } = crop;

        if (!farmMap.has(farmId)) {
            farmMap.set(farmId, {
                farmId,
                farmName,
                sectors: new Map()
            });
        }
        const farm = farmMap.get(farmId);

        const sectorKey = sectorId ?? '__no_sector__';
        if (!farm.sectors.has(sectorKey)) {
            farm.sectors.set(sectorKey, {
                sectorId: sectorId ?? null,
                sectorName: sectorName ?? null,
                ponds: new Map()
            });
        }
        const sector = farm.sectors.get(sectorKey);

        if (!sector.ponds.has(pondId)) {
            let pondDetails = pondDetailsMap[pondId] ?? null;
            if (pondDetails) {
                const { boundaries, posts, ...rest } = pondDetails;
                pondDetails = rest;
            }
            sector.ponds.set(pondId, {
                pondId,
                pondName,
                pondDetails,
                crops: []
            });
        }
        sector.ponds.get(pondId).crops.push(cropFields);
    }

    const farms = Array.from(farmMap.values()).map(farm => ({
        farmId: farm.farmId,
        farmName: farm.farmName,
        sectors: Array.from(farm.sectors.values()).map(sector => ({
            sectorId: sector.sectorId,
            sectorName: sector.sectorName,
            ponds: Array.from(sector.ponds.values())
        }))
    }));

    return farms[0] ?? null;
};

const neo4jValue = (val) => {
    if (val === null || val === undefined) return null;
    if (typeof val === 'object' && 'toNumber' in val) return val.toNumber();
    return val;
};

const getPondDetailsFromNeo4j = async (pondIds) => {
    if (!pondIds || pondIds.length === 0) return {};

    const session = driver.session();
    try {
        const result = await session.run(
            `
            MATCH (p:Pond)
            WHERE p.id IN $pondIds
            RETURN p.id AS pondId, p AS pond
            `,
            { pondIds }
        );

        const map = {};
        for (const record of result.records) {
            const node = record.get('pond');
            const props = {};
            for (const [k, v] of Object.entries(node.properties)) {
                props[k] = neo4jValue(v);
            }
            map[record.get('pondId')] = props;
        }
        return map;
    } catch (error) {
        logger.error(`Error fetching pond details from Neo4j: ${error.message}`);
        return {};
    } finally {
        await session.close();
    }
};

export const getCropDetailsByCropId = async (cropId) => {
    const query = `
        SELECT
            c.id,
            c.name,
            c.pond_id AS "pondId",
            c.pond_name AS "pondName",
            c.sector_id AS "sectorId",
            c.sector_name AS "sectorName",
            c.farm_id AS "farmId",
            c.farm_name AS "farmName",
            c.genetic_code AS "geneticCode",
            c.genetic_name AS "geneticName",
            c.batch_number AS "batchNumber",
            c.laboratory,
            c.status,
            c.previous_crop_status AS "previousCropStatus",
            c.harvest_requested AS "harvestRequested",
            c.hatchery_session_id AS "hatcherySessionId",
            c.created_at AS "createdAt",
            c.updated_at AS "updatedAt",
            c.ended_on AS "endedOn",
            COALESCE(s.stockings, '[]'::json) AS stockings,
            COALESCE(h.harvests,  '[]'::json) AS harvests,
            COALESCE(n.nettings,  '[]'::json) AS nettings,
            COALESCE(sh.shiftings, '[]'::json) AS shiftings
        FROM crop.crop c
        LEFT JOIN LATERAL (
            SELECT json_agg(
                json_build_object(
                    'id', s.id,
                    'cropId', s.crop_id,
                    'name', s.name,
                    'stockingDate', EXTRACT(EPOCH FROM s.stocking_date)::INT,
                    'totalTransferredCount', s.total_transferred_count::INT,
                    'totalTransferredWeight', s.total_transferred_weight,
                    'averageAbw', s.average_abw,
                    'units', s.units,
                    'isDirectStocking', s.is_direct_stocking,
                    'hectares', s.hectares,
                    'shiftedFromPondId', s.shifted_from_pond_id,
                    'shiftedFromCropId', s.shifted_from_crop_id,
                    'createdAt', s.created_at,
                    'updatedAt', s.updated_at
                )
                ORDER BY s.stocking_date DESC NULLS LAST, s.created_at DESC NULLS LAST
            ) AS stockings
            FROM crop.stocking s
            WHERE s.crop_id = c.id
        ) s ON true
        LEFT JOIN LATERAL (
            SELECT json_agg(
                json_build_object(
                    'id', h.id,
                    'cropId', h.crop_id,
                    'name', h.name,
                    'harvestedType', h.harvested_type,
                    'harvestedWeight', h.harvested_weight,
                    'harvestedShrimp', h.harvested_shrimp::INT,
                    'abw', h.abw,
                    'fcr', h.fcr,
                    'survivalRate', h.survival_rate,
                    'tcf', h.tcf,
                    'date', h.date,
                    'createdDateTime', EXTRACT(EPOCH FROM h.created_date_time)::BIGINT,
                    'attachedVehicle', h.attached_vehicle,
                    'gpsLocation', h.gps_location,
                    'imageId', h.image_id,
                    'imageUrl', h.image_url,
                    'remarks', h.remarks,
                    'sizeVariation', h.size_variation,
                    'createdAt', h.created_at,
                    'updatedAt', h.updated_at
                )
                ORDER BY h.created_at DESC NULLS LAST, h.created_date_time DESC NULLS LAST
            ) AS harvests
            FROM crop.harvest h
            WHERE h.crop_id = c.id
        ) h ON true
        LEFT JOIN LATERAL (
            SELECT json_agg(
                json_build_object(
                    'id', n.id,
                    'cropId', n.crop_id,
                    'date', n.date,
                    'abw', n.abw,
                    'sampleWeight', n.sample_weight,
                    'count', n.count,
                    'doc', n.doc,
                    'awg', n.awg,
                    'biomass', n.biomass,
                    'survivalRate', n.survival_rate,
                    'survivalNumber', n.survival_number,
                    'tcf', n.tcf,
                    'fcr', n.fcr,
                    'weeklyBiomass', n.weekly_biomass,
                    'weeklyTcf', n.weekly_tcf,
                    'weeklyAwg', n.weekly_awg,
                    'weeklyFcr', n.weekly_fcr,
                    'nettingImgUrl', n.netting_img_url,
                    'imgUrls', n.img_urls,
                    'gpsLocation', n.gps_location,
                    'createdFrom', n.created_from,
                    'createdDateTime', n.created_date_time,
                    'createdAt', n.created_at,
                    'updatedAt', n.updated_at
                )
                ORDER BY n.created_at DESC NULLS LAST, n.created_date_time DESC NULLS LAST
            ) AS nettings
            FROM crop.netting n
            WHERE n.crop_id = c.id
        ) n ON true
        LEFT JOIN LATERAL (
            SELECT json_agg(
                json_build_object(
                    'id', sh.id,
                    'cropId', sh.crop_id,
                    'fromPondId', sh.from_pond_id,
                    'toPondId', sh.to_pond_id,
                    'fromCropId', sh.from_crop_id,
                    'transferredCount', sh.transferred_count,
                    'transferredWeight', sh.transferred_weight,
                    'createdAt', sh.created_at,
                    'updatedAt', sh.updated_at
                )
                ORDER BY sh.created_at DESC NULLS LAST
            ) AS shiftings
            FROM crop.shifting sh
            WHERE sh.crop_id = c.id
        ) sh ON true
        WHERE c.id = $1
        LIMIT 1;
    `;

    const result = await pool.query(query, [cropId]);
    const row = result.rows[0];
    if (!row) return null;

    const {
        farmId, farmName,
        sectorId, sectorName,
        pondId, pondName,
        previousCropStatus, harvestRequested, hatcherySessionId,
        ...cropFields
    } = row;

    return {
        farmId,
        farmName,
        sectors: [
            {
                sectorId: sectorId ?? null,
                sectorName: sectorName ?? null,
                ponds: [
                    {
                        pondId,
                        pondName,
                        crops: [cropFields]
                    }
                ]
            }
        ]
    };
};
