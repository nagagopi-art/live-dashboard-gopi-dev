// GET /api/stats/feeder-issues-source?date=YYYY-MM-DD
//
// Raw per-server datasets that workers/cron/feeder-issues-summary-whatsapp.js
// needs to render the single-date "Feeder Issues Summary" WhatsApp report.
// The local server hits its own PG / Neo4j here; the cron then HTTP-calls the
// same endpoint on every peer in REMOTE_STATS_SERVERS and merges the rows.
//
// Columns are being wired up one at a time. Currently covers:
//   1. Farm Name
//   2. Total Feeders
//   3. Active Feeders
//   4. AFC Restart (Exception, WatchDog, PowerOn)
//   5. FDC Restart, Spinner Issues (Under Current/Voltage, Drive Comm, Other),
//      Auger Issues (Feed Stuck, Partial Feeding, Encoder), FDC Communication
//   6. Cat B (Impacted Feeders), Empty Alarm Devices
//   7. Cat A (Missed Feeding Cycles), Total Feed dispensed/expected (D/E), Error %
//   8. Offline (scheduled-but-not-feeding feeders), Cycle Fail Reason Breakdown
//   9. Feeders Fed (feeders with nonzero dispensed feed that day)
//
// Farm list / totals reuse the exact Neo4j traversal from
// api/farm-wise-stats.js's getActiveFarmGraphData: only farms with
// status 'ACTIVE', the real Sector->Pond->(Zone->)FeederLocation->Feeder
// hierarchy (via a CALL subquery so the direct-vs-via-Zone branch doesn't
// re-walk the shared Farm->Sector->Pond prefix), and only FeederLocations
// that carry a Feeder with a valid-MAC deviceId. Also returns each farm's
// resetTime (minutes-of-day offset for that farm's "day" boundary — see
// utils.js getDaysSinceEpoch/getSlotDuration) alongside timezone.
//
// AFC Restart counts come from iom.monitoring_alarms — category
// 'AX1 Restarted' rows, bucketed by sub_category (see enum.js SUB_CATEGORY /
// utils/iom-alarms/feeder.js AX1_RESTARTED_SUBCATEGORIES for the exact strings written by
// workers/feeder.js). farm_id/farm_name are denormalized directly onto that
// table at write time, so no Neo4j/device join is needed to group by farm.
//
// FDC Restart / Spinner Issues / Auger Issues / FDC Communication come from
// the same table, each its own IOM_FEEDER_CATEGORY (see utils/iom-alarms/feeder.js
// getIomAlarmCode / SPINNER_FAULT_SUBCATEGORIES for the exact
// fdcFault -> category/sub_category map):
//   - 'FDS Restarted' / 'FDS Restarted'               -> FDC Restart (fdcFault 1)
//   - 'Spinner Stopped' / one of the Spinner Motor|Drive faults -> Spinner Issues
//   - 'Auger Stuck' / 'Auger Stuck Fault'             -> Auger Issues (Feed Stuck)
//   - 'Auger Slow' / 'Partial Feed Dispense'          -> Auger Issues (Partial Feeding)
//   - 'Auger Stalled' / 'Auger Motor Fault'           -> Auger Issues (Encoder)
//   - 'FDS Communication Fault' / 'Communication Fault' -> FDC Communication
//
// Cat B ("feeders showing issues that impact device health/stability
// without a missed feeding cycle") is the same distinct-device union as
// totalIssue, minus AFC PowerOn resets — see CAT_B_CONDITION. queryFdsAlarms
// returns the raw matching device_id array (catBDeviceIds), not a count: a
// device already counted in Cat A (missed feeding cycle) is excluded from
// Cat B's final count, since the same device shouldn't be flagged in both
// categories — that set subtraction happens in getFeederIssuesSource, the
// one place that has both Cat A's (queryFeederReadingsMetrics) and Cat B's
// device sets. api/feeder-issues-summary.js turns the resulting count into
// the { n, pct } shape the report displays (percentage of that farm's total
// feeders, affected count in brackets).
//
// Empty Alarm Devices is computed from iot.feeder_readings.empty_cycles
// (not iom.monitoring_alarms): a device counts as affected if its daily peak
// (MAX) empty_cycles reading exceeds 3; its contribution to the bracketed
// total is that same peak value — see queryFeederReadingsMetrics's
// device_fe_stats/empty_feeder_alarms CTEs.
//
// alarm_occurred_at is a TIMESTAMPTZ, not a pre-localized DATE column, so
// "the given date" for a farm means that farm's own day: starting at
// `resetTime` minutes-of-day local time on `date` and ending at the same
// minute-of-day on the next calendar date (exclusive) — the day-boundary
// convention documented in utils.js getDaysSinceEpoch/getSlotDuration,
// computed here as an actual UTC instant range per farm (via date-fns-tz's
// fromZonedTime) since every farm can have a different timezone/resetTime.
//
// Response shape: { farms, cycleFailReasonCounts } (no status/date/source/host
// wrapper) — this endpoint is only ever consumed by api/feeder-issues-summary.js,
// which already knows the date it asked for. farms is the per-farm row array;
// cycleFailReasonCounts is a fleet-wide (not per-farm) breakdown, since it
// only feeds the report's "Cycle Fail Reason Breakdown" pie chart, which has
// no farm axis.

import express from 'express';
import { fromZonedTime } from 'date-fns-tz';
import {
    localStatsDriver as driver,
    localStatsPool as pool,
    isExcludedFarm,
} from '../interfaces/db/stats-pools.js';
import { logger } from '../interfaces/logger.js';
import { CYCLE_FAIL_REASON, MOTOR_TYPE } from '../enum.js';
import { getFeederDetailsByLocationsIdsFromDB } from '../interfaces/db/device.js';

