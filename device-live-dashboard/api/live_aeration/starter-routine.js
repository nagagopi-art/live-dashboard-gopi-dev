import { Router } from 'express';
import { formatInTimeZone } from 'date-fns-tz';
import { getAerationRoutineForPondsFromDB, getStarterAeratorLocationsFromDB } from '../../interfaces/db/live_aeration/starter-routine.js';
import { getLatestDoForPondFromDB } from '../../interfaces/db/do.js';
import { logger } from '../../interfaces/logger.js';
import { sendDeviceLog } from '../../interfaces/device-log-consumer.js';
import { STARTER_LOG_ACTION_TYPE } from '../../enum.js';

export const aerationStarterRoutineApiRouter = Router();

// Logged after every routine the device fetches (after the response is sent).
// routine is logged as portRoutines: rawPacket.routine is mapped as a feeder routine
// object in iot-device-logs, so { port: [slots] } there is rejected by ELK.
const logGetRoutine = (deviceId, { routine, ...rest }) => {
    setImmediate(async () => {
        try {
            await sendDeviceLog(deviceId, 'Starter', STARTER_LOG_ACTION_TYPE.GET_ROUTINE, { ...rest, portRoutines: routine });
        } catch (err) {
            logger.error(`[Aeration Starter] Error sending GET_ROUTINE log for ${deviceId}: ${err.message}`);
        }
    });
};

// Aeration plans run 12:00 → 12:00 next day (720 min reset)
const RESET_TIME_MINUTES = 720;

export const getEffectiveDate = (tz) => {
    const timezone = tz && typeof tz === 'string' && tz.includes('/') ? tz : 'Asia/Kolkata';
    const now = new Date();
    const hour = parseInt(formatInTimeZone(now, timezone, 'H'), 10);
    const minute = parseInt(formatInTimeZone(now, timezone, 'm'), 10);
    const minutesOfDay = hour * 60 + minute;
    if (minutesOfDay < RESET_TIME_MINUTES) {
        return formatInTimeZone(new Date(now.getTime() - 86400000), timezone, 'yyyy-MM-dd');
    }
    return formatInTimeZone(now, timezone, 'yyyy-MM-dd');
};

// Match a snapshot rule against a live DO value.
// live_aeration uses named conditions (less_than, less_than_equal, etc.) and value/minValue/maxValue.
export const matchesDoRule = (doValue, rule) => {
    const v = Number(doValue);
    if (isNaN(v)) return false;
    switch (rule.condition) {
        case 'less_than': return v < Number(rule.value);
        case 'less_than_equal': return v <= Number(rule.value);
        case 'greater_than': return v > Number(rule.value);
        case 'greater_than_equal': return v >= Number(rule.value);
        case 'between': {
            const min = Number(rule.minValue);
            const max = Number(rule.maxValue);
            return v >= min && v <= max;
        }
        default: return false;
    }
};

export const findMatchingSnapshot = (doValue, snapshots = []) => {
    for (const snap of snapshots) {
        if (matchesDoRule(doValue, snap)) return snap;
    }
    return null;
};

const getAerationRoutines = async (req, res) => {
    try {
        const { deviceId } = req.query;
        if (!deviceId) return res.status(400).json({ error: 'deviceId is required' });

        const tz = req.headers.tz;
        const effectiveDate = getEffectiveDate(tz);

        const aeratorRecords = await getStarterAeratorLocationsFromDB(deviceId);
        const pondsObjects = aeratorRecords.map(r => r.get(0));

        const routine = {};
        const portHasRoutine = {};
        const portPondIsDoBase = {};

        if (!pondsObjects.length) {
            const body = { version: JSON.stringify({}).hashCode(), modes: [], routine };
            res.status(200).json(body);
            logGetRoutine(deviceId, { ...body, timezone: tz });
            return;
        }

        const pondIds = [...new Set(pondsObjects.map(p => p.pondId))];
        const routineConfigs = await getAerationRoutineForPondsFromDB(pondIds, effectiveDate);
        const routineByPond = new Map(routineConfigs.map(rc => [rc.pond_id, rc]));

        // Pre-fetch latest DO values for all ponds that have at least one do_based slot
        const pondsWithDoSlots = new Set(
            routineConfigs
                .filter(rc => (rc.slots || []).some(s => s.mode === 'do_based'))
                .map(rc => rc.pond_id)
        );
        const doEntries = await Promise.all(
            [...pondsWithDoSlots].map(pid =>
                getLatestDoForPondFromDB(pid).then(r => [pid, r?.do ?? null])
            )
        );
        const doByPond = new Map(doEntries);

        for (const aerator of pondsObjects) {
            const config = routineByPond.get(aerator.pondId);
            const port = aerator.portNo;
            const aeratorSeq = Number(aerator.sequenceNumber || 0);

            if (routine[port] === undefined) {
                routine[port] = [];
                portHasRoutine[port] = !!config;
                portPondIsDoBase[port] = config?.isDoBase === true;
            }

            if (!config) continue;

            for (const slot of config.slots || []) {
                let activeSeq; // Set<number> | null (null = all aerators active)

                switch (slot.mode) {
                    case 'all_on':
                        activeSeq = null;
                        break;
                    case 'custom':
                        activeSeq = new Set((slot.sequence || []).map(Number));
                        break;
                    case 'config':
                        activeSeq = new Set((slot.configSnapshot?.sequence || []).map(Number));
                        break;
                    case 'do_based': {
                        const doValue = doByPond.get(aerator.pondId);
                        if (doValue == null) continue;
                        const matched = findMatchingSnapshot(doValue, slot.doRuleSnapshots || []);
                        if (!matched) continue;
                        activeSeq = new Set((matched.sequence || []).map(Number));
                        break;
                    }
                    default:
                        continue;
                }

                if (activeSeq !== null && !activeSeq.has(aeratorSeq)) continue;

                routine[port].push(`${slot.startTime}-${slot.endTime}`);

            }
        }

        const sortedPorts = Object.keys(routine).map(Number).sort((a, b) => a - b);
        const modes = sortedPorts.map(p => {
            if (!portHasRoutine[p]) return -1;
            return portPondIsDoBase[p] ? 0 : 1;
        });

        const version = JSON.stringify(routine || {}).hashCode();
        const body = { version, modes, routine, timezone: tz };
        res.status(200).json(body);
        logGetRoutine(deviceId, body);
    } catch (error) {
        logger.error(`[Aeration Starter] getroutines error: ${error.message}`);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

aerationStarterRoutineApiRouter.get('/getroutines', getAerationRoutines);
