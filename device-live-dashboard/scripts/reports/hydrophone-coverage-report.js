// scripts/reports/hydrophone-coverage-report.js
//
// On-demand "Hydrophone Coverage by Pond" report for a single date.
//
// Same data as the scheduled WhatsApp job
// (workers/cron/hydrophone-coverage-whatsapp.js): every active pond (a pond with
// an ACTIVE crop, markedStatus null, under an ACTIVE farm) whose DOC is past
// --min-doc, grouped by farm and split by ABW at 6 g, flagging ABW >= 6 g ponds
// NOT feeding in hydrophone mode that day.
//
// Data is fetched via getHydrophoneCoverageData, which HTTP-fans-out to this
// server's own /api/stats/hydrophone-coverage-source plus every peer in
// REMOTE_STATS_SERVERS — so THE DASHBOARD SERVER MUST BE RUNNING (locally on
// $PORT, default 3000) for the local slice; unreachable peers just contribute
// nothing (logged, not fatal), same as the feeder-issues-summary report.
//
// Usage:
//   node scripts/reports/hydrophone-coverage-report.js [--date=YYYY-MM-DD] [--min-doc=15]
//                                                      [--out=path] [--send]
//
//   --date      report date (default: yesterday, UTC)
//   --min-doc   minimum DOC, exclusive (default: 15)
//   --out       output basename (default: reports/hydrophone-coverage_<date>);
//               ".html" and ".png" are written
//   --send      also run the full cron path (render + Periskope WhatsApp send)
//               instead of only writing local files

import 'dotenv/config';
import path from 'path';
import fs from 'fs';
import { getHydrophoneCoverageData } from '../../api/hydrophone-coverage-summary.js';
import { buildHtml, renderImage, generateHydrophoneCoverageImage } from '../../workers/cron/hydrophone-coverage-whatsapp.js';

const parseArgs = (argv) => {
    const args = {};
    for (const arg of argv) {
        const m = arg.match(/^--([^=]+)(?:=(.*))?$/);
        if (m) args[m[1]] = m[2] ?? true;
    }
    return args;
};

const yesterdayUtc = () => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
};

const main = async () => {
    const args = parseArgs(process.argv.slice(2));
    const date = /^\d{4}-\d{2}-\d{2}$/.test(args.date || '') ? args.date : yesterdayUtc();
    const minDoc = Number.isFinite(Number(args['min-doc'])) ? Number(args['min-doc']) : 15;

    console.log(`Hydrophone Coverage by Pond — ${date} (min DOC ${minDoc})`);

    if (args.send) {
        console.log('Running full cron path (render + WhatsApp send)…');
        await generateHydrophoneCoverageImage(date, { minDoc });
        console.log('Done — image queued to WhatsApp (if Periskope env vars are set).');
        return;
    }

    const data = await getHydrophoneCoverageData(date, { minDoc });
    if (data.totals.pondsTracked === 0) {
        console.error(`No active ponds with DOC > ${minDoc} found for ${date}. Is the dashboard server running on port ${process.env.PORT || 3000}?`);
        process.exitCode = 1;
        return;
    }

    const reportsDir = path.resolve('reports');
    fs.mkdirSync(reportsDir, { recursive: true });
    const base = args.out
        ? path.resolve(String(args.out).replace(/\.(html|png)$/i, ''))
        : path.join(reportsDir, `hydrophone-coverage_${date}`);

    const html = buildHtml(data);
    fs.writeFileSync(`${base}.html`, html, 'utf8');

    let pngWritten = false;
    try {
        const buf = await renderImage(html);
        fs.writeFileSync(`${base}.png`, buf);
        pngWritten = true;
    } catch (err) {
        console.error(`PNG render failed (HTML still written): ${err.message}`);
    }

    const b = data.sectionBig.totals;
    const s = data.sectionSmall.totals;
    console.log('');
    console.log(`  Report date        : ${data.reportDate}`);
    console.log(`  Ponds tracked      : ${data.totals.pondsTracked}`);
    console.log(`  ABW >= ${data.abwSplit}g          : ${b.ponds} ponds (${b.onHydrophone} on hydrophone, ${b.notOnHydrophone} not)`);
    console.log(`  ABW <  ${data.abwSplit}g          : ${s.ponds} ponds (${s.onHydrophone} on hydrophone, ${s.notOnHydrophone} not)`);
    console.log(`  FLAGGED (>= ${data.abwSplit}g, not on hydrophone): ${data.flaggedCount}`);
    console.log('');
    console.log('  Output:');
    console.log(`    ${base}.html`);
    if (pngWritten) console.log(`    ${base}.png`);
};

main()
    .then(() => process.exit(process.exitCode || 0))
    .catch((err) => {
        console.error('Hydrophone coverage report failed:', err);
        process.exit(1);
    });
