import { logger } from "../../logger.js";
import { driver } from "../neo4j_context.js";

export const DEFAULT_SHIFT_CONFIG = Object.freeze({
    day:   Object.freeze({ start: '05:00', end: '17:00' }),
    night: Object.freeze({ start: '17:00', end: '05:00' }),
});

const SHIFT_TIMINGS_RE =
    /^\s*([01]\d|2[0-3]):([0-5]\d)\s*-\s*([01]\d|2[0-3]):([0-5]\d)\s*\|\s*([01]\d|2[0-3]):([0-5]\d)\s*-\s*([01]\d|2[0-3]):([0-5]\d)\s*$/;

export const hhMmToMinutes = (hhMm) => {
    const [h, m] = hhMm.split(':').map(Number);
    return h * 60 + m;
};

// A shift crosses midnight when it ends at or before it starts (17:00 -> 05:00).
export const crossesMidnight = (shift) =>
    hhMmToMinutes(shift.end) <= hhMmToMinutes(shift.start);

export const parseShiftTimings = (value) => {
    if (typeof value !== 'string') return null;
    const m = value.match(SHIFT_TIMINGS_RE);
    if (!m) return null;
    const day = { start: `${m[1]}:${m[2]}`, end: `${m[3]}:${m[4]}` };
    const night = { start: `${m[5]}:${m[6]}`, end: `${m[7]}:${m[8]}` };
    if (day.start === day.end || night.start === night.end) return null;
    return { day, night };
};

/** Inverse of parseShiftTimings. */
export const formatShiftTimings = (sc) =>
    `${sc.day.start}-${sc.day.end} | ${sc.night.start}-${sc.night.end}`;

export const getShiftConfig = async (plantId = null) => {
    const session = driver.session();
    try {
        const query = plantId
            ? `MATCH (p:ProcessingPlant { id: $plantId })
               RETURN p.shiftTimings AS shiftTimings
               LIMIT 1`
            : `MATCH (p:ProcessingPlant)
               WHERE p.shiftTimings IS NOT NULL
               RETURN p.shiftTimings AS shiftTimings
               LIMIT 1`;

        const result = await session.run(query, plantId ? { plantId } : {});
        const record = result.records[0];
        if (!record) {
            return { ...DEFAULT_SHIFT_CONFIG, source: 'default' };
        }

        const raw = record.get('shiftTimings');
        const parsed = parseShiftTimings(raw);
        if (!parsed) {
            logger.warn(`[ShiftConfig] plant ${plantId || 'ANY'} has missing/invalid shiftTimings (${JSON.stringify(raw)}), using defaults. Expected "HH:mm-HH:mm | HH:mm-HH:mm"`);
            return { ...DEFAULT_SHIFT_CONFIG, source: 'default' };
        }

        return { ...parsed, source: 'neo4j' };
    } catch (error) {
        logger.error(`[ShiftConfig] failed to read shift timings for plant ${plantId || 'ANY'}: ${error.message}`);
        return { ...DEFAULT_SHIFT_CONFIG, source: 'default' };
    } finally {
        await session.close();
    }
};
