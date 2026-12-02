import ExcelJS from 'exceljs';
import { getPondsGroupedBySectorFromGraph } from '../db/feeder-hourly-dispensed-feed-graph.js';
import { getDailyDispensedFeedByPondsFromDB } from '../db/feeder-total-dispensed-feed.js';
import { getPondDailyFeedByPondIdsFromDB } from '../db/pond-daily-feed.js';
import { enumerateDates } from './feeder-hourly-dispensed-feed-report.js';
import { getTotalFeedDispensedByModeData } from '../../api/feeder-sensor.js';
import { FEEDER_MODE } from '../../enum.js';

const HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3864' } };
const HEADER_FONT = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
const TOTAL_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' } };
const THIN_BORDER = { style: 'thin', color: { argb: 'FFD0D0D0' } };
const KG = '0.0';

// Floor to one decimal place (2.39 -> 2.3). The epsilon keeps float noise
// such as 2.3 * 10 = 22.999999999999996 from flooring a whole step down.
const floor1 = (n) => Math.floor(n * 10 + 1e-9) / 10;

// One row per pond, with one column per calendar date in [startDate, endDate]
// plus a range total, grouped by sector (whichever selector --
// pondIds/sectorIds/farmId -- resolved the ponds). Ponds/dates with no rows
// still show up, at 0, so every pond has the same date columns.
export const buildTotalDispensedFeedReport = async ({ pondIds, sectorIds, farmId, startDate, endDate }) => {
    const grouped = await getPondsGroupedBySectorFromGraph({ pondIds, sectorIds, farmId });
    if (!grouped) return null;

    const dates = enumerateDates(startDate, endDate);
    const allPondIds = grouped.sectors.flatMap((s) => s.ponds.map((p) => p.pondId));
    const [rows, adjustedRows] = await Promise.all([
        getDailyDispensedFeedByPondsFromDB(allPondIds, startDate, endDate),
        getPondDailyFeedByPondIdsFromDB(allPondIds, startDate, endDate),
    ]);

    const byPond = new Map();
    const setDay = (pondId, date, value) => {
        if (!byPond.has(pondId)) byPond.set(pondId, new Map());
        byPond.get(pondId).set(date, value);
    };
    for (const row of rows) {
        setDay(row.pondId, row.date, Number(row.totalDispensedFeed) || 0);
    }
    // A manual/adjusted feed for a pond+date replaces the feeder figure, same
    // as getTotalFeedDispensedByMode / getTotalCumulativeFeed do for the dashboard.
    for (const row of adjustedRows) {
        if (row.adjustedFeed == null) continue;
        setDay(row.pondId, row.date, Number(row.adjustedFeed) || 0);
    }

    const dateTotals = dates.map(() => 0);
    let grandTotal = 0;
    const sectors = grouped.sectors.map((sector) => {
        const sectorDateTotals = dates.map(() => 0);
        let sectorTotal = 0;
        const ponds = sector.ponds.map((pond) => {
            const dayMap = byPond.get(pond.pondId);
            const days = dates.map((date, i) => {
                const value = floor1(dayMap?.get(date) ?? 0);
                sectorDateTotals[i] += value;
                dateTotals[i] += value;
                return value;
            });
            const totalDispensedFeed = floor1(days.reduce((a, b) => a + b, 0));
            sectorTotal += totalDispensedFeed;
            return { ...pond, days, totalDispensedFeed };
        });
        sectorTotal = floor1(sectorTotal);
        grandTotal += sectorTotal;
        return { ...sector, ponds, sectorDateTotals: sectorDateTotals.map(floor1), sectorTotal };
    });

    return {
        farmName: grouped.farmName,
        startDate,
        endDate,
        dates,
        sectors,
        dateTotals: dateTotals.map(floor1),
        grandTotal: floor1(grandTotal),
    };
};

const styleHeaderCell = (cell) => {
    cell.fill = HEADER_FILL;
    cell.font = HEADER_FONT;
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
};

const styleDataCell = (cell, { right = false } = {}) => {
    cell.border = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
    cell.alignment = { horizontal: right ? 'right' : 'left', vertical: 'middle' };
    if (right) cell.numFmt = KG;
};

const styleSummaryRow = (row, totalCol) => {
    row.eachCell((cell, col) => {
        cell.font = { bold: true };
        cell.fill = TOTAL_FILL;
        cell.border = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
        if (col >= 4 && col <= totalCol) {
            cell.numFmt = KG;
            cell.alignment = { horizontal: 'right' };
        }
    });
};

