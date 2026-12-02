// Per-pond performance for one server — backs GET /api/stats/pond-performance and
// GET /api/stats/pond-performance-detail (api/pond-performance.js) and the
// static/pond-performance.html page.
//
// Scope:
//   Active farm = Farm.status 'ACTIVE' and not in EXCLUDED_STAT_FARM_IDS, filtered in the Cypher query.
//   Every pond on an active farm gets a row. pondStatus is 'Active' when the pond has a connected
//   Crop {status:'ACTIVE'} whose markedStatus is null; otherwise it is 'Inactive' and its metrics
//   are null, even if a feeder dispensed there in the week.
//
// Feed week = 7 complete farm-local days, ending yesterday in the farm's timezone unless endDate
// is passed. iot.feeder_readings_timewise_agg_sync.date is already farm-local.
//
// Definitions:
//   doc               = stocking date to today, both as calendar dates in Farm.timezone. Every
//                       DOC and date comparison below is farm-local, so a day never depends on
//                       the server clock or the hour the pond was stocked.
//   nettingDoc        = latest netting date - stocking date, in farm-local days.
//   abw               = latest netting ABW, else stocking ABW.
//   awg               = Netting.weeklyAwg of the latest netting.
//   currentSurvival   = Netting.survivalNumber of the latest netting; with no netting, the stocking count.
//   daily feed        = dispensed feed; an adjusted_feed row replaces it for that date, same as
//                       getEffectiveDailyFeedFromDB in interfaces/db/weekly-tcf.js.
//   weeklyFeed        = sum of daily feed over the feed week.
//   weeklyMax/MinFeed = highest / lowest daily feed in the week, ignoring days with no feed.
//   weeklyFeedEstimate= currentSurvival x 4 / 1000 (see ASSUMPTIONS).
//   hectares          = Pond.acres x 0.404686, as in interfaces/db/summary.js. Stocking.hectares is on few
//                       crops and doesn't always agree with the pond.
//   shrimpPerSqM      = currentSurvival / (hectares x 10000).
//   eBiomass          = Netting.biomass of the latest netting, as in interfaces/db/shrimp.js; with no
//                       netting, stocking count x stocking ABW / 1000.
//   eFcr              = Netting.fcr of the latest netting, as in interfaces/db/shrimp.js; blank with no
//                       netting, because stocking holds no FCR and feed / stocking biomass is meaningless.
//   totalFeed         = daily feed from stocking date to the end of the feed week.
//   touchedMaxFeedDays= days the pond fed >= TOUCH_RATIO of that day's configured max feed. The max
//                       follows maxFeed in api/feeder-sensor.js: per-feeder MAX of slot total_feed
//                       for hydrophone/checktray, per-feeder SUM for schedule, summed over feeders.
//   salinity          = latest bo.pond_observations value > 0, else Pond.salinity > 0.
//   feedType          = the type with the most dispensed kg over the whole crop (stocking date to the end of
//                       the feed week). Each feed row's slot_id is daily_routine_feeder_slots.id, whose
//                       feed_type_id names the type; the row's own feed_type column is always blank.
import moment from 'moment-timezone';
import { pool } from './db_context.js';
import { driver } from './neo4j_context.js';
import { resolveNettingDate } from './weekly-tcf.js';

export const ASSUMPTIONS = { growthGramsPerWeek: 4, touchRatio: 0.95 };

