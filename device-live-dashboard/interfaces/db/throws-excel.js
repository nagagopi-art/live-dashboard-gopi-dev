import ExcelJS from 'exceljs';

// throw_weight is stored in kg; the report shows weights in grams.
const kgToGrams = (kg) => (kg === null || kg === undefined ? null : Number((Number(kg) * 1000).toFixed(2)));

// Survival is shown as a whole percentage. The diff is taken from the rounded values so
// SR - Previous SR in the sheet always equals the Diff column.
const roundOrNull = (value) => (value === null || value === undefined ? null : Math.round(Number(value)));
const srDiffRounded = (row) => (row.previousSr === null || row.previousSr === undefined
    ? null
    : roundOrNull(row.sr) - roundOrNull(row.previousSr));

const LEADING_COLUMNS = [
    { header: 'Pond',          key: 'pondName',     width: 10 },
    { header: 'Sampling Date', key: 'samplingDate', width: 14 },
    { header: 'DOC (days)',    key: 'doc',          width: 9,  fmt: '#,##0' },
    { header: 'Stocking (pcs)', key: 'stocking',    width: 14, fmt: '#,##0' },
    { header: 'SD (psm)',      key: 'sdPsm',        width: 9,  fmt: '#,##0' },
];

const MIDDLE_COLUMNS = [
    { header: 'Total Number (pcs)', key: 'totalNumber', width: 14, fmt: '#,##0' },
];

const TRAILING_COLUMNS = [
    { header: 'Total Weight (g)',        width: 15, pick: (row) => kgToGrams(row.totalWeight) },
    { header: 'ABW (g)',                 key: 'abw',          width: 9,  fmt: '#,##0.00', bold: true },
    { header: 'Previous ABW (g)',        key: 'previousAbw',  width: 14, fmt: '#,##0.00' },
    { header: 'Diff (g)',                key: 'abwDiff',      width: 9,  fmt: '#,##0.00' },
    { header: 'Cast Net (m²)',           key: 'castNetArea',  width: 11, fmt: '#,##0' },
    // The area every pond-area figure (pop count, SR, Exp BM) is calculated from:
    // Stocking.hectares x 10,000, or the pond's acres when the Stocking has no hectares.
    { header: 'Pond Area (m²)',          key: 'pondAreaSqM',  width: 13, fmt: '#,##0' },
    { header: 'Pcs_m2 (pcs/m²)',         key: 'piecesPerSqM', width: 12, fmt: '#,##0.00' },
    { header: 'Number of animals (pcs)', key: 'popCount',     width: 17, fmt: '#,##0' },
    { header: 'SR (%)',                  width: 9,  fmt: '#,##0', bold: true, pick: (row) => roundOrNull(row.sr) },
    { header: 'Previous SR (%)',         width: 13, fmt: '#,##0', pick: (row) => roundOrNull(row.previousSr) },
    { header: 'Diff (%)',                width: 9,  fmt: '#,##0', pick: srDiffRounded },
    { header: 'Exp BM (kg)',             key: 'expBM',        width: 12, fmt: '#,##0' },
];

// Each throw is a group of three columns under a merged "Throw N" heading:
// Location (text, per pond) | Count | Weight. Then Total Number, followed by
// Total Weight (first of TRAILING_COLUMNS).
const buildColumns = (maxThrows) => {
    const throwCols = Array.from({ length: maxThrows }, (_, i) => {
        const group = `Throw ${i + 1}`;
        return [
            { group, header: 'Location',    width: 13, text: true, pick: (row) => row.locations?.[i] ?? null },
            { group, header: 'Count (pcs)', width: 10, fmt: '#,##0', pick: (row) => row.counts[i] },
            { group, header: 'Weight (g)',  width: 11, pick: (row) => kgToGrams(row.weights[i]) },
        ];
    }).flat();
    return [...LEADING_COLUMNS, ...throwCols, ...MIDDLE_COLUMNS, ...TRAILING_COLUMNS];
};

