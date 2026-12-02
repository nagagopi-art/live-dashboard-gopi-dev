import ExcelJS from 'exceljs';

// Column definitions for the pond mortality report. `key` matches the fields
// produced by getPondMortalityExcelData; `runtime` flags the computed columns.
// `agg` controls the bottom Total row: 'sum' (counts/weights), 'avg' (rates), or
// undefined (label columns stay blank in the Total row).
const COLUMNS = [
    { header: 'Pond',                     key: 'pondName',        width: 12 },
    { header: 'Hectares',                 key: 'hectares',        width: 10, fmt: '#,##0.0000' },
    { header: 'Stocking',                 key: 'stocking',        width: 12, fmt: '#,##0', agg: 'sum' },
    { header: 'Observation Date',         key: 'observationDate', width: 16 },
    { header: 'DOC',                      key: 'doc',             width: 8 },
    { header: 'ABW',                      key: 'abw',             width: 10, fmt: '#,##0.0000', agg: 'avg' },
    { header: 'FCR',                      key: 'fcr',             width: 8,  fmt: '#,##0.0000', agg: 'avg' },
    { header: 'Total Feed',               key: 'totalFeed',       width: 12, fmt: '#,##0.0000', agg: 'sum' },
    { header: 'BM',                       key: 'bm',              width: 12, fmt: '#,##0.0000', agg: 'sum' },
    { header: 'Survival (Pcs)',           key: 'survivalPcs',     width: 14, fmt: '#,##0', agg: 'sum' },
    { header: 'Dead pcs',                 key: 'deadPieceCount',  width: 12, fmt: '#,##0.0000', agg: 'sum' },
    { header: 'Check tray/outlet pcs',    key: 'checktrayCount',  width: 18, fmt: '#,##0', agg: 'sum' },
    { header: 'Total Dead pcs',           key: 'totalDeadPiece',  width: 14, fmt: '#,##0.0000', agg: 'sum' },
    { header: 'Shrimp Weight',            key: 'shrimpWeight',    width: 14, fmt: '#,##0.0000', agg: 'sum' },
    { header: 'Cum. Dead pcs till today', key: 'cumDeadPiece',    width: 20, fmt: '#,##0.0000', runtime: true, agg: 'sum' },
    { header: 'EMS Mortality %',          key: 'emsMortalityPct', width: 16, fmt: '#,##0.0000', runtime: true, agg: 'avg' },
    { header: 'Est. Biomass loss',        key: 'estBiomassLoss',  width: 16, fmt: '#,##0.0000', runtime: true, agg: 'sum' },
    { header: 'Est. Cum. Biomass Loss',   key: 'estCumBiomassLoss', width: 20, fmt: '#,##0.0000', runtime: true, agg: 'sum' },
    { header: 'DO AM',                    key: 'doAM',            width: 10, fmt: '#,##0.0000', agg: 'avg' },
    { header: 'DO PM',                    key: 'doPM',            width: 10, fmt: '#,##0.0000', agg: 'avg' },
    { header: 'Temp AM',                  key: 'tempAM',          width: 10, fmt: '#,##0.0000', agg: 'avg' },
    { header: 'Temp PM',                  key: 'tempPM',          width: 10, fmt: '#,##0.0000', agg: 'avg' },
];