export const renderTotalDispensedFeedWorkbook = async (report) => {
    const { farmName, startDate, endDate, dates, sectors, dateTotals, grandTotal } = report;

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'device-live-dashboard';
    const sheet = workbook.addWorksheet('Total Dispensed Feed');

    const totalCol = 3 + dates.length + 1;

    sheet.columns = [
        { width: 8 },   // Sl No
        { width: 20 },  // Sector
        { width: 20 },  // Pond
        ...dates.map(() => ({ width: 12 })),
        { width: 16 },  // Total Dispensed Feed (kg)
    ];

    const titleRow = sheet.addRow([`Total Dispensed Feed${farmName ? ` - ${farmName}` : ''} (${startDate} to ${endDate})`]);
    sheet.mergeCells(titleRow.number, 1, titleRow.number, totalCol);
    titleRow.font = { bold: true, size: 12 };
    titleRow.height = 24;

    const headerRow = sheet.addRow(['#', 'Sector', 'Pond', ...dates, 'Total Dispensed Feed (kg)']);
    headerRow.height = 26;
    headerRow.eachCell(styleHeaderCell);
    sheet.views = [{ state: 'frozen', xSplit: 3, ySplit: 2 }];

    let slNo = 1;
    for (const sector of sectors) {
        const sectorFirstRow = sheet.rowCount + 1;
        for (const pond of sector.ponds) {
            const row = sheet.addRow([slNo, sector.sectorName, pond.pondName, ...pond.days, pond.totalDispensedFeed]);
            styleDataCell(row.getCell(1));
            row.getCell(1).alignment = { horizontal: 'center' };
            styleDataCell(row.getCell(2));
            styleDataCell(row.getCell(3));
            for (let col = 4; col <= totalCol; col += 1) {
                styleDataCell(row.getCell(col), { right: true });
            }
            row.getCell(totalCol).font = { bold: true };
            slNo += 1;
        }
        const sectorLastRow = sheet.rowCount;
        if (sectorLastRow > sectorFirstRow) {
            sheet.mergeCells(sectorFirstRow, 2, sectorLastRow, 2);
            sheet.getCell(sectorFirstRow, 2).alignment = { horizontal: 'left', vertical: 'middle' };
        }

        const subtotalRow = sheet.addRow(['', `${sector.sectorName} Total`, '', ...sector.sectorDateTotals, sector.sectorTotal]);
        sheet.mergeCells(subtotalRow.number, 2, subtotalRow.number, 3);
        styleSummaryRow(subtotalRow, totalCol);
    }

    const grandRow = sheet.addRow(['', 'Grand Total', '', ...dateTotals, grandTotal]);
    sheet.mergeCells(grandRow.number, 2, grandRow.number, 3);
    styleSummaryRow(grandRow, totalCol);
    grandRow.eachCell((cell) => { cell.fill = HEADER_FILL; cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }; });

    return workbook.xlsx.writeBuffer();
};

// Column order for the mode-wise workbook; any mode not listed here (new
// modes, aquabot variants) is appended after these in first-seen order.
const MODE_COLUMNS = [
    { mode: FEEDER_MODE.SCHEDULE, label: 'Schedule' },
    { mode: FEEDER_MODE.HYDROPHONE, label: 'Hydrophone' },
    { mode: FEEDER_MODE.CHECKTRAY, label: 'Check Tray' },
    { mode: FEEDER_MODE.MANUAL, label: 'Manual' },
    { mode: FEEDER_MODE.TRUCK_FEED, label: 'Truck Feed' },
    { mode: 'aquabot', label: 'AquaBot' },
];
const POND_FETCH_CONCURRENCY = 5;

