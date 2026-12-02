import { fromZonedTime, formatInTimeZone } from 'date-fns-tz';
import { logger } from '../../../interfaces/logger.js';
import { pool } from '../../../interfaces/db/db_context.js';
import { getShiftConfig, hhMmToMinutes, crossesMidnight, DEFAULT_SHIFT_CONFIG } from '../../../interfaces/db/processing-plant/shift-config.js';

// Sentinel farm_id for rows that cannot be attributed to a single farm.
// Empty string rather than a magic word, so the column reads as blank.
export const ALL_FARMS = '';
export const resolveFarmId = async (scanStartSec, scanEndSec) => {
    const { rows } = await pool.query(
        `SELECT DISTINCT hp.farm_id
           FROM processing_plant.packing_readings pr
           JOIN processing_plant.packing_sessions ps      ON ps.id = pr.session_id
           JOIN processing_plant.harvest_planning hp      ON hp.id = ps.harvest_planning_id
          WHERE pr.epoch >= $1::bigint AND pr.epoch < $2::bigint
            AND hp.farm_id IS NOT NULL`,
        [scanStartSec, scanEndSec]
    );
    if (rows.length === 1) return rows[0].farm_id;
    if (rows.length > 1) {
        logger.warn(`[DailyProduction] ${rows.length} farms in this window (${rows.map(r => r.farm_id).join(', ')}); storing unattributed (farm_id '')`);
    }
    return null;
};

const FRESH_TYPE = 'chilled';
const FROZEN_TYPE = 'frozen';

const pad2 = (n) => String(n).padStart(2, '0');

const daysInMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// "2026-08-03" -> "3-Aug-26", the label used in the sheet.
export const formatRowLabel = (yyyyMmDd) => {
    const [y, m, d] = yyyyMmDd.split('-');
    return `${Number(d)}-${MONTHS_SHORT[Number(m) - 1]}-${y.slice(2)}`;
};
const emptyShift = () => ({ fresh: 0, frozen: 0, total: 0, first: null, last: null });

const emptyRow = (dateStr, sNo) => ({
    sNo,
    date: dateStr,
    dateLabel: formatRowLabel(dateStr),
    day: emptyShift(),
    night: emptyShift(),
    total: { fresh: 0, frozen: 0, grossTotal: 0 },
    remark: null,
});

export const classifyReading = (localDate, localMinutes, shiftConfig) => {
    const { day, night } = shiftConfig;
    const dayStart = hhMmToMinutes(day.start);
    const dayEnd = hhMmToMinutes(day.end);
    const nightStart = hhMmToMinutes(night.start);
    const nightEnd = hhMmToMinutes(night.end);

    if (crossesMidnight(day)) {
        // Unusual, but do not silently mis-bucket if someone configures it.
        if (localMinutes >= dayStart || localMinutes < dayEnd) {
            const rowDate = localMinutes < dayEnd ? shiftDateBack(localDate) : localDate;
            return { shift: 'day', rowDate };
        }
    } else if (localMinutes >= dayStart && localMinutes < dayEnd) {
        return { shift: 'day', rowDate: localDate };
    }

    if (crossesMidnight(night)) {
        if (localMinutes >= nightStart) {
            return { shift: 'night', rowDate: localDate };
        }
        if (localMinutes < nightEnd) {
            // After midnight: belongs to the previous day's night shift.
            return { shift: 'night', rowDate: shiftDateBack(localDate) };
        }
    } else if (localMinutes >= nightStart && localMinutes < nightEnd) {
        return { shift: 'night', rowDate: localDate };
    }

    return null;
};

// "2026-08-01" -> "2026-07-31"
const shiftDateBack = (yyyyMmDd) => {
    const [y, m, d] = yyyyMmDd.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    dt.setUTCDate(dt.getUTCDate() - 1);
    return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
};

