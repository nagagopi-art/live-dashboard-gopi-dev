import 'dotenv/config';
import fetch from 'node-fetch';
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';
import { logger } from '../../interfaces/logger.js';
import { getPPReportData, GRADE_ORDER } from './pp-reports/pp-report-data.js';
import { buildReportHtml, renderHtmlToPngBase64, formatBiomassT } from './pp-reports/pp-report-template.js';
import { enqueueWhatsAppMessage } from '../../interfaces/whatsapp-queue.js';

const PP_TZ = 'Asia/Riyadh';
const PERISKOPE_URL = 'https://api.periskope.app/v1/message/send';

export const REPORT_TYPE = Object.freeze({
    DAY: 'day',
    NIGHT: 'night',
    COMBINED: 'combined',
});
const REPORT_TYPE_VALUES = Object.values(REPORT_TYPE);

const buildWindowEndpoint = (yyyyMmDd, hhMm, tz) => ({
    utc: fromZonedTime(`${yyyyMmDd}T${hhMm}:00`, tz),
    localStr: `${yyyyMmDd} ${hhMm}:00`,
});

const todayInTz = (date, tz) => formatInTimeZone(date, tz, 'yyyy-MM-dd');
const yesterdayInTz = (date, tz) => {
    const d = new Date(date.getTime() - 24 * 60 * 60 * 1000);
    return formatInTimeZone(d, tz, 'yyyy-MM-dd');
};

const formatDisplayDate = (yyyyMmDd) => {
    const [y, m, d] = yyyyMmDd.split('-');
    const monthsLong = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    return `${d} ${monthsLong[Number(m) - 1]} ${y}`;
};

const dayShiftWindow = (yyyyMmDd) => {
    const start = buildWindowEndpoint(yyyyMmDd, '05:00', PP_TZ);
    const end = buildWindowEndpoint(yyyyMmDd, '17:00', PP_TZ);
    return { utc: { start: start.utc, end: end.utc }, local: { start: start.localStr, end: end.localStr } };
};

const nightShiftWindow = (startDateYyyyMmDd, endDateYyyyMmDd) => {
    const start = buildWindowEndpoint(startDateYyyyMmDd, '17:00', PP_TZ);
    const end = buildWindowEndpoint(endDateYyyyMmDd, '05:00', PP_TZ);
    return { utc: { start: start.utc, end: end.utc }, local: { start: start.localStr, end: end.localStr } };
};

// If `now` falls strictly inside the window, cap the end at `now`.
// Otherwise return the window unchanged.
const truncateWindowAtNow = (window, now) => {
    if (now <= window.utc.start || now >= window.utc.end) {
        return { window, truncated: false, nowLabel: null };
    }
    const nowLocalDate = formatInTimeZone(now, PP_TZ, 'yyyy-MM-dd');
    const nowLocalTime = formatInTimeZone(now, PP_TZ, 'HH:mm');
    return {
        window: {
            utc: { start: window.utc.start, end: now },
            local: { start: window.local.start, end: `${nowLocalDate} ${nowLocalTime}:00` },
        },
        truncated: true,
        nowLabel: nowLocalTime,
    };
};

const QUALITY_CAPTION_ORDER = ['A', 'SF', 'B'];

const fmtKg = (v) => (Math.round(Number(v) || 0)).toLocaleString('en-IN');

// Each line shows kg and the share % (kg / section total), matching the chart bars.
const buildGradeLines = (grades) => {
    const entries = GRADE_ORDER
        .map(g => ({ label: g, kg: Number(grades?.[g]) || 0 }))
        .filter(e => e.kg > 0);
    const total = entries.reduce((s, e) => s + e.kg, 0);
    return entries
        .map(e => `• ${e.label}: ${fmtKg(e.kg)} kg (${((e.kg / total) * 100).toFixed(1)}%)`)
        .join('\n');
};

const buildQualityLines = (qualities) => {
    const keys = Object.keys(qualities || {});
    const known = QUALITY_CAPTION_ORDER.filter(q => keys.includes(q));
    const extras = keys
        .filter(q => !QUALITY_CAPTION_ORDER.includes(q))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
    const entries = [...known, ...extras]
        .map(q => ({ label: q, kg: Number(qualities[q]) || 0 }))
        .filter(e => e.kg > 0);
    const total = entries.reduce((s, e) => s + e.kg, 0);
    return entries
        .map(e => `• ${e.label}: ${fmtKg(e.kg)} kg (${((e.kg / total) * 100).toFixed(1)}%)`)
        .join('\n');
};

