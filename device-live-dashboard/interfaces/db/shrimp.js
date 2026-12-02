import { driver } from './neo4j_context.js';

export const getFarmCurrentCropDetailsFromDB = async (farmId) => {
    const session = driver.session();
    try {
        const query = `
        MATCH (f:Farm {id: "${farmId}"})
              -[:FARM_CONTAINS]-> (:Sector)
              -[:SECTOR_CONTAINS]-> (p:Pond)<-[:HAS]-(c:Crop {status: "ACTIVE"})<-[:CROPS_CONTAINS]-(:Crops)
        MATCH (c)-[:HAS]->(s:Stocking)
        OPTIONAL MATCH (c)-[:HAS]->(n:Netting)
        WITH p, c, s, n
          ORDER BY n.createdDateTime DESC
        WITH p, c, s, collect(n)[0] AS latestNetting
        WITH p, c, s, latestNetting,
             CASE
               WHEN s.stockingDate IS NOT NULL THEN
                 duration.inDays(datetime({epochSeconds: s.stockingDate}), datetime()).days
               ELSE null
             END AS doc,
             coalesce(latestNetting.abw, s.averageAbw) AS abw
        RETURN collect({
          pondId: p.id,
          pondName: p.name,
          cropId: c.id,
          cropName: c.name,
          doc: doc,
          stockingNumber: s.totalTransferredCount,
          stockingDate: s.stockingDate,
          abw: abw
        }) AS result;
        `;

        const result = await session.run(query, {});
        return result.records;
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
};

export const getFarmTimezoneAndResetTimeFromDB = async (farmId) => {
    const session = driver.session();
    try {
        const result = await session.run(`
            MATCH (f:Farm {id: $farmId})
            RETURN coalesce(f.timezone, 'UTC') AS timezone, coalesce(f.resetTime, 0) AS resetTime
        `, { farmId });
        const record = result.records[0];
        return {
            timezone: record?.get('timezone') || 'UTC',
            resetTime: Number(record?.get('resetTime') ?? 0)
        };
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
};

export const getFarmCurrentCropDetailsForFarmsFromDB = async (farmIds) => {
    const session = driver.session();
    try {
        const query = `
        MATCH (f:Farm)
        WHERE f.id IN $farmIds
        MATCH (f)-[:FARM_CONTAINS]-> (:Sector)
              -[:SECTOR_CONTAINS]-> (p:Pond)<-[:HAS]-(c:Crop {status: "ACTIVE"})<-[:CROPS_CONTAINS]-(:Crops)
        MATCH (c)-[:HAS]->(s:Stocking)
        OPTIONAL MATCH (c)-[:HAS]->(n:Netting)
        WITH f, p, c, s, n
          ORDER BY n.createdDateTime DESC
        WITH f, p, c, s, collect(n)[0] AS latestNetting
        WITH f, p, c, s, latestNetting,
             CASE
               WHEN s.stockingDate IS NOT NULL THEN
                 duration.inDays(datetime({epochSeconds: s.stockingDate}), datetime()).days
               ELSE null
             END AS doc,
             coalesce(latestNetting.abw, s.averageAbw) AS abw
        RETURN f.id AS farmId, f.name AS farmName, collect({
          pondId: p.id,
          pondName: p.name,
          cropId: c.id,
          cropName: c.name,
          doc: doc,
          stockingNumber: s.totalTransferredCount,
          stockingDate: s.stockingDate,
          abw: abw
        }) AS result;
        `;

        const result = await session.run(query, { farmIds });
        return result.records;
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
};

export const getActiveCropForPond = async (pondId) => {
    const session = driver.session()
    try {
        let query = `
            MATCH(p:Pond{id:"${pondId}"})<-[:HAS]-(c:Crop)<-[:CROPS_CONTAINS]-(cps:Crops)
            WHERE c.status="ACTIVE"
            RETURN c
        `;
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

export const getTotalCropsForCurrentYearFromDB = async (pondId, tenantId) => {
    const session = driver.session()
    try {
        const d = new Date();
        const year = d.getFullYear();
        const startOfYear = `${year}-01-01T00:00:00`;
        const endOfYear = `${year}-12-31T23:59:59`;
        let query = `
            MATCH(p:Pond{id:"${pondId}"})<-[:HAS]-(c:Crop)<-[:CROPS_CONTAINS]-(cps:Crops)<-[:TENANT_CONTAINS]-(t:Tenant{id:'${tenantId}'})
            WHERE c.createdAt IS NOT NULL 
            AND c.createdAt >= datetime('${startOfYear}') 
            AND c.createdAt <= datetime('${endOfYear}')
            RETURN count(c) as totalCrops
        `;
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}


export const createDirectStocking = async (tenantId, pondId, cropId, cropName, stockingId, geneticCode, geneticName, laboratory, batchNumber, averageAbw, totalTransferredCount, totalTransferredWeight, units, hatcherySessionId, stockingDate) => {
    const session = driver.session()
    try {
        let hatcherySessionIdSet = (hatcherySessionId !== null && hatcherySessionId !== undefined)
            ? `,c.hatcherySessionId='${hatcherySessionId}'` : '';
        let query = ` 
        MATCH(t:Tenant{id:'${tenantId}'})-[:TENANT_CONTAINS]->(cps:Crops) 
        MATCH(p:Pond{id:"${pondId}"})
        MERGE(cps)-[:CROPS_CONTAINS]->(c:Crop{id:"${cropId}"})-[:HAS]->(p)
         SET c.name="${cropName}",c.geneticCode="${geneticCode}",c.batchNumber="${batchNumber}",c.geneticName="${geneticName}",c.laboratory="${laboratory}",c.status="ACTIVE",c.createdAt=datetime()${hatcherySessionIdSet}
        Merge (c)-[:HAS]->(s:Stocking{ id: "${stockingId}"})
            SET s.name = 'Stocked(${totalTransferredCount})',s.averageAbw=${averageAbw},s.totalTransferredCount=${totalTransferredCount},s.totalTransferredWeight=${totalTransferredWeight},s.units='${units}',s.stockingDate=${stockingDate}, s.cropId='${cropId}',s.isDirectStocking=true,s.createdAt=datetime()
        `;
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}
export const createShiftStocking = async (tenantId, pondId, cropId, cropName, stockingId, geneticCode, geneticName, laboratory, batchNumber, averageAbw, totalTransferredCount, totalTransferredWeight, units, stockingDate, fromPondId, fromCropId) => {
    const session = driver.session()
    try {
        let query = ` 
        MATCH(t:Tenant{id:'${tenantId}'})-[:TENANT_CONTAINS]->(cps:Crops) 
        MATCH(p:Pond{id:"${pondId}"})
        MERGE(cps)-[:CROPS_CONTAINS]->(c:Crop{id:"${cropId}"})-[:HAS]->(p)
         SET c.name="${cropName}",c.geneticCode="${geneticCode}",c.batchNumber="${batchNumber}",c.geneticName="${geneticName}",c.laboratory="${laboratory}",c.status="ACTIVE",c.createdAt=datetime()
        Merge (c)-[:HAS]->(s:Stocking{ id: "${stockingId}"})
            SET s.name = 'Stocked(${totalTransferredCount})',s.averageAbw=${averageAbw},s.totalTransferredCount=${totalTransferredCount},s.totalTransferredWeight=${totalTransferredWeight},s.units='${units}',s.stockingDate=${stockingDate}, s.cropId='${cropId}',s.isDirectStocking=false,s.createdAt=datetime(),s.shiftedFromPondId='${fromPondId}',s.shiftedFromCropId='${fromCropId}'
        `;
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

export const createMultiPondShiftStocking = async (tenantId, pondId, cropId, cropName, stockingId, geneticCode, geneticName, laboratory, batchNumber, averageAbw, totalTransferredCount, totalTransferredWeight, units, stockingDate, fromPondIds, fromCropIds) => {
    const session = driver.session()
    try {
        const toCypherList = (arr) => `[${arr.map((v) => `'${v}'`).join(',')}]`;
        const fromPondIdsList = toCypherList(fromPondIds);
        const fromCropIdsList = toCypherList(fromCropIds);
        let query = `
        MATCH(t:Tenant{id:'${tenantId}'})-[:TENANT_CONTAINS]->(cps:Crops)
        MATCH(p:Pond{id:"${pondId}"})
        MERGE(cps)-[:CROPS_CONTAINS]->(c:Crop{id:"${cropId}"})-[:HAS]->(p)
         SET c.name="${cropName}",c.geneticCode="${geneticCode}",c.batchNumber="${batchNumber}",c.geneticName="${geneticName}",c.laboratory="${laboratory}",c.status="ACTIVE",c.createdAt=datetime()
        Merge (c)-[:HAS]->(s:Stocking{ id: "${stockingId}"})
            SET s.name = 'Stocked(${totalTransferredCount})',s.averageAbw=${averageAbw},s.totalTransferredCount=${totalTransferredCount},s.totalTransferredWeight=${totalTransferredWeight},s.units='${units}',s.stockingDate=${stockingDate}, s.cropId='${cropId}',s.isDirectStocking=false,s.createdAt=datetime(),s.shiftedFromPondIds=${fromPondIdsList},s.shiftedFromCropIds=${fromCropIdsList}
        `;
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

export const createShifting = async (tenantId, shiftingId, pondId, fromPondId, cropId, fromCropId, shiftingCount, totalShiftedWeight, stockingDate, abw, units, pondName, cropName, genetics, laboratory) => {
    const session = driver.session()
    try {
        const epoch = Math.floor(Date.now() / 1000);
        const geneticsValue = genetics ?? null;
        const laboratoryValue = laboratory ?? null;
        let query = `
        MATCH(t:Tenant{id:$tenantId})-[:TENANT_CONTAINS]->(cps:Crops)
        MATCH(cps)-[:CROPS_CONTAINS]->(c:Crop{id:$fromCropId})-[:HAS]->(p:Pond{id:$fromPondId})
        Merge (c)-[:HAS]->(s:Shifting{ id: $shiftingId})
            SET s.name = 'Shifted(${shiftingCount})',s.pondName=p.name,s.pondId=p.id,s.cropName=c.name,s.cropId=c.id,s.abw=${abw},s.doc=duration.inDays(datetime({epochSeconds: ${stockingDate}}), datetime()).days,s.shiftedCount=${shiftingCount},s.totalShiftedWeight=${totalShiftedWeight},s.units='${units}',s.createdAt=datetime(),s.shiftedToPondId='${pondId}',s.shtftedToPondName='${pondName}',s.shiftedToCropId='${cropId}',s.shtftedToCropName='${cropName}',s.shiftedEpoch=${epoch},s.genetics=$genetics,s.laboratory=$laboratory
       `;
        let reslut = await session.run(query, { tenantId, fromCropId, fromPondId, shiftingId, genetics: geneticsValue, laboratory: laboratoryValue });
        return reslut.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}
export const removeHarvestRequestFlagsFromCrop = async (cropId) => {
    const session = driver.session()
    try {
        const query = `
        MATCH (c:Crop{id:"${cropId}"})
        REMOVE c.harvest_requested, c.planned_partial_harvest
        `;
        const result = await session.run(query, {});
        return result.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

export const getFarmShrimpMetricsFromDB = async (farmId) => {
    const session = driver.session();
    try {
        const query = `
        MATCH (f:Farm {id: "${farmId}"})
              -[:FARM_CONTAINS]-> (:Sector)
              -[:SECTOR_CONTAINS]-> (p:Pond)<-[:HAS]-(c:Crop {status: "ACTIVE"})<-[:CROPS_CONTAINS]-(:Crops)
        MATCH (c)-[:HAS]->(s:Stocking)
        OPTIONAL MATCH (c)-[:HAS]->(n:Netting)
        WITH p, c, s, n
          ORDER BY n.createdDateTime DESC
        WITH p, c, s, collect(n)[0] AS latestNetting
        WITH p, c, s, latestNetting,
             CASE 
               WHEN s.stockingDate IS NOT NULL THEN
                 duration.inDays(datetime({epochSeconds: s.stockingDate}), datetime()).days
               ELSE null
             END AS doc,
             coalesce(latestNetting.abw, s.averageAbw) AS abw,
             coalesce(s.hectares, 0) AS hectares,
             coalesce(latestNetting.biomass	, 0) AS biomass,
             coalesce(latestNetting.fcr, 0) AS fcr,
             coalesce(latestNetting.survivalRate, 0) AS survivalRate
        WITH p, c, s, latestNetting, doc, abw, hectares, biomass, fcr, survivalRate,
             CASE 
               WHEN doc IS NOT NULL AND doc > 0 AND coalesce(latestNetting.abw, 0) > 0 THEN
                 coalesce(latestNetting.weeklyAwg, 0)
               ELSE abw
             END AS awg
        RETURN {
          totalActivePonds: count(*),
          docCategories: {
            less30: count(CASE WHEN doc < 30 THEN 1 END),
            between30And60: count(CASE WHEN doc >= 30 AND doc < 61 THEN 1 END),
            between61And90: count(CASE WHEN doc >= 61 AND doc < 91 THEN 1 END),
            more90: count(CASE WHEN doc >= 91 THEN 1 END)
          },
          abwCategories: {
            less5: {
              hectares: sum(CASE WHEN abw < 5 THEN hectares ELSE 0 END),
              biomass: sum(CASE WHEN abw < 5 THEN biomass ELSE 0 END)
            },
            between5And10: {
              hectares: sum(CASE WHEN abw >= 5 AND abw < 11 THEN hectares ELSE 0 END),
              biomass: sum(CASE WHEN abw >= 5 AND abw < 11 THEN biomass ELSE 0 END)
            },
            between10And15: {
              hectares: sum(CASE WHEN abw >= 10 AND abw < 16 THEN hectares ELSE 0 END),
              biomass: sum(CASE WHEN abw >= 10 AND abw < 16 THEN biomass ELSE 0 END)
            },
            between15And20: {
              hectares: sum(CASE WHEN abw >= 15 AND abw <= 20 THEN hectares ELSE 0 END),
              biomass: sum(CASE WHEN abw >= 15 AND abw <= 20 THEN biomass ELSE 0 END)
            }
          },
          awg: count(CASE WHEN awg < 1.5 THEN 1 END),
          fcr: count(CASE WHEN fcr > 1.3 THEN 1 END),
          survivalRate: count(CASE WHEN survivalRate < 50 THEN 1 END)
        } AS result;
        `;

        const result = await session.run(query, {});
        return result.records;
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
};

export const getSectorShrimpMetricsFromDB = async (farmId) => {
    const session = driver.session();
    try {
        const query = `
        MATCH (f:Farm {id: "${farmId}"})
              -[:FARM_CONTAINS]-> (s:Sector)
              -[:SECTOR_CONTAINS]-> (p:Pond)<-[:HAS]-(c:Crop {status: "ACTIVE"})<-[:CROPS_CONTAINS]-(:Crops)
        MATCH (c)-[:HAS]->(st:Stocking)
        OPTIONAL MATCH (c)-[:HAS]->(n:Netting)
        WITH s, p, c, st, n
          ORDER BY n.createdDateTime DESC
        WITH s, p, c, st, collect(n)[0] AS latestNetting
        WITH s, p, c, st, latestNetting,
             CASE 
               WHEN st.stockingDate IS NOT NULL THEN
                 duration.inDays(datetime({epochSeconds: st.stockingDate}), datetime()).days
               ELSE null
             END AS doc,
             coalesce(latestNetting.abw, 0) AS abw,
             coalesce(st.hectares, 0) AS hectares,
             coalesce(latestNetting.fcr, 0) AS fcr,
             coalesce(latestNetting.biomass, 0) AS biomass
        WITH s, p, c, st, latestNetting, doc, abw, hectares, fcr, biomass,
             CASE 
               WHEN coalesce(latestNetting.doc, 0) > 0 AND coalesce(latestNetting.abw, 0) > 0 THEN
                 coalesce(latestNetting.weeklyAwg, 0)
               ELSE abw
             END AS awg
        WITH s,
             count(p) AS activePonds,
             max(doc) AS maxDoc,
             sum(biomass) AS totalBiomass,
             min(abw) AS minAbw,
             max(abw) AS maxAbw,
             count(CASE WHEN awg < 1.5 THEN 1 END) AS pondsLess2gAWG,
             count(CASE WHEN fcr > 1.3 THEN 1 END) AS pondsMoreThan1_3FCR
        RETURN collect({
          sectorId: s.id,
          sectorName: s.name,
          activePonds: activePonds,
          maxDoc: maxDoc,
          totalBiomass: totalBiomass,
          minAbw: minAbw,
          maxAbw: maxAbw,
          awg: pondsLess2gAWG,
          fcr: pondsMoreThan1_3FCR
        }) AS result;
        `;

        const result = await session.run(query, {});
        return result.records;
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
};

export const getFarmShrimpMetricsForFarmsFromDB = async (farmIds) => {
    const session = driver.session();
    try {
        const query = `
        MATCH (f:Farm)
        WHERE f.id IN $farmIds
        MATCH (f)-[:FARM_CONTAINS]-> (:Sector)
              -[:SECTOR_CONTAINS]-> (p:Pond)<-[:HAS]-(c:Crop {status: "ACTIVE"})<-[:CROPS_CONTAINS]-(:Crops)
        MATCH (c)-[:HAS]->(s:Stocking)
        OPTIONAL MATCH (c)-[:HAS]->(n:Netting)
        WITH f, p, c, s, n
          ORDER BY n.createdDateTime DESC
        WITH f, p, c, s, collect(n)[0] AS latestNetting
        WITH f, p, c, s, latestNetting,
             CASE
               WHEN s.stockingDate IS NOT NULL THEN
                 duration.inDays(datetime({epochSeconds: s.stockingDate}), datetime()).days
               ELSE null
             END AS doc,
             coalesce(latestNetting.abw, s.averageAbw) AS abw,
             coalesce(s.hectares, 0) AS hectares,
             coalesce(latestNetting.biomass	, 0) AS biomass,
             coalesce(latestNetting.fcr, 0) AS fcr,
             coalesce(latestNetting.survivalRate, 0) AS survivalRate
        WITH f, p, c, s, latestNetting, doc, abw, hectares, biomass, fcr, survivalRate,
             CASE
               WHEN doc IS NOT NULL AND doc > 0 AND coalesce(latestNetting.abw, 0) > 0 THEN
                 coalesce(latestNetting.weeklyAwg, 0)
               ELSE abw
             END AS awg
        RETURN f.id AS farmId, f.name AS farmName, {
          totalActivePonds: count(*),
          docCategories: {
            less30: count(CASE WHEN doc < 30 THEN 1 END),
            between30And60: count(CASE WHEN doc >= 30 AND doc < 61 THEN 1 END),
            between61And90: count(CASE WHEN doc >= 61 AND doc < 91 THEN 1 END),
            more90: count(CASE WHEN doc >= 91 THEN 1 END)
          },
          abwCategories: {
            less5: {
              hectares: sum(CASE WHEN abw < 5 THEN hectares ELSE 0 END),
              biomass: sum(CASE WHEN abw < 5 THEN biomass ELSE 0 END)
            },
            between5And10: {
              hectares: sum(CASE WHEN abw >= 5 AND abw < 11 THEN hectares ELSE 0 END),
              biomass: sum(CASE WHEN abw >= 5 AND abw < 11 THEN biomass ELSE 0 END)
            },
            between10And15: {
              hectares: sum(CASE WHEN abw >= 10 AND abw < 16 THEN hectares ELSE 0 END),
              biomass: sum(CASE WHEN abw >= 10 AND abw < 16 THEN biomass ELSE 0 END)
            },
            between15And20: {
              hectares: sum(CASE WHEN abw >= 15 AND abw <= 20 THEN hectares ELSE 0 END),
              biomass: sum(CASE WHEN abw >= 15 AND abw <= 20 THEN biomass ELSE 0 END)
            }
          },
          awg: count(CASE WHEN awg < 1.5 THEN 1 END),
          fcr: count(CASE WHEN fcr > 1.3 THEN 1 END),
          survivalRate: count(CASE WHEN survivalRate < 50 THEN 1 END)
        } AS result;
        `;

        const result = await session.run(query, { farmIds });
        return result.records;
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
};

export const getSectorShrimpMetricsForFarmsFromDB = async (farmIds) => {
    const session = driver.session();
    try {
        const query = `
        MATCH (f:Farm)
        WHERE f.id IN $farmIds
        MATCH (f)-[:FARM_CONTAINS]-> (s:Sector)
              -[:SECTOR_CONTAINS]-> (p:Pond)<-[:HAS]-(c:Crop {status: "ACTIVE"})<-[:CROPS_CONTAINS]-(:Crops)
        MATCH (c)-[:HAS]->(st:Stocking)
        OPTIONAL MATCH (c)-[:HAS]->(n:Netting)
        WITH f, s, p, c, st, n
          ORDER BY n.createdDateTime DESC
        WITH f, s, p, c, st, collect(n)[0] AS latestNetting
        WITH f, s, p, c, st, latestNetting,
             CASE
               WHEN st.stockingDate IS NOT NULL THEN
                 duration.inDays(datetime({epochSeconds: st.stockingDate}), datetime()).days
               ELSE null
             END AS doc,
             coalesce(latestNetting.abw, 0) AS abw,
             coalesce(st.hectares, 0) AS hectares,
             coalesce(latestNetting.fcr, 0) AS fcr,
             coalesce(latestNetting.biomass, 0) AS biomass
        WITH f, s, p, c, st, latestNetting, doc, abw, hectares, fcr, biomass,
             CASE
               WHEN coalesce(latestNetting.doc, 0) > 0 AND coalesce(latestNetting.abw, 0) > 0 THEN
                 coalesce(latestNetting.weeklyAwg, 0)
               ELSE abw
             END AS awg
        WITH f, s,
             count(p) AS activePonds,
             max(doc) AS maxDoc,
             sum(biomass) AS totalBiomass,
             min(abw) AS minAbw,
             max(abw) AS maxAbw,
             count(CASE WHEN awg < 1.5 THEN 1 END) AS pondsLess2gAWG,
             count(CASE WHEN fcr > 1.3 THEN 1 END) AS pondsMoreThan1_3FCR
        RETURN f.id AS farmId, collect({
          sectorId: s.id,
          sectorName: s.name,
          activePonds: activePonds,
          maxDoc: maxDoc,
          totalBiomass: totalBiomass,
          minAbw: minAbw,
          maxAbw: maxAbw,
          awg: pondsLess2gAWG,
          fcr: pondsMoreThan1_3FCR
        }) AS result;
        `;

        const result = await session.run(query, { farmIds });
        return result.records;
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
};

export const getSectorShrimpMetricsWithPondsForFarmsFromDB = async (farmIds) => {
    const session = driver.session();
    try {
        const query = `
        MATCH (f:Farm)
        WHERE f.id IN $farmIds
        MATCH (f)-[:FARM_CONTAINS]-> (s:Sector)
              -[:SECTOR_CONTAINS]-> (p:Pond)<-[:HAS]-(c:Crop {status: "ACTIVE"})<-[:CROPS_CONTAINS]-(:Crops)
        MATCH (c)-[:HAS]->(st:Stocking)
        OPTIONAL MATCH (c)-[:HAS]->(n:Netting)
        WITH f, s, p, c, st, n
          ORDER BY n.createdDateTime DESC
        WITH f, s, p, c, st, collect(n)[0] AS latestNetting
        WITH f, s, p, c, st, latestNetting,
             CASE
               WHEN st.stockingDate IS NOT NULL THEN
                 duration.inDays(datetime({epochSeconds: st.stockingDate}), datetime()).days
               ELSE null
             END AS doc,
             coalesce(latestNetting.abw, st.averageAbw, 0) AS abw,
             coalesce(st.hectares, 0) AS hectares,
             coalesce(latestNetting.fcr, 0) AS fcr,
             coalesce(latestNetting.biomass, 0) AS biomass,
             coalesce(latestNetting.survivalRate, 0) AS survivalRate
        WITH f, s, p, st, latestNetting, doc, abw, hectares, fcr, biomass, survivalRate,
             CASE
               WHEN coalesce(latestNetting.doc, 0) > 0 AND coalesce(latestNetting.abw, 0) > 0 THEN
                 coalesce(latestNetting.weeklyAwg, 0)
               ELSE abw
             END AS awg
        WITH f, s,
             collect({
               pondId: p.id,
               pondName: p.name,
               doc: doc,
               abw: abw,
               awg: awg,
               biomass: biomass,
               hectares: hectares,
               fcr: fcr,
               survivalRate: survivalRate
             }) AS ponds,
             count(p) AS activePonds,
             max(doc) AS maxDoc,
             sum(biomass) AS totalBiomass,
             min(abw) AS minAbw,
             max(abw) AS maxAbw,
             count(CASE WHEN awg < 1.5 THEN 1 END) AS pondsLess2gAWG,
             count(CASE WHEN fcr > 1.3 THEN 1 END) AS pondsMoreThan1_3FCR
        RETURN f.id AS farmId, collect({
          sectorId: s.id,
          sectorName: s.name,
          activePonds: activePonds,
          maxDoc: maxDoc,
          totalBiomass: totalBiomass,
          minAbw: minAbw,
          maxAbw: maxAbw,
          awg: pondsLess2gAWG,
          fcr: pondsMoreThan1_3FCR,
          ponds: ponds
        }) AS result;
        `;

        const result = await session.run(query, { farmIds });
        return result.records;
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
};

export const getSectorShrimpMetricsBasedOnCategoryFromDB = async (farmId, categories) => {
    const session = driver.session();
    try {
        // Handle both single category (string) and multiple categories (array)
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
        categoryMap.set('survivalRate', { condition: 'survivalRate < 50', type: 'survivalRate' });
        
        // Group categories by type (doc, abw, awg, etc.)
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

        // Build WHERE clause: OR within same type, AND between different types
        const typeConditions = Object.values(groupedConditions).map(conditions => {
            if (conditions.length === 1) {
                return conditions[0];
            }
            return `(${conditions.join(' OR ')})`;
        });

        // Combine conditions with AND or set empty if no categories
        const whereClause = typeConditions.length > 0 ? `WHERE ${typeConditions.join(' AND ')}` : '';

        const query = `
        MATCH (f:Farm {id: "${farmId}"})
              -[:FARM_CONTAINS]-> (s:Sector)
              -[:SECTOR_CONTAINS]-> (p:Pond)<-[:HAS]-(c:Crop {status: "ACTIVE"})<-[:CROPS_CONTAINS]-(:Crops)
        MATCH (c)-[:HAS]->(st:Stocking)
        OPTIONAL MATCH (c)-[:HAS]->(n:Netting)
        WITH s, p, c, st, n
          ORDER BY n.createdDateTime DESC
        WITH s, p, c, st, collect(n)[0] AS latestNetting
        WITH s, p, c, st, latestNetting,
             CASE 
               WHEN st.stockingDate IS NOT NULL THEN
                 duration.inDays(datetime({epochSeconds: st.stockingDate}), datetime()).days
               ELSE null
             END AS doc,
             coalesce(latestNetting.abw, 0) AS abw,
             coalesce(st.hectares, 0) AS hectares,
             coalesce(latestNetting.biomass, 0) AS biomass,
             coalesce(latestNetting.fcr, 0) AS fcr,
             coalesce(latestNetting.survivalRate, 0) AS survivalRate
        WITH s, p, c, st, latestNetting, doc, abw, hectares, biomass, fcr, survivalRate,
             CASE 
               WHEN coalesce(latestNetting.doc, 0) > 0 AND coalesce(latestNetting.abw, 0) > 0 THEN
                 coalesce(latestNetting.weeklyAwg, 0)
               ELSE abw
             END AS awg
        ${whereClause}
        WITH s,
             count(p) AS activePonds,
             max(doc) AS maxDoc,
             sum(biomass) AS totalBiomass,
             min(abw) AS minAbw,
             max(abw) AS maxAbw,
             count(CASE WHEN awg < 1.5 THEN 1 END) AS awg,
             count(CASE WHEN fcr > 1.3 THEN 1 END) AS pondsMoreThan1_3FCR
        RETURN collect({
          sectorId: s.id,
          sectorName: s.name,
          activePonds: activePonds,
          maxDoc: maxDoc,
          totalBiomass: totalBiomass,
          minAbw: minAbw,
          maxAbw: maxAbw,
          awg: awg,
          fcr: pondsMoreThan1_3FCR
        }) AS result;
        `;

        const result = await session.run(query, {});
        return result.records;
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
};


export const getPondShrimpMetricsBasedOnCategoryFromDB = async (farmId, sectorId, categories) => {
    const session = driver.session();
    try {
        // Handle both single category (string) and multiple categories (array)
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
        categoryMap.set('survivalRate', { condition: 'survivalRate < 50', type: 'survivalRate' });
        
        // Group categories by type (doc, abw, awg, etc.)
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

        // Build WHERE clause: OR within same type, AND between different types
        const typeConditions = Object.values(groupedConditions).map(conditions => {
            if (conditions.length === 1) {
                return conditions[0];
            }
            return `(${conditions.join(' OR ')})`;
        });

        // Combine conditions with AND or set empty if no categories
        const whereClause = typeConditions.length > 0 ? `WHERE ${typeConditions.join(' AND ')}` : '';

        const sectorFilter = sectorId ? `AND s.id = "${sectorId}"` : "";
        const query = `
        MATCH (f:Farm {id: "${farmId}"})
              -[:FARM_CONTAINS]-> (s:Sector)
              -[:SECTOR_CONTAINS]-> (p:Pond)<-[:HAS]-(c:Crop {status: "ACTIVE"})<-[:CROPS_CONTAINS]-(:Crops)
        WHERE 1=1 ${sectorFilter}
        MATCH (c)-[:HAS]->(st:Stocking)
        OPTIONAL MATCH (c)-[:HAS]->(n:Netting)
        WITH p, c, st, n
          ORDER BY n.createdDateTime DESC
        WITH p, c, st, collect(n)[0] AS latestNetting
        WITH p, c, st, latestNetting,
             CASE 
               WHEN st.stockingDate IS NOT NULL THEN
                 duration.inDays(datetime({epochSeconds: st.stockingDate}), datetime()).days
               ELSE null
             END AS doc,
             coalesce(latestNetting.abw, 0) AS abw,
             coalesce(st.hectares, 0) AS hectares,
             coalesce(latestNetting.biomass, 0) AS biomass,
             coalesce(latestNetting.fcr, 0) AS fcr,
             coalesce(latestNetting.survivalRate, 0) AS survivalRate
        WITH p, c, st, latestNetting, doc, abw, hectares, biomass, fcr, survivalRate,
             CASE 
               WHEN coalesce(latestNetting.doc, 0) > 0 AND coalesce(latestNetting.abw, 0) > 0 THEN
                  coalesce(latestNetting.weeklyAwg, 0)
               ELSE abw
             END AS awg
        ${whereClause}
        RETURN collect({
          pondId: p.id,
          pondName: p.name,
          doc: doc,
          biomass: biomass,
          abw: abw,
          awg: awg,
          hectares: hectares,
          fcr: fcr,
          survivalRate: survivalRate    
        }) AS result;
        `;

        const result = await session.run(query, {});
        return result.records;
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
};

export const getPondShrimpMetricsBasedOnCategoryForFarmsFromDB = async (farmIds, categories) => {
    const session = driver.session();
    try {
        // Handle both single category (string) and multiple categories (array)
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
        categoryMap.set('survivalRate', { condition: 'survivalRate < 50', type: 'survivalRate' });

        // Group categories by type (doc, abw, awg, etc.)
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

        // Build WHERE clause: OR within same type, AND between different types
        const typeConditions = Object.values(groupedConditions).map(conditions => {
            if (conditions.length === 1) {
                return conditions[0];
            }
            return `(${conditions.join(' OR ')})`;
        });

        // Combine conditions with AND or set empty if no categories
        const whereClause = typeConditions.length > 0 ? `WHERE ${typeConditions.join(' AND ')}` : '';

        const query = `
        MATCH (f:Farm)
        WHERE f.id IN $farmIds
        MATCH (f)-[:FARM_CONTAINS]-> (s:Sector)
              -[:SECTOR_CONTAINS]-> (p:Pond)<-[:HAS]-(c:Crop {status: "ACTIVE"})<-[:CROPS_CONTAINS]-(:Crops)
        MATCH (c)-[:HAS]->(st:Stocking)
        OPTIONAL MATCH (c)-[:HAS]->(n:Netting)
        WITH f, s, p, c, st, n
          ORDER BY n.createdDateTime DESC
        WITH f, s, p, c, st, collect(n)[0] AS latestNetting
        WITH f, s, p, c, st, latestNetting,
             CASE
               WHEN st.stockingDate IS NOT NULL THEN
                 duration.inDays(datetime({epochSeconds: st.stockingDate}), datetime()).days
               ELSE null
             END AS doc,
             coalesce(latestNetting.abw, 0) AS abw,
             coalesce(st.hectares, 0) AS hectares,
             coalesce(latestNetting.biomass, 0) AS biomass,
             coalesce(latestNetting.fcr, 0) AS fcr,
             coalesce(latestNetting.survivalRate, 0) AS survivalRate
        WITH f, s, p, st, latestNetting, doc, abw, hectares, biomass, fcr, survivalRate,
             CASE
               WHEN coalesce(latestNetting.doc, 0) > 0 AND coalesce(latestNetting.abw, 0) > 0 THEN
                 coalesce(latestNetting.weeklyAwg, 0)
               ELSE abw
             END AS awg
        ${whereClause}
        WITH f, s, collect({
          pondId: p.id,
          pondName: p.name,
          doc: doc,
          biomass: biomass,
          abw: abw,
          awg: awg,
          hectares: hectares,
          fcr: fcr,
          survivalRate: survivalRate
        }) AS ponds
        RETURN f.id AS farmId, f.name AS farmName, collect({
          sectorId: s.id,
          sectorName: s.name,
          ponds: ponds
        }) AS result;
        `;

        const result = await session.run(query, { farmIds });
        return result.records;
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
};

export const getAllNettingsForCurrentCropByPondIdFromDB = async (pondId) => {
    const session = driver.session();
    try {
        const query = `
        MATCH (p:Pond{id: "${pondId}"})<-[:HAS]-(c:Crop{status:'ACTIVE'})<-[:CROPS_CONTAINS]-(:Crops)
        MATCH (c)-[:HAS]->(s:Stocking)
        OPTIONAL MATCH (c)-[:HAS]->(n:Netting)
        WITH s, n
        ORDER BY n.createdDateTime DESC
        WITH s, collect(n) AS nettings
        RETURN {
          stocking: properties(s),
          nettings: nettings
        };
        `;
        const result = await session.run(query, {});
        if (result.records.length > 0) {
            return result.records[0].get(0);
        } else {
            return { stocking: null, nettings: [] };
        }
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
};

export const getStockingAndLatestNettingByCropIdFromDB = async (cropId) => {
    const session = driver.session();
    try {
        const query = `
        MATCH (c:Crop{id: "${cropId}"})
        MATCH (c)-[:HAS]->(s:Stocking)
        OPTIONAL MATCH (c)-[:HAS]->(n:Netting)
        WITH s, n
        ORDER BY n.createdDateTime DESC
        WITH s, head(collect(n)) AS latestNetting
        RETURN {stocking: properties(s), latestNetting: properties(latestNetting)}
        `;
        const result = await session.run(query, {});
        if (result.records.length > 0) {
            return result.records[0].get(0);
        } else {
            return null;
        }
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
};