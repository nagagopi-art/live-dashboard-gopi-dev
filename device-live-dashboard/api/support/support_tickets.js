
import {
    createSupportTicket as createSupportTicketFromDB,
    getSupportTickets as getSupportTicketsFromDB,
    createSupportTicketMessage as createSupportTicketMessageFromDB,
    updateSupportTicketStatus as updateSupportTicketStatusFromDB,
    getSupportTicketMessages as getSupportTicketMessagesFromDB,
    sendSupportTicketReply as sendSupportTicketReplyFromDB,
    updateSupportTicketAssignees as updateSupportTicketAssigneesFromDB,
    resolveTicketParentInfo,
    resolveSupportIdentifiers,
    getPrimaryOwnersByCategory,
    getOwnerByChatIdAndCategory,
    updateTicketDeviceType as updateTicketDeviceTypeFromDB,
    updateTicketPriority as updateTicketPriorityFromDB,
    updateSupportTicket as updateSupportTicketFromDB,
    deleteSupportTicketsFromDB,
    updateTicketCategory as updateTicketCategoryFromDB,
    updateTicketTags as updateTicketTagsFromDB,
    updateTicketEstimationDate as updateTicketEstimationDateFromDB,
    createEstimationRequest,
    findPendingEstimationRequest,
    markEstimationRequestResponded,
    expirePendingEstimationRequests,
    updateJiraIssueKey,
    getJiraKeysByTicketIds,
    getRaiserChatIds,
    getTicketRootCause as getTicketRootCauseFromDB,
    getOwnerByUserIdAndCategory,
    upsertTicketRootCause as upsertTicketRootCauseFromDB,
    setTicketFieldSupport as setTicketFieldSupportFromDB
} from '../../interfaces/db/support/support_tickets.js';
import {
    getTicketTimeline as getTicketTimelineFromDB,
    getTicketStatusDurations as getTicketStatusDurationsFromDB
} from '../../interfaces/db/support/ticket-timeline.js';
import { SUPPORT_TICKET_ACTION_TYPE, RCA_REQUIRED_CATEGORIES, SLA_HOLD_TAG } from '../../enum.js';
import { getAllMasterOptionsByProductType } from '../../interfaces/db/support/root_causes.js';
import { getSlaTagsByTicketId } from '../../interfaces/db/support/sla_tags.js';
import { logTicketTimeline } from '../../interfaces/db/support/ticket-timeline.js';
import { getUsers as getUsersFromDB } from '../../interfaces/db/support/users.js';
import { getCategoryTypes as getCategoryTypesFromDB } from '../../interfaces/db/support/category_types.js';
import { getTags as getTagsFromDB } from '../../interfaces/db/support/tags.js';
import { createJiraTicket, updateJiraStatus, assignJiraUser, deleteJiraIssue, updateJiraEstimationDate, updateJiraStartDate, updateJiraIssueType, updateJiraDescription } from '../../utils/jira-integration.js';
import {
    getProductTypesWithOwners as getProductTypesWithOwnersFromDB
} from '../../interfaces/db/support/product_types.js';
import { logger } from '../../interfaces/logger.js';
import fetch from 'node-fetch';
import path from 'path';
import { uploadBufferToMinio } from '../../utils.js';
import { supportWebSocket } from '../../utils/support-websocket.js';
import { TICKET_ACTIONS, MESSAGE_ACTIONS } from '../../utils/socket-constants.js';
import { pool } from '../../interfaces/db/db_context.js';
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';
import { getFarms as getFarmsFromDB, getFarmServerName as getFarmServerNameFromDB } from '../../interfaces/db/support/farms.js';
import { getDeviceTypeByIdFromDB, getDeviceHierarchyFromDB } from '../../interfaces/db/device-log.js';
import { insertMonitoringAlarmFromDB } from '../../interfaces/db/alarms/monitoring_alarms.js';
import { getFeederReadingsByLocationIds } from '../../interfaces/kv.js';

const PERISKOPE_NUMBER = process.env.SERVER_NAME === 'nextvue'
    ? process.env.PERISKCOPE_NUMBER
    : process.env.SUPPORT_TICKETS_PERISKCOPE_NUMBER_JAZADCO;

// Per-event switches for WhatsApp notices; false = that notice is not sent.
// Always on (no flag): Assignee Closed, product type change with a comment,
// replies, field support request/close, and replies to someone's own WhatsApp
// action (accept/reject, priority, @-mention reassignment).
// Personal (1:1) messages on: owner copy of every new ticket, and owner copy on
// every product type change. Off: the estimation-date request DM and its replies.
const NOTIFY = {
    TICKET_CREATED_OWNER_DM: true,   // personal copy of every new ticket (any priority) to the primary owner
    STATUS_CHANGED: false,           // "Status: X by Y" for portal status changes
    ESTIMATION_DATE_SET: false,      // "Estimation date set to ..." (status path and /updateTicketEstimate)
    ASSIGNEES_CHANGED: false,        // "Ticket assigned to ..." from the portal
    CATEGORY_CHANGED: false,         // "'X' Category Assigned"
    TAGS_CHANGED: false,             // "Tags Updated"
    FIELD_SUPPORT_TAG_LOCK: false,   // legacy "tagged FIELD SUPPORT" lock notice
    PRODUCT_TYPE_OWNER_DMS: true,    // personal copy of the ticket to the new primary owners on any product type change (any priority)
    ESTIMATION_REQUEST_DM: false     // personal "please reply with the estimation date" on acknowledge, plus its "date set" / "could not parse" replies
};

const MONTH_MAP = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

// Render an estimation date (Date or YYYY-MM-DD string) as DD-MM-YYYY for
// user-facing messages.
const formatEstimationDate = (val) => {
    if (!val) return '';
    const d = val instanceof Date ? val : new Date(val);
    if (isNaN(d.getTime())) return String(val);
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    return `${dd}-${mm}-${yyyy}`;
};

const parseFlexibleDate = (text) => {
    if (!text || typeof text !== 'string') return null;
    const trimmed = text.trim();

    let day, month, year;

    // DD-MM-YYYY or DD/MM/YYYY or DD.MM.YYYY
    let match = trimmed.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})$/);
    if (match) {
        day = parseInt(match[1], 10);
        month = parseInt(match[2], 10) - 1;
        year = parseInt(match[3], 10);
    }

    // YYYY-MM-DD
    if (!match) {
        match = trimmed.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})$/);
        if (match) {
            year = parseInt(match[1], 10);
            month = parseInt(match[2], 10) - 1;
            day = parseInt(match[3], 10);
        }
    }

    // DD MMM YYYY or DD MMMM YYYY
    if (!match) {
        match = trimmed.match(/^(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\s+(\d{4})$/i);
        if (match) {
            day = parseInt(match[1], 10);
            month = MONTH_MAP[match[2].toLowerCase().substring(0, 3)];
            year = parseInt(match[3], 10);
        }
    }

    if (day === undefined || month === undefined || year === undefined) return null;

    const date = new Date(year, month, day);
    if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) return null;

    // Must not be in the past (allow today)
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (date < today) return null;

    // Return as YYYY-MM-DD
    const mm = String(month + 1).padStart(2, '0');
    const dd = String(day).padStart(2, '0');
    return `${year}-${mm}-${dd}`;
};

const resolveAcknowledgerRecipient = async ({ changed_by, sender_phone }) => {
    const normalizedChangedBy = typeof changed_by === 'string' ? changed_by.trim() : '';
    const normalizedSenderPhone = typeof sender_phone === 'string' ? sender_phone.trim() : '';
    const normalizedSenderPhoneDigits = normalizedSenderPhone.replace(/\D/g, '');

    if (!normalizedChangedBy && !normalizedSenderPhone) {
        return null;
    }

    if (normalizedSenderPhone) {
        const chatIdQuery = await pool.query(
            `
                SELECT chat_id, user_name
                FROM support.users
                WHERE chat_id = $1
                LIMIT 1
            `,
            [normalizedSenderPhone]
        );

        if (chatIdQuery.rows.length > 0) {
            return chatIdQuery.rows[0];
        }
    }

    if (normalizedChangedBy) {
        const nameQuery = await pool.query(
            `
                SELECT chat_id, user_name
                FROM support.users
                WHERE LOWER(TRIM(user_name)) = LOWER(TRIM($1))
                   OR user_nextvue_id = $1
                   OR chat_id = $1
                LIMIT 1
            `,
            [normalizedChangedBy]
        );

        if (nameQuery.rows.length > 0) {
            return nameQuery.rows[0];
        }
    }

    if (normalizedSenderPhoneDigits) {
        const phoneQuery = await pool.query(
            `
                SELECT chat_id, user_name
                FROM support.users
                WHERE regexp_replace(COALESCE(mobile_number, ''), '\\D', '', 'g') = $1
                LIMIT 1
            `,
            [normalizedSenderPhoneDigits]
        );

        if (phoneQuery.rows.length > 0) {
            return phoneQuery.rows[0];
        }
    }

    return null;
};

const resolveSupportDisplayName = async (value) => {
    const normalizedValue = typeof value === 'string' ? value.trim() : '';
    if (!normalizedValue) return 'Server';

    try {
        const result = await pool.query(
            `
                SELECT user_name
                FROM support.users
                WHERE chat_id = $1
                   OR user_nextvue_id = $1
                   OR mobile_number = $1
                   OR LOWER(TRIM(user_name)) = LOWER(TRIM($1))
                LIMIT 1
            `,
            [normalizedValue]
        );

        return result.rows[0]?.user_name || 'Server';
    } catch (error) {
        logger.warn(`Could not resolve support display name for ${normalizedValue}: ${error.message}`);
        return 'Server';
    }
};
const AUTO_CLOSE_PRODUCT_TYPES = [
    { label: 'Manual Reset', aliases: ['MR', 'Manual Reset'], alarmCode: 'MANUAL_RESET' },
    { label: 'Loose Connection', aliases: ['LC', 'Loose Connection'], alarmCode: 'LOOSE_CONNECTION' }
];

// Spaces are stripped on both sides so the aliases above match the canonical
// support.product_types spellings too — those rows are camelCase ("ManualReset",
// "LooseConnection"), which would otherwise not match "Manual Reset" and silently
// skip the auto-close.
const normalizeAutoCloseValue = (value) =>
    value.trim().replace(/^#/, '').replace(/\s+/g, '').toLowerCase();

const AUTO_CLOSE_ALIASES = new Set(
    AUTO_CLOSE_PRODUCT_TYPES.flatMap(entry => entry.aliases.map(normalizeAutoCloseValue))
);

const getAutoCloseProductType = (ticketData) => {
    const candidates = [ticketData.device_type, ticketData.category];
    for (const value of candidates) {
        if (typeof value !== 'string') continue;
        const normalized = normalizeAutoCloseValue(value);
        if (!AUTO_CLOSE_ALIASES.has(normalized)) continue;
        return AUTO_CLOSE_PRODUCT_TYPES.find(entry =>
            entry.aliases.some(a => normalizeAutoCloseValue(a) === normalized)
        );
    }
    return null;
};
const autoCloseInformationalTicket = async (ticketId, changedBy, label) => {
    const now = new Date();
    const estimationDate = now.toLocaleDateString('en-CA');
    await updateTicketEstimationDateFromDB(ticketId, estimationDate, changedBy);

    const result = await updateSupportTicketStatusFromDB({
        ticket_id: ticketId,
        status: 'closed',
        source: 'System',
        changed_by: changedBy,
        comments: `Auto-closed: ${label} ticket requires no action.`
    });

    if (result?.statusChanged) {
        supportWebSocket.broadcastTicketUpdate(ticketId, {
            action: TICKET_ACTIONS.STATUS_UPDATED,
            oldStatus: result.oldStatus,
            newStatus: 'closed',
            changed_by: changedBy
        });
    }

    return { result, estimationDate };
};

// Feeder domain default for farms with no timezone on record (matches the
// fallback used elsewhere, e.g. workers/cron/farm-wise-daily-summary.js).
const DEFAULT_AUTO_CLOSE_ALARM_TIMEZONE = 'America/Guayaquil';

const resolveFarmTimezone = async (farmId) => {
    if (!farmId) return DEFAULT_AUTO_CLOSE_ALARM_TIMEZONE;
    try {
        const farms = await getFarmsFromDB({ farm_id: farmId });
        return farms?.[0]?.timezone || DEFAULT_AUTO_CLOSE_ALARM_TIMEZONE;
    } catch (error) {
        logger.warn(`Could not resolve timezone for farm ${farmId}, defaulting to ${DEFAULT_AUTO_CLOSE_ALARM_TIMEZONE}: ${error.message}`);
        return DEFAULT_AUTO_CLOSE_ALARM_TIMEZONE;
    }
};

// reportedTimeMinutes is minutes-of-day in the farm's local time (e.g. 1230 ->
// 8:30 PM). Resolve "today" in that timezone, apply the minutes, then convert
// back to a UTC instant for alarm_occurred_at. No producer currently populates
// message.reported_time, so this falls back to fallbackAt (the ticket's
// raised_at, or now) — without this fallback, the alarm was never created.
const buildAutoCloseAlarmOccurredAt = (timezone, reportedTimeMinutes, fallbackAt) => {
    const minutes = Number(reportedTimeMinutes);
    if (Number.isFinite(minutes) && minutes >= 0 && minutes < 1440) {
        const localDate = formatInTimeZone(new Date(), timezone, 'yyyy-MM-dd');
        const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
        const mm = String(minutes % 60).padStart(2, '0');
        return {
            occurredAt: fromZonedTime(`${localDate}T${hh}:${mm}:00`, timezone),
            localDate
        };
    }

    const occurredAt = fallbackAt instanceof Date && !isNaN(fallbackAt) ? fallbackAt : new Date();
    return {
        occurredAt,
        localDate: formatInTimeZone(occurredAt, timezone, 'yyyy-MM-dd')
    };
};

// #MR / #LC tickets can be raised against either device family; maps the
// graph label returned by getDeviceTypeByIdFromDB to the iom.alarm_types
// sensor_type value.
const AUTO_CLOSE_DEVICE_TYPE_TO_SENSOR_TYPE = {
    Feeder: 'feeder',
    Hydrophone: 'feedmon'
};

// server_name -> base URL, keyed by support.farms.server_name (JSON env var, same convention as ZONE_GRAPH_FARM_WHATSAPP_CONFIG).
const SERVER_BASE_URLS = JSON.parse(process.env.SERVER_BASE_URLS || '{}');
const LOCAL_BASE_URL = `http://localhost:${process.env.PORT || 3000}`;
const CROSS_SERVER_TIMEOUT_MS = 15000;

const resolveServerBaseUrl = (serverName) =>
    (!serverName || serverName === process.env.SERVER_NAME) ? LOCAL_BASE_URL : SERVER_BASE_URLS[serverName];

// POST /api/support/createAutoCloseMonitoringAlarm — does the full resolve (device hierarchy + motorType) + insert
// server-side in one round trip, instead of a caller doing getDeviceHierarchy then insertMonitoringAlarm separately.
export const createAutoCloseMonitoringAlarmRemote = async (request, response) => {
    try {
        const { deviceId, farmId: fallbackFarmId, farmName: fallbackFarmName, pondId: fallbackPondId, pondName: fallbackPondName, label, alarmCode, reportedTimeMinutes, raisedAt, faultValue, timezone } = request.body || {};
        if (!label || !alarmCode) {
            return response.status(400).send({ error: 'Missing required field: label/alarmCode' });
        }

        let locationId = null;
        let locationName = null;
        let farmId = fallbackFarmId || null;
        let farmName = fallbackFarmName || null;
        let pondId = fallbackPondId || null;
        let pondName = fallbackPondName || null;
        let sensorType = 'feeder';
        let motorType = 0;

        if (deviceId) {
            const deviceType = await getDeviceTypeByIdFromDB(deviceId);
            sensorType = AUTO_CLOSE_DEVICE_TYPE_TO_SENSOR_TYPE[deviceType] || sensorType;

            const [deviceDetail] = deviceType ? await getDeviceHierarchyFromDB(deviceType, { deviceId }) : [];
            if (deviceDetail) {
                locationId = deviceDetail.locationId || null;
                locationName = deviceDetail.deviceName || null;
                farmId = deviceDetail.farmId || farmId;
                farmName = deviceDetail.farmName || farmName;
                pondId = deviceDetail.pondId || pondId;
                pondName = deviceDetail.pondName || pondName;
            }

            if (deviceType === 'Feeder' && locationId) {
                const [latestReading] = await getFeederReadingsByLocationIds([locationId]);
                motorType = latestReading?.motorType ?? 0;
            }
        }

        const alarmTime = buildAutoCloseAlarmOccurredAt(timezone || DEFAULT_AUTO_CLOSE_ALARM_TIMEZONE, reportedTimeMinutes, raisedAt ? new Date(raisedAt) : null);

        const alarm = await insertMonitoringAlarmFromDB({
            deviceId: deviceId || null,
            sensorType,
            sensorLocationId: locationId,
            sensorLocationName: locationName,
            farmId,
            farmName,
            pondId,
            pondName,
            alarmCode,
            category: label,
            subCategory: label,
            alarmOccurredAt: alarmTime.occurredAt,
            faultValue: faultValue || null,
            motorType,
            isAlarmResolved: true,
            date: alarmTime.localDate
        });

        return response.status(200).send({ alarm: alarm || null });
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ error: 'Internal server error while creating auto-close monitoring alarm' });
    }
};

