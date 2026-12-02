// getFeederIssuesSummaryData(date) — combined "Feeder Issues Summary" table
// data for a single date, across every active farm on every configured
// server. Consumed by workers/cron/feeder-issues-summary-whatsapp.js. The
// local server is fetched the
// same way as every REMOTE_STATS_SERVERS peer — an HTTP call to
// /api/stats/feeder-issues-source, just against localhost instead of a
// remote host — so there's a single fetch path (fetchRemoteActiveFarms) for
// all sources. Rows are merged by farm_name and shaped into the full
// table-row/column set the report needs, including each farm's Cat A
// device-wise cycle_fail_reason breakdown (catADeviceDetails, resolved with
// pond/location names by that same /feeder-issues-source call).
//
// This is the ONLY place fetching/merging/column-shaping logic for the
// report should live. workers/cron/feeder-issues-summary-whatsapp.js just
// calls getFeederIssuesSummaryData() and turns the result into HTML/PNG —
// it does not know about REMOTE_STATS_SERVERS or how rows get merged.
//
// Columns are wired up one at a time (see api/feeder-issues-source.js for
// the Farm Name / Total Feeders / Active Feeders / AFC Restart / FDC Restart /
// Spinner Issues / Auger Issues / FDC Communication queries that are
// currently live). Every other column below is a fixed placeholder (`null`)
// until its underlying query lands there too — the cron renders `null` as
// "–" and needs no changes when a new column is wired up.

import fetch from 'node-fetch';
import { formatInTimeZone } from 'date-fns-tz';
import { remoteStatsUrls, localStatsSource } from '../interfaces/db/stats-pools.js';
import { logger } from '../interfaces/logger.js';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const REMOTE_TIMEOUT_MS = 70000;
// Same convention as workers/cron/sensor.js / workers/iom-monitoring-alarms.js
// for self-calling this server's own API over HTTP.
const LOCAL_BASE_URL = `http://localhost:${process.env.PORT || 3000}`;

const todayUtc = () => new Date().toISOString().slice(0, 10);

// ────────────────────────────────────────────────────────────────────────────
// Column shape — every fault-family cell is an { n, m } pair (n = occurrence
// count, m = distinct device count), null until wired up.
// ────────────────────────────────────────────────────────────────────────────
const emptyCell = () => ({ n: null, m: null });

const emptyIssueColumns = () => ({
    catA: { n: null, m: null, pct: null },
    catASeverity: { superCritical: null, critical: null, offline: null },
    catADeviceDetails: [],
    catB: { n: null, pct: null },
    catBDeviceDetails: [],
    feedDispensed: null,
    feedEmptyCyclesFeed: null,
    feedExpected: null,
    feedErrorPct: null,
    emptyAlarm: { n: null, m: null, pct: null },
    emptyHopperDetails: [],
    offline: null,
    feedersFed: null,
    totalIssue: { count: null, devices: null },
    afc: { exception: emptyCell(), watchdog: emptyCell(), poweron: emptyCell() },
    fdcRestart: emptyCell(),
    spinner: { underCurrent: emptyCell(), underVoltage: emptyCell(), driveComm: emptyCell(), other: emptyCell() },
    auger: { feedStuck: emptyCell(), partialFeeding: emptyCell(), encoder: emptyCell() },
    fdcComm: emptyCell(),
});

// ────────────────────────────────────────────────────────────────────────────
// Remote fan-out — one server's { farms, cycleFailReasonCounts } (see
// api/feeder-issues-source.js). cycleFailReasonCounts is that server's
// fleet-wide (not per-farm) "Cycle Fail Reason Breakdown" pie-chart source.
// ────────────────────────────────────────────────────────────────────────────
const EMPTY_SOURCE_RESPONSE = { farms: [], cycleFailReasonCounts: {} };

