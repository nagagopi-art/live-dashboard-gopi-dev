// Slot dispensed vs S frame report for one day, every farm on this server. Compares each feeder
// slot's calculated feed (feeder packets in iot.feeder_readings) with its S frame feed
// (iot.feeder_slot_dispense_readings) and lists slots that differ by more than 1 kg.
//
//   GET /api/stats/slot-dispensed-vs-sframe?date=YYYY-MM-DD&excludeRunning=true&fwMin=43
//        -> flagged slots with their Reason (Issue A-D) and the page tab each belongs on
//           (main = S frame missing or Issue D, abc = Issue A/B/C, other = the rest).
//   Add stream=1 for newline-delimited JSON instead: {"type":"progress","percent":N,"step":"...","until":M}
//   lines while it runs, then {"type":"result","data":{...}} or {"type":"error","error":"..."}.
//
// date defaults to yesterday (UTC). excludeRunning defaults to true:
// slots whose end time hasn't passed are left out, since their S frame can't have arrived yet.
// fwMin is optional and filters on each feeder's current firmware in Redis.
// The page for this API is static/slot-dispensed-vs-sframe.html (served at /static/...).

import express from 'express';
import { createClient } from 'redis';
import { DateTime } from 'luxon';
import { driver } from '../interfaces/db/neo4j_context.js';
import { pool } from '../interfaces/db/db_context.js';
import { getDataFromELK } from '../interfaces/elk.js';
import { logger } from '../interfaces/logger.js';
import { FEEDER_LOG_ACTION_TYPE } from '../enum.js';
import { insertServerSlotDispenseReadingToDB, updateSlotDispensedFeedToDB } from '../interfaces/db/feeder-special-frames.js';

const { Router } = express;
export const slotDispensedVsSFrameRouter = Router();

const EARLY_S_FRAME_MS = 10 * 60 * 1000;
const ELK_PAGE_SIZE = 10000;
const REDIS_BATCH_SIZE = 200;

// Same as getCombinedFeederModeSessionsFromLiveFeedDB (workers/cron/sensor.js), scoped to one
// farm and one date, and to one slot when $3 is set. A slot can return one row per session.
const CALCULATED_FEED_SQL = `
    WITH feeder_base AS (
        SELECT
            drfs.id AS slot_id,
            drfs.tenant_id, drfs.farm_id, drfs.pond_id, drfs.pond_name,
            fr.feeder_location_id,
            drfs.date, drfs.total_feed, drfs.zone_id,
            drfs.start_time, drfs.end_time,
            fr.epoch_date, fr.today_dispensed_feed, fr.dispensed_spin_feed,
            rtd.mode
        FROM live_feed.daily_routine_feeder_slots drfs
        JOIN live_feed.daily_routine_slots drs
            ON drfs.routine_slot_id = drs.id
        JOIN live_feed.routine_template_daily rtd
            ON drs.routine_template_daily_id = rtd.id
        JOIN iot.feeder_readings fr
            ON fr.feeder_slot_id = drfs.id
            AND fr.operation_mode = rtd.mode
            AND fr.frame_info IN (4, 5)
            AND fr.pond_id = drfs.pond_id
        WHERE drfs.date = $1::date
        AND drfs.farm_id = $2
        AND ($3::int IS NULL OR drfs.id = $3::int)
        AND fr.epoch_date >= rtd.routine_date - interval '2 days'
        AND fr.epoch_date <= rtd.routine_date + interval '2 days'
    ),
    ordered AS (
        SELECT *
        FROM feeder_base
        ORDER BY feeder_location_id, epoch_date
    ),
    feeder_with_breaks AS (
        SELECT fb.*,
            CASE
                WHEN LAG(mode) OVER (
                        PARTITION BY fb.feeder_location_id, fb.slot_id
                        ORDER BY fb.epoch_date
                    ) IS NULL THEN 0
                WHEN LAG(mode) OVER (
                        PARTITION BY fb.feeder_location_id, fb.slot_id
                        ORDER BY fb.epoch_date
                    ) IS DISTINCT FROM fb.mode
                THEN 1 ELSE 0
            END AS session_break
        FROM ordered fb
    ),
    feeder_sessions AS (
        SELECT fwb.*,
            SUM(session_break) OVER (
                PARTITION BY fwb.feeder_location_id, fwb.slot_id
                ORDER BY fwb.epoch_date
            ) AS session_num
        FROM feeder_with_breaks fwb
    ),
    with_first_spin AS (
        SELECT fs.*,
            FIRST_VALUE(dispensed_spin_feed) OVER (
                PARTITION BY feeder_location_id, session_num, slot_id
                ORDER BY epoch_date
            ) AS first_spin_feed
        FROM feeder_sessions fs
    ),
    session_level AS (
        SELECT
            slot_id, pond_id, pond_name, feeder_location_id, session_num,
            MIN(epoch_date) AS mode_start_time,
            MAX(epoch_date) AS mode_end_time,
            COALESCE(MAX(today_dispensed_feed), 0) -
            CASE
                WHEN MIN(today_dispensed_feed) = 0 THEN 0
                ELSE MIN(today_dispensed_feed) - ROUND((MAX(first_spin_feed) / 1000)::numeric, 2)
            END AS dispensed_feed
        FROM with_first_spin
        GROUP BY slot_id, pond_id, pond_name, feeder_location_id, session_num
    )
    SELECT slot_id, pond_id, pond_name, feeder_location_id, SUM(dispensed_feed)::float8 AS feed,
           MIN(mode_start_time) AS slot_start, MAX(mode_end_time) AS slot_end
    FROM session_level
    GROUP BY slot_id, pond_id, pond_name, feeder_location_id;
`;