const REPORT_DAYS = 7;
const TREND_DAYS = 21;
const MIN_VALID_STOCKING = 1000; // Stored counts of 1 to 30 exist and make survival/biomass meaningless.
const MAX_POND_MODE_DAY_KG = 15000; // Above any real pond-day (p99.9 is ~4.5 t); these are corrupt frames.
const STALE_NETTING_DAYS = 14;
const STALE_DOC = 200;
const FCR_RANGE = [0.3, 3];
const HECTARES_PER_ACRE = 0.404686;
const SQ_M_PER_HECTARE = 10000;
const DATE_FORMAT = 'YYYY-MM-DD';
const EXCLUDED_STAT_FARM_IDS = (process.env.EXCLUDED_STAT_FARM_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

const toNum = (v) => {
    if (v == null) return null;
    const n = v?.toNumber ? v.toNumber() : Number(v);
    return Number.isFinite(n) ? n : null;
};
const round = (v, digits = 2) => (v == null ? null : Math.round(v * 10 ** digits) / 10 ** digits);
const dayDiff = (from, to) => moment.utc(to).diff(moment.utc(from), 'days');
const compareNatural = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), undefined, { numeric: true });

const queryFarmPonds = async (pondId = null) => {
    const session = driver.session();
    try {
        const result = await session.run(`
            MATCH (f:Farm {status: 'ACTIVE'})-[:FARM_CONTAINS]->(sec:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
            WHERE NOT f.id IN $excludedFarmIds AND ($pondId IS NULL OR p.id = $pondId)
            OPTIONAL MATCH (p)<-[:HAS]-(activeCrop:Crop {status: 'ACTIVE'})<-[:CROPS_CONTAINS]-(:Crops)
            WHERE activeCrop.markedStatus IS NULL
            WITH f, sec, p, head(collect(activeCrop)) AS c
            OPTIONAL MATCH (c)-[:HAS]->(st:Stocking)
            WITH f, sec, p, c, st ORDER BY st.stockingDate ASC
            WITH f, sec, p, c, head(collect(st)) AS st
            OPTIONAL MATCH (c)-[:HAS]->(n:Netting)
            WITH f, sec, p, c, st, n ORDER BY n.createdDateTime DESC
            WITH f, sec, p, c, st, head(collect(n)) AS n
            RETURN f.id AS farmId, trim(f.name) AS farmName, f.timezone AS timezone,
                   sec.name AS sectorName, p.id AS pondId, p.name AS pondName, p.salinity AS pondSalinity, p.acres AS acres,
                   c.id AS cropId,
                   st.stockingDate AS stockingDate, st.totalTransferredCount AS stocked, st.averageAbw AS stockingAbw,
                   n.name AS nettingName, n.date AS nettingDateField, n.createdDateTime AS nettingCreated,
                   n.abw AS abw, n.weeklyAwg AS awg, n.survivalNumber AS survivalNumber, n.survivalRate AS survivalRate,
                   n.biomass AS nettingBiomass, n.fcr AS nettingFcr,
                   size([(c)-[:HAS]->(h:Harvest) | h]) AS harvests,
                   size([(c)-[:HAS]->(s:Shifting) | s]) AS shiftings
        `, { excludedFarmIds: EXCLUDED_STAT_FARM_IDS, pondId });
        return result.records.map((r) => r.toObject());
    } finally {
        await session.close();
    }
};

// pondId -> date -> kg, with adjusted_feed replacing dispensed feed. A pond/date/mode total above
// MAX_POND_MODE_DAY_KG is dropped and returned in `corrupt` so the pond can be flagged.
const queryDailyFeed = async (pondIds, startDate, endDate) => {
    const [dispensed, adjusted] = await Promise.all([
        pool.query(`
            SELECT pond_id AS "pondId", date::text AS date, mode, SUM(dispensed_feed)::float8 AS kg
            FROM iot.feeder_readings_timewise_agg_sync
            WHERE pond_id = ANY($1) AND date BETWEEN $2::date AND $3::date
            GROUP BY 1, 2, 3
        `, [pondIds, startDate, endDate]),
        pool.query(`
            SELECT pond_id AS "pondId", date::text AS date, SUM(adjusted_feed)::float8 AS kg
            FROM iot.pond_daily_feed
            WHERE pond_id = ANY($1) AND date BETWEEN $2::date AND $3::date AND adjusted_feed IS NOT NULL
            GROUP BY 1, 2
        `, [pondIds, startDate, endDate]),
    ]);
    const feed = new Map();
    const corrupt = new Map();
    const dayMap = (pondId) => {
        if (!feed.has(pondId)) feed.set(pondId, new Map());
        return feed.get(pondId);
    };
    for (const { pondId, date, kg } of dispensed.rows) {
        if (kg >= MAX_POND_MODE_DAY_KG) {
            if (!corrupt.has(pondId)) corrupt.set(pondId, new Set());
            corrupt.get(pondId).add(date);
            continue;
        }
        const days = dayMap(pondId);
        days.set(date, (days.get(date) || 0) + kg);
    }
    for (const { pondId, date, kg } of adjusted.rows) dayMap(pondId).set(date, kg);
    return { feed, corrupt };
};

