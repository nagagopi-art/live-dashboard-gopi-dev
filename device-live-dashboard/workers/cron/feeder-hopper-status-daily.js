// Feeder Hopper Status — single-date, every feeder on THIS server (any farm
// status -- not filtered to ACTIVE).
//
// Unlike feeder-issues-summary-whatsapp.js, this never fans out to
// REMOTE_STATS_SERVERS and sends nothing anywhere — it only reads this
// server's own Postgres/Neo4j and writes this server's own
// iot.feeder_hopper_status_daily (see migrations/feeder_hopper_status_daily.sql).
// So unlike that job (registered once, gated to a single SERVER_NAME, which
// fans in every peer's data for one combined report), this is registered
// ungated in workers/cron.js — every server runs its own copy, at the same
// cron time, against its own local farms.
//
// "Last slot" is the SCHEDULED last slot of the day, not just whichever
// telemetry row happened to arrive latest: resolved from
// live_feed.feeder_running_mode (which engine -- schedule/hydrophone/manual/
// checktray -- drove each feeder that date) joined through to
// live_feed.daily_routine_feeder_slots (that mode's resolved per-feeder slot
// instances for the date), same FK chain
// feeder_running_mode.routine_template_daily_id -> daily_routine_slots
// -> daily_routine_feeder_slots used by
// getHydrophoneSchedulesForDayAndFeederFromLiveFeedDB
// (interfaces/db/live_feed/routine-template-daily.js). Slots are ranked by
// start_time normalized against the farm's resetTime (same normalization as
// utils.js's getSlotDuration) so a late-night slot that wraps past midnight
// still sorts as "last" rather than "first".
//
// Neither live_feed table carries feed_dispensed -- that only ever comes
// from the device's own reported telemetry. Rather than trusting the
// specific "S" special-frame tied to that scheduled slot (which may never
// arrive, e.g. if the feeder skipped or failed the slot), the hopper's
// actual end-of-day state is read off the FIRST iot.feeder_readings row that
// arrives after the scheduled last slot's end_time -- i.e. whatever the
// feeder reports once it's done feeding for the day. end_time (minutes-of-
// day) is converted to an absolute instant the same way as normalized_start:
// as `normalized_end` minutes past the farm's [date @ resetTime local]
// instant (see farmDayWindowStart). No upper bound on the search -- whatever
// the feeder next reports, however long that takes, is what's recorded.
//
// epoch/epoch_date are that winning reading's own epoch, kept for
// traceability back to the originating packet. A feeder with a scheduled
// slot but no reading reported after it yet still gets a row (feed_dispensed/
// epoch null), so "no packet reported" and "hopper empty" stay
// distinguishable downstream.

import { fromZonedTime } from 'date-fns-tz';
import { pool } from '../../interfaces/db/db_context.js';
import { driver } from '../../interfaces/db/neo4j_context.js';
import { getFeederDetailsByLocationsIdsFromDB } from '../../interfaces/db/device.js';
import { upsertFeederHopperStatusDaily } from '../../interfaces/db/feeder-hopper-status.js';
import { logger } from '../../interfaces/logger.js';