const buildCaption = (title, dateLabel, windowLabel, data) => {
    const gradeLines = buildGradeLines(data.grades);
    const qualityLines = buildQualityLines(data.qualities);

    return (
        `${title}\n${dateLabel} · ${windowLabel}\n\n` +
        `🦐 Ponds harvested: ${data.pondsHarvested}\n` +
        `⚖️ Total biomass: ${formatBiomassT(data.totalBiomass)}\n\n` +
        `📊 Grade distribution\n${gradeLines || '• No grade data'}\n\n` +
        `🏅 Quality distribution\n${qualityLines || '• No quality data'}`
        // 🚚 Trucks line removed from caption (data still computed: data.trucksSent / trucksReceived / trucksPending)
        // 📦 Avg ABW / 📅 Avg DOC removed from caption (still computed in data.avgAbw / data.avgDoc)
    );
};

const buildReportConfig = (reportType, now) => {
    const today = todayInTz(now, PP_TZ);
    const yesterday = yesterdayInTz(now, PP_TZ);

    if (reportType === REPORT_TYPE.DAY) {
        const { window, truncated, nowLabel } = truncateWindowAtNow(dayShiftWindow(today), now);
        return {
            shiftKey: 'day',
            title: 'Total Production — Day Shift',
            dateLabel: formatDisplayDate(today),
            windowLabel: truncated ? `05:00–${nowLabel}` : '05:00–17:00',
            windows: [window],
            filenamePrefix: 'pp_day_shift',
        };
    }
    if (reportType === REPORT_TYPE.NIGHT) {
        const { window, truncated, nowLabel } = truncateWindowAtNow(nightShiftWindow(yesterday, today), now);
        return {
            shiftKey: 'night',
            title: 'Total Production — Night Shift',
            dateLabel: formatDisplayDate(yesterday),
            windowLabel: truncated ? `17:00–${nowLabel}` : '17:00–05:00',
            windows: [window],
            filenamePrefix: 'pp_night_shift',
        };
    }
    if (reportType === REPORT_TYPE.COMBINED) {
        const dayPart = truncateWindowAtNow(dayShiftWindow(today), now);
        const nightPart = truncateWindowAtNow(nightShiftWindow(yesterday, today), now);
        const dayLabel = dayPart.truncated ? `05:00–${dayPart.nowLabel}` : '05:00–17:00';
        const nightLabel = nightPart.truncated ? `17:00–${nightPart.nowLabel}` : '17:00–05:00';
        return {
            shiftKey: 'daily',
            title: 'Total Production — Daily Combined',
            dateLabel: formatDisplayDate(today),
            windowLabel: `${nightLabel} + ${dayLabel}`,
            windows: [dayPart.window, nightPart.window],
            filenamePrefix: 'pp_daily_combined',
        };
    }
    return null;
};
const sendToPeriskope = async ({ chatId, imageBase64, caption, filename, replyTo }) => {
    const apiKey = process.env.PERISKCOPE_API_KEY;
    const phone = process.env.JAZADCO_PERISKCOPE_NUMBER;
    if (!apiKey || !phone) {
        throw new Error('Periskope credentials missing (PERISKCOPE_API_KEY / JAZADCO_PERISKCOPE_NUMBER)');
    }
    const payload = {
        chat_id: chatId,
        message: caption || '',
        media: {
            type: 'image',
            filedata: imageBase64,
            filename,
            mimetype: 'image/png',
        },
        ...(replyTo ? { reply_to: replyTo } : {}),
    };
    const res = await fetch(PERISKOPE_URL, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
            'x-phone': phone,
        },
        body: JSON.stringify(payload),
    });
    const body = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, body };
};

// Queued variant, used by the cron path only.
//
// The HTTP endpoint keeps using sendToPeriskope above because it returns
// Periskope's raw response body to its caller - a queued send has no response
// body yet, so switching it would change that endpoint's contract. The cron only
// logs ok/status, so it can be throttled safely.
//
// This farm sends from the Jazadco number, so its 5s clock is independent of the
// default sender's.
const queueToPeriskope = async ({ chatId, imageBase64, caption, filename, replyTo }) => {
    const apiKey = process.env.PERISKCOPE_API_KEY;
    const phone = process.env.JAZADCO_PERISKCOPE_NUMBER;
    if (!apiKey || !phone) {
        throw new Error('Periskope credentials missing (PERISKCOPE_API_KEY / JAZADCO_PERISKCOPE_NUMBER)');
    }

    const { queued, reason } = await enqueueWhatsAppMessage({
        provider: 'periskope',
        chatId,
        message: caption || '',
        media: {
            type: 'image',
            filedata: imageBase64,
            filename,
            mimetype: 'image/png',
        },
        replyTo: replyTo || null,
        phone,
        apiKey,
        source: 'pp-report-cron'
    });

    // Same { ok, status, body } shape the cron already logs.
    return { ok: queued, status: queued ? 'queued' : 'not-queued', body: queued ? null : { reason } };
};

