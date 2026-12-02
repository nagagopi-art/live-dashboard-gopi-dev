import { Router } from 'express';
import { logger } from '../../interfaces/logger.js';
import { getAerationStatsByPondIdsFromDB, getHourlyAerationStatsByPondIdsFromDB, getHourlyAerationStatsByAeratorForPondFromDB, getAerationUptimeHrsByPondIdsFromDB, getPondDaySheetTotalsFromDB } from '../../interfaces/db/live_aeration/stats.js';
import { getPondHeaderContextFromDB, getPondMetaContextFromDB } from '../../interfaces/db/live_aeration/metrics.js';
import { getAeratorSessionsBucketByPondFromDB, getAeratorHourSegmentsByPondFromDB } from '../../interfaces/db/live_aeration/sessions-bucket.js';
import { getAllPondsInFarmFromDB, getPondsInSectorFromDB, getSectorPondMapFromDB, getPondNamesByIdsFromDB } from '../../interfaces/db/do.js';
import { getAeratorsByPondIdFromDB } from '../../interfaces/db/starter.js';

export const aerationStatsApiRouter = Router();

// Resolves the {pondId: pondName} set an endpoint should report on, from the most
// specific scope given. Exactly one of pondId / sectorId / farmId is needed:
//   pondId  -> just those ponds (comma-separated accepted); no farmId required, since
//              the ids already identify them. Narrowed further by sectorId/farmId when
//              those are also supplied, so a caller can't reach outside a stated scope.
//   sectorId -> every pond in the sector
//   farmId   -> every pond in the farm
// Returns {} when the scope resolves to nothing, which the handlers surface as an
// empty 200 (house convention -- never a 404).
const resolvePondMap = async ({ farmId, sectorId, pondId }) => {
    let pondMap = {};

    if (sectorId) {
        const records = await getPondsInSectorFromDB(sectorId);
        pondMap = records[0]?.get('ponds') || {};
    } else if (farmId) {
        const records = await getAllPondsInFarmFromDB(farmId);
        pondMap = records[0]?.get('ponds') || {};
    }

    if (pondId) {
        const wanted = [...new Set(String(pondId).split(',').map(s => s.trim()).filter(Boolean))];
        if (wanted.length === 0) return pondMap;

        if (Object.keys(pondMap).length > 0) {
            // A farm/sector scope was given -- intersect, so an id from elsewhere is dropped.
            const allowed = new Set(wanted);
            return Object.fromEntries(Object.entries(pondMap).filter(([id]) => allowed.has(id)));
        }
        // pondId alone: look the names up directly.
        const records = await getPondNamesByIdsFromDB(wanted);
        return records[0]?.get('ponds') || {};
    }

    return pondMap;
};

