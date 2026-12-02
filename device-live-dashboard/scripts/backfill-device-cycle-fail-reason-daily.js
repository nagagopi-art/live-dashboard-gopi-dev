/**
 * scripts/backfill-device-cycle-fail-reason-daily.js
 *
 * One-off backfill: replays the "Category-A Devices — Cycle Fail Reasons"
 * breakdown (see workers/cron/feeder-issues-summary-whatsapp.js) for a range
 * of past dates into iot.device_cycle_fail_reason_daily (see
 * migrations/device_cycle_fail_reason_daily.sql), so dates that already had
 * a WhatsApp report sent — but predate that table's persistence step — get
 * captured too, as long as iot.feeder_readings still has the raw readings
 * for those dates.
 *
 * Calls generateFeederIssuesSummaryImage(date, { saveOnly: true }) per date,
 * which persists the breakdown but skips the Puppeteer render + WhatsApp
 * send — so re-running this never re-sends old reports. The insert is an
 * upsert keyed on (report_date, farm_id, device_id, reason_code), so it's
 * safe to re-run the same window more than once.
 *
 * Usage:
 *   node scripts/backfill-device-cycle-fail-reason-daily.js
 *   (override window with env vars BACKFILL_START_DATE / BACKFILL_END_DATE,
 *   both YYYY-MM-DD, inclusive)
 */

import 'dotenv/config';
import { generateFeederIssuesSummaryImage } from '../workers/cron/feeder-issues-summary-whatsapp.js';

const START_DATE = process.env.BACKFILL_START_DATE || '2026-08-01';
const END_DATE = process.env.BACKFILL_END_DATE || '2026-08-23';

const nextDateStr = (dateStr) => {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
};

async function backfill() {
    console.log('=== device_cycle_fail_reason_daily backfill ===');
    console.log(`    Window : ${START_DATE} -> ${END_DATE} (inclusive)`);

    let date = START_DATE;
    let totalDevices = 0;
    let totalFailed = 0;

    while (date <= END_DATE) {
        try {
            const result = await generateFeederIssuesSummaryImage(date, { saveOnly: true });
            console.log(`  [${date}] saved ${result.devices} device(s)`);
            totalDevices += result.devices;
        } catch (err) {
            console.error(`  [${date}] FAILED: ${err.message}`);
            totalFailed++;
        }
        date = nextDateStr(date);
    }

    console.log(`\nBackfill complete: ${totalDevices} device-rows saved across the window, ${totalFailed} date(s) failed.`);
}

// backfill().catch((err) => {
//     console.error('\nBackfill failed:', err.message);
//     console.error(err);
//     process.exit(1);
// });
