import 'dotenv/config';
import { DateTime } from 'luxon';
import { pool } from '../../interfaces/db/db_context.js';
import { logger } from '../../interfaces/logger.js';
import fetch from 'node-fetch';
import browserPool from '../../utils/puppeteer-pool.js';
import { enqueueWhatsAppMessage } from '../../interfaces/whatsapp-queue.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const generateAndSendSummaryReport = async (groupChatId, farmName, timezone, fromEpoch, toEpoch) => {
    let browser = null;
    try {
        const formatDate = (epoch) => {
            const d = new Date(Number(epoch));
            const pad = (n) => n.toString().padStart(2, '0');
            return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
        };

        const fromStr = formatDate(fromEpoch);
        const toStr = formatDate(toEpoch);

        logger.info(`Generating summary report for ${farmName} (${groupChatId}) from ${fromStr} to ${toStr}`);

        // 1. Fetch JSON from summary service
        const summaryResponse = await fetch('http://35.154.225.172:9333/summary', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: groupChatId, from: fromEpoch, to: toEpoch })
        });

        if (!summaryResponse.ok) {
            const errorText = await summaryResponse.text();
            throw new Error(`Summary API failed (${summaryResponse.status}): ${errorText}`);
        }

        const summaryData = await summaryResponse.json();
        logger.info(`Summary data received for ${farmName}`);
        // console.log(`Summary JSON for ${farmName}:`, JSON.stringify(summaryData, null, 2));

        // Skip if no meaningful data
        const summaryPayload = summaryData.summary || summaryData;
        const faultsCheck = summaryPayload.fault_tracker || [];
        const insightsCheck = summaryPayload.technical_insights || [];
        const openActionsCheck = summaryPayload.open_action_items || [];
        if (faultsCheck.length === 0 && insightsCheck.length === 0 && openActionsCheck.length === 0) {
            logger.info(`No faults, insights, or open actions for ${farmName} — skipping message`);
            return { success: true, message: 'No data to report', skipped: true };
        }

        // 2. Generate HTML from JSON data
        const generateHTML = (data, metadata) => {
            const faults = data.fault_tracker || [];
            const insights = data.technical_insights || [];
            const openActions = data.open_action_items || [];
            const openIssuesCount = openActions.length;

            const faultRows = faults.map(fault => {
                const isResolved = fault.result?.toLowerCase().includes('resolved') && !fault.result?.toLowerCase().includes('unresolved');
                return `
          <tr>
            <td><span class="pond-tag">${fault.pond || ''}</span></td>
            <td><span class="module-tag">${fault.equipment || ''}</span></td>
            <td><span class="fault-type">${fault.fault_type || ''}</span></td>
            <td><span class="action-text">${fault.action_taken || ''}</span></td>
            <td>
              ${isResolved
                ? '<span class="status-badge resolved"><span class="status-dot"></span>Resolved</span>'
                : '<span class="status-badge unresolved"><span class="status-dot"></span>Unresolved</span>'}
            </td>
          </tr>`;
            }).join('');

            return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<title>Fault Tracker Report</title>
<style>
*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
:root {
    --bg: #0a0d13; --surface: #111520; --surface2: #171d2e;
    --border: rgba(255,255,255,0.07); --text: #e8eaf0; --muted: #6b7393;
    --accent: #4f8ef7; --accent-glow: rgba(79,142,247,0.15);
    --red: #f75a5a; --red-glow: rgba(247,90,90,0.12);
    --green: #3ecf8e; --green-glow: rgba(62,207,142,0.12);
    --yellow: #f5a623; --yellow-glow: rgba(245,166,35,0.12);
}
body { background: var(--bg); color: var(--text); font-family: Arial, sans-serif; padding: 32px 16px; }
.container { max-width: 960px; margin: 0 auto; }
.header { display: flex; align-items: flex-start; justify-content: space-between; margin-bottom: 40px; }
.eyebrow { font-size: 12px; letter-spacing: 0.18em; text-transform: uppercase; color: var(--accent); margin-bottom: 8px; font-weight: 500; }
.title { font-size: 36px; font-weight: 800; color: #fff; line-height: 1.1; letter-spacing: -0.02em; }
.title span { color: var(--accent); }
.header-meta { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }
.group-badge { background: var(--accent-glow); border: 1px solid rgba(79,142,247,0.25); color: var(--accent); font-size: 13px; letter-spacing: 0.1em; text-transform: uppercase; padding: 4px 12px; border-radius: 100px; font-weight: 500; }
.timestamp { font-size: 13px; color: var(--muted); }
.stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-bottom: 32px; }
.stat-card { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 20px 24px; position: relative; overflow: hidden; }
.stat-label { font-size: 11px; letter-spacing: 0.16em; text-transform: uppercase; color: var(--muted); margin-bottom: 10px; }
.stat-value { font-size: 36px; font-weight: 800; color: #fff; line-height: 1; }
.stat-card.accent .stat-value { color: var(--accent); }
.stat-card.warning .stat-value { color: var(--yellow); }
.stat-icon { position: absolute; right: 20px; top: 50%; transform: translateY(-50%); font-size: 28px; opacity: 0.2; }
.section-title { font-size: 13px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: var(--muted); margin-bottom: 14px; display: flex; align-items: center; gap: 8px; }
.section-title::after { content: ''; flex: 1; height: 1px; background: var(--border); }
.wrapper-table { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; overflow: hidden; margin-bottom: 32px; }
.fault-table { width: 100%; border-collapse: collapse; }
.fault-table thead tr { border-bottom: 1px solid var(--border); }
.fault-table th { font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--muted); font-weight: 500; padding: 10px 16px; text-align: left; }
.fault-table tbody tr { border-bottom: 1px solid var(--border); background: var(--surface); }
.fault-table tbody tr:last-child { border-bottom: none; }
.fault-table td { padding: 16px; font-size: 14px; vertical-align: middle; }
.pond-tag { font-weight: 700; font-size: 15px; color: #fff; }
.module-tag { display: inline-block; background: rgba(255,255,255,0.05); border: 1px solid var(--border); border-radius: 6px; padding: 3px 8px; font-size: 13px; }
.fault-type { color: var(--text); font-size: 14px; line-height: 1.5; }
.action-text { color: var(--muted); font-size: 13px; line-height: 1.5; max-width: 220px; }
.status-badge { display: inline-flex; align-items: center; gap: 6px; padding: 5px 12px; border-radius: 100px; font-size: 13px; font-weight: 500; }
.status-badge.unresolved { background: var(--red-glow); border: 1px solid rgba(247,90,90,0.3); color: var(--red); }
.status-badge.resolved { background: var(--green-glow); border: 1px solid rgba(62,207,142,0.3); color: var(--green); }
.status-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.insight-card { background: var(--surface2); border: 1px solid rgba(255,255,255,0.12); border-radius: 14px; padding: 20px 24px; margin-bottom: 32px; position: relative; overflow: hidden; }
.insight-card::before { content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: 3px; background: linear-gradient(180deg, var(--accent), transparent); border-radius: 3px 0 0 3px; }
.insight-sub-title { font-size: 14px; font-weight: 700; color: var(--text); margin-bottom: 12px; display: flex; align-items: center; gap: 8px; }
.insight-text { font-size: 14px; color: var(--text); line-height: 1.7; padding-left: 16px; position: relative; }
.insight-text::before { content: '→'; position: absolute; left: 0; color: var(--accent); font-size: 13px; }
.action-item { background: var(--surface2); border: 1px solid rgba(255,255,255,0.12); border-radius: 12px; padding: 16px 20px; margin-bottom: 10px; display: flex; align-items: flex-start; gap: 14px; }
.action-num { font-size: 12px; font-weight: 800; color: var(--accent); background: var(--accent-glow); border: 1px solid rgba(79,142,247,0.2); width: 24px; height: 24px; border-radius: 6px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.action-desc { font-size: 14px; color: var(--text); line-height: 1.6; margin-bottom: 6px; font-weight: 500; }
.action-owner { font-size: 12px; color: var(--muted); }
.action-owner span { color: var(--yellow); font-weight: 500; }
@keyframes fadeUp { from { opacity: 0; transform: translateY(14px); } to { opacity: 1; transform: translateY(0); } }
@keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.5; } }
</style>
</head>
<body>
<div class="container">
  <div class="header">
    <div class="header-left">
      <div class="eyebrow">🔧 System Report</div>
      <div class="title">Group Summary<br><span>Report</span></div>
    </div>
    <div class="header-meta">
      <div class="timestamp">${new Date().toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })}</div>
      <div class="group-badge">${farmName}</div>
    </div>
  </div>
  <div class="stats">
    <div class="stat-card">
      <div class="stat-label">Farm Name</div>
      <div class="stat-value" style="font-size:24px;padding-top:4px">${farmName}</div>
      <div class="stat-icon">🏢</div>
    </div>
    <div class="stat-card accent">
      <div class="stat-label">Messages</div>
      <div class="stat-value">${metadata?.message_count || 0}</div>
      <div class="stat-icon">💬</div>
    </div>
    <div class="stat-card warning">
      <div class="stat-label">Open Issues</div>
      <div class="stat-value">${metadata?.issue_count || openIssuesCount}</div>
      <div class="stat-icon">⚠️</div>
    </div>
  </div>
  <div class="faults-section">
    <div class="section-title">Fault Log</div>
    <div class="wrapper-table">
      <table class="fault-table">
        <thead><tr><th>Pond / Zone</th><th>Module</th><th>Fault Type</th><th>Action Taken</th><th>Status</th></tr></thead>
        <tbody>${faultRows}</tbody>
      </table>
    </div>
  </div>
  <div class="insight-section">
    <div class="section-title">Technical Insights</div>
    <div class="insight-card">
      <div class="insight-sub-title"><span>🔧</span> Analysis</div>
      ${insights.map(insight => `<div class="insight-text">${insight}</div>`).join('')}
    </div>
  </div>
  <div class="actions-section">
    <div class="section-title">Open Action Items</div>
    ${openActions.map((action, index) => {
        const issue = action.issue || action;
        const owner = action.owner || '';
        return `<div class="action-item">
      <div class="action-num">${String(index + 1).padStart(2, '0')}</div>
      <div class="action-body">
        <div class="action-desc">${issue}</div>
        ${owner ? `<div class="action-owner">Owner: <span>${owner}</span></div>` : ''}
      </div>
    </div>`;
    }).join('')}
  </div>
