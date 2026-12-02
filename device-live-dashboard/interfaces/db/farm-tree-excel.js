import ExcelJS from 'exceljs';

// Flat columns rendered on every farm sheet. Farm/server/farm-id live in the
// sheet's title row instead of repeating on every line. Pond and Zone each
// collapse their id/name(/status) into one label and are vertically merged
// across the device rows they cover, since one pond/zone can span many
// feeder/feedmon rows.
const COLUMNS = [
    { header: 'Pond', key: 'pondLabel', width: 32, mergeKey: 'pondKey' },
    { header: 'Zone', key: 'zoneLabel', width: 28, mergeKey: 'zoneKey' },
    { header: 'Device Type',    key: 'deviceType',   width: 12 },
    { header: 'Location Id',    key: 'locationId',   width: 26 },
    { header: 'Location Name',  key: 'locationName', width: 18 },
    { header: 'Device Id',      key: 'deviceId',      width: 20 },
    { header: 'Device Status',  key: 'deviceStatus',  width: 14 },
];

// Excel sheet names: <=31 chars, no : \ / ? * [ ]
const sanitizeSheetName = (name) => String(name || 'Farm').replace(/[:\\/?*\[\]]/g, ' ').trim().slice(0, 31) || 'Farm';

const uniqueSheetName = (workbook, name) => {
    let candidate = sanitizeSheetName(name);
    let suffix = 2;
    while (workbook.getWorksheet(candidate)) {
        const base = candidate.slice(0, 31 - String(suffix).length - 1);
        candidate = `${base} ${suffix}`;
        suffix += 1;
    }
    return candidate;
};

// Multi-line rich text for a merged Pond/Zone cell: bold name on its own line,
// then smaller gray "key: value" detail lines underneath.
const SUB_LINE_FONT = { size: 9, color: { argb: 'FF666666' } };

const pondLabelOf = (pond) => ({
    richText: [
        { font: { bold: true, size: 11 }, text: `${pond.name || pond.id || 'Unknown Pond'}\n` },
        { font: SUB_LINE_FONT, text: `pondId: ${pond.id ?? '—'}\n` },
        { font: SUB_LINE_FONT, text: `status : ${pond.isActive ? 'Active' : 'Inactive'}` },
    ],
});

const zoneLabelOf = (zone) => ({
    richText: [
        { font: { bold: true, size: 11 }, text: `${zone.name || zone.id || 'Unknown Zone'}\n` },
        { font: SUB_LINE_FONT, text: `zoneId: ${zone.id ?? '—'}` },
    ],
});

// Rows for one farm's ponds -> zones -> feeders/feedmons. pondKey/zoneKey drive
// the vertical merge below; zoneKey is scoped within its pond so two ponds'
// zones never merge into each other.
const buildFarmRows = (farm) => {
    const rows = [];
    const ponds = farm.ponds || [];

    if (ponds.length === 0) {
        rows.push({ pondKey: 'none', pondLabel: null, zoneKey: 'none', zoneLabel: null, deviceType: null, locationId: null, locationName: null, deviceId: null, deviceStatus: null });
        return rows;
    }

    ponds.forEach((pond, pIdx) => {
        const pondKey = `p${pIdx}:${pond.id ?? pond.name ?? ''}`;
        const pondLabel = pondLabelOf(pond);
        const zones = pond.zones || [];

        if (zones.length === 0) {
            rows.push({ pondKey, pondLabel, zoneKey: `${pondKey}::none`, zoneLabel: null, deviceType: null, locationId: null, locationName: null, deviceId: null, deviceStatus: null });
            return;
        }

        zones.forEach((zone, zIdx) => {
            const zoneKey = `${pondKey}::z${zIdx}:${zone.id ?? zone.name ?? ''}`;
            const zoneLabel = zoneLabelOf(zone);
            const feeders = zone.feeders || [];
            const feedmons = zone.feedmons || [];

            if (feeders.length === 0 && feedmons.length === 0) {
                rows.push({ pondKey, pondLabel, zoneKey, zoneLabel, deviceType: null, locationId: null, locationName: null, deviceId: null, deviceStatus: null });
                return;
            }

            for (const feeder of feeders) {
                rows.push({ pondKey, pondLabel, zoneKey, zoneLabel, deviceType: 'Feeder', locationId: feeder.id ?? null, locationName: feeder.name ?? null, deviceId: feeder.deviceId ?? null, deviceStatus: feeder.status ?? null });
            }
            for (const feedmon of feedmons) {
                rows.push({ pondKey, pondLabel, zoneKey, zoneLabel, deviceType: 'Feedmon', locationId: feedmon.id ?? null, locationName: feedmon.name ?? null, deviceId: feedmon.deviceId ?? null, deviceStatus: feedmon.status ?? null });
            }
        });
    });

    return rows;
};