// Devices sometimes reuse an old slot_id on a later day, and resend a slot's frame as history,
// so looking S frames up by slot_id alone over-counts. Keep only frames that started inside the
// slot's feed day, then the latest frame per slot start. A slot split by a reboot has several
// starts, and those add up. slot_start_time is 0 on some frames, so those fall back to frame time.
// Rollover frames add 0 kg, so arrival time prefers frames that carry feed.
const S_FRAME_FEED_SQL = `
    WITH frames AS (
        SELECT DISTINCT ON (r.feeder_location_id, d.id, s.started_at)
            d.id AS slot_id, d.pond_id, d.pond_name, r.feeder_location_id, r.slot_dispensed_feed, r.epoch,
            r.device_id, r.slot_end_time, r.tdf_start_feed, r.tdf_end_feed, s.started_at
        FROM live_feed.daily_routine_feeder_slots d
        JOIN iot.feeder_slot_dispense_readings r ON r.slot_id = d.id::varchar
        CROSS JOIN LATERAL (
            SELECT CASE WHEN r.slot_start_time > 0
                        THEN to_timestamp(r.slot_start_time)
                        ELSE r.epoch_date END AS started_at
        ) s
        WHERE d.date = $1::date
          AND d.farm_id = $2
          AND r.feeder_location_id IS NOT NULL
          AND r.epoch_date >= $3::timestamptz
          AND r.epoch_date < $4::timestamptz + interval '2 days'
          AND s.started_at >= $3::timestamptz
          AND s.started_at < $4::timestamptz
        ORDER BY r.feeder_location_id, d.id, s.started_at, r.epoch_date DESC
    )
    SELECT slot_id, pond_id, pond_name, feeder_location_id,
           COALESCE(SUM(slot_dispensed_feed), 0)::float8 AS feed,
           to_timestamp(COALESCE(MAX(epoch) FILTER (WHERE slot_dispensed_feed > 0), MAX(epoch))) AS received_at,
           COUNT(DISTINCT device_id) FILTER (WHERE slot_dispensed_feed > 0) AS device_count,
           (ARRAY_AGG(device_id ORDER BY started_at) FILTER (WHERE slot_dispensed_feed > 0))[1] AS device_id,
           MIN(started_at) FILTER (WHERE slot_dispensed_feed > 0) AS s_frame_start,
           MAX(to_timestamp(slot_end_time)) FILTER (WHERE slot_dispensed_feed > 0 AND slot_end_time > 0) AS s_frame_end,
           (ARRAY_AGG(tdf_start_feed ORDER BY started_at) FILTER (WHERE slot_dispensed_feed > 0))[1] AS tdf_start,
           (ARRAY_AGG(tdf_end_feed ORDER BY started_at DESC) FILTER (WHERE slot_dispensed_feed > 0))[1] AS tdf_end
    FROM frames
    GROUP BY slot_id, pond_id, pond_name, feeder_location_id;
`;

// The S frame's TDF range says what the slot's first and last feed dispense did to today's
// total, so the first reading past each value is the frame that first reported that dispense.
// Readings must stay inside that range: just before the daily reset, today's total still holds
// the previous day's value.
const TDF_EPSILON = 0.01;
const ISSUE_FRAMES_SQL = `
    SELECT w.slot_id, w.feeder_location_id, w.tdf_start, w.tdf_end,
           first_seen.epoch_date AS first_at, first_seen.frame_info AS first_frame,
           first_seen.feeder_slot_id AS first_slot, first_seen.today_dispensed_feed::float8 AS first_tdf,
           last_seen.epoch_date AS last_at, last_seen.frame_info AS last_frame,
           last_seen.feeder_slot_id AS last_slot,
           COALESCE(before_last.tdf, w.tdf_start) AS before_last_tdf
    FROM unnest($1::int[], $2::text[], $3::text[], $4::timestamptz[], $5::timestamptz[], $6::float8[], $7::float8[])
        AS w(slot_id, feeder_location_id, device_id, s_start, s_end, tdf_start, tdf_end)
    LEFT JOIN LATERAL (
        SELECT fr.epoch_date, fr.frame_info, fr.feeder_slot_id, fr.today_dispensed_feed
        FROM iot.feeder_readings fr
        WHERE fr.device_id = w.device_id
          AND fr.epoch_date >= w.s_start - interval '5 seconds'
          AND fr.epoch_date <= w.s_end + interval '30 minutes'
          AND fr.today_dispensed_feed > w.tdf_start + ${TDF_EPSILON}
          AND fr.today_dispensed_feed <= w.tdf_end + ${TDF_EPSILON}
        ORDER BY fr.epoch_date, (fr.frame_info IN (4, 5)) DESC
        LIMIT 1
    ) first_seen ON TRUE
    LEFT JOIN LATERAL (
        SELECT fr.epoch_date, fr.frame_info, fr.feeder_slot_id
        FROM iot.feeder_readings fr
        WHERE fr.device_id = w.device_id
          AND fr.epoch_date >= w.s_start - interval '5 seconds'
          AND fr.epoch_date <= w.s_end + interval '30 minutes'
          AND fr.today_dispensed_feed >= w.tdf_end - ${TDF_EPSILON}
          AND fr.today_dispensed_feed <= w.tdf_end + ${TDF_EPSILON}
        ORDER BY fr.epoch_date, (fr.frame_info IN (4, 5)) DESC
        LIMIT 1
    ) last_seen ON TRUE
    LEFT JOIN LATERAL (
        SELECT MAX(fr.today_dispensed_feed)::float8 AS tdf
        FROM iot.feeder_readings fr
        WHERE fr.device_id = w.device_id
          AND fr.epoch_date >= w.s_start - interval '5 seconds'
          AND fr.epoch_date < last_seen.epoch_date
          AND fr.today_dispensed_feed < w.tdf_end - ${TDF_EPSILON}
    ) before_last ON TRUE;
`;

export const round2 = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
export const naturalCompare = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });

// Each feeder location's firmware from its latest reading in Redis, so it is today's firmware,
// whatever the report's dates. This connects directly because interfaces/kv.js returns nothing
// when ENABLE_REDIS is false, which would look like no feeder matched.
async function fetchLatestFirmware(dates) {
    const { rows } = await pool.query(
        `SELECT DISTINCT feeder_location_id FROM live_feed.daily_routine_feeder_slots
         WHERE date BETWEEN $1::date AND $2::date AND feeder_location_id IS NOT NULL`,
        [dates[0], dates[dates.length - 1]]
    );
    const locationIds = rows.map(r => r.feeder_location_id);

    const client = createClient({
        url: process.env.REDIS_URL,
        socket: { connectTimeout: 10000, reconnectStrategy: false },
    });
    client.on('error', () => {}); // a failed command or connect still rejects below
    await client.connect();
    try {
        const firmware = [];
        for (let i = 0; i < locationIds.length; i += REDIS_BATCH_SIZE) {
            const batch = locationIds.slice(i, i + REDIS_BATCH_SIZE);
            const values = await client.mGet(batch.map(id => `feeder:${id}:data`));
            values.forEach((value, index) => {
                const version = value ? Number(JSON.parse(value).fwVersion) : NaN;
                firmware.push({ feederLocationId: batch[index], fwVersion: Number.isFinite(version) ? version : null });
            });
        }
        if (locationIds.length && firmware.every(f => f.fwVersion === null)) {
            throw new Error('No feeder latest readings in Redis. Check that REDIS_URL matches this server.');
        }
        return firmware;
    } finally {
        await client.quit();
    }
}

// Slot rows per farm and date. The counts weight the progress a farm-day adds when it finishes.
export async function fetchFarmSlotCounts(dates) {
    const { rows } = await pool.query(
        `SELECT farm_id, date::text AS date, COUNT(*)::int AS slots FROM live_feed.daily_routine_feeder_slots
         WHERE date BETWEEN $1::date AND $2::date AND farm_id IS NOT NULL GROUP BY farm_id, date`,
        [dates[0], dates[dates.length - 1]]
    );
    return new Map(rows.map(r => [`${r.farm_id}|${r.date}`, r.slots]));
}

export async function fetchFarmInfo(farmIds) {
    const session = driver.session();
    try {
        const result = await session.run(
            `MATCH (f:Farm) WHERE f.id IN $farmIds
             RETURN f.id AS id, f.name AS name, f.timezone AS timezone, f.resetTime AS resetTime`,
            { farmIds }
        );
        const byId = new Map(result.records.map(record => [record.get('id'), {
            id: record.get('id'),
            name: (record.get('name') || record.get('id')).trim(),
            timezone: record.get('timezone'),
            resetMinutes: Number(record.get('resetTime')) || 0, // unset means the feed day starts at midnight
        }]));
        const missing = farmIds.filter(id => !byId.get(id)?.timezone);
        if (missing.length) throw new Error(`No Neo4j timezone for farm(s): ${missing.join(', ')}`);
        return [...byId.values()].sort((a, b) => naturalCompare(a.name, b.name));
    } finally {
        await session.close();
    }
}

export async function fetchPondNames(pondIds) {
    if (pondIds.length === 0) return new Map();
    const session = driver.session();
    try {
        const result = await session.run(
            `MATCH (p:Pond) WHERE p.id IN $ids RETURN p.id AS id, p.name AS name`,
            { ids: pondIds }
        );
        return new Map(result.records.map(record => [record.get('id'), (record.get('name') || '').trim()]));
    } finally {
        await session.close();
    }
}

export async function fetchFeederNames(feederLocationIds) {
    if (feederLocationIds.length === 0) return new Map();
    const session = driver.session();
    try {
        const result = await session.run(
            `MATCH (fl:FeederLocation) WHERE fl.id IN $ids
             OPTIONAL MATCH (fl)-[:HAS]->(f:Feeder)
             RETURN fl.id AS id, coalesce(fl.name, f.name) AS name`,
            { ids: feederLocationIds }
        );
        return new Map(result.records.map(record => [record.get('id'), record.get('name')]));
    } finally {
        await session.close();
    }
}

export function feedDayWindow(date, farm) {
    const start = DateTime.fromISO(date, { zone: farm.timezone }).startOf('day').plus({ minutes: farm.resetMinutes });
    return { start: start.toUTC().toISO(), end: start.plus({ days: 1 }).toUTC().toISO() };
}

// Each flagged slot's scheduled start and end, as timestamps. start_time and end_time are minutes
// into the farm's day, and a value before the reset time falls on the next calendar day. The page
// uses these to fetch packets for a slot that has none.
async function attachScheduledTimes(flagged, farmsById) {
    if (flagged.length === 0) return;
    const { rows } = await pool.query(
        `SELECT id, start_time, end_time FROM live_feed.daily_routine_feeder_slots WHERE id = ANY($1::int[])`,
        [[...new Set(flagged.map(slot => slot.slotId))]]
    );
    const byId = new Map(rows.map(row => [row.id, row]));
    for (const slot of flagged) {
        const row = byId.get(slot.slotId);
        const farm = farmsById.get(slot.farmId);
        if (!row || !farm) continue;
        const dayStart = DateTime.fromISO(slot.date, { zone: farm.timezone }).startOf('day');
        const at = (minutes) => (minutes == null ? null
            : dayStart.plus({ days: minutes < farm.resetMinutes ? 1 : 0, minutes }).toMillis());
        slot.scheduledStartMs = at(row.start_time);
        slot.scheduledEndMs = at(row.end_time);
    }
}

// The firmware each flagged slot's feeder ran at the time: its latest reading up to the slot's end,
// or up to the S frame when the slot has no packets.
async function attachSlotFirmware(flagged) {
    if (flagged.length === 0) return;
    const { rows } = await pool.query(
        `SELECT w.i, fw.fw_version
         FROM unnest($1::text[], $2::timestamptz[]) WITH ORDINALITY AS w(feeder_location_id, at_time, i)
         LEFT JOIN LATERAL (
            SELECT fr.fw_version
            FROM iot.feeder_readings fr
            WHERE fr.feeder_location_id = w.feeder_location_id
              AND fr.epoch_date <= w.at_time
              AND fr.epoch_date >= w.at_time - interval '2 days'
              AND fr.fw_version IS NOT NULL
            ORDER BY fr.epoch_date DESC
            LIMIT 1
         ) fw ON TRUE`,
        [flagged.map(slot => slot.feederLocationId), flagged.map(slot => slot.slotEnd || slot.receivedAt)]
    );
    for (const row of rows) flagged[Number(row.i) - 1].fwVersion = row.fw_version;
}

