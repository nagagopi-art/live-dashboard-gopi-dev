import 'dotenv/config';
import { logger } from "../../interfaces/logger.js";
import { getActiveCropPondDetailsFromDB } from "../../interfaces/db/do.js";
import { getCheckTrayFeedObservationsFromDB } from "../../interfaces/db/feeder-checktray-mode.js";
import { formatInTimeZone } from 'date-fns-tz';
import { createWhatsAppAlertToDB } from '../../interfaces/db/alerts.js';
import { enqueueWhatsAppMessages } from '../../interfaces/whatsapp-queue.js';

// ─── Tunables ─
const MAX_DOTS = 7;
const TENANT_ID = 'ax';

const CLEAN_TOKENS = new Set(['', 'empty', 'zero', '0', 'none', 'nochange', 'no change']);

const tokenHasLeftover = (token) => {
    const t = String(token || '').trim().toLowerCase();
    if (CLEAN_TOKENS.has(t)) return false;
    return /low|empty|half|medium|full/.test(t);
};
const isLeftover = (val) =>
    String(val || '').split(',').some(tokenHasLeftover);
// One row's left_over_feed value = one "reading". A reading is non-clean when any
// of its comma-separated parts is something other than empty/noChange.
//   "half,half" -> non-clean   "noChange,low" -> non-clean   "low" -> non-clean
//   "noChange"  -> clean       "" / "empty"   -> clean
const readingHasLeftover = (val) =>
    String(val || '').split(',').some(tokenHasLeftover);
const naturalSort = (a, b) =>
    String(a || '').localeCompare(String(b || ''), 'en', { numeric: true });
const moduleKeyFor = (sectorName, pondName) => {
    if (sectorName && String(sectorName).trim() !== '') return String(sectorName).trim();
    const m = String(pondName || '').trim().match(/^[A-Za-z]+/);
    return m ? m[0] : String(pondName || '').trim();
};
const buildModules = (pondDetails, observations) => {
    const obsByPond = new Map();
    for (const o of observations) {
        const pondId = o.pondid || o.pondId;
        if (!pondId) continue;
        if (!obsByPond.has(pondId)) obsByPond.set(pondId, []);
        obsByPond.get(pondId).push(o);
    }

    const modules = new Map();

    for (const rec of pondDetails) {
        const d = rec.get(0);
        const moduleName = moduleKeyFor(d.sectorName, d.pondName);
        const pondId = d.pondId;
        const pondName = d.pondName || pondId;
        const doc = (d.doc === null || d.doc === undefined) ? null : Number(d.doc);

        if (!modules.has(moduleName)) {
            modules.set(moduleName, {
                moduleName,
                doc: null,
                totalUploads: 0,
                uploadCount: 0,
                totalPonds: 0,
                uploadedPonds: 0,
                leftoverPonds: [],
                noLeftoverPonds: [],
                mortalityPonds: [],
            });
        }
        const mod = modules.get(moduleName);
        mod.totalPonds += 1;

        if (doc !== null) {
            mod.doc = (mod.doc === null) ? doc : Math.max(mod.doc, doc);
        }

        const pondObs = obsByPond.get(pondId) || [];
        // Checktray uploads = total number of observations (all rows) for the pond.
        // The module's "Nx" is the average: total observations / total ponds.
        const uploads = pondObs;
        mod.totalUploads += uploads.length;
        if (uploads.length > 0) mod.uploadedPonds += 1;
        // A pond is "leftover" only when MORE THAN ONE reading (row) that day is
        // non-clean. A single non-clean reading is a one-off and ignored.
        const leftoverCount = pondObs.filter(o => readingHasLeftover(o.leftoverfeed ?? o.leftOverFeed)).length;
        if (leftoverCount > 1) {
            mod.leftoverPonds.push({ pondName, count: leftoverCount });
        } else if (pondObs.length > 0) {
            // Complement of the leftover rule: ponds with 0 or 1 non-clean reading
            // (but that DID have checktray data that day) are "no leftover" (green).
            mod.noLeftoverPonds.push({ pondName, count: leftoverCount });
        }
    }
    const result = [...modules.values()].map(mod => {
        mod.leftoverPonds.sort((a, b) => naturalSort(a.pondName, b.pondName));
        mod.noLeftoverPonds.sort((a, b) => naturalSort(a.pondName, b.pondName));
        mod.mortalityPonds.sort(naturalSort);
        mod.uploadCount = mod.totalPonds > 0
            ? Math.round(mod.totalUploads / mod.totalPonds)
            : 0;

        mod.hasLeftover = mod.leftoverPonds.length > 0;
        mod.hasMortality = mod.mortalityPonds.length > 0;

        mod.feedStatus = mod.hasLeftover ? 'Leftovers' : 'Stable feeding';

        return mod;
    })
    // Exclude modules with no checktray uploads (0x) — no data to report.
    .filter(mod => mod.uploadCount > 0);

    result.sort((a, b) => naturalSort(a.moduleName, b.moduleName));
    return result;
};

