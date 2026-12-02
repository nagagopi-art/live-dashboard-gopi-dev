import 'dotenv/config';
import fetch from 'node-fetch';
import { logger } from '../../interfaces/logger.js';
import { getFaultsForReport } from '../../interfaces/db/device-fault.js';
import { getStarterNamesByDeviceIdsFromDB, getAeratorNamesByLocationIdsFromDB, getModuleTotalsFromDB } from '../../interfaces/db/starter.js';
import { parseModuleList, moduleAllowed } from '../../api/live_aeration/aerator-fault-alert.js';
import { enqueueWhatsAppMessages } from '../../interfaces/whatsapp-queue.js';

// Keep in step with the cron interval in workers/cron.js.
const LOOKBACK_MINUTES = 30;

// Key used for a plain (non "MODULE=") chat id list.
const ALL = '*';

export const parseModuleChatMap = (raw) => {
    const map = new Map();
    const text = String(raw || '').trim();
    if (!text) return map;

    // No "=" anywhere → plain chat id list.
    if (!text.includes('=')) {
        const chatIds = text.split(',').map(c => c.trim()).filter(Boolean);
        if (chatIds.length) map.set(ALL, chatIds);
        return map;
    }

    for (const pair of text.split(';')) {
        const trimmed = pair.trim();
        if (!trimmed) continue;
        const eq = trimmed.indexOf('=');
        if (eq < 1) {
            logger.error(`[AeratorFaultReport] Bad AERATOR_FAULT_ALERT_CHAT_ID entry (expected "MODULE=chatId"): ${trimmed}`);
            continue;
        }
        const moduleKey = trimmed.slice(0, eq).trim().toLowerCase();
        const chatIds = trimmed.slice(eq + 1).split(',').map(c => c.trim()).filter(Boolean);
        if (!moduleKey || !chatIds.length) continue;
        // Repeated module keys merge rather than overwrite.
        const existing = map.get(moduleKey) || [];
        map.set(moduleKey, [...new Set([...existing, ...chatIds])]);
    }
    return map;
};

const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const naturalSort = (a, b) =>
    String(a || '').localeCompare(String(b || ''), 'en', { numeric: true });