// "pondId|date" -> configured max feed for that pond-day. Set-based form of maxFeed in
// api/feeder-sensor.js, which issues one query per zone/feeder per day.
const queryMaxFeed = async (pondIds, startDate, endDate) => {
    const { rows } = await pool.query(`
        WITH per_feeder AS (
            SELECT frm.pond_id, frm.date, frm.feeder_location_id, frm.mode,
                   SUM(drfs.total_feed) AS sum_feed, MAX(drfs.total_feed) AS max_feed
            FROM live_feed.feeder_running_mode frm
            JOIN live_feed.daily_routine_slots drs ON drs.routine_template_daily_id = frm.routine_template_daily_id
            JOIN live_feed.daily_routine_feeder_slots drfs
              ON drfs.routine_slot_id = drs.id AND drfs.feeder_location_id = frm.feeder_location_id
            WHERE frm.pond_id = ANY($1) AND frm.date BETWEEN $2::date AND $3::date
            GROUP BY 1, 2, 3, 4
        )
        SELECT pond_id AS "pondId", date::text AS date,
               SUM(CASE WHEN mode = 'schedule' THEN sum_feed ELSE max_feed END)::float8 AS "maxFeed"
        FROM per_feeder
        GROUP BY 1, 2
    `, [pondIds, startDate, endDate]);
    return new Map(rows.map((r) => [`${r.pondId}|${r.date}`, r.maxFeed]));
};

// pondId -> [{ name, kg }], most used first, for the same pond/date/mode rows queryDailyFeed keeps.
const queryFeedTypes = async (cropRanges) => {
    const { rows } = await pool.query(`
        WITH crop AS (
            SELECT * FROM UNNEST($1::text[], $2::date[], $3::date[]) AS c(pond_id, start_date, end_date)
        ),
        dispensed AS (
            SELECT r.pond_id, r.slot_id, r.dispensed_feed,
                   SUM(r.dispensed_feed) OVER (PARTITION BY r.pond_id, r.date, r.mode) AS mode_kg
            FROM iot.feeder_readings_timewise_agg_sync r
            JOIN crop c ON c.pond_id = r.pond_id AND r.date BETWEEN c.start_date AND c.end_date
        )
        SELECT d.pond_id AS "pondId", TRIM(ft.feed_name) AS name, SUM(d.dispensed_feed)::float8 AS kg
        FROM dispensed d
        JOIN live_feed.daily_routine_feeder_slots slot ON slot.id = d.slot_id
        JOIN live_feed.feed_type ft ON ft.id = slot.feed_type_id
        WHERE d.mode_kg < $4 AND d.dispensed_feed > 0 AND TRIM(ft.feed_name) <> ''
        GROUP BY 1, 2
    `, [cropRanges.map((c) => c.pondId), cropRanges.map((c) => c.startDate), cropRanges.map((c) => c.endDate), MAX_POND_MODE_DAY_KG]);
    const byPond = new Map();
    for (const { pondId, name, kg } of rows) {
        if (!byPond.has(pondId)) byPond.set(pondId, []);
        byPond.get(pondId).push({ name, kg: round(kg, 1) });
    }
    for (const types of byPond.values()) types.sort((a, b) => b.kg - a.kg || compareNatural(a.name, b.name));
    return byPond;
};

