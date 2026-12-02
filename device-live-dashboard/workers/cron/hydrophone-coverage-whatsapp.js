// Hydrophone Coverage by Pond — single-date, all active farms, all servers.
//
// All fetching/merging/shaping happens in api/hydrophone-coverage-summary.js
// (getHydrophoneCoverageData). This file only turns that result into an HTML
// page, rasterizes it locally via Puppeteer (same pattern as
// workers/cron/feeder-issues-summary-whatsapp.js's renderImage — launch,
// screenshot, close, no external rendering service), and sends it over
// Periskope. It knows nothing about REMOTE_STATS_SERVERS or per-server merge
// rules.
//
// The report lists every active pond (pond with an ACTIVE crop) whose DOC is
// past `minDoc` (default 15), grouped by farm and split into two sections by
// shrimp size (ABW >= 6 g vs < 6 g). Within each farm it shows which ponds are
// feeding in hydrophone mode that day (>= 1 hydrophone-mode dispense > 0 in
// iot.feeder_readings_timewise_agg_sync) and which are not. The headline is
// the count of ABW >= 6 g ponds NOT on hydrophone — the ones that should be.

import 'dotenv/config';
import puppeteer from 'puppeteer';
import { getHydrophoneCoverageData } from '../../api/hydrophone-coverage-summary.js';
import { enqueueWhatsAppMessages } from '../../interfaces/whatsapp-queue.js';

const DASH = '–';
const IMAGE_WIDTH = 1500;

// ────────────────────────────────────────────────────────────────────────────
// HTML — light "cream paper" theme matching the report mock.
// ────────────────────────────────────────────────────────────────────────────
const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const fmtAbw = (abw) => `${Number(abw).toFixed(1)}g`;
// Big (ABW > 6 g) section: red monospace pills. Small (ABW < 6 g) section: plain
// wrapped monospace text — matches the two distinct treatments in the mock.
const pondPill = (p) => `<span class="pill">${esc(p.pondName)}<span class="pill-meta">${p.doc}d, ${fmtAbw(p.abw)}</span></span>`;
const pondPlain = (p) => `<span class="pplain">${esc(p.pondName)} <span class="pplain-meta">(${p.doc}d, ${fmtAbw(p.abw)})</span></span>`;

const renderFarmRow = (farm, rowClass, theme) => {
    const onNames = farm.onHydrophone.map(p => esc(p.pondName)).join(', ');
    const notPonds = theme === 'big'
        ? farm.notOnHydrophone.map(pondPill).join(' ')
        : farm.notOnHydrophone.map(pondPlain).join(' ');
    const notClass = theme === 'big' ? 'pills' : 'plainlist';
    return `
    <tr class="${rowClass}">
        <td class="farm-cell">${esc(farm.farmName)}</td>
        <td class="total-cell">${farm.total}</td>
        <td class="on-cell">
            <div class="count-on">${farm.onHydrophone.length} pond${farm.onHydrophone.length === 1 ? '' : 's'}</div>
            <div class="names">${onNames || DASH}</div>
        </td>
        <td class="not-cell">
            <div class="count-not">${farm.notOnHydrophone.length} pond${farm.notOnHydrophone.length === 1 ? '' : 's'}</div>
            <div class="${notClass}">${notPonds || DASH}</div>
        </td>
    </tr>`;
};