export const enrichFaultNames = async (rows) => {
    const deviceIds = rows.filter(r => r.fault_type === 'starter' && r.device_id).map(r => r.device_id);
    const locationIds = rows.filter(r => r.fault_type === 'aerator' && r.location_id).map(r => r.location_id);
    if (!deviceIds.length && !locationIds.length) return rows;

    const [starters, aerators] = await Promise.all([
        deviceIds.length ? getStarterNamesByDeviceIdsFromDB(deviceIds) : new Map(),
        locationIds.length ? getAeratorNamesByLocationIdsFromDB(locationIds) : new Map(),
    ]);
    if (!starters.size && !aerators.size) {
        logger.error('[AeratorFaultReport] Neo4j returned no names — falling back to stored values');
        return rows;
    }

    const missing = (v) => !v || v === 'UNMAPPED' || v === '—' || v === 'Unknown Farm';
    let named = 0, sectored = 0, ponded = 0;

    const out = rows.map(r => {
        const isStarter = r.fault_type === 'starter';
        const hit = isStarter ? starters.get(r.device_id) : aerators.get(r.location_id);
        if (!hit) return r;

        const next = { ...r };
        const name = isStarter ? hit.starterName : hit.aeratorName;
        if (name) { next.device_name = name; named++; }

        if (hit.sectorName && missing(r.sector_name)) { next.sector_name = hit.sectorName; sectored++; }
        if (hit.farmName && missing(r.farm_name)) next.farm_name = hit.farmName;
        const pond = isStarter
            ? [...(hit.ponds || [])].sort(naturalSort).join(', ')
            : hit.pondName;
        if (pond && missing(r.pond_name)) { next.pond_name = pond; ponded++; }

        return next;
    });

    logger.info(`[AeratorFaultReport] Neo4j enrichment: ${named} name(s), ${sectored} sector(s), ${ponded} pond(s) resolved`);
    return out;
};
export const buildReport = (rows) => {
    const pondNames = new Set(), aeratorNames = new Set(), starterNames = new Set();
    const moduleNames = new Set();
    const byKey = new Map();
    let totalStarter = 0, totalAerator = 0;

    for (const r of rows) {
        const isStarter = r.fault_type === 'starter';
        const deviceName = (r.device_name || '').trim() || '—';
        const moduleName = (r.sector_name || '').trim() || 'UNMAPPED';
        const faultName = (r.fault_name || 'Others').trim();
        // `since` = when this fault started, i.e. how long it has been down.
        const since = r.since ? new Date(r.since) : null;
        const latestAt = r.latest_at ? new Date(r.latest_at) : null;
        const occurrences = Number(r.occurrences || 0);

        if (deviceName !== '—') (isStarter ? starterNames : aeratorNames).add(deviceName);
        moduleNames.add(moduleName);

        const ponds = (r.pond_name || '')
            .split(',').map(x => x.trim()).filter(p => p && p !== '—');
        if (!ponds.length) ponds.push('—');

        for (const pond of ponds) {
            if (pond !== '—') pondNames.add(pond);
            const key = `${moduleName}~~${pond}`;
            if (!byKey.has(key)) {
                byKey.set(key, {
                    moduleName, pondName: pond,
                    starterIssues: [], aeratorIssues: [],
                    latestAt: null,
                });
            }
            const row = byKey.get(key);
            const bucket = isStarter ? row.starterIssues : row.aeratorIssues;
            // Dedup: the same starter fault fanned across ponds repeats per pond.
            const dupe = bucket.find(x => x.deviceName === deviceName && x.faultName === faultName);
            if (!dupe) {
                bucket.push({ deviceName, faultName, since, latestAt, occurrences });
            } else {
                if (latestAt && (!dupe.latestAt || latestAt > dupe.latestAt)) dupe.latestAt = latestAt;
                // Keep the EARLIEST start, so the age reflects the whole outage.
                if (since && (!dupe.since || since < dupe.since)) dupe.since = since;
            }
            if (latestAt && (!row.latestAt || latestAt > row.latestAt)) row.latestAt = latestAt;
        }
        if (isStarter) totalStarter += occurrences;
        else totalAerator += occurrences;
    }

    // Drop rows with nothing in either column, then show the most recent first.
    const out = [...byKey.values()]
        .filter(r => r.starterIssues.length || r.aeratorIssues.length)
        .sort((a, b) => (b.latestAt?.getTime() || 0) - (a.latestAt?.getTime() || 0));

    return {
        rows: out,
        // Fault COUNTS are total events (occurrences), not distinct rows.
        starterCount: totalStarter,
        aeratorCount: totalAerator,
        pondList: [...pondNames].sort(naturalSort),
        aeratorList: [...aeratorNames].sort(naturalSort),
        starterList: [...starterNames].sort(naturalSort),
        moduleList: [...moduleNames].sort(naturalSort),
        faultedStarters: starterNames.size,
        faultedAerators: aeratorNames.size,
        faultedPonds: pondNames.size,
        faultedModules: moduleNames.size,
    };
};
const fmtTime = (d, timezone) => {
    if (!d) return '—';
    try {
        return new Intl.DateTimeFormat('en-US', {
            day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit',
            hour12: true, timeZone: timezone,
        }).format(d);
    } catch {
        return d.toISOString().slice(0, 16).replace('T', ' ');
    }
};

// How long a fault has been outstanding, e.g. "35m" / "2h 20m".
const fmtAge = (d, now) => {
    if (!d) return '';
    const mins = Math.max(0, Math.round((now - d) / 60000));
    if (mins < 60) return `${mins}m`;
    const h = Math.floor(mins / 60), m = mins % 60;
    return m ? `${h}h ${m}m` : `${h}h`;
};

// Severity by age: the longer a fault has stood, the more it needs attention.
const ageTier = (issue, now) => {
    const d = issue.since || issue.latestAt;
    if (!d) return 'sev-new';
    const mins = (now - d) / 60000;
    if (mins < 30) return 'sev-new';
    if (mins < 60) return 'sev-mid';
    return 'sev-old';
};

