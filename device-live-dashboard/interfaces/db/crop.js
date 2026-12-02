import { nanoid } from 'nanoid';
import { getSqlTimeZoneFromTimezone } from '../../utils.js';
import { logger } from '../logger.js';
import { pool } from './db_context.js'
import { getTotalCumulativeFeedFromTimewiseAgg } from './feeder-sensor.js';
import { driver } from './neo4j_context.js';
import moment from 'moment-timezone';
export const createCropNettingToDB = async (pondId, date, abw, count, sampleWeight, nettingImgUrl, detectedJson, imgUrls, survivalRate) => {
    let session = driver.session()
    try {
        let query = '';

        query = `
        MATCH (p:Pond{id:"${pondId}"})<-[:HAS]-(c:Crop{status:'ACTIVE'})<-[:CROPS_CONTAINS]-(:Crops)
        MATCH(c)-[:HAS]->(s:Stocking)
        MATCH(p)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
        OPTIONAL MATCH(c)-[:HAS]->(n:Netting)
        WITH s,frm,n
        ORDER BY n.createdDateTime	 DESC
        WITH s,frm,head(collect(n)) as latestNeeting
        RETURN  {totalTransferredCount:s.totalTransferredCount ,lastNettingEpoch:COALESCE(latestNeeting.createdDateTime,s.stockingDate),abw:COALESCE(latestNeeting.abw,s.averageAbw),stockingDate:s.stockingDate,farmName:frm.name } limit 1 
      `;
        let docReslut = await session.run(query, {});
        let currentDate = moment().format('YYYY-MM-DD');
        const currentEpochSeconds = Math.floor(Date.now() / 1000);
        let lastNettingEpoch = docReslut.records.length > 0 ? docReslut.records[0].get(0).lastNettingEpoch : 0;
        let totalTransferredCount = docReslut.records.length > 0 ? docReslut.records[0].get(0).totalTransferredCount : 0;
        let stockingDateEpoch = docReslut.records.length > 0 ? docReslut.records[0].get(0).stockingDate : 0;
        let farmName = docReslut.records.length > 0 ? docReslut.records[0].get(0).farmName : '';
        let survivalNumber = totalTransferredCount * (survivalRate / 100);
        let previousAbw = docReslut.records.length > 0 ? docReslut.records[0].get(0).abw : 0;
        let AWG = abw - previousAbw;
        let Biomass = (survivalNumber * abw) / 1000;
        let { totalDispensedFeed: TCF } = await getTotalCumulativeFeedFromTimewiseAgg(pondId, undefined, moment(stockingDateEpoch * 1000).format('YYYY-MM-DD'), moment(currentEpochSeconds * 1000).format('YYYY-MM-DD'))
        let FCR = TCF / Biomass;



        let weeklyTCF = 0;
        if (farmName === 'JAZADCO') {
            let startDate = moment(currentDate).subtract(1, 'days').day(5).format('YYYY-MM-DD');
            let endDate = moment(currentDate).subtract(1, 'days').day(4).format('YYYY-MM-DD');
            let result = await getTotalCumulativeFeedFromTimewiseAgg(pondId, null, moment(startDate).subtract(1, 'day').format('YYYY-MM-DD'), moment(endDate).add(1, 'day').format('YYYY-MM-DD'));
            weeklyTCF = result.totalDispensedFeed;
        } else {
            let startDate = moment(currentDate).subtract(7, 'days').format('YYYY-MM-DD');
            let endDate = moment(currentDate).subtract(1, 'days').format('YYYY-MM-DD');
            let result = await getTotalCumulativeFeedFromTimewiseAgg(pondId, null, moment(startDate).subtract(1, 'day').format('YYYY-MM-DD'), moment(endDate).format('YYYY-MM-DD'));
            weeklyTCF = result.totalDispensedFeed;
        }
        const difference_in_seconds = lastNettingEpoch - stockingDateEpoch;
        const difference_in_days = difference_in_seconds / 86400;
        const doc = parseInt(difference_in_days);
        const weeklyAWG = (AWG / difference_in_days) * 7;
        const weeklyBiomass = (survivalNumber * AWG) / 1000;
        const weeklyFCR = (weeklyBiomass > 0 && weeklyTCF > 0) ? weeklyTCF / weeklyBiomass : 0;
        let nodeId = nanoid();
        query = `
                MATCH (p:Pond{id:"${pondId}"})<-[:HAS]-(c:Crop{status:'ACTIVE'})<-[:CROPS_CONTAINS]-(:Crops)
                MERGE (c)-[:HAS]->(n:Netting{
                    id:"${nodeId}",
                    date:"${date}",
                    abw:${abw.toFixed(2)},
                    sampleWeight:${sampleWeight.toFixed(2)},
                    count:${count},
                    nettingImgUrl:"${nettingImgUrl}",
                    detectedJson:"${JSON.stringify(detectedJson)}",
                    imgUrls:"${imgUrls}",
                    createdFrom:"app",
                    doc:${doc},
                    awg:${AWG.toFixed(2)},
                    biomass:${Biomass.toFixed(2)},
                    survivalRate:${survivalRate},
                    growoutSurvival : ${survivalRate},
                    selectedSurvival : "growout",
                    survivalNumber:${survivalNumber.toFixed(2)},
                    gpsLocation:"",
                    tcf:${TCF.toFixed(2)},
                    imageUrl:"${nettingImgUrl}",
                    imgUrls:"${imgUrls}",
                    createdDateTime:${currentEpochSeconds},
                    name:"${moment(date).format('DD/MM/YYYY')}",
                    imageId:${currentEpochSeconds},
                    fcr:${FCR.toFixed(2)},
                    weeklyBiomass:${weeklyBiomass.toFixed(2)},
                    weeklyTcf:${weeklyTCF.toFixed(2)},
                    weeklyAwg:${weeklyAWG.toFixed(2)},
                    weeklyFcr:${weeklyFCR.toFixed(2)}
                })
                return n;
        `;
        // console.log(query);
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
    finally {
        await session.close();
    }
}
export const getLatestNettingAbwForPond = async (pondId) => {
    let session = driver.session();
    try {
        let query = `
        MATCH (p:Pond{id:"${pondId}"})<-[:HAS]-(c:Crop)<-[:CROPS_CONTAINS]-(:Crops)
        OPTIONAL MATCH (c)-[:HAS]->(s:Stocking)
        // rank crops: ACTIVE first, then most recently stocked
        WITH c, s
        ORDER BY (CASE WHEN c.status = 'ACTIVE' THEN 1 ELSE 0 END) DESC,
                 COALESCE(s.stockingDate, 0) DESC
        WITH c, s LIMIT 1
        OPTIONAL MATCH (c)-[:HAS]->(n:Netting)
        WITH s, n
        ORDER BY n.createdDateTime DESC
        WITH s, head(collect(n)) AS latestNetting
        RETURN COALESCE(latestNetting.abw, s.averageAbw, 0) AS abw
        LIMIT 1
        `;
        let result = await session.run(query, {});
        let abw = result.records.length > 0 ? result.records[0].get('abw') : 0;
        return Number(abw) || 0;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    } finally {
        await session.close();
    }
}

// Resolve the full crop/netting context for a pond used by pond mortality.
// Crop ranking: prefer the ACTIVE crop, else the most recently stocked crop of
// any status (e.g. HARVESTED). Pulls the latest netting node's metrics (abw,
// doc, fcr, biomass) plus stocking/pond data; anything missing (e.g. crop with
// no netting)
// falls back to the stocking value where sensible, otherwise 0.
export const getCropContextForPond = async (pondId) => {
    let session = driver.session();
    try {
        let query = `
        MATCH (p:Pond{id:"${pondId}"})<-[:HAS]-(c:Crop)<-[:CROPS_CONTAINS]-(:Crops)
        OPTIONAL MATCH (c)-[:HAS]->(s:Stocking)
        // rank crops: ACTIVE first, then most recently stocked
        WITH p, c, s
        ORDER BY (CASE WHEN c.status = 'ACTIVE' THEN 1 ELSE 0 END) DESC,
                 COALESCE(s.stockingDate, 0) DESC
        WITH p, c, s LIMIT 1
        OPTIONAL MATCH (c)-[:HAS]->(n:Netting)
        WITH p, c, s, n
        ORDER BY n.createdDateTime DESC
        WITH p, c, s, head(collect(n)) AS n
        RETURN {
            cropId:   c.id,
            pondName: COALESCE(p.name, ''),
            acres:    COALESCE(p.acres, 0),
            stocking: COALESCE(s.totalTransferredCount, 0),
            doc:      COALESCE(n.doc, 0),
            abw:      COALESCE(n.abw, s.averageAbw, 0),
            fcr:      COALESCE(n.fcr, 0),
            biomass:  COALESCE(n.biomass, 0),
            survivalNumber: COALESCE(n.survivalNumber, 0),
            nettingEpoch: n.createdDateTime
        } AS ctx
        LIMIT 1
        `;
        let result = await session.run(query, {});
        if (result.records.length === 0) {
            return { cropId: null, pondName: '', acres: 0, stocking: 0, doc: 0, abw: 0, fcr: 0, biomass: 0, survivalNumber: 0, nettingEpoch: null };
        }
        const ctx = result.records[0].get('ctx');
        const ne = ctx.nettingEpoch;
        return {
            cropId: ctx.cropId || null,
            pondName: ctx.pondName || '',
            acres: Number(ctx.acres) || 0,
            stocking: Number(ctx.stocking) || 0,
            doc: Number(ctx.doc) || 0,
            abw: Number(ctx.abw) || 0,
            fcr: Number(ctx.fcr) || 0,
            biomass: Number(ctx.biomass) || 0,
            survivalNumber: Number(ctx.survivalNumber) || 0,
            nettingEpoch: ne != null ? Number(ne.toNumber ? ne.toNumber() : ne) : null
        };
    } catch (error) {
        logger.error(error.message);
        throw (error);
    } finally {
        await session.close();
    }
}

export const appendNettingCropNettingImagesToDB = async (pondId, date, imgUrl) => {
    let session = driver.session()
    try {
        let query = `
                MATCH (p:Pond{id:"${pondId}"})<-[:HAS]-(c:Crop{status:'ACTIVE'})<-[:CROPS_CONTAINS]-(:Crops)
                MATCH (c)-[:HAS]->(n:Netting{date:"${date}",createdFrom:"app"})
                set n.imgUrls = coalesce(n.imgUrls, []) + ['${imgUrl}']
                return n;
        `;
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    }
    finally {
        await session.close();
    }
}

export const getCropDetailsWithHierarchyFromDB = async (isActive) => {
    let session = driver.session();
    try {
        let statusCondition = isActive ? "cs.status='ACTIVE'" : "cs.status='HARVESTED'";

        let query = `
        MATCH (c:Crops)-[:CROPS_CONTAINS]->(cs:Crop)
        WHERE ${statusCondition}

        OPTIONAL MATCH (cs)-[:HAS]->(s:Stocking)
        OPTIONAL MATCH (cs)-[:HAS]->(h:Harvest)
        OPTIONAL MATCH (cs)-[:HAS]->(n:Netting)
        OPTIONAL MATCH (cs)-[:HAS]->(sh:Shifting)

        WITH cs,
             head(collect(DISTINCT s { 
                 .*, 
                 createdAt: toString(s.createdAt),
                 updatedAt: toString(s.updatedAt)
             })) AS singleStocking, 
             
             collect(DISTINCT h { 
                 .*, 
                 createdAt: toString(h.createdAt),
                 updatedAt: toString(h.updatedAt)
             }) AS harvests, 
             
             collect(DISTINCT n { 
                 .*, 
                 createdAt: toString(n.createdAt),
                 updatedAt: toString(n.updatedAt)
             }) AS nettings,

             collect(DISTINCT sh { 
                 .*, 
                 createdAt: toString(sh.createdAt),
                 updatedAt: toString(sh.updatedAt)
             }) AS shiftings
        
        RETURN cs { 
            .*, 
            createdAt: toString(cs.createdAt),
            updatedAt: toString(cs.updatedAt),
            stocking: singleStocking,
            harvests: harvests,
            nettings: nettings,
            shiftings: shiftings
        } AS data
        `;

        let result = await session.run(query, {});
        return result.records.map(record => record.get('data'));

    } catch (error) {
        console.error("DB Error:", error);
        throw (error);
    } finally {
        await session.close();
    }
}

// Marks a crop harvested (status HARVESTED, markedStatus ACTIVE) and returns it with its pond and
// the pond's farm (for the timezone). Returns null when no Crop has this id.
export const markCropHarvestedInDB = async (cropId) => {
    const session = driver.session();
    try {
        const result = await session.run(`
            MATCH (c:Crop {id: $cropId})
            SET c.status = 'HARVESTED', c.markedStatus = 'ACTIVE', c.updatedAt = datetime()
            WITH c
            OPTIONAL MATCH (c)-[:HAS]->(p:Pond)
            OPTIONAL MATCH (p)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(f:Farm)
            WITH c, head(collect(p)) AS p, head(collect(f)) AS f
            RETURN c { .*, createdAt: toString(c.createdAt), updatedAt: toString(c.updatedAt) } AS crop,
                   p.id AS pondId, p.name AS pondName, f.id AS farmId, f.timezone AS timezone
        `, { cropId });
        if (result.records.length === 0) return null;
        const record = result.records[0];
        return {
            crop: record.get('crop'),
            pondId: record.get('pondId'),
            pondName: record.get('pondName'),
            farmId: record.get('farmId'),
            timezone: record.get('timezone')
        };
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

// Reactivates the pond's latest crop (by its last stocking date, then createdAt) when it is HARVESTED:
// status ACTIVE, markedStatus removed, and its Full harvests deleted when deleteFullHarvest is true.
// Returns null when the pond has no crop; otherwise { crop, previousStatus, reactivated, fullHarvests,
// deletedHarvestCount } where reactivated is false if the latest crop was not HARVESTED (left unchanged).
export const reactivateLastCropInDB = async (pondId, deleteFullHarvest = false) => {
    const session = driver.session();
    try {
        const result = await session.run(`
            MATCH (p:Pond {id: $pondId})<-[:HAS]-(c:Crop)
            OPTIONAL MATCH (c)-[:HAS]->(s:Stocking)
            WITH p, c, max(s.stockingDate) AS lastStockingDate
            ORDER BY COALESCE(lastStockingDate, 0) DESC, c.createdAt DESC
            WITH p, c LIMIT 1
            WITH p, c, c.status AS previousStatus
            OPTIONAL MATCH (c)-[:HAS]->(h:Harvest {harvestedType: 'Full'})
            WITH p, c, previousStatus, collect(h) AS fullHarvestNodes
            WITH p, c, previousStatus, fullHarvestNodes,
                 [h IN fullHarvestNodes | h { .*, createdAt: toString(h.createdAt), updatedAt: toString(h.updatedAt) }] AS fullHarvests,
                 previousStatus = 'HARVESTED' AS reactivate
            FOREACH (_ IN CASE WHEN reactivate THEN [1] ELSE [] END |
                SET c.status = 'ACTIVE', c.updatedAt = datetime()
                REMOVE c.markedStatus)
            FOREACH (h IN CASE WHEN reactivate AND $deleteFullHarvest THEN fullHarvestNodes ELSE [] END |
                DETACH DELETE h)
            RETURN c { .*, createdAt: toString(c.createdAt), updatedAt: toString(c.updatedAt) } AS crop,
                   previousStatus, p.name AS pondName, fullHarvests
        `, { pondId, deleteFullHarvest });
        if (result.records.length === 0) return null;
        const record = result.records[0];
        const previousStatus = record.get('previousStatus');
        const reactivated = previousStatus === 'HARVESTED';
        const fullHarvests = record.get('fullHarvests');
        return {
            crop: record.get('crop'),
            pondName: record.get('pondName'),
            previousStatus,
            reactivated,
            fullHarvests,
            deletedHarvestCount: reactivated && deleteFullHarvest ? fullHarvests.length : 0
        };
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const getCropsByPondIdFromDB = async (pondId, statuses) => {
    let session = driver.session();
    try {
        let query = `
        MATCH (p:Pond {id: $pondId})
        OPTIONAL MATCH (p)<-[:SECTOR_CONTAINS]-(sec:Sector)
        OPTIONAL MATCH (sec)<-[:FARM_CONTAINS]-(frm:Farm)
        WITH p, head(collect(sec)) AS sec, head(collect(frm)) AS frm

        OPTIONAL MATCH (p)<-[:HAS]-(cs:Crop)<-[:CROPS_CONTAINS]-(:Crops)
        WHERE size($statuses) = 0 OR cs.status IN $statuses

        CALL {
            WITH cs
            OPTIONAL MATCH (cs)-[:HAS]->(s:Stocking)
            WITH s ORDER BY s.stockingDate DESC
            RETURN collect(s {
                .*,
                createdAt: toString(s.createdAt),
                updatedAt: toString(s.updatedAt)
            }) AS stockings
        }

        CALL {
            WITH cs
            OPTIONAL MATCH (cs)-[:HAS]->(n:Netting)
            WITH n ORDER BY n.createdDateTime DESC
            RETURN collect(n {
                .*,
                createdAt: toString(n.createdAt),
                updatedAt: toString(n.updatedAt)
            }) AS nettings
        }

        CALL {
            WITH cs
            OPTIONAL MATCH (cs)-[:HAS]->(h:Harvest)
            WITH h ORDER BY h.createdDateTime DESC
            RETURN collect(h {
                .*,
                createdAt: toString(h.createdAt),
                updatedAt: toString(h.updatedAt)
            }) AS harvests
        }

        WITH p, sec, frm, cs, stockings, nettings, harvests
        ORDER BY cs.createdAt DESC

        WITH p, sec, frm, collect(CASE WHEN cs IS NULL THEN NULL ELSE cs {
            .*,
            createdAt: toString(cs.createdAt),
            updatedAt: toString(cs.updatedAt),
            stockings: stockings,
            nettings: nettings,
            harvests: harvests
        } END) AS crops

        RETURN {
            farmId: frm.id,
            farmName: frm.name,
            sectorId: sec.id,
            sectorName: sec.name,
            pondId: p.id,
            pondName: p.name,
            crops: crops
        } AS data
        `;

        let result = await session.run(query, { pondId, statuses: statuses ?? [] });
        return result.records.length > 0 ? result.records[0].get('data') : null;
    } catch (error) {
        logger.error(error.message);
        throw (error);
    } finally {
        await session.close();
    }
}

export const getLatestCropDetailsFromDB = async (isActive) => {
    let session = driver.session();
    try {
        let statusCondition = isActive ? "cs.status='ACTIVE'" : "cs.status='HARVESTED'";

        let query = `
        MATCH (c:Crops)-[:CROPS_CONTAINS]->(cs:Crop)
        WHERE ${statusCondition}

        CALL {
            WITH cs
            OPTIONAL MATCH (cs)-[:HAS]->(s:Stocking)
            WITH s ORDER BY s.createdAt DESC LIMIT 1
            RETURN s AS latestStocking
        }

        CALL {
            WITH cs
            OPTIONAL MATCH (cs)-[:HAS]->(h:Harvest)
            WITH h ORDER BY h.createdAt DESC LIMIT 1
            RETURN h AS latestHarvest
        }

        CALL {
            WITH cs
            OPTIONAL MATCH (cs)-[:HAS]->(n:Netting)
            WITH n ORDER BY n.createdAt DESC LIMIT 1
            RETURN n AS latestNetting
        }

        CALL {
            WITH cs
            OPTIONAL MATCH (cs)-[:HAS]->(sh:Shifting)
            WITH sh ORDER BY sh.createdAt DESC LIMIT 1
            RETURN sh AS latestShifting
        }

        RETURN cs { 
            .*, 
            createdAt: toString(cs.createdAt),
            updatedAt: toString(cs.updatedAt),
            
            stocking: latestStocking { 
                .*, 
                createdAt: toString(latestStocking.createdAt),
                updatedAt: toString(latestStocking.updatedAt)
            },
            
            harvests: CASE WHEN latestHarvest IS NULL THEN [] ELSE [latestHarvest { 
                .*, 
                createdAt: toString(latestHarvest.createdAt),
                updatedAt: toString(latestHarvest.updatedAt)
            }] END,
            
            nettings: CASE WHEN latestNetting IS NULL THEN [] ELSE [latestNetting { 
                .*, 
                createdAt: toString(latestNetting.createdAt),
                updatedAt: toString(latestNetting.updatedAt)
            }] END,

            shiftings: CASE WHEN latestShifting IS NULL THEN [] ELSE [latestShifting { 
                .*, 
                createdAt: toString(latestShifting.createdAt),
                updatedAt: toString(latestShifting.updatedAt)
            }] END
        } AS data
        `;

        let result = await session.run(query, {});
        return result.records.map(record => record.get('data'));

    } catch (error) {
        console.error("DB Error in getLatestCropDetails:", error);
        throw (error);
    } finally {
        await session.close();
    }
}