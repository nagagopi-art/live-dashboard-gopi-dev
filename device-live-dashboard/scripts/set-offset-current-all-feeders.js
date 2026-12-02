/**
 * set-offset-current-all-feeders.js
 *
 * Calls the "setOffsetCurrent" RPC on every feeder whose latest reported fwVersion is in
 * --fw-versions (default 45,46), batch-wise. fwVersion is read from each feeder location's latest
 * frame in iot.feeder_readings (by feeder_location_id) within the last --lookback-days
 * (default 3); locations with no frame in that window are skipped.
 *
 * Usage:
 *   node scripts/set-offset-current-all-feeders.js
 *   node scripts/set-offset-current-all-feeders.js --val=1.0 --batch-size=20 --delay-ms=2000
 *   node scripts/set-offset-current-all-feeders.js --dry-run
 *   node scripts/set-offset-current-all-feeders.js --fw-versions=45,46 --lookback-days=3
 *   node scripts/set-offset-current-all-feeders.js --base-url=https://dev-api.nextvue.io
 *
 * Requires: NEO_HOST, NEO_HOST_USER, NEO_HOST_PASSWORD in .env (or defaults).
 * Hits the app's /api/callBulkRpc endpoint (api/rpc.js), which proxies to the
 * internal IoT server.
 *
 * Report: after the last batch it waits --ack-wait-ms (default 60000), then reads every RPC event
 * via /api/getrpcEventById/:id and writes reports/set-offset-current-<timestamp>.html with:
 *   Acknowledged  -- sent, the RPC event has a response.result
 *   No ack        -- sent to an online device, no response.result on the RPC event
 *   Offline       -- the IoT server answered the bulk call with status 'offline'
 *   Send failed   -- the batch call errored, or the device was missing from the bulk response
 *   Not sent      -- other fwVersion, no frame in the lookback window, or deviceId not a MAC
 */

import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import fetch from 'node-fetch';
import { driver } from '../interfaces/db/neo4j_context.js';
import { pool } from '../interfaces/db/db_context.js';

const args = Object.fromEntries(
    process.argv.slice(2).map(arg => {
        const [key, value] = arg.replace(/^--/, '').split('=');
        return [key, value === undefined ? true : value];
    })
);

const VAL = args.val !== undefined ? parseFloat(args.val) : 1.0;
const BATCH_SIZE = args['batch-size'] !== undefined ? parseInt(args['batch-size'], 10) : 20;
const DELAY_MS = args['delay-ms'] !== undefined ? parseInt(args['delay-ms'], 10) : 2000;
const DRY_RUN = Boolean(args['dry-run']);
const BASE_URL = args['base-url'] || 'https://api-omarsa.nextvue.io';
const FW_VERSIONS = String(args['fw-versions'] || '45,46').split(',').map(v => parseInt(v, 10)).filter(Number.isFinite);
const LOOKBACK_DAYS = args['lookback-days'] !== undefined ? parseInt(args['lookback-days'], 10) : 3;
const ACK_WAIT_MS = args['ack-wait-ms'] !== undefined ? parseInt(args['ack-wait-ms'], 10) : 60000;
const REPORT_DIR = path.resolve('reports');

const MAC_ADDRESS_REGEX = /^[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){5}$/;

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// Every feeder location with its current feeder's deviceId.
const getAllFeederLocations = async () => {
    const session = driver.session();
    try {
        const query = `
            MATCH (f:Feeder)<-[:HAS]-(fl:FeederLocation)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
            RETURN DISTINCT fl.id AS feederLocationId, fl.name AS locationName, f.deviceId AS deviceId, p.name AS pondName, frm.name AS farmName
            UNION
            MATCH (f:Feeder)<-[:HAS]-(fl:FeederLocation)<-[:ZONE_CONTAINS]-(z:Zone)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
            RETURN DISTINCT fl.id AS feederLocationId, fl.name AS locationName, f.deviceId AS deviceId, p.name AS pondName, frm.name AS farmName
        `;
        const result = await session.run(query);
        const locations = result.records
            .map(record => ({
                feederLocationId: record.get('feederLocationId'),
                locationName: record.get('locationName') || '',
                deviceId: record.get('deviceId'),
                pondName: record.get('pondName') || '',
                farmName: record.get('farmName') || '',
            }))
            .filter(location => location.feederLocationId && location.deviceId);

        const valid = locations.filter(location => MAC_ADDRESS_REGEX.test(location.deviceId));
        const invalid = locations.filter(location => !MAC_ADDRESS_REGEX.test(location.deviceId));
        if (invalid.length > 0) {
            console.log(`[set-offset-current] Skipping ${invalid.length} deviceId(s) not in MAC address format (e.g. 28:05:A5:78:9E:30): ${invalid.map(location => location.deviceId).join(', ')}`);
        }

        return { valid, invalid };
    } finally {
        await session.close();
    }
};