// Dark theme to match the other WhatsApp report images in this repo.
export const buildReportHtml = ({ report, timezone, now = new Date(), totals = null }) => {
    const issues = (list) => list.length
        ? list.map(x => {
            const tier = ageTier(x, now);
            const rep = x.occurrences > 1 ? ` ×${x.occurrences}` : '';
            const start = x.since || x.latestAt;
            const age = fmtAge(start, now);
            const warn = tier === 'sev-old' ? '⚠ ' : '';
            return `<div class="chip ${tier}">
                <div class="chip-name">${warn}${esc(x.faultName)}${rep}</div>
                <div class="chip-meta">since ${esc(fmtTime(start, timezone))}${age ? ` · ${age}` : ''}</div>
            </div>`;
        }).join('')
        : '<span class="none">—</span>';

    // Device names for the row, deduped in the order they appear.
    const names = (list) => list.length
        ? [...new Set(list.map(x => x.deviceName))].filter(n => n && n !== '—').join(', ') || '—'
        : '—';

    const bodyRows = report.rows.map(r => `
        <tr>
            <td class="mod">${esc(r.moduleName)}</td>
            <td class="pond">${esc(r.pondName)}</td>
            <td class="devname">${esc(names(r.starterIssues))}</td>
            <td class="starter-col">${issues(r.starterIssues)}</td>
            <td class="devname">${esc(names(r.aeratorIssues))}</td>
            <td class="aerator-col">${issues(r.aeratorIssues)}</td>
        </tr>`).join('');
    const tile = (label, value, total, totalLabel, cls) => `
        <div class="tile">
            <div class="tile-cap">${esc(label)}</div>
            <div class="tile-num ${cls}">${Number(value || 0)}</div>
            <div class="tile-sub">${total != null ? `of ${Number(total)} ${esc(totalLabel)}` : '&nbsp;'}</div>
        </div>`;

    return `
    <html>
    <head>
    <meta charset="utf-8" />
    <style>
        * { box-sizing: border-box; }
        /* The HTML->PNG service shrink-wraps the output to the widest CHILD element and
           ignores width set on <html>/<body> — a width there alone renders a ~490px
           image with the last column and lower rows clipped. So the width lives on
           .page (and the table), which the renderer does honour. */
        html, body {
            margin: 0; padding: 0;
            background: #ffffff; color: #1f2937;
            font-family: -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
        }
        .page { width: 940px; padding: 24px; background: #f8fafc; }
        .head { margin-bottom: 12px; display: flex; align-items: center; gap: 12px; }
        .title { font-size: 21px; font-weight: 800; color: #1e293b; }
        .scope {
            background: #fef9e7; border: 1px solid #f5d97a; border-radius: 6px;
            padding: 5px 12px; font-size: 11px; color: #8a6d1f;
            text-transform: uppercase; letter-spacing: .5px; font-weight: 700;
        }
        /* Cadence pill — mirrors the mockup's standalone "Every 30 min" box. */
        .cadence {
            display: inline-block; background: #ffffff; border: 1px solid #e2e8f0;
            border-radius: 8px; padding: 8px 16px; font-size: 13px; font-weight: 700;
            color: #1e293b; margin-bottom: 16px;
        }
        /* Stat tiles: faulted count over the provisioned total, one per entity type. */
        .tiles { display: flex; gap: 14px; margin-bottom: 16px; }
        .tile {
            flex: 1; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 10px;
            padding: 14px 16px;
        }
        .tile-cap {
            font-size: 11px; font-weight: 700; color: #475569;
            text-transform: uppercase; letter-spacing: .6px; margin-bottom: 6px;
        }
        .tile-num { font-size: 30px; font-weight: 800; line-height: 1; }
        .tile-sub { font-size: 11.5px; color: #64748b; margin-top: 6px; }
        .t-red { color: #dc2626; }
        .t-amber { color: #d97706; }
        .t-blue { color: #2563eb; }
        .t-purple { color: #7c3aed; }
        .legend { display: flex; gap: 18px; font-size: 11.5px; color: #64748b; margin-bottom: 16px; }
        .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; }
        .sev-new-dot { background: #ef4444; }
        .sev-mid-dot { background: #d97706; }
        .sev-old-dot { background: #7f1d1d; }
        /* Fixed width (not 100%) — the renderer collapses percentage-width tables. */
        table {
            width: 892px; border-collapse: collapse; margin-top: 4px; font-size: 13px;
            border: 1px solid #d1d5db; table-layout: fixed;
        }
        /* Fixed widths: the fault columns need room for a nowrap chip + "since" line,
           so the narrow identity columns are pinned and the rest goes to the chips. */
        col.c-mod { width: 80px; }  col.c-pond { width: 78px; }
        col.c-sname { width: 92px; } col.c-sfault { width: 232px; }
        col.c-aname { width: 96px; } col.c-afault { width: 232px; }
        th {
            background: #1e3a5f; color: #ffffff; text-align: left;
            padding: 11px 12px; font-size: 12px; font-weight: 700; white-space: nowrap;
        }
        /* top-aligned: cells can hold several issue lines of differing counts */
        td { padding: 10px 12px; border-bottom: 1px solid #e5e7eb; vertical-align: middle; }
        tbody tr:nth-child(even) td { background: #f9fafb; }
        .pond { font-weight: 700; color: #111827; white-space: nowrap; }
        .mod { font-weight: 700; color: #111827; white-space: nowrap; }
        .devname { font-weight: 700; color: #111827; white-space: nowrap; }
        .none { color: #9ca3af; }
        /* Fault chips: name on top, "since <time> · <age>" beneath. Tinted by how long
           the fault has stood so long-standing ones are obvious at a glance. */
        .chip {
            border-radius: 6px; padding: 6px 10px; border: 1px solid transparent;
            display: inline-block; min-width: 175px;
        }
        .chip + .chip { margin-top: 6px; }
        /* nowrap: a fault name plus "×2" must stay on one line, not wrap mid-label */
        .chip-name { font-weight: 700; font-size: 12.5px; white-space: nowrap; }
        .chip-meta { font-size: 10.5px; margin-top: 2px; opacity: .8; white-space: nowrap; }
        /* Under 30 min — light red */
        .sev-new  { background: #fef2f2; border-color: #fecaca; color: #dc2626; }
        /* 30–59 min — amber */
        .sev-mid  { background: #fef3c7; border-color: #fde68a; color: #b45309; }
        /* 60+ min long-standing — deeper red, bordered so it stands out */
        .sev-old  { background: #fee2e2; border-color: #f87171; color: #b91c1c; }
    </style>
    </head>
    <body>
    <div class="page">
        <div class="head">
            <span class="title">Starter &amp; Aerator Fault Report</span>
            <span class="scope">Modules: ${esc(report.moduleList.join(', ') || '—')}</span>
        </div>

        <div class="tiles">
            ${tile('Starters with Faults', report.faultedStarters, totals?.starters, 'installed starters', 't-red')}
            ${tile('Aerator Faults', report.faultedAerators, totals?.aerators, 'installed aerators', 't-amber')}
            ${tile('Ponds with Faults', report.faultedPonds, totals?.ponds, 'ponds with starter/aerator', 't-blue')}
            ${tile('Modules with Faults', report.faultedModules, totals?.modules, 'modules with starter/aerator', 't-purple')}
        </div>

        <div class="legend">
            <span><i class="dot sev-new-dot"></i>Faulty &lt; 30 min</span>
            <span><i class="dot sev-mid-dot"></i>Faulty 30–59 min</span>
            <span><i class="dot sev-old-dot"></i>Faulty 60+ min (long-standing)</span>
        </div>

        <table>
            <colgroup>
                <col class="c-mod" /><col class="c-pond" />
                <col class="c-sname" /><col class="c-sfault" />
                <col class="c-aname" /><col class="c-afault" />
            </colgroup>
            <thead>
                <tr>
                    <th>Module Name</th><th>Pond Name</th>
                    <th>Starter Name</th><th>Starter Fault</th>
                    <th>Aerator Name</th><th>Aerator Fault</th>
                </tr>
            </thead>
            <tbody>${bodyRows}</tbody>
        </table>
    </div>
    </body>
    </html>`;
};

