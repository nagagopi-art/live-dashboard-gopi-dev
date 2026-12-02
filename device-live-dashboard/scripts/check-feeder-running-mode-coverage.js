/**
 * scripts/check-feeder-running-mode-coverage.js
 *
 * For one or more ponds (default: every pond that has a routine today),
 * checks whether TODAY's *latest* live_feed.routine_template_daily row(s)
 * have a matching live_feed.feeder_running_mode row for every active
 * feeder they cover.
 *
 * A pond runs at either POND level (one routine for the whole pond,
 * zone_id NULL) or ZONE level (each zone under the pond has its own
 * routine_template_daily row, inserted independently — see
 * processDailyFeederRoutineV2 in workers/cron/process_dialy_routine_templates_v2.js,
 * which loops routine_template rows one per pond-or-zone). So "latest for
 * a pond" isn't a single row when the pond is zone-level: it's the latest
 * row *per zone*. getLatestRoutineTemplateDailyRows below returns one row
 * per distinct zone_id (NULLs collapsed into a single "pond-level" group
 * via COALESCE) using DISTINCT ON, so a zone-level pond is checked
 * zone-by-zone and a pond-level pond is checked once.
 *
 * "Active feeders" is the same Neo4j FeederLocation set the daily-routine
 * pipeline itself uses (getActiveFeeders in
 * interfaces/db/live_feed/routine-template-daily.js — see
 * insertFeederRunningModeBulk in process_dialy_routine_templates_v2.js),
 * so this reports exactly the divergence that pipeline is supposed to
 * prevent: a feeder that's active in the graph but has no (or a stale)
 * feeder_running_mode row for today.
 *
 * "Latest" per scope matters because a pond/zone's routine can be
 * edited/switched more than once a day (createSwitchedModeSingleSlotToDB,
 * updateDailyRoutineTemplateInDB, etc.) — each inserts a new
 * routine_template_daily row rather than mutating the old one, so only the
 * most recent row's id is the one feeder_running_mode.routine_template_daily_id
 * should currently point to.
 *
 * Usage:
 *   node scripts/check-feeder-running-mode-coverage.js [pondId[,pondId...]|all] [YYYY-MM-DD]
 *   (no pond arg, or "all", checks every pond with a routine on that date;
 *   date defaults to today, UTC)
 */

import 'dotenv/config';
import { pool } from '../interfaces/db/db_context.js';
import { getActiveFeeders } from '../interfaces/db/live_feed/routine-template-daily.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const todayUtc = () => new Date().toISOString().slice(0, 10);

const getPondIdsWithRoutineToday = async (dateStr) => {
    const { rows } = await pool.query(
        `SELECT DISTINCT pond_id
         FROM live_feed.routine_template_daily
         WHERE routine_date = $1::date AND is_soft_deleted = FALSE
         ORDER BY pond_id`,
        [dateStr],
    );
    return rows.map(r => r.pond_id);
};

// One row per distinct zone_id under this pond (pond-level rows, where
// zone_id is NULL, collapse into a single group via COALESCE) — the latest
// by created_at within each group.
const getLatestRoutineTemplateDailyRows = async (pondId, dateStr) => {
    const { rows } = await pool.query(
        `SELECT DISTINCT ON (COALESCE(zone_id, ''))
                id, pond_id, pond_name, zone_id, zone_name, level, mode, farm_id
         FROM live_feed.routine_template_daily
         WHERE pond_id = $1 AND routine_date = $2::date AND is_soft_deleted = FALSE
         ORDER BY COALESCE(zone_id, ''), created_at DESC, id DESC`,
        [pondId, dateStr],
    );
    return rows;
};

const getFeederRunningModeByLocationIds = async (feederLocationIds, dateStr) => {
    if (!feederLocationIds.length) return [];
    const { rows } = await pool.query(
        `SELECT feeder_location_id, routine_template_daily_id, mode, updated_at
         FROM live_feed.feeder_running_mode
         WHERE feeder_location_id = ANY($1) AND date = $2::date`,
        [feederLocationIds, dateStr],
    );
    return rows;
};

