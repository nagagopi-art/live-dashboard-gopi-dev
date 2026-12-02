// Hourly dispensed feed for one day, every farm on this server. Compares each feeder's hourly feed
// calculated from packets (iot.feeder_readings) with iot.feeder_hourly_mode_feed (rolled up from
// device H frames) and lists hours that differ by more than 1 kg.
//
//   GET  /api/stats/hourly-dispensed-vs-hframe?date=YYYY-MM-DD&excludeRunning=true[&stream=1]
//        -> flagged feeder-hours, each with its tab: main = no feeder_hourly_mode_feed row for the
//           hour (H frame missing), other = both sides present but different. stream=1 sends
//           newline-delimited JSON progress lines, then the result, like the slot report.
//   GET  /api/stats/hourly-dispensed-vs-hframe/h-frame?feederLocationId=X&bucket=ISO
//        -> the H frames stored for that hour, its feeder_hourly_mode_feed rows, and the H frame
//           payload the server would insert, built from the hour's packets.
//   POST /api/stats/hourly-dispensed-vs-hframe/h-frame   body { feederLocationId, bucket, overrides? }
//        -> inserts that payload into iot.feeder_hour_dispense_readings (updated_by = 'server') and
//           rolls it up into feeder_hourly_mode_feed, only when the hour has packets and no H frame.
//           overrides may set hour_feed only.
//   POST /api/stats/hourly-dispensed-vs-hframe/h-frame-feed   body { feederLocationId, bucket, frameId, hourFeed }
//        -> sets hour_feed on that stored H frame (updated_by = 'server') and upserts its
//           feeder_hourly_mode_feed row, in one transaction.
//
// Hourly feed from packets: the sum of rises in today_dispensed_feed between a feeder's consecutive
// packets from one device, counted in the hour the later packet arrived. A drop (the daily reset or a
// controller restart) counts the new value from 0. Hours are clock hours, so a feed dispense
// finishing a few seconds before the hour can land in the next hour on one side only.
// An H frame for hour_of_day N covers the hour ending at N in farm time; feeder_hourly_mode_feed
// stores it at the start of that hour (bucket).

import express from 'express';
import { DateTime } from 'luxon';
import { pool } from '../interfaces/db/db_context.js';
import { logger } from '../interfaces/logger.js';
import {
    round2, naturalCompare, fetchFarmSlotCounts, fetchFarmInfo, fetchPondNames, fetchFeederNames, feedDayWindow,
} from './slot-dispensed-vs-sframe.js';
import { insertServerHourDispenseReadingToDB, updateHourFeedToDB } from '../interfaces/db/feeder-special-frames.js';

const { Router } = express;
export const hourlyDispensedVsHFrameRouter = Router();

// Feeder-hours whose calculated and hourly-table feed differ by more than this are flagged. Fixed by design.
const THRESHOLD_KG = 1;
const HOUR_MS = 60 * 60 * 1000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const yesterdayUtc = () => DateTime.utc().minus({ days: 1 }).toISODate();

const TABS = [
    { key: 'main', label: 'H frame missing' },
    { key: 'other', label: 'Other differences' },
];

const REPORT_NOTES = [
    'Calculated feed: rises in today_dispensed_feed between consecutive packets in iot.feeder_readings, per clock hour in farm time.',
    'Hourly table: iot.feeder_hourly_mode_feed (from device H frames), summed across modes.',
];