</div>
</body>
</html>`;
        };

        const htmlContent = generateHTML(summaryData.summary || summaryData, summaryData.metadata);

        // 3. Generate image using Puppeteer
        browser = await browserPool.acquire();
        const page = await browser.newPage();

        await page.setViewport({ width: 992, height: 200, deviceScaleFactor: 3 });
        await page.setContent(htmlContent, { waitUntil: 'networkidle0' });

        const contentHeight = await page.evaluate(() => document.documentElement.scrollHeight);
        await page.setViewport({ width: 992, height: contentHeight, deviceScaleFactor: 3 });

        const imageBuffer = await page.screenshot({ type: 'png', fullPage: false, omitBackground: false });

        await page.close();
        await browserPool.release(browser);
        browser = null;

        const base64Image = imageBuffer.toString('base64');
        logger.info(`Image generated for ${farmName} (length: ${base64Image.length})`);

        // 4. Queue for Periskope with base64 image. The consumer spaces sends out
        // per WhatsApp number, so this no longer competes with other reports.
        const { queued, reason } = await enqueueWhatsAppMessage({
            provider: 'periskope',
            chatId: groupChatId,
            message: `✨ TODAY'S GROUP CHAT SUMMARY REPORT (${fromStr.split('T')[0]})`,
            media: {
                type: "image",
                url: "",
                filedata: base64Image,
                filename: `summary_${fromStr.split('T')[0]}.png`
            },
            phone: process.env.PERISKCOPE_NUMBER,
            apiKey: process.env.PERISKCOPE_API_KEY,
            source: 'summary-report'
        });

        if (!queued) {
            // Keep throwing on failure, as the direct send did - the caller
            // counts these as failed reports.
            throw new Error(`Periskope enqueue failed: ${reason}`);
        }

        logger.info(`Summary report queued for ${farmName} (${groupChatId})`);

    } catch (error) {
        if (browser) {
            try { await browserPool.release(browser); } catch (e) { logger.error(`Error releasing browser: ${e.message}`); }
        }
        logger.error(`Error generating summary report for ${farmName}: ${error.message}`);
        throw error;
    }
};