// Slots not finished yet, for excludeRunning. end_time is minutes into the farm's day, and a value
// before the reset time falls on the next calendar day. feed_end_time can run past end_time, so a slot
// is finished only once both have passed.
async function fetchRunningSlotIds(farm, date, now) {
    const { rows } = await pool.query(
        `SELECT id, end_time, feed_end_time FROM live_feed.daily_routine_feeder_slots
         WHERE date = $1::date AND farm_id = $2`,
        [date, farm.id]
    );
    const dayStart = DateTime.fromISO(date, { zone: farm.timezone }).startOf('day');
    return new Set(rows.filter(row => {
        const scheduledEnd = dayStart.plus({ days: row.end_time < farm.resetMinutes ? 1 : 0, minutes: row.end_time }).toMillis();
        return Math.max(scheduledEnd, Number(row.feed_end_time || 0) * 1000) > now.toMillis();
    }).map(row => row.id));
}

// Issues A, B and C make packets miss a feed dispense the S frame counted, so only slots where
// the S frame is higher can have them. Slots with no packets get no reason, and a controller swap
// resets TDF mid-slot, so those are skipped too.
async function findIssues(slots, threshold) {
    const candidates = slots.filter(slot => {
        const d = slot.sFrameDetail;
        return slot.calculated != null && slot.difference < -threshold && d && Number(d.device_count) === 1
            && d.s_frame_start && d.s_frame_end && d.tdf_start != null && d.tdf_end != null;
    });
    if (candidates.length === 0) return;

    const { rows } = await pool.query(ISSUE_FRAMES_SQL, [
        candidates.map(s => s.slotId),
        candidates.map(s => s.feederLocationId),
        candidates.map(s => s.sFrameDetail.device_id),
        candidates.map(s => s.sFrameDetail.s_frame_start),
        candidates.map(s => s.sFrameDetail.s_frame_end),
        candidates.map(s => s.sFrameDetail.tdf_start),
        candidates.map(s => s.sFrameDetail.tdf_end),
    ]);
    const byKey = new Map(candidates.map(s => [`${s.slotId}|${s.feederLocationId}`, s]));

    for (const row of rows) {
        if (!row.first_at || !row.last_at) continue;
        const slot = byKey.get(`${row.slot_id}|${row.feeder_location_id}`);
        const isDispenseFrame = (frame) => frame === 4 || frame === 5;
        const sameReading = row.first_at.getTime() === row.last_at.getTime() && row.first_frame === row.last_frame;
        const firstSlotOwn = Number(row.first_slot) === slot.slotId;
        const lastSlotOwn = Number(row.last_slot) === slot.slotId;
        const issues = [];
        let missedKg = 0;

        if (isDispenseFrame(row.last_frame) && Number(row.last_slot) === -1) {
            issues.push('A');
            missedKg += row.tdf_end - row.before_last_tdf;
        } else if (!isDispenseFrame(row.last_frame) && !(sameReading && lastSlotOwn)) {
            issues.push('B');
            missedKg += row.tdf_end - row.before_last_tdf;
        }
        if (!isDispenseFrame(row.first_frame) && (!sameReading || firstSlotOwn)) {
            issues.push('C');
            missedKg += row.first_tdf - row.tdf_start;
        }
        slot.issues = issues;
        slot.missedKg = missedKg;
    }
}

async function fetchStatusUpdateTimes(from, to) {
    const result = await getDataFromELK('iot-device-logs', JSON.stringify({
        size: ELK_PAGE_SIZE,
        track_total_hits: true,
        _source: ['locationId', 'action', '@timestamp'],
        sort: [{ '@timestamp': 'asc' }],
        query: {
            bool: {
                filter: [
                    { match_phrase: { action: FEEDER_LOG_ACTION_TYPE.FEEDER_STATUS_UPDATE } },
                    { range: { '@timestamp': { gte: from.toISOString(), lte: to.toISOString() } } },
                ],
            },
        },
    }));
    // A failed or cut-off search would leave Issue D out without any sign in the report.
    if (!result?.hits) throw new Error('Could not read feeder status updates from iot-device-logs');
    if (result.hits.total.value > ELK_PAGE_SIZE) {
        throw new Error(`${result.hits.total.value} feeder status updates in range, more than the ${ELK_PAGE_SIZE} one search returns`);
    }

    const timesByLocation = new Map();
    for (const { _source: log } of result.hits.hits) {
        if (log.action !== FEEDER_LOG_ACTION_TYPE.FEEDER_STATUS_UPDATE) continue;
        if (!timesByLocation.has(log.locationId)) timesByLocation.set(log.locationId, []);
        timesByLocation.get(log.locationId).push(Date.parse(log['@timestamp']));
    }
    return timesByLocation;
}

// Issue D: the S frame arrived well before the slot's last packet, and the feeder's status was
// changed during the slot.
async function findStatusUpdateIssues(flagged) {
    const earlySlots = flagged.filter(slot => slot.slotEnd && slot.receivedAt
        && slot.slotEnd.getTime() - slot.receivedAt.getTime() > EARLY_S_FRAME_MS);
    if (earlySlots.length === 0) return;

    const from = new Date(Math.min(...earlySlots.map(slot => slot.slotStart.getTime())));
    const to = new Date(Math.max(...earlySlots.map(slot => slot.slotEnd.getTime())));
    const timesByLocation = await fetchStatusUpdateTimes(from, to);

    for (const slot of earlySlots) {
        const updated = (timesByLocation.get(slot.feederLocationId) || [])
            .some(time => time >= slot.slotStart.getTime() && time <= slot.slotEnd.getTime());
        if (updated) slot.issues.push('D');
    }
}