// Packet-based hourly feed for one farm (or one feeder when $4 is set) between $2 and $3. One reading
// before the window per device sets the starting total; 6 hours of lookback covers the gap.
const HOURLY_CALC_SQL = `
    WITH r AS (
        SELECT feeder_location_id, device_id, pond_id, fw_version, epoch_date,
               COALESCE(NULLIF(operation_mode, ''), 'unknown') AS mode,
               today_dispensed_feed::float8 AS tdf
        FROM iot.feeder_readings
        WHERE farm_id = $1
          AND epoch_date >= $2::timestamptz - interval '6 hours' AND epoch_date < $3::timestamptz
          AND today_dispensed_feed IS NOT NULL AND feeder_location_id IS NOT NULL
          AND ($4::text IS NULL OR feeder_location_id = $4)
    ),
    d AS (
        SELECT *, LAG(tdf) OVER (PARTITION BY feeder_location_id, device_id ORDER BY epoch_date) AS prev FROM r
    ),
    inc AS (
        SELECT feeder_location_id, pond_id, fw_version, mode, date_trunc('hour', epoch_date) AS bucket,
               CASE WHEN prev IS NULL THEN tdf WHEN tdf >= prev THEN tdf - prev ELSE tdf END AS delta
        FROM d WHERE epoch_date >= $2::timestamptz
    ),
    tot AS (
        SELECT feeder_location_id, bucket, SUM(delta)::float8 AS feed, COUNT(*)::int AS packets,
               MAX(pond_id) AS pond_id, MAX(fw_version) AS fw
        FROM inc GROUP BY feeder_location_id, bucket
    ),
    modes AS (
        SELECT feeder_location_id, bucket,
               jsonb_agg(jsonb_build_object('mode', mode, 'feed', feed) ORDER BY feed DESC) AS modes
        FROM (SELECT feeder_location_id, bucket, mode, SUM(delta)::float8 AS feed FROM inc GROUP BY 1, 2, 3) m
        WHERE feed > 0
        GROUP BY feeder_location_id, bucket
    )
    SELECT tot.*, modes.modes FROM tot LEFT JOIN modes USING (feeder_location_id, bucket);
`;

const HOURLY_TABLE_SQL = `
    SELECT feeder_location_id, bucket, MAX(pond_id) AS pond_id, SUM(total_esf)::float8 AS feed,
           jsonb_agg(jsonb_build_object('mode', operation_mode, 'feed', total_esf::float8) ORDER BY total_esf DESC) AS modes
    FROM iot.feeder_hourly_mode_feed
    WHERE feeder_location_id = ANY($1) AND bucket >= $2::timestamptz AND bucket < $3::timestamptz
    GROUP BY feeder_location_id, bucket;
`;

// updated_by is read through to_jsonb so this works before the migration adds the column.
const H_FRAMES_SQL = `
    SELECT h.id, h.feeder_location_id, h.epoch, h.epoch_date, h.hour_of_day, h.hour_feed::float8 AS hour_feed,
           h.dispensed_feed_by_mode, h.operation_mode, h.tz, h.device_id, h.tdf_start_feed, h.tdf_end_feed,
           COALESCE(to_jsonb(h) ->> 'updated_by', 'feeder') AS updated_by
    FROM iot.feeder_hour_dispense_readings h
    WHERE h.feeder_location_id = ANY($1) AND h.epoch_date >= $2::timestamptz AND h.epoch_date < $3::timestamptz + interval '2 days'
    ORDER BY h.epoch_date;
`;

// The bucket (hour start) an H frame rolls up into: the same rule as the hourly-mode-feed rollup in
// interfaces/db/feeder-special-frames.js.
function hFrameBucketMs(epochDate, hourOfDay, tz) {
    const local = DateTime.fromJSDate(epochDate, { zone: tz });
    const h = Number(hourOfDay);
    const base = local.hour >= h - 1 ? local.startOf('day') : local.startOf('day').minus({ days: 1 });
    return base.plus({ hours: h - 1 }).toMillis();
}

const hourLabel = (bucketMs, tz) => {
    const start = DateTime.fromMillis(bucketMs, { zone: tz });
    return `${start.toFormat('HH:mm')}–${start.plus({ hours: 1 }).toFormat('HH:mm')}`;
};

async function fetchFarmFeederIds(farmId, date) {
    const { rows } = await pool.query(
        `SELECT DISTINCT feeder_location_id FROM live_feed.daily_routine_feeder_slots
         WHERE farm_id = $1 AND date = $2::date AND feeder_location_id IS NOT NULL`,
        [farmId, date]
    );
    return rows.map(r => r.feeder_location_id);
}

