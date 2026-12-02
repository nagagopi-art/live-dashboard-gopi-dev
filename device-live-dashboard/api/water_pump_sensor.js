import express from 'express';
const { Router } = express;
import { format } from "date-fns";
import { waterPumpingReadingsToNATS, logGetConfigToNATS } from "../interfaces/nats/publisher.js";
import { broadcastWaterPumpingReadingsToSocket } from "../interfaces/socket.js";
import { getWaterPumpConfigFromDB, getWaterPumpLatestReadingsFromDB, getWaterPumpReadingsFromDB, getWaterpumpSummaryFromDB,getWaterpumpNewSummaryFromDB, getWaterpumpAmpSessionsFromDB, getWaterpumpAmpSessionsReportFromDB, getFarmNameFromDB } from '../interfaces/db/water_pump_sensor.js';
import { getAllReadingsFromKV, saveWaterPumpRedingToKV } from '../interfaces/kv.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';
import ExcelHelper from '../excel.js';
import { logger } from '../interfaces/logger.js';
export const waterPumpingApiRouter = Router();

export const createWaterPumpReadings = (async (request, response) => {
    try {
        const { tenantId, farmId, pumpingStationId, deviceId, locationId, epoch } = request.body;

        if (!tenantId || !farmId || !pumpingStationId || !deviceId || !locationId || !epoch) {
            return response.status(400).send({ "error": "Missing required fields tenantId, farmId, pumpingStationId, deviceId, locationId, epoch" });
        }
        await Promise.all([waterPumpingReadingsToNATS(request.body), broadcastWaterPumpingReadingsToSocket(request.body),saveWaterPumpRedingToKV(request.body)]);
        response.status(200).send({ "message": "success" });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});


export const getWaterPumpConfig = (async (request, response) => {
    try {
        const { deviceId } = request.query;
        if (!deviceId) {
            return response.status(400).send({ "error": "Missing required fields deviceId" });
        }
        let result = await getWaterPumpConfigFromDB(deviceId.toUpperCase());
        let config = {};
        if (result.length > 0) {
            const { tenantId = "", farmId = "", locationId = "", locationName = "", pumpingStationId, pumpMf, controllerMf, dieselSensorMf, lastMasterMaintenanceDate, lastMaintenanceDate,installationDate } = result[0].get(0);
            config.tenantId = tenantId || "";
            config.farmId = farmId || '';
            config.locationId = locationId || '';
            config.locationName = locationName || '';
            config.pumpingStationId = pumpingStationId || '';
            config.pumpMf = pumpMf || 0;
            config.dieselSensorMf = dieselSensorMf || 0;
            config.controllerMf = controllerMf || 0;
            config.lastMasterMaintenanceDate = lastMasterMaintenanceDate || 0;
            config.lastMaintenanceDate = lastMaintenanceDate || 0;
            config.installationDate = installationDate || 0;
        }

        let version = JSON.stringify(config || {}).hashCode();
        const dateStr = format(new Date(), "yyyy-MM-dd");
        await logGetConfigToNATS({ device: "waterPumping", deviceId, ...config, date: dateStr })
        return response.status(200).send({ version, config });

    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

export const getWaterPumpLatestReadings = (async (request, response) => {
    try {
        const { tenantId } = request.query;
        if (!tenantId) {
            return response.status(400).send({ "error": "Missing required fields tenantId" });
        }
        let result = await getAllReadingsFromKV('waterpump:*:data');//getWaterPumpLatestReadingsFromDB(tenantId);
        return response.status(200).send(result);

    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

export const cacheWaterPumpLatestReadings = (async (request, response) => {
    try {
        let result = await getWaterPumpLatestReadingsFromDB();
        for (const reading of result) {
            await saveWaterPumpRedingToKV(reading);
        }
        response.status(200).send("success");
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

export const getWaterPumpReadings = (async (request, response) => {
    try {
        const { tz = "" } = request.headers
        const { locationId, startDate, endDate } = request.query;
        if (!locationId || !startDate || !endDate) {
            return response.status(400).send({ "error": "Missing required fields locationId,startDate,endDate" });
        }
        let result = await getWaterPumpReadingsFromDB(tz, locationId, startDate, endDate);
        return response.status(200).send(result);

    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

export const getWaterpumpSummary = (async (request, response) => {
    try {
        const { tz = "" } = request.headers
        const { tenanatId, startDate, endDate } = request.query;
        if (!tenanatId || !startDate || !endDate) {
            return response.status(400).send({ "error": "Missing required fields tenanatId,startDate,endDate" });
        }
        let result = await getWaterpumpSummaryFromDB(tz, tenanatId, startDate, endDate);
        return response.status(200).send(result);

    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

export const getWaterpumpNewSummary = (async (request, response) => {
    try {
        const { tz = "" } = request.headers
        const { tenanatId, startDate, endDate } = request.query;
        if (!tenanatId || !startDate || !endDate) {
            return response.status(400).send({ "error": "Missing required fields tenanatId,startDate,endDate" });
        }
        let result = await getWaterpumpNewSummaryFromDB(tz, tenanatId, startDate, endDate);
        return response.status(200).send(result);

    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

export const getWaterpumpAmpSessions = (async (request, response) => {
    try {
        const { tz = "Asia/Kolkata" } = request.headers
        const { tenantId, farmId, startDate, endDate } = request.query;
        if ((!tenantId && !farmId) || !startDate || !endDate) {
            return response.status(400).send({ "error": "Missing required fields: either tenantId or farmId, and startDate, endDate are required" });
        }
        let result = await getWaterpumpAmpSessionsFromDB(tz, tenantId, farmId, startDate, endDate);
        return response.status(200).send(result);

    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

const SHIFT_BOUNDARY_MIN = 6 * 60 + 30;   // 06:30
const DAY_END_MIN = 18 * 60 + 30;         // 18:30

const getZonedParts = (value, tz) => {
    const d = new Date(value);
    if (isNaN(d.getTime())) return null;
    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: tz,
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(d).reduce((acc, p) => { acc[p.type] = p.value; return acc; }, {});
    let hour = parseInt(parts.hour, 10);
    if (hour === 24) hour = 0;
    return {
        year: parseInt(parts.year, 10),
        month: parseInt(parts.month, 10),
        day: parseInt(parts.day, 10),
        hour,
        minute: parseInt(parts.minute, 10),
    };
};

const pad2 = (n) => String(n).padStart(2, '0');

const formatClock = (value, tz) => {
    const p = getZonedParts(value, tz);
    if (!p) return '';
    return `${pad2(p.hour)}:${pad2(p.minute)}`;
};

const formatHoursMinutes = (seconds) => {
    if (seconds === null || seconds === undefined || isNaN(seconds)) return '';
    const total = Math.max(0, Math.floor(Number(seconds)));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    return `${h}:${pad2(m)}`;
};

const getShiftBucket = (startValue, tz) => {
    const p = getZonedParts(startValue, tz);
    if (!p) return null;
    const minutes = p.hour * 60 + p.minute;
    let { year, month, day } = p;
    let shift;
    if (minutes < SHIFT_BOUNDARY_MIN) {
        shift = 'NIGHT';
        const prev = new Date(Date.UTC(year, month - 1, day));
        prev.setUTCDate(prev.getUTCDate() - 1);
        year = prev.getUTCFullYear();
        month = prev.getUTCMonth() + 1;
        day = prev.getUTCDate();
    } else if (minutes < DAY_END_MIN) {
        shift = 'DAY';
    } else {
        shift = 'NIGHT';
    }
    const dateKey = `${year}-${pad2(month)}-${pad2(day)}`;
    return { dateKey, shift, year, month, day };
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const formatDisplayDate = (year, month, day) => `${day}-${MONTHS[month - 1]}-${String(year).slice(-2)}`;

const naturalCompare = (a, b) =>
    String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });

// Local-wall-clock minute index within a day (0..1440) for a session boundary,
// expressed as total minutes since that day's 00:00 in the report timezone.
const zonedDayMinutes = (p) => p.hour * 60 + p.minute;

// Format a minute-of-day (0..1440) as HH:MM.
const minutesToClock = (mins) => {
    const m = Math.max(0, Math.min(1440, Math.round(mins)));
    const hh = Math.floor(m / 60) % 24;
    const mm = m % 60;
    return `${pad2(hh)}:${pad2(mm)}`;
};

// Add days to a {year,month,day}.
const addDays = (y, m, d, delta) => {
    const dt = new Date(Date.UTC(y, m - 1, d));
    dt.setUTCDate(dt.getUTCDate() + delta);
    return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1, day: dt.getUTCDate() };
};
const dateKeyOf = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;

// Which shift a given minute-of-day belongs to, and the calendar date that shift
// is filed under (a pre-06:30 piece belongs to the PREVIOUS day's NIGHT).
const shiftForMinute = (y, m, d, minOfDay) => {
    if (minOfDay < SHIFT_BOUNDARY_MIN) {
        const prev = addDays(y, m, d, -1);
        return { shift: 'NIGHT', ...prev };
    }
    if (minOfDay < DAY_END_MIN) return { shift: 'DAY', year: y, month: m, day: d };
    return { shift: 'NIGHT', year: y, month: m, day: d };
};

// Split a session into pieces at SHIFT boundaries only (06:30, 18:30) — NOT at
// midnight. A NIGHT shift runs 18:30 -> next-day 06:30, so a session crossing
// midnight but staying within one shift is kept as a single continuous piece
// (e.g. 22:30 -> 02:15 stays one NIGHT row, shown with its real clock times).
// Returns [{ fileYear, fileMonth, fileDay, shift, startMinOfDay, clockStart,
//            clockEnd, seconds }].
const splitSessionIntoShiftPieces = (startParts, endParts) => {
    const pieces = [];
    if (!startParts || !endParts) return pieces;

    // Absolute minute index on a common timeline (UTC date arithmetic) so multi-day
    // spans compare correctly.
    const dayIndex = (p) => Math.floor(Date.UTC(p.year, p.month - 1, p.day) / 86400000);
    const startAbs = dayIndex(startParts) * 1440 + zonedDayMinutes(startParts);
    const endAbs = dayIndex(endParts) * 1440 + zonedDayMinutes(endParts);
    if (endAbs <= startAbs) return pieces;

    // Given an absolute minute, return the next shift boundary strictly after it.
    // Shift boundaries are at 06:30 and 18:30 of every day.
    const nextShiftBoundary = (abs) => {
        const dayStart = Math.floor(abs / 1440) * 1440;
        const minOfDay = abs - dayStart;
        if (minOfDay < SHIFT_BOUNDARY_MIN) return dayStart + SHIFT_BOUNDARY_MIN;   // -> 06:30 today
        if (minOfDay < DAY_END_MIN) return dayStart + DAY_END_MIN;                  // -> 18:30 today
        return dayStart + 1440 + SHIFT_BOUNDARY_MIN;                               // -> 06:30 tomorrow
    };

    let cursor = startAbs;
    let guard = 0;
    while (cursor < endAbs && guard++ < 5000) {
        const boundary = nextShiftBoundary(cursor);
        const segmentEndAbs = Math.min(endAbs, boundary);

        // The shift/date this piece is filed under is decided by the piece's START.
        const cDayStart = Math.floor(cursor / 1440) * 1440;
        const cMinOfDay = cursor - cDayStart;
        const cDt = new Date(cDayStart * 60000);
        const filed = shiftForMinute(cDt.getUTCFullYear(), cDt.getUTCMonth() + 1, cDt.getUTCDate(), cMinOfDay);

        // Wall-clock of the piece's start and end (end may land in the next calendar
        // day, e.g. a NIGHT piece 22:30 -> 02:15; minutesToClock wraps modulo 24h).
        const startMinOfDay = cMinOfDay;
        const endMinOfDay = segmentEndAbs - cDayStart; // may exceed 1440 (next day)

        pieces.push({
            fileYear: filed.year, fileMonth: filed.month, fileDay: filed.day,
            shift: filed.shift,
            startMinOfDay,
            clockStart: minutesToClock(startMinOfDay % 1440),
            clockEnd: minutesToClock(endMinOfDay % 1440 === 0 ? 1440 : endMinOfDay % 1440),
            seconds: (segmentEndAbs - cursor) * 60,
        });
        cursor = segmentEndAbs;
    }
    return pieces;
};

export const downloadWaterpumpAmpSessionsReport = (async (request, response) => {
    try {
        const tz = request.headers.tz || "Asia/Kolkata";
        const { tenantId, farmId, startDate, endDate } = request.query;

        const rawSessions = await getWaterpumpAmpSessionsReportFromDB(tz, tenantId, farmId, startDate, endDate);

        // Drop aggregation artifacts: a short session fully contained inside a longer
        // one for the SAME device AND SAME pump (location_name) is a spurious nested
        // fragment. Match on location_name too, so a junk/blank-location session on the
        // same device cannot swallow a legitimate pump session.
        const epochOf = (v) => (v === null || v === undefined ? null : Number(v));
        const locKey = (r) => `${r.deviceId}||${(r.locationName || '').trim()}`;
        const sessions = rawSessions.filter((s) => {
            const sStart = epochOf(s.sessionStartEpoch);
            const sEnd = epochOf(s.sessionEndEpoch) ?? sStart;
            return !rawSessions.some((o) => {
                if (o === s || locKey(o) !== locKey(s)) return false;
                const oStart = epochOf(o.sessionStartEpoch);
                const oEnd = epochOf(o.sessionEndEpoch) ?? oStart;
                const contains = oStart <= sStart && oEnd >= sEnd;
                const strictlyBigger = (oEnd - oStart) > (sEnd - sStart);
                return contains && strictlyBigger; // o encloses s and is longer
            });
        });

        // Resolve a farm name for the title: use the passed farmId, else the farm_id
        // present on the returned rows. Falls back to the id, then a generic label.
        const effectiveFarmId = farmId || (sessions.find(s => s.farmId)?.farmId) || '';
        const farmName = effectiveFarmId ? (await getFarmNameFromDB(effectiveFarmId)) : '';
        const farmLabel = farmName || effectiveFarmId || 'All';

        // Only treat real pumps ("Pump 1", "Pump 2", ...) as columns. Stray location
        // names like "Default Location", blanks, or device codes (WPL1) are ignored.
        const isRealPump = (name) => /^pump\s*\d+$/i.test(String(name || '').trim());

        const pumpNames = [...new Set(
            sessions.map(s => (s.locationName || '').trim()).filter(isRealPump)
        )].sort(naturalCompare);
        const pumpIndex = new Map(pumpNames.map((name, i) => [name, i]));

        // Pass 1: collect every piece into its (date, shift) group, keeping the pump
        // index. We assign lanes only AFTER sorting, so rows read in time order.
        const groups = new Map();
        for (const s of sessions) {
            const pumpName = (s.locationName || '').trim();
            if (!isRealPump(pumpName)) continue; // skip non-pump sessions
            const pIdx = pumpIndex.get(pumpName);
            if (pIdx === undefined) continue;

            const startParts = getZonedParts(s.sessionStartDate, tz);
            // An open (running) session is treated as ending "now" for splitting; if
            // there's no end yet, fall back to its start so it still shows one piece.
            const endParts = s.sessionEndDate ? getZonedParts(s.sessionEndDate, tz) : startParts;
            if (!startParts) continue;

            // Split the session into per-(day,shift) pieces. Each piece is filed under
            // its shift's calendar date (pre-06:30 -> previous day's NIGHT). Hours are
            // clipped to each piece, so the grand total counts every minute exactly once.
            const pieces = splitSessionIntoShiftPieces(startParts, endParts);
            for (const pc of pieces) {
                pc.srcOnEpoch = s.sessionStartEpoch;   // LOCAL TESTING: source session ON epoch
                pc.srcOffEpoch = s.sessionEndEpoch;    // LOCAL TESTING: source session OFF epoch
                pc.srcId = s.id;                       // LOCAL TESTING: source session id
                const dateKey = dateKeyOf(pc.fileYear, pc.fileMonth, pc.fileDay);
                // Keep only pieces whose filed date is inside the requested range.
                if (startDate && dateKey < startDate) continue;
                if (endDate && dateKey > endDate) continue;

                const key = `${dateKey}|${pc.shift}`;
                if (!groups.has(key)) {
                    groups.set(key, { dateKey, shift: pc.shift, year: pc.fileYear, month: pc.fileMonth, day: pc.fileDay, items: [], lanes: [] });
                }
                groups.get(key).items.push({ pIdx, pc });
            }
        }

        // Pass 2: within each group, sort pieces chronologically, then lay them into
        // lanes. NIGHT shift wraps (18:30 -> 06:30), so evening minutes (>=18:30) sort
        // before early-morning minutes (<06:30).
        const shiftSortKey = (group, pc) =>
            group.shift === 'NIGHT' && pc.startMinOfDay < SHIFT_BOUNDARY_MIN
                ? pc.startMinOfDay + 1440   // push early-morning to the end of the night
                : pc.startMinOfDay;
        for (const group of groups.values()) {
            group.items.sort((a, b) => shiftSortKey(group, a.pc) - shiftSortKey(group, b.pc));
            for (const { pIdx, pc } of group.items) {
                let lane = group.lanes.find(l => !l[pIdx]);
                if (!lane) { lane = {}; group.lanes.push(lane); }
                lane[pIdx] = pc;
            }
        }

        const sortedGroups = [...groups.values()].sort((a, b) => {
            if (a.dateKey !== b.dateKey) return a.dateKey < b.dateKey ? -1 : 1;
            if (a.shift === b.shift) return 0;
            return a.shift === 'DAY' ? -1 : 1;
        });

        // LOCAL TESTING ONLY: append raw epoch/id debug columns for DB verification.
        // Toggle via ?debug=1 (or debug=true). Remove for production.
        const DEBUG_EPOCH = String(request.query.debug || '') === '1' || String(request.query.debug || '') === 'true';

        const excel = new ExcelHelper();
        const sheet = excel.createSheet("Pumping Details");
        const FIXED_COLS = 2; // Date, Shift
        const totalShiftCol = FIXED_COLS + pumpNames.length * 3 + 1;
        const debugCol = DEBUG_EPOCH ? totalShiftCol + 1 : null; // src epoch/id column
        const totalCols = DEBUG_EPOCH ? totalShiftCol + 1 : totalShiftCol;
        const colLetter = (n) => {
            let s = '';
            while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
            return s;
        };
        const lastColLetter = colLetter(totalCols);

        const scope = farmLabel.replace(/[^a-zA-Z0-9_-]/g, '_');
        sheet.getRow(1).getCell(1).value = `Water Pump Station - Pumping Details`;
        sheet.getRow(2).getCell(1).value = `Farm: ${farmLabel}`;
        sheet.getRow(3).getCell(1).value = (startDate && endDate)
            ? `Date Range: ${startDate} to ${endDate}`
            : `Date Range: All sessions`;
        for (let i = 1; i <= 3; i++) {
            sheet.mergeCells(`A${i}:${lastColLetter}${i}`);
            const r = sheet.getRow(i);
            r.font = { bold: true, size: i === 1 ? 14 : 11, color: { argb: 'FF000000' } };
            r.alignment = { vertical: 'middle', horizontal: 'center' };
            r.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF00B0F0' } };
            r.height = i === 1 ? 26 : 20;
        }

        const HEADER_TOP = 4;
        const HEADER_BOTTOM = 5;
        const topRow = sheet.getRow(HEADER_TOP);
        const botRow = sheet.getRow(HEADER_BOTTOM);

        topRow.getCell(1).value = 'Date';
        topRow.getCell(2).value = 'Shift';
        sheet.mergeCells(`A${HEADER_TOP}:A${HEADER_BOTTOM}`);
        sheet.mergeCells(`B${HEADER_TOP}:B${HEADER_BOTTOM}`);

        pumpNames.forEach((name, i) => {
            const startCol = FIXED_COLS + i * 3 + 1;
            const onL = colLetter(startCol);
            const totL = colLetter(startCol + 2);
            topRow.getCell(startCol).value = name;
            sheet.mergeCells(`${onL}${HEADER_TOP}:${totL}${HEADER_TOP}`);
            botRow.getCell(startCol).value = 'On';
            botRow.getCell(startCol + 1).value = 'Off';
            botRow.getCell(startCol + 2).value = 'Total Hours';
        });

        const totalShiftColLetter = colLetter(totalShiftCol);
        topRow.getCell(totalShiftCol).value = 'Total Pumping hours/ shift';
        sheet.mergeCells(`${totalShiftColLetter}${HEADER_TOP}:${totalShiftColLetter}${HEADER_BOTTOM}`);
        if (DEBUG_EPOCH) {
            const dl = colLetter(debugCol);
            topRow.getCell(debugCol).value = 'DEBUG src epoch / id';
            sheet.mergeCells(`${dl}${HEADER_TOP}:${dl}${HEADER_BOTTOM}`);
        }

        [topRow, botRow].forEach(r => {
            r.font = { bold: true, size: 11, color: { argb: 'FF000000' } };
            r.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
            r.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF00B0F0' } };
            r.height = 24;
            r.eachCell({ includeEmpty: true }, (cell) => {
                cell.border = {
                    top: { style: 'thin', color: { argb: 'FF000000' } },
                    left: { style: 'thin', color: { argb: 'FF000000' } },
                    bottom: { style: 'thin', color: { argb: 'FF000000' } },
                    right: { style: 'thin', color: { argb: 'FF000000' } }
                };
            });
        });

        sheet.getColumn(1).width = 12; // Date
        sheet.getColumn(2).width = 8;  // Shift
        pumpNames.forEach((_, i) => {
            const startCol = FIXED_COLS + i * 3 + 1;
            sheet.getColumn(startCol).width = 8;      // On
            sheet.getColumn(startCol + 1).width = 8;  // Off
            sheet.getColumn(startCol + 2).width = 11; // Total Hours
        });
        sheet.getColumn(totalShiftCol).width = 16;
        if (DEBUG_EPOCH) sheet.getColumn(debugCol).width = 40;

        // --- Data rows ---
        let rowCursor = HEADER_BOTTOM + 1;
        const thinGrey = {
            top: { style: 'thin', color: { argb: 'FFBFBFBF' } },
            left: { style: 'thin', color: { argb: 'FFBFBFBF' } },
            bottom: { style: 'thin', color: { argb: 'FFBFBFBF' } },
            right: { style: 'thin', color: { argb: 'FFBFBFBF' } }
        };

        const pumpTotalSeconds = new Array(pumpNames.length).fill(0);
        let grandTotalSeconds = 0;

        // Green per-day total row: after all shift-groups of ONE date, sum each pump's
        // hours for that whole day (DAY + NIGHT) and the day's grand total.
        const GREEN = 'FF92D050';
        const writeGreenTotalRow = (perPumpSecs, dayGrandSecs) => {
            const gr = sheet.getRow(rowCursor);
            gr.getCell(2).value = 'Total Hrs';
            perPumpSecs.forEach((sec, i) => {
                const totCol = FIXED_COLS + i * 3 + 3;
                gr.getCell(totCol).value = sec > 0 ? formatHoursMinutes(sec) : '';
            });
            gr.getCell(totalShiftCol).value = dayGrandSecs > 0 ? formatHoursMinutes(dayGrandSecs) : '';
            gr.font = { bold: true, color: { argb: 'FFFF0000' } };
            gr.alignment = { vertical: 'middle', horizontal: 'center' };
            gr.eachCell({ includeEmpty: true }, (cell) => {
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GREEN } };
                cell.border = thinGrey;
            });
            rowCursor++;
        };

        let dayPumpSecs = new Array(pumpNames.length).fill(0);
        let dayGrandSecs = 0;
        let dateFirstRow = rowCursor;   // first row of the CURRENT date block (all shifts)
        let currentDateKey = null;
        let currentDateLabel = null;

        for (let gi = 0; gi < sortedGroups.length; gi++) {
            const group = sortedGroups[gi];

            // New calendar date? Flush the previous date's green total + merge its Date cell.
            if (currentDateKey !== null && group.dateKey !== currentDateKey) {
                // Merge the Date column across all rows of the finished date block.
                if (rowCursor - 1 > dateFirstRow) sheet.mergeCells(`A${dateFirstRow}:A${rowCursor - 1}`);
                sheet.getRow(dateFirstRow).getCell(1).value = currentDateLabel;
                writeGreenTotalRow(dayPumpSecs, dayGrandSecs);
                // reset for the new date
                dayPumpSecs = new Array(pumpNames.length).fill(0);
                dayGrandSecs = 0;
                dateFirstRow = rowCursor;
            }
            currentDateKey = group.dateKey;
            currentDateLabel = formatDisplayDate(group.year, group.month, group.day);

            const laneCount = Math.max(1, group.lanes.length);
            for (let li = 0; li < laneCount; li++) {
                const lane = group.lanes[li] || {};
                const row = sheet.getRow(rowCursor);

                row.getCell(2).value = group.shift;

                let shiftTotalSeconds = 0;
                const debugBits = [];
                pumpNames.forEach((name, i) => {
                    const pc = lane[i];
                    const startCol = FIXED_COLS + i * 3 + 1;
                    if (pc) {
                        row.getCell(startCol).value = pc.clockStart;
                        row.getCell(startCol + 1).value = pc.clockEnd;
                        row.getCell(startCol + 2).value = formatHoursMinutes(pc.seconds);
                        if (pc.seconds) {
                            const sec = Number(pc.seconds);
                            shiftTotalSeconds += sec;
                            pumpTotalSeconds[i] += sec;
                            grandTotalSeconds += sec;
                            dayPumpSecs[i] += sec;
                            dayGrandSecs += sec;
                        }
                        if (DEBUG_EPOCH) debugBits.push(`${name}: ON=${pc.srcOnEpoch} OFF=${pc.srcOffEpoch ?? 'null'} #${pc.srcId}`);
                    }
                });
                row.getCell(totalShiftCol).value = shiftTotalSeconds > 0 ? formatHoursMinutes(shiftTotalSeconds) : '';
                row.getCell(totalShiftCol).font = { color: { argb: 'FFFF0000' } };
                if (DEBUG_EPOCH) row.getCell(debugCol).value = debugBits.join(' | ');

                row.alignment = { vertical: 'middle', horizontal: 'center' };
                pumpNames.forEach((_, i) => {
                    const totCol = FIXED_COLS + i * 3 + 3;
                    row.getCell(totCol).font = { color: { argb: 'FFFF0000' } };
                });
                row.eachCell({ includeEmpty: true }, (cell) => { cell.border = thinGrey; });

                rowCursor++;
            }
        }

        // Flush the final date block's green total + merge its Date cell.
        if (sortedGroups.length > 0) {
            if (rowCursor - 1 > dateFirstRow) sheet.mergeCells(`A${dateFirstRow}:A${rowCursor - 1}`);
            sheet.getRow(dateFirstRow).getCell(1).value = currentDateLabel;
            writeGreenTotalRow(dayPumpSecs, dayGrandSecs);
        }

        if (sortedGroups.length > 0) {
            const totalRow = sheet.getRow(rowCursor);
            totalRow.getCell(1).value = 'TOTAL';
            pumpNames.forEach((_, i) => {
                const totCol = FIXED_COLS + i * 3 + 3;
                totalRow.getCell(totCol).value = formatHoursMinutes(pumpTotalSeconds[i]);
            });
            totalRow.getCell(totalShiftCol).value = formatHoursMinutes(grandTotalSeconds);

            totalRow.font = { bold: true, color: { argb: 'FFFF0000' } };
            totalRow.alignment = { vertical: 'middle', horizontal: 'center' };
            totalRow.height = 22;
            totalRow.eachCell({ includeEmpty: true }, (cell) => {
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
                cell.border = {
                    top: { style: 'thin', color: { argb: 'FF000000' } },
                    left: { style: 'thin', color: { argb: 'FF000000' } },
                    bottom: { style: 'thin', color: { argb: 'FF000000' } },
                    right: { style: 'thin', color: { argb: 'FF000000' } }
                };
            });
            sheet.mergeCells(`A${rowCursor}:B${rowCursor}`);
            rowCursor++;
        }

        if (sortedGroups.length === 0) {
            const row = sheet.getRow(rowCursor);
            row.getCell(1).value = 'No sessions found for the selected criteria';
            sheet.mergeCells(`A${rowCursor}:${lastColLetter}${rowCursor}`);
            row.font = { italic: true };
            row.alignment = { vertical: 'middle', horizontal: 'center' };
        }

        const filename = `Pumping_Details_${scope}_${Date.now()}.xlsx`;
        await excel.sendFileToUser(response, filename);

    } catch (error) {
        logger.error("Error generating pump amp sessions report:", error.message);
        response.status(500).send({ error: error.message || "Failed to generate report" });
    }
});

waterPumpingApiRouter.post('/createWaterPumpReadings', authenticateUser, logUserActivity, createWaterPumpReadings);
waterPumpingApiRouter.get('/getWaterPumpConfig', getWaterPumpConfig);
waterPumpingApiRouter.get('/getWaterPumpLatestReadings', getWaterPumpLatestReadings);
waterPumpingApiRouter.get('/getWaterPumpReadings', getWaterPumpReadings);
waterPumpingApiRouter.get('/getWaterpumpSummary', getWaterpumpSummary);
waterPumpingApiRouter.get('/getWaterpumpSummary/v2', getWaterpumpNewSummary);
waterPumpingApiRouter.get('/getWaterpumpAmpSessions', getWaterpumpAmpSessions);
waterPumpingApiRouter.get('/getWaterpumpAmpSessionsReport', downloadWaterpumpAmpSessionsReport);
waterPumpingApiRouter.get('/cacheLatestReadings', cacheWaterPumpLatestReadings);
