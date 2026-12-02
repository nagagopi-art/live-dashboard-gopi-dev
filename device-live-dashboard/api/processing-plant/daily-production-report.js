import { logger } from '../../interfaces/logger.js';
import { pool } from '../../interfaces/db/db_context.js';
import { getStoredDailyProductionRange, storeDailyProductionData, formatShiftTimings } from './pp-reports/daily-production-store.js';
import { computeDailyProductionData } from './pp-reports/daily-production-data.js';
import { monthTitle } from './pp-reports/daily-production-template.js';

// The plant reports in Riyadh time regardless of where the server runs. Shift
// windows are wall-clock times, so this decides which shift a reading falls in.
// The ?timezone= query param can still override it per request.
const DEFAULT_TZ = 'Asia/Riyadh';

const MAX_RANGE_DAYS = 366;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const isValidDate = (s) => {
    if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
    const [y, m, d] = s.split('-').map(Number);
    if (m < 1 || m > 12 || d < 1 || d > 31) return false;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};

const daysBetween = (from, to) => {
    const [y1, m1, d1] = from.split('-').map(Number);
    const [y2, m2, d2] = to.split('-').map(Number);
    return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000) + 1;
};

const pad2 = (n) => String(n).padStart(2, '0');

const lastDayOfMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

// Shift windows come from the ProcessingPlant node in Neo4j and are applied by
// the aggregation logic, so they are not overridable per request. Shift params
// are accepted and ignored rather than rejected, so old callers and saved URLs
// keep working; each row still reports the window actually used via its own
// shiftTimings field.
const SHIFT_PARAM_KEYS = ['shift_timings', 'day_shift_start', 'day_shift_end', 'night_shift_start', 'night_shift_end'];

const noteIgnoredShiftParams = (q) => {
    const given = SHIFT_PARAM_KEYS.filter(k => q[k] !== undefined && String(q[k]).trim() !== '');
    if (given.length === 0) return;
    logger.info(`[DailyProduction API] ignoring shift param(s) ${given.join(', ')}; shift windows come from the ProcessingPlant node`);
};

/**
 * Re-aggregate every month the range touches, then persist it.
 *
 * The daily cron only runs once at 09:00, so readings entered after it has run
 * would otherwise stay invisible until the next morning. Refreshing on read
 * keeps the response current.
 *
 * Crucially this WRITES rather than computing in memory and discarding: the row
 * has to exist for it to have an id, and remarks are keyed on that id. So a
 * date with production always comes back addressable, whether or not the cron
 * has been round yet. storeDailyProductionData deliberately leaves the remark
 * column out of its ON CONFLICT update, so refreshing never destroys a note.
 *
 * A failure here is logged and swallowed, not thrown - if aggregation breaks we
 * still serve whatever is already stored rather than 500 the whole report.
 */
const refreshRange = async ({ from, to, farmId, timezone, upTo }) => {
    const [fy, fm] = from.split('-').map(Number);
    const [ty, tm] = to.split('-').map(Number);

    try {
        for (let y = fy, m = fm; y < ty || (y === ty && m <= tm); m === 12 ? (y++, m = 1) : m++) {
            const data = await computeDailyProductionData({ year: y, month: m, farmId, timezone, upTo });
            await storeDailyProductionData(data);
        }
        return true;
    } catch (error) {
        logger.error(`[DailyProduction API] live refresh failed (${from}..${to}), serving stored data: ${error.message}`);
        return false;
    }
};

/**
 * Turn query params into the resolved report data.
 *
 * Shared by the JSON and Excel endpoints so both accept exactly the same params
 * and can never drift apart. Throws an Error with a `status` for a bad request.
 *
 * `refresh` re-aggregates from raw readings and persists before reading. Only
 * the Excel export sets it; the JSON endpoint is a pure read of stored data.
 */