const fetchRemoteActiveFarms = async (baseUrl, date) => {
    const url = `${baseUrl.replace(/\/+$/, '')}/api/stats/feeder-issues-source?date=${encodeURIComponent(date)}`;
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, REMOTE_TIMEOUT_MS);
    const startedAt = Date.now();
    try {
        const r = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
        const elapsedMs = Date.now() - startedAt;
        if (!r.ok) {
            logger.error(`Remote feeder-issues-source ${url} -> HTTP ${r.status} (${elapsedMs}ms)`);
            return EMPTY_SOURCE_RESPONSE;
        }
        const body = await r.json();
        logger.info(`Remote feeder-issues-source ${url} -> OK (${elapsedMs}ms)`);
        return {
            farms: Array.isArray(body?.farms) ? body.farms : [],
            cycleFailReasonCounts: body?.cycleFailReasonCounts || {},
        };
    } catch (err) {
        const elapsedMs = Date.now() - startedAt;
        if (timedOut) {
            logger.error(`Remote feeder-issues-source ${url} timed out after ${elapsedMs}ms (limit ${REMOTE_TIMEOUT_MS}ms)`);
        } else {
            logger.error(`Remote feeder-issues-source ${url} failed after ${elapsedMs}ms: ${err.message}`);
        }
        return EMPTY_SOURCE_RESPONSE;
    } finally {
        clearTimeout(timer);
    }
};

// Sums counts per cycle_fail_reason code across every server's own fleet-wide
// breakdown — same cross-server-sum reasoning as sumBucketCell, just keyed
// by code instead of farm.
const mergeCycleFailReasonCounts = (countsSets) => {
    const merged = {};
    for (const counts of countsSets) {
        for (const [code, { label, count, devices }] of Object.entries(counts)) {
            merged[code] = {
                label,
                count: (merged[code]?.count ?? 0) + count,
                devices: (merged[code]?.devices ?? 0) + devices,
            };
        }
    }
    return merged;
};

// A farm's Neo4j record is authoritative on exactly one server — dedupe by
// farm name, first occurrence wins (local first, then each remote in the
// order they're configured).
const mergeFarmRows = (rowSets) => {
    const byFarmName = new Map();
    for (const rows of rowSets) {
        for (const row of rows) {
            if (row.farmName && !byFarmName.has(row.farmName)) byFarmName.set(row.farmName, row);
        }
    }
    return Array.from(byFarmName.values());
};

// catA/catB/emptyAlarm arrive from the source as raw device counts (numbers,
// possibly 0) — the report shows them as "pct% (n)", so the percentage is
// computed here rather than carried as data (it isn't something a
// per-server query can know on its own, since a farm's total/active
// feeders is itself a merge of that same response). catA and catB are
// shown against that farm's ACTIVE feeders (an inactive feeder can't raise
// a fault, so counting it in the denominator would understate the rate);
// emptyAlarm stays against total feeders.
const pctOf = (n, denominator) => (denominator > 0 ? Math.round((n / denominator) * 100) : 0);

const round2 = (v) => Math.round(v * 100) / 100;
const round1 = (v) => Math.round(v * 10) / 10;