const renderSection = (section, { title, subtitle, theme }) => {
    const { farmBlocks, totals } = section;
    const rows = farmBlocks.map((f, i) => renderFarmRow(f, i % 2 === 0 ? 'row-even' : 'row-odd', theme)).join('');
    const emptyRow = `<tr class="row-even"><td colspan="4" class="empty">No ponds in this size band</td></tr>`;
    return `
    <div class="section ${theme}">
        <div class="section-head">
            <span class="section-title">${esc(title)}</span>
            <span class="section-sub">${esc(subtitle)}</span>
        </div>
        <div class="section-frame">
        <table class="cov-table">
            <colgroup>
                <col style="width:150px;"><col style="width:56px;">
                <col style="width:330px;"><col>
            </colgroup>
            <thead>
                <tr>
                    <th>Farm</th>
                    <th>Total</th>
                    <th>On Hydrophone</th>
                    <th>Not On Hydrophone <span class="th-meta">(DOC, ABW)</span></th>
                </tr>
            </thead>
            <tbody>
                ${rows || emptyRow}
                <tr class="total-row">
                    <td>TOTAL</td>
                    <td>${totals.ponds}</td>
                    <td>${totals.onHydrophone} ponds</td>
                    <td>${totals.notOnHydrophone} ponds</td>
                </tr>
            </tbody>
        </table>
        </div>
    </div>`;
};

