// Feeder Issues Summary — single-date, all active farms, all servers.
//
// All fetching/merging/column-shaping happens in api/feeder-issues-summary.js
// (getFeederIssuesSummaryData). This file only turns that result into an HTML
// table, rasterizes it locally via Puppeteer (same pattern as
// support-ticket-daily-report-v2.js's renderImage — launch, screenshot,
// close, no external rendering service), and sends it over Periskope — it
// knows nothing about REMOTE_STATS_SERVERS or per-server merge rules.
//
// Columns are being wired up one at a time on the API side — see
// api/feeder-issues-source.js / api/feeder-issues-summary.js. Any cell whose
// underlying query isn't wired yet arrives here as `null` and renders as the
// DASH placeholder below; no changes are needed here when a new column lands.

import 'dotenv/config';
import fetch from 'node-fetch';
import puppeteer from 'puppeteer';
import { pool } from '../../interfaces/db/db_context.js';
import { getFeederIssuesSummaryData } from '../../api/feeder-issues-summary.js';
import { enqueueWhatsAppMessages } from '../../interfaces/whatsapp-queue.js';

const DASH = '–';

// The Issues table is the widest thing on the page (16 columns); the image
// is captured at exactly this viewport width, and side padding is split
// evenly so the report reads as centered rather than flush against either
// edge. table-layout:fixed (added below) makes every table honor this width
// regardless of column count, instead of Bootstrap's default content-driven
// auto layout overflowing it — that overflow, silently clipped by
// table-responsive's overflow-x, was the "cropped on the right" bug.
//
// table-layout:fixed only reads column widths off a table's FIRST header row
// (or a <colgroup>) — it can't see the per-leaf widths declared on the
// *second* header row (Exception/WatchDog/PowerOn under AFC Restart's
// colspan="3", etc.), so it fell back to splitting each colspan group evenly
// regardless of that leaf's actual text length. COLUMN_WIDTHS below feeds an
// explicit <colgroup> per table instead, so every leaf column gets the exact
// width intended. IMAGE_WIDTH is comfortably above each table's column-width
// sum so `.table { width: 100% }` scales every column up proportionally
// (extra breathing room), not just exactly fitting them.
const OUTER_PADDING = 28;
const IMAGE_WIDTH = 2200;
// Matches body's background-color below — used as the pie chart's slice
// border color so slice edges blend into the page instead of Chart.js's
// default white border.
const PAGE_BG = '#121212';

// Farm Name, Total Feeder, Active Feeders, Feeders Fed, Cat A, Cat B, (D/E),
// Empty Cycles Feed, Error %, Empty Alarm Devices, Offline.
const FEEDERS_COLUMN_WIDTHS = [100, 42, 42, 42, 42, 42, 42, 55, 42, 85, 42];
// Farm Name, Total Feeder, Active Feeders, Feeders Fed, Total Issue,
// Exception, WatchDog, PowerOn, FDC Restart, Under Current, Under Voltage,
// Drive Comm., Other Fault, Feed Stuck, Partial Feeding, Encoder,
// FDC Communication.
const ISSUES_COLUMN_WIDTHS = [100, 42, 42, 42, 58, 46, 46, 46, 46, 50, 50, 50, 50, 46, 42, 42, 100];
// Farm Name, Pond, Location, Device ID, Motor Type, D/E, Cycle Fail Reasons, Total.
const CAT_A_DEVICES_COLUMN_WIDTHS = [110, 100, 120, 100, 90, 120, 440, 60];

const colgroup = (widths) => `<colgroup>${widths.map(w => `<col style="width:${w}px;">`).join('')}</colgroup>`;

// Status colors (dark-surface steps — this report's background is #121212,
// close to the dark chart surface these were validated against) for the
// "Category-A Devices by Severity" chart's three tiers — reserved status
// hues, never reused as generic categorical colors elsewhere in this report.
const SEVERITY_COLORS = { 'Super Critical': '#4a3aa7', Critical: '#eb6834', Offline: '#2a9d8f' };
// The cycles_failed thresholds behind each tier (see api/feeder-issues-source.js's
// cat_a CTE), spelled out as a second legend line so the category names have
// a concrete numeric definition, since the chart itself has no axis to label.
const SEVERITY_RANGE_DESCRIPTIONS = { 'Super Critical': 'cycles failed more than 5', Critical: 'cycles failed less than or equal to 5', Offline: 'feeder offline all day' };

// ────────────────────────────────────────────────────────────────────────────
// Cell formatters — every fault-family column is an { n, m } pair
// (n = occurrence count, m = distinct device count); catA/catB/emptyAlarm
// additionally carry a `pct`. All render as DASH until the API fills them in.
// Styling mirrors farm-wise-daily-summary.js's metricsTable: nonzero fault
// counts get the `fault-cell` class (red highlight), and the "impacted
// devices" figure renders as a dim `(n)` suffix instead of a separate column.
// ────────────────────────────────────────────────────────────────────────────
const faultCellClass = (cell) => (cell && cell.n > 0) ? 'fault-cell' : '';

const fmtCountCell = (cell) =>
    (cell && cell.n !== null && cell.n !== undefined)
        ? `${cell.n}${cell.m ? ` <span style="opacity:0.75;font-size:11px;">(${cell.m})</span>` : ''}`
        : DASH;

const fmtPctCell = (cell) =>
    (cell && cell.n !== null && cell.n !== undefined)
        ? `${cell.pct}% <span style="opacity:0.75;font-size:11px;">(${cell.n})</span>`
        : DASH;

// Cat B / Empty Alarm Devices show the raw count per farm — the percentage
// (of that farm's total feeders) is only meaningful as a fleet-wide figure,
// so it's reserved for the TOTAL row (see renderFeedersRow's `isTotal`).
const fmtCountOnly = (cell) =>
    (cell && cell.n !== null && cell.n !== undefined) ? `${cell.n}` : DASH;

const fmtFeed = (farm) =>
    (farm.feedDispensed !== null && farm.feedDispensed !== undefined && farm.feedExpected !== null && farm.feedExpected !== undefined)
        ? `${farm.feedDispensed}T / ${farm.feedExpected}T`
        : DASH;

// Feed metered out on empty cycles (today_empty_cycles_feed), shown in kg
// (unlike the tonnes D/E column). Error % is computed against
// (dispensed + empty) / expected upstream.
const fmtEmptyCyclesFeed = (farm) =>
    (farm.feedEmptyCyclesFeed !== null && farm.feedEmptyCyclesFeed !== undefined)
        ? `${farm.feedEmptyCyclesFeed} kg`
        : DASH;

const fmtErrorPct = (farm) =>
    (farm.feedErrorPct !== null && farm.feedErrorPct !== undefined)
        ? `${farm.feedErrorPct >= 0 ? '+' : ''}${farm.feedErrorPct}%`
        : DASH;

