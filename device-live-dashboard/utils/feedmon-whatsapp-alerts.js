import { logger } from '../interfaces/logger.js';
import { enqueueWhatsAppMessages } from '../interfaces/whatsapp-queue.js';
import {
    shouldSendFeedMonAlert,
    insertFeedMonAlert,
    resolveFeedMonAlert
} from '../interfaces/db/live_feed/feedmon-alerts.js';

export const FEEDMON_ALERT_TYPES = {
    ESF_BELOW_MIN: 'FEEDMON_ESF_BELOW_MIN',
    ESF_ABOVE_MAX: 'FEEDMON_ESF_ABOVE_MAX',
    FEED_INTERVAL_BELOW_MIN: 'FEEDMON_FEED_INTERVAL_BELOW_MIN',
    FEED_INTERVAL_ABOVE_MAX: 'FEEDMON_FEED_INTERVAL_ABOVE_MAX',
    FEEDRATE_ABOVE_MAX: 'FEEDMON_FEEDRATE_ABOVE_MAX',
    FEEDRATE_BELOW_MIN: 'FEEDMON_FEEDRATE_BELOW_MIN',
    RSSI_INVALID: 'FEEDMON_RSSI_INVALID',
};

// Format a number to 2 decimal places, stripping trailing zeros (e.g. 369.10 → 369.1, 450.00 → 450)
const fmt = (v) => parseFloat(Number(v).toFixed(2)).toString();

const sendWhatsAppMessage = async (message, farmId) => {
    try {
        const farmWhatsappConfig = JSON.parse(process.env.ZONE_GRAPH_FARM_WHATSAPP_CONFIG || '{}');
        const chatIds = farmWhatsappConfig[farmId];

        if (!chatIds || chatIds.length === 0) {
            logger.warn(`[FeedMon] No WhatsApp chat IDs configured for farm ${farmId}`);
            return;
        }

        const periskopeNumber = process.env.PERISKCOPE_NUMBER;

        // Queued rather than sent here: the consumer spaces sends out per WhatsApp
        // number instead of firing every chat at once.
        const results = await enqueueWhatsAppMessages(chatIds, {
            provider: 'periskope',
            message,
            phone: periskopeNumber,
            apiKey: process.env.PERISKCOPE_API_KEY,
            source: 'feedmon-alerts'
        });

        const failed = results.filter(r => !r.queued);
        if (failed.length) {
            logger.error(`[FeedMon] ${failed.length}/${results.length} not queued for farm ${farmId} (${failed.map(f => f.reason).join('; ')})`);
        } else {
            logger.info(`[FeedMon] Queued ${results.length} WhatsApp alert(s) for farm ${farmId}`);
        }
    } catch (error) {
        logger.error('[FeedMon] Error sending WhatsApp alert:', error);
    }
};

/**
 * Generic FeedMon alert handler.
 * Sends a WhatsApp message to the tech support group and records the alert in DB,
 * skipping if an identical alert is already active for this zone.
 *
 * @param {object} params
 * @param {string} params.alertType     - One of FEEDMON_ALERT_TYPES values
 * @param {number|null} params.currentValue - The actual sensor value
 * @param {number|null} params.minValue    - The configured minimum (null if N/A)
 * @param {number|null} params.maxValue    - The configured maximum (null if N/A)
 * @param {string} params.message          - Human-readable WhatsApp message
 * @param {object} params.locationDetails  - Location info (zoneId, farmId, etc.)
 */
export const handleFeedMonAlert = async ({
    alertType,
    currentValue,
    minValue,
    maxValue,
    message,
    locationDetails
}) => {
    const { zoneId, farmId, pondId, hydrophoneLocationId, farmName, pondName, hydrophoneLocationName } = locationDetails;
    try {
        const shouldSend = await shouldSendFeedMonAlert(zoneId, alertType);
        if (!shouldSend) {
            logger.info(`[FeedMon] Alert ${alertType} already active for zone ${zoneId}, skipping duplicate`);
            return;
        }

        await sendWhatsAppMessage(message, farmId);

        await insertFeedMonAlert({
            zoneId, farmId, pondId, hydrophoneLocationId,
            farmName, pondName, hydrophoneLocationName,
            alertType, currentValue, minValue, maxValue, message
        });

        logger.warn(`[FeedMon] Alert sent: ${alertType} for ${hydrophoneLocationName} — ${message}`);
    } catch (error) {
        logger.error(`[FeedMon] Error handling alert ${alertType} for zone ${zoneId}:`, error.message);
    }
};

/**
 * Resolves a FeedMon alert when the condition returns to normal.
 * Sends a WhatsApp resolution message if an alert was actually active.
 */