// Latest non-zero fwVersion per feeder location from its most recent frame in the lookback window.
const getLatestFwVersionByLocationId = async (feederLocationIds) => {
    const { rows } = await pool.query(
        `SELECT DISTINCT ON (feeder_location_id) feeder_location_id AS "feederLocationId", fw_version AS "fwVersion"
         FROM iot.feeder_readings
         WHERE feeder_location_id = ANY($1::varchar[])
           AND epoch_date >= now() - make_interval(days => $2::int)
           AND COALESCE(fw_version, 0) <> 0
         ORDER BY feeder_location_id, epoch_date DESC`,
        [feederLocationIds, LOOKBACK_DAYS]
    );
    return new Map(rows.map(row => [row.feederLocationId, Number(row.fwVersion)]));
};

const callBulkRpc = async (deviceIds, method, params) => {
    const body = deviceIds.map(deviceId => ({
        deviceId: deviceId.toUpperCase(),
        user: 'server',
        method,
        params: {
            version: Date.now(),
            ...params
        }
    }));

    const response = await fetch(`${BASE_URL}/api/callBulkRpc`, {
        method: 'post',
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' }
    });

    const contentType = response.headers.get('content-type');
    if (!contentType || !contentType.includes('application/json')) {
        const text = await response.text();
        throw new Error(`Bulk RPC endpoint returned ${contentType} instead of JSON: ${text.substring(0, 200)}`);
    }

    return response.json();
};

// The IoT server's stored RPC event; response.result is set once the device replies.
const getRpcEventById = async (id) => {
    const response = await fetch(`${BASE_URL}/api/getrpcEventById/${id}`);
    const contentType = response.headers.get('content-type');
    if (!contentType || !contentType.includes('application/json')) {
        const text = await response.text();
        throw new Error(`RPC event endpoint returned ${contentType} instead of JSON: ${text.substring(0, 200)}`);
    }
    return response.json();
};

const STATUS = {
    ACKED: 'Acknowledged',
    NO_ACK: 'No ack',
    OFFLINE: 'Offline',
    SEND_FAILED: 'Send failed',
    NOT_SENT: 'Not sent',
};

const STATUS_COLORS = {
    [STATUS.ACKED]: '#1a7f37',
    [STATUS.NO_ACK]: '#bf8700',
    [STATUS.OFFLINE]: '#cf222e',
    [STATUS.SEND_FAILED]: '#8250df',
    [STATUS.NOT_SENT]: '#57606a',
};

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

