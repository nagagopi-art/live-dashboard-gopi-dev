// GET /api/stats/hydrophone-coverage-source?date=YYYY-MM-DD&minDoc=15
//
// Raw per-server dataset that
// workers/cron/hydrophone-coverage-whatsapp.js needs to render the single-date
// "Hydrophone Coverage by Pond" WhatsApp report. The local server hits its own
// Neo4j / PG here; the cron then HTTP-calls the same endpoint on every peer in
// REMOTE_STATS_SERVERS and merges the rows (see
// api/hydrophone-coverage-summary.js) — the exact same fan-out shape as
// api/feeder-issues-source.js / api/feeder-issues-summary.js.
//
// What "covered" means:
//   - Active pond  = a Pond that has a connected Crop with status 'ACTIVE' and
//                    markedStatus IS NULL, under an ACTIVE Farm. Farm / sector /
//                    pond / DOC / ABW all come from that one Neo4j traversal
//                    (same Crop/Stocking/Netting shape as
//                    workers/cron/crop-summary-whatsapp-report.js and
//                    interfaces/db/crop.js) — no crop.* Postgres tables needed.
//   - DOC          = report date − stocking date, in whole days (from
//                    Stocking.stockingDate, epoch seconds). Only ponds with
//                    DOC > minDoc (default 15) are returned.
//   - ABW          = latest Netting.abw, else Stocking.averageAbw, else 0.
//   - onHydrophone = the pond has >= 1 row in
//                    iot.feeder_readings_timewise_agg_sync with mode='hydrophone'
//                    and dispensed_feed > 0 on that date (same plain-DATE
//                    convention as queryFeedersFed in feeder-issues-source.js —
//                    this table's `date` column is already farm-local, so no
//                    per-farm timezone window is needed).
//
// Response shape: { farms: [ { farmId, farmName, serverName, ponds: [...] } ] }
// — no status/date/source wrapper, this endpoint is only ever consumed by
// api/hydrophone-coverage-summary.js which already knows the date it asked for.

import express from 'express';
import {
    localStatsDriver as driver,
    localStatsPool as pool,
    isExcludedFarm,
} from '../interfaces/db/stats-pools.js';
import { logger } from '../interfaces/logger.js';

const { Router } = express;
export const hydrophoneCoverageSourceRouter = Router();

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_MIN_DOC = 15;