const { Router } = express;
export const feederIssuesSourceRouter = Router();

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const EXCLUDED_STAT_FARM_IDS = (process.env.EXCLUDED_STAT_FARM_IDS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

const filterByFarmName = (rows, key) =>
    (rows || []).filter(r => !isExcludedFarm(r[key]));

const todayUtc = () => new Date().toISOString().slice(0, 10);

// ────────────────────────────────────────────────────────────────────────────
// activeFarms — status 'ACTIVE' farms only, with total/active feeder-location
// counts, timezone, and resetTime. Mirrors api/farm-wise-stats.js's
// getActiveFarmGraphData exactly (see comments there for why the
// FeederLocation->Feeder hop is a required, not OPTIONAL, MATCH).
// ────────────────────────────────────────────────────────────────────────────
// Neo4j driver config here returns plain JS numbers for some result shapes and
// Integer objects (with .toNumber()) for others — normalize either way.
const toNum = (v) => (v?.toNumber ? v.toNumber() : (v || 0));

const queryActiveFarms = async () => {
    const session = driver.session();
    const rows = [];
    try {
        const result = await session.run(`
            MATCH (f:Farm {status: 'ACTIVE'})-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
            WHERE NOT f.id IN $excludedFarmIds
            CALL {
                WITH p
                MATCH (p)-[:POND_CONTAINS]->(fl:FeederLocation)
                RETURN fl
                UNION ALL
                WITH p
                MATCH (p)-[:POND_CONTAINS]->(:Zone)-[:ZONE_CONTAINS]->(fl:FeederLocation)
                RETURN fl
            }
            MATCH (fl)-[:HAS]->(fe:Feeder)
            WHERE fe.deviceId =~ '^([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$|^[0-9a-fA-F]{12}$'
            RETURN f.id AS farmId, f.name AS farmName, f.timezone AS timezone,
                   coalesce(f.resetTime, 0) AS resetTime,
                   count(DISTINCT fl.id) AS total,
                   count(DISTINCT CASE WHEN fl.status IS NULL OR fl.status <> 'Inactive' THEN fl.id END) AS active,
                   collect(DISTINCT CASE WHEN fl.status IS NULL OR fl.status <> 'Inactive' THEN fl.id END) AS activeFeederLocationIds
        `, { excludedFarmIds: EXCLUDED_STAT_FARM_IDS });
        for (const r of result.records) {
            rows.push({
                farmId:        r.get('farmId'),
                farmName:      r.get('farmName'),
                timezone:      r.get('timezone') || 'America/Guayaquil',
                resetTime:     toNum(r.get('resetTime')),
                totalFeeders:  toNum(r.get('total')),
                activeFeeders: toNum(r.get('active')),
                // Internal only (stripped from the response) — scopes
                // queryFeederReadingsMetrics's failed_readings to active
                // feeder locations.
                activeFeederLocationIds: r.get('activeFeederLocationIds') || [],
            });
        }
    } catch (err) {
        logger.error(`feeder-issues-source activeFarms cypher failed: ${err.message}`);
    } finally {
        await session.close();
    }
    return rows;
};

// ────────────────────────────────────────────────────────────────────────────
// afcRestart — AX1 Restarted alarms from iom.monitoring_alarms, grouped by
// farm_id and bucketed into the three AFC Restart columns:
//   Exception  → sub_category = 'Exception / Panic'
//   WatchDog   → sub_category IN ('Interrupt Watchdog', 'Task Watchdog', 'Other watchdogs')
//   PowerOn    → sub_category = 'Power on Event'
// Each bucket carries both the alarm occurrence count (n) and the count of
// distinct devices that raised it (m). Other AX1 Restarted sub_categories
// (Unknown Reason, External Trigger, System Reboot, Deep sleep wakeup,
// Brownout Reset, SDIO) aren't part of any bucket here.
// ────────────────────────────────────────────────────────────────────────────
const AFC_WATCHDOG_SUBCATEGORIES = ['Interrupt Watchdog', 'Task Watchdog', 'Other watchdogs'];
const EMPTY_AFC_BUCKETS = { exception: { n: 0, m: 0 }, watchdog: { n: 0, m: 0 }, poweron: { n: 0, m: 0 } };

// `dateStr` is a plain calendar-date label (not tied to any timezone) — add
// one calendar day to it without going through a Date's local/UTC wall-clock
// parsing quirks.
const nextDateStr = (dateStr) => {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
};

// This farm's day window as actual UTC instants: [date @ resetTime local,
// (date+1) @ resetTime local).
const farmDayWindow = (dateStr, timezone, resetTimeMinutes) => {
    const hh = String(Math.floor(resetTimeMinutes / 60)).padStart(2, '0');
    const mm = String(resetTimeMinutes % 60).padStart(2, '0');
    return {
        start: fromZonedTime(`${dateStr}T${hh}:${mm}:00`, timezone),
        end:   fromZonedTime(`${nextDateStr(dateStr)}T${hh}:${mm}:00`, timezone),
    };
};

// Per-farm [start, end) instant arrays, parallel-indexed for the UNNEST-based
// farm_windows CTE both alarm queries below join against.
const buildFarmWindowArrays = (farms, dateStr) => {
    const farmIds = [];
    const starts = [];
    const ends = [];
    for (const farm of farms) {
        const { start, end } = farmDayWindow(dateStr, farm.timezone, farm.resetTime);
        farmIds.push(farm.farmId);
        starts.push(start);
        ends.push(end);
    }
    return { farmIds, starts, ends };
};

const queryAfcRestartAlarms = async (farms, dateStr) => {
    const byFarmId = new Map();
    if (!farms.length) return byFarmId;

    const { farmIds, starts, ends } = buildFarmWindowArrays(farms, dateStr);

    try {
        // farm_windows pairs each farm with its own [start, end) instant
        // range so one query covers every farm despite each having a
        // different timezone/resetTime-derived window.
        const { rows } = await pool.query(`
            WITH farm_windows AS (
                SELECT * FROM UNNEST($1::text[], $2::timestamptz[], $3::timestamptz[]) AS w(farm_id, start_ts, end_ts)
            )
            SELECT
                fw.farm_id AS "farmId",
                COUNT(*)                     FILTER (WHERE ma.sub_category = 'Exception / Panic') AS "exceptionN",
                COUNT(DISTINCT ma.device_id) FILTER (WHERE ma.sub_category = 'Exception / Panic') AS "exceptionM",
                COUNT(*)                     FILTER (WHERE ma.sub_category = ANY($4::text[])) AS "watchdogN",
                COUNT(DISTINCT ma.device_id) FILTER (WHERE ma.sub_category = ANY($4::text[])) AS "watchdogM",
                COUNT(*)                     FILTER (WHERE ma.sub_category = 'Power on Event') AS "powerOnN",
                COUNT(DISTINCT ma.device_id) FILTER (WHERE ma.sub_category = 'Power on Event') AS "powerOnM"
            FROM farm_windows fw
            JOIN iom.monitoring_alarms ma
                ON ma.farm_id = fw.farm_id
               AND ma.category = 'AX1 Restarted'
               AND ma.alarm_occurred_at >= fw.start_ts
               AND ma.alarm_occurred_at <  fw.end_ts
            GROUP BY fw.farm_id
        `, [farmIds, starts, ends, AFC_WATCHDOG_SUBCATEGORIES]);
        for (const r of rows) {
            byFarmId.set(r.farmId, {
                exception: { n: Number(r.exceptionN), m: Number(r.exceptionM) },
                watchdog:  { n: Number(r.watchdogN),  m: Number(r.watchdogM) },
                poweron:   { n: Number(r.powerOnN),   m: Number(r.powerOnM) },
            });
        }
    } catch (err) {
        logger.error(`feeder-issues-source afcRestartAlarms query failed: ${err.message}`);
    }
    return byFarmId;
};

// ────────────────────────────────────────────────────────────────────────────
// fdcRestart / spinner / auger / fdcComm — the remaining fault-family columns,
// all from iom.monitoring_alarms across several IOM_FEEDER_CATEGORY values
// (see enum.js SUB_CATEGORY / utils/iom-alarms/feeder.js getIomAlarmCode + IOM_FEEDER_CATEGORY /
// SPINNER_FAULT_SUBCATEGORIES for the exact fdcFault -> category/sub_category
// strings written by workers/feeder.js):
//   FDC Restart      -> category 'FDS Restarted', sub_category 'FDS Restarted'
//   Spinner Issues   -> category 'Spinner Stopped', sub_category one of the Spinner Motor|Drive faults
//   Auger Issues     -> category 'Auger Stuck', sub_category 'Auger Stuck Fault' (Feed Stuck)
//                       or category 'Auger Slow', sub_category 'Partial Feed Dispense' (Partial Feeding)
//                       or category 'Auger Stalled', sub_category 'Auger Motor Fault' (Encoder)
//   FDC Communication -> category 'FDS Communication Fault', sub_category 'Communication Fault'
// Each bucket carries the same { n, m } shape as AFC Restart.
//
// totalIssue is the sum of every bucket above (AFC Restart + FDC Restart +
// Spinner Issues + Auger Issues + FDC Communication) — count is a plain sum
// of the per-bucket n's (the bucket conditions are mutually exclusive, so
// this equals one COUNT(*) over their union), but devices is NOT a sum of
// the per-bucket m's: a device faulting under two different buckets in the
// same window must only count once, so it's computed as a single
// COUNT(DISTINCT device_id) FILTER over the union of all bucket conditions.
// ────────────────────────────────────────────────────────────────────────────
const SPINNER_OTHER_SUBCATEGORIES = [
    'Spinner Motor Over Current Fault',
    'Spinner Motor Over Voltage',
    'Spinner Motor Flux Issue',
    'Spinner Motor Over Temperature',
    'Spinner Motor Shaft Lock',
    'Spinner Motor Output Loss',
    'Spinner Drive Gate Kill Fault',
    'Spinner Drive Execution Fault',
    'Spinner Drive Parameter Load Fault',
    'Spinner Drive Uart Link Break',
    'Spinner Drive Hall Timeout',
    'Spinner Drive Hall Invalid Fault',
];

const EMPTY_FDS_BUCKETS = {
    catBDeviceIds: [],
    fdcRestart: { n: 0, m: 0 },
    spinner: {
        underCurrent: { n: 0, m: 0 },
        // Under Voltage is excluded from counting (always 0) but the field
        // is kept so downstream report columns don't need a shape change.
        underVoltage: { n: 0, m: 0 },
        driveComm: { n: 0, m: 0 },
        other: { n: 0, m: 0 },
    },
    auger: {
        feedStuck: { n: 0, m: 0 },
        partialFeeding: { n: 0, m: 0 },
        encoder: { n: 0, m: 0 },
    },
    fdcComm: { n: 0, m: 0 },
    totalIssue: { count: 0, devices: 0 },
};

// AX1 Restarted branch shared by TOTAL_ISSUE_CONDITION and CAT_B_CONDITION —
// the only difference between the two is whether a PowerOn reset counts:
// totalIssue counts every AX1 Restarted cause, but Cat B's business
// definition explicitly excludes PowerOn resets ("dont consider reset Due
// to Power On"). The FDS restart is its own IOM_FEEDER_CATEGORY
// ('FDS Restarted', see getIomAlarmCode's 'FDS'/fdcFault===1 case) rather
// than 'AX1 Restarted', so it's a separate OR branch here.
const deviceRebootClause = (includePowerOn) => `(
    (ma.category = 'AX1 Restarted' AND (
        ma.sub_category = 'Exception / Panic'
        OR ma.sub_category = ANY($5::text[])
        ${includePowerOn ? "OR ma.sub_category = 'Power on Event'" : ''}
    ))
    OR (ma.category = 'FDS Restarted' AND ma.sub_category = 'FDS Restarted')
)`;

// Spinner Stopped (Spinner Issues), Auger Stalled (Auger's Encoder
// subcategory), FDS Communication Fault (FDC Communication), Auger Slow
// (Auger's Partial Feeding subcategory), and Auger Stuck (Auger's Feed Stuck
// subcategory, see getIomAlarmCode's 'FST' case) branches — each its own
// IOM_FEEDER_CATEGORY — identical for both totalIssue and Cat B.
const FDS_AND_FEEDING_CLAUSE = `(
    (ma.category = 'Spinner Stopped' AND (
        ma.sub_category = 'Spinner Motor Under Current Fault'
        OR ma.sub_category = 'Spinner Drive communcation Fault'
        OR ma.sub_category = ANY($4::text[])
    ))
    OR (ma.category = 'Auger Stalled' AND ma.sub_category = 'Auger Motor Fault')
    OR (ma.category = 'FDS Communication Fault' AND ma.sub_category = 'Communication Fault')
    OR (ma.category = 'Auger Slow' AND ma.sub_category = 'Partial Feed Dispense')
    OR (ma.category = 'Auger Stuck' AND ma.sub_category = 'Auger Stuck Fault')
)`;

// The exact union of every bucket condition above — reused for totalIssue's
// COUNT(DISTINCT device_id) so a device counts once even if it hit several
// different fault buckets in the same window.
const TOTAL_ISSUE_CONDITION = `(${deviceRebootClause(true)} OR ${FDS_AND_FEEDING_CLAUSE})`;

// Cat B ("issues that impact device health/stability without a missed
// feeding cycle"): same union as totalIssue, minus AFC PowerOn resets.
// Params are $4 (SPINNER_OTHER_SUBCATEGORIES) / $5 (AFC_WATCHDOG_SUBCATEGORIES)
// to match this condition's placeholders.
const CAT_B_CONDITION = `(${deviceRebootClause(false)} OR ${FDS_AND_FEEDING_CLAUSE})`;

const queryFdsAlarms = async (farms, dateStr) => {
    const byFarmId = new Map();
    if (!farms.length) return byFarmId;

    const { farmIds, starts, ends } = buildFarmWindowArrays(farms, dateStr);

    try {
        const { rows } = await pool.query(`
            WITH farm_windows AS (
                SELECT * FROM UNNEST($1::text[], $2::timestamptz[], $3::timestamptz[]) AS w(farm_id, start_ts, end_ts)
            )
            SELECT
                fw.farm_id AS "farmId",
                COUNT(*)                     FILTER (WHERE ma.category = 'FDS Restarted' AND ma.sub_category = 'FDS Restarted') AS "fdcRestartN",
                COUNT(DISTINCT ma.device_id) FILTER (WHERE ma.category = 'FDS Restarted' AND ma.sub_category = 'FDS Restarted') AS "fdcRestartM",
                COUNT(*)                     FILTER (WHERE ma.category = 'Spinner Stopped' AND ma.sub_category = 'Spinner Motor Under Current Fault') AS "underCurrentN",
                COUNT(DISTINCT ma.device_id) FILTER (WHERE ma.category = 'Spinner Stopped' AND ma.sub_category = 'Spinner Motor Under Current Fault') AS "underCurrentM",
                0 AS "underVoltageN",
                0 AS "underVoltageM",
                COUNT(*)                     FILTER (WHERE ma.category = 'Spinner Stopped' AND ma.sub_category = 'Spinner Drive communcation Fault') AS "driveCommN",
                COUNT(DISTINCT ma.device_id) FILTER (WHERE ma.category = 'Spinner Stopped' AND ma.sub_category = 'Spinner Drive communcation Fault') AS "driveCommM",
                COUNT(*)                     FILTER (WHERE ma.category = 'Spinner Stopped' AND ma.sub_category = ANY($4::text[])) AS "spinnerOtherN",
                COUNT(DISTINCT ma.device_id) FILTER (WHERE ma.category = 'Spinner Stopped' AND ma.sub_category = ANY($4::text[])) AS "spinnerOtherM",
                COUNT(*)                     FILTER (WHERE ma.category = 'Auger Stuck' AND ma.sub_category = 'Auger Stuck Fault') AS "feedStuckN",
                COUNT(DISTINCT ma.device_id) FILTER (WHERE ma.category = 'Auger Stuck' AND ma.sub_category = 'Auger Stuck Fault') AS "feedStuckM",
                COUNT(*)                     FILTER (WHERE ma.category = 'Auger Slow' AND ma.sub_category = 'Partial Feed Dispense') AS "partialFeedingN",
                COUNT(DISTINCT ma.device_id) FILTER (WHERE ma.category = 'Auger Slow' AND ma.sub_category = 'Partial Feed Dispense') AS "partialFeedingM",
                COUNT(*)                     FILTER (WHERE ma.category = 'Auger Stalled' AND ma.sub_category = 'Auger Motor Fault') AS "encoderN",
                COUNT(DISTINCT ma.device_id) FILTER (WHERE ma.category = 'Auger Stalled' AND ma.sub_category = 'Auger Motor Fault') AS "encoderM",
                COUNT(*)                     FILTER (WHERE ma.category = 'FDS Communication Fault' AND ma.sub_category = 'Communication Fault') AS "fdcCommN",
                COUNT(DISTINCT ma.device_id) FILTER (WHERE ma.category = 'FDS Communication Fault' AND ma.sub_category = 'Communication Fault') AS "fdcCommM",
                COUNT(*)                     FILTER (WHERE ${TOTAL_ISSUE_CONDITION}) AS "totalIssueN",
                COUNT(DISTINCT ma.device_id) FILTER (WHERE ${TOTAL_ISSUE_CONDITION}) AS "totalIssueM",
                array_agg(DISTINCT ma.device_id) FILTER (WHERE ${CAT_B_CONDITION}) AS "catBDeviceIds"
            FROM farm_windows fw
            JOIN iom.monitoring_alarms ma
                ON ma.farm_id = fw.farm_id
               AND ma.category IN (
                   'AX1 Restarted', 'FDS Restarted', 'Spinner Stopped',
                   'Auger Stalled', 'FDS Communication Fault', 'Auger Slow', 'Auger Stuck'
               )
               AND ma.alarm_occurred_at >= fw.start_ts
               AND ma.alarm_occurred_at <  fw.end_ts
            GROUP BY fw.farm_id
        `, [farmIds, starts, ends, SPINNER_OTHER_SUBCATEGORIES, AFC_WATCHDOG_SUBCATEGORIES]);
        for (const r of rows) {
            byFarmId.set(r.farmId, {
                fdcRestart: { n: Number(r.fdcRestartN), m: Number(r.fdcRestartM) },
                spinner: {
                    underCurrent: { n: Number(r.underCurrentN), m: Number(r.underCurrentM) },
                    underVoltage: { n: Number(r.underVoltageN), m: Number(r.underVoltageM) },
                    driveComm: { n: Number(r.driveCommN), m: Number(r.driveCommM) },
                    other: { n: Number(r.spinnerOtherN), m: Number(r.spinnerOtherM) },
                },
                auger: {
                    feedStuck: { n: Number(r.feedStuckN), m: Number(r.feedStuckM) },
                    partialFeeding: { n: Number(r.partialFeedingN), m: Number(r.partialFeedingM) },
                    encoder: { n: Number(r.encoderN), m: Number(r.encoderM) },
                },
                fdcComm: { n: Number(r.fdcCommN), m: Number(r.fdcCommM) },
                totalIssue: { count: Number(r.totalIssueN), devices: Number(r.totalIssueM) },
                catBDeviceIds: r.catBDeviceIds || [],
            });
        }
    } catch (err) {
        logger.error(`feeder-issues-source fdsAlarms query failed: ${err.message}`);
    }
    return byFarmId;
};

// ────────────────────────────────────────────────────────────────────────────
// catBDeviceDetails — per-device, per-category breakdown behind Cat B, the
// same idea as queryFeederReadingsMetrics's cat_a_device_detail CTE for Cat A.
// queryFdsAlarms/queryAfcRestartAlarms above only return farm-wide { n, m }
// buckets plus the flat catBDeviceIds union — neither carries which category
// each individual device landed in, which is what a durable per-device Cat B
// snapshot (mirroring iot.device_cycle_fail_reason_daily) needs. This re-scans
// the same alarm categories with a CASE expression mapping (category,
// sub_category) -> the same category_key strings used by
// CAT_B_BREAKDOWN_COLUMNS in workers/cron/feeder-issues-summary-whatsapp.js
// (minus afcPowerOn and spinnerUnderVoltage, neither of which is part of
// CAT_B_CONDITION), grouped by device+category for the count, with
// feederLocationId/pondName/locationName taken off each device's most
// recent matching alarm that day (device_latest_info, DISTINCT ON).
// Params: $4 = SPINNER_OTHER_SUBCATEGORIES, $5 = AFC_WATCHDOG_SUBCATEGORIES
// (same order as queryFdsAlarms).
// ────────────────────────────────────────────────────────────────────────────
const queryCatBDeviceDetails = async (farms, dateStr) => {
    const byFarmId = new Map();
    if (!farms.length) return byFarmId;

    const { farmIds, starts, ends } = buildFarmWindowArrays(farms, dateStr);

    try {
        const { rows } = await pool.query(`
            WITH farm_windows AS (
                SELECT * FROM UNNEST($1::text[], $2::timestamptz[], $3::timestamptz[]) AS w(farm_id, start_ts, end_ts)
            ),
            cat_b_alarms AS (
                SELECT
                    fw.farm_id, ma.device_id, ma.alarm_occurred_at,
                    ma.sensor_location_id, ma.pond_name, ma.sensor_location_name,
                    CASE
                        WHEN ma.category = 'AX1 Restarted' AND ma.sub_category = 'Exception / Panic' THEN 'afcException'
                        WHEN ma.category = 'AX1 Restarted' AND ma.sub_category = ANY($5::text[]) THEN 'afcWatchdog'
                        WHEN ma.category = 'FDS Restarted' AND ma.sub_category = 'FDS Restarted' THEN 'fdcRestart'
                        WHEN ma.category = 'Spinner Stopped' AND ma.sub_category = 'Spinner Motor Under Current Fault' THEN 'spinnerUnderCurrent'
                        WHEN ma.category = 'Spinner Stopped' AND ma.sub_category = 'Spinner Drive communcation Fault' THEN 'spinnerDriveComm'
                        WHEN ma.category = 'Spinner Stopped' AND ma.sub_category = ANY($4::text[]) THEN 'spinnerOther'
                        WHEN ma.category = 'Auger Stuck' AND ma.sub_category = 'Auger Stuck Fault' THEN 'augerFeedStuck'
                        WHEN ma.category = 'Auger Slow' AND ma.sub_category = 'Partial Feed Dispense' THEN 'augerPartialFeeding'
                        WHEN ma.category = 'Auger Stalled' AND ma.sub_category = 'Auger Motor Fault' THEN 'augerEncoder'
                        WHEN ma.category = 'FDS Communication Fault' AND ma.sub_category = 'Communication Fault' THEN 'fdcComm'
                    END AS category_key
                FROM farm_windows fw
                JOIN iom.monitoring_alarms ma
                    ON ma.farm_id = fw.farm_id
                   AND ma.alarm_occurred_at >= fw.start_ts
                   AND ma.alarm_occurred_at <  fw.end_ts
                   AND ma.category IN (
                       'AX1 Restarted', 'FDS Restarted', 'Spinner Stopped',
                       'Auger Stalled', 'FDS Communication Fault', 'Auger Slow', 'Auger Stuck'
                   )
            ),
            device_category_counts AS (
                SELECT farm_id, device_id, category_key, COUNT(*) AS occurrence_count
                FROM cat_b_alarms
                WHERE category_key IS NOT NULL
                GROUP BY farm_id, device_id, category_key
            ),
            device_latest_info AS (
                SELECT DISTINCT ON (farm_id, device_id) farm_id, device_id,
                       sensor_location_id, pond_name, sensor_location_name
                FROM cat_b_alarms
                WHERE category_key IS NOT NULL
                ORDER BY farm_id, device_id, alarm_occurred_at DESC
            )
            SELECT dcc.farm_id AS "farmId",
                   jsonb_agg(jsonb_build_object(
                       'deviceId', dcc.device_id,
                       'feederLocationId', dli.sensor_location_id,
                       'pondName', dli.pond_name,
                       'locationName', dli.sensor_location_name,
                       'categoryKey', dcc.category_key,
                       'count', dcc.occurrence_count
                   )) AS device_categories
            FROM device_category_counts dcc
            LEFT JOIN device_latest_info dli
                ON dli.farm_id = dcc.farm_id AND dli.device_id = dcc.device_id
            GROUP BY dcc.farm_id
        `, [farmIds, starts, ends, SPINNER_OTHER_SUBCATEGORIES, AFC_WATCHDOG_SUBCATEGORIES]);

        for (const r of rows) {
            // Flat {deviceId, categoryKey, count, ...} rows -> one entry per
            // device with a categories[] array, same folding shape as Cat A's
            // catADeviceDetails (queryFeederReadingsMetrics).
            const deviceDetailById = new Map();
            for (const dc of r.device_categories) {
                if (!deviceDetailById.has(dc.deviceId)) {
                    deviceDetailById.set(dc.deviceId, {
                        deviceId: dc.deviceId,
                        feederLocationId: dc.feederLocationId,
                        pondName: dc.pondName,
                        locationName: dc.locationName,
                        categories: [],
                    });
                }
                deviceDetailById.get(dc.deviceId).categories.push({
                    key: dc.categoryKey,
                    count: Number(dc.count),
                });
            }
            byFarmId.set(r.farmId, Array.from(deviceDetailById.values()));
        }
    } catch (err) {
        logger.error(`feeder-issues-source catBDeviceDetails query failed: ${err.message}`);
    }
    return byFarmId;
};

// ────────────────────────────────────────────────────────────────────────────
// catA / feed dispensed+expected — a different table (iot.feeder_readings,
// not iom.monitoring_alarms), but the same per-farm day-window convention
// (see buildFarmWindowArrays), compared against iot.feeder_readings.epoch_date
// (a timestamptz — see DML.sql) instead of alarm_occurred_at.
//
// Only Cat A below is scoped to failed_readings — readings_in_window rows
// with cycle_fail_reason > 0, excluding 104 (Spinner - Under-voltage, see
// enum.js CYCLE_FAIL_REASON), not every reading in the farm's day window.
// Feed dispensed/expected and Empty Alarm Devices are NOT scoped to
// failed_readings — both are computed from every reading in the window:
//   Cat A ("missed feeding cycle")  -> distinct devices within the farm's day
//                                      window, bucketed by the COUNT of each
//                                      device's failed_readings rows (not the
//                                      MAX of the cycles_failed column — that
//                                      column is a running counter that
//                                      accumulates across every fail reason
//                                      for the day, including the excluded
//                                      104/Under-voltage ones, so its peak
//                                      value can overstate a device's actual
//                                      count of counted failures; see the
//                                      device_cycles_failed_count comment) into
//                                      severity tiers:
//                                        count > 5          -> Super Critical
//                                        0 < count <= 5     -> Critical
//                                      getFeederIssuesSource adds a third
//                                      bucket, Offline (feeders offline the
//                                      whole day — see queryOfflineFeeders),
//                                      folded into Cat A there since an
//                                      offline-all-day device sends no
//                                      readings and so can never also land
//                                      in the count-based tiers.
//                                      Tiers are mutually exclusive/exhaustive,
//                                      so Cat A's total is just their sum.
//                                      catACycles is the bracketed total
//                                      alongside that count — the sum of
//                                      those same devices' own failed_readings
//                                      counts — same { n (count), m (sum) }
//                                      shape as Empty Alarm Devices below.
//   (D/E) / Error %                 -> today_dispensed_feed / today_expected_feed
//                                      are firmware-maintained running totals
//                                      (see migrations/add_feeder_new_packet_fields.sql)
//                                      that only increase through the day, so
//                                      each device's peak (MAX) value in the
//                                      window is its end-of-window total —
//                                      device_max_feed takes MAX per device,
//                                      summed across the farm's devices in
//                                      feed_totals. today_empty_cycles_feed
//                                      (feed metered out on empty cycles — same
//                                      running-total treatment) is carried as
//                                      its own column, emptyCyclesFeedKg;
//                                      Error % is computed against
//                                      (dispensed + empty-cycles feed) / expected. Stored in kg;
//                                      api/feeder-issues-summary.js converts to
//                                      tonnes (matching farm-wise-daily-summary
//                                      .js's formatFeedTonnes convention) and
//                                      computes Error % = (dispensed-expected)/expected*100.
// ────────────────────────────────────────────────────────────────────────────
const EMPTY_FEEDER_READINGS_METRICS = {
    catA: 0,
    catASeverity: { superCritical: 0, critical: 0 },
    catACycles: 0,
    catADeviceIds: [],
    catADeviceDetails: [],
    feedDispensedKg: 0,
    emptyCyclesFeedKg: 0,
    feedExpectedKg: 0,
    emptyAlarm: { n: 0, m: 0 },
    emptyHopperDetails: [],
};

// Returns { byFarmId, cycleFailReasonCounts }. cycleFailReasonCounts is
// computed in the same query (grouped by farm_id, cycle_fail_reason, then
// summed across farms in JS below) rather than as a separate query, so this
// function's single readings_in_window scan of iot.feeder_readings covers
// Cat A, feed totals, Empty Alarm Devices, AND the "Cycle Fail Reason
// Breakdown" chart's source — previously that breakdown ran its own
// independent full farm/day-window scan of the same hypertable
// (queryCycleFailReasonBreakdown), doubling the read cost of this request's
// biggest table for no benefit.
const queryFeederReadingsMetrics = async (farms, dateStr) => {
    const byFarmId = new Map();
    const cycleFailReasonCounts = {};
    if (!farms.length) return { byFarmId, cycleFailReasonCounts };

    const { farmIds, starts, ends } = buildFarmWindowArrays(farms, dateStr);
    const activeFeederLocationIds = farms.flatMap(f => f.activeFeederLocationIds || []);

    try {
        const { rows } = await pool.query(`
            WITH farm_windows AS (
                SELECT * FROM UNNEST($1::text[], $2::timestamptz[], $3::timestamptz[]) AS w(farm_id, start_ts, end_ts)
            ),
            readings_in_window AS (
                SELECT fr.farm_id, fr.device_id, fr.feeder_location_id, fr.epoch_date, fr.cycles_failed,
                       fr.today_dispensed_feed, fr.today_expected_feed, fr.today_empty_cycles_feed,
                       fr.empty_cycles, fr.cycle_fail_reason, fr.motor_type
                FROM iot.feeder_readings fr
                JOIN farm_windows fw
                    ON fr.farm_id = fw.farm_id
                   AND fr.epoch_date >= fw.start_ts
                   AND fr.epoch_date <  fw.end_ts
            ),
            -- Rows that actually represent a failed cycle: cycle_fail_reason > 0,
            -- excluding 104 (Spinner - Under-voltage — see enum.js
            -- CYCLE_FAIL_REASON), which is deliberately excluded from these
            -- counts the same way spinner.underVoltage is always 0 elsewhere
            -- in this file. Also scoped to active feeder locations ($4, from
            -- queryActiveFarms) — an Inactive feeder location's fail reasons
            -- don't count, matching Cat A's active-feeders denominator in
            -- api/feeder-issues-summary.js.
            failed_readings AS (
                SELECT * FROM readings_in_window
                WHERE cycle_fail_reason > 0 AND cycle_fail_reason <> 104
                  AND feeder_location_id = ANY($4::text[])
            ),
            device_max_feed AS (
                -- today_empty_cycles_feed is another firmware-maintained
                -- running total (feed the device metered out on cycles that
                -- turned out empty — see migrations/add_feeder_scan_and_hourly_fields.sql),
                -- taken as a per-device peak the same way as the other two.
                -- Kept as its own column (not folded into dispensed_kg) so the
                -- report can show it separately; Error % is computed against
                -- (dispensed + empty-cycles feed) / expected downstream.
                SELECT farm_id, device_id,
                       MAX(today_dispensed_feed) AS dispensed_kg,
                       COALESCE(MAX(today_empty_cycles_feed), 0) AS empty_cycles_feed_kg,
                       MAX(today_expected_feed) AS expected_kg
                FROM readings_in_window
                GROUP BY farm_id, device_id
            ),
            -- cycles_failed (the raw column) is a running counter that
            -- accumulates across ALL fail reasons for the day, not just the
            -- ones failed_readings keeps — so a device with e.g. 5 reason-104
            -- (excluded) readings followed by 1 reason-other reading would
            -- have MAX(cycles_failed) = 6 on that one qualifying row, wrongly
            -- landing it in Super Critical for what's really a single counted
            -- failure. Counting qualifying rows directly (COUNT(*) over
            -- failed_readings) sidesteps that: it only reflects readings with
            -- a counted (non-104) fail reason.
            device_cycles_failed_count AS (
                SELECT farm_id, device_id, COUNT(*) AS cycles_failed_count
                FROM failed_readings
                GROUP BY farm_id, device_id
            ),
            -- Per-device cycle_fail_reason breakdown for Cat A devices — same
            -- failed_readings source (so it stays consistent with cat_a's
            -- device set and 104 exclusion) grouped one level finer than
            -- cycle_fail_reason_by_farm below, so the WhatsApp report's
            -- "Cat A Devices" table can show each device's own reason mix
            -- instead of only the farm-wide totals. Reuses this query's
            -- single readings_in_window scan rather than a separate pass —
            -- this used to be its own query (queryCatADevicesForFarms) run
            -- alongside this one, but that meant scanning this request's
            -- biggest table twice for the same farm/day window, which alone
            -- accounted for most of getFeederIssuesSource's ~66s response
            -- time.
            device_reason_breakdown AS (
                SELECT farm_id, device_id, feeder_location_id, cycle_fail_reason,
                       COUNT(*) AS reason_count
                FROM failed_readings
                GROUP BY farm_id, device_id, feeder_location_id, cycle_fail_reason
            ),
            -- How long each device sat under a given cycle_fail_reason: a
            -- reading only reports the fault code AS OF that reading, so the
            -- time it was actually in that state is the gap until the NEXT
            -- reading (whatever it reports) tells us it changed — LEAD, over
            -- every reading in the window (not just failed_readings, since
            -- the gap after the LAST failed reading is only knowable from
            -- the next, possibly non-failing, reading that follows it).
            -- The final reading of the window has no next reading yet, so
            -- its gap is capped at the farm's own window end (fw.end_ts)
            -- rather than left open-ended.
            readings_with_next AS (
                SELECT farm_id, device_id, feeder_location_id, cycle_fail_reason, epoch_date,
                       LEAD(epoch_date) OVER (PARTITION BY farm_id, device_id ORDER BY epoch_date) AS next_epoch_date
                FROM readings_in_window
            ),
            device_reason_durations AS (
                SELECT rw.farm_id, rw.device_id, rw.feeder_location_id, rw.cycle_fail_reason,
                       SUM(EXTRACT(EPOCH FROM (COALESCE(rw.next_epoch_date, fw.end_ts) - rw.epoch_date))) AS duration_seconds
                FROM readings_with_next rw
                JOIN farm_windows fw ON fw.farm_id = rw.farm_id
                WHERE rw.cycle_fail_reason > 0 AND rw.cycle_fail_reason <> 104
                  AND rw.feeder_location_id = ANY($4::text[])
                GROUP BY rw.farm_id, rw.device_id, rw.feeder_location_id, rw.cycle_fail_reason
            ),
            -- motor_type (which hardware platform the FDC is running — see
            -- enum.js MOTOR_TYPE) is a device-level attribute, but a device
            -- can in principle report a different value across readings (a
            -- misdetection on one packet, a swapped controller mid-day), so
            -- rather than aggregating across the whole day this takes the
            -- value off each device's single most recent reading in the
            -- farm's window (readings_in_window, not failed_readings — the
            -- last reading overall, whether or not it happened to be a
            -- failure) as the device's current motor type.
            device_latest_motor_type AS (
                SELECT DISTINCT ON (farm_id, device_id) farm_id, device_id, feeder_location_id, motor_type
                FROM readings_in_window
                ORDER BY farm_id, device_id, epoch_date DESC
            ),
            cat_a_device_detail AS (
                SELECT drb.farm_id,
                       jsonb_agg(jsonb_build_object(
                           'deviceId', drb.device_id,
                           'feederLocationId', drb.feeder_location_id,
                           'reasonCode', drb.cycle_fail_reason,
                           'count', drb.reason_count,
                           'durationSeconds', COALESCE(drd.duration_seconds, 0),
                           'motorType', dlm.motor_type,
                           -- Device's own end-of-window dispensed / expected
                           -- feed (device_max_feed's per-device MAX, in kg) —
                           -- the Cat A Devices table shows this per row.
                           'dispensedKg', COALESCE(dmf.dispensed_kg, 0),
                           'expectedKg', COALESCE(dmf.expected_kg, 0)
                       )) AS device_reasons
                FROM device_reason_breakdown drb
                LEFT JOIN device_latest_motor_type dlm
                    ON dlm.farm_id = drb.farm_id AND dlm.device_id = drb.device_id
                LEFT JOIN device_max_feed dmf
                    ON dmf.farm_id = drb.farm_id AND dmf.device_id = drb.device_id
                LEFT JOIN device_reason_durations drd
                    ON drd.farm_id = drb.farm_id AND drd.device_id = drb.device_id
                   AND drd.feeder_location_id = drb.feeder_location_id
                   AND drd.cycle_fail_reason = drb.cycle_fail_reason
                GROUP BY drb.farm_id
            ),
            cat_a AS (
                SELECT farm_id,
                       COUNT(DISTINCT device_id) FILTER (WHERE cycles_failed_count > 5) AS super_critical_count,
                       COUNT(DISTINCT device_id) FILTER (WHERE cycles_failed_count > 0 AND cycles_failed_count <= 5) AS critical_count,
                       array_agg(DISTINCT device_id) FILTER (WHERE cycles_failed_count > 0) AS cat_a_device_ids,
                       COALESCE(SUM(cycles_failed_count) FILTER (WHERE cycles_failed_count > 0), 0) AS total_cycles_failed
                FROM device_cycles_failed_count
                GROUP BY farm_id
            ),
            feed_totals AS (
                SELECT farm_id,
                       SUM(dispensed_kg) AS dispensed_kg,
                       SUM(empty_cycles_feed_kg) AS empty_cycles_feed_kg,
                       SUM(expected_kg) AS expected_kg
                FROM device_max_feed
                GROUP BY farm_id
            ),
            -- A device counts as affected once its own daily peak (MAX)
            -- empty_cycles reading exceeds 3.
            device_fe_stats AS (
                SELECT r.farm_id, r.device_id,
                       MAX(r.empty_cycles) AS max_empty_cycles
                FROM readings_in_window r
                GROUP BY r.farm_id, r.device_id
            ),
            empty_feeder_alarms AS (
                SELECT farm_id,
                       COUNT(*) AS affected_devices,
                       COALESCE(SUM(max_empty_cycles), 0) AS total_empty_cycles
                FROM device_fe_stats
                WHERE max_empty_cycles > 3
                GROUP BY farm_id
            ),
            -- Per-device "Empty Hopper" detail behind empty_feeder_alarms —
            -- NOT an alarm/exception event (unlike Cat B's monitoring_alarms
            -- rows), just that device's own peak empty_cycles count, once it
            -- crosses the threshold — one entry per affected device, so that
            -- breakdown can be persisted durably (iot.device_empty_hopper_daily
            -- — see getFeederIssuesSource below and
            -- workers/cron/feeder-issues-summary-whatsapp.js's
            -- saveEmptyHoppersDaily), the same "count + who" pairing as
            -- catADeviceDetails/catBDeviceDetails. feederLocationId comes off
            -- device_latest_motor_type (that device's most recent reading in
            -- the window) rather than device_fe_stats itself, which only
            -- tracks the MAX empty_cycles value, not which reading it came from.
            empty_hopper_detail AS (
                SELECT dfs.farm_id,
                       jsonb_agg(jsonb_build_object(
                           'deviceId', dfs.device_id,
                           'feederLocationId', dlm.feeder_location_id,
                           'emptyCycles', dfs.max_empty_cycles
                       )) AS device_details
                FROM device_fe_stats dfs
                LEFT JOIN device_latest_motor_type dlm
                    ON dlm.farm_id = dfs.farm_id AND dlm.device_id = dfs.device_id
                WHERE dfs.max_empty_cycles > 3
                GROUP BY dfs.farm_id
            ),
            -- Per-farm packet counts (reason_count) and distinct affected
            -- feeders (reason_devices) per cycle_fail_reason code, sourced
            -- from failed_readings so it excludes code 0 ("No fault") and
            -- code 104 ("Spinner - Under-voltage", see enum.js
            -- CYCLE_FAIL_REASON) the same way Cat A does. The report only
            -- shows this fleet-wide — summed across farms in JS below (a
            -- device belongs to exactly one farm, so per-farm distinct-device
            -- sums are still the correct fleet-wide distinct count) — but
            -- computing it per-farm here lets it share this query's single
            -- readings_in_window scan instead of needing its own separate one.
            cycle_fail_reason_by_farm AS (
                SELECT farm_id, cycle_fail_reason,
                       COUNT(*) AS reason_count,
                       COUNT(DISTINCT device_id) AS reason_devices
                FROM failed_readings
                GROUP BY farm_id, cycle_fail_reason
            ),
            cycle_fail_reason_agg AS (
                SELECT farm_id,
                       jsonb_object_agg(
                           cycle_fail_reason::text,
                           jsonb_build_object('count', reason_count, 'devices', reason_devices)
                       ) AS reason_counts
                FROM cycle_fail_reason_by_farm
                GROUP BY farm_id
            )
            SELECT
                fw.farm_id AS "farmId",
                COALESCE(ca.super_critical_count, 0) AS "catASuperCriticalCount",
                COALESCE(ca.critical_count, 0) AS "catACriticalCount",
                COALESCE(ca.cat_a_device_ids, ARRAY[]::text[]) AS "catADeviceIds",
                COALESCE(ca.total_cycles_failed, 0) AS "catATotalCyclesFailed",
                COALESCE(ft.dispensed_kg, 0) AS "dispensedKg",
                COALESCE(ft.empty_cycles_feed_kg, 0) AS "emptyCyclesFeedKg",
                COALESCE(ft.expected_kg, 0) AS "expectedKg",
                COALESCE(efa.affected_devices, 0) AS "emptyAlarmDevices",
                COALESCE(efa.total_empty_cycles, 0) AS "emptyAlarmCycles",
                COALESCE(cfr.reason_counts, '{}'::jsonb) AS "cycleFailReasonCounts",
                COALESCE(cad.device_reasons, '[]'::jsonb) AS "catADeviceReasons",
                COALESCE(ehd.device_details, '[]'::jsonb) AS "emptyHopperDetails"
            FROM farm_windows fw
            LEFT JOIN cat_a ca ON ca.farm_id = fw.farm_id
            LEFT JOIN feed_totals ft ON ft.farm_id = fw.farm_id
            LEFT JOIN empty_feeder_alarms efa ON efa.farm_id = fw.farm_id
            LEFT JOIN cycle_fail_reason_agg cfr ON cfr.farm_id = fw.farm_id
            LEFT JOIN cat_a_device_detail cad ON cad.farm_id = fw.farm_id
            LEFT JOIN empty_hopper_detail ehd ON ehd.farm_id = fw.farm_id
        `, [farmIds, starts, ends, activeFeederLocationIds]);
        for (const r of rows) {
            const superCritical = Number(r.catASuperCriticalCount);
            const critical = Number(r.catACriticalCount);

            // Flat {deviceId, feederLocationId, reasonCode, count,
            // durationSeconds} rows -> one entry per device, each with its
            // own reasons array.
            const deviceDetailById = new Map();
            for (const dr of r.catADeviceReasons) {
                if (!deviceDetailById.has(dr.deviceId)) {
                    deviceDetailById.set(dr.deviceId, {
                        deviceId: dr.deviceId,
                        feederLocationId: dr.feederLocationId,
                        motorType: Number(dr.motorType) || 0,
                        motorTypeLabel: MOTOR_TYPE[Number(dr.motorType) || 0] || `Unknown (${dr.motorType})`,
                        dispensedKg: Number(dr.dispensedKg) || 0,
                        expectedKg: Number(dr.expectedKg) || 0,
                        reasons: [],
                    });
                }
                deviceDetailById.get(dr.deviceId).reasons.push({
                    code: Number(dr.reasonCode),
                    label: CYCLE_FAIL_REASON[dr.reasonCode] || `Unknown (${dr.reasonCode})`,
                    count: Number(dr.count),
                    durationSeconds: Math.round(Number(dr.durationSeconds) || 0),
                });
            }
            const catADeviceDetails = Array.from(deviceDetailById.values()).map(d => ({
                ...d,
                reasons: [...d.reasons].sort((a, b) => b.count - a.count),
                totalCount: d.reasons.reduce((sum, reason) => sum + reason.count, 0),
            }));

            // Flat {deviceId, feederLocationId, emptyCycles} rows behind the
            // Empty Alarm Devices count — one entry per affected device. Not
            // an alarm/exception event itself (unlike Cat B) — "empty hopper"
            // is just that device's own peak empty_cycles count.
            const emptyHopperDetails = (r.emptyHopperDetails || []).map(d => ({
                deviceId: d.deviceId,
                feederLocationId: d.feederLocationId,
                emptyCycles: Number(d.emptyCycles) || 0,
            }));

            byFarmId.set(r.farmId, {
                catA: superCritical + critical,
                catASeverity: { superCritical, critical },
                catACycles: Number(r.catATotalCyclesFailed),
                catADeviceIds: r.catADeviceIds || [],
                catADeviceDetails,
                feedDispensedKg: Number(r.dispensedKg),
                emptyCyclesFeedKg: Number(r.emptyCyclesFeedKg),
                feedExpectedKg: Number(r.expectedKg),
                emptyAlarm: { n: Number(r.emptyAlarmDevices), m: Number(r.emptyAlarmCycles) },
                emptyHopperDetails,
            });
            for (const [code, reason] of Object.entries(r.cycleFailReasonCounts)) {
                cycleFailReasonCounts[code] = {
                    label: CYCLE_FAIL_REASON[code] || `Unknown (${code})`,
                    count: (cycleFailReasonCounts[code]?.count ?? 0) + Number(reason.count),
                    devices: (cycleFailReasonCounts[code]?.devices ?? 0) + Number(reason.devices),
                };
            }
        }
    } catch (err) {
        logger.error(`feeder-issues-source feederReadingsMetrics query failed: ${err.message}`);
    }
    return { byFarmId, cycleFailReasonCounts };
};

// "Offline" column — a feeder counts as offline if it had a routine mode
// assigned for the day (live_feed.feeder_running_mode has a job scheduled
// for it, i.e. it was expected to run) AND iot.feeder_sessions shows it was
// offline for the feeder's *entire* farm-day window: a session that went
// offline before the window's start_ts and either hasn't come back yet
// (came_online_at IS NULL, is_ongoing) or came back after the window's
// end_ts. feeder_running_mode.date is a plain DATE column (the farm's
// logical day at scheduling time) matched directly against dateStr, but
// feeder_sessions.went_offline_at/came_online_at are TIMESTAMPTZ, so those
// need the same per-farm timezone/resetTime day-window as the
// iot.feeder_readings-based queries above (see buildFarmWindowArrays).
const queryOfflineFeeders = async (farms, dateStr) => {
    const byFarmId = new Map();
    if (!farms.length) return byFarmId;

    const { farmIds, starts, ends } = buildFarmWindowArrays(farms, dateStr);

    try {
        const { rows } = await pool.query(`
            WITH farm_windows AS (
                SELECT * FROM UNNEST($1::text[], $2::timestamptz[], $3::timestamptz[]) AS w(farm_id, start_ts, end_ts)
            ),
            scheduled_feeders AS (
                SELECT DISTINCT frm.farm_id, frm.feeder_location_id
                FROM live_feed.feeder_running_mode frm
                JOIN farm_windows fw ON fw.farm_id = frm.farm_id
                WHERE frm.date = $4::date
            ),
            offline_all_day AS (
                SELECT DISTINCT sf.farm_id, sf.feeder_location_id
                FROM scheduled_feeders sf
                JOIN farm_windows fw ON fw.farm_id = sf.farm_id
                JOIN iot.feeder_sessions fs
                    ON fs.feeder_location_id = sf.feeder_location_id
                   AND fs.went_offline_at < fw.start_ts
                   AND (fs.came_online_at IS NULL OR fs.came_online_at > fw.end_ts)
            )
            SELECT sf.farm_id AS "farmId",
                   COUNT(*) FILTER (WHERE oad.feeder_location_id IS NOT NULL) AS "offlineCount"
            FROM scheduled_feeders sf
            LEFT JOIN offline_all_day oad
                ON oad.feeder_location_id = sf.feeder_location_id AND oad.farm_id = sf.farm_id
            GROUP BY sf.farm_id
        `, [farmIds, starts, ends, dateStr]);
        for (const r of rows) {
            byFarmId.set(r.farmId, Number(r.offlineCount));
        }
    } catch (err) {
        logger.error(`feeder-issues-source offlineFeeders query failed: ${err.message}`);
    }
    return byFarmId;
};

// "Feeders Fed" column — count of distinct feeder_location_id per farm whose
// dispensed_feed summed to more than 0 that day, from
// iot.feeder_readings_timewise_agg_sync (a synced copy of
// iot.feeder_readings_timewise_agg — see workers/cron/feeder-timewise-agg-sync.js
// — one row per farm/pond/feeder/mode/slot). Unlike the iot.feeder_readings /
// iom.monitoring_alarms queries above, this table's `date` column is matched
// directly against dateStr (same plain-DATE convention as
// live_feed.feeder_running_mode.date in queryOfflineFeeders) rather than a
// per-farm timezone/resetTime window, so no farm_windows join is needed here.
const queryFeedersFed = async (farms, dateStr) => {
    const byFarmId = new Map();
    if (!farms.length) return byFarmId;

    const farmIds = farms.map(f => f.farmId);

    try {
        const { rows } = await pool.query(`
            WITH feeder_totals AS (
                SELECT farm_id, feeder_location_id, SUM(dispensed_feed) AS total_dispensed
                FROM iot.feeder_readings_timewise_agg_sync
                WHERE farm_id = ANY($1::text[])
                  AND date = $2::date
                GROUP BY farm_id, feeder_location_id
            )
            SELECT farm_id AS "farmId", COUNT(*) AS "fedCount"
            FROM feeder_totals
            WHERE total_dispensed > 0
            GROUP BY farm_id
        `, [farmIds, dateStr]);
        for (const r of rows) {
            byFarmId.set(r.farmId, Number(r.fedCount));
        }
    } catch (err) {
        logger.error(`feeder-issues-source feedersFed query failed: ${err.message}`);
    }
    return byFarmId;
};

// ────────────────────────────────────────────────────────────────────────────
// Handler — returns { farms, cycleFailReasonCounts }: farms is the list of
// active farms with their column data; cycleFailReasonCounts is this
// server's fleet-wide (not per-farm) "Cycle Fail Reason Breakdown" pie-chart
// source (see queryFeederReadingsMetrics above).
// ────────────────────────────────────────────────────────────────────────────
const getFeederIssuesSource = async (req, res) => {
    try {
        const date = ISO_DATE.test(req.query?.date || '') ? req.query.date : todayUtc();

        const activeFarms = filterByFarmName(await queryActiveFarms(), 'farmName');
        const [afcByFarmId, fdsByFarmId, feederReadingsResult, offlineByFarmId, feedersFedByFarmId, catBDeviceDetailsByFarmId] = await Promise.all([
            queryAfcRestartAlarms(activeFarms, date),
            queryFdsAlarms(activeFarms, date),
            queryFeederReadingsMetrics(activeFarms, date),
            queryOfflineFeeders(activeFarms, date),
            queryFeedersFed(activeFarms, date),
            queryCatBDeviceDetails(activeFarms, date),
        ]);
        const { byFarmId: feederReadingsByFarmId, cycleFailReasonCounts } = feederReadingsResult;

        // Only now that the Cat A device set AND the Empty Hopper device set
        // are known (queryFeederReadingsMetrics's catADeviceDetails /
        // emptyHopperDetails, above), resolve pond/location/deviceId
        // names for exactly those locations in one batched Neo4j lookup —
        // same convention as getCatADevices, just fleet-wide, and shared
        // across both lists rather than two separate lookups. Bounded with
        // its own timeout and degrades to unresolved names (locationName/
        // pondName/deviceId null) rather than failing the request, same
        // catch-and-continue convention as every other query in this file.
        const allFeederLocationIds = new Set();
        for (const feederReadings of feederReadingsByFarmId.values()) {
            for (const d of feederReadings.catADeviceDetails || []) {
                if (d.feederLocationId) allFeederLocationIds.add(d.feederLocationId);
            }
            for (const d of feederReadings.emptyHopperDetails || []) {
                if (d.feederLocationId) allFeederLocationIds.add(d.feederLocationId);
            }
        }
        const FEEDER_LOCATION_NAMES_TIMEOUT_MS = 15000;
        let feederLocationDetails = [];
        if (allFeederLocationIds.size) {
            try {
                feederLocationDetails = await Promise.race([
                    getFeederDetailsByLocationsIdsFromDB(Array.from(allFeederLocationIds)),
                    new Promise((_, reject) => setTimeout(
                        () => reject(new Error(`timed out after ${FEEDER_LOCATION_NAMES_TIMEOUT_MS}ms`)),
                        FEEDER_LOCATION_NAMES_TIMEOUT_MS,
                    )),
                ]);
            } catch (err) {
                logger.error(`feeder-issues-source feederLocationDetails lookup failed: ${err.message}`);
            }
        }
        const detailsByCatADeviceLocationId = new Map(feederLocationDetails.map(d => [d.locationId, d]));

        const activeFarmsWithAfc = activeFarms.map(({ activeFeederLocationIds, ...farm }) => {
            const fds = fdsByFarmId.get(farm.farmId) || EMPTY_FDS_BUCKETS;
            const feederReadings = feederReadingsByFarmId.get(farm.farmId) || EMPTY_FEEDER_READINGS_METRICS;
            const { catBDeviceIds, ...fdsRest } = fds;
            const { catADeviceIds, ...feederReadingsRest } = feederReadings;
            const catB = catBDeviceIds.length;
            // Offline feeders (scheduled but offline the whole day — see
            // queryOfflineFeeders) fold into Cat A as their own severity
            // bucket: an offline-all-day device sends no readings that day,
            // so it can't also have a cycles_failed reading — there's no
            // overlap with the superCritical/critical buckets to exclude.
            const offline = offlineByFarmId.get(farm.farmId) ?? 0;
            const feedersFed = feedersFedByFarmId.get(farm.farmId) ?? 0;
            const catADeviceDetails = (feederReadingsRest.catADeviceDetails || []).map(d => {
                const detail = detailsByCatADeviceLocationId.get(d.feederLocationId);
                return {
                    ...d,
                    locationName: detail?.locationName ?? null,
                    pondName: detail?.pondName ?? null,
                };
            });
            // Per-device Empty Hopper detail (see empty_hopper_detail in
            // queryFeederReadingsMetrics) resolved with pond/location names —
            // NOT an alarm/exception event (unlike Cat B), just that device's
            // own peak empty_cycles count — durably persisted by
            // workers/cron/feeder-issues-summary-whatsapp.js's
            // saveEmptyHoppersDaily into iot.device_empty_hopper_daily,
            // the same "count + who" pairing as catADeviceDetails/catBDeviceDetails.
            const emptyHopperDetails = (feederReadingsRest.emptyHopperDetails || []).map(d => {
                const detail = detailsByCatADeviceLocationId.get(d.feederLocationId);
                return {
                    ...d,
                    locationName: detail?.locationName ?? null,
                    pondName: detail?.pondName ?? null,
                };
            });
            return {
                ...farm,
                // Which dashboard server this farm's Neo4j record lives on —
                // matches support.farms.server_name (see migrations/add_server_name_to_farms.sql).
                // Carried through the merge in api/feeder-issues-summary.js
                // so consumers can tag each row.
                serverName: process.env.SERVER_NAME || null,
                afc: afcByFarmId.get(farm.farmId) || EMPTY_AFC_BUCKETS,
                ...fdsRest,
                ...feederReadingsRest,
                catA: feederReadingsRest.catA + offline,
                catASeverity: { ...feederReadingsRest.catASeverity, offline },
                catADeviceDetails,
                catB,
                // Per-device, per-category Cat B breakdown (see
                // queryCatBDeviceDetails) — not yet excluded against catA's
                // device set here (this endpoint has no notion of "excluded",
                // it just reports what matched); that exclusion is applied
                // downstream, once, in api/feeder-issues-daily.js's
                // /cat-b-devices read handler.
                catBDeviceDetails: catBDeviceDetailsByFarmId.get(farm.farmId) || [],
                emptyHopperDetails,
                offline,
                feedersFed,
            };
        });

        return res.status(200).json({ farms: activeFarmsWithAfc, cycleFailReasonCounts });
    } catch (err) {
        logger.error(`getFeederIssuesSource failed: ${err.message}`);
        return res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
};

feederIssuesSourceRouter.get('/feeder-issues-source', getFeederIssuesSource);