// ─── HTML report ─
const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const buildDots = (count) => {
    const filled = Math.min(count, MAX_DOTS);
    let html = '';
    for (let i = 0; i < MAX_DOTS; i++) {
        html += `<span class="dot ${i < filled ? 'dot-on' : 'dot-off'}"></span>`;
    }
    return html;
};

const buildModuleCard = (mod) => {
    const badges = [];
    if (mod.hasLeftover) badges.push(`<span class="badge b-leftover">Leftovers</span>`);
    else badges.push(`<span class="badge b-ok">Stable feeding</span>`);
    let leftoverVal;
    if (mod.leftoverPonds.length === 0) {
        leftoverVal = `<span class="dash">—</span>`;
    } else {
        const items = mod.leftoverPonds.map(p => esc(p.pondName));
        leftoverVal = `<span class="leftover-text">${items.join(', ')}</span>`;
    }

    let noLeftoverVal;
    if (mod.noLeftoverPonds.length === 0) {
        noLeftoverVal = `<span class="dash">—</span>`;
    } else {
        const items = mod.noLeftoverPonds.map(p => esc(p.pondName));
        noLeftoverVal = `<span class="no-leftover-text">${items.join(', ')}</span>`;
    }

    const docVal = (mod.doc === null) ? '—' : mod.doc;

    return `
    <div class="card">
        <div class="card-head">
            <span class="mod-badge">${esc(mod.moduleName)}</span>
            <span class="mod-title">Module ${esc(mod.moduleName)}</span>
            <span class="doc">DOC ${esc(docVal)}</span>
        </div>
        <div class="badges">${badges.join('')}</div>
        <div class="rows">
            <div class="row"><span class="lbl">Leftover ponds</span><span class="rval">${leftoverVal}</span></div>
            <div class="row"><span class="lbl">No leftover ponds</span><span class="rval">${noLeftoverVal}</span></div>
        </div>
        <div class="card-foot">
            <span class="foot-lbl">Checktray uploads</span>
            <span class="dots">${buildDots(mod.uploadCount)}</span>
            <span class="nx">${mod.uploadCount}x</span>
        </div>
    </div>`;
};