// One farm, one date. Returns every slot with data on either side; a side with no rows stays null.
async function compareFarmDay(farm, date, threshold, allowedLocations, runningSlotIds) {
    const { start, end } = feedDayWindow(date, farm);
    const [calculated, sFrames] = await Promise.all([
        pool.query(CALCULATED_FEED_SQL, [date, farm.id, null]),
        pool.query(S_FRAME_FEED_SQL, [date, farm.id, start, end]),
    ]);

    const slots = new Map();
    const slotFor = (row) => {
        const key = `${row.slot_id}|${row.feeder_location_id}`;
        if (!slots.has(key)) {
            slots.set(key, {
                farmId: farm.id,
                date,
                slotId: row.slot_id,
                pondId: row.pond_id,
                pondName: row.pond_name || row.pond_id,
                feederLocationId: row.feeder_location_id,
                calculated: null,
                sFrame: null,
                slotStart: null,
                slotEnd: null,
                receivedAt: null,
            });
        }
        return slots.get(key);
    };
    for (const row of calculated.rows) {
        Object.assign(slotFor(row), { calculated: round2(row.feed), slotStart: row.slot_start, slotEnd: row.slot_end });
    }
    for (const row of sFrames.rows) {
        Object.assign(slotFor(row), { sFrame: round2(row.feed), receivedAt: row.received_at, sFrameDetail: row });
    }

    const inScope = [...slots.values()].filter(slot => !allowedLocations || allowedLocations.has(slot.feederLocationId));
    const finished = inScope.filter(slot => !runningSlotIds?.has(slot.slotId));
    const compared = finished.map(slot => ({
        ...slot,
        // Difference is on the rounded values, so what the page shows always adds up.
        difference: round2((slot.calculated ?? 0) - (slot.sFrame ?? 0)),
        issues: [],
    }));
    await findIssues(compared, threshold);
    return { slots: compared, runningWithData: inScope.length - finished.length };
}

// Pond, then date, then feeder, then slot: the order the merged groups depend on.
function sortForDisplay(rows, feederName) {
    return [...rows].sort((a, b) =>
        naturalCompare(a.pondName, b.pondName)
        || a.date.localeCompare(b.date)
        || naturalCompare(feederName(a), feederName(b))
        || a.slotId - b.slotId);
}

// The HTML page's tabs. Missing S frames and Issue D come first because packets can't explain
// them; Issues A, B and C are known packet gaps. A slot with Issue D and another issue stays on
// the first tab.
const TABS = [
    { key: 'main', label: 'S frame missing & Issue D' },
    { key: 'other', label: 'Other differences' },
    { key: 'abc', label: 'Issue A, B, C' },
];

function slotTab(slot) {
    if (slot.sFrame == null || slot.issues.includes('D')) return 'main';
    if (slot.issues.length) return 'abc';
    return 'other';
}

// Compares every farm for each date, then labels, names and dates the slots that differ by
// more than threshold kg. Throws rather than returning partial data. onProgress(percent, step, until)
// runs as each step starts; until is the percent the step ends at. Up to 5% is setup, 5-90% is
// spread across farm-days by their slot rows, and the rest is Issue D, names and firmware.
async function runSlotDispensedComparison({ dates, threshold, fwMin, excludeRunning, onProgress = () => {} }) {
    onProgress(1, 'Finding farms', 5);
    const slotCounts = await fetchFarmSlotCounts(dates);
    const farmIds = [...new Set([...slotCounts.keys()].map(key => key.split('|')[0]))];
    const farms = farmIds.length ? await fetchFarmInfo(farmIds) : [];

    let allowedLocations = null;
    if (fwMin !== null) {
        onProgress(3, 'Reading feeder firmware', 5);
        const firmware = await fetchLatestFirmware(dates);
        allowedLocations = new Set(firmware.filter(f => f.fwVersion >= fwMin).map(f => f.feederLocationId));
    }

    const weight = (farm, date) => Math.max(1, slotCounts.get(`${farm.id}|${date}`) || 0);
    const totalWeight = dates.reduce((sum, date) => sum + farms.reduce((s2, farm) => s2 + weight(farm, date), 0), 0) || 1;
    let doneWeight = 0;

    const now = DateTime.now();
    const allSlots = [];
    const farmDays = [];
    for (const date of dates) {
        for (const farm of farms) {
            const toPercent = (w) => 5 + Math.round(w / totalWeight * 85);
            onProgress(toPercent(doneWeight), `Comparing ${farm.name}${dates.length > 1 ? ` (${date})` : ''}`, toPercent(doneWeight + weight(farm, date)));
            const runningSlotIds = excludeRunning ? await fetchRunningSlotIds(farm, date, now) : null;
            const { slots, runningWithData } = await compareFarmDay(farm, date, threshold, allowedLocations, runningSlotIds);
            allSlots.push(...slots);
            const flaggedCount = slots.filter(s => Math.abs(s.difference) > threshold).length;
            farmDays.push({ farm: farm.name, date, slots: slots.length, flagged: flaggedCount, runningWithData: excludeRunning ? runningWithData : null });
            doneWeight += weight(farm, date);
        }
    }

    const flagged = allSlots.filter(s => Math.abs(s.difference) > threshold);
    onProgress(90, 'Checking feeder status logs (Issue D)', 94);
    await findStatusUpdateIssues(flagged);
    onProgress(94, 'Looking up pond and feeder names', 97);
    // Neo4j holds the current pond name; the slot table's copy is the fallback for a deleted pond.
    const pondNames = await fetchPondNames([...new Set(flagged.map(s => s.pondId))]);
    for (const slot of flagged) slot.pondName = pondNames.get(slot.pondId) || slot.pondName;
    const feederNames = await fetchFeederNames([...new Set(flagged.map(s => s.feederLocationId))]);
    onProgress(97, 'Reading firmware versions', 100);
    await attachSlotFirmware(flagged);
    await attachScheduledTimes(flagged, new Map(farms.map(farm => [farm.id, farm])));
    onProgress(100, 'Done', 100);

    const firmwareLabel = fwMin === null ? '' : `  |  Feeders on firmware ${fwMin} or higher (latest reading)`;
    const runningLabel = excludeRunning && farms.length
        ? `  |  Slots still running at ${now.setZone(farms[0].timezone).toFormat('dd-LLL HH:mm')} ${farms[0].timezone} left out`
        : '';
    const label = `${DateTime.fromISO(dates[0]).toFormat('dd LLL yyyy')} to ${DateTime.fromISO(dates[dates.length - 1]).toFormat('dd LLL yyyy')}${firmwareLabel}${runningLabel}`;
    return { farms, dates, allSlots, flagged, feederNames, farmDays, label, threshold, generatedAt: now };
}