export const computeDailyProductionData = async ({ year, month, farmId = null, timezone, upTo = null, shiftOverride = null }) => {
    try {
        const shiftConfig = shiftOverride
            ? { ...shiftOverride, source: 'override' }
            : await getShiftConfig();

        const lastDay = daysInMonth(year, month);
        const monthStartStr = `${year}-${pad2(month)}-01`;
        const monthEndStr = `${year}-${pad2(month)}-${pad2(lastDay)}`;

        // Widen by a day either side (see above), then convert to UTC instants.
        const scanStart = fromZonedTime(`${shiftDateBack(monthStartStr)}T00:00:00`, timezone);
        const scanEndDate = new Date(Date.UTC(year, month - 1, lastDay));
        scanEndDate.setUTCDate(scanEndDate.getUTCDate() + 2);
        const scanEnd = fromZonedTime(
            `${scanEndDate.getUTCFullYear()}-${pad2(scanEndDate.getUTCMonth() + 1)}-${pad2(scanEndDate.getUTCDate())}T00:00:00`,
            timezone
        );

        const effectiveFarmId = farmId && farmId !== ALL_FARMS ? farmId : null;
        const resolvedFarmId = effectiveFarmId
            ?? await resolveFarmId(
                Math.floor(scanStart.getTime() / 1000),
                Math.floor(scanEnd.getTime() / 1000),
            );
        const readingsSql = `
            SELECT
                pr.epoch                       AS epoch,
                ps.packing_type                AS packing_type,
                COALESCE(SUM(pr.weight), 0)    AS weight
            FROM processing_plant.packing_readings pr
            JOIN processing_plant.packing_sessions ps ON ps.id = pr.session_id
            -- Inner join, and farm_id must be present: production that cannot be
            -- attributed to a farm is excluded from the report. Some sessions
            -- carry a harvest_planning_id that resolves to no row, so their
            -- readings have no farm and are deliberately not counted.
            JOIN processing_plant.harvest_planning hp ON hp.id = ps.harvest_planning_id
            WHERE pr.epoch >= $1::bigint
              AND pr.epoch <  $2::bigint
              AND hp.farm_id IS NOT NULL
              AND ($3::text IS NULL OR hp.farm_id = $3)
              AND ps.packing_type IS NOT NULL
            GROUP BY pr.epoch, ps.packing_type
        `;
        const readingsParams = [
            Math.floor(scanStart.getTime() / 1000),
            Math.floor(scanEnd.getTime() / 1000),
            effectiveFarmId,
        ];
        const remarksSql = `
            SELECT to_char(report_date, 'YYYY-MM-DD') AS report_date, remark
            FROM processing_plant.daily_production_aggregates
            WHERE farm_id = $1
              AND report_date >= $2::date
              AND report_date <= $3::date
              AND remark IS NOT NULL
        `;
        const remarksParams = [resolvedFarmId || ALL_FARMS, monthStartStr, monthEndStr];

        const [readingsRes, remarksRes] = await Promise.all([
            pool.query(readingsSql, readingsParams),
            pool.query(remarksSql, remarksParams),
        ]);
        const rows = new Map();
        for (let d = 1; d <= lastDay; d++) {
            const dateStr = `${year}-${pad2(month)}-${pad2(d)}`;
            rows.set(dateStr, emptyRow(dateStr, d));
        }

        let unclassified = 0;
        for (const r of readingsRes.rows) {
            const instant = new Date(Number(r.epoch) * 1000);
            const localDate = formatInTimeZone(instant, timezone, 'yyyy-MM-dd');
            const localHhMm = formatInTimeZone(instant, timezone, 'HH:mm');
            const localMinutes = hhMmToMinutes(localHhMm);

            const hit = classifyReading(localDate, localMinutes, shiftConfig);
            if (!hit) {
                unclassified++;
                continue;
            }
            const row = rows.get(hit.rowDate);
            if (!row) continue; // spill outside the requested month
            const kgs = (Number(r.weight) || 0) / 1000;
            const bucket = row[hit.shift];
            if (r.packing_type === FRESH_TYPE) bucket.fresh += kgs;
            else if (r.packing_type === FROZEN_TYPE) bucket.frozen += kgs;
            else continue; // unknown packing_type: not one of the two columns
            bucket.total += kgs;
            const epochSec = Number(r.epoch);
            if (bucket.firstEpoch === undefined || epochSec < bucket.firstEpoch) {
                bucket.firstEpoch = epochSec;
                bucket.first = localHhMm;
            }
            if (bucket.lastEpoch === undefined || epochSec > bucket.lastEpoch) {
                bucket.lastEpoch = epochSec;
                bucket.last = localHhMm;
            }
        }

        if (unclassified > 0) {
            logger.warn(`[DailyProduction] ${unclassified} reading group(s) fell outside both shift windows (day ${shiftConfig.day.start}-${shiftConfig.day.end}, night ${shiftConfig.night.start}-${shiftConfig.night.end})`);
        }

        const remarkByDate = new Map(remarksRes.rows.map(r => [r.report_date, r.remark]));
        const cutoff = upTo ? formatInTimeZone(upTo, timezone, 'yyyy-MM-dd') : null;

        const outRows = [];
        for (const [dateStr, row] of rows) {
            row.total.fresh = row.day.fresh + row.night.fresh;
            row.total.frozen = row.day.frozen + row.night.frozen;
            row.total.grossTotal = row.total.fresh + row.total.frozen;
            row.remark = remarkByDate.get(dateStr) ?? null;
            delete row.day.firstEpoch; delete row.day.lastEpoch;
            delete row.night.firstEpoch; delete row.night.lastEpoch;
            outRows.push(row);
        }
        const visibleRows = cutoff ? outRows.filter(r => r.date <= cutoff) : outRows;

        const monthTotal = {
            day: emptyShift(),
            night: emptyShift(),
            total: { fresh: 0, frozen: 0, grossTotal: 0 },
        };
        for (const r of visibleRows) {
            for (const shift of ['day', 'night']) {
                monthTotal[shift].fresh += r[shift].fresh;
                monthTotal[shift].frozen += r[shift].frozen;
                monthTotal[shift].total += r[shift].total;
            }
            monthTotal.total.fresh += r.total.fresh;
            monthTotal.total.frozen += r.total.frozen;
            monthTotal.total.grossTotal += r.total.grossTotal;
        }

        return {
            month: `${year}-${pad2(month)}`,
            timezone,
            farmId: resolvedFarmId || ALL_FARMS,
            shiftConfig: {
                day: { ...shiftConfig.day, crossesMidnight: crossesMidnight(shiftConfig.day) },
                night: { ...shiftConfig.night, crossesMidnight: crossesMidnight(shiftConfig.night) },
                source: shiftConfig.source,
            },
            rows: visibleRows,
            monthTotal,
        };
    } catch (error) {
        logger.error(`[DailyProduction] getDailyProductionData failed (${year}-${pad2(month)}, farm ${farmId || 'ALL'}): ${error.message}`);
        throw error;
    }
};