// Calls createAutoCloseMonitoringAlarmRemote on whichever server owns the device (localhost if unresolved/this server); returns null on any failure.
const createAutoCloseMonitoringAlarmByServer = async (serverName, payload) => {
    const baseUrl = resolveServerBaseUrl(serverName);
    if (!baseUrl) {
        logger.warn(`No base URL configured for server_name "${serverName}" — cannot create auto-close monitoring alarm for device ${payload.deviceId}`);
        return null;
    }

    const url = `${baseUrl.replace(/\/+$/, '')}/api/support/createAutoCloseMonitoringAlarm`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), CROSS_SERVER_TIMEOUT_MS);
    try {
        const r = await fetch(url, {
            method: 'POST',
            signal: ctrl.signal,
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(payload),
        });
        if (!r.ok) {
            logger.warn(`createAutoCloseMonitoringAlarm ${url} -> HTTP ${r.status}`);
            return null;
        }
        const body = await r.json();
        return body?.alarm || null;
    } catch (err) {
        logger.warn(`createAutoCloseMonitoringAlarm ${url} failed: ${err.message}`);
        return null;
    } finally {
        clearTimeout(timer);
    }
};

// Creates the iom.monitoring_alarms row that mirrors an auto-closed #MR / #LC
// support ticket. Non-fatal: logs and returns on any failure so it never
// blocks the ticket-creation response (this always runs from setImmediate).
const createAutoCloseMonitoringAlarm = async (ticketId, ticketData, autoCloseType, reportedTimeMinutes, raisedAt, timezone) => {
    const { label, alarmCode } = autoCloseType;
    try {
        const serverName = await getFarmServerNameFromDB(ticketData.farm_id);
        const alarm = await createAutoCloseMonitoringAlarmByServer(serverName, {
            deviceId: ticketData.device_id || null,
            farmId: ticketData.farm_id || null,
            farmName: ticketData.farm_name || null,
            pondId: ticketData.pond_id || null,
            pondName: ticketData.pond_name || null,
            label,
            alarmCode,
            reportedTimeMinutes,
            raisedAt,
            faultValue: ticketData.message || null,
            timezone,
        });

        if (alarm) {
            logger.info(`Created ${label} monitoring alarm ${alarm.id} for ticket ${ticketId} on server ${serverName || process.env.SERVER_NAME}`);
        } else {
            logger.warn(`No monitoring alarm created for ticket ${ticketId} on server ${serverName || process.env.SERVER_NAME} (device not found or no matching iom.alarm_types entry for alarm_code=${alarmCode})`);
        }
    } catch (alarmErr) {
        logger.error(`Failed to create ${label} monitoring alarm for ticket ${ticketId}: ${alarmErr.message}`);
    }
};

// Reusable function to send Periskope notification and save to database
export const sendPeriskopeNotification = async (params) => {
    const {
        chat_id,
        message,
        ticket_id,
        is_personal = false,
        parent_message_id,
        sender_name = 'System',
        chat_name,
        reply_to,
        media, // Optional media object: { type, url, filedata, filename }
        mentioned_ids, // Optional array of chat_ids to @-mention in the message
        broadcast = false
    } = params;

    try {
        const periskopePayload = {
            chat_id,
            message,
            ticket_id,
            is_personal
        };

        if (reply_to) {
            periskopePayload.reply_to = reply_to;
        }

        if (media) {
            periskopePayload.media = media;
        }

        if (Array.isArray(mentioned_ids) && mentioned_ids.length > 0) {
            periskopePayload.mentioned_ids = mentioned_ids;
        }

        const periskopeResponse = await fetch('https://api.periskope.app/v1/message/send', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + process.env.PERISKCOPE_API_KEY,
                'x-phone': PERISKOPE_NUMBER
            },
            body: JSON.stringify(periskopePayload)
        });

        if (periskopeResponse.ok) {
            const periskopeData = await periskopeResponse.json();
            const periskopeMessageId = periskopeData?.id || periskopeData?.message_id || periskopeData?.unique_id ||
                periskopeData?.data?.id || periskopeData?.data?.message_id || periskopeData?.data?.unique_id;

            if (periskopeMessageId) {
                const resolvedSenderName = await resolveSupportDisplayName(sender_name);
                var response = await createSupportTicketMessageFromDB({
                    ticket_id,
                    sender_number: PERISKOPE_NUMBER,
                    sender_name: resolvedSenderName,
                    message_id: periskopeMessageId,
                    parent_message_id,
                    chat_id,
                    chat_name: chat_name || chat_id,
                    message,
                    media_url: media?.url,
                    media_type: media?.type,
                    is_personal
                });
                if (broadcast && ticket_id) {
                    // Broadcast ticket message creation
                    supportWebSocket.broadcastMessageUpdate(ticket_id, {
                        action: MESSAGE_ACTIONS.CREATED,
                        message: response
                    });
                }
                logger.info(`Saved Periskope notification ${periskopeMessageId} to ${is_personal ? 'personal chat' : 'ticket chat'}`);
                return { success: true, messageId: periskopeMessageId };
            } else {
                logger.warn(`Periskope notification sent but no message ID found in response`);
                return { success: true };
            }
        } else {
            const errorText = await periskopeResponse.text();
            logger.error(`Periskope notification failed (${periskopeResponse.status}): ${errorText}`);
            return { success: false, error: errorText };
        }
    } catch (error) {
        logger.error('Error sending Periskope notification:', error.message);
        return { success: false, error: error.message };
    }
};