// Same HTML->PNG service the other report crons use; returns bare base64.
const generateImage = async (html) => {
    try {
        const res = await fetch('https://traceability-reports.aquaexchange.com/api/convert-html-to-image?format=png', {
            method: 'POST',
            body: JSON.stringify({ html }),
            headers: { 'Content-Type': 'application/json' },
        });
        const data = await res.json();
        return data.dataUrl ? data.dataUrl.split(',')[1] : '';
    } catch (error) {
        logger.error(`[AeratorFaultReport] generateImage: ${error.message}`);
        return '';
    }
};

export const buildCaption = ({ report }) => {
    // Only include a line when it has a value — omit it entirely otherwise.
    const lines = [];
    if (report.aeratorCount) lines.push(`Total Aerator Fault Count: ${report.aeratorCount}`);
    if (report.starterCount) lines.push(`Total Starter Fault Count: ${report.starterCount}`);
    if (report.pondList.length) lines.push(`Pond Name: ${report.pondList.join(', ')}`);
    if (report.aeratorList.length) lines.push(`Aerator Name: ${report.aeratorList.join(', ')}`);
    if (report.starterList.length) lines.push(`Starter Name: ${report.starterList.join(', ')}`);

    return [
        `🔴 *Starter & Aerator Fault Report*`,
        ``,
        `Modules: ${report.moduleList.join(', ') || '—'}`,
        ...lines,
        ``,
        `*Note:* See the attached image for the pond-wise fault table.`,
    ].join('\n');
};