const checkScope = async (pondId, rtd, dateStr) => {
    const scopeLabel = rtd.zone_id
        ? `Zone ${rtd.zone_id}${rtd.zone_name ? ` (${rtd.zone_name})` : ''}`
        : 'Pond-level';
    console.log(`  --- ${scopeLabel}: routine_template_daily id=${rtd.id}, level=${rtd.level}, mode=${rtd.mode} ---`);

    const activeFeeders = await getActiveFeeders(pondId, rtd.zone_id, rtd.level);
    if (!activeFeeders.length) {
        console.log(`    No active feeders found in Neo4j for this scope — nothing to check.`);
        return { active: 0, ok: 0, missing: 0, stale: 0 };
    }

    const feederLocationIds = activeFeeders.map(f => f.feederLocationId);
    const runningModeRows = await getFeederRunningModeByLocationIds(feederLocationIds, dateStr);
    const runningModeByLocationId = new Map(runningModeRows.map(r => [r.feeder_location_id, r]));

    const missing = [];
    const stale = [];
    let ok = 0;

    for (const feeder of activeFeeders) {
        const frm = runningModeByLocationId.get(feeder.feederLocationId);
        if (!frm) {
            missing.push(feeder);
        } else if (frm.routine_template_daily_id !== rtd.id) {
            stale.push({ feeder, frm });
        } else {
            ok++;
        }
    }

    console.log(`    Active feeders: ${activeFeeders.length}  |  In sync: ${ok}  |  Missing: ${missing.length}  |  Stale: ${stale.length}`);

    if (missing.length) {
        console.log(`    MISSING (active feeder, no feeder_running_mode row today):`);
        for (const f of missing) console.log(`      - ${f.feederLocationId}${f.feederLocationName ? ` (${f.feederLocationName})` : ''}`);
    }

    if (stale.length) {
        console.log(`    STALE (feeder_running_mode still points at an older routine_template_daily):`);
        for (const { feeder, frm } of stale) {
            console.log(`      - ${feeder.feederLocationId}${feeder.feederLocationName ? ` (${feeder.feederLocationName})` : ''}: has routine_template_daily_id=${frm.routine_template_daily_id}, mode=${frm.mode}, expected id=${rtd.id}`);
        }
    }

    if (!missing.length && !stale.length) {
        console.log(`    OK — every active feeder in this scope is in sync.`);
    }

    return { active: activeFeeders.length, ok, missing: missing.length, stale: stale.length };
};

const checkPond = async (pondId, dateStr) => {
    console.log(`\n=== Pond ${pondId} (${dateStr}) ===`);

    const rtdRows = await getLatestRoutineTemplateDailyRows(pondId, dateStr);
    if (!rtdRows.length) {
        console.log(`  No routine_template_daily found for this pond/date.`);
        return { active: 0, ok: 0, missing: 0, stale: 0 };
    }

    const totals = { active: 0, ok: 0, missing: 0, stale: 0 };
    for (const rtd of rtdRows) {
        const result = await checkScope(pondId, rtd, dateStr);
        totals.active += result.active;
        totals.ok += result.ok;
        totals.missing += result.missing;
        totals.stale += result.stale;
    }
    return totals;
};

const run = async () => {
    let [arg1, arg2] = process.argv.slice(2);
    let pondArg = arg1;
    let dateArg = arg2;
    // A single bare date arg (no pond) means "all ponds, this date".
    if (arg1 && DATE_RE.test(arg1) && !arg2) {
        dateArg = arg1;
        pondArg = undefined;
    }

    const dateStr = dateArg || todayUtc();
    const pondIds = (!pondArg || pondArg.toLowerCase() === 'all')
        ? await getPondIdsWithRoutineToday(dateStr)
        : pondArg.split(',').map(s => s.trim()).filter(Boolean);

    if (!pondIds.length) {
        console.log(`No ponds with a routine_template_daily for ${dateStr}.`);
        return;
    }

    console.log(`Checking ${pondIds.length} pond(s) for ${dateStr}...`);

    const grandTotals = { active: 0, ok: 0, missing: 0, stale: 0 };
    let pondsFailed = 0;
    for (const pondId of pondIds) {
        try {
            const totals = await checkPond(pondId, dateStr);
            grandTotals.active += totals.active;
            grandTotals.ok += totals.ok;
            grandTotals.missing += totals.missing;
            grandTotals.stale += totals.stale;
        } catch (err) {
            console.error(`  ERROR checking pond ${pondId}: ${err.message}`);
            pondsFailed++;
        }
    }

    console.log(`\n=== Summary (${dateStr}) ===`);
    console.log(`Ponds checked: ${pondIds.length}${pondsFailed ? ` (${pondsFailed} failed)` : ''}  |  Active feeders: ${grandTotals.active}  |  In sync: ${grandTotals.ok}  |  Missing: ${grandTotals.missing}  |  Stale: ${grandTotals.stale}`);
};

// run()
//     .then(() => process.exit(0))
//     .catch((err) => {
//         console.error('Script failed:', err);
//         process.exit(1);
//     });
