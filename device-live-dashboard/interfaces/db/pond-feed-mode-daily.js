// Per-farm pond counts / pond lists by feed mode — backs GET /api/stats/pond-feed-mode-daily and
// GET /api/stats/pond-feed-mode-day (api/pond-feed-mode-daily.js), and the
// static/pond-feed-mode-analysis.html page.
//
// For every farm-local day:
//   totalPonds = Ponds under the farm (Farm-[:FARM_CONTAINS]->Sector-[:SECTOR_CONTAINS]->Pond in
//                Neo4j) whose createdAt, in the farm's timezone, is on or before that day.
//   Each fed pond (dispensed_feed > 0) is counted under exactly one mode:
//     hydrophone / schedule = the only mode it dispensed in that day
//     mixed                 = it dispensed in both modes that day
//   checktray and manual dispense are ignored entirely (a pond fed only in those counts as no-feed).
//   fed    = hydrophone + schedule + mixed
//   noFeed = totalPonds - fed
//
// Dispense data comes from iot.feeder_readings_timewise_agg_sync, whose `date` column is
// already farm-local (same convention as api/hydrophone-coverage-source.js).
import moment from 'moment-timezone';
import { pool } from './db_context.js';
import { driver } from './neo4j_context.js';
import { logger } from '../logger.js';

export const POND_FEED_MODES = ['hydrophone', 'schedule', 'mixed'];
const IGNORED_MODES = ['checktray', 'manual'];

const round2 = (n) => Math.round(n * 100) / 100;

const getFarmPonds = async (farmId) => {
    const session = driver.session();
    try {
        const result = await session.run(`
            MATCH (f:Farm)-[:FARM_CONTAINS]->(sec:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
            WHERE $farmId IS NULL OR f.id = $farmId
            RETURN f.id AS farmId, trim(f.name) AS farmName, f.timezone AS timezone,
                   sec.name AS sectorName, p.id AS pondId, p.name AS pondName,
                   toString(p.createdAt) AS createdAt
        `, { farmId: farmId || null });
        const farms = new Map();
        for (const r of result.records) {
            const id = r.get('farmId');
            if (!farms.has(id)) {
                farms.set(id, { farmId: id, farmName: r.get('farmName'), timezone: r.get('timezone') || 'UTC', ponds: [] });
            }
            const farm = farms.get(id);
            const createdAt = r.get('createdAt');
            farm.ponds.push({
                pondId: r.get('pondId'),
                pondName: r.get('pondName'),
                sectorName: r.get('sectorName') || null,
                // Neo4j DateTime strings may carry a zone-id suffix ("...Z[UTC]") moment can't parse.
                createdDate: createdAt ? moment.utc(createdAt.replace(/\[.*\]$/, '')).tz(farm.timezone).format('YYYY-MM-DD') : null,
            });
        }
        return [...farms.values()].sort((a, b) => a.farmName.localeCompare(b.farmName));
    } finally {
        await session.close();
    }
};

// farmId -> date -> pondId -> { mode, kgByMode, pondName }, where mode is the pond's single
// mode for the day or 'mixed'.
const getPondFeedByDay = async (startDate, endDate, farmId) => {
    const { rows } = await pool.query(`
        SELECT farm_id AS "farmId", date::text AS date, pond_id AS "pondId",
               max(pond_name) AS "pondName", mode, SUM(dispensed_feed)::float8 AS kg
        FROM iot.feeder_readings_timewise_agg_sync
        WHERE date BETWEEN $1::date AND $2::date
          AND dispensed_feed > 0
          AND mode <> ALL($3)
          AND ($4::varchar IS NULL OR farm_id = $4)
        GROUP BY farm_id, date, pond_id, mode
    `, [startDate, endDate, IGNORED_MODES, farmId || null]);
    const byFarm = new Map();
    for (const r of rows) {
        if (!byFarm.has(r.farmId)) byFarm.set(r.farmId, new Map());
        const byDate = byFarm.get(r.farmId);
        if (!byDate.has(r.date)) byDate.set(r.date, new Map());
        const byPond = byDate.get(r.date);
        if (!byPond.has(r.pondId)) byPond.set(r.pondId, { pondName: r.pondName, kgByMode: {} });
        byPond.get(r.pondId).kgByMode[r.mode] = r.kg;
    }
    for (const byDate of byFarm.values()) {
        for (const byPond of byDate.values()) {
            for (const p of byPond.values()) {
                const modes = Object.keys(p.kgByMode);
                p.mode = modes.length > 1 ? 'mixed' : modes[0];
            }
        }
    }
    return byFarm;
};

