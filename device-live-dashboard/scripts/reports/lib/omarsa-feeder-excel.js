import ExcelJS from 'exceljs';
import { DateTime } from 'luxon';

const DATE_FMT = 'yyyy-mm-dd hh:mm:ss';
const HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE1E0D9' } };

// ExcelJS serializes Date objects using their raw UTC millis (no timezone conversion),
// so Excel always displays the UTC wall-clock. To show `timezone`'s wall-clock instead,
// build a synthetic Date whose UTC fields equal that timezone's local date/time.
function toZonedExcelDate(value, timezone) {
    if (!value) return null;
    const zoned = DateTime.fromJSDate(new Date(value), { zone: 'utc' }).setZone(timezone);
    return new Date(Date.UTC(zoned.year, zoned.month - 1, zoned.day, zoned.hour, zoned.minute, zoned.second));
}

function formatDuration(seconds) {
    if (seconds == null) return '';
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);
    return `${h}h ${m}m ${s}s`;
}

function totalOfflineSeconds(sessions) {
    return sessions.reduce((sum, s) => sum + s.durationSeconds, 0);
}

function styleHeaderRow(row) {
    row.font = { bold: true };
    row.eachCell(cell => { cell.fill = HEADER_FILL; });
}

function buildSummarySheet(workbook, data) {
    const sheet = workbook.addWorksheet('Summary');
    sheet.columns = [
        { header: 'Sector', key: 'sector', width: 20 },
        { header: 'Pond', key: 'pond', width: 20 },
        { header: 'Feeder Location', key: 'location', width: 24 },
        { header: 'Device ID', key: 'deviceId', width: 20 },
        { header: 'Offline Events', key: 'offlineEvents', width: 16 },
        { header: 'Total Offline Duration', key: 'offlineDuration', width: 22 },
        { header: 'Device Reboots', key: 'deviceReboots', width: 16 },
        { header: 'Controller Reboots', key: 'controllerReboots', width: 18 },
        { header: 'Socket Disconnects', key: 'socketDisconnects', width: 18 },
    ];
    styleHeaderRow(sheet.getRow(1));

    for (const sector of data.sectors) {
        for (const pond of sector.ponds) {
            for (const feeder of pond.feeders) {
                sheet.addRow({
                    sector: sector.sectorName,
                    pond: pond.pondName,
                    location: feeder.feederLocationName,
                    deviceId: feeder.deviceId,
                    offlineEvents: feeder.offlineSessions.length,
                    offlineDuration: formatDuration(totalOfflineSeconds(feeder.offlineSessions)),
                    deviceReboots: feeder.deviceReboots.length,
                    controllerReboots: feeder.controllerReboots.length,
                    socketDisconnects: feeder.socketDisconnects.length,
                });
            }
        }
    }
}

function buildSectorSheet(workbook, sector, timezone) {
    const safeName = sector.sectorName.replace(/[\\/*?:[\]]/g, ' ').slice(0, 31) || sector.sectorId;
    const sheet = workbook.addWorksheet(safeName);
    sheet.columns = [
        { width: 22 }, { width: 22 }, { width: 24 }, { width: 22 }, { width: 24 },
    ];

    for (const pond of sector.ponds) {
        const pondRow = sheet.addRow([`Pond: ${pond.pondName}`]);
        pondRow.font = { bold: true, size: 12 };
        sheet.mergeCells(pondRow.number, 1, pondRow.number, 5);

        for (const feeder of pond.feeders) {
            const feederRow = sheet.addRow([
                `${feeder.feederLocationName} (${feeder.deviceId})`,
                `Offline events: ${feeder.offlineSessions.length}`,
                `Device reboots: ${feeder.deviceReboots.length}`,
                `Controller reboots: ${feeder.controllerReboots.length}`,
                `Socket disconnects: ${feeder.socketDisconnects.length}`,
            ]);
            feederRow.font = { bold: true };

            if (feeder.offlineSessions.length === 0) {
                const noneRow = sheet.addRow(['  (no offline sessions in range)']);
                noneRow.font = { italic: true, color: { argb: 'FF898781' } };
                continue;
            }

            const detailHeader = sheet.addRow(['', `Went Offline At (${timezone})`, `Came Online At (${timezone})`, 'Duration']);
            detailHeader.eachCell(cell => { cell.font = { bold: true, size: 10 }; });

            for (const s of feeder.offlineSessions) {
                const row = sheet.addRow([
                    '',
                    toZonedExcelDate(s.wentOfflineAt, timezone),
                    toZonedExcelDate(s.cameOnlineAt, timezone),
                    formatDuration(s.durationSeconds),
                ]);
                row.getCell(2).numFmt = DATE_FMT;
                row.getCell(3).numFmt = DATE_FMT;
            }
        }
        sheet.addRow([]);
    }
}

export async function writeOmarsaFeederExcel(data, outPath, timezone = 'UTC') {
    const workbook = new ExcelJS.Workbook();
    buildSummarySheet(workbook, data);
    for (const sector of data.sectors) {
        buildSectorSheet(workbook, sector, timezone);
    }
    await workbook.xlsx.writeFile(outPath);
    return outPath;
}
