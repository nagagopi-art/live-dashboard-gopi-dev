import { driver } from './neo4j_context.js';
import { logger } from '../logger.js';

const toNum = (v) => (v && typeof v === 'object' && 'low' in v ? v.low : v);
const POND_FEEDERS_QUERY = `
    MATCH (f:Farm)-[:FARM_CONTAINS]->(s:Sector)-[:SECTOR_CONTAINS]->(p:Pond {id: $pondId})
          -[:POND_CONTAINS]->(fl:FeederLocation)
    RETURN f.id AS farmId, f.name AS farmName, f.timezone AS timezone,
           coalesce(f.resetTime, 0) AS resetTime, s.id AS sectorId, s.name AS sectorName,
           p.name AS pondName, fl.id AS feederLocationId, fl.name AS feederLocationName,
           null AS zoneId, null AS zoneName
    UNION
    MATCH (f:Farm)-[:FARM_CONTAINS]->(s:Sector)-[:SECTOR_CONTAINS]->(p:Pond {id: $pondId})
          -[:POND_CONTAINS]->(z:Zone)-[:ZONE_CONTAINS]->(fl:FeederLocation)
    RETURN f.id AS farmId, f.name AS farmName, f.timezone AS timezone,
           coalesce(f.resetTime, 0) AS resetTime, s.id AS sectorId, s.name AS sectorName,
           p.name AS pondName, fl.id AS feederLocationId, fl.name AS feederLocationName,
           z.id AS zoneId, z.name AS zoneName
`;
const SECTOR_PONDS_QUERY = `
    MATCH (:Farm)-[:FARM_CONTAINS]->(s:Sector {id: $sectorId})-[:SECTOR_CONTAINS]->(p:Pond)
    RETURN s.name AS sectorName, p.id AS pondId, p.name AS pondName
`;
const FARM_PONDS_QUERY = `
    MATCH (f:Farm {id: $farmId})-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
    RETURN f.name AS farmName, p.id AS pondId, p.name AS pondName
`;
const FARM_SECTOR_PONDS_QUERY = `
    MATCH (f:Farm {id: $farmId})-[:FARM_CONTAINS]->(s:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
    RETURN f.name AS farmName, s.id AS sectorId, s.name AS sectorName, p.id AS pondId, p.name AS pondName
`;
const SECTOR_IDS_SECTOR_PONDS_QUERY = `
    MATCH (f:Farm)-[:FARM_CONTAINS]->(s:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
    WHERE s.id IN $sectorIds
    RETURN f.name AS farmName, s.id AS sectorId, s.name AS sectorName, p.id AS pondId, p.name AS pondName
`;
const POND_IDS_SECTOR_PONDS_QUERY = `
    MATCH (f:Farm)-[:FARM_CONTAINS]->(s:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
    WHERE p.id IN $pondIds
    RETURN f.name AS farmName, s.id AS sectorId, s.name AS sectorName, p.id AS pondId, p.name AS pondName
`;
const naturalCompare = (a, b) => {
    const chunk = (s) => String(s).match(/\d+|\D+/g) || [];
    const ca = chunk(a);
    const cb = chunk(b);
    for (let i = 0; i < Math.max(ca.length, cb.length); i += 1) {
        const x = ca[i];
        const y = cb[i];
        if (x === undefined) return -1;
        if (y === undefined) return 1;
        const nx = Number(x);
        const ny = Number(y);
        if (!Number.isNaN(nx) && !Number.isNaN(ny)) {
            if (nx !== ny) return nx - ny;
        } else if (x !== y) {
            return x < y ? -1 : 1;
        }
    }
    return 0;
};
export const getPondFeederHierarchyFromGraph = async (pondId) => {
    const session = driver.session();
    try {
        const result = await session.run(POND_FEEDERS_QUERY, { pondId });
        if (result.records.length === 0) return null;

        const first = result.records[0];
        const feeders = result.records
            .map((r) => ({
                feederLocationId: r.get('feederLocationId'),
                feederLocationName: r.get('feederLocationName') || r.get('feederLocationId'),
                zoneId: r.get('zoneId'),
                zoneName: r.get('zoneName'),
            }))
            .filter((f) => f.feederLocationId)
            .sort((a, b) => naturalCompare(a.feederLocationName, b.feederLocationName));

        return {
            farmId: first.get('farmId'),
            farmName: first.get('farmName'),
            timezone: first.get('timezone') || 'America/Guayaquil',
            resetTime: toNum(first.get('resetTime')) || 0,
            sectorId: first.get('sectorId'),
            sectorName: first.get('sectorName') || first.get('sectorId') || '',
            pondName: first.get('pondName') || pondId,
            feeders,
        };
    } catch (error) {
        logger.error(`getPondFeederHierarchyFromGraph failed: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

export const getSectorPondsFromGraph = async (sectorId) => {
    const session = driver.session();
    try {
        const result = await session.run(SECTOR_PONDS_QUERY, { sectorId });
        if (result.records.length === 0) return null;

        const ponds = result.records
            .map((r) => ({ pondId: r.get('pondId'), pondName: r.get('pondName') || r.get('pondId') }))
            .filter((p) => p.pondId)
            .sort((a, b) => naturalCompare(a.pondName, b.pondName));

        return {
            sectorName: result.records[0].get('sectorName') || sectorId,
            ponds,
        };
    } catch (error) {
        logger.error(`getSectorPondsFromGraph failed: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

export const getFarmPondsFromGraph = async (farmId) => {
    const session = driver.session();
    try {
        const result = await session.run(FARM_PONDS_QUERY, { farmId });
        if (result.records.length === 0) return null;

        const ponds = result.records
            .map((r) => ({ pondId: r.get('pondId'), pondName: r.get('pondName') || r.get('pondId') }))
            .filter((p) => p.pondId)
            .sort((a, b) => naturalCompare(a.pondName, b.pondName));

        return {
            farmName: result.records[0].get('farmName') || farmId,
            ponds,
        };
    } catch (error) {
        logger.error(`getFarmPondsFromGraph failed: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

// Same three selectors as getFarmPondsFromGraph/getSectorPondsFromGraph, but
// keeps each pond's sector so a caller can render sector-grouped output
// regardless of which selector resolved the ponds.
export const getPondsGroupedBySectorFromGraph = async ({ pondIds, sectorIds, farmId }) => {
    const session = driver.session();
    try {
        let query;
        let params;
        if (farmId) {
            query = FARM_SECTOR_PONDS_QUERY;
            params = { farmId };
        } else if (sectorIds?.length) {
            query = SECTOR_IDS_SECTOR_PONDS_QUERY;
            params = { sectorIds };
        } else {
            query = POND_IDS_SECTOR_PONDS_QUERY;
            params = { pondIds };
        }

        const result = await session.run(query, params);
        if (result.records.length === 0) return null;

        const sectorsById = new Map();
        for (const r of result.records) {
            const sectorId = r.get('sectorId');
            const pondId = r.get('pondId');
            if (!sectorId || !pondId) continue;
            if (!sectorsById.has(sectorId)) {
                sectorsById.set(sectorId, { sectorId, sectorName: r.get('sectorName') || sectorId, ponds: [] });
            }
            sectorsById.get(sectorId).ponds.push({ pondId, pondName: r.get('pondName') || pondId });
        }

        const sectors = Array.from(sectorsById.values()).sort((a, b) => naturalCompare(a.sectorName, b.sectorName));
        for (const sector of sectors) {
            sector.ponds.sort((a, b) => naturalCompare(a.pondName, b.pondName));
        }

        return {
            farmName: result.records[0].get('farmName') || farmId,
            sectors,
        };
    } catch (error) {
        logger.error(`getPondsGroupedBySectorFromGraph failed: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};