// One farm, one feed day. Every feeder-hour with feed on either side, compared.
async function compareFarmDay(farm, date, now, excludeRunning) {
    const { start, end } = feedDayWindow(date, farm);
    const { rows: calc } = await pool.query(HOURLY_CALC_SQL, [farm.id, start, end, null]);
    const feederIds = [...new Set([...calc.map(r => r.feeder_location_id), ...await fetchFarmFeederIds(farm.id, date)])];
    const { rows: hourly } = feederIds.length ? await pool.query(HOURLY_TABLE_SQL, [feederIds, start, end]) : { rows: [] };

    const hours = new Map();
    const hourFor = (row) => {
        const bucketMs = row.bucket.getTime();
        const key = `${row.feeder_location_id}|${bucketMs}`;
        if (!hours.has(key)) {
            hours.set(key, { farmId: farm.id, date, feederLocationId: row.feeder_location_id, bucketMs, pondId: row.pond_id,
                calc: null, calcModes: [], packets: 0, fw: null, hourly: null, hourlyModes: [] });
        }
        return hours.get(key);
    };
    for (const row of calc) {
        Object.assign(hourFor(row), { calc: row.feed, calcModes: row.modes || [], packets: row.packets, fw: row.fw, pondId: row.pond_id });
    }
    for (const row of hourly) {
        const h = hourFor(row);
        Object.assign(h, { hourly: row.feed, hourlyModes: row.modes || [] });
        if (!h.pondId) h.pondId = row.pond_id;
    }

    let running = 0;
    const compared = [];
    for (const h of hours.values()) {
        if (excludeRunning && h.bucketMs + HOUR_MS > now.toMillis()) { running++; continue; }
        const calcKg = h.calc == null ? null : round2(h.calc);
        const hourlyKg = h.hourly == null ? null : round2(h.hourly);
        if (!(calcKg > 0) && !(hourlyKg > 0)) continue; // no feed either side
        compared.push({ ...h, calc: calcKg, hourly: hourlyKg, difference: round2((calcKg ?? 0) - (hourlyKg ?? 0)) });
    }
    return { hours: compared, running };
}

async function attachHFrames(flagged, farmsById) {
    const byFeeder = new Map();
    for (const h of flagged) {
        if (!byFeeder.has(h.feederLocationId)) byFeeder.set(h.feederLocationId, []);
        byFeeder.get(h.feederLocationId).push(h);
        h.hFrames = [];
    }
    if (!byFeeder.size) return;
    const from = new Date(Math.min(...flagged.map(h => h.bucketMs))).toISOString();
    const to = new Date(Math.max(...flagged.map(h => h.bucketMs)) + HOUR_MS).toISOString();
    const { rows } = await pool.query(H_FRAMES_SQL, [[...byFeeder.keys()], from, to]);
    for (const frame of rows) {
        const candidates = byFeeder.get(frame.feeder_location_id) || [];
        if (!candidates.length) continue;
        const tz = farmsById.get(candidates[0].farmId).timezone;
        const bucketMs = hFrameBucketMs(frame.epoch_date, frame.hour_of_day, tz);
        const match = candidates.find(h => h.bucketMs === bucketMs);
        if (match) match.hFrames.push({ id: frame.id, hourFeed: frame.hour_feed, updatedBy: frame.updated_by, epochMs: frame.epoch_date.getTime() });
    }
}