// REPORTS tab -> the 3 KPI tiles above the trend chart. Fields map 1:1 onto what the
// tiles render -- nothing extra:
//   AVG UPTIME          -> avgUptimePct
//   PONDS BELOW TARGET  -> pondsBelowTarget, pondsTotal, weakestPond{pondName,pct}, targetPct
//   AERATOR-HOURS LOST  -> aeratorHoursLost
//
// avgUptimePct uses the SAME formula as /stats/hourlyByAerator, so the day sheet's hour
// panel and this tile never disagree:
//
//     SUM(uptime seconds) / reportingAerators / (86400 * days) * 100
//
// i.e. "the average REPORTING aerator ran X% of the window". Aerator-equal, not
// HP-weighted -- a 2 HP and a 3 HP unit count the same.
//
// KNOWN LIMITATION, inherited deliberately from hourlyByAerator: the divisor is
// aerators that HAVE aggregation rows, not aerators installed. A farm where most
// devices are silent therefore reports the average of the few that reported, not of
// the fleet. On COE (86 installed, 6 reporting) this reads 46.95% where dividing by
// installed would read 3.28%. Cross-check reportingAerators against the installed
// count before trusting a high number.
//
// Deliberately absent: energy/kVAh/cost and fault counts. No kVAh or tariff exists in
// the schema, and nothing records WHY an aerator switched, so those two tiles are
// dropped rather than faked.
const buildStatsSummary = (grouped, targetPct) => {
    const dates = Object.keys(grouped);
    const rows = dates.flatMap(d => grouped[d]);
    if (rows.length === 0) return null;

    const days = dates.length;
    const uptimeSeconds = rows.reduce((sum, r) => sum + r.uptimeSeconds, 0);
    // Max aerators seen reporting on any single day -- not a sum across days, which
    // would multiply by the day count.
    const reportingAerators = Math.max(
        0,
        ...dates.map(d => grouped[d].reduce((sum, r) => sum + r.aeratorsReporting, 0))
    );

    const possibleSeconds = reportingAerators * 86400 * days;
    const lostSeconds = Math.max(0, possibleSeconds - uptimeSeconds);

    // Per-pond averages drive "ponds below target" and the weakest-pond callout.
    const byPond = new Map();
    for (const r of rows) {
        if (!byPond.has(r.pondId)) byPond.set(r.pondId, { pondName: r.pondName, total: 0, n: 0 });
        const p = byPond.get(r.pondId);
        p.total += r.uptime;
        p.n++;
    }
    const ponds = [...byPond.values()]
        .map(p => ({ pondName: p.pondName, pct: Math.round(p.total / p.n * 100) / 100 }))
        .sort((a, b) => a.pct - b.pct);

    return {
        days,
        avgUptimePct: possibleSeconds > 0
            ? Math.min(100, Math.round(uptimeSeconds / possibleSeconds * 10000) / 100)
            : 0,
        pondsTotal: ponds.length,
        pondsBelowTarget: ponds.filter(p => p.pct < targetPct).length,
        weakestPond: ponds[0] || null,
        targetPct,
        // Aerator-hours, matching the tile's "aer-h" label: seconds the reporting
        // fleet could have run minus what it did, converted to hours.
        aeratorHoursLost: Math.round(lostSeconds / 3600 * 100) / 100,
    };
};