// Renders the pond-mortality table (title + header + data rows + Total row) onto the
// given worksheet. If rows is empty, writes a "No data" message instead. Shared by the
// single-sheet and per-date (multi-sheet) generators.
const renderMortalitySheet = (ws, rows, { title, emptyMessage = 'No data for this date' }) => {
    const lastCol = COLUMNS.length;

    // Title row
    ws.mergeCells(1, 1, 1, lastCol);
    ws.getCell('A1').value = title;
    ws.getCell('A1').font = { bold: true, size: 13, color: { argb: 'FF2E75B6' } };
    ws.getCell('A1').alignment = { horizontal: 'left', vertical: 'middle' };

    if (!rows || rows.length === 0) {
        ws.mergeCells(2, 1, 2, lastCol);
        const msg = ws.getCell('A2');
        msg.value = emptyMessage;
        msg.font = { italic: true, color: { argb: 'FF808080' } };
        msg.alignment = { horizontal: 'center', vertical: 'middle' };
        ws.getRow(2).height = 24;
        return;
    }

    // Header row
    const headerRow = ws.getRow(2);
    COLUMNS.forEach((col, i) => {
        const cell = headerRow.getCell(i + 1);
        cell.value = col.header;
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: col.runtime ? 'FFC55A11' : 'FF2E75B6' } };
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        cell.border = { top: { style: 'thin' }, left: { style: 'thin' }, right: { style: 'thin' }, bottom: { style: 'thin' } };
    });
    headerRow.height = 30;

    // Data rows
    rows.forEach((r, idx) => {
        const values = COLUMNS.map(c => r[c.key]);
        const dataRow = ws.addRow(values);
        dataRow.eachCell((cell, colNumber) => {
            const col = COLUMNS[colNumber - 1];
            cell.border = { top: { style: 'thin', color: { argb: 'FFD3D3D3' } }, left: { style: 'thin', color: { argb: 'FFD3D3D3' } }, right: { style: 'thin', color: { argb: 'FFD3D3D3' } }, bottom: { style: 'thin', color: { argb: 'FFD3D3D3' } } };
            cell.alignment = { horizontal: colNumber === 1 ? 'left' : 'center', vertical: 'middle' };
            if (col.fmt && typeof cell.value === 'number') cell.numFmt = col.fmt;
            if (idx % 2 === 0) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFAFAFA' } };
        });
    });

    // Total row: SUM count/weight columns, AVERAGE rate columns, blank labels.
    ws.addRow([]); // spacer
    const totalRow = ws.addRow([]); // create the row, then set each cell by index so
                                    // null/blank totals don't shift other columns.
    COLUMNS.forEach((col, i) => {
        const cell = totalRow.getCell(i + 1);
        if (i === 0) {
            cell.value = 'Total';
        } else if (col.agg === 'sum') {
            cell.value = rows.reduce((s, r) => s + (Number(r[col.key]) || 0), 0);
        } else if (col.agg === 'avg') {
            const vals = rows.map(r => Number(r[col.key]) || 0).filter(v => v !== 0);
            cell.value = vals.length ? vals.reduce((s, v) => s + v, 0) / vals.length : 0;
        }
        // label columns (no agg) keep an empty value but still get styled below.
        cell.font = { bold: true };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFCE4D6' } };
        cell.alignment = { horizontal: i === 0 ? 'left' : 'center', vertical: 'middle' };
        cell.border = { top: { style: 'medium', color: { argb: 'FF2E75B6' } }, left: { style: 'thin', color: { argb: 'FFD3D3D3' } }, right: { style: 'thin', color: { argb: 'FFD3D3D3' } }, bottom: { style: 'medium', color: { argb: 'FF2E75B6' } } };
        if (col.fmt && typeof cell.value === 'number') cell.numFmt = col.fmt;
    });

    COLUMNS.forEach((col, i) => { ws.getColumn(i + 1).width = col.width; });
};

export const generatePondMortalityExcel = async (rows, { farmName = 'Farm', startDate, endDate } = {}) => {
    const workbook = new ExcelJS.Workbook();
    const ws = workbook.addWorksheet('Pond Mortality');
    renderMortalitySheet(ws, rows, { title: `Pond Mortality Report | Farm: ${farmName} | ${startDate} to ${endDate}` });
    return await workbook.xlsx.writeBuffer();
};

// One worksheet PER DATE. `dateData` = [{ date, rows }] from getPondMortalityExcelDataByDate.
// Each sheet is tab-named by its date; empty dates show a "No data for this date" message.
export const generatePondMortalityExcelByDate = async (dateData, { farmName = 'Farm' } = {}) => {
    const workbook = new ExcelJS.Workbook();
    // Excel sheet names can't contain : \ / ? * [ ] and max 31 chars. Dates are safe.
    for (const { date, rows } of dateData) {
        const ws = workbook.addWorksheet(String(date).slice(0, 31));
        renderMortalitySheet(ws, rows, {
            title: `Pond Mortality | Farm: ${farmName} | ${date}`,
            emptyMessage: `No data for ${date}`,
        });
    }
    if (dateData.length === 0) {
        const ws = workbook.addWorksheet('No dates');
        renderMortalitySheet(ws, [], { title: `Pond Mortality | Farm: ${farmName}`, emptyMessage: 'No dates in range' });
    }
    return await workbook.xlsx.writeBuffer();
};

// Heatmap color for a daily dead-piece cell: green (low) -> yellow -> orange (high),
// scaled against the sheet's max daily value. 0 stays green.
const heatColor = (value, max) => {
    if (!max || value <= 0) return 'FFC6EFCE';      // green (none)
    const t = Math.min(1, value / max);
    if (t < 0.5) return 'FFC6EFCE';                 // low  -> green
    if (t < 0.8) return 'FFFFEB9C';                 // mid  -> yellow
    return 'FFF4B084';                              // high -> orange
};

