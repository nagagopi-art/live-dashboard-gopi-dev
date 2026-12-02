import 'dotenv/config';
import { logger } from '../../interfaces/logger.js';
import { generateAndSendPPReport, REPORT_TYPE } from '../../api/processing-plant/pp-report-send.js';

const getGlobalChatIds = () => {
    const raw = process.env.PP_REPORT_GLOBAL_WHATSAPP_CHATS;
    if (!raw) return [];
    return raw.split(',').map(s => s.trim()).filter(Boolean);
};

const runForAllChats = async (reportType) => {
    const chatIds = getGlobalChatIds();
    if (chatIds.length === 0) {
        logger.info(`[PPReportCron] ${reportType}: no PP_REPORT_GLOBAL_WHATSAPP_CHATS configured, skipping`);
        return;
    }
    for (const chatId of chatIds) {
        try {
            // queue: true - cron sends go through the WhatsApp queue so they are
            // spaced out per number. The HTTP endpoint still sends directly.
            const { result, skipped, reason } = await generateAndSendPPReport({ reportType, chatId, skipIfEmpty: true, queue: true });
            if (skipped) {
                logger.info(`[PPReportCron] ${reportType}: skipped (${reason}) — no report generated`);
                return; // no data this shift: skip all remaining chats too
            }
            if (!result.ok) {
                logger.error(`[PPReportCron] ${reportType} → ${chatId}: Periskope ${result.status} ${JSON.stringify(result.body)}`);
            } else {
                logger.info(`[PPReportCron] ${reportType} → ${chatId}: sent`);
            }
        } catch (err) {
            logger.error(`[PPReportCron] ${reportType} → ${chatId}: ${err.message}`);
        }
    }
};

export const ppDayShiftReportCron     = () => runForAllChats(REPORT_TYPE.DAY);
export const ppNightShiftReportCron   = () => runForAllChats(REPORT_TYPE.NIGHT);
export const ppCombinedReportCron     = () => runForAllChats(REPORT_TYPE.COMBINED);