// The API's JSON response, shaped for static/slot-dispensed-vs-sframe.html.
function buildResponse({ farms, dates, allSlots, flagged, feederNames, farmDays, label, threshold, generatedAt }) {
    const feederName = (slot) => feederNames.get(slot.feederLocationId) || slot.feederLocationId;
    const localTime = (value, farm) => (value
        ? DateTime.fromJSDate(value, { zone: farm.timezone }).toFormat('dd-LLL HH:mm:ss')
        : '-');
    const slotsWithData = new Map();
    for (const slot of allSlots) {
        const key = `${slot.farmId}|${slot.date}`;
        slotsWithData.set(key, (slotsWithData.get(key) || 0) + 1);
    }

    return {
        rangeLabel: label,
        threshold,
        generatedAt: generatedAt.toUTC().toISO(),
        tabs: TABS,
        farmDays,
        timezones: [...new Set(farms.map(farm => farm.timezone))],
        farms: farms.map(farm => farm.name),
        dates: dates.map(date => ({
            iso: date,
            short: DateTime.fromISO(date).toFormat('dd LLL'),
            label: DateTime.fromISO(date).toFormat('dd-LLL-yyyy'),
        })),
        slotsWithData: farms.flatMap(farm => dates.map(date => ({
            farm: farm.name,
            date,
            count: slotsWithData.get(`${farm.id}|${date}`) || 0,
        }))),
        rows: farms.flatMap(farm => sortForDisplay(flagged.filter(s => s.farmId === farm.id), feederName).map(slot => ({
            farm: farm.name,
            pond: slot.pondName,
            date: slot.date,
            dateLabel: DateTime.fromISO(slot.date).toFormat('dd-LLL-yyyy'),
            feeder: feederName(slot),
            feederId: slot.feederLocationId,
            fw: slot.fwVersion ?? null,
            slot: slot.slotId,
            start: localTime(slot.slotStart, farm),
            startMs: slot.slotStart?.getTime() ?? null,
            end: localTime(slot.slotEnd, farm),
            endMs: slot.slotEnd?.getTime() ?? null,
            scheduledStartMs: slot.scheduledStartMs ?? null,
            scheduledEndMs: slot.scheduledEndMs ?? null,
            tz: farm.timezone,
            calc: slot.calculated,
            sFrame: slot.sFrame,
            arrival: localTime(slot.receivedAt, farm),
            arrivalMs: slot.receivedAt?.getTime() ?? null,
            diff: slot.difference,
            issues: slot.issues,
            tab: slotTab(slot),
        }))),
    };
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
// Slots whose calculated and S frame feed differ by more than this are flagged. Fixed by design.
const THRESHOLD_KG = 1;
const yesterdayUtc = () => DateTime.utc().minus({ days: 1 }).toISODate();

function parseQuery(query) {
    const date = query.date || yesterdayUtc();
    if (!ISO_DATE.test(date) || !DateTime.fromISO(date).isValid) throw new Error('date must be YYYY-MM-DD');
    const fwMin = query.fwMin === undefined || query.fwMin === '' ? null : Number(query.fwMin);
    if (fwMin !== null && !Number.isFinite(fwMin)) throw new Error('fwMin must be a number');
    const excludeRunning = query.excludeRunning !== 'false';
    return { date, fwMin, excludeRunning };
}

// Every request runs the comparison afresh; nothing is cached.
async function getReport({ date, fwMin, excludeRunning }, onProgress) {
    const startedAt = Date.now();
    const result = await runSlotDispensedComparison({ dates: [date], threshold: THRESHOLD_KG, fwMin, excludeRunning, onProgress });
    logger.info(`slot-dispensed-vs-sframe ${date}: ${result.flagged.length} of ${result.allSlots.length} slots flagged (${Date.now() - startedAt}ms)`);
    return buildResponse(result);
}

slotDispensedVsSFrameRouter.get('/slot-dispensed-vs-sframe', async (req, res) => {
    let params;
    try {
        params = parseQuery(req.query);
    } catch (error) {
        return res.status(400).json({ error: error.message });
    }
    if (req.query.stream === '1' || req.query.stream === 'true') {
        res.set({ 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
        res.flushHeaders();
        const send = (line) => res.write(`${JSON.stringify(line)}\n`);
        let last = '';
        try {
            const report = await getReport(params, (percent, step, until) => {
                if (`${percent}|${step}` === last) return;
                last = `${percent}|${step}`;
                send({ type: 'progress', percent, step, until });
            });
            send({ type: 'result', data: report });
        } catch (error) {
            logger.error(`slot-dispensed-vs-sframe ${params.date} failed: ${error.stack || error.message}`);
            send({ type: 'error', error: error.message });
        }
        return res.end();
    }
    try {
        const report = await getReport(params);
        res.set('Cache-Control', 'no-store').json(report);
    } catch (error) {
        logger.error(`slot-dispensed-vs-sframe ${params.date} failed: ${error.stack || error.message}`);
        res.status(500).json({ error: error.message });
    }
});

// ---- Server-built S frame ----
//
//   GET  /api/stats/slot-dispensed-vs-sframe/s-frame?slotId=N&feederLocationId=X
//        -> { payload, existing, canInsert, reason }: the S frame row the server would insert for
//           this slot, the S frames already stored for it in its feed day, and whether to insert.
//   POST /api/stats/slot-dispensed-vs-sframe/s-frame   body { slotId, feederLocationId, overrides? }
//        -> builds the same payload again, applies overrides (only EDITABLE_FIELDS, type-checked;
//           epoch_date follows epoch) and inserts it into iot.feeder_slot_dispense_readings
//           with updated_by = 'server' (interfaces/db/feeder-special-frames.js), only when the
//           slot has packets and no S frame yet.
//
// The payload mirrors a device S frame: slot_dispensed_feed is the slot's calculated feed (the
// report's packet-based value), tdf_start_feed is today's total before the first feed dispense
// (first packet's total minus its own dispense, as the calculated feed does), tdf_end_feed and
// slot_end_time come from the last packet, and epoch is the slot's end. Device, pond, zone,
// schedule and firmware fields come from the slot's last packet.

const SLOT_PACKETS_SQL = `
    SELECT fr.epoch, fr.epoch_date, fr.device_id, fr.rssi, fr.device_type, fr.fdc_fw_version, fr.tz,
           fr.feeder_location_id, fr.pond_id, fr.farm_id, fr.zone_id, fr.schedule_id,
           fr.today_dispensed_feed::float8 AS today_dispensed_feed,
           fr.today_expected_feed::float8 AS today_expected_feed,
           fr.dispensed_spin_feed::float8 AS dispensed_spin_feed
    FROM live_feed.daily_routine_feeder_slots drfs
    JOIN live_feed.daily_routine_slots drs ON drfs.routine_slot_id = drs.id
    JOIN live_feed.routine_template_daily rtd ON drs.routine_template_daily_id = rtd.id
    JOIN iot.feeder_readings fr
        ON fr.feeder_slot_id = drfs.id
        AND fr.operation_mode = rtd.mode
        AND fr.frame_info IN (4, 5)
        AND fr.pond_id = drfs.pond_id
    WHERE drfs.id = $1::int
      AND fr.feeder_location_id = $2
      AND fr.epoch_date >= rtd.routine_date - interval '2 days'
      AND fr.epoch_date <= rtd.routine_date + interval '2 days'
    ORDER BY fr.epoch_date;
`;

// Payload fields the page may adjust before inserting, with their type. Only the slot's feed is
// adjustable; everything else stays as built from the packets. feed_dispensed follows the feed and
// epoch_date is always recomputed from epoch.
const EDITABLE_FIELDS = {
    slot_dispensed_feed: 'number',
};

// Applies the page's adjustments to the built payload. Throws on an unknown field or a bad value.
function applyOverrides(payload, overrides) {
    if (overrides == null) return payload;
    if (typeof overrides !== 'object' || Array.isArray(overrides)) throw new Error('overrides must be an object');
    const result = { ...payload };
    for (const [key, raw] of Object.entries(overrides)) {
        const type = EDITABLE_FIELDS[key];
        if (!type) throw new Error(`${key} can't be changed`);
        if (type === 'string') {
            const value = String(raw ?? '').trim();
            if (!value && key === 'device_id') throw new Error('device_id is required');
            result[key] = value;
            continue;
        }
        const value = Number(raw);
        if (raw === '' || raw == null || !Number.isFinite(value)) throw new Error(`${key} must be a number`);
        if (type === 'int' && !Number.isInteger(value)) throw new Error(`${key} must be a whole number`);
        result[key] = value;
    }
    if (result.slot_dispensed_feed < 0) throw new Error('slot_dispensed_feed can\'t be negative');
    if (!(result.slot_start_time > 0 && result.slot_end_time > 0 && result.epoch > 0)) {
        throw new Error('slot_start_time, slot_end_time and epoch must be set');
    }
    if (result.slot_end_time < result.slot_start_time) throw new Error('slot_end_time is before slot_start_time');
    result.feed_dispensed = result.slot_dispensed_feed > 0 ? 1 : 0;
    result.epoch_date = new Date(result.epoch * 1000).toISOString();
    return result;
}

function parseSFrameInput(input) {
    const slotId = Number(input.slotId);
    if (!Number.isInteger(slotId) || slotId <= 0) throw new Error('slotId must be a positive whole number');
    const feederLocationId = String(input.feederLocationId || '').trim();
    if (!feederLocationId) throw new Error('feederLocationId is required');
    return { slotId, feederLocationId };
}

// The S frames stored for a slot in its feed day (the report's attribution rule).
const SLOT_S_FRAMES_SQL = `
    SELECT * FROM iot.feeder_slot_dispense_readings r
    WHERE r.slot_id = $1 AND r.feeder_location_id = $2
      AND r.epoch_date >= $3::timestamptz AND r.epoch_date < $4::timestamptz + interval '2 days'
      AND (CASE WHEN r.slot_start_time > 0 THEN to_timestamp(r.slot_start_time) ELSE r.epoch_date END) >= $3::timestamptz
      AND (CASE WHEN r.slot_start_time > 0 THEN to_timestamp(r.slot_start_time) ELSE r.epoch_date END) < $4::timestamptz
    ORDER BY r.epoch_date
`;

async function fetchSlotAndFeedDay(slotId) {
    const { rows } = await pool.query(
        `SELECT id, date::text AS date, farm_id FROM live_feed.daily_routine_feeder_slots WHERE id = $1::int`,
        [slotId]
    );
    const slot = rows[0];
    if (!slot) return null;
    const [farm] = await fetchFarmInfo([slot.farm_id]);
    return { slot, ...feedDayWindow(slot.date, farm) };
}

async function buildServerSFrame({ slotId, feederLocationId }) {
    const found = await fetchSlotAndFeedDay(slotId);
    if (!found) return { payload: null, existing: [], canInsert: false, reason: `Slot ${slotId} not found` };
    const { slot, start, end } = found;

    const [{ rows: existing }, { rows: packets }, { rows: calculated }] = await Promise.all([
        pool.query(SLOT_S_FRAMES_SQL, [String(slotId), feederLocationId, start, end]),
        pool.query(SLOT_PACKETS_SQL, [slotId, feederLocationId]),
        pool.query(CALCULATED_FEED_SQL, [slot.date, slot.farm_id, slotId]),
    ]);

    const sessions = calculated.filter(row => row.feeder_location_id === feederLocationId);
    if (!packets.length || !sessions.length) {
        return { payload: null, existing, canInsert: false, reason: 'The slot has no feed dispense packets to build an S frame from' };
    }
    const feed = sessions.reduce((sum, row) => sum + row.feed, 0);

    const first = packets[0];
    const last = packets[packets.length - 1];
    const firstDispense = first.today_dispensed_feed === 0 ? 0 : round2((first.dispensed_spin_feed || 0) / 1000);
    const payload = {
        device_id: last.device_id,
        rssi: last.rssi,
        device_type: last.device_type || '',
        fdc_fw_version: last.fdc_fw_version,
        epoch: Number(last.epoch),
        epoch_date: last.epoch_date.toISOString(),
        tz: last.tz || '',
        feeder_location_id: feederLocationId,
        pond_id: last.pond_id,
        farm_id: last.farm_id || slot.farm_id,
        zone_id: last.zone_id,
        frame_type: 'S',
        frame_rsn: 1,
        slot_id: String(slotId),
        slot_dispensed_feed: round2(feed),
        feed_dispensed: feed > 0 ? 1 : 0,
        slot_start_time: Number(first.epoch),
        slot_end_time: Number(last.epoch),
        schedule_id: last.schedule_id ?? -1,
        tdf_start_feed: round2(first.today_dispensed_feed - firstDispense),
        tdf_end_feed: last.today_dispensed_feed,
        is_reboot: -1,
        today_dispensed_feed: last.today_dispensed_feed,
        today_expected_feed: last.today_expected_feed,
        is_history: 0,
        updated_by: 'server',
    };
    if (existing.length) {
        return { payload, existing, canInsert: false, editable: Object.keys(EDITABLE_FIELDS), reason: `This slot already has ${existing.length} S frame${existing.length > 1 ? 's' : ''} in its feed day` };
    }
    return { payload, existing, canInsert: true, reason: null, editable: Object.keys(EDITABLE_FIELDS) };
}

slotDispensedVsSFrameRouter.get('/slot-dispensed-vs-sframe/s-frame', async (req, res) => {
    let input;
    try {
        input = parseSFrameInput(req.query);
    } catch (error) {
        return res.status(400).json({ error: error.message });
    }
    try {
        res.set('Cache-Control', 'no-store').json(await buildServerSFrame(input));
    } catch (error) {
        logger.error(`slot-dispensed-vs-sframe s-frame preview ${input.slotId} failed: ${error.stack || error.message}`);
        res.status(500).json({ error: error.message });
    }
});

slotDispensedVsSFrameRouter.post('/slot-dispensed-vs-sframe/s-frame', async (req, res) => {
    let input;
    try {
        input = parseSFrameInput(req.body || {});
    } catch (error) {
        return res.status(400).json({ error: error.message });
    }
    try {
        const built = await buildServerSFrame(input);
        if (!built.canInsert) return res.status(409).json({ error: built.reason, existing: built.existing });
        let payload;
        try {
            payload = applyOverrides(built.payload, req.body.overrides);
        } catch (error) {
            return res.status(400).json({ error: error.message });
        }
        const { updated_by: _updatedBy, ...row } = payload;
        const inserted = await insertServerSlotDispenseReadingToDB(row);
        const changed = Object.keys(req.body.overrides || {}).filter(key => req.body.overrides[key] !== built.payload[key]);
        logger.info(`slot-dispensed-vs-sframe: server S frame inserted for slot ${input.slotId} (${input.feederLocationId}), id ${inserted?.id}${changed.length ? `, adjusted: ${changed.join(', ')}` : ''}`);
        res.status(201).json({ inserted, payload });
    } catch (error) {
        logger.error(`slot-dispensed-vs-sframe s-frame insert ${input.slotId} failed: ${error.stack || error.message}`);
        res.status(500).json({ error: error.message });
    }
});

// ---- Update a stored S frame's feed ----
//
//   POST /api/stats/slot-dispensed-vs-sframe/s-frame-feed
//        body { slotId, feederLocationId, frameId, slotDispensedFeed }
//        -> sets slot_dispensed_feed on that stored S frame (updated_by = 'server') and the same
//           dispensed_feed / total_feed on its iot.feeder_readings_timewise_agg_sync row, in one
//           transaction. frameId must be one of the slot's S frames in its feed day.
//        <- { frame, aggRows, previousFeed }

slotDispensedVsSFrameRouter.post('/slot-dispensed-vs-sframe/s-frame-feed', async (req, res) => {
    const body = req.body || {};
    let input;
    try {
        input = parseSFrameInput(body);
    } catch (error) {
        return res.status(400).json({ error: error.message });
    }
    const frameId = String(body.frameId ?? '').trim();
    const slotDispensedFeed = Number(body.slotDispensedFeed);
    if (!/^\d+$/.test(frameId)) return res.status(400).json({ error: 'frameId must be the S frame row id' });
    if (body.slotDispensedFeed === '' || body.slotDispensedFeed == null || !Number.isFinite(slotDispensedFeed)) {
        return res.status(400).json({ error: 'slotDispensedFeed must be a number' });
    }
    if (slotDispensedFeed < 0) return res.status(400).json({ error: "slotDispensedFeed can't be negative" });
    try {
        const found = await fetchSlotAndFeedDay(input.slotId);
        if (!found) return res.status(404).json({ error: `Slot ${input.slotId} not found` });
        const { rows: frames } = await pool.query(SLOT_S_FRAMES_SQL, [String(input.slotId), input.feederLocationId, found.start, found.end]);
        const frame = frames.find(f => String(f.id) === frameId);
        if (!frame) return res.status(404).json({ error: `S frame ${frameId} is not one of slot ${input.slotId}'s S frames for this feeder location` });

        const result = await updateSlotDispensedFeedToDB({
            frameId, slotId: input.slotId, feederLocationId: input.feederLocationId, slotDispensedFeed,
        });
        if (!result.frame) return res.status(409).json({ error: 'The S frame changed while updating; reload and try again' });
        logger.info(`slot-dispensed-vs-sframe: S frame ${frameId} (slot ${input.slotId}, ${input.feederLocationId}) slot_dispensed_feed ${frame.slot_dispensed_feed} -> ${slotDispensedFeed}, ${result.aggRows.length} timewise agg row(s) updated`);
        res.json({ ...result, previousFeed: frame.slot_dispensed_feed });
    } catch (error) {
        logger.error(`slot-dispensed-vs-sframe s-frame-feed ${input.slotId} failed: ${error.stack || error.message}`);
        res.status(500).json({ error: error.message });
    }
});