const resolveReportData = async (query, { refresh = false } = {}) => {
    const {
        from: fromRaw,
        to: toRaw,
        month: monthRaw,
        farm_id: farmIdRaw,
        timezone: tzRaw,
        include_future: includeFutureRaw,
    } = query || {};

    const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
    const timezone = (tzRaw && String(tzRaw).trim()) || DEFAULT_TZ;

    let from;
    let to;
    let label = null;

    if (fromRaw || toRaw) {
        if (!fromRaw || !toRaw) {
            throw bad("Both 'from' and 'to' are required when either is given (YYYY-MM-DD)");
        }
        from = String(fromRaw).trim();
        to = String(toRaw).trim();
        if (!isValidDate(from) || !isValidDate(to)) {
            throw bad("'from' and 'to' must be valid dates in YYYY-MM-DD format");
        }
        if (from > to) throw bad("'from' must not be after 'to'");
        const span = daysBetween(from, to);
        if (span > MAX_RANGE_DAYS) {
            throw bad(`Range too large: ${span} days requested, maximum is ${MAX_RANGE_DAYS}`);
        }
    } else if (monthRaw) {
        const m = String(monthRaw).trim();
        if (!/^\d{4}-\d{2}$/.test(m)) throw bad("'month' must be in YYYY-MM format");
        const [y, mo] = m.split('-').map(Number);
        if (mo < 1 || mo > 12) throw bad("'month' has an invalid month number");
        from = `${y}-${pad2(mo)}-01`;
        to = `${y}-${pad2(mo)}-${pad2(lastDayOfMonth(y, mo))}`;
        label = m;
    } else {
        // Default: current month to date, in the report timezone.
        const nowParts = new Intl.DateTimeFormat('en-CA', {
            timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
        }).format(new Date());           // 'YYYY-MM-DD'
        const [y, mo] = nowParts.split('-').map(Number);
        from = `${y}-${pad2(mo)}-01`;
        to = `${y}-${pad2(mo)}-${pad2(lastDayOfMonth(y, mo))}`;
        label = `${y}-${pad2(mo)}`;
    }

    const includeFuture = String(includeFutureRaw).toLowerCase() === 'true';
    const farmId = (farmIdRaw && String(farmIdRaw).trim()) || null;
    const upTo = includeFuture ? null : new Date();

    noteIgnoredShiftParams(query || {});

    // Only the Excel export re-aggregates. The JSON endpoint reads the stored
    // table as-is, so it stays cheap and side-effect free; readings added since
    // the last run appear after the next morning's cron.
    if (refresh) {
        await refreshRange({ from, to, farmId, timezone, upTo });
    }

    return await getStoredDailyProductionRange({ from, to, farmId, timezone, upTo, label });
};

export const getDailyProductionReport = async (request, response) => {
    try {
        let data;
        try {
            data = await resolveReportData(request.query);
        } catch (e) {
            if (e.status === 400) return response.status(400).send({ error: e.message });
            throw e;
        }
        const rows = data.rows.map(r => ({
            id: r.id ?? null,
            sNo: r.sNo,
            shiftTimings: r.shiftTimings || formatShiftTimings(data.shiftConfig),
            date: r.date,
            dateLabel: r.dateLabel,
            day: { fresh: r.day.fresh, frozen: r.day.frozen, total: r.day.total },
            night: { fresh: r.night.fresh, frozen: r.night.frozen, total: r.night.total },
            total: { fresh: r.total.fresh, frozen: r.total.frozen, grossTotal: r.total.grossTotal },
            remark: r.remark ?? null,
        }));

        return response.status(200).send({
            success: true,
            month: data.month,
            rows,
            monthTotal: data.monthTotal,
        });
    } catch (error) {
        logger.error(`[DailyProduction API] getDailyProductionReport failed: ${error.message}`);
        return response.status(500).send({ error: error.message || String(error) });
    }
};