const queryLatestSalinity = async (pondIds) => {
    const { rows } = await pool.query(`
        SELECT DISTINCT ON (pond_id) pond_id AS "pondId", date::text AS date, salinity::float8 AS salinity
        FROM bo.pond_observations
        WHERE pond_id = ANY($1) AND salinity > 0
        ORDER BY pond_id, date DESC
    `, [pondIds]);
    return new Map(rows.map((r) => [r.pondId, r]));
};

const feedWeekOf = (timezone, endDate) => {
    const end = endDate || moment.tz(timezone || 'UTC').subtract(1, 'day').format(DATE_FORMAT);
    return { end, start: moment.utc(end).subtract(REPORT_DAYS - 1, 'days').format(DATE_FORMAT) };
};

const buildPondRow = (crop, { feed, feedTypes, corruptDates, maxFeed, salinityRow, week }) => {
    const stockingEpoch = toNum(crop.stockingDate);
    const timezone = crop.timezone || 'UTC';
    const today = moment.tz(timezone).format(DATE_FORMAT);
    const stockingDate = stockingEpoch ? moment.unix(stockingEpoch).tz(timezone).format(DATE_FORMAT) : null;
    const nettingEpoch = toNum(crop.nettingCreated);
    const hasNetting = crop.nettingCreated != null || crop.nettingName != null;
    const nettingDate = hasNetting
        ? (resolveNettingDate({ name: crop.nettingName, date: crop.nettingDateField })
            ?? (nettingEpoch ? moment.unix(nettingEpoch).tz(timezone).format(DATE_FORMAT) : null))
        : null;

    const sumFeed = (from, to) => {
        let total = 0;
        for (const [date, kg] of feed) if (date >= from && date <= to) total += kg;
        return total;
    };
    const firstDay = stockingDate && stockingDate > week.start ? stockingDate : week.start;
    const weekDays = [...feed].filter(([date, kg]) => date >= firstDay && date <= week.end && kg > 0);
    const weekValues = weekDays.map(([, kg]) => kg);

    const countTouches = (ratio) => weekDays.filter(([date, kg]) => {
        const limit = maxFeed.get(`${crop.pondId}|${date}`);
        return limit > 0 && kg >= ratio * limit;
    }).length;

    const stocked = toNum(crop.stocked);
    const stockingInvalid = stocked != null && stocked < MIN_VALID_STOCKING;
    const survivalRate = toNum(crop.survivalRate);
    let currentSurvival = null;
    if (!stockingInvalid) {
        currentSurvival = hasNetting
            ? (toNum(crop.survivalNumber) || (stocked && survivalRate ? (stocked * survivalRate) / 100 : null))
            : stocked;
    }
    let survivalPct = null;
    if (stocked && currentSurvival) survivalPct = currentSurvival / stocked;
    else if (stockingInvalid && survivalRate) survivalPct = survivalRate / 100;

    const abw = toNum(crop.abw) ?? toNum(crop.stockingAbw);
    const eBiomass = hasNetting
        ? toNum(crop.nettingBiomass)
        : (currentSurvival && abw ? (currentSurvival * abw) / 1000 : null);
    const feedToNetting = nettingDate && stockingDate ? sumFeed(stockingDate, nettingDate) : null;
    const eFcr = hasNetting ? toNum(crop.nettingFcr) : null;
    const acres = toNum(crop.acres);
    const hectares = acres > 0 ? acres * HECTARES_PER_ACRE : null;
    const shrimpPerSqM = currentSurvival && hectares ? currentSurvival / (hectares * SQ_M_PER_HECTARE) : null;
    const weeklyFeedEstimate = currentSurvival ? (currentSurvival * ASSUMPTIONS.growthGramsPerWeek) / 1000 : null;
    const doc = stockingDate ? dayDiff(stockingDate, today) : null;
    const pondSalinity = toNum(crop.pondSalinity);

    const flags = [];
    const flag = (code, label) => flags.push({ code, label });
    if (!stockingEpoch) flag('no_stocking', 'No stocking record');
    if (stockingInvalid) flag('stocking_invalid', 'Stocking count wrong');
    if (!hasNetting) flag('no_netting', 'No netting');
    else if (nettingDate && dayDiff(nettingDate, today) > STALE_NETTING_DAYS) flag('netting_old', `Netting ${dayDiff(nettingDate, today)} days old`);
    if (stocked && currentSurvival && currentSurvival / stocked > 1.0001) flag('survival_over_100', 'Survival above 100%');
    if (!weekDays.length) flag('no_feed', 'No feed');
    if (eFcr != null && (eFcr < FCR_RANGE[0] || eFcr > FCR_RANGE[1])) flag('efcr_unusual', 'Unusual E.FCR');
    if (doc > STALE_DOC) flag('doc_over_200', 'DOC over 200');
    if (toNum(crop.harvests) > 0) flag('partial_harvest', 'Partial harvest');
    if (toNum(crop.shiftings) > 0) flag('shifted', 'Shifted');
    if (corruptDates?.size) flag('feed_outlier_ignored', 'Corrupt feed ignored');

    return {
        serverName: process.env.SERVER_NAME || null,
        farmId: crop.farmId,
        farmName: crop.farmName,
        sectorName: crop.sectorName || null,
        pondId: crop.pondId,
        pondName: crop.pondName,
        pondStatus: 'Active',
        doc,
        nettingDoc: nettingDate && stockingDate ? dayDiff(stockingDate, nettingDate) : null,
        abw: round(abw),
        awg: hasNetting ? round(toNum(crop.awg)) : null,
        hectares: round(hectares, 2),
        shrimpPerSqM: round(shrimpPerSqM, 2),
        initialStocking: stocked,
        currentSurvival: currentSurvival ? Math.round(currentSurvival) : null,
        survivalPct: round(survivalPct, 4),
        weeklyFeed: round(sumFeed(firstDay, week.end), 1),
        weeklyFeedEstimate: round(weeklyFeedEstimate, 1),
        weeklyMaxFeed: weekValues.length ? round(Math.max(...weekValues), 1) : null,
        weeklyMinFeed: weekValues.length ? round(Math.min(...weekValues), 1) : null,
        eFcr: round(eFcr, 4),
        eBiomass: round(eBiomass, 1),
        totalFeed: stockingDate ? round(sumFeed(stockingDate, week.end), 1) : null,
        touchedMaxFeedDays: countTouches(ASSUMPTIONS.touchRatio),
        touchedFullMaxFeedDays: countTouches(1),
        feedType: feedTypes[0]?.name ?? null,
        feedTypes,
        salinity: salinityRow?.salinity ?? (pondSalinity > 0 ? pondSalinity : null),
        salinitySource: salinityRow ? `Pond observation ${salinityRow.date}` : (pondSalinity > 0 ? 'Pond record (undated)' : null),
        latestNettingDate: nettingDate,
        daysFed: weekDays.length,
        feedToNettingDate: feedToNetting == null ? null : round(feedToNetting, 1),
        weekStart: week.start,
        weekEnd: week.end,
        flags,
    };
};