const prepareMessage = (modules, dateStr) => {
    const totalModules = modules.length;
    const modulesWithLeftover = modules.filter(m => m.hasLeftover).length;

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=1280,initial-scale=1.0">
<style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    /* Fixed width + overflow:hidden so no scrollbar narrows the captured image. */
    html, body { width: 1280px; overflow: hidden; }
    body {
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
        background: #0b1622;
        color: #e7eef5;
    }
    .title { text-align: center; font-size: 30px; font-weight: 800; color: #ffffff; margin-bottom: 6px; }
    .date  { text-align: center; font-size: 15px; font-weight: 700; color: #aebfce; margin-bottom: 10px; }
    .legend { text-align: center; font-size: 14px; color: #c5d2de; margin-bottom: 16px; }
    .legend .lg { margin: 0 12px; }
    .legend .ld { display:inline-block; width:10px; height:10px; border-radius:50%; margin-right:6px; vertical-align:middle; }
    .lg-green .ld { background:#28c76f; } .lg-yellow .ld { background:#e9c628; }

    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
    .grid > .card { min-width: 0; }   /* prevent long content from widening a track and clipping the right column */

    .card {
        background: #0f1d2e;
        border: 1px solid #1d3148;
        border-radius: 6px;
        padding: 12px 16px 0;
    }
    .card-head { display: flex; align-items: center; }
    .mod-badge {
        background: #2e7d32; color: #fff; font-weight: 800; font-size: 16px;
        width: 56px; text-align: center; padding: 4px 0; border-radius: 3px; margin-right: 12px;
    }
    .mod-title { font-size: 21px; font-weight: 800; color: #ffffff; flex: 1; }
    .doc { font-size: 21px; font-weight: 800; color: #4db8ff; }

    .badges { margin: 8px 0 10px; min-height: 22px; }
    .badge { font-size: 12px; font-weight: 700; padding: 3px 9px; border-radius: 3px; margin-right: 8px; }
    .b-ok        { background: #14532d; color: #5ee08a; }
    .b-leftover  { background: #5c4a12; color: #f0d04a; }

    .rows { padding-bottom: 10px; }
    .row { display: flex; align-items: flex-start; padding: 4px 0; font-size: 15px; }
    .lbl { width: 230px; flex: none; color: #b9c6d3; font-weight: 600; padding-top: 1px; }
    .rval { flex: 1; text-align: right; font-weight: 700; line-height: 1.45; word-break: break-word; }
    .val-yes { color: #28c76f; } .val-no { color: #ea5455; }
    .dash { color: #ea5455; }
    .leftover-text { color: #e9c628; font-weight: 700; }
    .no-leftover-text { color: #28c76f; font-weight: 700; }

    .card-foot {
        display: flex; align-items: center;
        border-top: 1px solid #1d3148;
        background: #122438;
        margin: 0 -16px; padding: 8px 16px;
        border-radius: 0 0 6px 6px;
    }
    .foot-lbl { color: #b9c6d3; font-weight: 600; font-size: 15px; }
    .dots { flex: 1; text-align: left; padding-left: 16px; }
    .dot { display:inline-block; width:9px; height:9px; border-radius:50%; margin: 0 3px; }
    .dot-on  { background: #4db8ff; }
    .dot-off { background: #2a3b4f; }
    .nx { font-size: 26px; font-weight: 800; color: #8aa0b4; }

    .summary { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-top: 16px; }
    .tile { border-radius: 6px; text-align: center; padding: 16px 0; }
    .tile .num { font-size: 34px; font-weight: 800; }
    .tile .cap { font-size: 14px; margin-top: 4px; }
    .t-total { background: #0f2436; } .t-total .num { color:#fff; } .t-total .cap { color:#9fb2c4; }
    .t-left  { background: #3a3110; } .t-left .num  { color:#f0d04a; } .t-left .cap  { color:#cdb84a; }

    /* The .report box is exactly what the HTML→image service captures (≈1200px).
       It carries the orange border + background + inner padding so all four
       borders and the bottom row are inside the captured area (the body's
       right/bottom would otherwise be cropped ~50px by the service). */
    .report {
        width: 1200px;
        background: #0b1622;
        border: 3px solid #d2691e;
        padding: 18px 22px 24px;
    }
</style>
</head>
<body>
    <div class="report">
    <div class="title">Checktray Observation Report</div>
    <div class="date">Date: ${esc(dateStr)}</div>
    <div class="legend">
        <span class="lg lg-green"><span class="ld"></span>Stable feeding</span>
        <span class="lg lg-yellow"><span class="ld"></span>Feed leftovers</span>
    </div>
    <div class="grid">
        ${modules.map(buildModuleCard).join('')}
    </div>
    <div class="summary">
        <div class="tile t-total"><div class="num">${totalModules}</div><div class="cap">Total modules</div></div>
        <div class="tile t-left"><div class="num">${modulesWithLeftover}</div><div class="cap">Modules with leftover</div></div>
    </div>
    </div>
</body>
</html>`;
};

const generateImage = async (html) => {
    try {
        const response = await fetch('https://traceability-reports.aquaexchange.com/api/convert-html-to-image?format=png', {
            method: 'POST',
            body: JSON.stringify({ html }),
            headers: { 'Content-Type': 'application/json' }
        });
        const data = await response.json();
        return data.dataUrl ? data.dataUrl.split(',')[1] : "";
    } catch (error) {
        logger.error(`Error generating image: ${error.message}`);
        return "";
    }
};

const sendToPeriskope = async (imageUrl, message, phoneNumbers, farmName) => {
    let finalMessage = message;
    if (farmName) finalMessage = `${message}\n───────────\n${farmName}`;

    // Queued rather than sent here: the consumer spaces sends out per WhatsApp
    // number, so a multi-recipient summary no longer hits Periskope all at once.
    const results = await enqueueWhatsAppMessages(phoneNumbers, {
        provider: 'periskope',
        message: finalMessage,
        media: { type: "image", url: "", filedata: imageUrl || "" },
        phone: process.env.PERISKCOPE_NUMBER,
        apiKey: process.env.PERISKCOPE_API_KEY,
        source: 'checktray-summary'
    });

    const failed = results.filter(r => !r.queued);
    if (failed.length) {
        logger.error(`Periskope checktray-summary: ${failed.length}/${results.length} not queued (${failed.map(f => f.reason).join('; ')})`);
    } else {
        logger.info(`Periskope checktray-summary: queued ${results.length} message(s)`);
    }
};

export const checkTrayObservationSummaryWhatsApp = async ({
    timezone = process.env.TZ || "Asia/Kolkata",
    date = new Date(),
    farmId,
    isCron = true
} = {}) => {
    try {
        const formattedDate = formatInTimeZone(date, timezone, "yyyy-MM-dd");
        const todaysDate = formatInTimeZone(date, timezone, "dd MMM yyyy");
        const pondDetails = await getActiveCropPondDetailsFromDB(timezone, farmId);

        if (!pondDetails || pondDetails.length === 0) {
            logger.info('Checktray summary: no active ponds found');
            return { success: false, message: 'No active ponds found' };
        }

        const farmIdsToProcess = farmId
            ? [farmId]
            : [...new Set(pondDetails.map(p => p.get(0).farmId))];

        const phoneNumbers = process.env.CHECKTRAY_SUMMARY_ALERT_PHONE_NUMBER;
        const results = [];

        for (const currentFarmId of farmIdsToProcess) {
            const currentFarmPondDetails = pondDetails.filter(p => p.get(0).farmId === currentFarmId);
            const currentFarmName = currentFarmPondDetails[0]?.get(0).farmName || 'Unknown Farm';

            logger.info(`Checktray summary: processing farmId=${currentFarmId} (${currentFarmName})`);

            const observations = await getCheckTrayFeedObservationsFromDB(
                timezone, TENANT_ID, currentFarmId, formattedDate, formattedDate
            );

            const modules = buildModules(currentFarmPondDetails, observations);

            const totalModules = modules.length;
            const modulesWithLeftover = modules.filter(m => m.hasLeftover).length;
            const stableModules = modules.filter(m => !m.hasLeftover);

            const html = prepareMessage(modules, todaysDate);
            const imageUrl = await generateImage(html);

            const stableSection = stableModules.length
                ? `\n${stableModules.map(m => `   • Module ${m.moduleName}`).join('\n')}`
                : '';

            const message = `🦐 *Checktray Observation Report - ${todaysDate}*

📊 *Summary*
Total Modules: ${totalModules}
🟡 Modules with Leftover: ${modulesWithLeftover}
🟢 Modules with Stable Feeding: ${stableModules.length}${stableSection}

*Note:* Please check the attached image for detailed module-wise observations.`;

            logger.info(message);

            if (phoneNumbers && imageUrl) {
                await createWhatsAppAlertToDB(
                    currentFarmId,
                    'CheckTrayObservationSummary',
                    'DAILY',
                    imageUrl,
                    message,
                    phoneNumbers
                );

                await sendToPeriskope(imageUrl, message, phoneNumbers, currentFarmName);

                results.push({
                    success: true,
                    farmId: currentFarmId,
                    farmName: currentFarmName,
                    message: 'Checktray observation summary generated and sent successfully'
                });
            } else {
                results.push({
                    success: false,
                    farmId: currentFarmId,
                    farmName: currentFarmName,
                    message: phoneNumbers ? 'Image generation failed' : 'CHECKTRAY_SUMMARY_ALERT_PHONE_NUMBER not configured'
                });
            }
        }

        return results.length === 1 ? results[0] : results;
    } catch (error) {
        logger.error(`Error in checkTrayObservationSummaryWhatsApp: ${error.message}\nStack: ${error.stack}`);
        return { success: false, message: error.message };
    }
};

// For local testing, call checkTrayObservationSummaryWhatsApp({ timezone: 'Asia/Riyadh', date: new Date('YYYY-MM-DD') }).
