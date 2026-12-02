import 'dotenv/config';
import { logger } from '../../interfaces/logger.js';
import { enqueueWhatsAppMessages } from '../../interfaces/whatsapp-queue.js';
import { getStarterVoltageFaultName, getAeratorCurrentFaultName } from '../../utils.js';
import { openDeviceFaultIfNew, resolveAeratorFault, resolveStarterFault } from '../../interfaces/db/device-fault.js';

export const parseModuleList = (raw) => new Set(
    String(raw || '').split(',').map(m => m.trim().toLowerCase()).filter(Boolean)
);
export const moduleAllowed = (sectorName, allowed) =>
    !allowed.size || allowed.has(String(sectorName || '').trim().toLowerCase());
export const buildFaultMessage = ({
    farmName, starterName, deviceId,
    newStarter, linkedAerators,
    newAerators,
}) => {
    const starterLabel = starterName || deviceId || '—';
    const blocks = [];

    // 🔴 New aerator faults (one block per aerator)
    for (const a of newAerators) {
        blocks.push([
            `🔴 Aerator ${a.faultName || 'Fault'}`,
            ``,
            `Farm: ${farmName}`,
            `Pond: ${a.pondName || '—'}`,
            `Starter: ${starterLabel}`,
            `Aerator: ${a.aeratorName}`,
        ].join('\n'));
    }

    // 🔴 New starter fault
    if (newStarter) {
        blocks.push([
            `🔴 Starter ${newStarter.faultName}`,
            ``,
            `Farm: ${farmName}`,
            `Starter: ${starterLabel}`,
            ``,
            `Affected Aerators:`,
            ...linkedAerators.map(n => `• ${n}`),
        ].join('\n'));
    }

    return blocks.join('\n\n------------------------\n\n');
};
export const sendToPeriskope = async ({ chatId, message }) => {
    const apiKey = process.env.PERISKCOPE_API_KEY;
    const phone = process.env.JAZADCO_PERISKCOPE_NUMBER || process.env.PERISKCOPE_NUMBER;
    if (!apiKey || !phone) {
        throw new Error('Periskope credentials missing (PERISKCOPE_API_KEY / JAZADCO_PERISKCOPE_NUMBER)');
    }

    const chatIds = String(chatId || '')
        .split(',')
        .map(c => c.trim())
        .filter(Boolean);
    if (!chatIds.length) {
        throw new Error('No chat id provided to sendToPeriskope');
    }
    const enqueued = await enqueueWhatsAppMessages(chatIds, {
        provider: 'periskope',
        message,
        phone,
        apiKey,
        source: 'aerator-fault-alert'
    });

    const results = enqueued.map((r, i) => {
        if (r.queued) {
            logger.info(`[PERISKOPE-QUEUE] from=${phone} chat=${chatIds[i]} queued`);
        } else {
            logger.error(`[PERISKOPE-QUEUE] chat=${chatIds[i]} not queued: ${r.reason}`);
        }
        return { chatId: chatIds[i], ok: r.queued, status: r.queued ? 'queued' : 'not-queued', reason: r.reason };
    });

    const ok = results.every(r => r.ok);
    // `status` kept for backward-compat callers that only log it.
    return { ok, status: results[0]?.status ?? 'not-queued', results };
};

export const processPacketFaults = async ({
    deviceId, farmId, farmName, starterName, sectorName, vtgFault, aerators, epoch,
    chatId = process.env.AERATOR_FAULT_REALTIME_CHAT_ID,
}) => {
    const epochDate = epoch ? new Date(epoch * 1000).toISOString() : null;

    let newStarter = null;
    const newAerators = [];

    // ---- starter (vtgFault) ----
    const vtg = Number(vtgFault || 0);
    if (vtg !== 0) {
        const opened = await openDeviceFaultIfNew({
            faultType: 'starter',
            deviceId, farmId, farmName,
            locationName: starterName || null,
            faultCode: vtg,
            faultName: getStarterVoltageFaultName(vtg),
            epoch, epochDate,
        });
        if (opened) newStarter = { faultName: getStarterVoltageFaultName(vtg) };
    } else {
        await resolveStarterFault(deviceId);
    }
    for (const a of (vtg === 0 ? (aerators || []) : [])) {
        const code = Number(a.currentFault || 0);
        if (code !== 0) {
            const opened = await openDeviceFaultIfNew({
                faultType: 'aerator',
                deviceId,
                locationId: a.locationId,
                pondId: a.pondId,
                pondName: a.pondName,
                locationName: a.locationName,
                farmId, farmName,
                faultCode: code,
                faultName: getAeratorCurrentFaultName(code),
                epoch, epochDate,
            });
            if (opened) {
                newAerators.push({ pondName: a.pondName, aeratorName: a.locationName || a.locationId, faultName: getAeratorCurrentFaultName(code) });
            }
        } else {
            await resolveAeratorFault(a.locationId);
        }
    }

    const opened = (newStarter ? 1 : 0) + newAerators.length;

    if (!opened || !chatId) return { opened, sent: false, newStarter, newAerators };
    const realtimeModules = parseModuleList(process.env.AERATOR_FAULT_REALTIME_MODULES);
    if (!moduleAllowed(sectorName, realtimeModules)) {
        return { opened, sent: false, skipped: 'module', sectorName, newStarter, newAerators };
    }
    const seenLoc = new Set();
    const linkedAerators = (aerators || [])
        .filter(a => {
            const key = a.locationId || a.locationName;
            if (!key || seenLoc.has(key)) return false;
            seenLoc.add(key);
            return true;
        })
        .map(a => {
            const name = a.locationName || a.locationId;
            return a.pondName ? `${name} (${a.pondName})` : name;
        });

    const message = buildFaultMessage({
        farmName: farmName || farmId || 'Unknown Farm',
        starterName,
        deviceId,
        newStarter,
        linkedAerators,
        newAerators,
    });
    try {
        const result = await sendToPeriskope({ chatId, message });
        return { opened, sent: true, newStarter, newAerators, message, result };
    } catch (err) {
        logger.error(`[DeviceFault] realtime send failed: ${err.message}`);
        return { opened, sent: false, newStarter, newAerators, error: err.message };
    }
};