export const createSupportTicket = async (request, response) => {
    try {
        let ticketData = { ...request.body };

        // message.reported_time (minutes-of-day, local to the farm) is used to
        // timestamp any auto-close alarm below. Captured now because the
        // normalization block further down collapses ticketData.message down
        // to just its text, discarding the rest of the original object.
        const reportedTimeMinutes = (ticketData.message && typeof ticketData.message === 'object')
            ? ticketData.message.reported_time
            : undefined;

        // Normalize fields from possible variations
        if (!ticketData.assignees && ticketData.assigned_to) {
            ticketData.assignees = ticketData.assigned_to;
        }
        // The payload's `category` field carries the authoritative product type
        // (e.g. FeederHW for a #FDHW ticket). Prefer it over any device_type /
        // devicetype the caller may also send — those can be a stale or wrong
        // AI guess that previously overrode the correct category (e.g. a #FDHW
        // ticket getting saved as FeederSW). Fall back to device_type only when
        // category is absent (e.g. replies, which carry no category).
        if (ticketData.category) {
            ticketData.device_type = ticketData.category;
        } else if (!ticketData.device_type) {
            ticketData.device_type = ticketData.devicetype || null;
        }
        if (!ticketData.parent_id && ticketData.parent_message_id) {
            ticketData.parent_id = ticketData.parent_message_id;
        }
        if (ticketData.status) {
            ticketData.status = ticketData.status.toLowerCase();
        }

        // Helper to normalize any media input into a clean array of {url, type}
        const normalizationHelper = (input, providedType) => {
            if (!input) return [];
            const result = [];
            const items = Array.isArray(input) ? input : (typeof input === 'string' ? input.split(',') : [input]);

            items.forEach(item => {
                let url = typeof item === 'string' ? item.trim() : (item.url || item.file_url || item.media_url);
                if (!url) return;

                let type = providedType || (typeof item === 'object' ? (item.type || item.file_type || item.media_type) : null);
                if (!type) {
                    const lowerUrl = url.toLowerCase().split('?')[0];
                    if (lowerUrl.match(/\.(mp4|mov|avi|wmv|m4v|webm)$/)) type = 'video';
                    else if (lowerUrl.match(/\.(jpg|jpeg|png|gif|webp|bmp)$/)) type = 'image';
                    else type = 'file';
                }

                if (!result.find(r => r.url === url)) {
                    result.push({ url, type });
                }
            });
            return result;
        };

        // Normalize all possible media fields into one 'attachments' array
        let initialAttachments = [];
        if (ticketData.message && typeof ticketData.message === 'object') {
            const { text, translated_text, priority, media_url, media_type, media_urls, attachments } = ticketData.message;
            ticketData.translated_text = translated_text || text || "";
            ticketData.message = text || "";
            if (priority) ticketData.priority = priority.toUpperCase().replace(/_/g, ' ');
            initialAttachments = [
                ...normalizationHelper(media_url, media_type),
                ...normalizationHelper(media_urls),
                ...normalizationHelper(attachments)
            ];
        } else {
            initialAttachments = [
                ...normalizationHelper(ticketData.media_url, ticketData.media_type),
                ...normalizationHelper(ticketData.media_urls),
                ...normalizationHelper(ticketData.attachments)
            ];
        }

        // Deduplicate and clean up
        const finalAttachments = [];
        initialAttachments.forEach(att => {
            if (!finalAttachments.find(f => f.url === att.url)) {
                finalAttachments.push(att);
            }
        });

        // Set the primary media fields for legacy DB support, but use 'attachments' for the full list
        if (finalAttachments.length > 0) {
            ticketData.media_url = finalAttachments[0].url;
            ticketData.media_type = finalAttachments[0].type;
            ticketData.attachments = finalAttachments;
        }

        // Normalize priority for any code path that didn't go through the
        // message.priority branch above. "super_critical" / "super critical"
        // both end up as "SUPER CRITICAL".
        if (ticketData.priority && typeof ticketData.priority === 'string') {
            ticketData.priority = ticketData.priority.toUpperCase().replace(/_/g, ' ');
        }

        if (!ticketData.message_id || !ticketData.raised_by) {
            return response.status(400).send({ error: 'Missing required fields: message_id, raised_by' });
        }

        if (!ticketData.parent_message_id && !ticketData.category) {
            return response.status(400).send({ error: 'Missing required field: category' });
        }

        // Jira board for this product type (NXVSW / NXVFW / NONE), read off the same
        // product_types row the validation below settles on. Stays null for "General" or
        // an unresolved type, which makes createJiraTicket fall back to its default board.
        let jiraBoard = null;

        // Validate device_type against known product types (skip if General or not set).
        // Requires an EXACT case-insensitive match. The lookup is an ILIKE '%value%'
        // partial match, so a vague value like "Feeder" matches FeederSW, FeederHW and
        // OldFeederHW at once; silently taking the first row is how #FDHW tickets ended
        // up stored as FeederSW and auto-assigned to the FeederSW owner. Rejecting
        // instead surfaces the bad value upstream rather than mislabelling the ticket.
        if (ticketData.device_type && ticketData.device_type.toLowerCase() !== 'general') {
            try {
                const matchedTypes = await getProductTypesWithOwnersFromDB({ product_type: ticketData.device_type });
                const wanted = ticketData.device_type.toLowerCase();
                const exact = (matchedTypes || []).find(m => m.product_type && m.product_type.toLowerCase() === wanted);
                if (!exact) {
                    const near = (matchedTypes || []).map(m => m.product_type).join(', ');
                    logger.warn(`Rejected ticket: product type '${ticketData.device_type}' has no exact match${near ? ` (partial matches: ${near})` : ''}`);
                    return response.status(400).send({
                        error: `Product type '${ticketData.device_type}' is not recognized. Ticket not created.${near ? ` Did you mean one of: ${near}?` : ''}`
                    });
                }
                ticketData.device_type = exact.product_type;
                jiraBoard = exact.jira_board || null;
            } catch (ptErr) {
                logger.error('Error validating product type: ' + ptErr.message);
            }
        }

        // Check if this is a reply to a pending estimation request
        if (ticketData.parent_id) {
            try {
                const pendingRequest = await findPendingEstimationRequest(ticketData.parent_id);
                if (pendingRequest) {
                    const messageText = typeof ticketData.message === 'string' ? ticketData.message : (ticketData.message?.text || '');
                    const parsedDate = parseFlexibleDate(messageText);

                    if (parsedDate) {
                        const updatedTicket = await updateTicketEstimationDateFromDB(pendingRequest.ticket_id, parsedDate, 'WhatsApp Reply');
                        await markEstimationRequestResponded(pendingRequest.id);

                        // Send confirmation back to the owner (off via NOTIFY; the date is still saved)
                        if (NOTIFY.ESTIMATION_REQUEST_DM) {
                            sendPeriskopeNotification({
                                chat_id: pendingRequest.chat_id,
                                message: `Estimation date for Ticket #${pendingRequest.ticket_id} set to ${parsedDate}.`,
                                ticket_id: pendingRequest.ticket_id,
                                is_personal: true,
                                sender_name: 'System'
                            }).catch(e => logger.error('Error sending estimation confirmation:', e.message));
                        }

                        // Broadcast update via WebSocket
                        supportWebSocket.broadcastTicketUpdate(pendingRequest.ticket_id, {
                            action: TICKET_ACTIONS.ESTIMATION_DATE_UPDATED,
                            estimation_date: parsedDate
                        });

                        // Sync estimation date to Jira duedate
                        const jiraKey = updatedTicket?.jira_issue_key || updatedTicket?.[0]?.jira_issue_key;
                        if (jiraKey) {
                            setImmediate(() => updateJiraEstimationDate(jiraKey, parsedDate));
                        }

                        logger.info(`Estimation date ${parsedDate} set for ticket ${pendingRequest.ticket_id} via WhatsApp reply`);
                    } else if (NOTIFY.ESTIMATION_REQUEST_DM) {
                        // Could not parse date - send error message back (off via NOTIFY)
                        sendPeriskopeNotification({
                            chat_id: pendingRequest.chat_id,
                            message: `Could not parse a date from your reply "${messageText}".\n\nPlease reply with a valid future date like:\n• 25-05-2026\n• 25/05/2026\n• 2026-05-25`,
                            ticket_id: pendingRequest.ticket_id,
                            is_personal: true,
                            sender_name: 'System'
                        }).catch(e => logger.error('Error sending estimation parse error:', e.message));
                    }
                    // Continue with normal message creation flow
                }
            } catch (estimationCheckError) {
                logger.error('Error checking estimation request:', estimationCheckError.message);
                // Continue with normal flow
            }
        }

        // Owner-lookup fallback mirrors the DB default: jazadco → 'Support Ticket', else 'Bug'.
        const category = ticketData.category || (process.env.SERVER_NAME === 'jazadco' ? 'Support Ticket' : 'Bug');

        // Requirement: Automatically assign to primary owners
        let primaryOwners = [];
        try {
            primaryOwners = await getPrimaryOwnersByCategory(category);
            if (primaryOwners && primaryOwners.length > 0) {
                if (ticketData.priority === 'SUPER CRITICAL' || ticketData.priority === 'CRITICAL') {
                    // Assign ALL primary owners for SUPER CRITICAL / CRITICAL tickets
                    ticketData.assignees = [...primaryOwners];
                    logger.info(`Automatically assigned all ${primaryOwners.length} primary owners for ${ticketData.priority} ${category} ticket`);
                } else {
                    // Assign ONLY the first primary owner for other tickets
                    ticketData.assignees = [primaryOwners[0]];
                    logger.info(`Automatically assigned first primary owner (${primaryOwners[0].user_name}) for ${category} ticket`);
                }
            }
        } catch (ownerError) {
            logger.error('Error fetching primary owners: ' + ownerError.message);
            // Continue without failing the whole request
        }

        const result = await createSupportTicketFromDB(ticketData);

        if (!result.newTicket) {
            // Broadcast ticket creation
            supportWebSocket.broadcastMessageUpdate(result.ticket_id, {
                action: MESSAGE_ACTIONS.CREATED,
                ticket: result
            });
        } else {
            // Broadcast ticket creation
            supportWebSocket.broadcastTicketUpdate(result.id, {
                action: TICKET_ACTIONS.CREATED,
                ticket: result
            });
        }

        response.status(200).send({ message: 'Support ticket created successfully', data: result });
        const autoCloseType = (result.newTicket && result.id) ? getAutoCloseProductType(ticketData) : null;
        if (autoCloseType) {
            const { label } = autoCloseType;
            setImmediate(async () => {
                try {
                    const { estimationDate } = await autoCloseInformationalTicket(
                        result.id,
                        `System (${label} auto-close)`,
                        label
                    );
                    logger.info(`Auto-closed ${label} ticket ${result.id} with estimation date ${estimationDate}`);
                } catch (autoCloseErr) {
                    logger.error(`Failed to auto-close ${label} ticket ${result.id}: ${autoCloseErr.message}`);
                }

                const timezone = await resolveFarmTimezone(ticketData.farm_id);
                await createAutoCloseMonitoringAlarm(result.id, ticketData, autoCloseType, reportedTimeMinutes, result.raised_at, timezone);
            });
        }

        // Auto-estimation: CRITICAL → raised_at + 24h. SUPER CRITICAL → raised_at + 3h.
        // (15-min ack SLA still applies separately; this only seeds estimation_date.)
        if (
            result.newTicket && result.id && !autoCloseType &&
            (ticketData.priority === 'CRITICAL' || ticketData.priority === 'SUPER CRITICAL')
        ) {
            const slaHours = ticketData.priority === 'SUPER CRITICAL' ? 3 : 24;
            const priorityLabel = ticketData.priority;

            // Computed synchronously (pure arithmetic, no I/O) so the Jira block below
            // can seed duedate from it at creation. Previously this lived inside the
            // setImmediate and pushed to Jira itself — but that callback is queued
            // BEFORE the Jira-creation one, so jira_issue_key was still null and the
            // `if (jiraKey)` guard dropped the sync silently. CRITICAL/SUPER CRITICAL
            // tickets are the only ones auto-estimated, which is why they were the only
            // ones landing on the board with an empty due date.
            const raisedMs = result.raised_at ? new Date(result.raised_at).getTime() : Date.now();
            const target = new Date(raisedMs + slaHours * 60 * 60 * 1000);
            const autoEstimation = target.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
            ticketData.estimation_date = autoEstimation;

            setImmediate(async () => {
                try {
                    await updateTicketEstimationDateFromDB(result.id, autoEstimation, `System (${priorityLabel} auto-estimation)`);
                    supportWebSocket.broadcastTicketUpdate(result.id, {
                        action: TICKET_ACTIONS.ESTIMATION_DATE_UPDATED,
                        estimation_date: autoEstimation
                    });
                    logger.info(`Auto-set estimation date ${autoEstimation} for ${priorityLabel} ticket ${result.id}`);
                } catch (estErr) {
                    logger.error(`Failed to auto-set ${priorityLabel} estimation date for ticket ${result.id}: ${estErr.message}`);
                }
            });
        }

        // Sync to Jira asynchronously (non-blocking).
        // Auto-closed tickets (#MR, #LC) need no work tracked — creating a Jira
        // issue would only leave an orphan open item on the board. Product types
        // marked jira_board = 'NONE' (e.g. #FieldRequest) are likewise tracked only as
        // support tickets — they stay open and assigned here, just with no Jira issue.
        if (result.newTicket && result.id && !autoCloseType && jiraBoard === 'NONE') {
            logger.info(`[Jira] Skipping issue creation for ticket ${result.id} — product type '${ticketData.device_type}' is set to jira_board = NONE`);
        } else if (result.newTicket && result.id && !autoCloseType) {
            setImmediate(async () => {
                try {
                    // estimation_date is spread last: `result` is the freshly-inserted row,
                    // where it is still null — the auto-estimation above writes it in a
                    // separate setImmediate. Take ticketData's value when result has none.
                    const issueKey = await createJiraTicket({
                        ...ticketData,
                        ...result,
                        estimation_date: result.estimation_date || ticketData.estimation_date || null,
                        assignees: primaryOwners
                    }, jiraBoard);
                    if (issueKey) {
                        await updateJiraIssueKey(result.id, issueKey);
                        for (const owner of (primaryOwners || [])) {
                            if (owner.user_name) await assignJiraUser(issueKey, owner.user_name);
                        }
                    }
                } catch (e) {
                    logger.error(`[Jira] Sync error on ticket ${result.id}: ${e.message}`);
                }
            });
        }

        // Send Periskope notification asynchronously (non-blocking).
        // The owner copy goes out for a new ticket of ANY priority, so this block runs
        // for every ticket. It used to be gated on jazadco || CRITICAL || SUPER CRITICAL;
        // the Exotel call inside keeps its own SUPER CRITICAL + night + !jazadco gate.
        // Replies go through this handler too (result.newTicket false) — they must not
        // trigger an owner copy, and neither do auto-closed #MR / #LC tickets.
        const isJazadco = process.env.SERVER_NAME === 'jazadco';
        const sendOwnerCopy = NOTIFY.TICKET_CREATED_OWNER_DM && result.newTicket && result.id && !autoCloseType;
        const isCallPriority = ticketData.priority === 'SUPER CRITICAL';
        if (sendOwnerCopy || isCallPriority) {
            setImmediate(async () => {
                try {
                    const defaultChatId = "918374686110@c.us";
                    const identifiers = await resolveSupportIdentifiers(ticketData.farm_id, ticketData.raised_by);

                    const categoryChatMap = {
                        "Feeder": process.env.FEEDER_CHAT_ID || defaultChatId,
                        "Watermon": process.env.WATERMON_CHAT_ID || defaultChatId,
                        "Nuron": process.env.NURON_CHAT_ID || defaultChatId,
                        "Feedmon": process.env.FEEDMON_CHAT_ID || defaultChatId,
                        "Pumpmon": process.env.PUMPMON_CHAT_ID || defaultChatId,
                        "Nextvue": process.env.NEXTVUE_CHAT_ID || defaultChatId
                    };

                    const primaryOwnerChatId = (primaryOwners && primaryOwners.length > 0) ? primaryOwners[0].chat_id : null;
                    const fallbackChatId = primaryOwnerChatId || categoryChatMap[category] || defaultChatId;
                    const displayUserName = identifiers.userName || ticketData.raised_by;
                    const resolvedTicketId = result.ticket_id || result.id;
                    const allMedia = ticketData.attachments || [];
                    const finalMessage = `${ticketData.message}\n\n[Group Name: ${ticketData.chat_name}]\n[Ticket ID: #${resolvedTicketId}]\nby ${displayUserName}`;

                    // Function to send a single message to Periskope and save to DB
                    const sendAndSavePeriskopeMessage = async (msgText, mediaItem, parentMessageIdForDB) => {
                        const periskopePayload = {
                            chat_id: fallbackChatId,
                            message: msgText,
                            ticket_id: resolvedTicketId,
                            is_personal: true
                        };
                        if (mediaItem) {
                            periskopePayload.media = {
                                type: mediaItem.type, // 'video', 'image', or 'file'
                                url: mediaItem.url,
                                filedata: "",
                                filename: mediaItem.url.split('/').pop().split('?')[0] || 'attachment'
                            };
                        }

                        const periskopeResponse = await fetch('https://api.periskope.app/v1/message/send', {
                            method: 'POST',
                            headers: {
                                'Content-Type': 'application/json',
                                'Authorization': 'Bearer ' + process.env.PERISKCOPE_API_KEY,
                                'x-phone': PERISKOPE_NUMBER
                            },
                            body: JSON.stringify(periskopePayload)
                        });

                        if (periskopeResponse.ok) {
                            const periskopeData = await periskopeResponse.json();
                            const periskopeMessageId = periskopeData?.id || periskopeData?.message_id || periskopeData?.unique_id || periskopeData?.data?.id || periskopeData?.data?.message_id || periskopeData?.data?.unique_id;

                            if (periskopeMessageId) {
                                await createSupportTicketMessageFromDB({
                                    ticket_id: resolvedTicketId,
                                    sender_number: ticketData.chat_id,
                                    sender_name: ticketData.chat_name || 'System Notification',
                                    message_id: periskopeMessageId,
                                    parent_message_id: parentMessageIdForDB,
                                    chat_id: fallbackChatId,
                                    chat_name: 'Device Dashboard System',
                                    message: msgText,
                                    media_url: mediaItem?.url,
                                    media_type: mediaItem?.type,
                                    is_personal: true
                                });
                                logger.info(`Saved Periskope system message ${periskopeMessageId} for ticket ${resolvedTicketId}`);
                                return periskopeMessageId; // Return the Periskope message ID for subsequent messages
                            }
                        } else {
                            const errorText = await periskopeResponse.text();
                            logger.error(`Periskope API error (${periskopeResponse.status}): ${errorText}`);
                        }
                        return null;
                    };

                    // Personal copy of the new ticket to the first primary owner.
                    if (sendOwnerCopy) {
                        let firstPeriskopeMessageId = null;
                        if (allMedia.length === 0) {
                            await sendAndSavePeriskopeMessage(finalMessage, null, ticketData.message_id);
                        } else {
                            // Send first media with text, using the original message_id as parent
                            firstPeriskopeMessageId = await sendAndSavePeriskopeMessage(finalMessage, allMedia[0], ticketData.message_id);
                            // Send subsequent media without text, using the first Periskope message ID as parent
                            for (let i = 1; i < allMedia.length; i++) {
                                await sendAndSavePeriskopeMessage("", allMedia[i], firstPeriskopeMessageId || ticketData.message_id);
                            }
                        }
                    }

                    // --- EXOTEL EMERGENCY CALL INTEGRATION ---
                    // Requirement: only SUPER CRITICAL tickets trigger a call, during night
                    // hours (9 PM to 6 AM IST). CRITICAL no longer places a call.
                    // Jazadco: No Exotel calls
                    const istHour = parseInt(new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata", hour: 'numeric', hour12: false }));
                    const isNightTime = istHour >= 21 || istHour < 6;

                    if (!isJazadco && isNightTime && isCallPriority && primaryOwners && primaryOwners.length > 0) {
                        logger.info(`Night time detected (${istHour} IST). Initiating Exotel calls for ${ticketData.priority} ticket #${resolvedTicketId}`);

                        const exotelUrl = "https://api.exotel.com/v1/Accounts/nextaqua/Calls/connect";
                        const exotelAuth = Buffer.from("nextaqua:9c4bd18052dcf91bea200250f29b1c439d064b65").toString('base64');

                        for (const owner of primaryOwners) {
                            if (owner.mobile_number) {
                                try {
                                    // Normalize number (remove any non-numeric characters)
                                    const cleanNumber = owner.mobile_number.replace(/\D/g, '');

                                    const exotelPayload = new URLSearchParams();
                                    exotelPayload.append("From", cleanNumber);
                                    exotelPayload.append("CallerId", "04045208741");
                                    exotelPayload.append("Url", "http://my.exotel.com/nextaqua/exoml/start_voice/1181772");

                                    const callResponse = await fetch(exotelUrl, {
                                        method: 'POST',
                                        headers: {
                                            'Authorization': 'Basic ' + exotelAuth,
                                            'Content-Type': 'application/x-www-form-urlencoded'
                                        },
                                        body: exotelPayload
                                    });

                                    if (callResponse.ok) {
                                        logger.info(`Exotel call successfully initiated to ${owner.user_name} (${cleanNumber})`);
                                    } else {
                                        const errorText = await callResponse.text();
                                        logger.error(`Exotel call failed for ${owner.user_name}: ${callResponse.status} - ${errorText}`);
                                    }
                                } catch (callErr) {
                                    logger.error(`Error calling Exotel API for ${owner.user_name}: ${callErr.message}`);
                                }
                            }
                        }
                    } else if (isCallPriority && !isNightTime) {
                        logger.info(`Day time detected (${istHour} IST). Skipping Exotel calls.`);
                    }
                } catch (notifyError) {
                    logger.error('Error sending Periskope notification: ' + notifyError.message);
                }
            });
        }
    } catch (error) {
        logger.error(error.message);
        if (error.message.includes('not found. Cannot create reply')) {
            return response.status(200).send({ message: 'Orphaned message ignored', error: error.message });
        }
        response.status(500).send({ error: 'Internal server error while creating support ticket' });
    }
};

// GET /api/support/getDeviceHierarchy?deviceId=... — resolves deviceType from deviceId, then returns its hierarchy.
export const getDeviceHierarchyByDeviceId = async (request, response) => {
    try {
        const { deviceId } = request.query;
        if (!deviceId) {
            return response.status(400).send({ error: 'Missing required query parameter: deviceId' });
        }

        const deviceType = await getDeviceTypeByIdFromDB(deviceId);
        if (!deviceType) {
            return response.status(404).send({ error: `No device found for deviceId: ${deviceId}` });
        }

        const [deviceDetail] = await getDeviceHierarchyFromDB(deviceType, { deviceId });
        if (!deviceDetail) {
            return response.status(404).send({ error: `No hierarchy found for deviceId: ${deviceId}` });
        }

        response.status(200).send(deviceDetail);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while fetching device hierarchy' });
    }
};

// RCA metadata per ticket, so the dashboard can render the root
// cause / resolution dropdowns straight from the ticket list:
//   rca_required          — category makes RCA mandatory before
//                           developer_closed (keeps the category rule
//                           out of the frontend)
//   *_options             — selectable entries for THIS ticket's product
//                           type; selection is list-only
//
// Both catalogs are fetched once and attached in memory rather than
// queried per ticket — the ticket list returns hundreds of rows.
// sla_tags carries ACK BREACH / RESOLUTION BREACH / SLA BREACH /
// SLA HELD, derived from the same criteria the SLA reports use.
// Shared with /getDashboardTickets so a drill-down returns the same rows.
export const enrichSupportTickets = async (tickets) => {
    const [optionsByProductType, slaTagsByTicketId] = await Promise.all([
        getAllMasterOptionsByProductType(),
        getSlaTagsByTicketId()
    ]);

    return tickets.map(ticket => {
        const options = optionsByProductType[ticket.device_type]
            || { root_causes: [], resolutions: [] };
        return {
            ...ticket,
            sla_tags: slaTagsByTicketId[ticket.id] || [],
            rca_required: RCA_REQUIRED_CATEGORIES.includes(ticket.category),
            root_cause_options: options.root_causes,
            resolution_options: options.resolutions
        };
    });
};

export const getSupportTickets = async (request, response) => {
    try {
        // Per-user visibility filter (product-owner + raised-by-self) is a Jazadco-only
        // requirement; other deployments keep the original "return all" behaviour.
        const isJazadco = process.env.SERVER_NAME === 'jazadco';

        const filters = {
            farm_id: request.query.farm_id,
            chat_id: request.query.chat_id,
            status: request.query.status,
            ticket_id: request.query.ticket_id,
            start_date: request.query.start_date,
            end_date: request.query.end_date,
            // user_nextvue_id is resolved via authenticateUser middleware (from `displaydeviceid` header).
            // When set (and only on Jazadco), restricts tickets to product types the user owns + tickets they raised.
            user_nextvue_id: isJazadco ? request.user?.userId : undefined
        };

        const result = await getSupportTicketsFromDB(filters);
        response.status(200).send(await enrichSupportTickets(result));
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while fetching support tickets' });
    }
};

export const createSupportTicketMessage = async (request, response) => {
    try {
        const messageData = request.body;

        // Use the same normalization helper logic
        const normalizationHelper = (input, providedType) => {
            if (!input) return [];
            const result = [];
            const items = Array.isArray(input) ? input : (typeof input === 'string' ? input.split(',') : [input]);
            items.forEach(item => {
                let url = typeof item === 'string' ? item.trim() : (item.url || item.file_url || item.media_url);
                if (!url) return;
                let type = providedType || (typeof item === 'object' ? (item.type || item.file_type || item.media_type) : null);
                if (!type) {
                    const lowerUrl = url.toLowerCase().split('?')[0];
                    if (lowerUrl.match(/\.(mp4|mov|avi|wmv|m4v|webm)$/)) type = 'video';
                    else if (lowerUrl.match(/\.(jpg|jpeg|png|gif|webp|bmp)$/)) type = 'image';
                    else type = 'file';
                }
                if (!result.find(r => r.url === url)) result.push({ url, type });
            });
            return result;
        };

        const initialAttachments = [
            ...normalizationHelper(messageData.media_url, messageData.media_type),
            ...normalizationHelper(messageData.media_urls),
            ...normalizationHelper(messageData.attachments)
        ];

        const finalAttachments = [];
        initialAttachments.forEach(att => {
            if (!finalAttachments.find(f => f.url === att.url)) finalAttachments.push(att);
        });

        if (finalAttachments.length > 0) {
            messageData.media_url = finalAttachments[0].url;
            messageData.media_type = finalAttachments[0].type;
            messageData.attachments = finalAttachments;
        }

        // Basic validation
        if (!messageData.ticket_id || !messageData.message_id || !messageData.sender_number) {
            return response.status(400).send({ error: 'Missing required fields: ticket_id, message_id, sender_number' });
        }

        const result = await createSupportTicketMessageFromDB(messageData);

        // Broadcast ticket message creation
        supportWebSocket.broadcastMessageUpdate(result.ticket_id, {
            action: MESSAGE_ACTIONS.CREATED,
            message: result
        });

        response.status(200).send({ message: 'Support ticket message created successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while creating support ticket message' });
    }
};

export const updateSupportTicketStatus = async (request, response) => {
    try {
        const {
            ticket_id,
            parent_message_id,
            status: rawStatus,
            source = 'Whatsapp',
            changed_by,
            message: customMessage,
            sender_phone,
            comments
        } = request.body;

        if ((!ticket_id && !parent_message_id) || !rawStatus || !changed_by) {
            return response.status(400).send({ error: 'Missing required fields: ticket_id or parent_message_id, status, changed_by' });
        }
        const rawStatusNormalized = rawStatus.toString().trim().toLowerCase().replace(/^\*/, '');
        const KEYWORD_STATUS_MAP = {
            accept: 'closed',
            reject: 'reopen'
        };
        const STATUS_DISPLAY_LABELS = {
            developer_closed: 'Assignee Closed'
        };
        const isAcceptRejectKeyword = Object.prototype.hasOwnProperty.call(KEYWORD_STATUS_MAP, rawStatusNormalized);
        const status = KEYWORD_STATUS_MAP[rawStatusNormalized] || rawStatusNormalized;
        const ALLOWED_STATUSES = ['open', 'reopen', 'acknowledged', 'inprogress', 'resolved', 'closed', 'developer_closed'];
        const PRIVILEGED_STATUS_PHONES = (process.env.SUPPORT_STATUS_OVERRIDE_PHONES || '')
            .split(',').map(p => p.replace(/\D/g, '')).filter(Boolean);
        const normalizedSenderPhone = (sender_phone || '').replace(/\D/g, '');
        const isPrivilegedStatusChanger = !!normalizedSenderPhone &&
            PRIVILEGED_STATUS_PHONES.some(p => p.includes(normalizedSenderPhone) || normalizedSenderPhone.includes(p));
        if (isPrivilegedStatusChanger) {
            logger.info(`Privileged status change: sender ${sender_phone} bypassing owner/raiser barrier (status '${status}')`);
        }

        if (!ALLOWED_STATUSES.includes(status)) {
            return response.status(400).send({ error: `Invalid status. Allowed values: ${ALLOWED_STATUSES.join(', ')}` });
        }

        const ticket = await resolveTicketParentInfo(ticket_id || parent_message_id);
        if (!ticket) {
            return response.status(404).send({ error: 'Ticket not found' });
        }

        // An open field support request freezes the status until it is closed.
        // Driven by the field_support column, not a tag — the two are separate.
        const isFieldSupportLocked = ticket.field_support === true;
        if (isFieldSupportLocked) {
            const lockMessage = `This ticket has an open field support request and its status is locked. The status cannot be changed until the field support request is closed.`;
            logger.warn(`Status change blocked: ticket ${ticket.id} has an open field support request (attempted by ${changed_by}, source ${source})`);

            if (source !== 'Nextvue') {
                setImmediate(() => sendPeriskopeNotification({
                    chat_id: ticket.rootTicketChatId || ticket.chat_id,
                    reply_to: ticket.rootTicketMessageId || ticket.message_id,
                    message: `⚠️ ${lockMessage}\n\n[Ticket ID: #${ticket.id}]`,
                    ticket_id: ticket.id,
                    parent_message_id: ticket.rootTicketMessageId || ticket.message_id,
                    chat_name: ticket.chat_name,
                    sender_name: 'System',
                    is_personal: false,
                    broadcast: true
                }));
            }

            return response.status(423).send({ error: lockMessage });
        }

        // 2. Business Logic: Status transition enforcement
        const currentStatus = (ticket.status || '').toLowerCase();
        const { estimation_date } = request.body;

        // Can't acknowledge if already inprogress or (any kind of) closed
        if (status === 'acknowledged' && (currentStatus === 'inprogress' || currentStatus === 'closed' || currentStatus === 'developer_closed')) {
            return response.status(400).send({
                error: `Cannot acknowledge ticket. Current status is already '${currentStatus}'.`
            });
        }

        if (['inprogress', 'resolved', 'closed', 'developer_closed'].includes(status) && currentStatus === 'open') {
            return response.status(400).send({
                error: `Cannot move to '${status}' without acknowledging first.`
            });
        }

        if (['inprogress', 'resolved', 'closed', 'developer_closed'].includes(status) && !ticket.estimation_date) {
            return response.status(400).send({
                error: `Cannot move to '${status}' without an estimation date. Please update the estimation date first.`
            });
        }

        // A Bug cannot be developer-closed without recording what broke and what
        // was done about it. Dashboard-only: Periskope keeps working so support
        // staff are never blocked mid-conversation on WhatsApp.
        //
        // category comes from getTicketRootCause, not `ticket` —
        // resolveTicketParentInfo does not select it.
        if (status === 'developer_closed' && source === 'Nextvue') {
            const rca = await getTicketRootCauseFromDB(ticket.id);

            if (RCA_REQUIRED_CATEGORIES.includes(rca.category)) {
                const missing = [];
                if (!rca.root_cause) missing.push('root cause');
                if (!rca.resolution_applied) missing.push('resolution applied');

                if (missing.length > 0) {
                    logger.warn(`Assignee Closed blocked: ticket ${ticket.id} (${rca.category}) missing ${missing.join(' and ')} (attempted by ${changed_by})`);
                    return response.status(400).send({
                        error: `Cannot move to 'developer_closed' without ${missing.join(' and ')}. `
                            + `A ${rca.category} ticket must record its root cause and the resolution applied first.`,
                        missing_fields: missing.map(f => f === 'root cause' ? 'root_cause' : 'resolution_applied')
                    });
                }
            }
        }

        // Accept/reject are only valid once the developer has closed the ticket.
        // Any other current status (open, acknowledged, inprogress, etc.) is
        // rejected — and if the attempt came from WhatsApp, we reply in the thread
        // explaining the flow.
        if (isAcceptRejectKeyword && currentStatus !== 'developer_closed') {
            const actionWord = rawStatusNormalized === 'reject' ? 'reject' : 'accept';
            const blockMessage =
                `You cannot ${actionWord} this ticket yet.\n\n` +
                `A ticket can only be accepted or rejected after the developer has closed it (Assignee Closed). ` +
                `Its current status is '${currentStatus}'.`;
            logger.warn(`Accept/reject blocked: ticket ${ticket.id} is '${currentStatus}', not developer_closed (attempted by ${changed_by}, source ${source})`);

            if (source !== 'Nextvue') {
                setImmediate(() => sendPeriskopeNotification({
                    chat_id: ticket.rootTicketChatId || ticket.chat_id,
                    reply_to: ticket.rootTicketMessageId || ticket.message_id,
                    message: `⚠️ ${blockMessage}\n\n[Ticket ID: #${ticket.id}]`,
                    ticket_id: ticket.id,
                    parent_message_id: ticket.rootTicketMessageId || ticket.message_id,
                    chat_name: ticket.chat_name,
                    sender_name: 'System',
                    is_personal: false,
                    broadcast: true
                }));
            }

            return response.status(400).send({ error: blockMessage });
        }

        if (isAcceptRejectKeyword) {
            const normalizedSender = (sender_phone || '').replace(/\D/g, '');
            const raiserChatIds = await getRaiserChatIds(ticket.raised_by);

            const matchesPhone = (chatId) => {
                const normalized = (chatId || '').replace(/\D/g, '');
                return normalized && normalizedSender &&
                    (normalized.includes(normalizedSender) || normalizedSender.includes(normalized));
            };

            const isRaiser = raiserChatIds.some(matchesPhone);

            if (!isRaiser && !isPrivilegedStatusChanger) {
                logger.warn(`Accept/reject denied: sender ${sender_phone} did not raise ticket ${ticket.id} (raised_by: ${ticket.raised_by})`);

                const actionWord = rawStatusNormalized === 'reject' ? 'reject' : 'accept';
                const denyMessage =
                    `⚠️ You cannot ${actionWord} this ticket.\n\n` +
                    `Only the person who originally raised the ticket can accept or reject it.\n\n` +
                    `[Ticket ID: #${ticket.id}]`;
                setImmediate(() => sendPeriskopeNotification({
                    chat_id: ticket.rootTicketChatId || ticket.chat_id,
                    reply_to: ticket.rootTicketMessageId || ticket.message_id,
                    message: denyMessage,
                    ticket_id: ticket.id,
                    parent_message_id: ticket.rootTicketMessageId || ticket.message_id,
                    chat_name: ticket.chat_name,
                    sender_name: 'System',
                    is_personal: false,
                    broadcast: true
                }));

                return response.status(403).send({
                    error: 'Only the person who raised this ticket can accept or reject it.'
                });
            }
        }

        if (status === 'acknowledged' && source === 'Nextvue' && !estimation_date && !ticket.estimation_date) {
            return response.status(400).send({
                error: 'Estimation date is required when acknowledging from the portal.'
            });
        }

        let parsedEstimationDate = null;
        if (estimation_date) {
            parsedEstimationDate = parseFlexibleDate(estimation_date);
            if (!parsedEstimationDate) {
                return response.status(400).send({
                    error: 'Invalid estimation date. Please provide a valid future date (e.g., DD-MM-YYYY, YYYY-MM-DD).'
                });
            }
        }

        // Product-owner authorization applies to normal status changes only.
        // Accept/reject (*accept / *reject) is intentionally exempt — it is gated
        // by the reporter/privileged check above, since the person who raised the
        // ticket need not be a product owner to confirm or reopen it.
        if (sender_phone && !isPrivilegedStatusChanger && !isAcceptRejectKeyword) {
            try {
                const deviceType = ticket.device_type;
                if (deviceType) {
                    const productTypes = await getProductTypesWithOwnersFromDB({ product_type: deviceType });
                    // Exact match only — the lookup is an ILIKE partial, so "FeederHW"
                    // also returns "OldFeederHW"; taking [0] would check the wrong
                    // product's owners when deciding who may change this status.
                    const matchedType = (productTypes || []).find(
                        p => p.product_type && p.product_type.toLowerCase() === deviceType.toLowerCase()
                    ) || (productTypes || [])[0];
                    if (matchedType) {
                        const owners = matchedType.owners || [];
                        const ownerChatIds = owners.map(o => o.user?.chat_id).filter(id => id);

                        const normalizedSender = sender_phone.replace(/\D/g, '');
                        const isOwner = ownerChatIds.some(chatId => {
                            const normalizedOwner = chatId.replace(/\D/g, '');
                            return normalizedOwner.includes(normalizedSender) || normalizedSender.includes(normalizedOwner);
                        });

                        if (!isOwner) {
                            logger.warn(`Permission denied: sender_phone ${sender_phone} is not an owner for product type ${deviceType}`);
                            return response.status(403).send({ error: 'You are not authorized to change the status for this product type.' });
                        }
                    }
                }
            } catch (err) {
                logger.error('Error during sender_phone validation:', err.message);
                return response.status(500).send({ error: 'Auth validation failed' });
            }
        }

        const result = await updateSupportTicketStatusFromDB({ ticket_id, parent_message_id, status, source, changed_by, comments, estimation_date: parsedEstimationDate });

        // Broadcast status update if it changed
        if (result.statusChanged) {
            supportWebSocket.broadcastTicketUpdate(result.id, {
                action: TICKET_ACTIONS.STATUS_UPDATED,
                oldStatus: result.oldStatus,
                newStatus: status,
                changed_by
            });
        }

        response.status(200).send({ message: 'Support ticket status updated successfully', data: result });

        // Sync status to Jira asynchronously (non-blocking)
        logger.info(`[Jira] Status sync check — statusChanged: ${result.statusChanged}, jira_issue_key: ${result.jira_issue_key}, status: ${status}`);
        if (result.statusChanged && result.jira_issue_key) {
            setImmediate(() => updateJiraStatus(result.jira_issue_key, status));
        }
        if (parsedEstimationDate && result.jira_issue_key) {
            setImmediate(() => updateJiraEstimationDate(result.jira_issue_key, parsedEstimationDate));
        }
        // When the ticket moves to inprogress, use the support_status_history.changed_at as Jira Start Date.
        if (result.statusChanged && status === 'inprogress' && result.jira_issue_key) {
            const startDate = result.statusChangedAt || new Date();
            setImmediate(() => updateJiraStartDate(result.jira_issue_key, startDate));
        }

        // Notify Periskope when an estimation date was filled in on an already-
        // acknowledged ticket (no status change, just the missing date). Same
        // chat thread as the ticket. Non-blocking.
        if (NOTIFY.ESTIMATION_DATE_SET && source === 'Nextvue' && result.estimationDateApplied && !result.statusChanged) {
            setImmediate(async () => {
                try {
                    const formattedDate = formatEstimationDate(parsedEstimationDate);
                    const estMessage =
                        `Estimation date set to ${formattedDate} by ${changed_by}` +
                        `\n\n[Ticket ID: #${result.id || ticket_id}]`;
                    const headers = {
                        'Content-Type': 'application/json',
                        'Authorization': 'Bearer ' + process.env.PERISKCOPE_API_KEY,
                        'x-phone': PERISKOPE_NUMBER,
                    };
                    const periskopeResponse = await fetch('https://api.periskope.app/v1/message/send', {
                        method: 'post',
                        body: JSON.stringify({
                            chat_id: result.chat_id,
                            message: estMessage,
                            reply_to: result.message_id,
                        }),
                        headers,
                    });

                    if (periskopeResponse.ok) {
                        const periskopeData = await periskopeResponse.json();
                        const periskopeMessageId = periskopeData?.id || periskopeData?.message_id || periskopeData?.unique_id
                            || periskopeData?.data?.id || periskopeData?.data?.message_id || periskopeData?.data?.unique_id;
                        if (periskopeMessageId) {
                            try {
                                const ticketMessageResponse = await createSupportTicketMessageFromDB({
                                    ticket_id: result.id || ticket_id,
                                    sender_number: PERISKOPE_NUMBER,
                                    sender_name: changed_by,
                                    message_id: periskopeMessageId,
                                    parent_message_id: result.message_id,
                                    chat_id: result.chat_id,
                                    chat_name: result.chat_name || 'Device Dashboard System',
                                    message: estMessage,
                                    is_personal: false,
                                });
                                supportWebSocket.broadcastMessageUpdate(ticketMessageResponse.ticket_id, {
                                    action: MESSAGE_ACTIONS.CREATED,
                                    message: ticketMessageResponse,
                                });
                                logger.info(`Saved estimation-date notification ${periskopeMessageId} for ticket ${result.id || ticket_id}`);
                            } catch (saveError) {
                                logger.error(`Failed to save estimation-date notification: ${saveError.message}`);
                            }
                        }
                    } else {
                        const errorText = await periskopeResponse.text();
                        logger.error(`Periskope estimation-date notification error: ${errorText}`);
                    }
                } catch (err) {
                    logger.error(`Error sending Periskope estimation-date notification: ${err.message}`);
                }
            });
        }

        // Send Periskope notification asynchronously (non-blocking)
        setImmediate(async () => {
            // Notify Periskope when the status changed and either the change came
            // from the portal (Nextvue, off via NOTIFY.STATUS_CHANGED) or it is an
            // accept/reject reply (which arrives with source 'whatsapp' but should
            // still confirm back). Assignee Closed is never sent here: its status,
            // comment and verify request go out as one message below.
            if (((NOTIFY.STATUS_CHANGED && source === 'Nextvue' && status !== 'developer_closed') || isAcceptRejectKeyword) && result.statusChanged) {
                try {
                    const statusLabel = STATUS_DISPLAY_LABELS[status] || status;
                    let message = `Status: ${statusLabel} by ${changed_by}`;
                    // An estimation date supplied alongside the status change has
                    // its own notification suppressed (that one only fires when
                    // nothing else changed), so surface it here or the chat never
                    // learns the date.
                    if (result.estimationDateApplied && parsedEstimationDate) {
                        message += `\n\nEstimation Date: ${formatEstimationDate(parsedEstimationDate)}`;
                    }
                    if (comments) {
                        message += `\n\nComments:\n${comments}`;
                    }
                    message += `\n\n[Ticket ID: #${result.id || ticket_id}]`;
                    const headers = {
                        'Content-Type': 'application/json',
                        'Authorization': 'Bearer ' + process.env.PERISKCOPE_API_KEY,
                        'x-phone': PERISKOPE_NUMBER
                    };

                    // Note: result contains the updated ticket details
                    const periskopeResponse = await fetch('https://api.periskope.app/v1/message/send', {
                        method: 'post',
                        body: JSON.stringify({
                            chat_id: result.chat_id,
                            message: message,
                            reply_to: result.message_id
                        }),
                        headers: headers
                    });

                    if (periskopeResponse.ok) {
                        const periskopeData = await periskopeResponse.json();
                        const periskopeMessageId = periskopeData?.id || periskopeData?.message_id || periskopeData?.unique_id || periskopeData?.data?.id || periskopeData?.data?.message_id || periskopeData?.data?.unique_id;

                        if (periskopeMessageId) {
                            try {
                                var ticketMessageResponse = await createSupportTicketMessageFromDB({
                                    ticket_id: result.id || ticket_id,
                                    sender_number: PERISKOPE_NUMBER,
                                    sender_name: changed_by,
                                    message_id: periskopeMessageId,
                                    parent_message_id: result.message_id, // Main ticket message ID
                                    chat_id: result.chat_id,
                                    chat_name: result.chat_name || 'Device Dashboard System',
                                    message: message,
                                    is_personal: false
                                });
                                // Broadcast ticket message creation
                                supportWebSocket.broadcastMessageUpdate(ticketMessageResponse.ticket_id, {
                                    action: MESSAGE_ACTIONS.CREATED,
                                    message: ticketMessageResponse
                                });
                                logger.info(`Saved status update notification ${periskopeMessageId} for ticket ${result.id || ticket_id}`);
                            } catch (saveError) {
                                logger.error(`Failed to save status update notification handle: ${saveError.message}`);
                            }
                        }
                    } else {
                        const errorText = await periskopeResponse.text();
                        logger.error(`Periskope notification error: ${errorText}`);
                    }
                    logger.info(`Periskope notification sent for ticket ${result.id}`);
                } catch (periskopeError) {
                    logger.error('Error sending Periskope notification:', periskopeError);
                    // We don't fail the request if notification fails, just log it
                }
            }
            if (status === 'developer_closed' && result.statusChanged) {
                try {
                    const reporterChatIds = await getRaiserChatIds(ticket.raised_by);
                    const reporterChatId = reporterChatIds[0] || null;
                    const mention = reporterChatId ? `@${reporterChatId.replace(/@.*/, '')}, ` : '';

                    // One message carries the status, the assignee's comment and
                    // the verify request (they used to be two separate messages).
                    // The RCA is what the reporter is being asked to verify, so it
                    // belongs here too. Every block is optional and appears only
                    // when set.
                    const trimmedComments = typeof comments === 'string' ? comments.trim() : '';
                    const rcaLines = [
                        result.root_cause ? `*Root Cause:* ${result.root_cause}` : '',
                        result.resolution_applied ? `*Resolution:* ${result.resolution_applied}` : '',
                        result.rca_comment ? `*Note:* ${result.rca_comment}` : ''
                    ].filter(Boolean).join('\n');

                    const verifyMessage = [
                        `*Status:* Assignee Closed by ${changed_by}`,
                        rcaLines,
                        (result.estimationDateApplied && parsedEstimationDate)
                            ? `*Estimation Date:* ${formatEstimationDate(parsedEstimationDate)}`
                            : '',
                        trimmedComments ? `*Comments:* ${trimmedComments}` : '',
                        `${mention}${changed_by} has marked this ticket as Assignee Closed. ` +
                            `Please verify the status and reply *accept to confirm or *reject to reopen the ticket.`,
                        `[Ticket ID: #${result.id || ticket_id}]`
                    ].filter(Boolean).join('\n\n');

                    await sendPeriskopeNotification({
                        chat_id: result.chat_id,
                        reply_to: result.message_id,
                        message: verifyMessage,
                        ticket_id: result.id || ticket_id,
                        parent_message_id: result.message_id,
                        chat_name: result.chat_name,
                        sender_name: 'System',
                        is_personal: false,
                        mentioned_ids: reporterChatId ? [reporterChatId] : undefined,
                        broadcast: true
                    });
                    logger.info(`Sent developer_closed verify request (reporter mention: ${reporterChatId || 'none'}) for ticket ${result.id || ticket_id}`);
                } catch (mentionErr) {
                    logger.error(`Error sending developer_closed reporter mention: ${mentionErr.message}`);
                }
            }

            // Send personal estimation-date request when acknowledged from Periskope/WhatsApp without estimation_date (off via NOTIFY)
            if (NOTIFY.ESTIMATION_REQUEST_DM && status === 'acknowledged' && source !== 'Nextvue' && !parsedEstimationDate && !ticket.estimation_date && result.statusChanged) {
                try {
                    const resolvedTicketId = result.id || ticket_id;
                    const acknowledger = await resolveAcknowledgerRecipient({ changed_by, sender_phone });

                    if (acknowledger && acknowledger.chat_id) {
                        // Expire any previous pending estimation requests
                        await expirePendingEstimationRequests(resolvedTicketId);

                        const changedByDisplayName = await resolveSupportDisplayName(changed_by);
                        const estimationMessage = `Ticket #${resolvedTicketId} has been acknowledged by ${changedByDisplayName}.\n\nPlease reply with the estimation date for resolution.\n(e.g., 25-05-2026 or 25/05/2026 or 2026-05-25)`;

                        const notifResult = await sendPeriskopeNotification({
                            chat_id: acknowledger.chat_id,
                            message: estimationMessage,
                            ticket_id: resolvedTicketId,
                            is_personal: true,
                            parent_message_id: result.message_id,
                            sender_name: 'System',
                            chat_name: acknowledger.user_name
                        });

                        if (notifResult.success && notifResult.messageId) {
                            await createEstimationRequest(resolvedTicketId, notifResult.messageId, acknowledger.chat_id);
                            logger.info(`Estimation date request sent to ${acknowledger.user_name} for ticket ${resolvedTicketId}`);
                        }
                    } else {
                        logger.warn(`No target found to send estimation request for ticket ${resolvedTicketId}`);
                    }
                } catch (estimationError) {
                    logger.error('Error sending estimation date request:', estimationError.message);
                }
            }
        });
    } catch (error) {
        logger.error(error.message);
        if (error.message.includes('not found')) {
            return response.status(404).send({ error: error.message });
        }
        response.status(500).send({ error: 'Internal server error while updating support ticket status' });
    }
};

export const getSupportTicketMessages = async (request, response) => {
    try {
        const filters = {
            ticket_id: request.query.ticket_id,
            parent_ticket_message_id: request.query.parent_ticket_message_id
        };

        if (!filters.ticket_id && !filters.parent_ticket_message_id) {
            return response.status(400).send({ error: 'Either ticket_id or parent_ticket_message_id is required' });
        }

        const result = await getSupportTicketMessagesFromDB(filters);
        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while fetching support ticket messages' });
    }
};

// GET /api/support/getTicketTimeline
// Full audit timeline for one ticket: status changes plus estimation date,
// product type, category, tags, priority and assignee changes.
//   ticket_id | parent_message_id  — one is required
//   action            — optional SUPPORT_TICKET_ACTION_TYPE filter
//   include_siblings  — widen to every ticket sharing the message_id
//   with_durations    — append per-status dwell times
export const getTicketTimeline = async (request, response) => {
    try {
        const filters = {
            ticket_id: request.query.ticket_id,
            parent_message_id: request.query.parent_message_id,
            action: request.query.action,
            includeSiblings: request.query.include_siblings === 'true',
            limit: request.query.limit
        };

        if (!filters.ticket_id && !filters.parent_message_id) {
            return response.status(400).send({ error: 'Either ticket_id or parent_message_id is required' });
        }

        if (filters.action && !Object.values(SUPPORT_TICKET_ACTION_TYPE).includes(filters.action)) {
            return response.status(400).send({
                error: `Invalid action. Allowed: ${Object.values(SUPPORT_TICKET_ACTION_TYPE).join(', ')}`
            });
        }

        const result = await getTicketTimelineFromDB(filters);

        if (request.query.with_durations === 'true') {
            result.status_durations = await getTicketStatusDurationsFromDB(result.ticket_id);
        }

        // The caller's identity, resolved by authenticateUser from the
        // `displaydeviceid` header — same source as the user_nextvue_id filter in
        // getSupportTickets. Undefined for callers without the header (the
        // middleware passes those through rather than rejecting them), so the
        // fields are simply absent instead of null.
        if (request.user?.userId) {
            result.requested_by = {
                user_nextvue_id: request.user.userId,
                user_name: request.user.userName,
                role: request.user.role
            };
        }

        response.status(200).send(result);
    } catch (error) {
        logger.error(error.message);
        // Unknown ticket is a client error, not a server fault.
        if (/not found/i.test(error.message)) {
            return response.status(404).send({ error: error.message });
        }
        response.status(500).send({ error: 'Internal server error while fetching ticket timeline' });
    }
};

// PUT /api/support/updateTicketRootCause
// Body: { ticket_id, root_cause?, resolution_applied?, changed_by? }
//
// Creates or updates both fields — the ticket carries only the latest values
// and each revision lands in the timeline. Fields are independent: omit one to
// leave it untouched, or send null/'' to clear it.
export const updateTicketRootCause = async (request, response) => {
    try {
        const { ticket_id, root_cause_id, resolution_id, comment, changed_by } = request.body;

        if (!ticket_id) {
            return response.status(400).send({ error: 'ticket_id is required' });
        }

        // `comment` counts on its own, so a note can be saved or edited without
        // re-sending the selections.
        if (root_cause_id === undefined && resolution_id === undefined && comment === undefined) {
            return response.status(400).send({
                error: 'At least one of root_cause_id, resolution_id or comment is required'
            });
        }

        const changedBy = changed_by || request.user?.userName || 'System';

        const updated = await upsertTicketRootCauseFromDB(
            ticket_id,
            { rootCauseId: root_cause_id, resolutionId: resolution_id, comment },
            changedBy,
            request.user?.userId || null,
            'Nextvue'
        );

        response.status(200).send({
            message: 'Ticket root cause updated successfully',
            ticket_id: updated.id,
            category: updated.category,
            product_type: updated.device_type,
            root_cause_id: updated.root_cause_id,
            root_cause: updated.root_cause,
            resolution_id: updated.resolution_id,
            resolution_applied: updated.resolution_applied,
            comment: updated.rca_comment
        });

        // Keep the dashboard in step with the change, the way the other
        // ticket-field updates do.
        supportWebSocket.broadcastTicketUpdate(updated.id, {
            action: TICKET_ACTIONS.ROOT_CAUSE_UPDATED,
            root_cause: updated.root_cause,
            resolution_applied: updated.resolution_applied,
            comment: updated.rca_comment,
            changed_by: changedBy
        });
    } catch (error) {
        logger.error(error.message);
        // A missing ticket is a 404; a master-list rejection (unknown id,
        // inactive entry, wrong product type) is the caller's mistake, not a
        // server fault, so it must not surface as a 500.
        if (/ticket with id .* not found/i.test(error.message)) {
            return response.status(404).send({ error: error.message });
        }
        if (/not found in the master list|is inactive|belongs to product type/i.test(error.message)) {
            return response.status(400).send({ error: error.message });
        }
        response.status(500).send({ error: 'Internal server error while updating ticket root cause' });
    }
};

// Field support is toggled from three places: /setTicketFieldSupport (with a
// comment), /updateTicketTags and /updateSupportTicket (both generic tag
// writes, no comment). This keeps the timeline consistent across all of them.
//
// Fire-and-forget: the tag change has already been committed by the time this
// runs, so a logging failure must not fail the request or mask the update.
const logFieldSupportTimeline = (ticketId, enabled, changedBy) => {
    setImmediate(async () => {
        try {
            await logTicketTimeline({
                ticketIds: ticketId,
                action: enabled
                    ? SUPPORT_TICKET_ACTION_TYPE.FIELD_SUPPORT_REQUESTED
                    : SUPPORT_TICKET_ACTION_TYPE.FIELD_SUPPORT_CLOSED,
                changedFrom: null,
                changedTo: null,
                changedBy: changedBy || 'System',
                source: 'API'
            });
        } catch (e) {
            logger.error(`Error logging field support timeline for ticket ${ticketId}: ${e.message}`);
        }
    });
};

// PUT /api/support/setTicketFieldSupport
// Body: { ticket_id, enable, comment?, changed_by? }
//
// One endpoint for both directions: enable=true requests field support,
// enable=false revokes it. Requesting adds the FIELD SUPPORT tag, which locks
// the ticket's status and pauses SLA accrual (the ticket then reports
// "SLA HELD" in sla_tags); revoking removes it and the clock resumes.
//
// `comment` is optional - what the field team needs to do on request, or why
// the request is being closed on revoke. It is recorded on the timeline rather
// than the ticket, because it describes the event and not the current state.
export const setTicketFieldSupport = async (request, response) => {
    try {
        const { ticket_id, enable, comment, changed_by } = request.body;

        if (!ticket_id) {
            return response.status(400).send({ error: 'ticket_id is required' });
        }
        if (typeof enable !== 'boolean') {
            return response.status(400).send({
                error: 'enable is required and must be a boolean (true to request field support, false to revoke)'
            });
        }

        const changedBy = changed_by || request.user?.userName || 'System';

        // Only a product owner of the ticket's product type may request or
        // revoke field support — it locks the ticket's status and pauses the
        // SLA, so it is not something any viewer should be able to trigger.
        //
        // The caller is identified by user_nextvue_id, which authenticateUser
        // resolves from the displaydeviceid header. Without that header there is
        // no identity to check, so the request is refused rather than allowed
        // through unattributed.
        const requesterId = request.user?.userId;
        if (!requesterId) {
            return response.status(401).send({
                error: 'Could not identify the requesting user. Send the displaydeviceid and appversion headers.'
            });
        }

        const ticketRow = await getTicketRootCauseFromDB(ticket_id);
        const productType = ticketRow.device_type;
        const owner = productType
            ? await getOwnerByUserIdAndCategory(requesterId, productType)
            : null;

        if (!owner) {
            return response.status(403).send({
                error: `You are not authorized to change field support on this ticket. Only a product owner of '${productType || 'this product type'}' can request or revoke it.`,
                data: { ticket_id, product_type: productType, changed_by: changedBy }
            });
        }

        const updated = await setTicketFieldSupportFromDB(
            ticket_id,
            { enable, comment },
            changedBy,
            requesterId,
            'Nextvue'
        );

        response.status(200).send({
            message: enable
                ? 'Field support requested successfully'
                : 'Field support closed successfully',
            ticket_id: updated.id,
            field_support: enable,
            field_support_at: updated.field_support_at,
            comment: updated.comment
        });

        supportWebSocket.broadcastTicketUpdate(updated.id, {
            action: TICKET_ACTIONS.FIELD_SUPPORT_UPDATED,
            field_support: enable,
            field_support_at: updated.field_support_at,
            comment: updated.comment,
            changed_by: changedBy
        });

        // Field support request/close always posts to WhatsApp, so the thread
        // knows the status is locked and the SLA is on hold (or resumed).
        setImmediate(async () => {
            try {
                const header = enable
                    ? `Field support has been requested.\n\nThis ticket's status is now locked and its SLA is on hold until the request is closed.`
                    : `Field support closed.\n\nThis ticket's status is unlocked and its SLA has resumed.`;
                const note = updated.comment
                    ? `\n\n${enable ? 'Request' : 'Note'}: ${updated.comment}`
                    : '';
                const footer = `\n\n[Ticket ID: #${updated.id}]\n[${enable ? 'Requested' : 'Closed'} by: ${changedBy}]`;

                await sendPeriskopeNotification({
                    chat_id: updated.chat_id,
                    message: header + note + footer,
                    ticket_id: updated.id,
                    reply_to: updated.message_id,
                    sender_name: changedBy,
                    broadcast: true
                });
            } catch (e) {
                logger.error(`Error sending field support notification: ${e.message}`);
            }
        });
    } catch (error) {
        logger.error(error.message);
        if (/not found/i.test(error.message)) {
            return response.status(404).send({ error: error.message });
        }
        // Already requested / not currently requested - the caller's state is
        // stale, not a server fault.
        if (/already requested|not currently requested/i.test(error.message)) {
            return response.status(409).send({ error: error.message });
        }
        response.status(500).send({ error: 'Internal server error while updating field support' });
    }
};

export const sendSupportTicketReply = async (request, response) => {
    try {
        let { parent_id, message, chat_id, media_url, media_type, media_urls, attachments, sender_name, parent_message_id, source } = request.body;

        // Normalize parent_id
        if (!parent_id && parent_message_id) {
            parent_id = parent_message_id;
        }

        // For replies, we only expect a single media_url/media_type or the first item in attachments
        let singleMedia = null;
        if (media_url) {
            singleMedia = { url: media_url, type: media_type || 'image' };
        } else if (attachments && attachments.length > 0) {
            const firstAttachment = attachments[0];
            singleMedia = {
                url: typeof firstAttachment === 'string' ? firstAttachment : (firstAttachment.url || firstAttachment.file_url),
                type: (typeof firstAttachment === 'object' && (firstAttachment.type || firstAttachment.file_type)) ? (firstAttachment.type || firstAttachment.file_type) : 'image'
            };
        }

        if (!parent_id || !message || !chat_id) {
            return response.status(400).send({ error: 'Missing required fields: parent_id, message, chat_id' });
        }

        // 1. Resolve parent info first (needed for Periskope)
        const parentInfo = await resolveTicketParentInfo(parent_id);
        if (!parentInfo) {
            return response.status(404).send({ error: `Ticket or Message with ID ${parent_id} not found` });
        }

        // 2. Resolve user identifiers (name lookup)
        const identifiers = await resolveSupportIdentifiers(parentInfo.farm_id, sender_name || chat_id);
        const resolvedSenderName = identifiers.userName || sender_name || chat_id || 'Admin';

        // 3. Normalize all media
        const normalizationHelper = (input, providedType) => {
            if (!input) return [];
            const result = [];
            const items = Array.isArray(input) ? input : (typeof input === 'string' ? input.split(',') : [input]);
            items.forEach(item => {
                let url = typeof item === 'string' ? item.trim() : (item.url || item.file_url || item.media_url);
                if (!url) return;
                let type = providedType || (typeof item === 'object' ? (item.type || item.file_type || item.media_type) : null);
                if (!type) {
                    const lowerUrl = url.toLowerCase().split('?')[0];
                    if (lowerUrl.match(/\.(mp4|mov|avi|wmv|m4v|webm)$/)) type = 'video';
                    else if (lowerUrl.match(/\.(jpg|jpeg|png|gif|webp|bmp)$/)) type = 'image';
                    else type = 'file';
                }
                if (!result.find(r => r.url === url)) result.push({ url, type });
            });
            return result;
        };

        // Upload any files sent as multipart form-data
        const uploadedMedia = [];
        if (request.files && request.files.length > 0) {
            for (const file of request.files) {
                const ext = path.extname(file.originalname) || '.jpg';
                const fileName = `support/reply_${Date.now()}_${Math.random().toString(36).substring(2, 11)}${ext}`;
                const fileUrl = await uploadBufferToMinio(fileName, file.buffer, file.mimetype);
                if (fileUrl) {
                    const type = file.mimetype.startsWith('video/') ? 'video' : 'image';
                    uploadedMedia.push({ url: fileUrl, type });
                }
            }
        }

        const allMedia = [
            ...normalizationHelper(media_url, media_type),
            ...normalizationHelper(media_urls),
            ...normalizationHelper(attachments),
            ...uploadedMedia
        ].filter((v, i, a) => a.findIndex(t => t.url === v.url) === i);

        // 4. Send to Periskope sequentially
        let firstPeriskopeMessageId = null;
        const displayUserName = resolvedSenderName;
        const isWhatsApp = source && source.toLowerCase() === 'whatsapp';
        const isTicketOpen = (parentInfo.status || '').toLowerCase() === 'open';
        const label = (isWhatsApp && isTicketOpen) ? 'Acknowledged by' : 'by';
        const periskopeUrl = 'https://api.periskope.app/v1/message/send';
        const headers = {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + process.env.PERISKCOPE_API_KEY,
            'x-phone': PERISKOPE_NUMBER
        };

        const sendSingleReply = async (msgText, mediaItem, parentMsgId) => {
            const body = {
                chat_id: parentInfo.rootTicketChatId,
                message: msgText,
                reply_to: parentMsgId || parentInfo.message_id
            };
            if (mediaItem) {
                body.media = {
                    type: mediaItem.type,
                    url: mediaItem.url,
                    filedata: "",
                    filename: mediaItem.url.split('/').pop().split('?')[0] || 'attachment'
                };
            }

            const periskopeResponse = await fetch(periskopeUrl, { method: 'POST', headers, body: JSON.stringify(body) });
            if (periskopeResponse.ok) {
                const data = await periskopeResponse.json();
                return data?.id || data?.message_id || data?.unique_id || data?.data?.id || data?.data?.message_id || data?.data?.unique_id;
            } else {
                const errorText = await periskopeResponse.text();
                logger.error(`Periskope Reply Error: ${periskopeResponse.status}: ${errorText}`);
                return null;
            }
        };

        const mainText = `${message}\n\n[Ticket ID: #${parentInfo.id}]\n${label} ${displayUserName}`;

        if (allMedia.length === 0) {
            firstPeriskopeMessageId = await sendSingleReply(mainText, null, null);
        } else {
            // First media with text
            firstPeriskopeMessageId = await sendSingleReply(mainText, allMedia[0], null);
            // Subsequent media as separate messages
            for (let i = 1; i < allMedia.length; i++) {
                await sendSingleReply("", allMedia[i], firstPeriskopeMessageId || parentInfo.message_id);
            }
        }

        // 5. Save everything to DB (sendSupportTicketReplyFromDB handles individual messages via helper)
        const activeMessageId = firstPeriskopeMessageId || `RPL_${Date.now()}`;
        const result = await sendSupportTicketReplyFromDB({
            ticket_id: parentInfo.id,
            message,
            media_url: allMedia[0]?.url,
            media_type: allMedia[0]?.type,
            attachments: allMedia,
            sender_number: chat_id,
            sender_name: resolvedSenderName,
            message_id: activeMessageId
        });

        // Broadcast reply creation
        supportWebSocket.broadcastMessageUpdate(result.ticket_id, {
            action: MESSAGE_ACTIONS.CREATED,
            message: result
        });

        response.status(200).send({
            message: 'Support ticket reply sent successfully',
            data: result,
            periskope_id: firstPeriskopeMessageId
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while sending support ticket reply' });
    }
};

export const updateSupportTicketAssignees = async (request, response) => {
    try {
        const { ticket_id, assignees, changed_by } = request.body;

        if (!ticket_id) {
            return response.status(400).send({ error: 'Missing required field: ticket_id' });
        }

        // assignees should be an array of objects { user_id, user_name, department }
        // If assignees is null/empty/undefined, it means remove all current assignees.

        const result = await updateSupportTicketAssigneesFromDB(ticket_id, assignees, changed_by);

        // Broadcast assignee update
        supportWebSocket.broadcastTicketUpdate(ticket_id, {
            action: TICKET_ACTIONS.ASSIGNEES_UPDATED,
            assignees: result
        });

        // Send notification to Periskope (asynchronously)
        setImmediate(async () => {
            try {
                const tickets = await getSupportTicketsFromDB({ ticket_id });
                if (tickets && tickets.length > 0) {
                    const ticket = tickets[0];

                    // WhatsApp notice is off (NOTIFY); the Jira sync below still runs.
                    if (NOTIFY.ASSIGNEES_CHANGED) {
                        let messageText = "";
                        if (assignees && assignees.length > 0) {
                            const assigneeNames = assignees.map(a => a.user_name).join(', ');
                            messageText = `Ticket assigned to ${assigneeNames} by ${changed_by || 'System'}`;
                        } else {
                            messageText = `Ticket unassigned by ${changed_by || 'System'}`;
                        }

                        const finalMessage = `${messageText}\n\n[Ticket ID: #${ticket_id}]`;

                        const headers = {
                            'Content-Type': 'application/json',
                            'Authorization': 'Bearer ' + process.env.PERISKCOPE_API_KEY,
                            'x-phone': PERISKOPE_NUMBER
                        };

                        const periskopeResponse = await fetch('https://api.periskope.app/v1/message/send', {
                            method: 'POST',
                            body: JSON.stringify({
                                chat_id: ticket.chat_id,
                                message: finalMessage,
                                reply_to: ticket.message_id,
                                ticket_id: ticket_id
                            }),
                            headers: headers
                        });

                        if (periskopeResponse.ok) {
                            const periskopeData = await periskopeResponse.json();
                            const periskopeMessageId = periskopeData?.id || periskopeData?.message_id || periskopeData?.unique_id || periskopeData?.data?.id || periskopeData?.data?.message_id || periskopeData?.data?.unique_id;

                            if (periskopeMessageId) {
                                try {
                                    var response = await createSupportTicketMessageFromDB({
                                        ticket_id: ticket_id,
                                        sender_number: PERISKOPE_NUMBER,
                                        sender_name: changed_by || 'System',
                                        message_id: periskopeMessageId,
                                        parent_message_id: ticket.message_id,
                                        chat_id: ticket.chat_id,
                                        chat_name: ticket.chat_name,
                                        message: finalMessage,
                                        is_personal: false
                                    });
                                    // Broadcast ticket message creation
                                    supportWebSocket.broadcastMessageUpdate(response.ticket_id, {
                                        action: MESSAGE_ACTIONS.CREATED,
                                        message: response
                                    });
                                    logger.info(`Saved assignment notification ${periskopeMessageId} for ticket ${ticket_id}`);
                                } catch (saveError) {
                                    logger.error(`Failed to save assignment notification: ${saveError.message}`);
                                }
                            }
                        } else {
                            const errorText = await periskopeResponse.text();
                            logger.error(`Periskope assignment notification error: ${errorText}`);
                        }
                        logger.info(`Periskope notification sent for ticket assignment ${ticket_id}`);
                    }

                    // Sync assignees to Jira
                    if (ticket.jira_issue_key && assignees && assignees.length > 0) {
                        for (const assignee of assignees) {
                            if (assignee.user_name) {
                                await assignJiraUser(ticket.jira_issue_key, assignee.user_name);
                            }
                        }
                    }
                }
            } catch (notifyError) {
                logger.error(`Error sending Periskope assignment notification: ${notifyError.message}`);
            }
        });

        response.status(200).send({ message: 'Support ticket assignees updated successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while updating support ticket assignees' });
    }
};

// POST /api/support/reassignTicketByChat
// Payload: { parent_message_id, mention_id, chat_id?, changed_by? }
//   • parent_message_id — WhatsApp message_id of the ticket OR of any reply in its thread.
//   • mention_id        — personal chat_id of the @-mentioned user being reassigned to.
//   • chat_id           — group chat_id where the *ra reply was posted (used as the
//                         Periskope reply target; falls back to the ticket's chat_id).
//   • changed_by        — personal chat_id of the sender who triggered the reassignment.
//                         Resolved to user_name via support.users for the assignee audit
//                         row; falls back to the owner's user_name, then 'System'.
// Flow:
//   1) resolve the ticket via parent_message_id (its own message_id or any thread reply)
//   2) check that mention_id belongs to an owner (primary OR non-primary) of the
//      ticket's device_type / category
//   3) if owner → reassign to that single user, sync Jira, post a confirmation reply
//      to the ticket thread
//   4) if not owner → post a rejection reply to the ticket thread and HTTP 403
export const reassignTicketByChat = async (request, response) => {
    try {
        const { parent_message_id, mention_id, chat_id, changed_by } = request.body || {};

        if (!parent_message_id || !mention_id || !changed_by) {
            return response.status(400).send({ error: 'Missing required fields: parent_message_id, mention_id, changed_by' });
        }

        // 1. Resolve the parent message → ticket
        const parentInfo = await resolveTicketParentInfo(parent_message_id);
        if (!parentInfo || !parentInfo.id) {
            return response.status(404).send({ error: `No ticket found for parent_message_id: ${parent_message_id}` });
        }

        const tickets = await getSupportTicketsFromDB({ ticket_id: parentInfo.id });
        const ticket = tickets && tickets.length > 0 ? tickets[0] : null;
        if (!ticket) {
            return response.status(404).send({ error: `Ticket #${parentInfo.id} not found` });
        }

        const ticketCategory = ticket.device_type || ticket.category;
        if (!ticketCategory) {
            return response.status(400).send({ error: `Ticket #${ticket.id} has no device_type/category to verify ownership` });
        }

        const replyTargetChatId = chat_id || ticket.chat_id;
        const replyToMessageId  = parent_message_id;

        // 2. The user triggering the reassignment must themselves be an owner
        //    (primary OR other) of the ticket's category — only owners can reassign.
        const requester = await getOwnerByChatIdAndCategory(changed_by, ticketCategory);
        if (!requester) {
            const rejectionMessage = `❌ Reassignment rejected.\n\nYou are not registered as an owner (primary or other) for ${ticketCategory} tickets, so you cannot reassign this ticket.\n\n[Ticket ID: #${ticket.id}]`;
            await sendPeriskopeNotification({
                chat_id: replyTargetChatId,
                message: rejectionMessage,
                ticket_id: ticket.id,
                is_personal: false,
                parent_message_id: ticket.message_id,
                sender_name: 'System',
                chat_name: ticket.chat_name,
                reply_to: replyToMessageId,
                broadcast: true,
            }).catch(err => logger.error(`Periskope requester-rejection send failed: ${err.message}`));
            return response.status(403).send({
                status: 'rejected',
                error: 'changed_by is not an owner of this ticket category',
                data: { ticket_id: ticket.id, category: ticketCategory, changed_by }
            });
        }
        const changedByName = requester.user_name || null;

        // 3. Check ownership for the mentioned (target) user
        const owner = await getOwnerByChatIdAndCategory(mention_id, ticketCategory);

        // 3a. Not an owner → reject via Periskope reply
        if (!owner) {
            const rejectionMessage = `❌ Reassignment rejected.\n\nThis user is not registered as an owner (primary or other) for ${ticketCategory} tickets.\n\n[Ticket ID: #${ticket.id}]`;
            await sendPeriskopeNotification({
                chat_id: replyTargetChatId,
                message: rejectionMessage,
                ticket_id: ticket.id,
                is_personal: false,
                parent_message_id: ticket.message_id,
                sender_name: changedByName || 'System',
                chat_name: ticket.chat_name,
                reply_to: replyToMessageId,
                broadcast: true,
            }).catch(err => logger.error(`Periskope rejection send failed: ${err.message}`));
            return response.status(403).send({
                status: 'rejected',
                error: 'mention_id is not an owner of this ticket category',
                data: { ticket_id: ticket.id, category: ticketCategory, mention_id }
            });
        }

        // 3b. Is an owner → reassign in DB
        const newAssignees = [{
            user_id:    owner.user_id,
            user_name:  owner.user_name,
            department: owner.department || null,
        }];
        const updatedAssignees = await updateSupportTicketAssigneesFromDB(
            ticket.id,
            newAssignees,
            changedByName || owner.user_name || 'System'
        );

        // Broadcast assignee update
        supportWebSocket.broadcastTicketUpdate(ticket.id, {
            action: TICKET_ACTIONS.ASSIGNEES_UPDATED,
            assignees: updatedAssignees,
        });

        response.status(200).send({
            status: 'success',
            message: `Ticket #${ticket.id} reassigned to ${owner.user_name}`,
            data: { ticket_id: ticket.id, assignees: updatedAssignees, owner_kind: owner.is_primary ? 'primary' : 'other' },
        });

        // 4. Side effects (Periskope confirmation + Jira) — non-blocking
        setImmediate(async () => {
            try {
                const ownerKindLabel = owner.is_primary ? 'primary owner' : 'owner';
                const confirmMessage = `✅ Ticket reassigned to ${owner.user_name} (${ownerKindLabel} of ${ticketCategory}).\n\n[Ticket ID: #${ticket.id}]`;
                await sendPeriskopeNotification({
                    chat_id: replyTargetChatId,
                    message: confirmMessage,
                    ticket_id: ticket.id,
                    is_personal: false,
                    parent_message_id: ticket.message_id,
                    sender_name: changedByName || owner.user_name || 'System',
                    chat_name: ticket.chat_name,
                    reply_to: replyToMessageId,
                    broadcast: true,
                });
            } catch (notifyErr) {
                logger.error(`Periskope reassignment confirmation failed for ticket ${ticket.id}: ${notifyErr.message}`);
            }

            if (ticket.jira_issue_key && owner.user_name) {
                try {
                    await assignJiraUser(ticket.jira_issue_key, owner.user_name);
                    logger.info(`Jira ${ticket.jira_issue_key} reassigned to ${owner.user_name}`);
                } catch (jiraErr) {
                    logger.error(`Jira reassignment failed for ${ticket.jira_issue_key}: ${jiraErr.message}`);
                }
            }
        });
    } catch (error) {
        logger.error(`reassignTicketByChat failed: ${error.message}`);
        response.status(500).send({ error: 'Internal server error while reassigning ticket' });
    }
};

// PUT /api/support/updateSupportTicketPriority
// Body: { parent_message_id, priority, changed_by }
//   • parent_message_id — WhatsApp message_id of the ticket OR of any reply in its thread.
//   • priority          — one of SUPER CRITICAL | CRITICAL | NORMAL (case-insensitive).
//   • changed_by        — chat_id (support.users) of the user making the change. Only the
//                         ticket's raiser OR a primary/other owner of the ticket's category
//                         may change priority; anyone else gets 403.
// Updates the ticket (and all siblings sharing its message_id), broadcasts a
// PRIORITY_UPDATED event to the dashboard, and posts a reply to the ticket thread
// in Periskope (also saved + broadcast as a ticket message).
const VALID_PRIORITIES = ['SUPER CRITICAL', 'CRITICAL', 'NORMAL'];

export const updateSupportTicketPriority = async (request, response) => {
    try {
        const { parent_message_id, priority, changed_by } = request.body || {};

        if (!parent_message_id || !priority || !changed_by) {
            return response.status(400).send({ error: 'Missing required fields: parent_message_id, priority, changed_by' });
        }

        const normalizedPriority = String(priority).trim().toUpperCase();
        if (!VALID_PRIORITIES.includes(normalizedPriority)) {
            return response.status(400).send({ error: `Invalid priority. Allowed values: ${VALID_PRIORITIES.join(', ')}` });
        }

        // Resolve changed_by (a chat_id from support.users) → user_name for the audit
        // row and the Periskope message. Falls back to the raw value, then 'System'.
        let changedByName = changed_by || null;
        if (changed_by) {
            try {
                const users = await getUsersFromDB({ chat_id: changed_by });
                if (users && users.length > 0 && users[0].user_name) {
                    changedByName = users[0].user_name;
                }
            } catch (lookupErr) {
                logger.error(`changed_by chat_id lookup failed (${changed_by}): ${lookupErr.message}`);
            }
        }

        // Resolve the parent message → ticket (its own message_id or any thread reply)
        const parentInfo = await resolveTicketParentInfo(parent_message_id);
        if (!parentInfo || !parentInfo.id) {
            return response.status(404).send({ error: `No ticket found for parent_message_id: ${parent_message_id}` });
        }

        // Fetch the full ticket to authorize the requester and read its category.
        const tickets = await getSupportTicketsFromDB({ ticket_id: parentInfo.id });
        const ticket = tickets && tickets.length > 0 ? tickets[0] : null;
        if (!ticket) {
            return response.status(404).send({ error: `Ticket #${parentInfo.id} not found` });
        }

        // Permission: only the ticket's raiser OR a primary/other owner of the ticket's
        // category may change priority. changed_by is a chat_id; raised_by is stored as the
        // resolved user_name, so the raiser check compares it against changedByName.
        const ticketCategory = ticket.device_type || ticket.category;
        const isOwner = ticketCategory
            ? Boolean(await getOwnerByChatIdAndCategory(changed_by, ticketCategory))
            : false;
        const isRaiser = Boolean(
            changedByName && ticket.raised_by &&
            changedByName.trim().toLowerCase() === String(ticket.raised_by).trim().toLowerCase()
        );

        if (!isOwner && !isRaiser) {
            return response.status(403).send({
                error: 'You are not authorized to change the priority of this ticket. Only the ticket raiser or a product owner (primary or other) can.',
                data: { ticket_id: ticket.id, category: ticketCategory, changed_by }
            });
        }

        const result = await updateTicketPriorityFromDB(parentInfo.id, normalizedPriority, changedByName || 'System');

        // Broadcast the priority change to the dashboard.
        supportWebSocket.broadcastTicketUpdate(result.id, {
            action: TICKET_ACTIONS.PRIORITY_UPDATED,
            oldPriority: result.oldPriority,
            newPriority: result.newPriority,
            changed_by: changedByName || 'System'
        });

        response.status(200).send({
            message: 'Support ticket priority updated successfully',
            data: result
        });

        // Post a reply to the ticket thread in Periskope (also saved + broadcast as a
        // ticket message). Non-blocking; only when the priority actually changed.
        if (result.priorityChanged) {
            setImmediate(async () => {
                const notificationMessage =
                    `Priority changed from ${result.oldPriority || 'NORMAL'} to ${result.newPriority} by ${changedByName || 'System'}` +
                    `\n\n[Ticket ID: #${result.id}]`;
                await sendPeriskopeNotification({
                    chat_id: result.chat_id,
                    message: notificationMessage,
                    ticket_id: result.id,
                    is_personal: false,
                    parent_message_id: result.message_id,
                    sender_name: changedByName || 'System',
                    chat_name: result.chat_name,
                    reply_to: result.message_id,
                    broadcast: true
                }).catch(err => logger.error(`Periskope priority notification failed for ticket ${result.id}: ${err.message}`));
            });
        }
    } catch (error) {
        logger.error(`updateSupportTicketPriority failed: ${error.message}`);
        response.status(500).send({ error: 'Internal server error while updating support ticket priority' });
    }
};

export const updateTicketDeviceType = async (request, response) => {
    try {
        // `comment` is optional - an explanation of why the product type was
        // reassigned. It is echoed back and posted into the WhatsApp thread, but
        // deliberately NOT written to the timeline.
        const { ticketId, deviceTypeId, changed_by, comment } = request.body;

        if (!ticketId || !deviceTypeId) {
            return response.status(400).send({ error: 'Missing required fields: ticketId, deviceTypeId' });
        }

        // changed_by in the body wins; otherwise use the user authenticateUser
        // resolved from the displaydeviceid / appversion headers, matching
        // setTicketFieldSupport and updateTicketRootCause.
        const changedBy = changed_by || request.user?.userName || 'System';

        const result = await updateTicketDeviceTypeFromDB(ticketId, deviceTypeId, changedBy);

        // Echoed back trimmed, and null when nothing usable was sent, so the
        // caller sees exactly what was recorded on the timeline.
        const recordedComment = typeof comment === 'string' && comment.trim()
            ? comment.trim()
            : null;

        // Broadcast WebSocket update
        supportWebSocket.broadcastTicketUpdate(ticketId, {
            action: TICKET_ACTIONS.DEVICE_TYPE_UPDATED,
            deviceType: result.ticket.device_type,
            assignees: result.assignees,
            comment: recordedComment
        });

        response.status(200).send({
            message: 'Ticket device type updated and reassigned successfully',
            comment: recordedComment,
            data: result
        });

        // device_type appears on the description's "Category" and "Device" lines, so
        // refresh it here too — same reason as the Pond/Device edit in updateSupportTicket.
        if (result.ticket?.jira_issue_key) {
            setImmediate(() => updateJiraDescription(result.ticket.jira_issue_key, result.ticket));
        }

        // Sync new assignees to Jira (non-blocking). Without this, a portal-side
        // product-type swap (e.g. FeederSW → FeederHW switching the owner from
        // Pavan to Raja) leaves Jira showing the original — and substring-mismatched —
        // assignee, which is how NXVSW-1369 ended up on PONNA PAVANI in Jira while
        // the DB correctly held Raja.
        if (result.ticket?.jira_issue_key && Array.isArray(result.assignees) && result.assignees.length > 0) {
            setImmediate(async () => {
                for (const assignee of result.assignees) {
                    if (assignee.user_name) {
                        await assignJiraUser(result.ticket.jira_issue_key, assignee.user_name);
                    }
                }
            });
        }

        // Send Periskope notifications asynchronously (non-blocking).
        //  • Group thread notice — only when the change comes with a comment.
        //  • Personal copy of the ticket to the new product type's primary owners —
        //    on every product type change, any priority (NOTIFY.PRODUCT_TYPE_OWNER_DMS),
        //    so the new owner learns the ticket is now theirs even without a comment.
        setImmediate(async () => {
            try {
                const ticket = result.ticket; // Use ticket from database result

                if (recordedComment) {
                    const assigneeNames = result.assignees.map(assignee => assignee.user_name).join(', ');
                    const messageText = `Product type changed from ${result.oldDeviceType} to ${result.newDeviceType}. Ticket reassigned to ${assigneeNames}`;
                    // Mirrors the field support notice: the reason goes in the thread
                    // too, not just the timeline, so the chat explains the reassignment.
                    const notificationMessage = `${messageText}\n\nReason: ${recordedComment}\n\n[Ticket ID: #${ticketId}]`;

                    await sendPeriskopeNotification({
                        chat_id: ticket.chat_id,
                        message: notificationMessage,
                        ticket_id: ticketId,
                        is_personal: false,
                        parent_message_id: ticket.message_id,
                        sender_name: 'System',
                        chat_name: ticket.chat_name,
                        reply_to: ticket.message_id,
                        broadcast: true
                    });
                }

                if (NOTIFY.PRODUCT_TYPE_OWNER_DMS && result.oldDeviceType !== result.newDeviceType) {
                    const primaryOwners = await getPrimaryOwnersByCategory(result.newDeviceType);

                    // Send personal messages to all primary product owners
                    if (primaryOwners && primaryOwners.length > 0) {
                        // Get original ticket message and attachments
                        const ticketDetails = await getSupportTicketsFromDB({ ticket_id: ticketId });
                        const originalTicket = ticketDetails && ticketDetails.length > 0 ? ticketDetails[0] : null;

                        for (const owner of primaryOwners) {
                            // Send original ticket message and attachments if available
                            if (originalTicket && originalTicket.message) {
                                const message = `${originalTicket.message}\n\n[Group Name: ${ticketDetails[0].chat_name}]\n[Ticket ID: #${ticketId}]`;
                                let media = null;

                                // Add media if original ticket had attachments
                                if (originalTicket.attachments && originalTicket.attachments.length > 0) {
                                    const firstAttachment = originalTicket.attachments[0];
                                    if (firstAttachment && firstAttachment.file_url) {
                                        media = {
                                            type: firstAttachment.file_type === 'image' ? 'image' : 'file',
                                            url: firstAttachment.file_url,
                                            filedata: '',
                                            filename: firstAttachment.file_name || 'attachment'
                                        };
                                    }
                                }

                                await sendPeriskopeNotification({
                                    chat_id: owner.chat_id,
                                    message,
                                    ticket_id: ticketId,
                                    is_personal: true,
                                    parent_message_id: ticket.message_id,
                                    sender_name: 'System',
                                    chat_name: owner.user_name,
                                    media
                                });
                            }
                        }
                        logger.info(`Sent product type change copy of ticket ${ticketId} (${ticket.priority}) to ${primaryOwners.length} primary owner(s) of ${result.newDeviceType}`);
                    } else {
                        logger.warn(`No primary owners found for ticket ${ticketId}, device type ${result.newDeviceType} — no personal copy sent`);
                    }
                }
            } catch (notifyError) {
                logger.error(`Error sending Periskope notification for ticket ${ticketId}: ${notifyError.message}`);
            }
        });
    } catch (error) {
        logger.error(`Error updating ticket device type ${request.body?.ticketId}: ${error.message}`);
        if (error.message.includes('not found')) {
            return response.status(404).send({ error: error.message });
        }
        response.status(500).send({ error: 'Internal server error while updating ticket device type' });
    }
};

export const sendSummaryReport = async (request, response) => {
    try {
        const { chat_id, from, to } = request.body;

        if (!chat_id || !from || !to) {
            return response.status(400).send({ error: 'Missing required fields: chat_id, from (epoch), to (epoch)' });
        }

        // Helper to format dates as ISO strings (YYYY-MM-DDTHH:mm:ss) as expected by the summary API
        const formatISTDate = (epoch) => {
            // Since we need to pass the date in a specific string format to the next API, 
            // we create a Date object and manually extract the parts to ensure it matches the pattern: 2026-02-18T00:00:00
            const d = new Date(Number(epoch));
            const pad = (n) => n.toString().padStart(2, '0');

            const yyyy = d.getFullYear();
            const mm = pad(d.getMonth() + 1);
            const dd = pad(d.getDate());
            const hh = pad(d.getHours());
            const min = pad(d.getMinutes());
            const ss = pad(d.getSeconds());

            return `${yyyy}-${mm}-${dd}T${hh}:${min}:${ss}`;
        };

        const fromStr = formatISTDate(from);
        const toStr = formatISTDate(to);

        logger.info(`Generating summary report for chat_id ${chat_id} from ${fromStr} to ${toStr}`);

        // 1. Fetch HTML from summary service
        const summaryResponse = await fetch('http://35.154.225.172:9333/summary', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_id,
                from: fromStr,
                to: toStr
            })
        });

        if (!summaryResponse.ok) {
            const errorStatus = summaryResponse.status;
            const errorText = await summaryResponse.text();
            throw new Error(`Summary API failed (${errorStatus}): ${errorText}`);
        }

        const htmlContent = await summaryResponse.text();

        // 2. Convert HTML to image using cloud function
        const destinationPath = `reports/summary_${chat_id}_${Date.now()}.png`;
        const cloudResponse = await fetch('https://asia-south1-nextaqua-22991.cloudfunctions.net/uploadContentToCloudStorage', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                content: htmlContent,
                destinationPath: destinationPath
            })
        });

        if (!cloudResponse.ok) {
            const errorText = await cloudResponse.text();
            throw new Error(`Cloud image storage failed: ${cloudResponse.status} - ${errorText}`);
        }

        const cloudData = await cloudResponse.json();
        const imageUrl = cloudData.fileUrl;

        if (!imageUrl) {
            throw new Error('Image generation succeeded but no fileUrl was returned');
        }

        // 3. Send final message via Periskope
        const periskopePayload = {
            chat_id: chat_id,
            message: `*Summary Report*\nFrom: ${fromStr.replace('T', ' ')}\nTo: ${toStr.replace('T', ' ')}`,
            media: {
                type: "image",
                url: imageUrl,
                filedata: "",
                filename: `summary_${fromStr.split('T')[0]}.png`
            }
        };

        const periskopeRes = await fetch("https://api.periskope.app/v1/message/send", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${process.env.PERISKCOPE_API_KEY}`,
                "x-phone": PERISKOPE_NUMBER
            },
            body: JSON.stringify(periskopePayload)
        });

        if (!periskopeRes.ok) {
            const errorText = await periskopeRes.text();
            throw new Error(`Periskope delivery failed: ${periskopeRes.status} - ${errorText}`);
        }

        const periskopeData = await periskopeRes.json();

        response.status(200).send({
            message: 'Summary report successfully generated and sent to WhatsApp',
            data: {
                imageUrl,
                periskopeMessageId: periskopeData.id || periskopeData.message_id
            }
        });

    } catch (error) {
        logger.error(`sendSummaryReport Error: ${error.message}`);
        response.status(500).send({ error: error.message });
    }
};

export const updateSupportTicket = async (request, response) => {
    try {
        const { ticket_id, changed_by } = request.body;
        const updates = {};

        // Extract allowed fields from request body
        if (request.body.pond_id !== undefined) updates.pond_id = request.body.pond_id;
        if (request.body.pond_name !== undefined) updates.pond_name = request.body.pond_name;
        if (request.body.device_id !== undefined) updates.device_id = request.body.device_id;
        if (request.body.device_name !== undefined) updates.device_name = request.body.device_name;
        if (request.body.tags !== undefined) updates.tags = request.body.tags;

        if (!ticket_id) {
            return response.status(400).send({ error: 'Missing required field: ticket_id' });
        }

        if (Object.keys(updates).length === 0) {
            return response.status(400).send({ error: 'No valid fields provided for update. Allowed fields: pond_id, pond_name, device_id, device_name, tags' });
        }

        // Get existing ticket for Periskope notification
        const existingTickets = updates.tags !== undefined ? await getSupportTicketsFromDB({ ticket_id }) : null;
        const existingTicket = existingTickets?.[0];
        const oldTags = existingTicket?.tags || [];

        const result = await updateSupportTicketFromDB(ticket_id, updates, changed_by);

        // Broadcast ticket update
        supportWebSocket.broadcastTicketUpdate(ticket_id, {
            action: TICKET_ACTIONS.UPDATED,
            ticket: result
        });

        // Pond and Device appear in the Jira description, so refresh it when either
        // changes. `result` is the full updated row (RETURNING *), which is what
        // updateJiraDescription needs — it regenerates the whole description, so a
        // partial object would blank out the untouched lines.
        const pondOrDeviceChanged = ['pond_id', 'pond_name', 'device_id', 'device_name']
            .some(f => updates[f] !== undefined);
        if (pondOrDeviceChanged && result?.jira_issue_key) {
            setImmediate(() => updateJiraDescription(result.jira_issue_key, result));
        }

        // Send Periskope notification for tags change
        if (updates.tags !== undefined && existingTicket?.chat_id) {
            const newTags = updates.tags || [];
            const oldTagsStr = oldTags.length > 0 ? oldTags.join(', ') : 'None';
            const newTagsStr = newTags.length > 0 ? newTags.join(', ') : 'None';
            if (NOTIFY.TAGS_CHANGED && oldTagsStr !== newTagsStr) {
                setImmediate(async () => {
                    try {
                        await sendPeriskopeNotification({
                            chat_id: existingTicket.chat_id,
                            message: `Tags Updated\n\nOld: ${oldTagsStr}\nNew: ${newTagsStr}\n\n[Ticket ID: #${ticket_id}]\n[Changed by: ${changed_by || 'System'}]`,
                            ticket_id,
                            reply_to: existingTicket.message_id, 
                            sender_name: changed_by || 'Server',
                            broadcast: true
                        });
                    } catch (e) {
                        logger.error('Error sending tags change notification:', e);
                    }
                });
            }

            // Dedicated notice when 'FIELD SUPPORT' is newly applied — it locks the
            // ticket's status until the tag is removed.
            const FIELD_SUPPORT_TAG = SLA_HOLD_TAG;
            const hadFieldSupport = oldTags.some(t => String(t).trim().toLowerCase() === FIELD_SUPPORT_TAG.toLowerCase());
            const hasFieldSupport = newTags.some(t => String(t).trim().toLowerCase() === FIELD_SUPPORT_TAG.toLowerCase());

            // Same as in updateTicketTags: this endpoint can toggle the tag too,
            // so mirror the timeline action here rather than leaving a hold that
            // only shows up as a tag change.
            if (hasFieldSupport !== hadFieldSupport) {
                logFieldSupportTimeline(ticket_id, hasFieldSupport, changed_by);
            }

            if (NOTIFY.FIELD_SUPPORT_TAG_LOCK && hasFieldSupport && !hadFieldSupport) {
                setImmediate(async () => {
                    try {
                        await sendPeriskopeNotification({
                            chat_id: existingTicket.chat_id,
                            message: `🔒 This ticket has been tagged '${FIELD_SUPPORT_TAG}'.\n\nIts status is now locked and cannot be changed until the '${FIELD_SUPPORT_TAG}' tag is removed.\n\n[Ticket ID: #${ticket_id}]\n[Changed by: ${changed_by || 'System'}]`,
                            ticket_id,
                            reply_to: existingTicket.message_id,
                            sender_name: changed_by || 'Server',
                            broadcast: true
                        });
                    } catch (e) {
                        logger.error('Error sending FIELD SUPPORT lock notification:', e);
                    }
                });
            }
        }

        response.status(200).send({ message: 'Support ticket updated successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        if (error.message.includes('not found')) {
            return response.status(404).send({ error: error.message });
        }
        response.status(500).send({ error: 'Internal server error while updating support ticket' });
    }
};