// `dateStr` is a plain calendar-date label (not tied to any timezone) --
// step it by `n` calendar days without going through local/UTC wall-clock
// parsing quirks.
const shiftDateStr = (dateStr, n) => {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

export const yesterdayUtc = () => shiftDateStr(new Date().toISOString().slice(0, 10), -1);

// Every farm (any status) with its timezone + resetTime (minutes-of-day) --
// unlike the activeFarms query in api/feeder-issues-source.js, this is not
// filtered to status 'ACTIVE'.
const getAllFarms = async () => {
    const session = driver.session();
    try {
        const result = await session.run(`
            MATCH (f:Farm)
            RETURN f.id AS farmId, f.name AS farmName,
                   coalesce(f.timezone, 'UTC') AS timezone,
                   coalesce(f.resetTime, 0) AS resetTime
        `);
        return result.records.map(r => ({
            farmId: r.get('farmId'),
            farmName: r.get('farmName'),
            timezone: r.get('timezone'),
            resetTime: r.get('resetTime')?.toNumber ? r.get('resetTime').toNumber() : (r.get('resetTime') || 0),
        }));
    } finally {
        await session.close();
    }
};

// The instant `dateStr @ resetTime local` for this farm -- same day-boundary
// start used by farmDayWindow in api/feeder-issues-source.js. `normalized_end`
// minutes past this instant is a slot's actual end instant.
const farmDayWindowStart = (dateStr, timezone, resetTimeMinutes) => {
    const hh = String(Math.floor(resetTimeMinutes / 60)).padStart(2, '0');
    const mm = String(resetTimeMinutes % 60).padStart(2, '0');
    return fromZonedTime(`${dateStr}T${hh}:${mm}:00`, timezone);
};

// For every feeder with a live_feed.feeder_running_mode row on `dateStr`,
// resolves that day's scheduled LAST live_feed.daily_routine_feeder_slots
// instance (ranked by resetTime-normalized start_time), returning its
// resetTime-normalized end_time (minutes past that farm's day-window start).
const getLastScheduledSlotEndPerFeeder = async (farms, dateStr) => {
    if (farms.length === 0) return [];
    const farmIds = farms.map(f => f.farmId);
    const resetTimes = farms.map(f => f.resetTime);

    const { rows } = await pool.query(`
        WITH farm_reset AS (
            SELECT * FROM UNNEST($2::text[], $3::int[]) AS r(farm_id, reset_time)
        ),
        slots AS (
            SELECT
                drfs.feeder_location_id,
                drfs.farm_id,
                drfs.pond_id,
                ((drfs.end_time   - fr.reset_time + 1440) % 1440) AS normalized_end,
                ROW_NUMBER() OVER (
                    PARTITION BY drfs.feeder_location_id
                    ORDER BY ((drfs.start_time - fr.reset_time + 1440) % 1440) DESC
                ) AS rn
            FROM live_feed.feeder_running_mode frm
            INNER JOIN live_feed.routine_template_daily rtd
                ON rtd.id = frm.routine_template_daily_id
               AND rtd.is_active = true
            INNER JOIN live_feed.daily_routine_slots drs
                ON drs.routine_template_daily_id = frm.routine_template_daily_id
            INNER JOIN live_feed.daily_routine_feeder_slots drfs
                ON drfs.routine_slot_id = drs.id
               AND drfs.feeder_location_id = frm.feeder_location_id
               AND drfs.is_active = true
            INNER JOIN farm_reset fr ON fr.farm_id = frm.farm_id
            WHERE frm.date = $1::date
              AND frm.farm_id = ANY($2::text[])
        )
        SELECT
            feeder_location_id AS "feederLocationId",
            pond_id             AS "pondId",
            farm_id             AS "farmId",
            normalized_end       AS "normalizedEnd"
        FROM slots
        WHERE rn = 1
    `, [dateStr, farmIds, resetTimes]);
    return rows;
};

// For each (feeder_location_id, after_ts) pair, the FIRST iot.feeder_readings
// row with epoch_date > after_ts -- the feeder's own report of its state once
// the scheduled last slot has finished, whenever that packet arrives. A plain
// ROW_NUMBER() OVER (PARTITION BY feeder_location_id ...) here would force
// Postgres to pull and sort EVERY reading matching each feeder's predicate
// before picking rank 1; a LATERAL + ORDER BY ... LIMIT 1 subquery instead
// runs one independently-stoppable lookup per feeder.
const getFirstReadingAfter = async (feederAfters) => {
    if (feederAfters.length === 0) return [];
    const feederLocationIds = feederAfters.map(f => f.feederLocationId);
    const afterTimestamps = feederAfters.map(f => f.afterTs);

    const { rows } = await pool.query(`
        WITH feeder_after AS (
            SELECT * FROM UNNEST($1::text[], $2::timestamptz[]) AS w(feeder_location_id, after_ts)
        )
        SELECT
            fw.feeder_location_id AS "feederLocationId",
            fr.epoch,
            fr.epoch_date          AS "epochDate",
            fr.feed_dispensed      AS "feedDispensed"
        FROM feeder_after fw
        CROSS JOIN LATERAL (
            SELECT r.epoch, r.epoch_date, r.feed_dispensed
            FROM iot.feeder_readings r
            WHERE r.feeder_location_id = fw.feeder_location_id
              AND r.epoch_date > fw.after_ts
            ORDER BY r.epoch_date ASC
            LIMIT 1
        ) fr
    `, [feederLocationIds, afterTimestamps]);
    return rows;
};

// Computes and persists hopper status for every feeder (any farm status)
// with a scheduled slot on one date. Returns the number of rows saved.
// `farmId` optionally scopes to one farm (used by the manual CLI at
// scripts/feeder-hopper-status-daily.js); the cron registration below always
// calls it unscoped, for every farm this server knows about.
export const computeFeederHopperStatusDaily = async (dateStr, { farmId } = {}) => {
    let farms = await getAllFarms();
    if (farmId) farms = farms.filter(f => f.farmId === farmId);
    if (farms.length === 0) {
        logger.warn(`feeder-hopper-status-daily: no farms to process for ${dateStr}`);
        return 0;
    }
    const farmById = new Map(farms.map(f => [f.farmId, f]));

    const lastSlots = await getLastScheduledSlotEndPerFeeder(farms, dateStr);
    if (lastSlots.length === 0) {
        logger.info(`feeder-hopper-status-daily: no slot data for ${dateStr}`);
        return 0;
    }

    const feederAfters = lastSlots.map(slot => {
        const farm = farmById.get(slot.farmId);
        const windowStart = farmDayWindowStart(dateStr, farm.timezone, farm.resetTime);
        const afterTs = new Date(windowStart.getTime() + slot.normalizedEnd * 60_000);
        return { feederLocationId: slot.feederLocationId, afterTs };
    });
    const firstReadings = await getFirstReadingAfter(feederAfters);
    const readingByLocationId = new Map(firstReadings.map(r => [r.feederLocationId, r]));

    const locationIds = [...new Set(lastSlots.map(s => s.feederLocationId))];
    const details = await getFeederDetailsByLocationsIdsFromDB(locationIds);
    const deviceIdByLocationId = new Map(details.map(d => [d.locationId, d.deviceId]));

    const rows = lastSlots.map(slot => {
        const reading = readingByLocationId.get(slot.feederLocationId);
        const feedDispensed = reading?.feedDispensed === null || reading?.feedDispensed === undefined
            ? null
            : Number(reading.feedDispensed);
        return {
            reportDate: dateStr,
            farmId: slot.farmId,
            feederLocationId: slot.feederLocationId,
            pondId: slot.pondId ?? null,
            deviceId: deviceIdByLocationId.get(slot.feederLocationId) ?? null,
            epoch: reading?.epoch ?? null,
            epochDate: reading?.epochDate ?? null,
            feedDispensed,
            isHopperEmpty: feedDispensed === null ? null : feedDispensed === 0,
        };
    });

    const saved = await upsertFeederHopperStatusDaily(rows);
    logger.info(`feeder-hopper-status-daily: saved ${saved} feeder rows for ${dateStr}`);
    return saved;
};

// Cron entry point -- computes hopper status for every farm on this server,
// for `dateStr` (defaults to yesterday when called with no argument;
// workers/cron.js passes it explicitly, same convention as
// generateFeederIssuesSummaryImage(dateString)). Never throws: a failure
// here must never take down the scheduler.
export const runFeederHopperStatusDailyJob = async (dateStr = yesterdayUtc()) => {
    try {
        const saved = await computeFeederHopperStatusDaily(dateStr);
        logger.info(`feeder-hopper-status-daily: cron run saved ${saved} rows for ${dateStr}`);
    } catch (error) {
        logger.error(`feeder-hopper-status-daily: cron run failed for ${dateStr}: ${error.message}`);
    }
};
