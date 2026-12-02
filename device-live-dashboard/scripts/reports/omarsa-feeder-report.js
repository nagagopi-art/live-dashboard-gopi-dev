import 'dotenv/config';
import path from 'path';
import fs from 'fs';
import { DateTime } from 'luxon';
import { pool } from '../../interfaces/db/db_context.js';
import { driver } from '../../interfaces/db/neo4j_context.js';
import { logger } from '../../interfaces/logger.js';
import { fetchOmarsaFeederReportData } from './lib/omarsa-feeder-data.js';
import { writeOmarsaFeederExcel } from './lib/omarsa-feeder-excel.js';
import { renderOmarsaFeederHtml } from './lib/omarsa-feeder-html.js';

function parseArgs(argv) {
    const args = {};
    for (const arg of argv) {
        const match = arg.match(/^--([^=]+)(?:=(.*))?$/);
        if (match) args[match[1]] = match[2] ?? true;
    }
    return args;
}

function resolveRange(args) {
    const timezone = args.timezone || 'UTC';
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
        const days = Number(args.days || 1);
        const now = DateTime.now().setZone(timezone);
        endUtc = now.toUTC().toJSDate();
        startUtc = now.minus({ days }).toUTC().toJSDate();
        labelStart = now.minus({ days }).toFormat('yyyy-LL-dd');
        labelEnd = now.toFormat('yyyy-LL-dd');
    }

    return { startUtc, endUtc, labelStart, labelEnd, timezone };
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const format = args.format || 'both';
    const farmId = args['farm-id'] || process.env.OMARSA_FARM_ID;
    const { startUtc, endUtc, labelStart, labelEnd, timezone } = resolveRange(args);

    logger.info(`Generating Omarsa feeder report: ${labelStart} to ${labelEnd} (timezone ${timezone}), format=${format}`);

    const data = await fetchOmarsaFeederReportData({ farmId, startUtc, endUtc });

    const reportsDir = path.resolve('reports');
    fs.mkdirSync(reportsDir, { recursive: true });
    const baseName = `omarsa-feeder-report_${labelStart}_to_${labelEnd}`;

    const outputs = [];

    if (format === 'xlsx' || format === 'both') {
        const outPath = format === 'xlsx' && args.out ? args.out : path.join(reportsDir, `${baseName}.xlsx`);
        await writeOmarsaFeederExcel(data, outPath, timezone);
        outputs.push(outPath);
    }

    if (format === 'html' || format === 'both') {
        const outPath = format === 'html' && args.out ? args.out : path.join(reportsDir, `${baseName}.html`);
        fs.writeFileSync(outPath, renderOmarsaFeederHtml(data, timezone), 'utf8');
        outputs.push(outPath);
    }

    console.log('\nOmarsa Feeder Connectivity Report');
    console.log(`Range: ${labelStart} to ${labelEnd} (${timezone})`);
    console.log(`Sectors: ${data.counts.sectors}  Ponds: ${data.counts.ponds}  Feeders: ${data.counts.feeders}`);
    console.log(`Offline events: ${data.counts.offlineSessions}  Device reboots: ${data.counts.deviceReboots}  Controller reboots: ${data.counts.controllerReboots}  Socket disconnects: ${data.counts.socketDisconnects}`);
    console.log('Output files:');
    for (const o of outputs) console.log(`  ${path.resolve(o)}`);
}

main()
    .catch(err => {
        logger.error(`Omarsa feeder report failed: ${err.message}`);
        console.error(err);
        process.exitCode = 1;
    })
    .finally(async () => {
        await driver.close();
        await pool.end();
    });
