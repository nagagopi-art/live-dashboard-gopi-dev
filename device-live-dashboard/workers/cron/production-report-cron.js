import 'dotenv/config';
import { logger } from '../../interfaces/logger.js';
import { computeDailyProductionData } from '../../api/processing-plant/pp-reports/daily-production-data.js';
import { storeDailyProductionData, getStoredDailyProductionRange } from '../../api/processing-plant/pp-reports/daily-production-store.js';
import { buildDailyProductionHtml, renderHtmlToPdfBase64, monthTitle } from '../../api/processing-plant/pp-reports/daily-production-template.js';
import { enqueueWhatsAppMessage } from '../../interfaces/whatsapp-queue.js';

// The plant reports in Riyadh time regardless of where the server runs, so this
// is fixed rather than taken from the host timezone. Shift windows are
// wall-clock times, so this decides which shift a reading falls in.
const DEFAULT_TZ = 'Asia/Riyadh';
const RECOMPUTE_TRAILING_DAYS = 3;

const pad2 = (n) => String(n).padStart(2, '0');
const fmtKg = (n) => Math.round(Number(n) || 0).toLocaleString('en-IN');

const localToday = (tz) => new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());                      // 'YYYY-MM-DD'

const getChatIds = () => {
    const raw = process.env.PRODUCTION_REPORT_WHATSAPP_CHATS || '';
    return raw.split(',').map(s => s.trim()).filter(Boolean);
};
export const aggregateProductionCron = async ({ timezone = DEFAULT_TZ, farmId = null } = {}) => {
    const today = localToday(timezone);
    const [y, m] = today.split('-').map(Number);

    const months = [{ year: y, month: m }];

    const dayOfMonth = Number(today.slice(8, 10));
    if (dayOfMonth <= RECOMPUTE_TRAILING_DAYS) {
        months.push(m === 1 ? { year: y - 1, month: 12 } : { year: y, month: m - 1 });
    }

    let total = 0;
    for (const { year, month } of months) {
        const data = await computeDailyProductionData({
            year, month, farmId, timezone, upTo: new Date(),
        });
        const { stored } = await storeDailyProductionData(data);
        total += stored;
        logger.info(`[ProductionReportCron] aggregated ${year}-${pad2(month)}: ${stored} row(s), gross ${fmtKg(data.monthTotal.total.grossTotal)} kg`);
    }
    return { stored: total };
};

const PERISKOPE_URL = 'https://api.periskope.app/v1/message/send';

const queueReport = async ({ chatId, b64, caption, filename }) => {
    const apiKey = process.env.PERISKCOPE_API_KEY;
    const phone = process.env.PERISKCOPE_NUMBER;
    if (!apiKey || !phone) {
        throw new Error('Periskope credentials missing (PERISKCOPE_API_KEY / PERISKCOPE_NUMBER)');
    }
    const media = { type: 'document', filedata: b64, filename, mimetype: 'application/pdf' };
    const { queued, reason } = await enqueueWhatsAppMessage({
        provider: 'periskope',
        chatId,
        message: caption,
        media,
        phone,
        apiKey,
        source: 'production-report-cron',
    });
    if (queued) return { ok: true, via: 'queue' };
    logger.warn(`[ProductionReportCron] queue unavailable (${reason}), sending directly to ${chatId}`);
    const res = await fetch(PERISKOPE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}`, 'x-phone': phone },
        body: JSON.stringify({ chat_id: chatId, message: caption, media }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) return { ok: false, reason: `HTTP ${res.status} ${JSON.stringify(body)}` };
    return { ok: true, via: 'direct', id: body?.unique_id };
};

export const productionReportCron = async ({ timezone = DEFAULT_TZ, farmId = null } = {}) => {
    const chatIds = getChatIds();
    if (chatIds.length === 0) {
        logger.info('[ProductionReportCron] no PRODUCTION_REPORT_WHATSAPP_CHATS configured, skipping');
        return;
    }

    try {
        await aggregateProductionCron({ timezone, farmId });
        const today = localToday(timezone);
        const [y, m] = today.split('-').map(Number);
        const from = `${y}-${pad2(m)}-01`;
        const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
        const to = `${y}-${pad2(m)}-${pad2(lastDay)}`;

        const data = await getStoredDailyProductionRange({
            from, to,
            farmId,
            timezone,
            upTo: new Date(),          // month-to-date: no future rows
            label: `${y}-${pad2(m)}`,
        });

        const mt = data.monthTotal;
        const generatedAtLabel = new Intl.DateTimeFormat('en-GB', {
            timeZone: timezone, day: '2-digit', month: 'short', year: 'numeric',
            hour: '2-digit', minute: '2-digit', hour12: false,
        }).format(new Date());

        // Nothing produced in the whole period: skip the send rather than
        // deliver a report of zeros. Checked before rendering so an empty month
        // does not cost a PDF render either. The aggregation above still ran, so
        // the stored data is up to date regardless.
        if ((Number(mt.total.grossTotal) || 0) === 0) {
            logger.info(`[ProductionReportCron] no production for ${data.month}, skipping send`);
            return;
        }

        const html = buildDailyProductionHtml({ data, generatedAtLabel });
        const b64 = await renderHtmlToPdfBase64(html);
        if (!b64) throw new Error('PDF render returned empty');

        const caption = [
            `Monthly Production Report - ${monthTitle(data.month)}`,
            '',
            `Day shift   : ${fmtKg(mt.day.total)} kg`,
            `Night shift : ${fmtKg(mt.night.total)} kg`,
            `GROSS TOTAL : ${fmtKg(mt.total.grossTotal)} kg`,
        ].join('\n');

        const filename = `Monthly_Production_Report_${monthTitle(data.month).replace(/\s+/g, '_')}.pdf`;

        for (const chatId of chatIds) {
            try {
                const { ok, reason, via } = await queueReport({ chatId, b64, caption, filename });
                if (ok) logger.info(`[ProductionReportCron] sent (${via}) to ${chatId} — ${data.rows.length} rows, ${fmtKg(mt.total.grossTotal)} kg`);
                else logger.error(`[ProductionReportCron] send failed for ${chatId}: ${reason}`);
            } catch (err) {
                logger.error(`[ProductionReportCron] ${chatId}: ${err.message}`);
            }
        }
    } catch (error) {
        logger.error(`[ProductionReportCron] run failed: ${error.message}`);
    }
};