const MAX_REMARK_LENGTH = 2000;
export const upsertDailyProductionRemark = async (request, response) => {
    try {
        const { id, remark, created_by: createdBy } = request.body || {};

        if (id === undefined || id === null || String(id).trim() === '') {
            return response.status(400).send({ error: "'id' is required (the row id from the report response)" });
        }
        const rowId = Number(id);
        if (!Number.isInteger(rowId) || rowId <= 0) {
            return response.status(400).send({ error: `'id' must be a positive integer, got ${JSON.stringify(id)}` });
        }

        // Explicit null/'' clears the remark; anything else must be a string.
        let value = null;
        if (remark !== undefined && remark !== null) {
            if (typeof remark !== 'string') {
                return response.status(400).send({ error: "'remark' must be a string, or null to clear it" });
            }
            const trimmed = remark.trim();
            if (trimmed.length > MAX_REMARK_LENGTH) {
                return response.status(400).send({
                    error: `'remark' exceeds ${MAX_REMARK_LENGTH} characters (got ${trimmed.length})`,
                });
            }
            value = trimmed === '' ? null : trimmed;
        }

        const { rows } = await pool.query(
            `UPDATE processing_plant.daily_production_aggregates
                SET remark = $2,
                    updated_at = now()
              WHERE id = $1
              RETURNING id, farm_id,
                        to_char(report_date, 'YYYY-MM-DD') AS report_date,
                        remark`,
            [rowId, value]
        );

        if (rows.length === 0) {
            return response.status(404).send({ error: `No production row found with id ${rowId}` });
        }

        const saved = rows[0];
        logger.info(`[DailyProduction API] remark ${value === null ? 'cleared' : 'set'} on row ${rowId} (${saved.report_date})${createdBy ? ` by ${createdBy}` : ''}`);

        return response.status(200).send({
            success: true,
            id: saved.id,
            date: saved.report_date,
            remark: saved.remark,
        });
    } catch (error) {
        logger.error(`[DailyProduction API] upsertDailyProductionRemark failed: ${error.message}`);
        return response.status(500).send({ error: error.message || String(error) });
    }
};

/**
 * GET /api/processingplant/daily-production-report/excel
 *
 * The same report as the JSON endpoint and the PDF, as an .xlsx download.
 * Accepts identical query params (from/to, month, farm_id, timezone,
 * include_future).
 *
 * Layout mirrors the PDF: grouped two-tier header, one row per report date, a
 * MONTH TOTAL row at the end.
 */