// Formats a 'YYYY-MM-DD' date string as 'DD-Mon' for the column header.
const shortDate = (iso) => {
    const [y, m, d] = iso.split('-');
    const mon = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(m) - 1] || m;
    return `${d}-${mon}`;
};

// Builds the "Daily Mortality" date-grid Excel: rows = ponds; fixed columns
// Pond / Stocking qty / DOC; one column per date (that day's dead pieces, heat-shaded);
// final column Cum. Mort %. `data` is the shape returned by getDailyMortalityGridData.
export const generateDailyMortalityGridExcel = async (data, { farmName = 'Farm', startDate, endDate } = {}) => {
    const { dates, rows } = data;
    const workbook = new ExcelJS.Workbook();
    const ws = workbook.addWorksheet('Daily Mortality');

    const fixed = ['Pond', 'Stocking qty', 'DOC'];
    const totalCols = fixed.length + dates.length + 1; // + Cum. Mort %

    // Title
    ws.mergeCells(1, 1, 1, totalCols);
    ws.getCell('A1').value = `Daily Mortality | Farm: ${farmName} | ${startDate} to ${endDate}`;
    ws.getCell('A1').font = { bold: true, size: 13, color: { argb: 'FFFFFFFF' } };
    ws.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E79' } };
    ws.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' };
    ws.getRow(1).height = 22;

    // No ponds have data in the whole range -> a single "No data" message.
    if (!rows || rows.length === 0) {
        ws.mergeCells(2, 1, 2, totalCols);
        const msg = ws.getCell('A2');
        msg.value = `No data for ${startDate} to ${endDate}`;
        msg.font = { italic: true, color: { argb: 'FF808080' } };
        msg.alignment = { horizontal: 'center', vertical: 'middle' };
        ws.getRow(2).height = 24;
        ws.getColumn(1).width = 40;
        return await workbook.xlsx.writeBuffer();
    }

    // Header
    const headers = [...fixed, ...dates.map(shortDate), 'Cum. Mort %'];
    const headerRow = ws.getRow(2);
    headers.forEach((h, i) => {
        const cell = headerRow.getCell(i + 1);
        cell.value = h;
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2E75B6' } };
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        cell.border = { top: { style: 'thin' }, left: { style: 'thin' }, right: { style: 'thin' }, bottom: { style: 'thin' } };
    });
    headerRow.height = 22;

    // Max daily value across the sheet, for heatmap scaling.
    let maxDaily = 0;
    for (const r of rows) for (const dt of dates) maxDaily = Math.max(maxDaily, r.daily[dt] || 0);

    // Data rows
    rows.forEach((r) => {
        const values = [r.pondName, r.stocking, r.doc, ...dates.map(dt => r.daily[dt] || 0), r.cumMortalityPct];
        const dataRow = ws.addRow(values);
        dataRow.eachCell((cell, colNumber) => {
            cell.border = { top: { style: 'thin', color: { argb: 'FFD3D3D3' } }, left: { style: 'thin', color: { argb: 'FFD3D3D3' } }, right: { style: 'thin', color: { argb: 'FFD3D3D3' } }, bottom: { style: 'thin', color: { argb: 'FFD3D3D3' } } };
            cell.alignment = { horizontal: colNumber === 1 ? 'left' : 'center', vertical: 'middle' };
            const dateIdx = colNumber - fixed.length - 1; // 0-based into dates[]
            if (colNumber === 1) {
                cell.font = { bold: true };
            } else if (colNumber === 2) {
                cell.numFmt = '#,##0'; // stocking
            } else if (dateIdx >= 0 && dateIdx < dates.length) {
                cell.numFmt = '#,##0';
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: heatColor(cell.value, maxDaily) } };
            } else if (colNumber === totalCols) {
                cell.numFmt = '#,##0.00"%"'; // Cum. Mort %
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDDEBF7' } };
                cell.font = { bold: true };
            }
        });
    });

    // Column widths
    ws.getColumn(1).width = 12;               // Pond
    ws.getColumn(2).width = 12;               // Stocking
    ws.getColumn(3).width = 8;                // DOC
    for (let i = 0; i < dates.length; i++) ws.getColumn(fixed.length + 1 + i).width = 9;
    ws.getColumn(totalCols).width = 12;       // Cum. Mort %

    return await workbook.xlsx.writeBuffer();
};