const EXCLUDED_STAT_FARM_IDS = (process.env.EXCLUDED_STAT_FARM_IDS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

const todayUtc = () => new Date().toISOString().slice(0, 10);
const toNum = (v) => (v?.toNumber ? v.toNumber() : Number(v));

// ────────────────────────────────────────────────────────────────────────────
// activeFarmPonds — one row per active pond (a Pond with a connected
// Crop {status:'ACTIVE'} whose markedStatus is null, under an ACTIVE Farm),
// carrying farm/sector, DOC, and latest-netting ABW. DOC is computed in-query
// as duration.inDays(stockingDate → the report date) — same convention as
// interfaces/db/shrimp.js — with `$asOf` (noon UTC of the report date) standing
// in for that file's datetime() (= now) so the report is "as of" its date.
// ────────────────────────────────────────────────────────────────────────────
const queryActiveFarmPonds = async (dateStr, minDoc) => {
    const session = driver.session();
    try {
        const asOf = `${dateStr}T12:00:00Z`;
        const result = await session.run(`
            MATCH (f:Farm {status: 'ACTIVE'})-[:FARM_CONTAINS]->(sec:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
                  <-[:HAS]-(c:Crop {status: 'ACTIVE'})<-[:CROPS_CONTAINS]-(:Crops)
            WHERE c.markedStatus IS NULL AND NOT f.id IN $excludedFarmIds
            MATCH (c)-[:HAS]->(s:Stocking)
            WHERE s.stockingDate IS NOT NULL
            OPTIONAL MATCH (c)-[:HAS]->(n:Netting)
            WITH f, sec, p, s, n
            ORDER BY coalesce(n.createdDateTime, 0) DESC
            WITH f, sec, p, s, head(collect(n)) AS n
            WITH f, sec, p,
                 duration.inDays(datetime({epochSeconds: toInteger(s.stockingDate)}), datetime($asOf)).days AS doc,
                 coalesce(n.abw, s.averageAbw, 0) AS abw
            WHERE doc > $minDoc
            RETURN f.id     AS farmId,
                   f.name   AS farmName,
                   sec.name AS sectorName,
                   p.id     AS pondId,
                   p.name   AS pondName,
                   doc,
                   abw
        `, { excludedFarmIds: EXCLUDED_STAT_FARM_IDS, asOf, minDoc });

        return result.records.map(r => ({
            farmId: r.get('farmId'),
            farmName: r.get('farmName'),
            sectorName: r.get('sectorName') || null,
            pondId: r.get('pondId'),
            pondName: r.get('pondName'),
            doc: toNum(r.get('doc')),
            abw: Number(toNum(r.get('abw'))) || 0,
        }));
    } catch (err) {
        logger.error(`hydrophone-coverage-source activeFarmPonds cypher failed: ${err.message}`);
        return [];
    } finally {
        await session.close();
    }
};

// ────────────────────────────────────────────────────────────────────────────
// pondsOnHydrophone — set of pond_id that had any hydrophone-mode dispense
// (> 0) on dateStr. Same table/convention as queryFeedersFed in
// api/feeder-issues-source.js.
// ────────────────────────────────────────────────────────────────────────────
const queryPondsOnHydrophone = async (dateStr) => {
    try {
        const { rows } = await pool.query(`
            SELECT DISTINCT pond_id AS "pondId"
            FROM iot.feeder_readings_timewise_agg_sync
            WHERE date = $1::date
              AND mode = 'hydrophone'
              AND dispensed_feed > 0
        `, [dateStr]);
        return new Set(rows.map(r => r.pondId));
    } catch (err) {
        logger.error(`hydrophone-coverage-source pondsOnHydrophone query failed: ${err.message}`);
        return new Set();
    }
};

// Compute this server's slice directly (no HTTP). Called by the route handler
// below AND imported by api/hydrophone-coverage-summary.js for the local slice,
// so getHydrophoneCoverageData / the on-demand script don't need this server's
// own HTTP endpoint to be reachable — only the REMOTE_STATS_SERVERS peers go
// over HTTP.
export const computeHydrophoneCoverageSource = async (dateArg, minDocArg) => {
    const date = ISO_DATE.test(dateArg || '') ? dateArg : todayUtc();
    const minDoc = Number.isFinite(Number(minDocArg)) ? Number(minDocArg) : DEFAULT_MIN_DOC;

    const [activePonds, pondsOnHydrophone] = await Promise.all([
        queryActiveFarmPonds(date, minDoc),
        queryPondsOnHydrophone(date),
    ]);

    // Group the active ponds by farm.
    const byFarmId = new Map();
    for (const p of activePonds) {
        if (isExcludedFarm(p.farmName)) continue;
        if (!byFarmId.has(p.farmId)) {
            byFarmId.set(p.farmId, {
                farmId: p.farmId,
                farmName: p.farmName,
                serverName: process.env.SERVER_NAME || null,
                ponds: [],
            });
        }
        byFarmId.get(p.farmId).ponds.push({
            pondId: p.pondId,
            pondName: p.pondName,
            sectorName: p.sectorName,
            doc: p.doc,
            abw: Math.round(p.abw * 10) / 10,
            onHydrophone: pondsOnHydrophone.has(p.pondId),
        });
    }

    const farms = Array.from(byFarmId.values())
        .filter(f => f.ponds.length > 0)
        .map(f => ({
            ...f,
            ponds: f.ponds.sort((a, b) => (a.pondName || '').localeCompare(b.pondName || '', undefined, { numeric: true })),
        }));

    return { farms };
};

const getHydrophoneCoverageSource = async (req, res) => {
    try {
        const data = await computeHydrophoneCoverageSource(req.query?.date, req.query?.minDoc);
        return res.status(200).json(data);
    } catch (err) {
        logger.error(`getHydrophoneCoverageSource failed: ${err.message}`);
        return res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
};

hydrophoneCoverageSourceRouter.get('/hydrophone-coverage-source', getHydrophoneCoverageSource);
