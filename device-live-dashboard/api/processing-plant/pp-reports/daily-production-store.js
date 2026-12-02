import { formatInTimeZone } from 'date-fns-tz';
import { logger } from '../../../interfaces/logger.js';
import { pool } from '../../../interfaces/db/db_context.js';
import { crossesMidnight, DEFAULT_SHIFT_CONFIG, formatShiftTimings, parseShiftTimings } from '../../../interfaces/db/processing-plant/shift-config.js';
import { ALL_FARMS, formatRowLabel } from './daily-production-data.js';

const pad2 = (n) => String(n).padStart(2, '0');

const daysInMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

const emptyShift = () => ({ fresh: 0, frozen: 0, total: 0 });

// Re-exported so existing importers keep working; the single implementation
// lives in shift-config.js, which is also what reads the value out of Neo4j.
export { formatShiftTimings, parseShiftTimings };

const emptyRow = (dateStr, sNo) => ({
    sNo,
    date: dateStr,
    dateLabel: formatRowLabel(dateStr),
    day: emptyShift(),
    night: emptyShift(),
    total: { fresh: 0, frozen: 0, grossTotal: 0 },
    remark: null,
    aggregated: false,
});

export const storeDailyProductionData = async (data) => {
    const rows = data.rows || [];
    if (rows.length === 0) return { stored: 0 };

    const farmId = data.farmId || ALL_FARMS;
    const sc = data.shiftConfig;

    const sql = `
        INSERT INTO processing_plant.daily_production_aggregates AS t (
            farm_id, report_date,
            day_fresh, day_frozen, night_fresh, night_frozen,
            shift_timings, timezone, aggregated_at,
            day_first_reading, day_last_reading, night_first_reading, night_last_reading
        )
        SELECT
            $1,
            d.report_date,
            d.day_fresh, d.day_frozen, d.night_fresh, d.night_frozen,
            $2, $3, now(),
            d.day_first, d.day_last, d.night_first, d.night_last
        FROM UNNEST(
            $4::date[], $5::numeric[], $6::numeric[], $7::numeric[],
            $8::numeric[],
            $9::varchar[], $10::varchar[], $11::varchar[], $12::varchar[]
        ) AS d(report_date, day_fresh, day_frozen, night_fresh, night_frozen,
               day_first, day_last, night_first, night_last)
        ON CONFLICT (farm_id, report_date) DO UPDATE SET
            day_fresh         = EXCLUDED.day_fresh,
            day_frozen        = EXCLUDED.day_frozen,
            night_fresh       = EXCLUDED.night_fresh,
            night_frozen      = EXCLUDED.night_frozen,
            shift_timings     = EXCLUDED.shift_timings,
            timezone          = EXCLUDED.timezone,
            aggregated_at     = now(),
            -- NOTE: the remark column is intentionally absent here. It is
            -- human-entered, and a recompute must never wipe it.
            updated_at        = now(),
            day_first_reading   = EXCLUDED.day_first_reading,
            day_last_reading    = EXCLUDED.day_last_reading,
            night_first_reading = EXCLUDED.night_first_reading,
            night_last_reading  = EXCLUDED.night_last_reading
    `;

    const params = [
        farmId,
        formatShiftTimings(sc),
        data.timezone,
        rows.map(r => r.date),
        rows.map(r => r.day.fresh.toFixed(2)),
        rows.map(r => r.day.frozen.toFixed(2)),
        rows.map(r => r.night.fresh.toFixed(2)),
        rows.map(r => r.night.frozen.toFixed(2)),
        rows.map(r => r.day.first ?? null),
        rows.map(r => r.day.last ?? null),
        rows.map(r => r.night.first ?? null),
        rows.map(r => r.night.last ?? null),
    ];

    try {
        const res = await pool.query(sql, params);
        return { stored: res.rowCount };
    } catch (error) {
        logger.error(`[DailyProduction] store failed (${data.month}, farm ${farmId}): ${error.message}`);
        throw error;
    }
};

export const getStoredDailyProduction = async ({ year, month, farmId = null, timezone, upTo = null }) => {
    const lastDay = daysInMonth(year, month);
    return getStoredDailyProductionRange({
        from: `${year}-${pad2(month)}-01`,
        to: `${year}-${pad2(month)}-${pad2(lastDay)}`,
        farmId,
        timezone,
        upTo,
        label: `${year}-${pad2(month)}`,
    });
};

const nextDate = (yyyyMmDd) => {
    const [y, m, d] = yyyyMmDd.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    dt.setUTCDate(dt.getUTCDate() + 1);
    return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
};

