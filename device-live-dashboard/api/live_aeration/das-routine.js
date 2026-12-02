import { Router } from 'express';
import { getAerationRoutineForPondsFromDB } from '../../interfaces/db/live_aeration/starter-routine.js';
import { getDASAeratorLookupFromDB } from '../../interfaces/db/das.js';
import { getLatestDoForPondFromDB } from '../../interfaces/db/do.js';
import { logger } from '../../interfaces/logger.js';
import { sendDeviceLog } from '../../interfaces/device-log-consumer.js';
import { DAS_LOG_ACTION_TYPE } from '../../enum.js';
import { getEffectiveDate, findMatchingSnapshot } from './starter-routine.js';

// Live-aeration routine for a DAS (Diesel Aerator Starter).
//
// Same rules as the starter routine (./starter-routine.js), for a single aerator:
// the DAS operates exactly one AeratorLocation
//   (DAS)<-[:HAS]-(DASLocation)-[:OPERATES]->(AeratorLocation {sequenceNumber})
// and a slot applies to it when the slot's sequence (custom / config snapshot /
// matched DO-rule snapshot) contains that sequenceNumber, or the slot is all_on.
//
// GET /live-aeration/das/getroutines?deviceId=<DAS deviceId>   (header tz: farm IANA zone)
// -> { version, mode, routine }
//    routine: ["<startMin>-<endMin>", ...] -- minutes of the 12:00 -> 12:00 aeration day
//    mode:    -1 no routine for the pond today, 0 DO-based routine, 1 schedule
//    version: hash of routine (same as the starter endpoint)

export const aerationDASRoutineApiRouter = Router();

const emptyResponse = () => ({ version: JSON.stringify([]).hashCode(), mode: -1, routine: [] });

// Logged after every routine the device fetches (after the response is sent).
// routine is logged as routineSlots: rawPacket.routine is mapped as an object in
// iot-device-logs (feeder routines), so a string array there is rejected by ELK.
const logGetRoutine = (deviceId, { routine, ...rest }) => {
    setImmediate(async () => {
        try {
            await sendDeviceLog(deviceId, 'DAS', DAS_LOG_ACTION_TYPE.GET_ROUTINE, { ...rest, routineSlots: routine });
        } catch (err) {
            logger.error(`[Aeration DAS] Error sending GET_ROUTINE log for ${deviceId}: ${err.message}`);
        }
    });
};

const sendEmptyResponse = (res, deviceId) => {
    const body = emptyResponse();
    res.status(200).json(body);
    logGetRoutine(deviceId, body);
};

const getDASAerationRoutine = async (req, res) => {
    try {
        const { deviceId } = req.query;
        if (!deviceId) return res.status(400).json({ error: 'deviceId is required' });

        const tz = req.headers.tz;
        const effectiveDate = getEffectiveDate(tz);

        // The aerator this DAS operates (null when the DASLocation is not linked yet)
        const aerator = await getDASAeratorLookupFromDB(deviceId);
        if (!aerator?.pondId) {
            return sendEmptyResponse(res, deviceId);
        }

        const [config] = await getAerationRoutineForPondsFromDB([aerator.pondId], effectiveDate);
        if (!config) {
            return sendEmptyResponse(res, deviceId);
        }

        const aeratorSeq = Number(aerator.sequenceNumber || 0);
        const slots = config.slots || [];

        const doValue = slots.some(s => s.mode === 'do_based')
            ? ((await getLatestDoForPondFromDB(aerator.pondId))?.do ?? null)
            : null;

        const routine = [];
        for (const slot of slots) {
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

            routine.push(`${slot.startTime}-${slot.endTime}`);
        }

        const mode = config.isDoBase === true ? 0 : 1;
        const version = JSON.stringify(routine).hashCode();
        res.status(200).json({ version, mode, routine });
        logGetRoutine(deviceId, { version, mode, routine });
    } catch (error) {
        logger.error(`[Aeration DAS] getroutines error: ${error.message}`);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
};

aerationDASRoutineApiRouter.get('/getroutines', getDASAerationRoutine);