// "No data" = nothing was packed/harvested in the window: no ponds, no biomass,
// and zero kg across every grade and quality bucket.
const isReportEmpty = (data) => {
    const ponds = Number(data?.pondsHarvested) || 0;
    const biomass = Number(data?.totalBiomass) || 0;
    const gradeKg = Object.values(data?.grades || {}).reduce((s, v) => s + (Number(v) || 0), 0);
    const qualityKg = Object.values(data?.qualities || {}).reduce((s, v) => s + (Number(v) || 0), 0);
    return ponds === 0 && biomass === 0 && gradeKg === 0 && qualityKg === 0;
};

// `queue: true` (cron) enqueues the send so it is throttled per WhatsApp number.
// `queue: false` (HTTP endpoint) sends directly, so the caller still gets
// Periskope's real response body.
export const generateAndSendPPReport = async ({ reportType, chatId, replyTo, skipIfEmpty = false, queue = false }) => {
    const config = buildReportConfig(reportType, new Date());
    if (!config) {
        throw new Error(`Unsupported report_type: ${reportType}`);
    }
    const utcWindows = config.windows.map(w => w.utc);
    const localWindows = config.windows.map(w => w.local);

    const data = await getPPReportData(null, utcWindows, localWindows);

    // Skip rendering/sending entirely when there's no data (cron only — see skipIfEmpty).
    if (skipIfEmpty && isReportEmpty(data)) {
        return { config, result: null, skipped: true, reason: 'no-data' };
    }

    const html = buildReportHtml({
        shiftKey: config.shiftKey,
        title: config.title,
        dateLabel: config.dateLabel,
        windowLabel: config.windowLabel,
        data,
    });
    const imageBase64 = await renderHtmlToPngBase64(html, 1500);
    if (!imageBase64) {
        const err = new Error('Image render returned empty');
        err.code = 'EMPTY_IMAGE';
        throw err;
    }

    const caption = buildCaption(config.title, config.dateLabel, config.windowLabel, data);
    const filename = `${config.filenamePrefix}_${config.dateLabel}.png`.replace(/\s+/g, '_');

    const send = queue ? queueToPeriskope : sendToPeriskope;
    const result = await send({ chatId, imageBase64, caption, filename, replyTo });
    return { config, result, skipped: false };
};

export const sendPPReport = async (request, response) => {
    try {
        const { report_type: reportType, chat_id: chatId, reply_to: replyTo } = request.body || {};

        if (!reportType || !REPORT_TYPE_VALUES.includes(reportType)) {
            return response.status(400).send({ error: `report_type is required and must be one of ${REPORT_TYPE_VALUES.map(v => `'${v}'`).join(', ')}` });
        }
        if (!chatId || typeof chatId !== 'string' || !chatId.trim()) {
            return response.status(400).send({ error: 'chat_id is required' });
        }

        const { config, result } = await generateAndSendPPReport({
            reportType,
            chatId: chatId.trim(),
            replyTo: replyTo && typeof replyTo === 'string' ? replyTo.trim() : undefined,
        });

        if (!result.ok) {
            logger.error(`[PPReport API] Periskope error for ${chatId} (${reportType}): ${result.status} ${JSON.stringify(result.body)}`);
            return response.status(502).send({
                error: 'Periskope send failed',
                periskope_status: result.status,
                periskope_body: result.body,
            });
        }

        return response.status(200).send({
            success: true,
            report_type: reportType,
            chat_id: chatId.trim(),
            date_label: config.dateLabel,
            window_label: config.windowLabel,
            periskope_response: result.body,
        });
    } catch (error) {
        logger.error(`[PPReport API] sendPPReport failed: ${error.message}`);
        if (error.code === 'EMPTY_IMAGE') {
            return response.status(500).send({ error: error.message });
        }
        return response.status(500).send({ error: error.message || String(error) });
    }
};
