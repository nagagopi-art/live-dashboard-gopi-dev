/**
 * scripts/feeder-hopper-status-daily.js
 *
 * Manual/backfill CLI for the Feeder Hopper Status job -- see
 * workers/cron/feeder-hopper-status-daily.js (computeFeederHopperStatusDaily)
 * for what it actually computes and how "end of day" is determined; this
 * file is just the argv-parsing wrapper around it, same split as
 * scripts/backfill-device-cycle-fail-reason-daily.js around
 * generateFeederIssuesSummaryImage. The recurring job itself runs from
 * workers/cron.js on every server, unattended.
 *
 * Usage:
 *   node scripts/feeder-hopper-status-daily.js                  (yesterday, all active farms)
 *   node scripts/feeder-hopper-status-daily.js --date=2026-09-22
 *   node scripts/feeder-hopper-status-daily.js --days=7          (last 7 days, ending yesterday)
 *   node scripts/feeder-hopper-status-daily.js --farm-id=<id> --date=2026-09-22
 */

import 'dotenv/config';
import { pool } from '../interfaces/db/db_context.js';
import { driver } from '../interfaces/db/neo4j_context.js';
import { computeFeederHopperStatusDaily, yesterdayUtc } from '../workers/cron/feeder-hopper-status-daily.js';

const parseArgs = (argv) => {
    const args = {};
    for (const raw of argv) {
        if (!raw.startsWith('--')) continue;
        const [key, val] = raw.slice(2).split('=');
        args[key] = val === undefined ? true : val;
    }
    return args;
};

// `dateStr` is a plain calendar-date label (not tied to any timezone) --
// step it by `n` calendar days without going through local/UTC wall-clock
// parsing quirks.
const shiftDateStr = (dateStr, n) => {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

const main = async () => {
    const args = parseArgs(process.argv.slice(2));
    const days = args.days ? parseInt(args.days, 10) : 1;
    const endDate = args.date || yesterdayUtc();

    const dateStrs = [];
    for (let i = days - 1; i >= 0; i--) {
        dateStrs.push(shiftDateStr(endDate, -i));
    }

    for (const dateStr of dateStrs) {
        try {
            const saved = await computeFeederHopperStatusDaily(dateStr, { farmId: args['farm-id'] });
            console.log(`${dateStr}: saved ${saved} feeder rows -> iot.feeder_hopper_status_daily`);
        } catch (error) {
            console.error(`${dateStr}: failed -- ${error.message}`);
            process.exitCode = 1;
        }
    }
};

// main()
//     .catch((error) => {
//         console.error(error);
//         process.exitCode = 1;
//     })
//     .finally(async () => {
//         await driver.close();
//         await pool.end();
//     });