// A pond with no active crop: identified, but with no metrics to report.
const buildInactivePondRow = (farmPond, week) => ({
    serverName: process.env.SERVER_NAME || null,
    farmId: farmPond.farmId,
    farmName: farmPond.farmName,
    sectorName: farmPond.sectorName || null,
    pondId: farmPond.pondId,
    pondName: farmPond.pondName,
    pondStatus: 'Inactive',
    doc: null,
    nettingDoc: null,
    abw: null,
    awg: null,
    hectares: null,
    shrimpPerSqM: null,
    initialStocking: null,
    currentSurvival: null,
    survivalPct: null,
    weeklyFeed: null,
    weeklyFeedEstimate: null,
    weeklyMaxFeed: null,
    weeklyMinFeed: null,
    eFcr: null,
    eBiomass: null,
    totalFeed: null,
    touchedMaxFeedDays: null,
    touchedFullMaxFeedDays: null,
    feedType: null,
    feedTypes: [],
    salinity: null,
    salinitySource: null,
    latestNettingDate: null,
    daysFed: null,
    feedToNettingDate: null,
    weekStart: week.start,
    weekEnd: week.end,
    flags: [],
});

// One pond's dispensed kg per date, mode and feed type, for the same rows queryDailyFeed keeps.
// feedType is null where the slot names no type.
const queryPondFeedBreakdown = async (pondId, startDate, endDate) => {
    const { rows } = await pool.query(`
        WITH dispensed AS (
            SELECT date, mode, slot_id, dispensed_feed,
                   SUM(dispensed_feed) OVER (PARTITION BY date, mode) AS mode_kg
            FROM iot.feeder_readings_timewise_agg_sync
            WHERE pond_id = $1 AND date BETWEEN $2::date AND $3::date
        )
        SELECT d.date::text AS date, d.mode, NULLIF(TRIM(ft.feed_name), '') AS "feedType", SUM(d.dispensed_feed)::float8 AS kg
        FROM dispensed d
        LEFT JOIN live_feed.daily_routine_feeder_slots slot ON slot.id = d.slot_id
        LEFT JOIN live_feed.feed_type ft ON ft.id = slot.feed_type_id
        WHERE d.mode_kg < $4 AND d.dispensed_feed > 0
        GROUP BY 1, 2, 3
    `, [pondId, startDate, endDate, MAX_POND_MODE_DAY_KG]);
    return rows;
};