// Per-device end-of-day dispensed / expected feed (kg) for the Cat A Devices
// table — device_max_feed's per-device MAX, carried on each catADevices row.
const fmtDeviceFeed = (d) =>
    (d && d.dispensedKg !== undefined && d.dispensedKg !== null && d.expectedKg !== undefined && d.expectedKg !== null)
        ? `${Math.round(d.dispensedKg * 10) / 10} / ${Math.round(d.expectedKg * 10) / 10} kg`
        : DASH;

const fmtNum = (v) => (v === null || v === undefined) ? DASH : v;

// Same "Xh Ym" convention as scripts/reports/lib/omarsa-feeder-html.js's
// formatDuration, for the Cat A Devices table's per-reason duration figure.
const fmtDuration = (seconds) => {
    if (!seconds) return '0m';
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    return h === 0 ? `${m}m` : `${h}h ${m}m`;
};

const fmtTotalIssue = (totalIssue) =>
    (totalIssue && totalIssue.count !== null && totalIssue.count !== undefined)
        ? `${totalIssue.count}${totalIssue.devices ? ` <span style="opacity:0.75;font-size:11px;">(${totalIssue.devices})</span>` : ''}`
        : DASH;

// ────────────────────────────────────────────────────────────────────────────
// HTML
// ────────────────────────────────────────────────────────────────────────────
// Feeders table: Farm Name / Total Feeder / Active Feeders / Feeders Fed,
// then the feeder-health columns (Impacted Feeders, Total Feed, Empty Alarm,
// Offline).
// `isTotal`: Cat A / Cat B show only the raw count per farm, and the pct%
// (against that farm's own total feeders) only on the TOTAL row. Cat A's
// per-farm cell also carries the bracketed sum of those devices' own peak
// cycles_failed (fmtCountCell's "n (m)", same as an AFC/FDS bucket cell)
// instead of a bare count — that sum is only meaningful per-device, so the
// TOTAL row (fmtPctCell) doesn't show it. Empty Alarm Devices follows the
// same per-farm-only-bracket split, with affected devices' own peak
// empty_cycles as its "m" instead.
const renderFeedersRow = (farm, rowClass, isTotal = false) => `
    <tr class="${rowClass}">
        <td class="fw-bold">${farm.farm_name}</td>
        <td>${fmtNum(farm.total_feeders)}</td>
        <td>${fmtNum(farm.active_feeders)}</td>
        <td>${fmtNum(farm.feedersFed)}</td>
        <td>${isTotal ? fmtPctCell(farm.catA) : fmtCountCell(farm.catA)}</td>
        <td>${isTotal ? fmtPctCell(farm.catB) : fmtCountOnly(farm.catB)}</td>
        <td>${fmtFeed(farm)}</td>
        <td>${fmtEmptyCyclesFeed(farm)}</td>
        <td>${fmtErrorPct(farm)}</td>
        <td>${isTotal ? fmtPctCell(farm.emptyAlarm) : fmtCountCell(farm.emptyAlarm)}</td>
        <td>${fmtNum(farm.offline)}</td>
    </tr>
`;

// Issues table: Farm Name / Total Feeder / Active Feeders / Feeders Fed
// repeated for context, then Total Issue onward (AFC Restart through
// FDC Communication).
// `isTotal` skips the fault-cell red highlight on the TOTAL row, matching
// metricsTable's convention of the blue total-row style always winning there.
const renderIssuesRow = (farm, rowClass, isTotal = false) => {
    const fc = (cell) => isTotal ? '' : faultCellClass(cell);
    return `
    <tr class="${rowClass}">
        <td class="fw-bold">${farm.farm_name}</td>
        <td>${fmtNum(farm.total_feeders)}</td>
        <td>${fmtNum(farm.active_feeders)}</td>
        <td>${fmtNum(farm.feedersFed)}</td>
        <td style="border: 2px solid #555 !important;">${fmtTotalIssue(farm.totalIssue)}</td>
        <td class="${fc(farm.afc.exception)}">${fmtCountCell(farm.afc.exception)}</td>
        <td class="${fc(farm.afc.watchdog)}">${fmtCountCell(farm.afc.watchdog)}</td>
        <td class="${fc(farm.afc.poweron)}">${fmtCountCell(farm.afc.poweron)}</td>
        <td class="${fc(farm.fdcRestart)}">${fmtCountCell(farm.fdcRestart)}</td>
        <td class="${fc(farm.spinner.underCurrent)}">${fmtCountCell(farm.spinner.underCurrent)}</td>
        <td class="${fc(farm.spinner.underVoltage)}">${fmtCountCell(farm.spinner.underVoltage)}</td>
        <td class="${fc(farm.spinner.driveComm)}">${fmtCountCell(farm.spinner.driveComm)}</td>
        <td class="${fc(farm.spinner.other)}">${fmtCountCell(farm.spinner.other)}</td>
        <td class="${fc(farm.auger.feedStuck)}">${fmtCountCell(farm.auger.feedStuck)}</td>
        <td class="${fc(farm.auger.partialFeeding)}">${fmtCountCell(farm.auger.partialFeeding)}</td>
        <td class="${fc(farm.auger.encoder)}">${fmtCountCell(farm.auger.encoder)}</td>
        <td class="${fc(farm.fdcComm)}">${fmtCountCell(farm.fdcComm)}</td>
    </tr>
`;
};

// Cat A Devices table: one row per Cat A device, its pond/location, and its
// own cycle_fail_reason breakdown ("Label (count)" per reason, comma-joined)
// alongside the device's total failed-cycle count for the day — see
// api/feeder-issues-source.js's device_reason_breakdown / cat_a_device_detail
// CTEs and api/feeder-issues-summary.js's fleet-wide catADevices list (already
// sorted farm, then pond, so same-group rows are adjacent).
//
// Grouped by Farm/Pond via rowspan rather than repeating the label on every
// row: items must already be sorted so identical (farm, pond) rows are
// contiguous — computeGroupRowspans marks the first row of each run with the
// run's length (rowspan) and every other row in that run with 0 (render no
// cell there at all; the rowspan above already covers it).
const computeGroupRowspans = (items, keyFn) => {
    const spans = new Array(items.length).fill(0);
    let groupStart = 0;
    for (let i = 1; i <= items.length; i++) {
        if (i === items.length || keyFn(items[i]) !== keyFn(items[groupStart])) {
            spans[groupStart] = i - groupStart;
            groupStart = i;
        }
    }
    return spans;
};

