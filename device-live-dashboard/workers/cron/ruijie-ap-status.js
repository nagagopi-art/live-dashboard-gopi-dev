import 'dotenv/config';
import { logger } from '../../interfaces/logger.js';
import fetch from 'node-fetch';
import { pool } from '../../interfaces/db/db_context.js';
import { enqueueWhatsAppMessage } from '../../interfaces/whatsapp-queue.js';

const RUIJIE_BASE_URL = 'https://cloud-la.ruijienetworks.com';
// In-memory token state — persists across 15-min runs in the same process
let tokenState = {
    access_token: null,
    refresh_token: null,
    expires_at: null
};

// ── Token helpers ─────────────────────────────────────────────────────────────

const fetchNewToken = async () => {
    const appid = process.env.RUIJIE_APP_ID;
    const secret = process.env.RUIJIE_SECRET;
    if (!appid || !secret) throw new Error('RUIJIE_APP_ID or RUIJIE_SECRET is not set');
    const res = await fetch(`${RUIJIE_BASE_URL}/service/api/oauth20/client/access_token?token=d63dss0a81e4415a889ac5b78fsc904a`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appid, secret })
    });
    const json = await res.json();
    if (json.code !== 0) throw new Error(`Ruijie auth failed: ${json.msg}`);
    return json;
};