const renderReport = (rows, meta) => {
    const counts = Object.fromEntries(Object.values(STATUS).map(status => [status, rows.filter(row => row.status === status).length]));
    const sections = Object.values(STATUS).map(status => {
        const sectionRows = rows.filter(row => row.status === status)
            .sort((a, b) => a.farmName.localeCompare(b.farmName) || a.pondName.localeCompare(b.pondName, undefined, { numeric: true }) || a.locationName.localeCompare(b.locationName, undefined, { numeric: true }));
        if (sectionRows.length === 0) return '';
        const body = sectionRows.map(row => `
            <tr>
                <td>${escapeHtml(row.farmName)}</td><td>${escapeHtml(row.pondName)}</td><td>${escapeHtml(row.locationName)}</td>
                <td class="mono">${escapeHtml(row.deviceId)}</td><td>${escapeHtml(row.fwVersion ?? '-')}</td>
                <td>${escapeHtml(row.delivery || '-')}</td><td class="mono">${escapeHtml(row.eventId ?? '-')}</td>
                <td>${escapeHtml(row.detail)}</td>
            </tr>`).join('');
        return `
        <details open>
            <summary style="color:${STATUS_COLORS[status]}">${status} (${sectionRows.length})</summary>
            <div class="scroll"><table>
                <thead><tr><th>Farm</th><th>Pond</th><th>Location</th><th>Device</th><th>fw</th><th>Delivery</th><th>RPC event id</th><th>Detail</th></tr></thead>
                <tbody>${body}</tbody>
            </table></div>
        </details>`;
    }).join('');

    return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>setOffsetCurrent RPC Report</title>
<style>
    body { font-family: system-ui, sans-serif; margin: 16px; color: #1f2328; background: #fff; }
    h1 { font-size: 20px; margin: 0 0 4px; }
    .meta { color: #57606a; font-size: 13px; margin-bottom: 16px; }
    .cards { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 16px; }
    .card { border: 1px solid #d0d7de; border-radius: 6px; padding: 8px 12px; min-width: 110px; }
    .card b { display: block; font-size: 22px; }
    summary { font-weight: 600; cursor: pointer; margin: 12px 0 6px; }
    .scroll { overflow-x: auto; }
    table { border-collapse: collapse; width: 100%; font-size: 13px; }
    th, td { border-bottom: 1px solid #d0d7de; padding: 4px 8px; text-align: left; white-space: nowrap; }
    th { background: #f6f8fa; position: sticky; top: 0; }
    .mono { font-family: ui-monospace, monospace; }
</style></head>
<body>
    <h1>setOffsetCurrent RPC report</h1>
    <div class="meta">
        Sent ${escapeHtml(meta.sentAt)} to ${escapeHtml(meta.baseUrl)} &middot; val=${escapeHtml(meta.val)} &middot;
        fwVersion ${escapeHtml(meta.fwVersions)} (latest frame in last ${escapeHtml(meta.lookbackDays)} day(s)) &middot;
        acks checked ${escapeHtml(meta.checkedAt)} (${escapeHtml(meta.ackWaitMs / 1000)}s after the last batch)${meta.dryRun ? ' &middot; <b>DRY RUN</b>' : ''}
    </div>
    <div class="cards">
        ${Object.values(STATUS).map(status => `<div class="card" style="color:${STATUS_COLORS[status]}"><b>${counts[status]}</b>${status}</div>`).join('')}
    </div>
    ${sections}
</body></html>`;
};

const chunk = (arr, size) => {
    const chunks = [];
    for (let i = 0; i < arr.length; i += size) {
        chunks.push(arr.slice(i, i + size));
    }
    return chunks;
};

const run = async () => {
    console.log('[set-offset-current] Fetching all feeder locations from Neo4j...');
    const { valid: locations, invalid } = await getAllFeederLocations();
    console.log(`[set-offset-current] Found ${locations.length} feeder location(s).`);

    const fwByLocationId = await getLatestFwVersionByLocationId(locations.map(location => location.feederLocationId));
    const matched = locations.filter(location => FW_VERSIONS.includes(fwByLocationId.get(location.feederLocationId)));
    const deviceIds = [...new Set(matched.map(location => location.deviceId.toUpperCase()))];
    const noFrame = locations.filter(location => !fwByLocationId.has(location.feederLocationId));
    console.log(`[set-offset-current] ${matched.length} location(s) on fwVersion ${FW_VERSIONS.join('/')} (${deviceIds.length} device(s)); ${noFrame.length} with no frame in the last ${LOOKBACK_DAYS} day(s) skipped.`);

    const sentAt = new Date();
    // deviceId -> { delivery, eventId, error } from the bulk RPC response
    const sendResults = new Map();
    const batches = chunk(deviceIds, BATCH_SIZE);
    console.log(`[set-offset-current] Sending setOffsetCurrent(val=${VAL}) in ${batches.length} batch(es) of up to ${BATCH_SIZE}, ${DELAY_MS}ms apart.${DRY_RUN ? ' [DRY RUN]' : ''}`);

    for (let i = 0; i < batches.length; i++) {
        const batch = batches[i];
        console.log(`[set-offset-current] Batch ${i + 1}/${batches.length} (${batch.length} device(s)): ${batch.join(', ')}`);

        if (!DRY_RUN) {
            try {
                const response = await callBulkRpc(batch, 'setOffsetCurrent', { val: VAL });
                console.log(`[set-offset-current] Batch ${i + 1} response:`, JSON.stringify(response));
                for (const item of response?.data || []) {
                    if (item.deviceId) {
                        sendResults.set(item.deviceId.toUpperCase(), { delivery: item.status || (item.message ? 'sent' : null), eventId: item.data?.id ?? null });
                    }
                }
            } catch (error) {
                console.error(`[set-offset-current] Batch ${i + 1} failed:`, error.message);
                for (const deviceId of batch) sendResults.set(deviceId, { error: error.message });
            }
        }

        if (i < batches.length - 1) {
            await sleep(DELAY_MS);
        }
    }

    // Ack check: one RPC event lookup per device that the IoT server accepted.
    const acks = new Map();
    const toCheck = [...sendResults].filter(([, result]) => !result.error && result.eventId !== null && result.delivery !== 'offline');
    if (!DRY_RUN && toCheck.length > 0) {
        console.log(`[set-offset-current] Waiting ${ACK_WAIT_MS / 1000}s before checking ${toCheck.length} RPC event(s)...`);
        await sleep(ACK_WAIT_MS);
        for (const [deviceId, { eventId }] of toCheck) {
            try {
                const event = await getRpcEventById(eventId);
                const result = event?.response?.result ?? event?.data?.response?.result;
                acks.set(deviceId, result !== undefined && result !== null ? { acked: true, result } : { acked: false });
            } catch (error) {
                acks.set(deviceId, { acked: false, error: error.message });
            }
        }
    }

    const statusOf = (deviceId) => {
        if (DRY_RUN) return { status: STATUS.NOT_SENT, detail: 'dry run' };
        const sent = sendResults.get(deviceId);
        if (!sent) return { status: STATUS.SEND_FAILED, detail: 'missing from the bulk RPC response' };
        if (sent.error) return { status: STATUS.SEND_FAILED, detail: sent.error, ...sent };
        if (sent.delivery === 'offline') return { status: STATUS.OFFLINE, detail: 'IoT server reported the device offline', ...sent };
        if (sent.eventId === null) return { status: STATUS.NO_ACK, detail: 'no RPC event id in the bulk response, ack not checkable', ...sent };
        const ack = acks.get(deviceId);
        if (ack?.acked) return { status: STATUS.ACKED, detail: `replied: ${JSON.stringify(ack.result)}`, ...sent };
        return { status: STATUS.NO_ACK, detail: ack?.error ? `event lookup failed: ${ack.error}` : 'no response on the RPC event', ...sent };
    };

    const fwSet = new Set(matched);
    const rows = [
        ...locations.map(location => {
            const fwVersion = fwByLocationId.get(location.feederLocationId) ?? null;
            const base = { ...location, deviceId: location.deviceId.toUpperCase(), fwVersion };
            if (fwSet.has(location)) return { ...base, ...statusOf(base.deviceId) };
            return { ...base, status: STATUS.NOT_SENT, detail: fwVersion === null ? `no frame in the last ${LOOKBACK_DAYS} day(s)` : `fwVersion ${fwVersion} not targeted` };
        }),
        ...invalid.map(location => ({ ...location, fwVersion: null, status: STATUS.NOT_SENT, detail: 'deviceId not in MAC address format' })),
    ];

    fs.mkdirSync(REPORT_DIR, { recursive: true });
    const reportPath = path.join(REPORT_DIR, `set-offset-current-${sentAt.toISOString().replace(/[:.]/g, '-')}.html`);
    fs.writeFileSync(reportPath, renderReport(rows, {
        sentAt: sentAt.toISOString(),
        checkedAt: new Date().toISOString(),
        baseUrl: BASE_URL,
        val: VAL,
        fwVersions: FW_VERSIONS.join('/'),
        lookbackDays: LOOKBACK_DAYS,
        ackWaitMs: DRY_RUN ? 0 : ACK_WAIT_MS,
        dryRun: DRY_RUN,
    }), 'utf8');

    const summary = Object.values(STATUS).map(status => `${status}: ${rows.filter(row => row.status === status).length}`).join(', ');
    console.log(`[set-offset-current] ${summary}`);
    console.log(`[set-offset-current] Report written to ${reportPath}`);
    console.log('[set-offset-current] Done.');
};

// run()
//     .catch(error => {
//         console.error('[set-offset-current] Fatal error:', error);
//         process.exitCode = 1;
//     })
//     .finally(async () => {
//         await driver.close();
//         await pool.end();
//         process.exit(process.exitCode || 0);
//     });