export const updateTicketCategory = async (request, response) => {
    try {
        const { ticket_id, category_type_id, sender_name } = request.body;

        if (!ticket_id || !category_type_id) {
            return response.status(400).send({ error: 'Missing required fields: ticket_id, category_type_id' });
        }

        const categoryTypes = await getCategoryTypesFromDB({ id: category_type_id });
        if (!categoryTypes || categoryTypes.length === 0) {
            return response.status(404).send({ error: `Category type with ID ${category_type_id} not found` });
        }

        // Get current ticket to read old category and chat info
        const existingTickets = await getSupportTicketsFromDB({ ticket_id });
        const existingTicket = existingTickets?.[0];
        const oldCategory = existingTicket?.category || 'None';
        const newCategory = categoryTypes[0].name;

        const result = await updateTicketCategoryFromDB(ticket_id, newCategory, sender_name);

        supportWebSocket.broadcastTicketUpdate(ticket_id, {
            action: TICKET_ACTIONS.UPDATED,
            ticket: result
        });

        // Sync the new category to the Jira issue type (non-blocking).
        if (existingTicket?.jira_issue_key) {
            setImmediate(() => updateJiraIssueType(existingTicket.jira_issue_key, newCategory));
        }

        // Send Periskope notification for category change
        if (NOTIFY.CATEGORY_CHANGED && existingTicket?.chat_id) {
            setImmediate(async () => {
                try {
                    await sendPeriskopeNotification({
                        chat_id: existingTicket.chat_id,
                        message: `'${newCategory}' Category Assigned\n\n[Ticket ID: #${ticket_id}]\n[Changed by: ${sender_name || 'System'}]`,
                        ticket_id,
                        reply_to: existingTicket.message_id,
                        sender_name: sender_name || 'Server',
                        broadcast: true
                    });
                } catch (e) {
                    logger.error('Error sending category change notification:', e);
                }
            });
        }

        response.status(200).send({ message: 'Ticket category updated successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        if (error.message.includes('not found')) {
            return response.status(404).send({ error: error.message });
        }
        response.status(500).send({ error: 'Internal server error while updating ticket category' });
    }
};

export const updateTicketTags = async (request, response) => {
    try {
        const { ticket_id, tag_ids, sender_name } = request.body;

        if (!ticket_id || !tag_ids || !Array.isArray(tag_ids)) {
            return response.status(400).send({ error: 'Missing required fields: ticket_id, tag_ids (array)' });
        }

        // Resolve tag names from IDs
        const tagResults = [];
        for (const tagId of tag_ids) {
            const tags = await getTagsFromDB({ id: tagId });
            if (!tags || tags.length === 0) {
                return response.status(404).send({ error: `Tag with ID ${tagId} not found` });
            }
            tagResults.push(tags[0].name);
        }

        // Get current ticket for notification
        const existingTickets = await getSupportTicketsFromDB({ ticket_id });
        const existingTicket = existingTickets?.[0];
        if (!existingTicket) {
            return response.status(404).send({ error: `Ticket with ID ${ticket_id} not found` });
        }
        const oldTags = existingTicket.tags || [];

        const result = await updateTicketTagsFromDB(ticket_id, tagResults, sender_name);

        supportWebSocket.broadcastTicketUpdate(ticket_id, {
            action: TICKET_ACTIONS.UPDATED,
            ticket: result
        });

        // Send Periskope notification for tags change
        const oldTagsStr = oldTags.length > 0 ? oldTags.join(', ') : 'None';
        const newTagsStr = tagResults.length > 0 ? tagResults.join(', ') : 'None';
        if (NOTIFY.TAGS_CHANGED && existingTicket?.chat_id && oldTagsStr !== newTagsStr) {
            setImmediate(async () => {
                try {
                    await sendPeriskopeNotification({
                        chat_id: existingTicket.chat_id,
                        message: `Tags Updated\n\nOld: ${oldTagsStr}\nNew: ${newTagsStr}\n\n[Ticket ID: #${ticket_id}]\n[Changed by: ${sender_name || 'System'}]`,
                        ticket_id,
                        reply_to: existingTicket.message_id,
                        sender_name: sender_name || 'Server',
                        broadcast: true
                    });
                } catch (e) {
                    logger.error('Error sending tags change notification:', e);
                }
            });
        }

        // Dedicated notice when the 'FIELD SUPPORT' tag is newly applied — it locks
        // the ticket's status, so let the chat know status changes are now frozen.
        const FIELD_SUPPORT_TAG = SLA_HOLD_TAG;
        const hadFieldSupport = oldTags.some(t => String(t).trim().toLowerCase() === FIELD_SUPPORT_TAG.toLowerCase());
        const hasFieldSupport = tagResults.some(t => String(t).trim().toLowerCase() === FIELD_SUPPORT_TAG.toLowerCase());

        // Field support can also be toggled through this generic tags endpoint,
        // not only through /setTicketFieldSupport. Log the same timeline action
        // either way so the SLA hold is always traceable — without a comment,
        // since this endpoint has no field for one.
        if (hasFieldSupport !== hadFieldSupport) {
            logFieldSupportTimeline(ticket_id, hasFieldSupport, sender_name);
        }

        if (NOTIFY.FIELD_SUPPORT_TAG_LOCK && existingTicket?.chat_id && hasFieldSupport && !hadFieldSupport) {
            setImmediate(async () => {
                try {
                    await sendPeriskopeNotification({
                        chat_id: existingTicket.chat_id,
                        message: `🔒 This ticket has been tagged '${FIELD_SUPPORT_TAG}'.\n\nIts status is now locked and cannot be changed until the '${FIELD_SUPPORT_TAG}' tag is removed.\n\n[Ticket ID: #${ticket_id}]\n[Changed by: ${sender_name || 'System'}]`,
                        ticket_id,
                        reply_to: existingTicket.message_id,
                        sender_name: sender_name || 'Server',
                        broadcast: true
                    });
                } catch (e) {
                    logger.error('Error sending FIELD SUPPORT lock notification:', e);
                }
            });
        }

        response.status(200).send({ message: 'Ticket tags updated successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        if (error.message.includes('not found')) {
            return response.status(404).send({ error: error.message });
        }
        response.status(500).send({ error: 'Internal server error while updating ticket tags' });
    }
};

export const updateTicketEstimate = async (request, response) => {
    try {
        const { ticket_id, message_id, estimation_date, changed_by } = request.body;

        if ((!ticket_id && !message_id) || !estimation_date) {
            return response.status(400).send({ error: 'Missing required fields: ticket_id or message_id, estimation_date' });
        }

        const parsedDate = parseFlexibleDate(estimation_date);
        if (!parsedDate) {
            return response.status(400).send({ error: 'Invalid estimation date. Please provide a valid future date (e.g., DD-MM-YYYY, YYYY-MM-DD).' });
        }

        let resolvedTicketId = ticket_id;
        let existingTicket;

        if (!ticket_id && message_id) {
            const resolved = await resolveTicketParentInfo(message_id);
            if (!resolved) {
                return response.status(404).send({ error: `Ticket with message_id ${message_id} not found` });
            }
            resolvedTicketId = resolved.id;
        }

        const existingTickets = await getSupportTicketsFromDB({ ticket_id: resolvedTicketId });
        existingTicket = existingTickets?.[0];
        if (!existingTicket) {
            return response.status(404).send({ error: `Ticket with ID ${resolvedTicketId} not found` });
        }

        const result = await updateTicketEstimationDateFromDB(resolvedTicketId, parsedDate, changed_by);

        supportWebSocket.broadcastTicketUpdate(resolvedTicketId, {
            action: TICKET_ACTIONS.ESTIMATION_DATE_UPDATED,
            ticket: result
        });

        if (existingTicket?.jira_issue_key) {
            setImmediate(() => updateJiraEstimationDate(existingTicket.jira_issue_key, parsedDate));
        }

        // Send Periskope notification
        if (NOTIFY.ESTIMATION_DATE_SET && existingTicket?.chat_id) {
            setImmediate(async () => {
                try {
                    const changedByDisplayName = await resolveSupportDisplayName(changed_by);
                    await sendPeriskopeNotification({
                        chat_id: existingTicket.chat_id,
                        message: `Estimation Date: ${parsedDate}\n\n[Ticket ID: #${resolvedTicketId}]\n[Changed by: ${changedByDisplayName}]`,
                        ticket_id: resolvedTicketId,
                        reply_to: existingTicket.message_id,
                        sender_name: changedByDisplayName,
                        broadcast: true
                    });
                } catch (e) {
                    logger.error('Error sending estimation date notification:', e);
                }
            });
        }

        response.status(200).send({ message: 'Ticket estimation date updated successfully', data: result });
    } catch (error) {
        logger.error(error.message);
        if (error.message.includes('not found')) {
            return response.status(404).send({ error: error.message });
        }
        response.status(500).send({ error: 'Internal server error while updating ticket estimation date' });
    }
};

export const deleteSupportTickets = async (request, response) => {
    try {
        const { ticketIds } = request.body;

        if (!ticketIds) {
            return response.status(400).send({ error: 'Missing required field: ticketIds' });
        }

        // Ensure ticketIds is an array
        const ids = Array.isArray(ticketIds) ? ticketIds : [ticketIds];

        if (ids.length === 0) {
            return response.status(400).send({ error: 'No ticket IDs provided for deletion' });
        }

        // Fetch jira_issue_keys before deletion
        const jiraKeys = await getJiraKeysByTicketIds(ids);

        const result = await deleteSupportTicketsFromDB(ids);

        response.status(200).send({
            message: `${result.length} support ticket(s) deleted successfully`,
            data: result
        });

        // Delete from Jira asynchronously
        if (jiraKeys.length > 0) {
            setImmediate(() => Promise.all(jiraKeys.map(key => deleteJiraIssue(key))));
        }
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error while deleting support tickets' });
    }
};