const sendToPeriskope = async ({ chatIds, imageBase64, caption, filename }) => {
    const apiKey = process.env.PERISKCOPE_API_KEY;
    const phone = process.env.JAZADCO_PERISKCOPE_NUMBER || process.env.PERISKCOPE_NUMBER;
    if (!apiKey || !phone) {
        logger.error('[AeratorFaultReport] Periskope credentials missing — not sending');
        return [];
    }
    const enqueued = await enqueueWhatsAppMessages(chatIds, {
        provider: 'periskope',
        message: caption,
        media: imageBase64
            ? { type: 'image', url: '', filedata: imageBase64, filename }
            : null,
        phone,
        apiKey,
        source: 'aerator-fault-report'
    });

    return enqueued.map((r, i) => {
        if (r.queued) {
            logger.info(`[AeratorFaultReport] queued from=${phone} chat=${chatIds[i]}`);
        } else {
            logger.error(`[AeratorFaultReport] not queued chat=${chatIds[i]}: ${r.reason}`);
        }
        return { chatId: chatIds[i], ok: r.queued, status: r.queued ? 'queued' : 'not-queued', reason: r.reason };
    });
};
export const aeratorFaultModuleReport = async ({
    timezone = process.env.TZ || 'Asia/Riyadh',
    minutes = LOOKBACK_MINUTES,
    dryRun = false,
} = {}) => {
    const chatMap = parseModuleChatMap(process.env.AERATOR_FAULT_ALERT_CHAT_ID);
    const chatIds = [...new Set([...chatMap.values()].flat())];

    if (!chatIds.length && !dryRun) {
        logger.info('[AeratorFaultReport] No AERATOR_FAULT_ALERT_CHAT_ID configured — skipping');
        return { sent: false, rows: 0 };
    }

    const rows = await getFaultsForReport({ minutes });
    if (!rows.length) {
        logger.info(`[AeratorFaultReport] No faults in the last ${minutes}m — nothing to send`);
        return { sent: false, rows: 0 };
    }
    const enriched = await enrichFaultNames(rows);
    const reportModules = parseModuleList(process.env.AERATOR_FAULT_REPORT_MODULES);
    const scoped = enriched.filter(r => moduleAllowed(r.sector_name, reportModules));
    if (!scoped.length) {
        logger.info(`[AeratorFaultReport] No faults in the last ${minutes}m for modules [${[...reportModules].join(',') || 'all'}] — nothing to send`);
        return { sent: false, rows: 0 };
    }

    const report = buildReport(scoped);
    const totals = await getModuleTotalsFromDB(report.moduleList);
    const html = buildReportHtml({ report, timezone, totals });
    const caption = buildCaption({ report });
    const imageBase64 = await generateImage(html);
    if (!imageBase64) {
        logger.error('[AeratorFaultReport] image generation failed — sending text-only');
    }

    if (dryRun) {
        return { sent: false, dryRun: true, rows: report.rows.length, modules: report.moduleList, chatIds, caption, html, imageBase64 };
    }

    const sends = await sendToPeriskope({
        chatIds, imageBase64, caption,
        filename: 'aeration_faults_consolidated.png',
    });
    const sent = sends.some(s => s.ok);
    logger.info(`[AeratorFaultReport] sent=${sent} rows=${report.rows.length} modules=${report.moduleList.join(',')} chats=${chatIds.length} window=${minutes}m`);
    return { sent, rows: report.rows.length, modules: report.moduleList, chatIds, sends };
};
