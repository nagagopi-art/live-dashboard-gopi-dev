// Support Ticket Daily Report — v2 (Chart.js dashboard, rendered to PNG).
//
// Pipeline:
//   1. Fetch all tickets via getSupportTicketsFromDB (same query the API uses).
//   2. Run compute() locally — ported verbatim from
//      workers/cron/support-ticket-daily-report-v2-template.html so the
//      shape of the computed report matches what the HTML expects.
//   3. Load the HTML template, replace __EMBEDDED_REPORT_JSON__ with the
//      computed JSON.
//   4. Launch Puppeteer at 2x device scale, render the HTML, wait for
//      Chart.js to finish, then page.screenshot({fullPage:true}).
//   5. Send the PNG to each chat in SUPPORT_TICKETS_SUMMARY_PHONE_NUMBERS via
//      Periskope as an image.

import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import fetch from 'node-fetch';
import puppeteer from 'puppeteer';
import { getSupportTickets as getSupportTicketsFromDB } from '../../interfaces/db/support/support_tickets.js';
import { computeDashboard } from '../../utils/support-dashboard-metrics.js';
import { logger } from '../../interfaces/logger.js';
import { enqueueWhatsAppMessages } from '../../interfaces/whatsapp-queue.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE_PATH = path.join(__dirname, 'support-ticket-daily-report-v2-template.html');

// ────────────────────────────────────────────────────────────────────────────
// Render the HTML template with the computed report inlined.
// ────────────────────────────────────────────────────────────────────────────
const buildHtml = (report) => {
    const template = fs.readFileSync(TEMPLATE_PATH, 'utf8');
    return template.replace('__EMBEDDED_REPORT_JSON__', JSON.stringify(report));
};

// ────────────────────────────────────────────────────────────────────────────
// Render the HTML to a full-page PNG via Puppeteer.
// 2x device scale keeps charts sharp; full-page screenshot captures the
// entire dashboard in one image regardless of height. WhatsApp / Periskope
// preview images reliably, unlike non-standard-size PDFs.
// ────────────────────────────────────────────────────────────────────────────
const renderImage = async (html) => {
    const browser = await puppeteer.launch({
        headless: 'new',
        args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
    try {
        const page = await browser.newPage();
        await page.setViewport({ width: 1500, height: 1200, deviceScaleFactor: 2 });

        // Skip the template's live API refetch — it would hit dev-api.nextvue.io
        // and either hang or fail; we already have the data inlined.
        await page.setRequestInterception(true);
        page.on('request', (req) => {
            const url = req.url();
            if (url.includes('dev-api.nextvue.io') || url.includes('/api/support/getSupportTickets')) {
                return req.abort();
            }
            req.continue();
        });

        await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: 60_000 });

        // Wait for Chart.js to load + draw.
        await page.waitForFunction(() => typeof window.Chart !== 'undefined', { timeout: 30_000 });
        await page.evaluate(() => new Promise(r => setTimeout(r, 1500)));

        // Hide the live indicator + refresh button (irrelevant in a static image).
        await page.evaluate(() => {
            const live = document.querySelector('.meta .live');  if (live) live.style.display = 'none';
            const btn  = document.getElementById('refreshBtn'); if (btn) btn.style.display = 'none';
        });

        const imageBuffer = await page.screenshot({
            type: 'png',
            fullPage: true,
            omitBackground: false,
        });
        return imageBuffer;
    } finally {
        await browser.close();
    }
};

// ────────────────────────────────────────────────────────────────────────────
// Build the compact text snapshot that goes as the Periskope `message` body.
// Mirrors the WhatsApp format the team requested.
// ────────────────────────────────────────────────────────────────────────────
const buildSnapshotText = (snapshot, dateStr) => {
    const s = snapshot || {};
    const fmt = (e) => e ? `${e.name} (${e.count})` : '--';
    const dispDate = (() => {
        const d = new Date(dateStr);
        const dd = String(d.getDate()).padStart(2, '0');
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        return `${dd}-${mm}-${d.getFullYear()}`;
    })();
    // Category breakdown for a status-bucket. Returns indented lines or '   --'.
    const breakdown = (obj) => {
        const entries = Object.entries(obj || {}).sort((a, b) => b[1] - a[1]);
        return entries.length
            ? entries.map(([cat, n]) => `   - ${cat}: ${n}`).join('\n')
            : '   --';
    };
    // Created-today uses the IST calendar day; "yesterday" = the previous calendar day.
    const createdToday = s.createdToday ?? 0;
    const createdYest  = s.createdYesterday ?? 0;
    const createdDiff  = createdToday - createdYest;
    const createdCmp   = createdDiff === 0
        ? '➖ Same as yesterday'
        : `${createdDiff > 0 ? '🔺' : '🔻'} ${Math.abs(createdDiff)} compared to yesterday`;
    return `✨ *SUPPORT SNAPSHOT*
----------------------------
* Created (Today): ${createdToday} critical ${s.createdTodayCritical ?? 0} (${createdCmp})
${breakdown(s.createdTodayByCategory)}
* Closed (Today): ${s.closedToday ?? 0}

📍 *TOP (TODAY)*
* Farm: ${fmt(s.topFarm)}
* Pond: ${fmt(s.topPond)}
* Category: ${fmt(s.topCategory)}
* Assignee: ${fmt(s.topAssignee)}

📊 Snapshot: ${dispDate}`;
};