async function runHourlyComparison({ date, excludeRunning, onProgress = () => {} }) {
    onProgress(1, 'Finding farms', 5);
    const slotCounts = await fetchFarmSlotCounts([date]);
    const farmIds = [...new Set([...slotCounts.keys()].map(key => key.split('|')[0]))];
    const farms = farmIds.length ? await fetchFarmInfo(farmIds) : [];
    const farmsById = new Map(farms.map(farm => [farm.id, farm]));
    const weight = (farm) => Math.max(1, slotCounts.get(`${farm.id}|${date}`) || 0);
    const totalWeight = farms.reduce((sum, farm) => sum + weight(farm), 0) || 1;
    const toPercent = (w) => 5 + Math.round(w / totalWeight * 85);

    const now = DateTime.now();
    const all = [];
    const farmDays = [];
    let done = 0;
    for (const farm of farms) {
        onProgress(toPercent(done), `Comparing ${farm.name}`, toPercent(done + weight(farm)));
        const { hours, running } = await compareFarmDay(farm, date, now, excludeRunning);
        all.push(...hours);
        farmDays.push({ farm: farm.name, date, hours: hours.length, flagged: hours.filter(h => Math.abs(h.difference) > THRESHOLD_KG).length,
            runningWithData: excludeRunning ? running : null });
        done += weight(farm);
    }

    const flagged = all.filter(h => Math.abs(h.difference) > THRESHOLD_KG);
    onProgress(90, 'Finding H frames', 95);
    await attachHFrames(flagged, farmsById);
    onProgress(95, 'Looking up pond and feeder names', 100);
    const [pondNames, feederNames] = await Promise.all([
        fetchPondNames([...new Set(flagged.map(h => h.pondId).filter(Boolean))]),
        fetchFeederNames([...new Set(flagged.map(h => h.feederLocationId))]),
    ]);
    onProgress(100, 'Done', 100);

    const runningLabel = excludeRunning && farms.length
        ? `  |  Hours still running at ${now.setZone(farms[0].timezone).toFormat('dd-LLL HH:mm')} ${farms[0].timezone} left out`
        : '';
    const feederName = (h) => feederNames.get(h.feederLocationId) || h.feederLocationId;
    const pondName = (h) => pondNames.get(h.pondId) || h.pondId || '-';
    const withData = new Map();
    for (const h of all) withData.set(h.farmId, (withData.get(h.farmId) || 0) + 1);

    return {
        rangeLabel: `${DateTime.fromISO(date).toFormat('dd LLL yyyy')}${runningLabel}`,
        threshold: THRESHOLD_KG,
        generatedAt: now.toUTC().toISO(),
        tabs: TABS,
        notes: REPORT_NOTES,
        farmDays,
        timezones: [...new Set(farms.map(farm => farm.timezone))],
        farms: farms.map(farm => farm.name),
        dates: [{ iso: date, short: DateTime.fromISO(date).toFormat('dd LLL'), label: DateTime.fromISO(date).toFormat('dd-LLL-yyyy') }],
        // Feeder-hours with feed on either side, per farm (the "with data" count).
        slotsWithData: farms.map(farm => ({ farm: farm.name, date, count: withData.get(farm.id) || 0 })),
        rows: farms.flatMap(farm => flagged.filter(h => h.farmId === farm.id)
            .sort((a, b) => naturalCompare(pondName(a), pondName(b)) || naturalCompare(feederName(a), feederName(b)) || a.bucketMs - b.bucketMs)
            .map(h => {
                const latest = h.hFrames[h.hFrames.length - 1];
                return {
                    farm: farm.name,
                    pond: pondName(h),
                    date,
                    dateLabel: DateTime.fromISO(date).toFormat('dd-LLL-yyyy'),
                    feeder: feederName(h),
                    feederId: h.feederLocationId,
                    fw: h.fw ?? null,
                    bucket: new Date(h.bucketMs).toISOString(),
                    bucketMs: h.bucketMs,
                    hour: hourLabel(h.bucketMs, farm.timezone),
                    tz: farm.timezone,
                    calc: h.calc,
                    calcModes: h.calcModes,
                    packets: h.packets,
                    hourly: h.hourly,
                    hourlyModes: h.hourlyModes,
                    hFrameCount: h.hFrames.length,
                    hFrame: latest ? { id: latest.id, hourFeed: latest.hourFeed, updatedBy: latest.updatedBy } : null,
                    diff: h.difference,
                    tab: h.hourly == null ? 'main' : 'other',
                };
            })),
    };
}

function parseQuery(query) {
    const date = query.date || yesterdayUtc();
    if (!ISO_DATE.test(date) || !DateTime.fromISO(date).isValid) throw new Error('date must be YYYY-MM-DD');
    return { date, excludeRunning: query.excludeRunning !== 'false' };
}