export const buildHtml = (data) => {
    const { reportDate, minDoc, abwSplit, flaggedCount, totals, sectionBig, sectionSmall } = data;

    const bigTitle = `ABW > ${abwSplit}g, DOC > ${minDoc}`;
    const smallTitle = `ABW < ${abwSplit}g, DOC > ${minDoc}`;
    const bigSub = `${sectionBig.totals.farms} farms · ${sectionBig.totals.ponds} ponds`;
    const smallSub = `${sectionSmall.totals.farms} farms · ${sectionSmall.totals.ponds} ponds`;

    const footer = `${totals.pondsTracked} ponds tracked total`
        + `  ·  ${sectionBig.totals.ponds} at ABW > ${abwSplit}g `
        + `(${sectionBig.totals.onHydrophone} on hydrophone · ${sectionBig.totals.notOnHydrophone} not on — flagged)`
        + `  ·  ${sectionSmall.totals.ponds} at ABW < ${abwSplit}g `
        + `(${sectionSmall.totals.onHydrophone} on · ${sectionSmall.totals.notOnHydrophone} not on)`;

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<style>
    * { box-sizing: border-box; }
    /* Sans for chrome/body, serif for display headings, monospace for pond codes
       — the mixed-family treatment used in the report mock. */
    body { margin: 0; padding: 34px 40px 26px; background: #f0ede4; color: #21201c;
           font-family: -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; }
    .serif { font-family: Georgia, 'Times New Roman', 'Liberation Serif', serif; }
    .top { display: flex; justify-content: space-between; align-items: flex-start;
           border-bottom: 3px solid #1a1a1a; padding-bottom: 16px; }
    .title { font-family: Georgia, 'Times New Roman', 'Liberation Serif', serif;
             font-size: 40px; font-weight: 700; margin: 0; letter-spacing: -0.5px; }
    .subtitle { font-size: 14px; color: #6a675e; margin-top: 5px; }
    .kpi { text-align: right; }
    .kpi-track { font-size: 12px; color: #7a776c; margin-bottom: 5px; }
    .kpi-box { display: inline-flex; align-items: center; gap: 14px; background: #b22a22;
               color: #fff; border-radius: 4px; padding: 11px 18px; }
    .kpi-num { font-family: Georgia, 'Times New Roman', serif; font-size: 40px; font-weight: 700; line-height: 1; }
    .kpi-label { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.4px; text-align: left; line-height: 1.35; }
    .section { margin-top: 30px; }
    .section-head { display: flex; align-items: baseline; gap: 12px; margin-bottom: 8px; }
    .section-title { font-family: Georgia, 'Times New Roman', serif; font-size: 23px; font-weight: 700; }
    .big .section-title { color: #1a6b5a; }
    .small .section-title { color: #5b6673; }
    .section-sub { font-size: 12px; color: #7a776c; }
    /* Big section: rounded teal-framed card. Small section: plain table. */
    .big .section-frame { border: 3px solid #1a6b5a; border-radius: 10px; overflow: hidden; }
    .cov-table { width: 100%; border-collapse: collapse; }
    .cov-table thead th { background: #1a6b5a; color: #e9f3ef; font-size: 12px; font-weight: 700;
                          text-transform: uppercase; letter-spacing: 0.5px; text-align: left; padding: 10px 14px; }
    .small .cov-table thead th { background: #5b6673; }
    .th-meta { text-transform: none; font-weight: 400; opacity: 0.85; font-size: 11px; }
    .cov-table td { padding: 11px 14px; vertical-align: top; font-size: 13px; border-top: 1px solid #e0dcce; }
    .small .cov-table td { border-top: 1px solid #e6e3d7; }
    .big .row-even td { background: #f6f3ea; }
    .big .row-odd td  { background: #dceae4; }
    .small .row-even td { background: #fbfaf5; }
    .small .row-odd td  { background: #f1efe6; }
    .farm-cell { font-weight: 700; font-size: 13px; white-space: nowrap; }
    .total-cell { font-family: Georgia, 'Times New Roman', serif; font-weight: 700; font-size: 19px; text-align: center; }
    .count-on { color: #196b34; font-weight: 700; margin-bottom: 3px; }
    .count-not { color: #995214; font-weight: 700; margin-bottom: 5px; }
    .names { color: #33302a; font-weight: 600; font-family: 'DejaVu Sans Mono', 'Courier New', monospace; font-size: 11.5px; line-height: 1.55; }
    .pills { display: flex; flex-wrap: wrap; gap: 5px; }
    .pill { display: inline-flex; align-items: baseline; gap: 6px; background: #9e241c; color: #fff;
            border-radius: 3px; padding: 3px 7px; font-family: 'DejaVu Sans Mono', 'Courier New', monospace;
            font-size: 11px; font-weight: 700; }
    .pill-meta { font-weight: 700; opacity: 1; }
    .plainlist { display: flex; flex-wrap: wrap; column-gap: 20px; row-gap: 4px;
                 color: #4a473f; font-family: 'DejaVu Sans Mono', 'Courier New', monospace; font-size: 11.5px; }
    .pplain { white-space: nowrap; font-weight: 700; }
    .pplain-meta { color: #33302a; font-weight: 700; }
    .empty { color: #8a8778; font-style: italic; }
    .total-row td { background: #1a6b5a !important; color: #fff; font-weight: 700; font-size: 13px; }
    .small .total-row td { background: #5b6673 !important; }
    .footer { margin-top: 26px; border-top: 3px solid #1a1a1a; padding-top: 12px; font-size: 12px; color: #55524a; }
</style>
</head>
<body>
    <div class="top">
        <div>
            <h1 class="title">Hydrophone Coverage by Pond</h1>
            <div class="subtitle">Every pond, by farm — DOC &gt; ${minDoc}, split by shrimp size (ABW)</div>
        </div>
        <div class="kpi">
            <div class="kpi-track">${totals.pondsTracked} ponds tracked · ${esc(reportDate)}</div>
            <div class="kpi-box">
                <span class="kpi-num">${flaggedCount}</span>
                <span class="kpi-label">ABW &gt; ${abwSplit}g &amp;<br>not on hydrophone</span>
            </div>
        </div>
    </div>

    ${renderSection(sectionBig, { title: bigTitle, subtitle: bigSub, theme: 'big' })}
    ${renderSection(sectionSmall, { title: smallTitle, subtitle: smallSub, theme: 'small' })}

    <div class="footer">${esc(footer)}</div>
</body>
</html>`;
};

// ────────────────────────────────────────────────────────────────────────────
// Render the HTML to a full-page PNG via Puppeteer — same pattern as
// workers/cron/feeder-issues-summary-whatsapp.js's renderImage.
// ────────────────────────────────────────────────────────────────────────────
export const renderImage = async (html) => {
    const browser = await puppeteer.launch({
        headless: 'new',
        args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
    try {
        const page = await browser.newPage();
        await page.setViewport({ width: IMAGE_WIDTH, height: 800, deviceScaleFactor: 2 });
        await page.setContent(html, { waitUntil: 'networkidle0', timeout: 60_000 });
        return await page.screenshot({ type: 'png', fullPage: true, omitBackground: false });
    } finally {
        await browser.close();
    }
};

const buildWhatsAppMessage = (data) => {
    const { reportDate, minDoc, abwSplit, flaggedCount, totals, sectionBig, sectionSmall } = data;

    return `Report Date: ${reportDate}

🔴 ABW ≥ ${abwSplit}g & NOT on hydrophone: ${flaggedCount}
📊 ${totals.pondsTracked} active ponds tracked (DOC > ${minDoc})

🟢 ABW ≥ ${abwSplit}g: ${sectionBig.totals.ponds} ponds — ${sectionBig.totals.onHydrophone} on hydrophone, ${sectionBig.totals.notOnHydrophone} not
🔵 ABW < ${abwSplit}g: ${sectionSmall.totals.ponds} ponds — ${sectionSmall.totals.onHydrophone} on hydrophone, ${sectionSmall.totals.notOnHydrophone} not`;
};

/**
 * Generate the "Hydrophone Coverage by Pond" image for a single date, across
 * every active farm on every configured server, and send it to WhatsApp.
 * @param {string} dateString  target date (YYYY-MM-DD)
 * @param {{ minDoc?: number }} [opts]
 */
export const generateHydrophoneCoverageImage = async (dateString, { minDoc = 15 } = {}) => {
    try {
        console.log('Fetching hydrophone coverage data from getHydrophoneCoverageData...');
        const data = await getHydrophoneCoverageData(dateString, { minDoc });

        if (data.totals.pondsTracked === 0) {
            throw new Error(`No active ponds with DOC > ${minDoc} found for date: ${dateString}`);
        }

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
        if (!imageBase64) console.error('Local image generation failed for Hydrophone Coverage.');

        const whatsappMessage = buildWhatsAppMessage(data);

        const apiKey = process.env.PERISKCOPE_API_KEY;
        const fromNumber = process.env.PERISKCOPE_NUMBER;
        if (apiKey && fromNumber) {
            const fallbackRecipients = ['918688264447@c.us'];
            const recipients = process.env.HYDROPHONE_COVERAGE_GROUP_PHONE_NUMBERS?.split(',') || fallbackRecipients;

            const chatIds = recipients.map((chatId) => {
                const trimmed = String(chatId).trim();
                return trimmed.includes('@') ? trimmed : `${trimmed}@c.us`;
            });

            const results = await enqueueWhatsAppMessages(chatIds, {
                provider: 'periskope',
                message: whatsappMessage,
                media: imageBase64 ? {
                    type: 'image',
                    url: '',
                    filedata: imageBase64,
                    filename: `hydrophone_coverage_${data.reportDate.replace(/\//g, '-')}.png`,
                } : null,
                phone: fromNumber,
                apiKey,
                source: 'hydrophone-coverage',
            });

            const failed = results.filter(r => !r.queued);
            if (failed.length) {
                console.error(`Periskope hydrophone-coverage: ${failed.length}/${results.length} not queued (${failed.map(f => f.reason).join('; ')})`);
            }
        } else {
            console.error('PERISKCOPE_API_KEY / PERISKCOPE_NUMBER not set — skipping WhatsApp send for Hydrophone Coverage.');
        }
    } catch (error) {
        console.error('Failed to generate Hydrophone Coverage image:', error);
        throw error;
    }
};

// Manual test invocation — uncomment to run locally.
// const yesterday = new Date();
// yesterday.setDate(yesterday.getDate() - 1);
// generateHydrophoneCoverageImage(yesterday.toISOString().split('T')[0])
//     .then(() => new Promise(r => setTimeout(r, 3000)))
//     .then(() => { console.log('Done'); process.exit(0); })
//     .catch(err => { console.error(err); process.exit(1); });