// Length of the contiguous run each row belongs to for a given key (e.g. how
// many device rows a pond's merge spans) — used to size row heights so a
// pond/zone merged over just 1-2 rows still has room for its multi-line text.
const runLengthsFor = (rows, keyField) => {
    const lengths = new Array(rows.length);
    let start = 0;
    for (let i = 1; i <= rows.length; i++) {
        if (i === rows.length || rows[i][keyField] !== rows[start][keyField]) {
            const len = i - start;
            for (let j = start; j < i; j++) lengths[j] = len;
            start = i;
        }
    }
    return lengths;
};

// Vertically merges a column wherever consecutive data rows share the same
// mergeKey value (e.g. every device row belonging to the same pond).
const mergeRepeatedColumn = (ws, rows, firstDataRow, colIndex, mergeKeyField) => {
    if (rows.length === 0) return;
    let rangeStartOffset = 0;
    for (let i = 1; i <= rows.length; i++) {
        const sameAsPrevious = i < rows.length && rows[i][mergeKeyField] === rows[rangeStartOffset][mergeKeyField];
        if (sameAsPrevious) continue;
        const rangeStartRow = firstDataRow + rangeStartOffset;
        const rangeEndRow = firstDataRow + i - 1;
        if (rangeEndRow > rangeStartRow) {
            ws.mergeCells(rangeStartRow, colIndex, rangeEndRow, colIndex);
        }
        rangeStartOffset = i;
    }
};

const renderFarmSheet = (ws, farm, serverName) => {
    const lastCol = COLUMNS.length;

    ws.mergeCells(1, 1, 1, lastCol);
    ws.getCell('A1').value = `Farm: ${farm.farmName || farm.farmId || ''} (${farm.farmId ?? '—'}) | Server: ${serverName}`;
    ws.getCell('A1').font = { bold: true, size: 13, color: { argb: 'FF2E75B6' } };
    ws.getCell('A1').alignment = { horizontal: 'left', vertical: 'middle' };

    const headerRow = ws.getRow(2);
    COLUMNS.forEach((col, i) => {
        const cell = headerRow.getCell(i + 1);
        cell.value = col.header;
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2E75B6' } };
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        cell.border = { top: { style: 'thin' }, left: { style: 'thin' }, right: { style: 'thin' }, bottom: { style: 'thin' } };
    });
    headerRow.height = 24;

    const rows = buildFarmRows(farm);
    const firstDataRow = 3;

    // Minimum total height (points) a fully-populated Pond (3 lines) or Zone
    // (2 lines) cell needs. When its merge spans N rows, that need is spread
    // evenly across those N rows so short merges still get a tall-enough row.
    const POND_MIN_HEIGHT = 48;
    const ZONE_MIN_HEIGHT = 32;
    const DEFAULT_ROW_HEIGHT = 18;
    const pondRunLengths = runLengthsFor(rows, 'pondKey');
    const zoneRunLengths = runLengthsFor(rows, 'zoneKey');

    rows.forEach((r, idx) => {
        const values = COLUMNS.map(c => r[c.key]);
        const dataRow = ws.addRow(values);
        dataRow.eachCell((cell, colNumber) => {
            const col = COLUMNS[colNumber - 1];
            cell.border = { top: { style: 'thin', color: { argb: 'FFD3D3D3' } }, left: { style: 'thin', color: { argb: 'FFD3D3D3' } }, right: { style: 'thin', color: { argb: 'FFD3D3D3' } }, bottom: { style: 'thin', color: { argb: 'FFD3D3D3' } } };
            cell.alignment = { horizontal: col.mergeKey ? 'left' : 'center', vertical: 'middle', wrapText: !!col.mergeKey };
            if (idx % 2 === 0) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFAFAFA' } };
        });

        dataRow.height = Math.max(
            DEFAULT_ROW_HEIGHT,
            r.pondLabel ? POND_MIN_HEIGHT / pondRunLengths[idx] : 0,
            r.zoneLabel ? ZONE_MIN_HEIGHT / zoneRunLengths[idx] : 0,
        );
    });

    COLUMNS.forEach((col, i) => {
        ws.getColumn(i + 1).width = col.width;
        if (col.mergeKey) mergeRepeatedColumn(ws, rows, firstDataRow, i + 1, col.mergeKey);
    });
};

// serverFarmLists: [{ server_name, farms: [{farmId, farmName, ponds}] }, ...]
// One worksheet per farm across all servers (sheet name: "<farmName> (<server>)").
export const generateFarmTreeExcel = async (serverFarmLists) => {
    const workbook = new ExcelJS.Workbook();

    let sheetCount = 0;
    for (const { server_name: serverName, farms } of serverFarmLists) {
        for (const farm of (farms || [])) {
            const sheetName = uniqueSheetName(workbook, `${farm.farmName || farm.farmId} (${serverName})`);
            const ws = workbook.addWorksheet(sheetName);
            renderFarmSheet(ws, farm, serverName);
            sheetCount += 1;
        }
    }

    if (sheetCount === 0) {
        workbook.addWorksheet('No farms');
    }

    return await workbook.xlsx.writeBuffer();
};