const renderCatADeviceRows = (catADevices) => {
    if (!catADevices.length) {
        return `<tr><td colspan="${CAT_A_DEVICES_COLUMN_WIDTHS.length}" style="color:#888;font-style:italic;">No Category-A devices</td></tr>`;
    }

    const farmSpans = computeGroupRowspans(catADevices, d => d.farm_name);
    // Keyed on farm+pond (not pond alone) so the same pond name in two
    // different farms never gets merged into one rowspan block.
    const pondSpans = computeGroupRowspans(catADevices, d => `${d.farm_name} ${d.pondName}`);

    // Stripe by farm group, not by row index — with farm/pond cells merged
    // via rowspan, alternating per row would leave a merged cell's single
    // background out of sync with the un-merged cells beside it.
    let farmGroupIndex = -1;
    return catADevices.map((d, i) => {
        if (farmSpans[i]) farmGroupIndex++;
        const rowClass = farmGroupIndex % 2 === 0 ? 'row-even' : 'row-odd';
        const farmCell = farmSpans[i] ? `<td class="fw-bold" rowspan="${farmSpans[i]}">${d.farm_name}</td>` : '';
        const pondCell = pondSpans[i] ? `<td rowspan="${pondSpans[i]}">${fmtNum(d.pondName)}</td>` : '';
        return `
    <tr class="${rowClass}">
        ${farmCell}${pondCell}
        <td>${fmtNum(d.locationName)}</td>
        <td>${d.deviceId}</td>
        <td>${fmtNum(d.motorTypeLabel)}</td>
        <td>${fmtDeviceFeed(d)}</td>
        <td style="text-align:left;">${d.reasons.map(r => `${r.label} (${r.count}, ${fmtDuration(r.durationSeconds)}, ${r.repeatedCount ?? r.count}/${REPEATED_DAYS_WINDOW}d)`).join(', ')}</td>
        <td>${d.totalCount}</td>
    </tr>`;
    }).join('');
};