const resolveFeedMonAlertIfActive = async (alertType, zoneId, resolveMessage, farmId) => {
    try {
        const count = await resolveFeedMonAlert(zoneId, alertType);
        if (count > 0) {
            logger.info(`[FeedMon] Alert ${alertType} resolved for zone ${zoneId}`);
            await sendWhatsAppMessage(resolveMessage, farmId);
        }
    } catch (error) {
        logger.error(`[FeedMon] Error resolving alert ${alertType} for zone ${zoneId}:`, error.message);
    }
};

/**
 * Processes all 7 FeedMon alert conditions for a cycle_end packet.
 * Sends alerts for violated conditions and resolves previously active alerts
 * that are now back to normal.
 *
 * @param {object} params
 * @param {number} params.eachSpinFeed  - ESF reported by the device (grams)
 * @param {number} params.feedInterval  - Feed interval reported by the device (seconds)
 * @param {number} params.rssi          - RSSI reported by the device (0 = invalid / N/A)
 * @param {object} params.locationDetails - Location details including min/max constraints
 */
export const processFeedMonAlerts = async ({ eachSpinFeed, feedInterval, rssi, locationDetails }) => {
    const {
        zoneId,
        pondName,
        hydrophoneLocationName,
        minEsf,
        maxEsf,
        minFeedInterval,
        maxFeedInterval,
        minFeedRate,
        maxFeedRate
    } = locationDetails;

    // Calculate current feed rate (kg/hr) from ESF and interval
    const feedRate = feedInterval > 0
        ? parseFloat(((3600 / feedInterval) * (eachSpinFeed / 1000)).toFixed(2))
        : 0;

    // Evaluate ESF and interval conditions first — feedrate alerts are suppressed
    // when the root cause is already covered by their component alerts:
    //   ESF_BELOW_MIN + FEED_INTERVAL_ABOVE_MAX → always implies FEEDRATE_BELOW_MIN
    //   ESF_ABOVE_MAX + FEED_INTERVAL_BELOW_MIN → always implies FEEDRATE_ABOVE_MAX
    const esfBelowMin = minEsf != null && eachSpinFeed < minEsf;
    const esfAboveMax = maxEsf != null && eachSpinFeed > maxEsf;
    const intBelowMin = minFeedInterval != null && feedInterval < minFeedInterval;
    const intAboveMax = maxFeedInterval != null && feedInterval > maxFeedInterval;

    // True only when ESF / interval / rssi are fully within their valid ranges
    const esfInRange = !esfBelowMin && !esfAboveMax;
    const intervalInRange = !intBelowMin && !intAboveMax;

    const checks = [
        {
            alertType: FEEDMON_ALERT_TYPES.ESF_BELOW_MIN,
            // Suppress when combined with FEED_INTERVAL_ABOVE_MAX — FEEDRATE_BELOW_MIN covers that case
            condition: esfBelowMin && !intAboveMax,
            // Only resolve (with message) when ESF is genuinely back in range, not just "no longer below min"
            canResolve: esfInRange,
            message: `⚠️ FeedMon ESF below minimum on ${pondName} (${hydrophoneLocationName})\nCurrent: ${fmt(eachSpinFeed)}g | Min: ${fmt(minEsf)}g`,
            resolveMessage: `✅ FeedMon ESF back to normal on ${pondName} (${hydrophoneLocationName})\nCurrent: ${fmt(eachSpinFeed)}g | Range: ${fmt(minEsf)}–${fmt(maxEsf)}g`,
            currentValue: eachSpinFeed,
            minValue: minEsf,
            maxValue: maxEsf
        },
        {
            alertType: FEEDMON_ALERT_TYPES.ESF_ABOVE_MAX,
            // Suppress when combined with FEED_INTERVAL_BELOW_MIN — FEEDRATE_ABOVE_MAX covers that case
            condition: esfAboveMax && !intBelowMin,
            canResolve: esfInRange,
            message: `⚠️ FeedMon ESF above maximum on ${pondName} (${hydrophoneLocationName})\nCurrent: ${fmt(eachSpinFeed)}g | Max: ${fmt(maxEsf)}g`,
            resolveMessage: `✅ FeedMon ESF back to normal on ${pondName} (${hydrophoneLocationName})\nCurrent: ${fmt(eachSpinFeed)}g | Range: ${fmt(minEsf)}–${fmt(maxEsf)}g`,
            currentValue: eachSpinFeed,
            minValue: minEsf,
            maxValue: maxEsf
        },
        {
            alertType: FEEDMON_ALERT_TYPES.FEED_INTERVAL_BELOW_MIN,
            // Suppress when combined with ESF_ABOVE_MAX — FEEDRATE_ABOVE_MAX covers that case
            condition: intBelowMin && !esfAboveMax,
            canResolve: intervalInRange,
            message: `⚠️ FeedMon Feed Interval below minimum on ${pondName} (${hydrophoneLocationName})\nCurrent: ${fmt(feedInterval)}s | Min: ${fmt(minFeedInterval)}s`,
            resolveMessage: `✅ FeedMon Feed Interval back to normal on ${pondName} (${hydrophoneLocationName})\nCurrent: ${fmt(feedInterval)}s | Range: ${fmt(minFeedInterval)}–${fmt(maxFeedInterval)}s`,
            currentValue: feedInterval,
            minValue: minFeedInterval,
            maxValue: maxFeedInterval
        },
        {
            alertType: FEEDMON_ALERT_TYPES.FEED_INTERVAL_ABOVE_MAX,
            // Suppress when combined with ESF_BELOW_MIN — FEEDRATE_BELOW_MIN covers that case
            condition: intAboveMax && !esfBelowMin,
            canResolve: intervalInRange,
            message: `⚠️ FeedMon Feed Interval above maximum on ${pondName} (${hydrophoneLocationName})\nCurrent: ${fmt(feedInterval)}s | Max: ${fmt(maxFeedInterval)}s`,
            resolveMessage: `✅ FeedMon Feed Interval back to normal on ${pondName} (${hydrophoneLocationName})\nCurrent: ${fmt(feedInterval)}s | Range: ${fmt(minFeedInterval)}–${fmt(maxFeedInterval)}s`,
            currentValue: feedInterval,
            minValue: minFeedInterval,
            maxValue: maxFeedInterval
        },
        {
            alertType: FEEDMON_ALERT_TYPES.FEEDRATE_ABOVE_MAX,
            // Only fires as the consolidated alert when both ESF_ABOVE_MAX + FEED_INTERVAL_BELOW_MIN are true
            condition: esfAboveMax && intBelowMin,
            canResolve: esfInRange && intervalInRange,
            message: `⚠️ FeedMon Feed rate above maximum on ${pondName} (${hydrophoneLocationName})\nCurrent: ${fmt(feedRate)} kg/hr | Max: ${fmt(maxFeedRate)} kg/hr (ESF: ${fmt(eachSpinFeed)}g | Interval: ${fmt(feedInterval)}s)`,
            resolveMessage: `✅ FeedMon Feed rate back to normal on ${pondName} (${hydrophoneLocationName})\nCurrent: ${fmt(feedRate)} kg/hr | Range: ${fmt(minFeedRate)}–${fmt(maxFeedRate)} kg/hr`,
            currentValue: feedRate,
            minValue: minFeedRate,
            maxValue: maxFeedRate
        },
        {
            alertType: FEEDMON_ALERT_TYPES.FEEDRATE_BELOW_MIN,
            // Only fires as the consolidated alert when both ESF_BELOW_MIN + FEED_INTERVAL_ABOVE_MAX are true
            condition: esfBelowMin && intAboveMax,
            canResolve: esfInRange && intervalInRange,
            message: `⚠️ FeedMon Feed rate below minimum on ${pondName} (${hydrophoneLocationName})\nCurrent: ${fmt(feedRate)} kg/hr | Min: ${fmt(minFeedRate)} kg/hr (ESF: ${fmt(eachSpinFeed)}g | Interval: ${fmt(feedInterval)}s)`,
            resolveMessage: `✅ FeedMon Feed rate back to normal on ${pondName} (${hydrophoneLocationName})\nCurrent: ${fmt(feedRate)} kg/hr | Range: ${fmt(minFeedRate)}–${fmt(maxFeedRate)} kg/hr`,
            currentValue: feedRate,
            minValue: minFeedRate,
            maxValue: maxFeedRate
        },
        {
            alertType: FEEDMON_ALERT_TYPES.RSSI_INVALID,
            condition: rssi === 0,
            canResolve: rssi !== 0,
            message: `⚠️ FeedMon RSSI is invalid (N/A or 0) on ${pondName} (${hydrophoneLocationName})`,
            resolveMessage: `✅ FeedMon RSSI restored on ${pondName} (${hydrophoneLocationName})\nCurrent: ${fmt(rssi)} dBm`,
            currentValue: rssi,
            minValue: null,
            maxValue: null
        }
    ];

    await Promise.all(
        checks.map(async (check) => {
            if (check.condition) {
                await handleFeedMonAlert({
                    alertType: check.alertType,
                    currentValue: check.currentValue,
                    minValue: check.minValue,
                    maxValue: check.maxValue,
                    message: check.message,
                    locationDetails
                });
            } else if (check.canResolve) {
                // Only resolve (and notify) when the value is genuinely back in the valid range
                await resolveFeedMonAlertIfActive(check.alertType, zoneId, check.resolveMessage, locationDetails.farmId);
            } else {
                // Value is out of range in a different direction — silently resolve the DB record
                // without sending a WhatsApp message (a different alert type will fire instead)
                await resolveFeedMonAlert(zoneId, check.alertType);
            }
        })
    );
};