export const getStoredDailyProductionRange = async ({ from, to, farmId = null, timezone, upTo = null, label = null }) => {
    let effectiveFarmId = farmId;
    if (!effectiveFarmId) {
        const { rows: farms } = await pool.query(
            `SELECT DISTINCT farm_id FROM processing_plant.daily_production_aggregates
              WHERE report_date >= $1::date AND report_date <= $2::date`,
            [from, to]
        );
        if (farms.length === 1) effectiveFarmId = farms[0].farm_id;
        else {
            if (farms.length > 1) {
                logger.warn(`[DailyProduction] ${farms.length} farms stored in ${from}..${to}; pass farm_id to disambiguate. Using unattributed (farm_id '')`);
            }
            effectiveFarmId = ALL_FARMS;
        }
    }
    const monthStartStr = from;
    const monthEndStr = to;

    const aggSql = `
        SELECT
            id,
            to_char(report_date, 'YYYY-MM-DD') AS report_date,
            day_fresh, day_frozen, night_fresh, night_frozen,
            shift_timings, timezone, remark,
            day_first_reading, day_last_reading,
            night_first_reading, night_last_reading
        FROM processing_plant.daily_production_aggregates
        WHERE farm_id = $1
          AND report_date >= $2::date
          AND report_date <= $3::date
        ORDER BY report_date
    `;

    try {
        // One query now - the remark lives on the aggregate row itself.
        const aggRes = await pool.query(aggSql, [effectiveFarmId, monthStartStr, monthEndStr]);

        const cutoff = upTo ? formatInTimeZone(upTo, timezone, 'yyyy-MM-dd') : null;
        const byDate = new Map(aggRes.rows.map(r => [r.report_date, r]));

        const rows = [];
        let sNo = 0;
        for (let dateStr = from; dateStr <= to; dateStr = nextDate(dateStr)) {
            if (cutoff && dateStr > cutoff) break; // to-date: drop future rows
            sNo++;
            const src = byDate.get(dateStr);
            const row = emptyRow(dateStr, sNo);
            if (src) {
                row.day.fresh = Number(src.day_fresh) || 0;
                row.day.frozen = Number(src.day_frozen) || 0;
                row.night.fresh = Number(src.night_fresh) || 0;
                row.night.frozen = Number(src.night_frozen) || 0;
                row.day.total = row.day.fresh + row.day.frozen;
                row.night.total = row.night.fresh + row.night.frozen;
                row.aggregated = true;
                row.id = src.id;
                row.shiftTimings = src.shift_timings || null;
                const parsed = parseShiftTimings(src.shift_timings);
                if (parsed) row.shiftWindows = parsed;
                row.remark = src.remark ?? null;
            }
            row.total.fresh = row.day.fresh + row.night.fresh;
            row.total.frozen = row.day.frozen + row.night.frozen;
            row.total.grossTotal = row.total.fresh + row.total.frozen;
            rows.push(row);
        }

        const monthTotal = {
            day: emptyShift(),
            night: emptyShift(),
            total: { fresh: 0, frozen: 0, grossTotal: 0 },
        };
        for (const r of rows) {
            for (const shift of ['day', 'night']) {
                monthTotal[shift].fresh += r[shift].fresh;
                monthTotal[shift].frozen += r[shift].frozen;
                monthTotal[shift].total += r[shift].total;
            }
            monthTotal.total.fresh += r.total.fresh;
            monthTotal.total.frozen += r.total.frozen;
            monthTotal.total.grossTotal += r.total.grossTotal;
        }

        const first = aggRes.rows[0];
        const firstParsed = first ? parseShiftTimings(first.shift_timings) : null;
        const stored = firstParsed
            ? { ...firstParsed, source: 'stored' }
            : { ...DEFAULT_SHIFT_CONFIG, source: 'default' };

        return {
            month: label || from.slice(0, 7),
            from,
            to: rows.length ? rows[rows.length - 1].date : to,
            timezone: first?.timezone || timezone,
            farmId: effectiveFarmId,
            shiftConfig: {
                day: { ...stored.day, crossesMidnight: crossesMidnight(stored.day) },
                night: { ...stored.night, crossesMidnight: crossesMidnight(stored.night) },
                source: stored.source,
            },
            rows,
            monthTotal,
            missingAggregates: rows.filter(r => !r.aggregated).length,
        };
    } catch (error) {
        logger.error(`[DailyProduction] read failed (${from}..${to}, farm ${effectiveFarmId}): ${error.message}`);
        throw error;
    }
};
