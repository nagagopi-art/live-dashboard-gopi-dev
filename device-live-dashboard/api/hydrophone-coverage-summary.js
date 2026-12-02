// getHydrophoneCoverageData(date) — combined "Hydrophone Coverage by Pond"
// data for a single date, across every active farm on every configured server.
// Consumed by workers/cron/hydrophone-coverage-whatsapp.js.
//
// Same fan-out shape as api/feeder-issues-summary.js: the local server is
// fetched the same way as every REMOTE_STATS_SERVERS peer — an HTTP call to
// /api/stats/hydrophone-coverage-source, just against localhost — so there's a
// single fetch path for all sources. Rows are merged by farm_name (a farm is
// authoritative on exactly one server) and shaped into the two report sections:
//   - ABW >= 6 g  (the section the "not on hydrophone" flag applies to)
//   - ABW <  6 g
//
// This is the ONLY place fetching/merging/shaping logic for the report should
// live. workers/cron/hydrophone-coverage-whatsapp.js just calls
// getHydrophoneCoverageData() and turns the result into HTML/PNG.

import fetch from 'node-fetch';
import { formatInTimeZone } from 'date-fns-tz';
import { remoteStatsUrls, localStatsSource } from '../interfaces/db/stats-pools.js';
import { logger } from '../interfaces/logger.js';
import { computeHydrophoneCoverageSource } from './hydrophone-coverage-source.js';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const REMOTE_TIMEOUT_MS = 70000;
const DEFAULT_MIN_DOC = 15;
const ABW_SPLIT_G = 6;

const todayUtc = () => new Date().toISOString().slice(0, 10);

const EMPTY_SOURCE_RESPONSE = { farms: [] };

const fetchRemoteCoverage = async (baseUrl, date, minDoc) => {
    const url = `${baseUrl.replace(/\/+$/, '')}/api/stats/hydrophone-coverage-source?date=${encodeURIComponent(date)}&minDoc=${encodeURIComponent(minDoc)}`;
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, REMOTE_TIMEOUT_MS);
    const startedAt = Date.now();
    try {
        const r = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
        const elapsedMs = Date.now() - startedAt;
        if (!r.ok) {
            logger.error(`Remote hydrophone-coverage-source ${url} -> HTTP ${r.status} (${elapsedMs}ms)`);
            return EMPTY_SOURCE_RESPONSE;
        }
        const body = await r.json();
        logger.info(`Remote hydrophone-coverage-source ${url} -> OK (${elapsedMs}ms)`);
        return { farms: Array.isArray(body?.farms) ? body.farms : [] };
    } catch (err) {
        const elapsedMs = Date.now() - startedAt;
        if (timedOut) {
            logger.error(`Remote hydrophone-coverage-source ${url} timed out after ${elapsedMs}ms (limit ${REMOTE_TIMEOUT_MS}ms)`);
        } else {
            logger.error(`Remote hydrophone-coverage-source ${url} failed after ${elapsedMs}ms: ${err.message}`);
        }
        return EMPTY_SOURCE_RESPONSE;
    } finally {
        clearTimeout(timer);
    }
};

// Merge farm rows by farm name (first occurrence wins — local first, then each
// remote in configured order), unioning each farm's ponds by pondId.
const mergeFarmRows = (rowSets) => {
    const byName = new Map();
    for (const rows of rowSets) {
        for (const row of rows || []) {
            if (!row?.farmName) continue;
            if (!byName.has(row.farmName)) {
                byName.set(row.farmName, {
                    farmId: row.farmId,
                    farmName: row.farmName,
                    serverName: row.serverName || null,
                    _pondsById: new Map(),
                });
            }
            const farm = byName.get(row.farmName);
            for (const p of row.ponds || []) {
                if (p?.pondId && !farm._pondsById.has(p.pondId)) farm._pondsById.set(p.pondId, p);
            }
        }
    }
    return Array.from(byName.values()).map(f => ({
        farmId: f.farmId,
        farmName: f.farmName,
        serverName: f.serverName,
        ponds: Array.from(f._pondsById.values()),
    }));
};

// Build one report section (a list of farm blocks) from the merged farms,
// keeping only ponds that pass `pondFilter`.
const buildSection = (farms, pondFilter) => {
    const farmBlocks = [];
    const totals = { farms: 0, ponds: 0, onHydrophone: 0, notOnHydrophone: 0 };

    for (const farm of farms) {
        const ponds = farm.ponds.filter(pondFilter);
        if (!ponds.length) continue;

        const onHydrophone = ponds
            .filter(p => p.onHydrophone)
            .map(p => ({ pondName: p.pondName, doc: p.doc, abw: p.abw }));
        const notOnHydrophone = ponds
            .filter(p => !p.onHydrophone)
            .map(p => ({ pondName: p.pondName, doc: p.doc, abw: p.abw }))
            .sort((a, b) => b.doc - a.doc);

        farmBlocks.push({
            farmId: farm.farmId,
            farmName: farm.farmName,
            total: ponds.length,
            onHydrophone,
            notOnHydrophone,
        });

        totals.farms += 1;
        totals.ponds += ponds.length;
        totals.onHydrophone += onHydrophone.length;
        totals.notOnHydrophone += notOnHydrophone.length;
    }

    farmBlocks.sort((a, b) => b.total - a.total || a.farmName.localeCompare(b.farmName));
    return { farmBlocks, totals };
};

/**
 * Fetch + merge the "Hydrophone Coverage by Pond" data for one date, across
 * every active farm on every configured server.
 * @param {string} dateString  target date (YYYY-MM-DD); defaults to today (UTC)
 * @param {{ minDoc?: number }} [opts]
 */
export const getHydrophoneCoverageData = async (dateString, { minDoc = DEFAULT_MIN_DOC } = {}) => {
    const date = ISO_DATE.test(dateString || '') ? dateString : todayUtc();
    const reportDate = formatInTimeZone(new Date(`${date}T12:00:00`), 'America/Guayaquil', 'dd-MM-yyyy');

    // Local slice is computed in-process (no self-HTTP), so this works even when
    // this server's own HTTP endpoint isn't up — e.g. the on-demand script in
    // scripts/reports/hydrophone-coverage-report.js. Only the peers go over HTTP.
    const localSlice = computeHydrophoneCoverageSource(date, minDoc)
        .catch(err => { logger.error(`Local hydrophone-coverage slice failed: ${err.message}`); return { farms: [] }; });

    const [localSource, ...remoteSources] = await Promise.all([
        localSlice,
        ...remoteStatsUrls.map(url => fetchRemoteCoverage(url, date, minDoc)),
    ]);
    const sources = [localSource, ...remoteSources];

    const farms = mergeFarmRows(sources.map(s => s.farms))
        .sort((a, b) => a.farmName.localeCompare(b.farmName));

    const sectionBig = buildSection(farms, p => p.abw >= ABW_SPLIT_G);
    const sectionSmall = buildSection(farms, p => p.abw < ABW_SPLIT_G);

    // The headline red KPI: ABW >= 6 g ponds (DOC > minDoc already enforced
    // upstream) that are NOT feeding in hydrophone mode.
    const flaggedCount = sectionBig.totals.notOnHydrophone;

    const totals = {
        pondsTracked: sectionBig.totals.ponds + sectionSmall.totals.ponds,
        big: sectionBig.totals,
        small: sectionSmall.totals,
    };

    return {
        date,
        reportDate,
        minDoc,
        abwSplit: ABW_SPLIT_G,
        source: localStatsSource.label,
        sectionBig,
        sectionSmall,
        flaggedCount,
        totals,
    };
};