const HEADER_FILL = 'FF2E75B6';
const BORDER = { style: 'thin', color: { argb: 'FFBFBFBF' } };
// Row 1 title, rows 2-3 the two-level header, data from row 4.
const HEADER_TOP = 2;
const HEADER_BOTTOM = 3;
const FIRST_DATA_ROW = 4;

const styleHeaderCell = (cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_FILL } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = { top: BORDER, left: BORDER, bottom: BORDER, right: BORDER };
};

export const generateSamplingReportExcel = async ({ date, rows, maxThrows }, { farmName = '' } = {}) => {
    const workbook = new ExcelJS.Workbook();
    workbook.created = new Date();
    const ws = workbook.addWorksheet('Sampling');

    const columns = buildColumns(Math.max(1, maxThrows));
    const lastCol = columns.length;

    // Title
    ws.mergeCells(1, 1, 1, lastCol);
    const title = ws.getCell('A1');
    title.value = 'Pop Count Report';
    title.font = { bold: true, size: 13, color: { argb: 'FF2E75B6' } };
    title.alignment = { horizontal: 'left', vertical: 'middle' };
    ws.getRow(1).height = 22;

    // Two-level header. Grouped columns: the group name merged across the group on
    // the top row, each column's own header on the bottom row. Ungrouped columns:
    // one header merged down across both rows.
    for (let i = 0; i < lastCol; i++) {
        const col = columns[i];
        const c = i + 1;
        ws.getColumn(c).width = col.width;
        if (col.group) {
            const bottom = ws.getCell(HEADER_BOTTOM, c);
            bottom.value = col.header;
            styleHeaderCell(bottom);
            if (i === 0 || columns[i - 1].group !== col.group) {
                let end = i;
                while (end + 1 < lastCol && columns[end + 1].group === col.group) end++;
                if (end > i) ws.mergeCells(HEADER_TOP, c, HEADER_TOP, end + 1);
                const top = ws.getCell(HEADER_TOP, c);
                top.value = col.group;
                styleHeaderCell(top);
            }
        } else {
            ws.mergeCells(HEADER_TOP, c, HEADER_BOTTOM, c);
            const cell = ws.getCell(HEADER_TOP, c);
            cell.value = col.header;
            styleHeaderCell(cell);
        }
    }
    ws.getRow(HEADER_TOP).height = 20;
    ws.getRow(HEADER_BOTTOM).height = 30;

    if (!rows || rows.length === 0) {
        ws.mergeCells(FIRST_DATA_ROW, 1, FIRST_DATA_ROW, lastCol);
        const msg = ws.getCell(FIRST_DATA_ROW, 1);
        msg.value = 'No ponds were sampled on this date';
        msg.font = { italic: true, color: { argb: 'FF808080' } };
        msg.alignment = { horizontal: 'center', vertical: 'middle' };
        return workbook.xlsx.writeBuffer();
    }

    // Data rows
    rows.forEach((row, rowIdx) => {
        const excelRow = ws.getRow(rowIdx + FIRST_DATA_ROW);
        columns.forEach((col, i) => {
            const cell = excelRow.getCell(i + 1);
            const value = col.pick ? col.pick(row) : row[col.key];
            cell.value = value === undefined || value === null ? null : value;
            if (col.fmt && typeof cell.value === 'number') cell.numFmt = col.fmt;
            if (col.bold) cell.font = { bold: true };
            cell.alignment = { horizontal: i === 0 || col.text ? 'left' : 'right', vertical: 'middle' };
            cell.border = { top: BORDER, left: BORDER, bottom: BORDER, right: BORDER };
        });
    });

    ws.views = [{ state: 'frozen', xSplit: 1, ySplit: HEADER_BOTTOM }];
    ws.autoFilter = { from: { row: HEADER_BOTTOM, column: 1 }, to: { row: HEADER_BOTTOM, column: lastCol } };

    return workbook.xlsx.writeBuffer();
};