// Real per-farm data already shaped by the source endpoint (e.g. `afc` from
// iom.monitoring_alarms) overrides the matching placeholder from
// emptyIssueColumns() — everything else stays null until it's wired up too.
const shapeFarmRow = (row) => {
    const totalFeeders = row.totalFeeders || 0;
    const activeFeeders = row.activeFeeders || 0;
    return {
        farm_id: row.farmId,
        farm_name: row.farmName,
        // Which dashboard server this farm's Neo4j record lives on — see the
        // serverName comment in api/feeder-issues-source.js.
        server_name: row.serverName || null,
        total_feeders: totalFeeders,
        active_feeders: activeFeeders,
        timezone: row.timezone || 'America/Guayaquil',
        reset_time: row.resetTime || 0,
        ...emptyIssueColumns(),
        ...(row.afc ? { afc: row.afc } : {}),
        ...(row.fdcRestart ? { fdcRestart: row.fdcRestart } : {}),
        ...(row.spinner ? { spinner: row.spinner } : {}),
        ...(row.auger ? { auger: row.auger } : {}),
        ...(row.fdcComm ? { fdcComm: row.fdcComm } : {}),
        ...(row.totalIssue ? { totalIssue: row.totalIssue } : {}),
        // catA/catB/emptyAlarm can legitimately be 0 — check for presence, not truthiness.
        // catA/catB pct is against active feeders (see pctOf comment above).
        // catA's m is catACycles (sum of those devices' own daily peak
        // cycles_failed reading — see api/feeder-issues-source.js's cat_a
        // CTE), the same { n, m } bracketed-total shape as emptyAlarm below.
        ...(row.catA !== undefined ? { catA: { n: row.catA, m: row.catACycles ?? 0, pct: pctOf(row.catA, activeFeeders) } } : {}),
        // Raw per-severity distinct-device counts behind Cat A's total — not
        // shown as its own table column, just the fleet-wide "Cycle Failures
        // by Severity" chart's source (see sumCatASeverity/barData below).
        ...(row.catASeverity ? { catASeverity: row.catASeverity } : {}),
        // Per-device cycle_fail_reason breakdown behind Cat A (already
        // resolved with pond/location names by /feeder-issues-source) — not
        // a table column itself, just the source for the report's "Cat A
        // Devices" table (see getFeederIssuesSummaryData's catADevices below).
        ...(row.catADeviceDetails ? { catADeviceDetails: row.catADeviceDetails } : {}),
        ...(row.catB !== undefined ? { catB: { n: row.catB, pct: pctOf(row.catB, activeFeeders) } } : {}),
        // Per-device, per-category breakdown behind Cat B (see
        // api/feeder-issues-source.js's queryCatBDeviceDetails) — same
        // "not a table column, just a source" role as catADeviceDetails
        // above; feeds getFeederIssuesSummaryData's catBDevices below.
        ...(row.catBDeviceDetails ? { catBDeviceDetails: row.catBDeviceDetails } : {}),
        // emptyAlarm arrives as { n, m } (n = affected devices, m = sum of
        // each affected device's own daily peak empty_cycles reading — see
        // api/feeder-issues-source.js's device_fe_stats/empty_feeder_alarms).
        // pct is computed here, against total feeders (unlike catA/catB above).
        ...(row.emptyAlarm ? { emptyAlarm: { n: row.emptyAlarm.n, m: row.emptyAlarm.m, pct: pctOf(row.emptyAlarm.n, totalFeeders) } } : {}),
        // Per-device "Empty Hopper" detail behind the Empty Alarm count (see
        // api/feeder-issues-source.js's empty_hopper_detail) — not an
        // alarm/exception event itself, just that device's own peak
        // empty_cycles count; same role as catADeviceDetails/catBDeviceDetails.
        // Feeds getFeederIssuesSummaryData's emptyHoppers below.
        ...(row.emptyHopperDetails ? { emptyHopperDetails: row.emptyHopperDetails } : {}),
        ...(row.offline !== undefined ? { offline: row.offline } : {}),
        ...(row.feedersFed !== undefined ? { feedersFed: row.feedersFed } : {}),
        // feedDispensedKg/emptyCyclesFeedKg/feedExpectedKg (from
        // iot.feeder_readings, in kg) -> feedDispensed/feedExpected shown in
        // tonnes, feedEmptyCyclesFeed kept in kg (it's a small figure — feed
        // metered out on empty cycles, today_empty_cycles_feed — see
        // api/feeder-issues-source.js). feedErrorPct =
        // ((dispensed + empty-cycles feed) - expected)/expected*100, computed from
        // the raw kg sums (before tonnes rounding) for precision.
        ...(row.feedDispensedKg !== undefined && row.feedExpectedKg !== undefined ? {
            feedDispensed: round2(row.feedDispensedKg / 1000),
            feedEmptyCyclesFeed: round2(row.emptyCyclesFeedKg ?? 0),
            feedExpected: round2(row.feedExpectedKg / 1000),
            feedErrorPct: row.feedExpectedKg > 0
                ? round1(((row.feedDispensedKg + (row.emptyCyclesFeedKg ?? 0) - row.feedExpectedKg) / row.feedExpectedKg) * 100)
                : null,
        } : {}),
    };
};

// Bucket cells (n = occurrence count, m = distinct device count) sum plainly
// across farms — devices belong to exactly one farm, so summing per-farm
// distinct-device counts equals the true cross-farm distinct count.
const sumBucketCell = (farms, pick) => ({
    n: farms.reduce((acc, f) => acc + (pick(f)?.n ?? 0), 0),
    m: farms.reduce((acc, f) => acc + (pick(f)?.m ?? 0), 0),
});

// Same cross-farm-sum reasoning as sumBucketCell for the count, but pct
// can't be averaged from each farm's own pct (that would weight a 5-feeder
// farm the same as a 500-feeder farm) — it's recomputed from the summed n
// over the summed denominator instead. Denominator defaults to
// total_feeders (emptyAlarm); catA/catB pass active_feeders (see pctOf
// comment above shapeFarmRow).
const sumPctCell = (farms, pick, pickDenominator = f => f.total_feeders) => {
    const n = farms.reduce((acc, f) => acc + (pick(f)?.n ?? 0), 0);
    const denominator = farms.reduce((acc, f) => acc + pickDenominator(f), 0);
    return { n, pct: pctOf(n, denominator) };
};