const buildHtml = ({ reportDate, farms, totals, barData, pieData, catADevices }) => {
    const feedersRowsHtml = farms.map((f, i) => renderFeedersRow(f, i % 2 === 0 ? 'row-even' : 'row-odd')).join('');
    const feedersTotalRowHtml = renderFeedersRow({ farm_name: 'TOTAL', ...totals }, 'total-row', true);

    const issuesRowsHtml = farms.map((f, i) => renderIssuesRow(f, i % 2 === 0 ? 'row-even' : 'row-odd')).join('');
    const issuesTotalRowHtml = renderIssuesRow({ farm_name: 'TOTAL', ...totals }, 'total-row', true);

    const catADeviceRowsHtml = renderCatADeviceRows(catADevices);

    // Second chart is still a placeholder until cycle_fail_reason is wired up
    // (see api/feeder-issues-summary.js's pieData).
    const chartPlaceholder = (title) => `
        <div class="chart-card">
            <div class="chart-title">${title}</div>
            <div class="chart-empty">No data yet</div>
        </div>
    `;

    // "Category-A Devices by Severity" — a static pie-chart image (quickchart.io,
    // same convention as farm-wise-daily-summary.js's combinedChartConfig), one
    // slice per Category-A severity tier. The legend is hand-built HTML (see
    // severityLegendHtml below) rather than Chart.js's built-in legend,
    // because quickchart renders a static raster image and Chart.js v2's
    // legend draws each entry as a single fillText call — an array label
    // (used elsewhere in this file for multi-line *tick* labels, which IS
    // supported) just gets string-joined with a comma on one line there, not
    // wrapped onto two lines. A real HTML legend sidesteps that entirely.
    // Each slice itself (via chartjs-plugin-datalabels, bundled by
    // quickchart.io by default) shows its raw count, no percentage. The
    // on-slice text needs a formatter *function*, so this config is sent as
    // a raw JS-literal string rather than JSON.stringify'd — quickchart.io's
    // /chart endpoint parses `c` as JS, not strict JSON, and JSON.stringify
    // would silently drop a function value.
    // barData already has exactly the three Category-A tiers (Super
    // Critical, Critical, Offline — see api/feeder-issues-summary.js).
    const severityData = barData;
    // All three tiers always show in the legend (even at 0), regardless of
    // whether that tier has a visible slice — no filtering by count here.
    const severitySliceLabels = severityData.map(d => `${d.count}`);
    const severityChartConfig = `{
        type: 'pie',
        data: {
            labels: ${JSON.stringify(severityData.map(d => d.label))},
            datasets: [{
                data: ${JSON.stringify(severityData.map(d => d.count))},
                backgroundColor: ${JSON.stringify(severityData.map(d => SEVERITY_COLORS[d.label]))},
                borderColor: '${PAGE_BG}'
            }]
        },
        options: {
            legend: { display: false },
            plugins: {
                datalabels: {
                    display: true,
                    color: '#fff',
                    font: { size: 20, weight: 'bold' },
                    formatter: function(value, context) {
                        var labels = ${JSON.stringify(severitySliceLabels)};
                        return labels[context.dataIndex];
                    }
                }
            }
        }
    }`;
    const severityChartUrl = `https://quickchart.io/chart?c=${encodeURIComponent(severityChartConfig)}&bkg=transparent&w=420&h=420`;
    // "Label : count" bold on the first line, the tier's range spelled out
    // in words underneath — mirrors the sample layout given for this chart.
    const severityLegendHtml = severityData.map(d => `
        <div class="severity-legend-item">
            <span class="severity-swatch" style="background-color:${SEVERITY_COLORS[d.label]};"></span>
            <span>
                <div class="severity-legend-main">${d.label} : ${d.count}</div>
                <div class="severity-legend-sub">${SEVERITY_RANGE_DESCRIPTIONS[d.label]}</div>
            </span>
        </div>
    `).join('');
    const allSeverityCountsZero = severityData.every(d => d.count === 0);
    const severityChartCard = allSeverityCountsZero
        ? chartPlaceholder('Category-A Devices by Severity')
        : `
        <div class="chart-card">
            <div class="chart-title">Category-A Devices by Severity</div>
            <div class="severity-chart-body">
                <img src="${severityChartUrl}" alt="Category-A Devices by Severity" style="height:380px;width:380px;">
                <div class="severity-legend">${severityLegendHtml}</div>
            </div>
        </div>
    `;

    // "Cycle Failed Reasons" — horizontal bar, one bar per cycle_fail_reason code
    // (see api/feeder-issues-summary.js's pieData / enum.js CYCLE_FAIL_REASON),
    // sorted by count descending already. Each category tick is two lines —
    // the reason name, then its affected-feeder count as "N-feeders" — via
    // Chart.js's array-of-strings multi-line tick label support.
    const REASON_COLORS = ['#4a90d9', '#ec835a', '#2a9d8f', '#fab219', '#e07bb0', '#8a6dd1', '#5cb85c', '#d9534f'];
    const reasonNonZero = pieData.filter(d => d.count > 0);
    const reasonChartConfig = {
        type: 'horizontalBar',
        data: {
            labels: reasonNonZero.map(d => [d.label, `${d.devices}-feeders`]),
            datasets: [{
                data: reasonNonZero.map(d => d.count),
                backgroundColor: reasonNonZero.map((_, i) => REASON_COLORS[i % REASON_COLORS.length]),
            }],
        },
        options: {
            legend: { display: false },
            scales: {
                xAxes: [{
                    gridLines: { color: '#333' },
                    ticks: { fontColor: '#ccc', fontSize: 15, beginAtZero: true, precision: 0 },
                    scaleLabel: { display: true, labelString: 'No. of Cycles', fontColor: '#fff', fontSize: 18 }
                }],
                yAxes: [{ gridLines: { display: false }, ticks: { fontColor: '#fff', fontSize: 15 } }],
            },
        },
    };
    const reasonChartUrl = `https://quickchart.io/chart?c=${encodeURIComponent(JSON.stringify(reasonChartConfig))}&bkg=transparent&w=1140&h=420`;
    const reasonChartCard = reasonNonZero.length === 0
        ? chartPlaceholder('Cycle Failed Reasons')
        : `
        <div class="chart-card">
            <div class="chart-title">Cycle Failed Reasons</div>
            <img src="${reasonChartUrl}" alt="Cycle Failed Reasons" style="width:100%;height:420px;">
        </div>
    `;

    return `<!DOCTYPE html>
    <html lang="en">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css">
        <style>
            * { box-sizing: border-box; }
            body { background-color: ${PAGE_BG}; color: #e0e0e0; padding: 24px ${OUTER_PADDING}px; font-family: 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; }
            .table { color: #fff !important; border-color: #444 !important; table-layout: fixed; width: 100%; }
            .table th { background-color: #252525 !important; color: #bbb !important; border: 1px solid #444 !important; text-transform: uppercase; font-size: 13px; padding: 8px; text-align: center; word-break: keep-all; overflow-wrap: normal; }
            .table td { font-size: 13px; padding: 6px 8px !important; border: 1px solid #444 !important; text-align: center; vertical-align: middle; word-break: keep-all; overflow-wrap: normal; }
            .row-even td { background-color: #161616 !important; color: #eee !important; }
            .row-odd td { background-color: #2a2a2a !important; color: #eee !important; }
            .total-row td { background-color: #cfe2ff !important; color: #000000 !important; font-weight: bold; }
            .table td.fault-cell { background-color: #8b0000 !important; color: #fff !important; font-weight: bold; }
            .kpi-row { display: flex; gap: 16px; }
            .kpi-card { position: relative; flex: 1; background-color: #1e1e1e; border: 1px solid #333; border-radius: 8px; padding: 18px 20px 18px 30px; }
            .kpi-card::before { content: ''; position: absolute; left: 12px; top: 14px; bottom: 14px; width: 5px; border-radius: 4px; }
            .kpi-card.cat-a::before { background-color: #e8837f; }
            .kpi-card.cat-b::before { background-color: #5b9bd5; }
            .kpi-title { font-size: 17px; font-weight: 600; }
            .kpi-card.cat-a .kpi-title { color: #d9807a; }
            .kpi-card.cat-b .kpi-title { color: #7fb3d9; }
            .kpi-value { font-size: 44px; font-weight: 700; margin: 4px 0; }
            .kpi-card.cat-a .kpi-value { color: #f2a0a0; }
            .kpi-card.cat-b .kpi-value { color: #5b9bd5; }
            .kpi-sub { font-size: 15px; }
            .kpi-card.cat-a .kpi-sub { color: #c98f8f; }
            .kpi-card.cat-b .kpi-sub { color: #8fb8d9; }
            .charts-row { display: flex; gap: 16px; }
            .chart-card { flex: 1; background-color: #1e1e1e; padding: 15px; border-radius: 8px; border: 1px solid #333; text-align: center; }
            .chart-title { font-size: 18px; font-weight: 700; color: #f0f0f0; text-align: center; margin-bottom: 8px; }
            .chart-empty { height: 420px; display: flex; align-items: center; justify-content: center; color: #666; font-size: 13px; font-style: italic; }
            .severity-chart-body { display: flex; align-items: center; justify-content: center; gap: 28px; }
            .severity-legend { display: flex; flex-direction: column; gap: 18px; text-align: left; }
            .severity-legend-item { display: flex; align-items: flex-start; gap: 10px; }
            .severity-swatch { width: 16px; height: 16px; border-radius: 3px; margin-top: 5px; flex-shrink: 0; }
            .severity-legend-main { font-size: 20px; font-weight: 700; color: #fff; }
            .severity-legend-sub { font-size: 15px; color: #ccc; }
            h4 { color: #fff; margin-bottom: 5px; font-weight: 500; font-size: 18px; text-align: center; }
            .section-bar { color: #fff; font-weight: 700; font-size: 14px; text-align: center; padding: 8px 0; border-radius: 6px 6px 0 0; }
            .section-feeders { background-color: #8a6d1a; }
            .section-issues { background-color: #4b3b78; }
            .section-cat-a-devices { background-color: #7a3b3b; }
            .table-responsive.section-table { margin-top: 0; }
        </style>
    </head>
    <body>
        <div class="container-fluid">
            <div class="mb-3 text-center">
                <h4>Feeder Issues Summary</h4>
                <div style="color: #ccc; font-size: 14px;">Report Date: ${reportDate}</div>
                <div style="color: #aaa; font-size: 11px; margin-top: 3px;">Each issue cell shows: <b>total events</b> <span style="opacity:0.75;">(distinct devices impacted)</span></div>
            </div>

            <div class="kpi-row mb-4">
                <div class="kpi-card cat-a">
                    <div class="kpi-title">Devices in Category-A</div>
                    <div class="kpi-value">${totals.catA.pct}%</div>
                    <div class="kpi-sub">${totals.catA.n} of ${totals.active_feeders.toLocaleString()} feeders</div>
                </div>
                <div class="kpi-card cat-b">
                    <div class="kpi-title">Devices in Category-B</div>
                    <div class="kpi-value">${totals.catB.pct}%</div>
                    <div class="kpi-sub">${totals.catB.n} of ${totals.active_feeders.toLocaleString()} feeders</div>
                </div>
            </div>

            <div class="charts-row mb-4">
                ${severityChartCard}
                ${reasonChartCard}
            </div>

            <div class="section-bar section-feeders">Feeders</div>
            <div class="table-responsive section-table mb-4">
                <table class="table table-sm table-bordered">
                    ${colgroup(FEEDERS_COLUMN_WIDTHS)}
                    <thead>
                        <tr>
                            <th rowspan="2" class="align-middle text-center">Farm Name</th>
                            <th rowspan="2" class="align-middle text-center">Total<br>Feeder</th>
                            <th rowspan="2" class="align-middle text-center">Active<br>Feeders</th>
                            <th rowspan="2" class="align-middle text-center">Feeders<br>Fed</th>
                            <th colspan="2" class="text-center">Impacted Feeders</th>
                            <th colspan="3" class="text-center">Total Feed</th>
                            <th rowspan="2" class="align-middle text-center">Empty<br>Hoppers(Cycles)</th>
                            <th rowspan="2" class="align-middle text-center">Offline</th>
                        </tr>
                        <tr>
                            <th class="text-center" style="font-size: 11px;">Category-A</th>
                            <th class="text-center" style="font-size: 11px;">Category-B</th>
                            <th class="text-center" style="font-size: 11px;">(D/E)</th>
                            <th class="text-center" style="font-size: 11px;">Empty Cycles<br>Feed</th>
                            <th class="text-center" style="font-size: 11px;">Error %</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${feedersRowsHtml}
                        ${feedersTotalRowHtml}
                    </tbody>
                </table>
            </div>

            <div class="section-bar section-issues">Issues</div>
            <div class="table-responsive section-table mb-4">
                <table class="table table-sm table-bordered">
                    ${colgroup(ISSUES_COLUMN_WIDTHS)}
                    <thead>
                        <tr>
                            <th rowspan="2" class="align-middle text-center">Farm Name</th>
                            <th rowspan="2" class="align-middle text-center">Total<br>Feeder</th>
                            <th rowspan="2" class="align-middle text-center">Active<br>Feeders</th>
                            <th rowspan="2" class="align-middle text-center">Feeders<br>Fed</th>
                            <th rowspan="2" class="align-middle text-center">Total<br>Issue</th>
                            <th colspan="3" class="text-center">AFC Restart</th>
                            <th rowspan="2" class="align-middle text-center">FDC<br>Restart</th>
                            <th colspan="4" class="text-center">Spinner Issues</th>
                            <th colspan="3" class="text-center">Auger Issues</th>
                            <th rowspan="2" class="align-middle text-center">FDC<br>Communication</th>
                        </tr>
                        <tr>
                            <th class="text-center" style="font-size: 11px;">Exception</th>
                            <th class="text-center" style="font-size: 11px;">WatchDog</th>
                            <th class="text-center" style="font-size: 11px;">Power-On</th>
                            <th class="text-center" style="font-size: 11px;">Under<br>Current</th>
                            <th class="text-center" style="font-size: 11px;">Under<br>Voltage</th>
                            <th class="text-center" style="font-size: 11px;">Drive<br>Comm.</th>
                            <th class="text-center" style="font-size: 11px;">Other<br>Fault</th>
                            <th class="text-center" style="font-size: 11px;">Feed<br>Stuck</th>
                            <th class="text-center" style="font-size: 11px;">Partial<br>Feeding</th>
                            <th class="text-center" style="font-size: 11px;">Encoder</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${issuesRowsHtml}
                        ${issuesTotalRowHtml}
                    </tbody>
                </table>
            </div>

            <div class="section-bar section-cat-a-devices">Category-A Devices — Cycle Fail Reasons</div>
            <div class="table-responsive section-table mb-4">
                <table class="table table-sm table-bordered">
                    ${colgroup(CAT_A_DEVICES_COLUMN_WIDTHS)}
                    <thead>
                        <tr>
                            <th class="text-center">Farm Name</th>
                            <th class="text-center">Pond</th>
                            <th class="text-center">Location</th>
                            <th class="text-center">Device ID</th>
                            <th class="text-center">Motor Type</th>
                            <th class="text-center">D/E</th>
                            <th class="text-center">Cycle Fail Reasons</th>
                            <th class="text-center">Total</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${catADeviceRowsHtml}
                    </tbody>
                </table>
            </div>
        </div>
    </body>
    </html>`;
};

