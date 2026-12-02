import { pool } from '../db_context.js';
import { driver } from '../neo4j_context.js';
import { logger } from '../../logger.js';

// Per-pond aeration uptime for the local "today" plus the latest DO reading.
// Feeds GET /api/live-aeration/metrics/liveAdequacy.
//
// uptime comes from iot.aerator_hourly_aggregations (same source as
// /stats/hourly and getAeratorUptimeTodayByLocationFromDB, so the numbers
// agree across the dashboard). DO comes from iot.do_lr -- the pond-keyed
// last-reading table -- which is a primary-key lookup rather than a
// DISTINCT ON scan over the iot.do hypertable.
export const getPondUptimeAndDoTodayFromDB = async (pondIds, tz = 'UTC') => {
    try {
        const sql = `
            WITH uptime AS (
                SELECT
                    pond_id,
                    ROUND((SUM(uptime) / 3600.0)::numeric, 2)  AS uptime_hours
                FROM iot.aerator_hourly_aggregations
                WHERE pond_id = ANY($1::varchar[])
                  AND date = (CURRENT_TIMESTAMP AT TIME ZONE $2)::date
                GROUP BY pond_id
            ),
            latest_do AS (
                SELECT
                    pond_id,
                    ROUND("do"::numeric, 2) AS do_now
                FROM iot.do_lr
                WHERE pond_id = ANY($1::varchar[])
            )
            SELECT
                p.pond_id                   AS "pondId",
                COALESCE(u.uptime_hours, 0) AS "uptimeHoursToday",
                d.do_now                    AS "doNow"
            FROM (SELECT UNNEST($1::varchar[]) AS pond_id) p
            LEFT JOIN uptime   u ON u.pond_id = p.pond_id
            LEFT JOIN latest_do d ON d.pond_id = p.pond_id
        `;
        const result = await pool.query(sql, [pondIds, tz]);
        return result.rows;
    } catch (error) {
        throw error;
    }
};

// Resolves the owning farm of a sector, so the LIVE tab endpoints can accept
// sectorId on its own: farmId is derivable, and every underlying query
// (aerator tree, live states, crop details) is still farm-rooted.
// Returns null when the sector does not exist.
export const getFarmIdBySectorIdFromDB = async (sectorId) => {
    const session = driver.session();
    try {
        const result = await session.run(
            `MATCH (f:Farm)-[:FARM_CONTAINS]->(s:Sector {id: $sectorId})
             RETURN f.id AS farmId
             LIMIT 1`,
            { sectorId }
        );
        if (result.records.length === 0) return null;
        return result.records[0].get('farmId');
    } catch (error) {
        logger.error(`Error in getFarmIdBySectorIdFromDB: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

// DAY SHEET header -> the "Sector C > C3" breadcrumb. Just the pond's place in
// the hierarchy; the pond chip row is NOT built here -- the drawer is opened from
// a screen that already has the pond list (farmStatus / liveAdequacy), so
// returning 50 sibling ponds on every hour click would be dead weight.
export const getPondHeaderContextFromDB = async (pondId) => {
    const session = driver.session();
    try {
        const result = await session.run(
            `MATCH (f:Farm)-[:FARM_CONTAINS]->(sec:Sector)-[:SECTOR_CONTAINS]->(p:Pond {id: $pondId})
             RETURN f.id AS farmId, f.name AS farmName,
                    sec.id AS sectorId, sec.name AS sectorName,
                    p.name AS pondName
             LIMIT 1`,
            { pondId }
        );
        if (result.records.length === 0) return null;
        const r = result.records[0];
        return {
            farmId: r.get('farmId'), farmName: r.get('farmName'),
            sectorId: r.get('sectorId'), sectorName: r.get('sectorName'),
            pondName: r.get('pondName'),
        };
    } catch (error) {
        logger.error(`Error in getPondHeaderContextFromDB: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

// DAY SHEET header -> the "0.92 ac - DOC 43 - ABW 14 g - 0.7 t biomass" meta line.
//
// DOC is derived live from Stocking.stockingDate (the same rule
// getPondCropAndNettingDetailsByFarmId uses for liveAdequacy) rather than read
// from Netting.doc, because netting is optional: on a real farm nearly every
// pond has a stocking date while only some have been netted. Reading doc off the
// netting snapshot would blank the field for every un-netted pond.
//
// abw falls back to Stocking.averageAbw, but a 0/absent value is reported as
// null, not 0 -- averageAbw defaults to 0 on stocking, and "ABW 0 g" would read
// as a measurement rather than a missing one. biomass has no fallback: it only
// exists once a netting has been recorded, so it stays null until then.
// doc 0 is kept as 0 -- a pond stocked today legitimately has DOC 0.
// A negative doc means the crop is stocked in the future: treated as no crop.
export const getPondMetaContextFromDB = async (pondId) => {
    const session = driver.session();
    try {
        const result = await session.run(
            `MATCH (p:Pond {id: $pondId})
             OPTIONAL MATCH (p)<-[:HAS]-(c:Crop {status: 'ACTIVE'})<-[:CROPS_CONTAINS]-(:Crops)
             OPTIONAL MATCH (c)-[:HAS]->(s:Stocking)
             OPTIONAL MATCH (c)-[:HAS]->(n:Netting)
             WITH p, c, s, n
             ORDER BY n.createdDateTime DESC
             WITH p, c, s, head(collect(n)) AS n
             WITH p, c, s, n,
                  CASE WHEN s.stockingDate IS NOT NULL
                       THEN duration.inDays(datetime({epochSeconds: s.stockingDate}), datetime()).days
                       ELSE null END AS doc
             RETURN p.name AS pondName,
                    p.acres AS acres,
                    CASE WHEN doc IS NULL OR doc < 0 THEN null ELSE doc END AS doc,
                    CASE WHEN doc IS NULL OR doc < 0 THEN null
                         WHEN coalesce(n.abw, s.averageAbw, 0) <= 0 THEN null
                         ELSE coalesce(n.abw, s.averageAbw) END AS abw,
                    CASE WHEN doc IS NULL OR doc < 0 THEN null
                         ELSE n.biomass END AS biomass
             LIMIT 1`,
            { pondId }
        );
        if (result.records.length === 0) return null;
        const r = result.records[0];
        const num = v => {
            if (v === null || v === undefined) return null;
            const n = Number(v.toNumber ? v.toNumber() : v);
            return Number.isFinite(n) ? n : null;
        };
        return {
            pondName: r.get('pondName') ?? null,
            acres:    num(r.get('acres')),
            doc:      num(r.get('doc')),
            abw:      num(r.get('abw')),
            biomass:  num(r.get('biomass')),
        };
    } catch (error) {
        logger.error(`Error in getPondMetaContextFromDB: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};