// The ponds that count toward totalPonds on `date`: created on or before it, plus any pond that
// dispensed that day even if its createdAt is later (e.g. a pond node re-created in Neo4j) so
// noFeed never goes negative.
const existingPondIds = (farm, fed, date) => {
    const ids = new Set(farm.ponds.filter(p => !p.createdDate || p.createdDate <= date).map(p => p.pondId));
    for (const pondId of fed.keys()) ids.add(pondId);
    return ids;
};

const countDay = (farm, fed, date) => {
    const total = existingPondIds(farm, fed, date).size;
    const counts = Object.fromEntries(POND_FEED_MODES.map(m => [m, 0]));
    for (const [pondId, { mode }] of fed) {
        if (mode in counts) counts[mode]++;
        else logger.warn(`pond-feed-mode-daily: ${farm.farmName} ${date} pond ${pondId} has unknown mode '${mode}'`);
    }
    const fedCount = POND_FEED_MODES.reduce((s, m) => s + counts[m], 0);
    return { date, totalPonds: total, ...counts, fed: fedCount, noFeed: total - fedCount };
};

const summarize = (days) => {
    const n = days.length || 1;
    const avg = (k) => Math.round((days.reduce((s, r) => s + r[k], 0) / n) * 10) / 10;
    return {
        avgTotalPonds: avg('totalPonds'),
        ...Object.fromEntries(POND_FEED_MODES.map(m => [`avg${m[0].toUpperCase()}${m.slice(1)}`, avg(m)])),
        avgFed: avg('fed'),
        avgNoFeed: avg('noFeed'),
        daysWithNoFeed: days.filter(r => r.noFeed > 0).length,
    };
};

export const getPondFeedModeDaily = async (startDate, endDate, farmId) => {
    const [farms, feedByFarm] = await Promise.all([
        getFarmPonds(farmId),
        getPondFeedByDay(startDate, endDate, farmId),
    ]);
    return {
        startDate,
        endDate,
        modes: POND_FEED_MODES,
        farms: farms.map((farm) => {
            const byDate = feedByFarm.get(farm.farmId);
            const days = [];
            for (let d = moment(startDate); d.isSameOrBefore(endDate); d.add(1, 'day')) {
                const date = d.format('YYYY-MM-DD');
                days.push(countDay(farm, byDate?.get(date) || new Map(), date));
            }
            return {
                farmId: farm.farmId,
                farmName: farm.farmName,
                timezone: farm.timezone,
                pondCount: farm.ponds.length,
                summary: summarize(days),
                days,
            };
        }),
    };
};

// One day's pond lists per farm: fed ponds grouped by mode (with kg dispensed per underlying
// mode, so a mixed pond shows what it was mixed from) and the no-feed ponds.
export const getPondFeedModeDay = async (date, farmId) => {
    const [farms, feedByFarm] = await Promise.all([
        getFarmPonds(farmId),
        getPondFeedByDay(date, date, farmId),
    ]);
    const byName = (a, b) => (a.pondName || '').localeCompare(b.pondName || '', undefined, { numeric: true });
    return {
        date,
        modes: POND_FEED_MODES,
        farms: farms.map((farm) => {
            const fed = feedByFarm.get(farm.farmId)?.get(date) || new Map();
            const pondById = new Map(farm.ponds.map(p => [p.pondId, p]));
            const ponds = Object.fromEntries([...POND_FEED_MODES, 'noFeed'].map(m => [m, []]));

            for (const pondId of existingPondIds(farm, fed, date)) {
                const info = pondById.get(pondId);
                const feed = fed.get(pondId);
                const base = {
                    pondId,
                    pondName: info?.pondName || feed?.pondName || pondId,
                    sectorName: info?.sectorName || null,
                };
                if (!feed) {
                    ponds.noFeed.push(base);
                } else if (feed.mode in ponds) {
                    const kgByMode = Object.fromEntries(Object.entries(feed.kgByMode).map(([m, kg]) => [m, round2(kg)]));
                    const totalKg = round2(Object.values(feed.kgByMode).reduce((s, kg) => s + kg, 0));
                    ponds[feed.mode].push({ ...base, totalKg, kgByMode });
                }
            }
            for (const list of Object.values(ponds)) list.sort(byName);

            return {
                farmId: farm.farmId,
                farmName: farm.farmName,
                timezone: farm.timezone,
                counts: countDay(farm, fed, date),
                ponds,
            };
        }),
    };
};