// Every day from stocking to the end of the feed week, days with no feed included.
const buildFeedSeries = ({ feed, breakdown, maxFeed, corruptDates, pondId, startDate, endDate }) => {
    const byDate = new Map();
    for (const row of breakdown) {
        if (!byDate.has(row.date)) byDate.set(row.date, []);
        byDate.get(row.date).push(row);
    }
    const series = [];
    let cumulative = 0;
    for (const day = moment.utc(startDate); day.format(DATE_FORMAT) <= endDate; day.add(1, 'day')) {
        const date = day.format(DATE_FORMAT);
        const feedKg = feed.get(date) || 0;
        cumulative += feedKg;
        const rows = byDate.get(date) || [];
        const sumBy = (field) => {
            const totals = new Map();
            for (const row of rows) if (row[field]) totals.set(row[field], (totals.get(row[field]) || 0) + row.kg);
            return [...totals].map(([name, kg]) => ({ name, kg: round(kg, 1) })).sort((a, b) => b.kg - a.kg);
        };
        const maxFeedKg = maxFeed.get(`${pondId}|${date}`) ?? null;
        series.push({
            date,
            doc: dayDiff(startDate, date),
            feedKg: round(feedKg, 1),
            cumulativeKg: round(cumulative, 1),
            maxFeedKg: round(maxFeedKg, 1),
            pctOfMax: maxFeedKg > 0 ? round(feedKg / maxFeedKg, 4) : null,
            modes: sumBy('mode'),
            feedTypes: sumBy('feedType'),
            corruptFeedIgnored: Boolean(corruptDates?.has(date)),
        });
    }
    return series;
};