hourlyDispensedVsHFrameRouter.get('/hourly-dispensed-vs-hframe', async (req, res) => {
    let params;
    try {
        params = parseQuery(req.query);
    } catch (error) {
        return res.status(400).json({ error: error.message });
    }
    const startedAt = Date.now();
    const run = (onProgress) => runHourlyComparison({ ...params, onProgress }).then(report => {
        logger.info(`hourly-dispensed-vs-hframe ${params.date}: ${report.rows.length} feeder-hours flagged (${Date.now() - startedAt}ms)`);
        return report;
    });
    if (req.query.stream === '1' || req.query.stream === 'true') {
        res.set({ 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
        res.flushHeaders();
        const send = (line) => res.write(`${JSON.stringify(line)}\n`);
        let last = '';
        try {
            const report = await run((percent, step, until) => {
                if (`${percent}|${step}` === last) return;
                last = `${percent}|${step}`;
                send({ type: 'progress', percent, step, until });
            });
            send({ type: 'result', data: report });
        } catch (error) {
            logger.error(`hourly-dispensed-vs-hframe ${params.date} failed: ${error.stack || error.message}`);
            send({ type: 'error', error: error.message });
        }
        return res.end();
    }
    try {
        const report = await run(() => {});
        res.set('Cache-Control', 'no-store').json(report);
    } catch (error) {
        logger.error(`hourly-dispensed-vs-hframe ${params.date} failed: ${error.stack || error.message}`);
        res.status(500).json({ error: error.message });
    }
});

// ---- One feeder-hour: stored H frames, hourly rows, and a server-built H frame ----

const EDITABLE_FIELDS = ['hour_feed'];

function parseHourInput(input) {
    const feederLocationId = String(input.feederLocationId || '').trim();
    if (!feederLocationId) throw new Error('feederLocationId is required');
    const bucket = DateTime.fromISO(String(input.bucket || ''), { zone: 'utc' });
    if (!bucket.isValid || bucket.minute !== 0 || bucket.second !== 0 || bucket.millisecond !== 0) {
        throw new Error('bucket must be the hour start as an ISO timestamp');
    }
    return { feederLocationId, bucketMs: bucket.toMillis() };
}

async function fetchFeederFarm(feederLocationId, bucketMs) {
    const around = [new Date(bucketMs - 86400000).toISOString(), new Date(bucketMs + 86400000).toISOString()];
    const { rows } = await pool.query(
        `SELECT farm_id FROM iot.feeder_readings
         WHERE feeder_location_id = $1 AND epoch_date >= $2 AND epoch_date < $3 AND farm_id IS NOT NULL LIMIT 1`,
        [feederLocationId, ...around]
    );
    let farmId = rows[0]?.farm_id;
    if (!farmId) {
        const slot = await pool.query(
            `SELECT farm_id FROM live_feed.daily_routine_feeder_slots WHERE feeder_location_id = $1 AND farm_id IS NOT NULL LIMIT 1`,
            [feederLocationId]
        );
        farmId = slot.rows[0]?.farm_id;
    }
    if (!farmId) return null;
    const [farm] = await fetchFarmInfo([farmId]);
    return farm;
}

async function buildServerHFrame({ feederLocationId, bucketMs }) {
    const farm = await fetchFeederFarm(feederLocationId, bucketMs);
    if (!farm) return { payload: null, existing: [], hourlyRows: [], canInsert: false, reason: 'No farm found for this feeder location' };
    const start = new Date(bucketMs).toISOString();
    const end = new Date(bucketMs + HOUR_MS).toISOString();

    const [{ rows: frames }, { rows: hourlyRows }, { rows: calcRows }, { rows: last }] = await Promise.all([
        pool.query(H_FRAMES_SQL, [[feederLocationId], new Date(bucketMs - HOUR_MS).toISOString(), end]),
        pool.query(
            `SELECT operation_mode, total_esf::float8 AS feed, pond_id, updated_at FROM iot.feeder_hourly_mode_feed
             WHERE feeder_location_id = $1 AND bucket = $2::timestamptz ORDER BY operation_mode`,
            [feederLocationId, start]
        ),
        pool.query(HOURLY_CALC_SQL, [farm.id, start, end, feederLocationId]),
        // The hour's last packet, and the total just before the hour, for the payload's device and TDF fields.
        pool.query(
            `SELECT
               (SELECT to_jsonb(x) FROM (
                  SELECT device_id, rssi, device_type, fdc_fw_version, pond_id, farm_id, zone_id, schedule_id,
                         today_dispensed_feed::float8 AS tdf, today_expected_feed::float8 AS expected
                  FROM iot.feeder_readings
                  WHERE feeder_location_id = $1 AND epoch_date >= $2::timestamptz AND epoch_date < $3::timestamptz
                    AND today_dispensed_feed IS NOT NULL
                  ORDER BY epoch_date DESC LIMIT 1) x) AS last_packet,
               (SELECT today_dispensed_feed::float8 FROM iot.feeder_readings
                WHERE feeder_location_id = $1 AND epoch_date < $2::timestamptz AND epoch_date >= $2::timestamptz - interval '6 hours'
                  AND today_dispensed_feed IS NOT NULL
                ORDER BY epoch_date DESC LIMIT 1) AS tdf_before`,
            [feederLocationId, start, end]
        ),
    ]);

    const existing = frames
        .filter(frame => hFrameBucketMs(frame.epoch_date, frame.hour_of_day, farm.timezone) === bucketMs)
        .map(frame => ({ ...frame, epoch_date: frame.epoch_date.toISOString() }));
    const calc = calcRows[0];
    const lastPacket = last[0]?.last_packet;
    if (!calc || !lastPacket) {
        return { payload: null, existing, hourlyRows, canInsert: false, editable: EDITABLE_FIELDS, reason: 'The hour has no packets to build an H frame from' };
    }

    const hourFeed = round2(calc.feed);
    const modes = (calc.modes || []).map(m => ({ feed: round2(m.feed), mode: m.mode }));
    const tdfBefore = last[0].tdf_before;
    const tdfEnd = lastPacket.tdf;
    const local = DateTime.fromMillis(bucketMs, { zone: farm.timezone });
    const endSeconds = Math.round((bucketMs + HOUR_MS) / 1000);
    const payload = {
        device_id: lastPacket.device_id,
        rssi: lastPacket.rssi,
        device_type: lastPacket.device_type || '',
        fdc_fw_version: lastPacket.fdc_fw_version,
        epoch: endSeconds,
        epoch_date: new Date(endSeconds * 1000).toISOString(),
        tz: farm.timezone,
        feeder_location_id: feederLocationId,
        pond_id: lastPacket.pond_id,
        farm_id: lastPacket.farm_id || farm.id,
        zone_id: lastPacket.zone_id,
        frame_type: 'H',
        frame_rsn: 0,
        hour_of_day: local.hour + 1,
        hour_feed: hourFeed,
        operation_mode: modes[0]?.mode || '',
        dispensed_feed_by_mode: modes,
        schedule_id: lastPacket.schedule_id ?? -1,
        // A reset during the hour makes the earlier total meaningless as a start.
        tdf_start_feed: tdfBefore != null && tdfBefore <= tdfEnd ? tdfBefore : round2(tdfEnd - hourFeed),
        tdf_end_feed: tdfEnd,
        is_reboot: -1,
        today_dispensed_feed: tdfEnd,
        today_expected_feed: lastPacket.expected,
        is_history: 0,
        updated_by: 'server',
    };
    if (existing.length) {
        return { payload, existing, hourlyRows, canInsert: false, editable: EDITABLE_FIELDS,
            reason: `This hour already has ${existing.length} H frame${existing.length > 1 ? 's' : ''}` };
    }
    if (!(hourFeed > 0)) {
        return { payload, existing, hourlyRows, canInsert: false, editable: EDITABLE_FIELDS, reason: 'The packets show no feed in this hour' };
    }
    return { payload, existing, hourlyRows, canInsert: true, editable: EDITABLE_FIELDS, reason: null };
}

// The feed per mode for a new hour_feed: kept as is when unchanged, else all on the hour's one mode.
function modesForFeed(modes, hourFeed, fallbackMode) {
    const list = Array.isArray(modes) ? modes : [];
    const total = round2(list.reduce((sum, m) => sum + Number(m.feed || 0), 0));
    if (total === round2(hourFeed)) return list;
    if (list.length > 1) throw new Error('This hour has feed in more than one mode, so hour_feed can\'t be changed here');
    const mode = list[0]?.mode || fallbackMode;
    if (!mode) throw new Error('The hour has no operation mode to put the feed on');
    return hourFeed > 0 ? [{ feed: round2(hourFeed), mode }] : [];
}

hourlyDispensedVsHFrameRouter.get('/hourly-dispensed-vs-hframe/h-frame', async (req, res) => {
    let input;
    try {
        input = parseHourInput(req.query);
    } catch (error) {
        return res.status(400).json({ error: error.message });
    }
    try {
        res.set('Cache-Control', 'no-store').json(await buildServerHFrame(input));
    } catch (error) {
        logger.error(`hourly-dispensed-vs-hframe h-frame preview ${input.feederLocationId} failed: ${error.stack || error.message}`);
        res.status(500).json({ error: error.message });
    }
});

hourlyDispensedVsHFrameRouter.post('/hourly-dispensed-vs-hframe/h-frame', async (req, res) => {
    const body = req.body || {};
    let input;
    try {
        input = parseHourInput(body);
    } catch (error) {
        return res.status(400).json({ error: error.message });
    }
    try {
        const built = await buildServerHFrame(input);
        if (!built.canInsert) return res.status(409).json({ error: built.reason, existing: built.existing });
        const payload = { ...built.payload };
        const overrides = body.overrides || {};
        for (const key of Object.keys(overrides)) {
            if (!EDITABLE_FIELDS.includes(key)) return res.status(400).json({ error: `${key} can't be changed` });
        }
        if ('hour_feed' in overrides) {
            const hourFeed = Number(overrides.hour_feed);
            if (overrides.hour_feed === '' || overrides.hour_feed == null || !Number.isFinite(hourFeed)) return res.status(400).json({ error: 'hour_feed must be a number' });
            if (hourFeed < 0) return res.status(400).json({ error: "hour_feed can't be negative" });
            try {
                payload.dispensed_feed_by_mode = modesForFeed(payload.dispensed_feed_by_mode, hourFeed, payload.operation_mode);
            } catch (error) {
                return res.status(400).json({ error: error.message });
            }
            payload.hour_feed = round2(hourFeed);
        }
        const { updated_by: _updatedBy, ...row } = payload;
        const inserted = await insertServerHourDispenseReadingToDB({ ...row, dispensed_feed_by_mode: JSON.stringify(row.dispensed_feed_by_mode) });
        logger.info(`hourly-dispensed-vs-hframe: server H frame inserted for ${input.feederLocationId} hour ${new Date(input.bucketMs).toISOString()}, id ${inserted?.id}, hour_feed ${payload.hour_feed}`);
        res.status(201).json({ inserted, payload });
    } catch (error) {
        logger.error(`hourly-dispensed-vs-hframe h-frame insert ${input.feederLocationId} failed: ${error.stack || error.message}`);
        res.status(500).json({ error: error.message });
    }
});

hourlyDispensedVsHFrameRouter.post('/hourly-dispensed-vs-hframe/h-frame-feed', async (req, res) => {
    const body = req.body || {};
    let input;
    try {
        input = parseHourInput(body);
    } catch (error) {
        return res.status(400).json({ error: error.message });
    }
    const frameId = String(body.frameId ?? '').trim();
    const hourFeed = Number(body.hourFeed);
    if (!/^\d+$/.test(frameId)) return res.status(400).json({ error: 'frameId must be the H frame row id' });
    if (body.hourFeed === '' || body.hourFeed == null || !Number.isFinite(hourFeed)) return res.status(400).json({ error: 'hourFeed must be a number' });
    if (hourFeed < 0) return res.status(400).json({ error: "hourFeed can't be negative" });
    try {
        const built = await buildServerHFrame(input);
        const frame = built.existing.find(f => String(f.id) === frameId);
        if (!frame) return res.status(404).json({ error: `H frame ${frameId} is not one of this hour's H frames for this feeder location` });
        let modes;
        try {
            modes = modesForFeed(frame.dispensed_feed_by_mode, hourFeed, frame.operation_mode || built.payload?.operation_mode);
        } catch (error) {
            return res.status(400).json({ error: error.message });
        }
        const farm = await fetchFeederFarm(input.feederLocationId, input.bucketMs);
        const updated = await updateHourFeedToDB({
            frameId, feederLocationId: input.feederLocationId, hourFeed: round2(hourFeed), dispensedFeedByMode: modes, tz: farm?.timezone,
        });
        if (!updated) return res.status(409).json({ error: 'The H frame changed while updating; reload and try again' });
        logger.info(`hourly-dispensed-vs-hframe: H frame ${frameId} (${input.feederLocationId}) hour_feed ${frame.hour_feed} -> ${hourFeed}`);
        res.json({ frame: updated, previousFeed: frame.hour_feed });
    } catch (error) {
        logger.error(`hourly-dispensed-vs-hframe h-frame-feed ${input.feederLocationId} failed: ${error.stack || error.message}`);
        res.status(500).json({ error: error.message });
    }
});