export const downloadDailyProductionExcel = async (request, response) => {
    try {
        let data;
        try {
            data = await resolveReportData(request.query, { refresh: true });
        } catch (e) {
            if (e.status === 400) return response.status(400).send({ error: e.message });
            throw e;
        }

        const ExcelJS = (await import('exceljs')).default;
        const wb = new ExcelJS.Workbook();
        const ws = wb.addWorksheet(monthTitle(data.month));

        // 13 columns, matching the PDF.
        ws.columns = [
            { width: 6 },   // S.no
            { width: 20 },  // Shift Timings
            { width: 12 },  // Date
            { width: 12 }, { width: 12 }, { width: 12 },   // Day   fresh/frozen/total
            { width: 12 }, { width: 12 }, { width: 12 },   // Night fresh/frozen/total
            { width: 12 }, { width: 12 }, { width: 14 },   // Total fresh/frozen/gross
            { width: 40 },  // Remarks
        ];

        ws.addRow(['S.no', 'Shift Timings', 'Date',
                   'Day Shift Quantity', null, null,
                   'Night Shift Quantity', null, null,
                   'Total Qty - Day & Night', null, null,
                   'Remarks']);
        ws.addRow([null, null, null,
                   'Fresh (kg)', 'Frozen (kg)', 'TOTAL (kg)',
                   'Fresh (kg)', 'Frozen (kg)', 'TOTAL (kg)',
                   'Fresh (kg)', 'Frozen (kg)', 'GROSS TOTAL (kg)',
                   null]);

        // Group headers span three columns each; S.no/Date/Remarks span both rows.
        ws.mergeCells('A1:A2');
        ws.mergeCells('B1:B2');
        ws.mergeCells('C1:C2');
        ws.mergeCells('D1:F1');
        ws.mergeCells('G1:I1');
        ws.mergeCells('J1:L1');
        ws.mergeCells('M1:M2');

        for (const rowNo of [1, 2]) {
            const row = ws.getRow(rowNo);
            row.height = rowNo === 1 ? 22 : 20;
            row.eachCell({ includeEmpty: true }, (cell) => {
                cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
                cell.fill = { type: 'pattern', pattern: 'solid',
                              fgColor: { argb: rowNo === 1 ? 'FF0098D1' : 'FF00B0F0' } };
                cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
                cell.border = {
                    top: { style: 'thin' }, left: { style: 'thin' },
                    bottom: { style: 'thin' }, right: { style: 'thin' },
                };
            });
        }

        // Numbers go in as numbers, not strings, so Excel can SUM them.
        for (const r of data.rows) {
            const row = ws.addRow([
                r.sNo,
                r.shiftTimings || formatShiftTimings(data.shiftConfig),
                r.dateLabel,
                r.day.fresh, r.day.frozen, r.day.total,
                r.night.fresh, r.night.frozen, r.night.total,
                r.total.fresh, r.total.frozen, r.total.grossTotal,
                r.remark || '',
            ]);
            row.eachCell({ includeEmpty: true }, (cell, col) => {
                cell.border = {
                    top: { style: 'hair' }, left: { style: 'hair' },
                    bottom: { style: 'hair' }, right: { style: 'hair' },
                };
                if (col >= 4 && col <= 12) {
                    cell.numFmt = '#,##0.00';
                    cell.alignment = { horizontal: 'right' };
                } else if (col === 13) {
                    cell.alignment = { horizontal: 'left', wrapText: true };
                } else {
                    cell.alignment = { horizontal: 'center' };
                }
            });
            // Highlight the gross column the way the PDF does.
            row.getCell(12).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE9F2D9' } };
        }

        const mt = data.monthTotal;
        const totalRow = ws.addRow([
            'MONTH TOTAL', null, null,
            mt.day.fresh, mt.day.frozen, mt.day.total,
            mt.night.fresh, mt.night.frozen, mt.night.total,
            mt.total.fresh, mt.total.frozen, mt.total.grossTotal,
            '',
        ]);
        ws.mergeCells(`A${totalRow.number}:C${totalRow.number}`);
        totalRow.eachCell({ includeEmpty: true }, (cell, col) => {
            cell.font = { bold: true };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD7E9F7' } };
            cell.border = { top: { style: 'medium' }, left: { style: 'thin' },
                            bottom: { style: 'thin' }, right: { style: 'thin' } };
            if (col >= 4 && col <= 12) {
                cell.numFmt = '#,##0.00';
                cell.alignment = { horizontal: 'right' };
            } else {
                cell.alignment = { horizontal: 'center' };
            }
        });
        totalRow.getCell(12).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFCFE0B4' } };

        // Header stays visible when scrolling a long month.
        ws.views = [{ state: 'frozen', ySplit: 2 }];

        // Buffer rather than streaming into the response: writing the workbook
        // directly to the socket leaves the request hanging, and buffering also
        // means a failure mid-generation still returns a clean JSON error.
        const buffer = await wb.xlsx.writeBuffer();

        const filename = `Monthly_Production_Report_${monthTitle(data.month).replace(/\s+/g, '_')}.xlsx`;
        response.setHeader('Content-Type',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        response.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        response.setHeader('Content-Length', buffer.byteLength);
        return response.status(200).end(Buffer.from(buffer));
    } catch (error) {
        logger.error(`[DailyProduction API] downloadDailyProductionExcel failed: ${error.message}`);
        // Headers may already be sent once streaming has begun.
        if (response.headersSent) return response.end();
        return response.status(500).send({ error: error.message || String(error) });
    }
};