const buildFeedInsights = (series, breakdown, week) => {
    const fedDays = series.filter((d) => d.feedKg > 0);
    const totalKg = fedDays.reduce((t, d) => t + d.feedKg, 0);
    const sumRange = (start, end) => series.filter((d) => d.date >= start && d.date <= end).reduce((t, d) => t + d.feedKg, 0);
    const previousStart = moment.utc(week.start).subtract(REPORT_DAYS, 'days').format(DATE_FORMAT);
    const previousEnd = moment.utc(week.start).subtract(1, 'day').format(DATE_FORMAT);
    const weekKg = sumRange(week.start, week.end);
    const previousWeekKg = sumRange(previousStart, previousEnd);

    const summarise = (field) => {
        const totals = new Map();
        for (const { date, kg, [field]: name } of breakdown) {
            if (!name) continue;
            const entry = totals.get(name) || { name, kg: 0, firstDate: date, lastDate: date, dates: new Set() };
            entry.kg += kg;
            if (date < entry.firstDate) entry.firstDate = date;
            if (date > entry.lastDate) entry.lastDate = date;
            entry.dates.add(date);
            totals.set(name, entry);
        }
        return [...totals.values()]
            .map(({ dates, kg, ...entry }) => ({ ...entry, kg: round(kg, 1), days: dates.size }))
            .sort((a, b) => b.kg - a.kg);
    };
    const peak = fedDays.reduce((best, d) => (!best || d.feedKg > best.feedKg ? d : best), null);
    const withLimit = fedDays.filter((d) => d.pctOfMax != null);

    return {
        totalKg: round(totalKg, 1),
        cropDays: series.length,
        daysFed: fedDays.length,
        daysNotFed: series.length - fedDays.length,
        firstFeedDate: fedDays[0]?.date ?? null,
        lastFeedDate: fedDays.at(-1)?.date ?? null,
        avgKgPerFedDay: fedDays.length ? round(totalKg / fedDays.length, 1) : null,
        weekKg: round(weekKg, 1),
        previousWeekKg: round(previousWeekKg, 1),
        weekChangePct: previousWeekKg > 0 ? round((weekKg - previousWeekKg) / previousWeekKg, 4) : null,
        peakDay: peak ? { date: peak.date, doc: peak.doc, kg: peak.feedKg } : null,
        daysWithMaxFeed: withLimit.length,
        daysAtMaxFeed: withLimit.filter((d) => d.pctOfMax >= ASSUMPTIONS.touchRatio).length,
        feedTypes: summarise('feedType'),
        modes: summarise('mode'),
    };
};

// Everything the pond panel shows, or null if the pond isn't on an active farm on this server.
// The pond row comes from buildPondRow, so it always agrees with the report's table.
export const getPondPerformanceDetail = async (pondId, endDate) => {
    const [farmPond] = await queryFarmPonds(pondId);
    if (!farmPond) return null;
    const week = feedWeekOf(farmPond.timezone || 'UTC', endDate);
    const base = { serverName: process.env.SERVER_NAME || null, generatedAt: new Date().toISOString(), assumptions: ASSUMPTIONS };
    if (!farmPond.cropId) return { ...base, pond: buildInactivePondRow(farmPond, week), series: [], insights: null };

    const stockingEpoch = toNum(farmPond.stockingDate);
    const stockingDate = stockingEpoch ? moment.unix(stockingEpoch).tz(farmPond.timezone || 'UTC').format(DATE_FORMAT) : null;
    const startDate = stockingDate && stockingDate < week.start ? stockingDate : week.start;
    const seriesStart = stockingDate || week.start;

    const [{ feed, corrupt }, maxFeed, salinityByPond, feedTypesByPond, breakdown] = await Promise.all([
        queryDailyFeed([pondId], startDate, week.end),
        queryMaxFeed([pondId], startDate, week.end),
        queryLatestSalinity([pondId]),
        stockingDate
            ? queryFeedTypes([{ pondId, startDate: stockingDate, endDate: week.end }])
            : Promise.resolve(new Map()),
        queryPondFeedBreakdown(pondId, seriesStart, week.end),
    ]);
    const pondFeed = feed.get(pondId) || new Map();
    const corruptDates = corrupt.get(pondId);
    const series = buildFeedSeries({ feed: pondFeed, breakdown, maxFeed, corruptDates, pondId, startDate: seriesStart, endDate: week.end });
    return {
        ...base,
        stockingDate,
        pond: buildPondRow(farmPond, {
            feed: pondFeed,
            feedTypes: feedTypesByPond.get(pondId) || [],
            corruptDates,
            maxFeed,
            salinityRow: salinityByPond.get(pondId),
            week,
        }),
        series,
        insights: buildFeedInsights(series, breakdown, week),
    };
};

