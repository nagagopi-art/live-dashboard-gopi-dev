import ExcelJS from 'exceljs';
import { fromZonedTime, toZonedTime } from 'date-fns-tz';
import { getPondFeederHierarchyFromGraph, getSectorPondsFromGraph, getFarmPondsFromGraph } from '../db/feeder-hourly-dispensed-feed-graph.js';
import {
    getPondFeederHourlyDispensedFeedFromDB,
    getPondModeHourlyDispensedFeedFromDB,
} from '../db/feeder-hourly-dispensed-feed-excel.js';
import { getTotalFeedDispensedByModeData } from '../../api/feeder-sensor.js';
import { FEEDER_MODE } from '../../enum.js';

const HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3864' } };
const HEADER_FONT = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
const TOTAL_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' } };
const THIN_BORDER = { style: 'thin', color: { argb: 'FFD0D0D0' } };
const KG = '0.00';

// Plain calendar-date arithmetic on a YYYY-MM-DD label, kept away from Date's
// local-vs-UTC parsing quirks (same helper as api/feeder-issues-source.js).
const addDays = (dateStr, n) => {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

const hhmm = (minutes) => {
    const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
    const mm = String(minutes % 60).padStart(2, '0');
    return `${hh}:${mm}`;
};

// Inclusive list of calendar-date labels from startDate to endDate. Each label
// names a *feeding day*, whose window is resolved by farmDayWindow below.
export const enumerateDates = (startDate, endDate) => {
    const dates = [];
    for (let d = startDate; d <= endDate; d = addDays(d, 1)) {
        dates.push(d);
        if (dates.length > 366) break; // guard against a malformed range
    }
    return dates;
};

// One feeding day as real UTC instants: [date @ resetTime local, (date+1) @ resetTime local).
export const farmDayWindow = (dateStr, timezone, resetTimeMinutes) => ({
    start: fromZonedTime(`${dateStr}T${hhmm(resetTimeMinutes)}:00`, timezone),
    end: fromZonedTime(`${addDays(dateStr, 1)}T${hhmm(resetTimeMinutes)}:00`, timezone),
});

export const feedingDayHourSlots = (resetTimeMinutes) => {
    const slots = [];
    for (let i = 0; i < 24; i += 1) {
        const startMin = (resetTimeMinutes + i * 60) % 1440;
        const endMin = (startMin + 60) % 1440;
        slots.push({ index: i, label: `${hhmm(startMin)}-${hhmm(endMin)}` });
    }
    return slots;
};

const slotIndexFor = (bucketUtc, timezone, resetTimeMinutes) => {
    const local = toZonedTime(bucketUtc, timezone);
    const minutesOfDay = local.getHours() * 60 + local.getMinutes();
    return Math.floor((((minutesOfDay - resetTimeMinutes) % 1440) + 1440) % 1440 / 60);
};

const placeBucket = (bucketValue, timezone, resetTimeMinutes) => {
    const bucket = bucketValue instanceof Date ? bucketValue : new Date(bucketValue);
    const slotIndex = slotIndexFor(bucket, timezone, resetTimeMinutes);
    const dayStart = toZonedTime(new Date(bucket.getTime() - slotIndex * 3600_000), timezone);
    const date = `${dayStart.getFullYear()}-${String(dayStart.getMonth() + 1).padStart(2, '0')}-${String(dayStart.getDate()).padStart(2, '0')}`;
    return { date, slotIndex };
};

const round2 = (n) => Math.round(n * 100) / 100;

// The [rangeStart, rangeEnd) instants covering every feeding day in `dates`.
const rangeFor = (dates, timezone, resetTime) => ({
    rangeStart: farmDayWindow(dates[0], timezone, resetTime).start,
    rangeEnd: farmDayWindow(dates[dates.length - 1], timezone, resetTime).end,
});

const trimEmptyEdges = (hours) => {
    let first = hours.findIndex((h) => h.rawTotal > 0);
    if (first === -1) return [];
    let last = hours.length - 1;
    while (last > first && !(hours[last].rawTotal > 0)) last -= 1;
    return hours.slice(first, last + 1);
};

export const buildFeederHourlyDispensedFeedReport = async ({ pondId, startDate, endDate }) => {
    const hierarchy = await getPondFeederHierarchyFromGraph(pondId);
    if (!hierarchy) return null;

    const { timezone, resetTime, feeders } = hierarchy;
    const dates = enumerateDates(startDate, endDate);
    const slots = feedingDayHourSlots(resetTime);
    const { rangeStart, rangeEnd } = rangeFor(dates, timezone, resetTime);
    const rows = await getPondFeederHourlyDispensedFeedFromDB(pondId, rangeStart, rangeEnd);

    // Bucket the flat rows by feeding-day date + hour slot + feeder.
    const byDate = new Map();
    for (const date of dates) {
        byDate.set(date, slots.map(() => new Map()));
    }
    for (const row of rows) {
        const { date, slotIndex } = placeBucket(row.bucket, timezone, resetTime);
        const daySlots = byDate.get(date);
        if (!daySlots) continue; // outside the requested range
        daySlots[slotIndex].set(row.feederLocationId, row.kg);
    }

    const days = dates.map((date) => {
        const daySlots = byDate.get(date);
        const hours = slots.map((slot) => {
            const perFeeder = daySlots[slot.index];
            const raw = feeders.map((f) => perFeeder.get(f.feederLocationId) ?? 0);
            return {
                label: slot.label,
                values: raw.map(round2),
                total: round2(raw.reduce((a, b) => a + b, 0)),
                rawTotal: raw.reduce((a, b) => a + b, 0),
            };
        });
        return {
            date,
            hours: trimEmptyEdges(hours),
            dayTotal: round2(hours.reduce((a, h) => a + h.rawTotal, 0)),
        };
    });

    return {
        pondId,
        ...hierarchy,
        startDate,
        endDate,
        days,
        columns: feeders.map((f) => `${f.feederLocationName} (kg)`),
    };
};

export const buildModeHourlyDispensedFeedReport = async ({ pondId, startDate, endDate }) => {
    const hierarchy = await getPondFeederHierarchyFromGraph(pondId);
    if (!hierarchy) return null;

    const { timezone, resetTime } = hierarchy;
    const dates = enumerateDates(startDate, endDate);
    const slots = feedingDayHourSlots(resetTime);

    const { rangeStart, rangeEnd } = rangeFor(dates, timezone, resetTime);
    const rows = await getPondModeHourlyDispensedFeedFromDB(pondId, rangeStart, rangeEnd);
    const modes = [...new Set(rows.filter((r) => r.kg > 0).map((r) => r.operationMode))].sort();

    const byDate = new Map();
    for (const date of dates) {
        byDate.set(date, slots.map(() => new Map()));
    }
    for (const row of rows) {
        const { date, slotIndex } = placeBucket(row.bucket, timezone, resetTime);
        const daySlots = byDate.get(date);
        if (!daySlots) continue;
        const cell = daySlots[slotIndex];
        cell.set(row.operationMode, (cell.get(row.operationMode) ?? 0) + row.kg);
    }

    const days = dates.map((date) => {
        const daySlots = byDate.get(date);
        const hours = slots.map((slot) => {
            const perMode = daySlots[slot.index];
            const raw = modes.map((m) => perMode.get(m) ?? 0);
            return {
                label: slot.label,
                values: raw.map(round2),
                total: round2(raw.reduce((a, b) => a + b, 0)),
                rawTotal: raw.reduce((a, b) => a + b, 0),
            };
        });
        return {
            date,
            hours: trimEmptyEdges(hours),
            dayTotal: round2(hours.reduce((a, h) => a + h.rawTotal, 0)),
        };
    });

    return {
        pondId,
        ...hierarchy,
        startDate,
        endDate,
        days,
        modes,
        columns: modes.map((m) => `${m} (kg)`),
    };
};

export const buildSectorReports = async (buildPondReport, { sectorId, startDate, endDate }) => {
    const sector = await getSectorPondsFromGraph(sectorId);
    if (!sector) return null;

    const reports = (await Promise.all(sector.ponds.map(({ pondId }) => buildPondReport({ pondId, startDate, endDate }))))
        .filter(Boolean);
    if (reports.length === 0) return null;

    return { sectorName: sector.sectorName, reports };
};

// v2: resolve ponds from exactly one selector (pondIds, sectorIds, or farmId),
// then build one report per pond. Sector ponds are de-duplicated when the
// same pond is reachable from more than one of the given sectorIds.
export const buildReportsForSelection = async (buildPondReport, { pondIds, sectorIds, farmId, startDate, endDate }) => {
    let pondIdList;
    let label;

    if (farmId) {
        const farm = await getFarmPondsFromGraph(farmId);
        if (!farm) return null;
        pondIdList = farm.ponds.map((p) => p.pondId);
        label = farm.farmName;
    } else if (sectorIds?.length) {
        const sectors = (await Promise.all(sectorIds.map((sectorId) => getSectorPondsFromGraph(sectorId)))).filter(Boolean);
        if (sectors.length === 0) return null;
        const seen = new Set();
        pondIdList = [];
        for (const sector of sectors) {
            for (const { pondId } of sector.ponds) {
                if (!seen.has(pondId)) {
                    seen.add(pondId);
                    pondIdList.push(pondId);
                }
            }
        }
        label = sectors.map((s) => s.sectorName).join('_');
    } else {
        pondIdList = pondIds;
    }

    const reports = (await Promise.all(pondIdList.map((pondId) => buildPondReport({ pondId, startDate, endDate }))))
        .filter(Boolean);
    if (reports.length === 0) return null;

    if (!label) {
        label = reports.length === 1 ? reports[0].pondName : 'Multiple_Ponds';
    }

    return { label, reports };
};

const uniqueSheetName = (name, used) => {
    const base = String(name).replace(/[\\/*?:[\]]/g, ' ').trim().slice(0, 31) || 'Report';
    let candidate = base;
    for (let n = 2; used.has(candidate.toLowerCase()); n += 1) {
        const suffix = ` (${n})`;
        candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    }
    used.add(candidate.toLowerCase());
    return candidate;
};

const styleHeaderCell = (cell) => {
    cell.fill = HEADER_FILL;
    cell.font = HEADER_FONT;
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
};

const addReportSheet = (workbook, report, sheetName) => {
    const { pondName, columns, days, timezone, resetTime } = report;

    const sheet = workbook.addWorksheet(sheetName);

    sheet.columns = [
        { width: 13 },              // Date
        { width: 13 },              // Hour
        { width: 10 },              // Pond
        ...columns.map((c) => ({ width: Math.max(10, Math.min(20, c.length + 2)) })),
        { width: 15 },              // Total Feed / Hour
        { width: 12 },              // Day Feed
    ];

    const headerRow = sheet.addRow([
        'Date', 'Hour', 'Pond',
        ...columns,
        'Total Feed / Hour', 'Day Feed',
    ]);
    headerRow.height = 28;
    headerRow.eachCell(styleHeaderCell);
    sheet.views = [{ state: 'frozen', xSplit: 3, ySplit: 1 }];

    const totalCol = 3 + columns.length + 1;
    const dayFeedCol = totalCol + 1;

    for (const day of days) {
        const firstRowNumber = sheet.rowCount + 1;
        const rendered = day.hours.length > 0
            ? day.hours
            : [{ label: '', values: columns.map(() => null), total: 0 }];

        for (const hour of rendered) {
            const row = sheet.addRow([
                day.date, hour.label, pondName,
                ...hour.values,
                hour.total,
                day.dayTotal,
            ]);
            row.eachCell({ includeEmpty: true }, (cell, col) => {
                cell.border = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
                if (col > 3) {
                    cell.numFmt = KG;
                    cell.alignment = { horizontal: 'right' };
                } else {
                    cell.alignment = { horizontal: 'center' };
                }
            });
            const totalCell = row.getCell(totalCol);
            totalCell.font = { bold: true };
            totalCell.fill = TOTAL_FILL;
        }

        const lastRowNumber = sheet.rowCount;
        if (lastRowNumber > firstRowNumber) {
            sheet.mergeCells(firstRowNumber, 1, lastRowNumber, 1);           // Date
            sheet.mergeCells(firstRowNumber, 3, lastRowNumber, 3);           // Pond
            sheet.mergeCells(firstRowNumber, dayFeedCol, lastRowNumber, dayFeedCol);
        }
        for (const col of [1, 3, dayFeedCol]) {
            const cell = sheet.getCell(firstRowNumber, col);
            cell.alignment = { horizontal: 'center', vertical: 'middle' };
            if (col === dayFeedCol) cell.font = { bold: true };
        }
    }

    // Trailing note so a downstream reader can tell which day convention and
    // timezone produced these numbers without re-deriving it.
    sheet.addRow([]);
    const note = sheet.addRow([
        `Feeding day: ${hhmm(resetTime)} to ${hhmm(resetTime)} next day (${timezone}), from farm resetTime = ${resetTime} min.`,
    ]);
    note.font = { italic: true, size: 9, color: { argb: 'FF666666' } };
};

// One sheet per feeding day listing every pond's hours for that day, grouped
// by sector with a subtotal per sector. Mode columns are the union across all
// ponds, since each pond report only carries the modes it actually dispensed in.
const SECTOR_COL = 1;
const POND_COL = 2;
const LABEL_COLS = 3; // Sector, Pond, Hour

const styleSheetSummaryRow = (row) => {
    row.eachCell({ includeEmpty: true }, (cell, col) => {
        cell.font = { bold: true };
        cell.fill = TOTAL_FILL;
        cell.border = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
        cell.alignment = { horizontal: col > LABEL_COLS ? 'right' : 'center' };
        if (col > LABEL_COLS) cell.numFmt = KG;
    });
};

const groupReportsBySector = (reports) => {
    const bySector = new Map();
    for (const report of reports) {
        const key = report.sectorId || report.sectorName || '';
        if (!bySector.has(key)) bySector.set(key, { sectorName: report.sectorName || '', reports: [] });
        bySector.get(key).reports.push(report);
    }
    return Array.from(bySector.values())
        .sort((a, b) => a.sectorName.localeCompare(b.sectorName, undefined, { numeric: true }));
};

const addDateSheet = (workbook, date, sectors, modes, sheetName) => {
    const sheet = workbook.addWorksheet(sheetName);
    const columns = modes.map((m) => `${m} (kg)`);

    sheet.columns = [
        { width: 16 },              // Sector
        { width: 13 },              // Pond
        { width: 13 },              // Hour
        ...columns.map((c) => ({ width: Math.max(10, Math.min(20, c.length + 2)) })),
        { width: 15 },              // Total Feed / Hour
        { width: 12 },              // Day Feed
    ];

    const headerRow = sheet.addRow(['Sector', 'Pond', 'Hour', ...columns, 'Total Feed / Hour', 'Day Feed']);
    headerRow.height = 28;
    headerRow.eachCell(styleHeaderCell);
    sheet.views = [{ state: 'frozen', xSplit: LABEL_COLS, ySplit: 1 }];

    const totalCol = LABEL_COLS + columns.length + 1;
    const dayFeedCol = totalCol + 1;
    const modeTotals = modes.map(() => 0);
    let grandTotal = 0;

    for (const sector of sectors) {
        const sectorFirstRow = sheet.rowCount + 1;
        const sectorModeTotals = modes.map(() => 0);
        let sectorTotal = 0;

        for (const report of sector.reports) {
            const day = report.days.find((d) => d.date === date);
            const modeIndex = new Map(report.modes.map((m, i) => [m, i]));
            const firstRowNumber = sheet.rowCount + 1;
            const rendered = day && day.hours.length > 0
                ? day.hours
                : [{ label: '', values: [], total: 0 }];

            for (const hour of rendered) {
                const values = modes.map((m) => (modeIndex.has(m) ? hour.values[modeIndex.get(m)] ?? null : null));
                values.forEach((v, i) => { sectorModeTotals[i] += v ?? 0; });
                const row = sheet.addRow([sector.sectorName, report.pondName, hour.label, ...values, hour.total, day?.dayTotal ?? 0]);
                row.eachCell({ includeEmpty: true }, (cell, col) => {
                    cell.border = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
                    if (col > LABEL_COLS) {
                        cell.numFmt = KG;
                        cell.alignment = { horizontal: 'right' };
                    } else {
                        cell.alignment = { horizontal: 'center' };
                    }
                });
                const totalCell = row.getCell(totalCol);
                totalCell.font = { bold: true };
                totalCell.fill = TOTAL_FILL;
            }
            sectorTotal += day?.dayTotal ?? 0;

            const lastRowNumber = sheet.rowCount;
            if (lastRowNumber > firstRowNumber) {
                sheet.mergeCells(firstRowNumber, POND_COL, lastRowNumber, POND_COL);
                sheet.mergeCells(firstRowNumber, dayFeedCol, lastRowNumber, dayFeedCol);
            }
            for (const col of [POND_COL, dayFeedCol]) {
                const cell = sheet.getCell(firstRowNumber, col);
                cell.alignment = { horizontal: 'center', vertical: 'middle' };
                if (col === dayFeedCol) cell.font = { bold: true };
            }
        }

        const sectorLastRow = sheet.rowCount;
        if (sectorLastRow > sectorFirstRow) {
            sheet.mergeCells(sectorFirstRow, SECTOR_COL, sectorLastRow, SECTOR_COL);
        }
        sheet.getCell(sectorFirstRow, SECTOR_COL).alignment = { horizontal: 'center', vertical: 'middle' };

        const subtotalRow = sheet.addRow([`${sector.sectorName} Total`, '', '', ...sectorModeTotals.map(round2), round2(sectorTotal), round2(sectorTotal)]);
        sheet.mergeCells(subtotalRow.number, 1, subtotalRow.number, LABEL_COLS);
        styleSheetSummaryRow(subtotalRow);

        sectorModeTotals.forEach((v, i) => { modeTotals[i] += v; });
        grandTotal += sectorTotal;
    }

    const grandRow = sheet.addRow(['Grand Total', '', '', ...modeTotals.map(round2), round2(grandTotal), round2(grandTotal)]);
    sheet.mergeCells(grandRow.number, 1, grandRow.number, LABEL_COLS);
    styleSheetSummaryRow(grandRow);
    grandRow.eachCell({ includeEmpty: true }, (cell) => { cell.fill = HEADER_FILL; cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }; });

    const { timezone, resetTime } = sectors[0].reports[0];
    sheet.addRow([]);
    const note = sheet.addRow([
        `Feeding day ${date}: ${hhmm(resetTime)} to ${hhmm(resetTime)} next day (${timezone}), from farm resetTime = ${resetTime} min.`,
    ]);
    note.font = { italic: true, size: 9, color: { argb: 'FF666666' } };
};

// Mode-wise reports regrouped as one sheet per date, all ponds (grouped by
// sector) on each sheet.
export const renderModeHourlyDispensedFeedByDateWorkbook = async (reports) => {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'device-live-dashboard';

    const modes = [...new Set(reports.flatMap((r) => r.modes))].sort();
    const sectors = groupReportsBySector(reports);
    const dates = enumerateDates(reports[0].startDate, reports[0].endDate);
    const usedNames = new Set();
    for (const date of dates) {
        addDateSheet(workbook, date, sectors, modes, uniqueSheetName(date, usedNames));
    }

    return workbook.xlsx.writeBuffer();
};

// Day-level manual feed and day total per pond, attached to each report day as
// day.manualFeed / day.dayFeedTotal. Figures are getTotalFeedDispensedByModeData's
// with useHourlyFeed (GET /api/feeder/getTotalFeedDispensedByMode/v2), so the day
// total is the dashboard's -- the pond's adjusted feed when one was entered.
const DAY_TOTALS_CONCURRENCY = 5;

export const attachDayFeedTotals = async (reports, { startDate, endDate, tz = '' }) => {
    for (let i = 0; i < reports.length; i += DAY_TOTALS_CONCURRENCY) {
        const chunk = reports.slice(i, i + DAY_TOTALS_CONCURRENCY);
        const results = await Promise.all(chunk.map((report) => getTotalFeedDispensedByModeData({
            pondId: report.pondId, startDate, endDate, tz, useHourlyFeed: true,
        })));
        results.forEach((rows, idx) => {
            const byDate = new Map(rows.map((row) => [row.date, row]));
            for (const day of chunk[idx].days) {
                const row = byDate.get(day.date);
                const manual = (row?.feedByModes || [])
                    .filter((m) => m.mode === FEEDER_MODE.MANUAL)
                    .reduce((a, m) => a + (Number(m.dispensedFeed) || 0), 0);
                day.manualFeed = round2(manual);
                day.dayFeedTotal = round2(Number(row?.totalFeedDispensed) || 0);
            }
        });
    }
};

// Mode-wise reports flattened onto one filterable sheet: one row per
// pond x feeding day x hour -- Date, Hour, Pond, <hourly mode> kg...,
// Total Feed / Hour -- pond by pond, then day by day, then hour by hour.
// Manual feed is entered per day, not per hour, so it and the day total
// (see attachDayFeedTotals) sit in two cells merged across the pond's rows
// for that day. hydrophone / schedule are always present; any other hourly
// mode in the data is appended after them.
const FLAT_BASE_MODES = [FEEDER_MODE.HYDROPHONE, FEEDER_MODE.SCHEDULE];
const FLAT_LABEL_COLS = 3; // Date, Hour, Pond

export const renderModeHourlyDispensedFeedFlatWorkbook = async (reports) => {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'device-live-dashboard';
    const sheet = workbook.addWorksheet('Hourly Feed');

    const extraModes = [...new Set(reports.flatMap((r) => r.modes))]
        .filter((m) => !FLAT_BASE_MODES.includes(m) && m !== FEEDER_MODE.MANUAL)
        .sort();
    const modes = [...FLAT_BASE_MODES, ...extraModes];
    const columns = modes.map((m) => `${m} (kg)`);

    sheet.columns = [
        { width: 13 },              // Date
        { width: 14 },              // Hour
        { width: 12 },              // Pond
        ...columns.map((c) => ({ width: Math.max(14, Math.min(20, c.length + 4)) })),
        { width: 18 },              // Total Feed / Hour
        { width: 14 },              // Manual (day)
        { width: 16 },              // Day Total Feed
    ];

    const headerRow = sheet.addRow(['Date', 'Hour', 'Pond', ...columns, 'Total Feed / Hour', 'manual (kg)', 'Day Total Feed (kg)']);
    headerRow.height = 28;
    headerRow.eachCell(styleHeaderCell);
    sheet.views = [{ state: 'frozen', xSplit: FLAT_LABEL_COLS, ySplit: 1 }];
    const totalCol = FLAT_LABEL_COLS + columns.length + 1;
    const manualCol = totalCol + 1;
    const dayTotalCol = manualCol + 1;

    const sorted = [...reports].sort((a, b) => String(a.pondName).localeCompare(String(b.pondName), undefined, { numeric: true }));
    for (const report of sorted) {
        const modeIndex = new Map(report.modes.map((m, i) => [m, i]));
        for (const day of report.days) {
            const manualFeed = day.manualFeed ?? 0;
            const dayFeedTotal = day.dayFeedTotal ?? day.dayTotal;
            // A day fed only by hand has no hourly rows but still gets one row.
            const rendered = day.hours.length > 0
                ? day.hours
                : (manualFeed > 0 || dayFeedTotal > 0 ? [{ label: '', values: [], total: 0 }] : []);
            if (rendered.length === 0) continue;

            const firstRowNumber = sheet.rowCount + 1;
            for (const hour of rendered) {
                const values = modes.map((m) => (modeIndex.has(m) ? hour.values[modeIndex.get(m)] ?? 0 : 0));
                const row = sheet.addRow([day.date, hour.label, report.pondName, ...values, hour.total, manualFeed, dayFeedTotal]);
                row.eachCell({ includeEmpty: true }, (cell, col) => {
                    cell.border = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
                    if (col > FLAT_LABEL_COLS) {
                        cell.numFmt = KG;
                        cell.alignment = { horizontal: 'right' };
                    } else {
                        cell.alignment = { horizontal: 'center' };
                    }
                });
                const totalCell = row.getCell(totalCol);
                totalCell.font = { bold: true };
                totalCell.fill = TOTAL_FILL;
            }

            const lastRowNumber = sheet.rowCount;
            for (const col of [manualCol, dayTotalCol]) {
                if (lastRowNumber > firstRowNumber) sheet.mergeCells(firstRowNumber, col, lastRowNumber, col);
                const cell = sheet.getCell(firstRowNumber, col);
                cell.alignment = { horizontal: 'center', vertical: 'middle' };
                if (col === dayTotalCol) {
                    cell.font = { bold: true };
                    cell.fill = TOTAL_FILL;
                }
            }
        }
    }

    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: dayTotalCol } };

    return workbook.xlsx.writeBuffer();
};

export const renderFeederHourlyDispensedFeedWorkbook = async (reportOrReports) => {
    const reports = Array.isArray(reportOrReports) ? reportOrReports : [reportOrReports];

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'device-live-dashboard';
    const usedNames = new Set();
    for (const report of reports) {
        addReportSheet(workbook, report, uniqueSheetName(report.pondName, usedNames));
    }

    return workbook.xlsx.writeBuffer();
};
