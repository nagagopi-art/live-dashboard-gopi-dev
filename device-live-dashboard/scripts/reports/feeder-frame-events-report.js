import 'dotenv/config';
import path from 'path';
import fs from 'fs';
import ExcelJS from 'exceljs';
import { DateTime } from 'luxon';
import { driver } from '../../interfaces/db/neo4j_context.js';
import { pool } from '../../interfaces/db/db_context.js';
import { logger } from '../../interfaces/logger.js';
import { TRACKED_METRICS, fetchFeederFrameEventsReportData } from './lib/feeder-frame-events-data.js';

const HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE1E0D9' } };

function parseArgs(argv) {
    const args = {};
    for (const arg of argv) {
        const match = arg.match(/^--([^=]+)(?:=(.*))?$/);
        if (match) args[match[1]] = match[2] ?? true;
    }
    return args;
}

function resolveRange(args) {
    const timezone = args.timezone || 'America/Guayaquil';
    let startUtc, endUtc, labelStart, labelEnd;

    if (args.start || args.end) {
        if (!args.start || !args.end) {
            throw new Error('Both --start and --end must be provided together');
        }
        const startDt = DateTime.fromISO(args.start, { zone: timezone }).startOf('day');
        const endDt = DateTime.fromISO(args.end, { zone: timezone }).startOf('day').plus({ days: 1 });
        if (!startDt.isValid || !endDt.isValid) {
            throw new Error(`Invalid --start/--end date (expected YYYY-MM-DD): ${startDt.invalidExplanation || endDt.invalidExplanation}`);
        }
        startUtc = startDt.toUTC().toJSDate();
        endUtc = endDt.toUTC().toJSDate();
        labelStart = args.start;
        labelEnd = args.end;
    } else {
        // Default window: start of month, (months-1) months back, through today (inclusive).
        // E.g. months=2 run on 2026-07-30 -> 2026-06-01 .. 2026-07-30.
        const months = Number(args.months || 2);
        const todayStart = DateTime.now().setZone(timezone).startOf('day');
        const endDt = todayStart.plus({ days: 1 });
        const startDt = todayStart.startOf('month').minus({ months: months - 1 });
        startUtc = startDt.toUTC().toJSDate();
        endUtc = endDt.toUTC().toJSDate();
        labelStart = startDt.toFormat('yyyy-LL-dd');
        labelEnd = todayStart.toFormat('yyyy-LL-dd');
    }

    return { startUtc, endUtc, labelStart, labelEnd, timezone };
}

function buildSummarySheet(workbook, summary) {
    const sheet = workbook.addWorksheet('Summary');
    sheet.columns = [
        { header: 'Date', key: 'date', width: 14 },
        ...TRACKED_METRICS.flatMap(m => ([
            { header: `Feeders with ${m.label}`, key: `${m.key}Feeders`, width: 24 },
            { header: `Total ${m.label} Events`, key: `${m.key}Total`, width: 22 },
        ])),
    ];
    sheet.getRow(1).font = { bold: true };
    sheet.getRow(1).eachCell(c => { c.fill = HEADER_FILL; });

    for (const { date, metrics } of summary) {
        const row = { date };
        for (const m of TRACKED_METRICS) {
            row[`${m.key}Feeders`] = metrics[m.key].feeders;
            row[`${m.key}Total`] = metrics[m.key].total;
        }
        sheet.addRow(row);
    }
}

function buildDaySheet(workbook, day, feeders) {
    const sheet = workbook.addWorksheet(day);
    sheet.columns = [
        { key: 'deviceId', width: 20 },
        { key: 'feederName', width: 20 },
        { key: 'location', width: 24 },
        { key: 'pond', width: 20 },
        { key: 'farm', width: 20 },
        ...TRACKED_METRICS.map(m => ({ key: m.key, width: 18 })),
    ];

    const titleRow = sheet.addRow(TRACKED_METRICS.map(m => {
        const feederCount = feeders.filter(f => f[m.key] > 0).length;
        return `Feeders with ${m.label}: ${feederCount}`;
    }));
    titleRow.font = { bold: true, size: 12 };
    sheet.addRow([]);

    const headerRow = sheet.addRow([
        'Device ID', 'Feeder Name', 'Feeder Location', 'Pond', 'Farm',
        ...TRACKED_METRICS.map(m => `${m.label} Count`),
    ]);
    headerRow.font = { bold: true };
    headerRow.eachCell(c => { c.fill = HEADER_FILL; });

    for (const f of feeders) {
        sheet.addRow([
            f.deviceId,
            f.feederName || '',
            f.locationName || '',
            f.pondName || '',
            f.farmName || '',
            ...TRACKED_METRICS.map(m => f[m.key]),
        ]);
    }
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const farmId = args['farm-id'] || process.env.OMARSA_FARM_ID;
    const { startUtc, endUtc, labelStart, labelEnd, timezone } = resolveRange(args);

    logger.info(`Fetching feeder frame-info/status events from ${labelStart} to ${labelEnd} (timezone ${timezone})`);
    if (farmId) logger.info(`Restricting to devices under farm ${farmId}`);

    const { dates, deviceCount, summary, days } = await fetchFeederFrameEventsReportData({ farmId, startUtc, endUtc, timezone });

    const workbook = new ExcelJS.Workbook();
    buildSummarySheet(workbook, summary);
    for (const { date, feeders } of days) {
        buildDaySheet(workbook, date, feeders);
    }

    const reportsDir = path.resolve('reports');
    fs.mkdirSync(reportsDir, { recursive: true });
    const outPath = args.out || path.join(reportsDir, `feeder-frame-events_${labelStart}_to_${labelEnd}.xlsx`);
    await workbook.xlsx.writeFile(outPath);

    console.log('\nFeeder Frame-Info / Status Events Report');
    console.log(`Range: ${labelStart} to ${labelEnd} (${timezone})`);
    console.log(`Days in range: ${dates.length}  Days with events: ${days.length}  Devices seen: ${deviceCount}`);
    console.log(`Output file: ${path.resolve(outPath)}`);
}

// main()
//     .catch(err => {
//         logger.error(`Feeder frame-info events report failed: ${err.message}`);
//         console.error(err);
//         process.exitCode = 1;
//     })
//     .finally(async () => {
//         await driver.close();
//         await pool.end();
//     });