// Scope: pondId, sectorId or farmId -- any one of them. Only the dates are mandatory.
//
// Response: { summary: {...}, "<date>": [ponds], ... }
//   `summary` carries the REPORTS KPI-tile numbers and is ALWAYS returned.
//   ?summary=false           -> omit it, returning only the raw {date: [ponds]} grid
//   ?targetPct=85            -> threshold for pondsBelowTarget (default 85)
const getAerationStats = async (req, res) => {
    try {
        const { farmId, sectorId, pondId, startDate, endDate, summary, targetPct } = req.query;
        const tz = req.headers.tz || 'UTC';

        if (!startDate || !endDate) {
            return res.status(400).json({ error: 'Missing required params: startDate, endDate' });
        }
        if (!farmId && !sectorId && !pondId) {
            return res.status(400).json({ error: 'Provide one of: farmId, sectorId or pondId' });
        }

        const pondMap = await resolvePondMap({ farmId, sectorId, pondId });
        const pondIds = Object.keys(pondMap);
        if (pondIds.length === 0) {
            return res.status(200).json({});
        }

        // `summary` is ON by default. Opt out with ?summary=false (or 0/no) when a
        // caller only wants the raw {date: [ponds]} grid.
        const falsy = v => ['false', '0', 'no'].includes(String(v).toLowerCase());
        const wantSummary = !(summary !== undefined && falsy(summary));
        const target = Number(targetPct) > 0 ? Number(targetPct) : 85;


        const result = await getAerationStatsByPondIdsFromDB(pondIds, startDate, endDate, tz);

        // uptimeSeconds / aeratorsReporting feed buildStatsSummary only; they are
        // stripped from the per-pond rows before responding so the pre-existing
        // {pondId, pondName, uptime, hp, maxDO, minDO} shape is unchanged.
        const shape = rows => {
            const out = {};
            for (const row of rows) {
                if (!out[row.date]) out[row.date] = [];
                out[row.date].push({
                    pondId: row.pondId,
                    pondName: pondMap[row.pondId] || row.pondId,
                    uptime: parseFloat(row.uptime) || 0,   // % of day (avg across aerators)
                    hp: parseFloat(row.hp) || 0,           // HP-HOURS despite the name (pre-existing)
                    maxDO: row.maxDO !== null ? parseFloat(row.maxDO) : null,
                    minDO: row.minDO !== null ? parseFloat(row.minDO) : null,
                    uptimeSeconds: parseFloat(row.uptimeSeconds) || 0,
                    aeratorsReporting: row.aeratorsReporting ?? 0,
                });
            }
            return out;
        };
        const stripInternals = g => {
            for (const d of Object.keys(g)) {
                for (const r of g[d]) { delete r.uptimeSeconds; delete r.aeratorsReporting; }
            }
            return g;
        };

        const grouped = shape(result.rows);

        if (!wantSummary) {
            return res.status(200).json(stripInternals(grouped));
        }

        const summaryBlock = buildStatsSummary(grouped, target);

        res.status(200).json(Object.assign({ summary: summaryBlock }, stripInternals(grouped)));
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};


// Scope: pondId, sectorId or farmId -- any one of them, most specific wins (see
// resolvePondMap). pondId works on its own, which is what the day sheet uses.
// Multiple pondIds may be passed comma-separated. Only `date` is mandatory.
const getHourlyAerationStats = async (req, res) => {
    try {
        const { farmId, sectorId, pondId, date } = req.query;
        const tz = req.headers.tz || 'UTC';

        if (!date) {
            return res.status(400).json({ error: 'Missing required param: date' });
        }
        if (!farmId && !sectorId && !pondId) {
            return res.status(400).json({ error: 'Provide one of: farmId, sectorId or pondId' });
        }

        const pondMap = await resolvePondMap({ farmId, sectorId, pondId });
        const pondIds = Object.keys(pondMap);
        if (pondIds.length === 0) {
            return res.status(200).json({});
        }

        const result = await getHourlyAerationStatsByPondIdsFromDB(pondIds, date, tz);

        // Group rows by hr (0–23)
        const grouped = {};
        for (const row of result.rows) {
            const hr = row.hr;
            if (!grouped[hr]) grouped[hr] = [];
            grouped[hr].push({
                pondId: row.pondId,
                pondName: pondMap[row.pondId] || row.pondId,
                uptime: parseFloat(row.uptime) || 0,   // % of hour (avg across aerators)
                hp: parseFloat(row.hp) || 0,
                aeratorsOn: parseFloat(row.aeratorsOn) || 0,   // avg concurrent aerators running in the hour
                aeratorsTotal: row.aeratorsTotal ?? 0,
                maxDO: row.maxDO !== null ? parseFloat(row.maxDO) : null,
                minDO: row.minDO !== null ? parseFloat(row.minDO) : null,
            });
        }

        res.status(200).json(grouped);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

const getHourlyAerationStatsByAerator = async (req, res) => {
    try {
        const { pondId, date, hour } = req.query;

        if (!pondId || !date || hour === undefined) {
            return res.status(400).json({ error: 'Missing required params: pondId, date, hour' });
        }

        const hr = parseInt(hour, 10);
        if (Number.isNaN(hr) || hr < 0 || hr > 23) {
            return res.status(400).json({ error: 'Invalid hour: must be an integer between 0 and 23' });
        }
        const [{ pondName, aerators }, result, hourSegments] = await Promise.all([
            getAeratorsByPondIdFromDB(pondId),
            getHourlyAerationStatsByAeratorForPondFromDB(pondId, date, hr),
            getAeratorHourSegmentsByPondFromDB(pondId, date, hr),
        ]);
        const statsByLocation = {};
        for (const row of result.rows) {
            statsByLocation[row.locationId] = row;
        }

        // Runs clipped to this hour, so the timeline can position a bar inside
        // the hour rather than only knowing a total. offsetSeconds is measured
        // from the top of the hour: left = offset/3600, width = duration/3600.
        const segmentsByLocation = new Map();
        for (const row of hourSegments) {
            if (!segmentsByLocation.has(row.locationId)) segmentsByLocation.set(row.locationId, []);
            segmentsByLocation.get(row.locationId).push({
                startsAt: row.startsAt,
                endsAt: row.isOngoing ? null : row.endsAt,
                offsetSeconds: row.offsetSeconds,
                durationSeconds: row.durationSeconds,
                // The run continues outside this hour -- draw a flush edge
                // rather than a rounded cap.
                isClippedStart: row.isClippedStart === true,
                isClippedEnd: row.isClippedEnd === true,
                isOngoing: row.isOngoing === true,
            });
        }

        const data = aerators
            .filter(a => statsByLocation[a.locationId])
            .map(a => {
                const stat = statsByLocation[a.locationId];
                return {
                    locationId: a.locationId,
                    locationName: a.name,
                    hp: parseFloat(stat.hp) || 0,
                    uptime: parseFloat(stat.uptime_pct) || 0,
                    uptimeSeconds: parseFloat(stat.uptime_seconds) || 0,
                    // Sums to slightly MORE than uptimeSeconds: segments track the
                    // switch, the aggregation excludes faulted time and drops
                    // inter-packet gaps. Use uptimeSeconds for the "N min on"
                    // label and segments for the bar geometry.
                    segments: segmentsByLocation.get(a.locationId) || [],
                };
            });

        const pondUptime = data.length
            ? Math.min(
                Math.round((data.reduce((sum, a) => sum + a.uptimeSeconds, 0) / data.length / 3600 * 100) * 100) / 100,
                100
              )
            : 0;
        const pondHp = Math.round(data.reduce((sum, a) => sum + a.hp, 0) * 100) / 100;

        res.status(200).json({ pondId, pondName, date, hour: hr, uptime: pondUptime, hp: pondHp, aerators: data });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

// DAY SHEET tab (the pond drawer) -> "Whole day / actual running duration per aerator":
// actual ON runs per aerator across one local day.
//
// Reads the pre-computed iot.aerator_sessions_bucket (built every 15 min by
// computeAeratorSessionsBucketJob) rather than deriving runs from raw packets per
// request: an indexed (pond_id, date) lookup instead of window functions over the
// iot.aerator hypertable, and one shared definition of a session.
//
// A session is one ON -> first-OFF cycle. Boundaries land on device sample
// timestamps, so they are precise to the reporting interval rather than to the
// second.
//
// Faults are not surfaced here: the session rule tracks the switch only, so a
// faulted aerator counts as running. iot.aerator_sessions_bucket.fault_seconds is
// still populated by the cron, so faulted time can be exposed later without a
// migration -- note iot.aerator_hourly_aggregations EXCLUDES faulted time, so the
// two will not match until that is reconciled.
//
// `date` is the farm-local day the cron bucketed by; the tz header is not used
// here (the rows are already local-day scoped).
const getDaySheetSegments = async (req, res) => {
    try {
        const { pondId, date } = req.query;

        if (!pondId || !date) {
            return res.status(400).json({ error: 'Missing required params: pondId, date' });
        }

        const [{ pondName, aerators }, sessions] = await Promise.all([
            getAeratorsByPondIdFromDB(pondId),
            getAeratorSessionsBucketByPondFromDB(pondId, date),
        ]);

        const segmentsByLocation = new Map();
        for (const row of sessions) {
            if (!segmentsByLocation.has(row.locationId)) segmentsByLocation.set(row.locationId, []);
            segmentsByLocation.get(row.locationId).push({
                startsAt: row.startedAt,
                endsAt: row.endedAt,
                durationSeconds: parseFloat(row.durationSeconds) || 0,
                // Still running at the time the bucket was last computed, so the
                // timeline should draw this bar open-ended rather than to endsAt.
                isOngoing: row.isOngoing === true,
                // One part of a session that crossed local midnight.
                isSplit: row.isSplit === true,
            });
        }

        // Driven by the Neo4j aerator list, not the sessions, so an aerator that
        // never ran today still gets an (empty) bar row in the timeline.
        const data = aerators
            .sort((a, b) => (a.sequenceNumber || 0) - (b.sequenceNumber || 0))
            .map(a => {
                const segments = segmentsByLocation.get(a.locationId) || [];
                return {
                    locationId: a.locationId,
                    locationName: a.name,
                    hp: parseFloat(a.hp) || 0,
                    starts: segments.length,
                    runSeconds: Math.round(segments.reduce((sum, s) => sum + s.durationSeconds, 0)),
                    segments,
                };
            });

        res.status(200).json({ pondId, pondName, date, aerators: data });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};


// DAY SHEET (the pond drawer) -> the whole header strip above the hour grid:
// the "Sector C > C3" breadcrumb, the "0.92 ac - DOC 43 - ABW 14 g - 0.7 t
// biomass - 3 aerators" meta line, and three of the five stat tiles
// (AVG RUN TIME, HP-HOURS, DO NOW).
//
// The pond chip row is NOT included: the drawer is always opened from a screen
// that already holds the pond list, so shipping every sibling pond here would
// repeat that payload on each hour click.
//
// FAULT TIME and POWER are absent here. Faults are not surfaced by any aeration
// endpoint for now -- iot.aerator_sessions_bucket.fault_seconds is populated by the
// cron, so the tile can be filled later without a migration. POWER is arithmetic on
// hpHours and a tariff the client already owns; returning it here would bake a
// tariff into the API.
//
// aeratorsTotal comes from the Neo4j aerator list (what is installed), not from
// the aggregation rows (what reported), so a silent aerator still counts.
const getDaySheetHeader = async (req, res) => {
    try {
        const { pondId, date } = req.query;
        const tz = req.headers.tz || 'UTC';

        if (!pondId || !date) {
            return res.status(400).json({ error: 'Missing required params: pondId, date' });
        }

        const [context, meta, aeratorList, totals] = await Promise.all([
            getPondHeaderContextFromDB(pondId),
            getPondMetaContextFromDB(pondId),
            getAeratorsByPondIdFromDB(pondId),
            getPondDaySheetTotalsFromDB(pondId, date, tz),
        ]);

        // Unknown pond -> empty 200, matching the other endpoints (never a 404).
        if (!context) {
            return res.status(200).json({});
        }

        // doc/abw/biomass stay null rather than 0 when there is no crop (or no
        // netting for biomass), so the drawer renders "-" instead of a
        // real-looking zero. acres is a pond property and survives harvest.
        res.status(200).json({
            pondId,
            pondName: context.pondName || meta?.pondName || pondId,
            date,
            farmId: context.farmId,
            farmName: context.farmName,
            sectorId: context.sectorId,
            sectorName: context.sectorName,

            acres:   meta?.acres ?? null,
            doc:     meta?.doc ?? null,
            abw:     meta?.abw ?? null,
            biomass: meta?.biomass ?? null,
            aeratorsTotal: aeratorList.aerators.length,

            avgRunHours: parseFloat(totals.avgRunHours) || 0,
            hpHours:     parseFloat(totals.hpHours) || 0,
            doNow:       totals.doNow !== null && totals.doNow !== undefined ? parseFloat(totals.doNow) : null,
            doAt:        totals.doAt ?? null,
        });
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

const getAerationStatsBySector = async (req, res) => {
    try {
        const { farmId, date } = req.query;

        if (!farmId || !date) {
            return res.status(400).json({ error: 'Missing required params: farmId, date' });
        }

        const sectorMap = await getSectorPondMapFromDB(farmId);
        if (!sectorMap || Object.keys(sectorMap).length === 0) {
            return res.status(200).json([]);
        }

        // Collect all pondIds across all sectors
        const allPondIds = [];
        for (const sector of Object.values(sectorMap)) {
            allPondIds.push(...Object.keys(sector.ponds));
        }

        if (allPondIds.length === 0) {
            return res.status(200).json([]);
        }

        const result = await getAerationUptimeHrsByPondIdsFromDB(allPondIds, date);

        // Build pond-level stat lookup
        const statByPond = {};
        for (const row of result.rows) {
            statByPond[row.pondId] = { uptimeHrs: parseFloat(row.uptimeHrs) || 0, hp: parseFloat(row.hp) || 0 };
        }

        // Build sector-level response
        const response = Object.entries(sectorMap).map(([sectorId, sector]) => {
            const ponds = Object.entries(sector.ponds).map(([pondId, pondName]) => {
                const stat = statByPond[pondId] || { uptimeHrs: 0, hp: 0 };
                return { pondId, pondName, uptimeHrs: stat.uptimeHrs, hp: stat.hp };
            });
            const uptimeHrs = Math.round(ponds.reduce((sum, p) => sum + p.uptimeHrs, 0) * 100) / 100;
            const hp = Math.round(ponds.reduce((sum, p) => sum + p.hp, 0) * 100) / 100;
            return { sectorId, sectorName: sector.name, uptimeHrs, hp, ponds };
        });

        res.status(200).json(response);
    } catch (error) {
        logger.error(error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

aerationStatsApiRouter.get('/', getAerationStats);
aerationStatsApiRouter.get('/hourly', getHourlyAerationStats);
aerationStatsApiRouter.get('/hourlyByAerator', getHourlyAerationStatsByAerator);
aerationStatsApiRouter.get('/daySheetSegments', getDaySheetSegments);
aerationStatsApiRouter.get('/daySheetHeader', getDaySheetHeader);
aerationStatsApiRouter.get('/bySector', getAerationStatsBySector);