// ────────────────────────────────────────────────────────────────────────────
// Send the PNG to each chat as a Periskope "image".
// ────────────────────────────────────────────────────────────────────────────
const sendImageToPeriskope = async (imageBuffer, dateStr, snapshot) => {
    const chatIdsRaw = process.env.SUPPORT_TICKETS_SUMMARY_PHONE_NUMBERS || '';
    const chatIds = chatIdsRaw.split(',').map(s => s.trim()).filter(Boolean);
    if (!chatIds.length) {
        logger.warn('SUPPORT_TICKETS_SUMMARY_PHONE_NUMBERS not set; skipping send.');
        return;
    }

    const filedata = imageBuffer.toString('base64');
    const filename = `support-dashboard-${dateStr}.png`;
    const message = buildSnapshotText(snapshot, dateStr);

    // Queued rather than sent here: the consumer spaces sends out per WhatsApp
    // number instead of firing every recipient at once.
    const results = await enqueueWhatsAppMessages(chatIds, {
        provider: 'periskope',
        message,
        media: { type: 'image', url: '', filedata, filename },
        phone: process.env.PERISKCOPE_NUMBER,
        apiKey: process.env.PERISKCOPE_API_KEY,
        source: 'support-ticket-report-v2'
    });

    results.forEach((r, i) => {
        if (r.queued) logger.info(`Periskope image queued → ${chatIds[i]}`);
        else logger.error(`Periskope image not queued → ${chatIds[i]}: ${r.reason}`);
    });
};

// ────────────────────────────────────────────────────────────────────────────
// Entry point — fetch tickets, compute, render, send.
// ────────────────────────────────────────────────────────────────────────────
export const generateSupportTicketDailyReportV2 = async ({ targetDate = null, saveImageTo = null } = {}) => {
    logger.info('Starting Support Ticket Daily Report v2 (Chart.js dashboard → PNG)...');

    const tickets = await getSupportTicketsFromDB({});
    logger.info(`Fetched ${tickets.length} tickets.`);

    const report = computeDashboard(tickets);
    logger.info(`Computed report: total=${report.kpi.total} active=${report.kpi.active} closed=${report.kpi.closed}`);

    const html = buildHtml(report);
    const imageBuffer = await renderImage(html);
    logger.info(`PNG generated (${imageBuffer.length} bytes).`);

    const dateStr = (targetDate ? new Date(targetDate) : new Date()).toISOString().slice(0, 10);
    if (saveImageTo) {
        fs.writeFileSync(saveImageTo, imageBuffer);
        logger.info(`PNG saved locally: ${saveImageTo}`);
    }

    await sendImageToPeriskope(imageBuffer, dateStr, report.snapshot);
    logger.info('Report sent.');
};

// ─── TEST INVOCATION ────────────────────────────────────────────────────────
// Run directly:
//   node workers/cron/support-ticket-daily-report-v2.js
//
// Optional env vars:
//   SAVE_IMAGE_TO=/tmp/dashboard.png    also write the PNG to disk
//   SUPPORT_TICKETS_SUMMARY_PHONE_NUMBERS=''   leave blank to skip Periskope send
//
// COMMENT THIS BLOCK OUT before pushing to live so the scheduler is the only
// thing that triggers the report.
// generateSupportTicketDailyReportV2({ saveImageTo: process.env.SAVE_IMAGE_TO || null })
//     .then(() => {
//         console.log('\n🎉 Success! Support Ticket Dashboard v2 generated.');
//         process.exit(0);
//     })
//     .catch(err => {
//         console.error('\n💥 Error:', err.message);
//         console.error(err.stack || err);
//         process.exit(1);
//     });