export const processDailySummaryReports = async ({ timezone } = {}) => {
    try {
        logger.info(`Running daily summary reports for timezone: ${timezone}`);

        // Calculate yesterday's date range in the farm's timezone (same as generateZoneGraphsForTimezone)
        const now = DateTime.now().setZone(timezone);
        const yesterday = now.minus({ days: 1 });
        const fromEpoch = yesterday.startOf('day').toMillis();
        const toEpoch = yesterday.endOf('day').toMillis();

        logger.info(`Date range for ${timezone}: ${yesterday.startOf('day').toISO()} → ${yesterday.endOf('day').toISO()}`);

        // Fetch farms matching this timezone
        const farmsResult = await pool.query(`
            SELECT farm_id, farm_name, timezone, timezone_offset
            FROM "support".farms
            WHERE timezone = $1
        `, [timezone]);

        logger.info(`[SUMMARY-CRON] Farms query result count: ${farmsResult.rows.length} for timezone: ${timezone}`);
        farmsResult.rows.forEach(f => logger.info(`[SUMMARY-CRON] Farm found: ${f.farm_name} (${f.farm_id}) tz=${f.timezone}`));

        if (farmsResult.rows.length === 0) {
            logger.info(`[SUMMARY-CRON] No farms found for timezone: ${timezone}`);
            return;
        }

        // Fetch groups for these farms
        const farmIds = farmsResult.rows.map(f => f.farm_id);
        const groupsResult = await pool.query(`
            SELECT id, group_name, group_chat_id, farm_id
            FROM "support"."groups"
            WHERE farm_id = ANY($1)
        `, [farmIds]);

        logger.info(`[SUMMARY-CRON] Found ${farmsResult.rows.length} farms and ${groupsResult.rows.length} groups for timezone ${timezone}`);
        groupsResult.rows.forEach(g => logger.info(`[SUMMARY-CRON] Group: ${g.group_name}, chat_id: ${g.group_chat_id || 'NULL'}, farm_id: ${g.farm_id}`));

        for (const group of groupsResult.rows) {
            try {
                const farm = farmsResult.rows.find(f => f.farm_id === group.farm_id);

                if (!group.group_chat_id) {
                    logger.warn(`No group_chat_id for group ${group.group_name}`);
                    continue;
                }

                await generateAndSendSummaryReport(
                    group.group_chat_id,
                    group.group_name,
                    timezone,
                    fromEpoch,
                    toEpoch
                );

                // Small delay between reports
                await new Promise(resolve => setTimeout(resolve, 2000));

            } catch (groupError) {
                logger.error(`Error processing group ${group.group_name}: ${groupError.message}`);
            }
        }

        logger.info(`Daily summary reports completed for timezone: ${timezone}`);

    } catch (error) {
        logger.error(`Error in processDailySummaryReports: ${error.message}`);
    }
};

// ─────────────────────────────────────────────────────────────────────────────
// MANUAL TRIGGER — Uncomment the block you want and run: node workers/cron/summary-report.js
// ─────────────────────────────────────────────────────────────────────────────

// Option 1: Run for ALL farms across all timezones
// await processDailySummaryReports({ timezone: 'Asia/Kolkata' });
// await processDailySummaryReports({ timezone: 'Asia/Riyadh' });
// await processDailySummaryReports({ timezone: 'America/Guayaquil' });
// await processDailySummaryReports({ timezone: 'Asia/Makassar' });
// await processDailySummaryReports({ timezone: 'Indian/Antananarivo' });

// Option 2: Send to a specific group chat with a custom date range
// await generateAndSendSummaryReport(
//     '120363426858529472@g.us',               // group_chat_id from support.groups
//     'Royal Shrimp Estates Test',             // farm_name
//     'Asia/Kolkata',               // timezone
//     new Date('2026-04-27T00:00:00').getTime(),  // from (start of day epoch ms)
//     new Date('2026-04-27T23:59:59').getTime()   // to   (end of day epoch ms)
// );