// ────────────────────────────────────────────────────────────────────────────
// Render the HTML to a full-page PNG via Puppeteer — same pattern as
// support-ticket-daily-report-v2.js's renderImage. The viewport width is
// fixed at IMAGE_WIDTH (what the colgroup column widths above are sized
// against); fullPage:true measures the actual rendered height itself, so —
// unlike the old external convert-html-to-image call — there's no height
// estimate to get wrong and no risk of the report getting cropped.
// networkidle0 (rather than just domcontentloaded) waits for the Bootstrap
// CDN stylesheet to finish loading before the screenshot is taken.
// ────────────────────────────────────────────────────────────────────────────
const renderImage = async (html) => {
    const browser = await puppeteer.launch({
        headless: 'new',
        args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
    try {
        const page = await browser.newPage();
        await page.setViewport({ width: IMAGE_WIDTH, height: 800, deviceScaleFactor: 1 });
        await page.setContent(html, { waitUntil: 'networkidle0', timeout: 60_000 });
        return await page.screenshot({ type: 'png', fullPage: true, omitBackground: false });
    } finally {
        await browser.close();
    }
};

// Total occurrence count for each (device, reason) shown in today's Cat A
// table over the last 15 days INCLUDING targetDate — not just today's
// `count`. Built as: the persisted history for the 14 days BEFORE targetDate
// (from iot.device_cycle_fail_reason_daily — the raw iot.feeder_readings
// hypertable a day's breakdown comes from ages out, so this table is the
// only place that history survives) PLUS targetDate's own in-memory `count`.
// Reading the window as "before targetDate" and adding today's count on top
// means this no longer depends on targetDate's row having been persisted
// first — so saveCycleFailReasonsDaily can be deferred to after the send.
const REPEATED_DAYS_WINDOW = 15;
const attachRepeatedDayCounts = async (targetDate, catADevices) => {
    if (!catADevices || !catADevices.length) return;
    let priorCountByKey;
    try {
        const { rows } = await pool.query(
            `SELECT device_id, reason_code, SUM(reason_count) AS total_count
             FROM iot.device_cycle_fail_reason_daily
             WHERE report_date >= $1::date - INTERVAL '${REPEATED_DAYS_WINDOW - 1} days' AND report_date < $1::date
             GROUP BY device_id, reason_code`,
            [targetDate],
        );
        priorCountByKey = new Map(rows.map(r => [`${r.device_id}|${r.reason_code}`, Number(r.total_count) || 0]));
    } catch (e) {
        console.error(`Failed to load ${REPEATED_DAYS_WINDOW}-day repeated counts for ${targetDate}: ${e.message}`);
        priorCountByKey = new Map();
    }
    for (const d of catADevices) {
        for (const r of d.reasons || []) {
            r.repeatedCount = (priorCountByKey.get(`${d.deviceId}|${r.code}`) ?? 0) + (r.count || 0);
        }
    }
};

// Persist catADevices (the "Category-A Devices — Cycle Fail Reasons" table's
// source — see api/feeder-issues-summary.js's getFeederIssuesSummaryData)
// into iot.device_cycle_fail_reason_daily, one row per device+reason_code,
// so that breakdown survives after the source iot.feeder_readings chunk it
// came from ages out. Idempotent per (report_date, farm_id, device_id,
// reason_code) — safe to re-run for the same date (a re-send, or a
// backfill). Best-effort: a failure here must never break the daily report.
//
// repeated_count_15d stores attachRepeatedDayCounts' rolling total (the
// prior 14 days from this same table PLUS today's count — see that
// function's comment) so /cat-a-devices and /cycle-fail-reasons-daily can
// return it without recomputing it themselves. Callers must run
// attachRepeatedDayCounts on catADevices before calling this (both call
// sites in generateFeederIssuesSummaryImage do) — r.count is used as a
// fallback only so a save never fails outright if that step was skipped.
const saveCycleFailReasonsDaily = async (targetDate, catADevices) => {
    const rows = (catADevices || []).flatMap(d =>
        (d.reasons || []).map(r => [
            targetDate, d.farm_id || '', d.farm_name || null,
            d.deviceId, d.feederLocationId || null,
            d.pondName || null, d.locationName || null,
            d.motorType ?? null, d.motorTypeLabel || null,
            r.code, r.label || null, r.count || 0, r.durationSeconds || 0,
            r.repeatedCount ?? r.count ?? 0,
        ])
    );
    if (!rows.length) return 0;

    const cols = [
        'report_date', 'farm_id', 'farm_name', 'device_id', 'feeder_location_id',
        'pond_name', 'location_name', 'motor_type', 'motor_type_label',
        'reason_code', 'reason_label', 'reason_count', 'duration_seconds',
        'repeated_count_15d',
    ];
    const values = [];
    const tuples = [];
    let p = 1;
    for (const rowVals of rows) {
        tuples.push('(' + rowVals.map(() => `$${p++}`).join(',') + ')');
        values.push(...rowVals);
    }
    const updateSet = cols
        .filter(c => !['report_date', 'farm_id', 'device_id', 'reason_code'].includes(c))
        .map(c => `${c} = EXCLUDED.${c}`).join(', ');
    const sql = `INSERT INTO iot.device_cycle_fail_reason_daily (${cols.join(', ')}) VALUES ${tuples.join(', ')}
        ON CONFLICT (report_date, farm_id, device_id, reason_code)
        DO UPDATE SET ${updateSet}, updated_at = CURRENT_TIMESTAMP`;
    await pool.query(sql, values);
    return rows.length;
};

// Persist the farm-wise "Feeder Issues Summary" rows (see
// api/feeder-issues-summary.js's getFeederIssuesSummaryData) into
// iot.feeder_issues_summary_daily, one row per (report_date, farm_id), so the
// merged/shaped per-farm summary survives after the source iot.feeder_readings
// / iom.monitoring_alarms data it was computed from ages out. Same idea as
// saveCycleFailReasonsDaily, at farm granularity — and each row keeps its
// farm's server_name, since the report is a fan-out merge across every
// dashboard server and a farm is authoritative on exactly one. Only the
// headline per-farm figures are kept (each its own column) — NOT the
// per-device Cat A breakdown (catADeviceDetails, already persisted by
// saveCycleFailReasonsDaily), the totalIssue union, or any percentage /
// error % (all derived from the raw counts + feed figures stored here).
// Idempotent per (report_date, farm_id) — safe to re-run for the same date.
// Best-effort: a failure here must never break the daily report.
//
// cat_b_breakdown (JSONB) keeps the per-column Cat B fault breakdown farm-wise:
// every fault bucket that feeds CAT_B_CONDITION in api/feeder-issues-source.js
// — i.e. all of them EXCEPT AFC Power-On resets, which Cat B explicitly
// excludes — as { count, devices } per column. (cat_b_count above is the
// distinct-device union across those columns, so it's <= the sum of the
// per-column devices.)
const CAT_B_BREAKDOWN_COLUMNS = [
    ['afcException', f => f.afc?.exception],
    ['afcWatchdog', f => f.afc?.watchdog],
    ['fdcRestart', f => f.fdcRestart],
    ['spinnerUnderCurrent', f => f.spinner?.underCurrent],
    ['spinnerUnderVoltage', f => f.spinner?.underVoltage],
    ['spinnerDriveComm', f => f.spinner?.driveComm],
    ['spinnerOther', f => f.spinner?.other],
    ['augerFeedStuck', f => f.auger?.feedStuck],
    ['augerPartialFeeding', f => f.auger?.partialFeeding],
    ['augerEncoder', f => f.auger?.encoder],
    ['fdcComm', f => f.fdcComm],
];

// Same category_key strings as CAT_B_BREAKDOWN_COLUMNS below (minus
// afcPowerOn / spinnerUnderVoltage, neither of which CAT_B_CONDITION in
// api/feeder-issues-source.js ever produces) — used to resolve each
// catBDevices row's human-readable label before it's persisted, the same
// way CYCLE_FAIL_REASON resolves reason_label for Cat A. Read back verbatim
// from category_label afterwards — see interfaces/db/feeder-issues-daily.js.
const CAT_B_CATEGORY_LABELS = {
    afcException: 'AFC Exception / Panic',
    afcWatchdog: 'AFC Watchdog',
    fdcRestart: 'FDC Restart',
    spinnerUnderCurrent: 'Spinner - Under Current',
    spinnerDriveComm: 'Spinner - Drive Communication',
    spinnerOther: 'Spinner - Other',
    augerFeedStuck: 'Auger - Feed Stuck',
    augerPartialFeeding: 'Auger - Partial Feeding',
    augerEncoder: 'Auger - Encoder',
    fdcComm: 'FDC Communication',
};

// Persist catBDevices (api/feeder-issues-summary.js's getFeederIssuesSummaryData
// — the per-device, per-category Cat B breakdown, mirroring catADevices) into
// iot.device_cat_b_reason_daily, one row per device+category_key, so that
// breakdown survives after the source iom.monitoring_alarms rows it came
// from age out — same idea/idempotency as saveCycleFailReasonsDaily, with
// category_key (a string) in place of Cat A's numeric reason_code. This is
// the RAW per-device breakdown (not yet excluded against that day's Cat A
// device set) — the /cat-b-devices read endpoint in api/feeder-issues-daily.js
// applies that exclusion itself, once, at read time.
const saveCatBReasonsDaily = async (targetDate, catBDevices) => {
    const rows = (catBDevices || []).flatMap(d =>
        (d.categories || []).map(c => [
            targetDate, d.farm_id || '', d.farm_name || null,
            d.deviceId, d.feederLocationId || null,
            d.pondName || null, d.locationName || null,
            c.key, CAT_B_CATEGORY_LABELS[c.key] || c.key, c.count || 0,
        ])
    );
    if (!rows.length) return 0;

    const cols = [
        'report_date', 'farm_id', 'farm_name', 'device_id', 'feeder_location_id',
        'pond_name', 'location_name',
        'category_key', 'category_label', 'occurrence_count',
    ];
    const values = [];
    const tuples = [];
    let p = 1;
    for (const rowVals of rows) {
        tuples.push('(' + rowVals.map(() => `$${p++}`).join(',') + ')');
        values.push(...rowVals);
    }
    const updateSet = cols
        .filter(c => !['report_date', 'farm_id', 'device_id', 'category_key'].includes(c))
        .map(c => `${c} = EXCLUDED.${c}`).join(', ');
    const sql = `INSERT INTO iot.device_cat_b_reason_daily (${cols.join(', ')}) VALUES ${tuples.join(', ')}
        ON CONFLICT (report_date, farm_id, device_id, category_key)
        DO UPDATE SET ${updateSet}, updated_at = CURRENT_TIMESTAMP`;
    await pool.query(sql, values);
    return rows.length;
};

// Persist emptyHoppers (api/feeder-issues-summary.js's
// getFeederIssuesSummaryData — the per-device Empty Hopper detail behind the
// Empty Alarm Devices column, mirroring catADevices/catBDevices) into
// iot.device_empty_hopper_daily, one row per device, so that detail survives
// after the source iot.feeder_readings rows it came from age out — same
// idea/idempotency as saveCycleFailReasonsDaily. "Empty hopper" is NOT an
// alarm/exception event (unlike Cat B) — empty_cycles is simply that
// device's own daily peak (MAX) empty_cycles reading (see empty_hopper_detail
// in api/feeder-issues-source.js), already >3 — the same threshold the Empty
// Alarm Devices count uses.
const saveEmptyHoppersDaily = async (targetDate, emptyHoppers) => {
    const rows = (emptyHoppers || [])
        .filter(d => d.deviceId)
        .map(d => [
            targetDate, d.farm_id || '', d.farm_name || null,
            d.deviceId, d.feederLocationId || null,
            d.pondName || null, d.locationName || null,
            d.emptyCycles || 0,
        ]);
    if (!rows.length) return 0;

    const cols = [
        'report_date', 'farm_id', 'farm_name', 'device_id', 'feeder_location_id',
        'pond_name', 'location_name', 'empty_cycles',
    ];
    const values = [];
    const tuples = [];
    let p = 1;
    for (const rowVals of rows) {
        tuples.push('(' + rowVals.map(() => `$${p++}`).join(',') + ')');
        values.push(...rowVals);
    }
    const updateSet = cols
        .filter(c => !['report_date', 'farm_id', 'device_id'].includes(c))
        .map(c => `${c} = EXCLUDED.${c}`).join(', ');
    const sql = `INSERT INTO iot.device_empty_hopper_daily (${cols.join(', ')}) VALUES ${tuples.join(', ')}
        ON CONFLICT (report_date, farm_id, device_id)
        DO UPDATE SET ${updateSet}, updated_at = CURRENT_TIMESTAMP`;
    await pool.query(sql, values);
    return rows.length;
};

const saveFeederIssuesSummaryDaily = async (targetDate, farms) => {
    const rows = (farms || []).map(f => {
        const catBBreakdown = Object.fromEntries(
            CAT_B_BREAKDOWN_COLUMNS.map(([key, pick]) => {
                const c = pick(f);
                return [key, { count: c?.n || 0, devices: c?.m || 0 }];
            })
        );
        return [
            targetDate,
            f.server_name || null,
            f.farm_id || '',
            f.farm_name || null,
            f.timezone || null,
            f.reset_time || 0,
            f.total_feeders || 0,
            f.active_feeders || 0,
            f.feedersFed || 0,
            f.catA?.n || 0,
            f.catASeverity?.superCritical || 0,
            f.catASeverity?.critical || 0,
            f.catA?.m || 0,
            f.catB?.n || 0,
            f.emptyAlarm?.n || 0,
            f.emptyAlarm?.m || 0,
            f.offline || 0,
            f.feedDispensed ?? null,
            f.feedExpected ?? null,
            f.feedEmptyCyclesFeed ?? null,
            JSON.stringify(catBBreakdown),
        ];
    });
    if (!rows.length) return 0;

    const cols = [
        'report_date', 'server_name', 'farm_id', 'farm_name',
        'timezone', 'reset_time',
        'total_feeders', 'active_feeders', 'feeders_fed',
        'cat_a_count', 'cat_a_super_critical', 'cat_a_critical', 'cat_a_cycles',
        'cat_b_count',
        'empty_alarm_devices', 'empty_alarm_cycles', 'offline_count',
        'feed_dispensed_t', 'feed_expected_t', 'feed_empty_cycles_kg',
        'cat_b_breakdown',
    ];
    const values = [];
    const tuples = [];
    let p = 1;
    for (const rowVals of rows) {
        tuples.push('(' + rowVals.map(() => `$${p++}`).join(',') + ')');
        values.push(...rowVals);
    }
    const updateSet = cols
        .filter(c => !['report_date', 'farm_id'].includes(c))
        .map(c => `${c} = EXCLUDED.${c}`).join(', ');
    const sql = `INSERT INTO iot.feeder_issues_summary_daily (${cols.join(', ')}) VALUES ${tuples.join(', ')}
        ON CONFLICT (report_date, farm_id)
        DO UPDATE SET ${updateSet}, updated_at = CURRENT_TIMESTAMP`;
    await pool.query(sql, values);
    return rows.length;
};

// Persist all four durable tables for one date. Each save is independently
// wrapped so one failing never blocks the others, and this never throws —
// safe to fire-and-forget from setImmediate after the report is sent.
const persistDaily = async (date, farms, catADevices, catBDevices, emptyHoppers) => {
    try {
        const saved = await saveCycleFailReasonsDaily(date, catADevices);
        console.log(`Saved cycle fail reasons for ${date}: ${saved} rows → iot.device_cycle_fail_reason_daily`);
    } catch (e) {
        console.error(`Failed to save cycle fail reasons for ${date}: ${e.message}`);
    }
    try {
        const savedCatB = await saveCatBReasonsDaily(date, catBDevices);
        console.log(`Saved Cat B reasons for ${date}: ${savedCatB} rows → iot.device_cat_b_reason_daily`);
    } catch (e) {
        console.error(`Failed to save Cat B reasons for ${date}: ${e.message}`);
    }
    try {
        const savedEmptyHoppers = await saveEmptyHoppersDaily(date, emptyHoppers);
        console.log(`Saved empty hoppers for ${date}: ${savedEmptyHoppers} rows → iot.device_empty_hopper_daily`);
    } catch (e) {
        console.error(`Failed to save empty hoppers for ${date}: ${e.message}`);
    }
    try {
        const savedSummary = await saveFeederIssuesSummaryDaily(date, farms);
        console.log(`Saved feeder issues summary for ${date}: ${savedSummary} farm rows → iot.feeder_issues_summary_daily`);
    } catch (e) {
        console.error(`Failed to save feeder issues summary for ${date}: ${e.message}`);
    }
};

/**
 * Generate the "Feeder Issues Summary" image for a single date, across every
 * active farm on every configured server, and send it to WhatsApp. The two
 * durable-table writes (iot.device_cycle_fail_reason_daily,
 * iot.feeder_issues_summary_daily) run on setImmediate AFTER the send so they
 * never delay the report.
 * @param {string} dateString  target date (YYYY-MM-DD)
 * @param {{saveOnly?: boolean}} [opts]  saveOnly: persist the Category-A
 *        device/reason breakdown (iot.device_cycle_fail_reason_daily) and the
 *        farm-wise summary (iot.feeder_issues_summary_daily) synchronously but
 *        skip the image render + WhatsApp send. Used for backfilling those
 *        tables without re-sending old reports (see
 *        scripts/backfill-device-cycle-fail-reason-daily.js).
 */
export const generateFeederIssuesSummaryImage = async (dateString, { saveOnly = false } = {}) => {
    try {
        console.log('Fetching feeder issues summary data from getFeederIssuesSummaryData...');
        const data = await getFeederIssuesSummaryData(dateString);
        const { reportDate, farms, totals, catADevices, catBDevices, emptyHoppers } = data;

        if (farms.length === 0) {
            throw new Error(`No active farm data found for date: ${dateString}`);
        }

        // saveOnly (backfill): persist all durable tables synchronously and
        // stop — no render, no send. The caller's loop needs the writes to
        // have landed before it moves to the next date. repeatedCount isn't
        // attached on this path, so saveCycleFailReasonsDaily's
        // repeated_count_15d falls back to that day's own reason_count.
        if (saveOnly) {
            await persistDaily(data.date, farms, catADevices, catBDevices, emptyHoppers);
            return { saved: true, date: data.date, devices: (catADevices || []).length };
        }

        // attachRepeatedDayCounts folds today's in-memory counts onto the
        // persisted history itself, so it doesn't need today's row saved
        // first — the persist is deferred to after the send (below).
        await attachRepeatedDayCounts(data.date, catADevices);

        const html = buildHtml(data);

        let imageBase64 = '';
        let retryCount = 0;
        const maxRetries = 3;
        while (retryCount < maxRetries && !imageBase64) {
            try {
                const imageBuffer = await renderImage(html);
                imageBase64 = imageBuffer.toString('base64');
            } catch (error) {
                console.error(`Retry ${retryCount + 1}: renderImage failed:`, error.message);
                retryCount++;
                if (retryCount < maxRetries) await new Promise(r => setTimeout(r, 2000));
            }
        }
        if (!imageBase64) console.error('Local image generation failed for Feeder Issues Summary.');

        // ── WhatsApp send ──────────────────────────────────────────────────
        // Parent categories (AFC Restarts / Spinner Issues / Auger Issues)
        // aren't their own distinct-device union in the API response — only
        // their individual subcategory buckets are — so their n/m here are
        // plain sums of those buckets. That's exact for n (occurrence counts
        // are additive, never unioned) but only an upper bound for m if a
        // device hit more than one subcategory in the same window (same
        // caveat as comparing Category-B against its own bucket sum).
        const sumNM = (...cells) => cells.reduce((acc, c) => ({ n: acc.n + c.n, m: acc.m + c.m }), { n: 0, m: 0 });
        const fmtNM = (cell) => `${cell.n} (${cell.m})`;
        const afcTotal = sumNM(totals.afc.exception, totals.afc.watchdog, totals.afc.poweron);
        const spinnerTotal = sumNM(totals.spinner.underCurrent, totals.spinner.underVoltage, totals.spinner.driveComm, totals.spinner.other);
        const augerTotal = sumNM(totals.auger.feedStuck, totals.auger.partialFeeding, totals.auger.encoder);
        // "Total Alarms" excludes Power-On resets — count subtracts exactly
        // (occurrence counts are additive), but devices reuses Category-B's
        // own union count rather than subtracting Power-On's device count
        // from totalIssue's, since that subtraction isn't valid when a
        // device has both a Power-On reset and another fault the same day.
        const totalAlarmsExclPowerOn = {
            count: totals.totalIssue.count - totals.afc.poweron.n,
            devices: totals.catB.n,
        };

        const whatsappMessage = `Report Date: ${reportDate}

🔴 Total Feeders: ${totals.total_feeders} / Active: ${totals.active_feeders}
🛠️ Impacted Feeders Category A: ${totals.catA.pct}% (${totals.catA.n})
🛠️ Impacted Feeders Category B: ${totals.catB.pct}% (${totals.catB.n})

🟢 Total Dispensed Feed/Expected: ${totals.feedDispensed}T/${totals.feedExpected}T (Empty Cycles Feed: ${totals.feedEmptyCyclesFeed} kg)

⚪ Total Alarms: ${totalAlarmsExclPowerOn.count} (${totalAlarmsExclPowerOn.devices})
🔵 AFC Restarts: ${fmtNM(afcTotal)}
    🔴 Exception: ${fmtNM(totals.afc.exception)}
    🔴 Watchdog: ${fmtNM(totals.afc.watchdog)}
    🔴 Power-On: ${fmtNM(totals.afc.poweron)}

🔵 FDC Restarts: ${fmtNM(totals.fdcRestart)}
🟠 Spinner Issues: ${fmtNM(spinnerTotal)}
       🔴 Under Current: ${fmtNM(totals.spinner.underCurrent)}
       🔴 Under voltage: ${fmtNM(totals.spinner.underVoltage)}
       🔴 Drive Communication: ${fmtNM(totals.spinner.driveComm)}
       🔴 Other Fault: ${fmtNM(totals.spinner.other)}

🟠 Auger Issues: ${fmtNM(augerTotal)}
       🔴 Feed Stuck: ${fmtNM(totals.auger.feedStuck)}
       🔴 Partial Feeding: ${fmtNM(totals.auger.partialFeeding)}
       🔴 Encoder: ${fmtNM(totals.auger.encoder)}

🟢 FDC Communication: ${fmtNM(totals.fdcComm)}`;

        const apiKey = process.env.PERISKCOPE_API_KEY;
        const fromNumber = process.env.PERISKCOPE_NUMBER;
        if (apiKey && fromNumber) {
            const fallbackRecipients = ['918688264447@c.us'];
            const recipients = process.env.FEEDER_ISSUES_SUMMARY_GROUP_PHONE_NUMBERS?.split(',') || fallbackRecipients;

            const chatIds = recipients.map((chatId) => {
                const trimmed = String(chatId).trim();
                return trimmed.includes('@') ? trimmed : `${trimmed}@c.us`;
            });

            // Queued rather than sent here: the consumer spaces sends out per WhatsApp
            // number, so a multi-recipient summary no longer hits Periskope at once.
            const results = await enqueueWhatsAppMessages(chatIds, {
                provider: 'periskope',
                message: whatsappMessage,
                media: imageBase64 ? {
                    type: 'image',
                    url: '',
                    filedata: imageBase64,
                    filename: `feeder_issues_summary_${reportDate.replace(/\//g, '-')}.png`,
                } : null,
                phone: fromNumber,
                apiKey,
                source: 'feeder-issues-summary'
            });

            const failed = results.filter(r => !r.queued);
            if (failed.length) {
                console.error(`Periskope feeder-issues-summary: ${failed.length}/${results.length} not queued (${failed.map(f => f.reason).join('; ')})`);
            }
        } else {
            console.error('PERISKCOPE_API_KEY / PERISKCOPE_NUMBER not set — skipping WhatsApp send for Feeder Issues Summary.');
        }

        // All durable-table writes run only now that the message has been
        // queued, and on the next tick so they never sit in front of the
        // send. persistDaily swallows its own errors.
        setImmediate(() => { persistDaily(data.date, farms, catADevices, catBDevices, emptyHoppers); });
    } catch (error) {
        console.error('Failed to generate Feeder Issues Summary image:', error);
        throw error;
    }
};

// Manual test invocation — uncomment to run locally. The short delay before
// exit lets the deferred (setImmediate) persistDaily() writes finish.
// const yesterday = new Date();
// yesterday.setDate(yesterday.getDate() - 1);
// generateFeederIssuesSummaryImage(yesterday.toISOString().split('T')[0])
//     .then(() => new Promise(r => setTimeout(r, 5000)))
//     .then(() => { console.log('Done'); process.exit(0); })
//     .catch(err => { console.error(err); process.exit(1); });