// Ponds fed per day over the TREND_DAYS ending at the latest feed-week end, for this server's ponds.
const buildTrend = (feedByPond, pondIds, endDate) => {
    const trend = [];
    for (let i = TREND_DAYS - 1; i >= 0; i -= 1) {
        const date = moment.utc(endDate).subtract(i, 'days').format(DATE_FORMAT);
        let ponds = 0;
        let kg = 0;
        for (const pondId of pondIds) {
            const value = feedByPond.get(pondId)?.get(date) || 0;
            if (value > 0) {
                ponds += 1;
                kg += value;
            }
        }
        trend.push({ date, ponds, kg: Math.round(kg) });
    }
    return trend;
};

// This server's slice. Throws on a database failure, so a broken server can be reported as such
// rather than looking like one with no ponds.
export const getPondPerformanceSlice = async (endDate) => {
    const farmPonds = await queryFarmPonds();
    const weekByTimezone = new Map();
    const weekOf = (timezone) => {
        const key = timezone || 'UTC';
        if (!weekByTimezone.has(key)) weekByTimezone.set(key, feedWeekOf(key, endDate));
        return weekByTimezone.get(key);
    };

    const weeks = farmPonds.map((p) => weekOf(p.timezone));
    const earliestWeekStart = weeks.reduce((min, w) => (w.start < min ? w.start : min), weeks[0]?.start || moment.utc().format(DATE_FORMAT));
    const latestWeekEnd = weeks.reduce((max, w) => (w.end > max ? w.end : max), weeks[0]?.end || moment.utc().format(DATE_FORMAT));

    const activeCrops = farmPonds.filter((p) => p.cropId);
    const pondIds = activeCrops.map((c) => c.pondId);
    const trendStart = moment.utc(latestWeekEnd).subtract(TREND_DAYS - 1, 'days').format(DATE_FORMAT);
    const earliestFeedDate = activeCrops.reduce((min, c) => {
        const epoch = toNum(c.stockingDate);
        if (!epoch) return min;
        const date = moment.unix(epoch).tz(c.timezone || 'UTC').format(DATE_FORMAT);
        return date < min ? date : min;
    }, trendStart);

    const cropRanges = activeCrops.filter((c) => toNum(c.stockingDate)).map((c) => ({
        pondId: c.pondId,
        startDate: moment.unix(toNum(c.stockingDate)).tz(c.timezone || 'UTC').format(DATE_FORMAT),
        endDate: weekOf(c.timezone).end,
    }));
    const [{ feed, corrupt }, maxFeed, salinityByPond, feedTypesByPond] = await Promise.all([
        queryDailyFeed(pondIds, earliestFeedDate, latestWeekEnd),
        queryMaxFeed(pondIds, earliestWeekStart, latestWeekEnd),
        queryLatestSalinity(pondIds),
        queryFeedTypes(cropRanges),
    ]);
    const ponds = farmPonds.map((p) => (p.cropId
        ? buildPondRow(p, {
            feed: feed.get(p.pondId) || new Map(),
            feedTypes: feedTypesByPond.get(p.pondId) || [],
            corruptDates: corrupt.get(p.pondId),
            maxFeed,
            salinityRow: salinityByPond.get(p.pondId),
            week: weekOf(p.timezone),
        })
        : buildInactivePondRow(p, weekOf(p.timezone)))).sort((a, b) => compareNatural(a.farmName, b.farmName) || compareNatural(a.sectorName, b.sectorName) || compareNatural(a.pondName, b.pondName));

    return {
        serverName: process.env.SERVER_NAME || null,
        ponds,
        trend: buildTrend(feed, pondIds, latestWeekEnd),
    };
};