// Same cross-farm-sum reasoning as sumBucketCell, just under the
// { count, devices } naming totalIssue uses instead of { n, m } — totalIssue
// is already the union-distinct device count *within* each farm (see
// api/feeder-issues-source.js's TOTAL_ISSUE_CONDITION), so summing per-farm
// devices still gives the true cross-farm distinct count.
const sumTotalIssue = (farms) => ({
    count: farms.reduce((acc, f) => acc + (f.totalIssue?.count ?? 0), 0),
    devices: farms.reduce((acc, f) => acc + (f.totalIssue?.devices ?? 0), 0),
});

// Same cross-farm-sum reasoning as sumPctCell — feedErrorPct can't be
// averaged from each farm's own error% (that would weight a tiny farm the
// same as a huge one); it's recomputed from the summed dispensed/expected
// feed instead (tonnes sum plainly, same as sumBucketCell's n/m).
const sumFeed = (farms) => {
    // feedDispensed/feedExpected are in tonnes; feedEmptyCyclesFeed stays in kg
    // (matches shapeFarmRow), so it's converted to tonnes only inside the
    // error-% formula.
    const feedDispensed = round2(farms.reduce((acc, f) => acc + (f.feedDispensed ?? 0), 0));
    const feedEmptyCyclesFeed = round2(farms.reduce((acc, f) => acc + (f.feedEmptyCyclesFeed ?? 0), 0));
    const feedExpected = round2(farms.reduce((acc, f) => acc + (f.feedExpected ?? 0), 0));
    return {
        feedDispensed,
        feedEmptyCyclesFeed,
        feedExpected,
        feedErrorPct: feedExpected > 0
            ? round1(((feedDispensed + feedEmptyCyclesFeed / 1000 - feedExpected) / feedExpected) * 100)
            : null,
    };
};

// Same cross-farm-sum reasoning as sumBucketCell — each severity tier is a
// distinct-device count *within* its farm (a device is classified by its own
// worst reading), so summing per-farm counts gives the true fleet-wide count.
const sumCatASeverity = (farms) => ({
    superCritical: farms.reduce((acc, f) => acc + (f.catASeverity?.superCritical ?? 0), 0),
    critical: farms.reduce((acc, f) => acc + (f.catASeverity?.critical ?? 0), 0),
    offline: farms.reduce((acc, f) => acc + (f.catASeverity?.offline ?? 0), 0),
});

const sumTotals = (farms) => ({
    total_feeders: farms.reduce((acc, f) => acc + f.total_feeders, 0),
    active_feeders: farms.reduce((acc, f) => acc + f.active_feeders, 0),
    ...emptyIssueColumns(),
    catA: sumPctCell(farms, f => f.catA, f => f.active_feeders),
    catASeverity: sumCatASeverity(farms),
    catB: sumPctCell(farms, f => f.catB, f => f.active_feeders),
    emptyAlarm: sumPctCell(farms, f => f.emptyAlarm),
    offline: farms.reduce((acc, f) => acc + (f.offline ?? 0), 0),
    feedersFed: farms.reduce((acc, f) => acc + (f.feedersFed ?? 0), 0),
    ...sumFeed(farms),
    afc: {
        exception: sumBucketCell(farms, f => f.afc.exception),
        watchdog: sumBucketCell(farms, f => f.afc.watchdog),
        poweron: sumBucketCell(farms, f => f.afc.poweron),
    },
    fdcRestart: sumBucketCell(farms, f => f.fdcRestart),
    spinner: {
        underCurrent: sumBucketCell(farms, f => f.spinner.underCurrent),
        underVoltage: sumBucketCell(farms, f => f.spinner.underVoltage),
        driveComm: sumBucketCell(farms, f => f.spinner.driveComm),
        other: sumBucketCell(farms, f => f.spinner.other),
    },
    auger: {
        feedStuck: sumBucketCell(farms, f => f.auger.feedStuck),
        partialFeeding: sumBucketCell(farms, f => f.auger.partialFeeding),
        encoder: sumBucketCell(farms, f => f.auger.encoder),
    },
    fdcComm: sumBucketCell(farms, f => f.fdcComm),
    totalIssue: sumTotalIssue(farms),
});

/**
 * Fetch + merge the "Feeder Issues Summary" table data for one date, across
 * every active farm on every configured server.
 * @param {string} dateString  target date (YYYY-MM-DD); defaults to today (UTC)
 */