// Same selector + sector grouping as buildTotalDispensedFeedReport, but one
// entry per date, each pond split by mode. Feed figures are
// getTotalFeedDispensedByModeData's (GET /api/feeder/getTotalFeedDispensedByMode):
// per-mode dispensedFeed, and totalFeedDispensed as the day total -- which is
// the pond's adjusted feed when one was entered, so it can differ from the
// sum of the mode columns on those days.
export const buildModewiseTotalDispensedFeedReport = async ({ pondIds, sectorIds, farmId, startDate, endDate, tz }) => {
    const grouped = await getPondsGroupedBySectorFromGraph({ pondIds, sectorIds, farmId });
    if (!grouped) return null;

    const dates = enumerateDates(startDate, endDate);
    const allPondIds = grouped.sectors.flatMap((s) => s.ponds.map((p) => p.pondId));

    // Per pond, so a pondIds/sectorIds selection doesn't pay for the whole farm.
    const byPondDate = new Map(); // `${pondId}_${date}` -> { modes: Map(mode -> kg), total }
    for (let i = 0; i < allPondIds.length; i += POND_FETCH_CONCURRENCY) {
        const chunk = allPondIds.slice(i, i + POND_FETCH_CONCURRENCY);
        const results = await Promise.all(chunk.map((pondId) => getTotalFeedDispensedByModeData({ pondId, startDate, endDate, tz })));
        results.forEach((rows, idx) => {
            for (const row of rows) {
                const pondId = row.pondId || chunk[idx];
                const modes = new Map();
                for (const m of row.feedByModes || []) {
                    modes.set(m.mode, (modes.get(m.mode) || 0) + (Number(m.dispensedFeed) || 0));
                }
                byPondDate.set(`${pondId}_${row.date}`, { modes, total: Number(row.totalFeedDispensed) || 0 });
            }
        });
    }

    const seenModes = new Set();
    for (const entry of byPondDate.values()) {
        for (const mode of entry.modes.keys()) seenModes.add(mode);
    }
    const modeColumns = [
        ...MODE_COLUMNS.filter((c) => seenModes.has(c.mode)),
        ...[...seenModes].filter((m) => !MODE_COLUMNS.some((c) => c.mode === m)).map((m) => ({ mode: m, label: m })),
    ];

    const days = dates.map((date) => {
        const dayModeTotals = modeColumns.map(() => 0);
        let dayTotal = 0;
        const sectors = grouped.sectors.map((sector) => {
            const sectorModeTotals = modeColumns.map(() => 0);
            let sectorTotal = 0;
            const ponds = sector.ponds.map((pond) => {
                const entry = byPondDate.get(`${pond.pondId}_${date}`);
                const modes = modeColumns.map((c, i) => {
                    const value = floor1(entry?.modes.get(c.mode) ?? 0);
                    sectorModeTotals[i] += value;
                    dayModeTotals[i] += value;
                    return value;
                });
                const totalDispensedFeed = floor1(entry?.total ?? 0);
                sectorTotal += totalDispensedFeed;
                return { ...pond, modes, totalDispensedFeed };
            });
            sectorTotal = floor1(sectorTotal);
            dayTotal += sectorTotal;
            return { ...sector, ponds, sectorModeTotals: sectorModeTotals.map(floor1), sectorTotal };
        });
        return { date, sectors, dayModeTotals: dayModeTotals.map(floor1), dayTotal: floor1(dayTotal) };
    });

    return { farmName: grouped.farmName, startDate, endDate, modeColumns, days };
};

// One sheet per date: # | Sector | Pond | <mode columns> | Total, with sector
// subtotals and a day grand total, styled like renderTotalDispensedFeedWorkbook.
export const renderModewiseTotalDispensedFeedWorkbook = async (report) => {
    const { farmName, modeColumns, days } = report;

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'device-live-dashboard';
    const totalCol = 3 + modeColumns.length + 1;

    for (const day of days) {
        const sheet = workbook.addWorksheet(day.date);
        sheet.columns = [
            { width: 8 },   // Sl No
            { width: 20 },  // Sector
            { width: 20 },  // Pond
            ...modeColumns.map(() => ({ width: 14 })),
            { width: 16 },  // Total Dispensed Feed (kg)
        ];

        const titleRow = sheet.addRow([`Mode-wise Dispensed Feed${farmName ? ` - ${farmName}` : ''} (${day.date})`]);
        sheet.mergeCells(titleRow.number, 1, titleRow.number, totalCol);
        titleRow.font = { bold: true, size: 12 };
        titleRow.height = 24;

        const headerRow = sheet.addRow(['#', 'Sector', 'Pond', ...modeColumns.map((c) => `${c.label} (kg)`), 'Total Dispensed Feed (kg)']);
        headerRow.height = 26;
        headerRow.eachCell(styleHeaderCell);
        sheet.views = [{ state: 'frozen', xSplit: 3, ySplit: 2 }];

        let slNo = 1;
        for (const sector of day.sectors) {
            const sectorFirstRow = sheet.rowCount + 1;
            for (const pond of sector.ponds) {
                const row = sheet.addRow([slNo, sector.sectorName, pond.pondName, ...pond.modes, pond.totalDispensedFeed]);
                styleDataCell(row.getCell(1));
                row.getCell(1).alignment = { horizontal: 'center' };
                styleDataCell(row.getCell(2));
                styleDataCell(row.getCell(3));
                for (let col = 4; col <= totalCol; col += 1) {
                    styleDataCell(row.getCell(col), { right: true });
                }
                row.getCell(totalCol).font = { bold: true };
                slNo += 1;
            }
            const sectorLastRow = sheet.rowCount;
            if (sectorLastRow > sectorFirstRow) {
                sheet.mergeCells(sectorFirstRow, 2, sectorLastRow, 2);
                sheet.getCell(sectorFirstRow, 2).alignment = { horizontal: 'left', vertical: 'middle' };
            }

            const subtotalRow = sheet.addRow(['', `${sector.sectorName} Total`, '', ...sector.sectorModeTotals, sector.sectorTotal]);
            sheet.mergeCells(subtotalRow.number, 2, subtotalRow.number, 3);
            styleSummaryRow(subtotalRow, totalCol);
        }

        const grandRow = sheet.addRow(['', 'Grand Total', '', ...day.dayModeTotals, day.dayTotal]);
        sheet.mergeCells(grandRow.number, 2, grandRow.number, 3);
        styleSummaryRow(grandRow, totalCol);
        grandRow.eachCell((cell) => { cell.fill = HEADER_FILL; cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }; });
    }

    return workbook.xlsx.writeBuffer();
};