const doRefreshToken = async (refreshToken) => {
    const res = await fetch(`${RUIJIE_BASE_URL}/service/api/oauth20/client/refresh_token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken })
    });
    const json = await res.json();
    if (json.code !== 0) throw new Error(`Ruijie token refresh failed: ${json.msg}`);
    return json;
};

const storeToken = (tokenData) => {
    tokenState.access_token = tokenData.accessToken;
    tokenState.refresh_token = tokenData.refreshToken;
    tokenState.expires_at = Date.now() + (tokenData.expires_in ?? 7200) * 1000;
};

const ensureValidToken = async () => {
    const nearExpiry = !tokenState.expires_at || Date.now() >= tokenState.expires_at - 5 * 60 * 1000;
    if (!tokenState.access_token || nearExpiry) {
        const tokenData = tokenState.refresh_token
            ? await doRefreshToken(tokenState.refresh_token).catch(() => fetchNewToken())
            : await fetchNewToken();
        storeToken(tokenData);
    }
    return tokenState.access_token;
};

// Handles code:3 (token expired mid-flight) with one automatic retry
const ruijieGet = async (path) => {
    const sep = path.includes('?') ? '&' : '?';
    const token = await ensureValidToken();
    const res = await fetch(`${RUIJIE_BASE_URL}${path}${sep}access_token=${token}`);
    const json = await res.json();
    if (json.code === 3) {
        tokenState.access_token = null;
        const newToken = await ensureValidToken();
        const res2 = await fetch(`${RUIJIE_BASE_URL}${path}${sep}access_token=${newToken}`);
        return res2.json();
    }
    return json;
};

// ── Ruijie API ────────────────────────────────────────────────────────────────

const getAllGroupLeafIds = async () => {
    const json = await ruijieGet('/service/api/maint/groups');
    if (json.code !== 0) throw new Error(`Failed to fetch groups: ${json.msg}`);
    const ids = [];
    const traverse = (node) => {
        if (node.id && node.id !== 0) ids.push(node.id);
        if (node.children) node.children.forEach(traverse);
    };
    traverse(json.groupTree);
    return [...new Set(ids)];
};

const getAPsForGroup = async (groupId) => {
    const json = await ruijieGet(`/service/api/maint/devices?group_id=${groupId}&common_type=AP`);
    if (json.code !== 0) {
        logger.error(`[ruijie-ap-status] group ${groupId}: ${json.msg}`);
        return [];
    }
    return json.deviceList || [];
};

// ── MAC conversion ────────────────────────────────────────────────────────────

const ciscoToColon = (cisco) => {
    if (!cisco) return 'N/A';
    return cisco.replace(/\./g, '').match(/.{2}/g).join(':').toUpperCase();
};

// ── DB helpers ────────────────────────────────────────────────────────────────

const ensureTable = async () => {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS bo.ruijie_ap_alerts (
            id              SERIAL PRIMARY KEY,
            serial_number   VARCHAR(64)  NOT NULL,
            ap_name         VARCHAR(128),
            group_name      VARCHAR(128),
            model           VARCHAR(128),
            mac             VARCHAR(32),
            offline_reason  VARCHAR(256),
            went_offline_at TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
            resolved_at     TIMESTAMPTZ,
            last_alerted_at TIMESTAMPTZ,
            status          VARCHAR(16)  NOT NULL DEFAULT 'OFFLINE',
            created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
        )
    `);
    // Partial unique index: only one open alert per AP at a time
    await pool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS ruijie_ap_alerts_open_uniq
        ON bo.ruijie_ap_alerts (serial_number)
        WHERE status = 'OFFLINE'
    `);
};

const getOpenAlerts = async () => {
    const { rows } = await pool.query(`
        SELECT serial_number, ap_name, group_name, model, mac, offline_reason,
               went_offline_at, last_alerted_at
        FROM bo.ruijie_ap_alerts
        WHERE status = 'OFFLINE'
    `);
    return new Map(rows.map(r => [r.serial_number, r]));
};

const insertOfflineAlerts = async (aps) => {
    for (const ap of aps) {
        await pool.query(`
            INSERT INTO bo.ruijie_ap_alerts
                (serial_number, ap_name, group_name, model, mac, offline_reason, went_offline_at, last_alerted_at, status)
            VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW(), 'OFFLINE')
            ON CONFLICT DO NOTHING
        `, [
            ap.serialNumber,
            ap.aliasName || ap.name,
            ap.groupName,
            ap.productClass,
            ap.mac || null,
            ap.offlineReason || ap.offReason || null
        ]);
    }
};

const resolveAlerts = async (serialNumbers) => {
    if (!serialNumbers.length) return;
    await pool.query(
        `UPDATE bo.ruijie_ap_alerts SET status = 'RESOLVED', resolved_at = NOW()
         WHERE serial_number = ANY($1) AND status = 'OFFLINE'`,
        [serialNumbers]
    );
};

// ── Periskope ─────────────────────────────────────────────────────────────────

// Queued rather than sent here: the consumer spaces sends out per WhatsApp
// number. Returns truthy on a successful enqueue - the caller only checks that,
// it never reads the Periskope response body.
const sendPeriskopeMessage = async (chatId, message) => {
    const { queued, reason } = await enqueueWhatsAppMessage({
        provider: 'periskope',
        chatId,
        message,
        phone: process.env.PERISKCOPE_NUMBER,
        apiKey: process.env.PERISKCOPE_API_KEY,
        source: 'ruijie-ap-status'
    });
    if (!queued) {
        logger.error(`[ruijie-ap-status] Periskope not queued for ${chatId}: ${reason}`);
        return null;
    }
    return { queued: true };
};

// ── Helpers ───────────────────────────────────────────────────────────────────

const utcStr = (date) => new Date(date).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';

// ── Main cron export ──────────────────────────────────────────────────────────

export const checkRuijieAPStatus = async () => {
    try {
        console.log(`[${new Date().toISOString()}] checkRuijieAPStatus triggered`);

        await ensureTable();

        // 1. Fetch all APs from Ruijie
        const configuredGroupId = process.env.RUIJIE_GROUP_ID || 9660116;
        let allAPs = [];

        if (configuredGroupId) {
            allAPs = await getAPsForGroup(parseInt(configuredGroupId, 10));
        } else {
            const groupIds = await getAllGroupLeafIds();
            for (const gid of groupIds) {
                const aps = await getAPsForGroup(gid);
                allAPs.push(...aps);
            }
            const seen = new Set();
            allAPs = allAPs.filter(ap => {
                if (seen.has(ap.serialNumber)) return false;
                seen.add(ap.serialNumber);
                return true;
            });
        }

        if (allAPs.length === 0) {
            console.log('[ruijie-ap-status] No APs returned from API');
            return;
        }

        // 2. Classify APs
        const offlineSerials = new Set(
            allAPs.filter(ap => ap.onlineStatus !== 'ON').map(ap => ap.serialNumber)
        );
        const openAlerts = await getOpenAlerts(); // Map<serialNumber, dbRow>
        const now = Date.now();

        // Never seen offline before → open new alert
        const newlyOffline = allAPs.filter(ap =>
            offlineSerials.has(ap.serialNumber) && !openAlerts.has(ap.serialNumber)
        );

        // Was offline (open alert) but now back online → resolve
        const backOnline = [...openAlerts.values()].filter(
            row => !offlineSerials.has(row.serial_number)
        );

        console.log(`[ruijie-ap-status] Total: ${allAPs.length} | Offline: ${offlineSerials.size} | New: ${newlyOffline.length} | Recovered: ${backOnline.length}`);

        // 3. DB writes
        if (newlyOffline.length) await insertOfflineAlerts(newlyOffline);
        if (backOnline.length)   await resolveAlerts(backOnline.map(r => r.serial_number));

        const chatId = process.env.RUIJIE_AP_ALERT_CHAT_ID || process.env.INACTIVE_DEVICE_CHAT_ID;
        if (!chatId) {
            console.log('[ruijie-ap-status] No RUIJIE_AP_ALERT_CHAT_ID set — skipping alerts');
            return;
        }

        // 4. WhatsApp alert — only when new alerts are created in DB
        if (newlyOffline.length) {
            let msg = `*⚠️ WiFi Access Point Alert*\n\n`;
            msg += `🔴 *${newlyOffline.length}* Access Point(s) went OFFLINE\n`;
            msg += `🕐 ${utcStr(now)}\n\n`;

            newlyOffline.forEach((ap, i) => {
                const reason = ap.offlineReason || ap.offReason || null;
                msg += `${i + 1}. *${ap.aliasName || ap.name || 'N/A'}*\n`;
                msg += `   Group: ${ap.groupName || 'N/A'}\n`;
                msg += `   Model: ${ap.productClass || 'N/A'} | Serial: ${ap.serialNumber}\n`;
                msg += `   MAC: ${ciscoToColon(ap.mac)}\n`;
                if (reason) msg += `   Reason: ${reason}\n`;
                msg += '\n';
            });

            const result = await sendPeriskopeMessage(chatId, msg.trim());
            if (result) console.log(`[ruijie-ap-status] Alert sent for ${newlyOffline.length} newly offline AP(s)`);
        }

        if (backOnline.length) {
            console.log(`[ruijie-ap-status] ${backOnline.length} AP(s) resolved in DB — no message sent`);
        }

    } catch (error) {
        logger.error(`[ruijie-ap-status] ${error.message}`);
        console.error('[ruijie-ap-status] Error:', error.message);
    }
};

// checkRuijieAPStatus();