export const getFeederIssuesSummaryData = async (dateString) => {
    const date = ISO_DATE.test(dateString || '') ? dateString : todayUtc();
    const reportDate = formatInTimeZone(new Date(`${date}T12:00:00`), 'America/Guayaquil', 'dd-MM-yyyy');

    const [localSource, ...remoteSources] = await Promise.all([
        fetchRemoteActiveFarms(LOCAL_BASE_URL, date),
        ...remoteStatsUrls.map(url => fetchRemoteActiveFarms(url, date)),
    ]);
    const sources = [localSource, ...remoteSources];

    const mergedRows = mergeFarmRows(sources.map(s => s.farms))
        .sort((a, b) => a.farmName.localeCompare(b.farmName));

    const farms = mergedRows.map(shapeFarmRow);
    const totals = sumTotals(farms);

    const cycleFailReasonCounts = mergeCycleFailReasonCounts(sources.map(s => s.cycleFailReasonCounts));

    // Fleet-wide, flat Cat A device list (one row per device, farm_name
    // attached) — the report's "Cat A Devices" table source. Sorted by farm
    // then pond first (not totalCount) so the report can group same-farm/
    // same-pond rows together (see renderCatADeviceRows' rowspan merging in
    // the WhatsApp report); totalCount descending only breaks ties within a
    // pond, surfacing the worst-affected device first.
    const catADevices = farms
        .flatMap(f => (f.catADeviceDetails || []).map(d => ({ ...d, farm_id: f.farm_id, farm_name: f.farm_name })))
        .sort((a, b) =>
            a.farm_name.localeCompare(b.farm_name)
            || (a.pondName ?? '').localeCompare(b.pondName ?? '')
            || b.totalCount - a.totalCount
        );

    // Fleet-wide, flat Cat B device list (one row per device, farm_name
    // attached, each with its own categories[] breakdown) — this is what
    // workers/cron/feeder-issues-summary-whatsapp.js's persistDaily saves
    // into iot.device_cat_b_reason_daily, mirroring catADevices above.
    const catBDevices = farms
        .flatMap(f => (f.catBDeviceDetails || []).map(d => ({ ...d, farm_id: f.farm_id, farm_name: f.farm_name })))
        .sort((a, b) =>
            a.farm_name.localeCompare(b.farm_name)
            || (a.pondName ?? '').localeCompare(b.pondName ?? '')
        );

    // Fleet-wide, flat Empty Hopper device list (one row per device,
    // farm_name attached) — NOT an alarm/exception event, just each
    // device's own peak empty_cycles count. This is what persistDaily saves
    // into iot.device_empty_hopper_daily, same "durable snapshot" role as
    // catADevices/catBDevices above.
    const emptyHoppers = farms
        .flatMap(f => (f.emptyHopperDetails || []).map(d => ({ ...d, farm_id: f.farm_id, farm_name: f.farm_name })))
        .sort((a, b) =>
            a.farm_name.localeCompare(b.farm_name)
            || (a.pondName ?? '').localeCompare(b.pondName ?? '')
        );

    return {
        date,
        reportDate,
        source: localStatsSource.label,
        farms,
        totals,
        // "Category A Devices by Severity" chart — fleet-wide distinct-feeder
        // counts per Category A severity tier, including Offline (see
        // api/feeder-issues-source.js's getFeederIssuesSource — Offline is
        // folded into catASeverity there, alongside the cycles_failed-based
        // Super Critical / Critical tiers from queryFeederReadingsMetrics).
        barData: [
            { label: 'Super Critical', count: totals.catASeverity.superCritical },
            { label: 'Critical', count: totals.catASeverity.critical },
            { label: 'Offline', count: totals.catASeverity.offline },
        ],
        // "Cycle Fail Reason Breakdown" chart — fleet-wide packet counts per
        // cycle_fail_reason code, merged across servers (see
        // api/feeder-issues-source.js's queryFeederReadingsMetrics).
        pieData: Object.values(cycleFailReasonCounts).sort((a, b) => b.count - a.count),
        // "Cat A Devices" table — fleet-wide, flat per-device list (see above).
        catADevices,
        // Cat B's equivalent device list — not rendered in the report today,
        // just persisted (see catBDevices comment above).
        catBDevices,
        // Empty Hopper's equivalent device list — same "not rendered, just
        // persisted" role (see emptyHoppers comment above).
        emptyHoppers,
    };
};
