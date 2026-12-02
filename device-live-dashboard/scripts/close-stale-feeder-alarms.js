#!/usr/bin/env node

/**
 * One-off reconciliation: closes open iom.monitoring_alarms rows (sensor_type='feeder')
 * whose underlying fault actually cleared but never got closed -- i.e. a later 'F'
 * (fault-report) frame at the same feeder_location_id carries a fault_codes entry
 * {fc, fs:0} that maps (via getIomAlarmCode, the same mapping workers/feeder.js uses
 * live) to the alarm's category/sub_category, with the frame's epoch strictly after
 * the alarm's occur epoch. F frames are read from Elasticsearch (index iot-feeder),
 * not Postgres -- that's where raw feeder packets live.
 *
 * Only CLOSES existing open alarms -- it never inserts new ones. Mirrors the exact
 * resolve rules in workers/feeder.js's createIomMonitoringAlarmsToDB (including the
 * FDS/fs:0 catch-all that closes both AUGER_STALLED and SPINNER_STOPPED, since a clearing
 * FDS frame can't tell which sub-fault was active) and reuses resolveIomMonitoringAlarmsToDB
 * -- the same DB call the live NATS pipeline uses to close alarms -- so a closed alarm here
 * is indistinguishable from one the live pipeline closed.
 *
 * Defaults to a dry run that only prints what it would do. Pass --apply to actually close.
 *
 * Usage:
 *   node scripts/close-stale-feeder-alarms.js            # dry run
 *   node scripts/close-stale-feeder-alarms.js --apply    # actually closes them
 */

import 'dotenv/config';
import { formatInTimeZone } from 'date-fns-tz';
import { pool } from '../interfaces/db/db_context.js';
import { logger } from '../interfaces/logger.js';
import { getDataFromELK } from '../interfaces/elk.js';
import { getIomAlarmCode } from '../utils/iom-alarms/feeder.js';
import { resolveIomMonitoringAlarmsToDB } from '../interfaces/db/alarms/monitoring_alarms.js';
import { getFeederDetailsByLocationsIdsFromDB } from '../interfaces/db/device.js';

const APPLY = process.argv.includes('--apply');
const FEEDER_ELK_INDEX = 'iot-feeder';
const ELK_PAGE_SIZE = 1000;

// Mirrors CATCH_ALL_SUBCATEGORY_CATEGORIES in interfaces/db/alarms/monitoring_alarms.js:
// an FDS clearing frame (fs:0) can't tell which of these two sub-faults was active, so it
// closes both categories at the location regardless of sub_category.
const CATCH_ALL_CATEGORIES = ['Auger Stalled', 'Spinner Stopped'];

const fetchOpenFeederAlarms = async () => {
    const { rows } = await pool.query(`
        SELECT id, sensor_location_id AS "sensorLocationId", category, sub_category AS "subCategory",
               alarm_occurred_at AS "alarmOccurredAt",
               COALESCE(epoch, EXTRACT(EPOCH FROM alarm_occurred_at))::BIGINT AS "occurEpoch"
        FROM iom.monitoring_alarms
        WHERE sensor_type = 'feeder' AND is_alarm_resolved = false
        ORDER BY sensor_location_id, alarm_occurred_at
    `);
    return rows;
};

// Raw feeder packets only live in Elasticsearch (index iot-feeder, camelCase _source
// fields -- see interfaces/elk.js), not Postgres, so F frames are read from there. Pages
// via search_after on epoch (ascending) since a long-stale alarm's window can span more
// than one page of F frames.
const fetchClearingFrames = async (locationId, afterEpoch) => {
    const frames = [];
    let searchAfter = null;
    while (true) {
        const body = {
            size: ELK_PAGE_SIZE,
            query: {
                bool: {
                    filter: [
                        { term: { feederLocationId: locationId } },
                        { term: { frameType: 'F' } },
                        { range: { epoch: { gt: afterEpoch } } },
                    ],
                },
            },
            sort: [{ epoch: 'asc' }],
            _source: ['epoch', '@timestamp', 'faultCodes', 'fdcFault', 'isReboot'],
            ...(searchAfter ? { search_after: searchAfter } : {}),
        };
        const result = await getDataFromELK(FEEDER_ELK_INDEX, JSON.stringify(body));
        const hits = result?.hits?.hits || [];
        if (hits.length === 0) break;

        for (const hit of hits) {
            const src = hit._source || {};
            frames.push({
                epoch: Number(src.epoch),
                epochDate: src['@timestamp'],
                faultCodes: Array.isArray(src.faultCodes) ? src.faultCodes : [],
                fdcFault: src.fdcFault,
                isReboot: src.isReboot,
            });
        }
        if (hits.length < ELK_PAGE_SIZE) break;
        searchAfter = hits[hits.length - 1].sort;
    }
    return frames.filter(f => f.faultCodes.length > 0);
};

// Returns the earliest frame (already restricted to epoch > alarm.occurEpoch by the
// caller's query) whose fault_codes carries a clearing (fs:0) entry matching this alarm's
// category -- ignoring sub_category for the FDS catch-all categories, exact sub_category
// match otherwise -- or null if none clears it.
const findClosingFrame = (alarm, frames) => {
    for (const frame of frames) {
        const faultCodes = Array.isArray(frame.faultCodes) ? frame.faultCodes : [];
        for (const { fc, fs } of faultCodes) {
            if (fs !== 0) continue;
            if (fc === 'FDS') {
                if (CATCH_ALL_CATEGORIES.includes(alarm.category)) return frame;
                continue;
            }
            const iomAlarm = getIomAlarmCode(fc, frame.isReboot, frame.fdcFault);
            if (!iomAlarm || iomAlarm.severity === 'info') continue;
            if (iomAlarm.category !== alarm.category || iomAlarm.subCategory !== alarm.subCategory) continue;
            return frame;
        }
    }
    return null;
};

const main = async () => {
    const openAlarms = await fetchOpenFeederAlarms();
    if (openAlarms.length === 0) {
        console.log('No open feeder alarms found.');
        return;
    }
    console.log(`Found ${openAlarms.length} open feeder alarm(s). Checking each for a later F-frame clear...`);

    const byLocation = new Map();
    for (const a of openAlarms) {
        if (!byLocation.has(a.sensorLocationId)) byLocation.set(a.sensorLocationId, []);
        byLocation.get(a.sensorLocationId).push(a);
    }

    const feederDetails = await getFeederDetailsByLocationsIdsFromDB([...byLocation.keys()]);
    const tzByLocation = {};
    for (const d of feederDetails) tzByLocation[d.locationId] = d.timezone || 'UTC';

    const toClose = [];
    for (const [locationId, alarms] of byLocation) {
        const earliestOccurEpoch = Math.min(...alarms.map(a => a.occurEpoch));
        const frames = await fetchClearingFrames(locationId, earliestOccurEpoch);
        if (frames.length === 0) continue;

        for (const alarm of alarms) {
            const laterFrames = frames.filter(f => f.epoch > alarm.occurEpoch);
            const closingFrame = findClosingFrame(alarm, laterFrames);
            if (!closingFrame) continue;
            const tz = tzByLocation[locationId] || 'UTC';
            toClose.push({
                alarmId: alarm.id,
                sensorLocationId: locationId,
                category: alarm.category,
                subCategory: alarm.subCategory,
                alarmOccurredAtOriginal: alarm.alarmOccurredAt,
                resolvedAt: closingFrame.epochDate,
                resolvedEpoch: closingFrame.epoch,
                resolvedDate: formatInTimeZone(new Date(closingFrame.epochDate), tz, 'yyyy-MM-dd'),
            });
        }
    }

    if (toClose.length === 0) {
        console.log('No open alarms have a later clearing F-frame -- nothing to close.');
        return;
    }

    console.log(`\n${toClose.length} alarm(s) have a later clearing frame and should be closed:`);
    for (const item of toClose) {
        console.log(
            `  alarm #${item.alarmId} [${item.sensorLocationId}] ${item.category}/${item.subCategory}: `
            + `opened ${new Date(item.alarmOccurredAtOriginal).toISOString()} -> would close at ${new Date(item.resolvedAt).toISOString()}`
        );
    }

    if (!APPLY) {
        console.log('\nDry run only -- re-run with --apply to actually close these alarms.');
        return;
    }

    // resolveIomMonitoringAlarmsToDB (interfaces/db/alarms/monitoring_alarms.js) reuses the
    // NATS-pipeline payload shape, where `alarmOccurredAt` is actually the RESOLVE timestamp
    // when used on this path (see workers/feeder.js's own resolve call) -- not the alarm's
    // original occurred-at, which is why resolvedAt (not alarmOccurredAtOriginal) goes here.
    const resolveItems = toClose.map(item => ({
        alarmOccurredAt: item.resolvedAt,
        sensorLocationId: item.sensorLocationId,
        category: item.category,
        subCategory: item.subCategory,
        alarmResolvedDate: item.resolvedDate,
        alarmResolvedEpoch: item.resolvedEpoch,
    }));

    const resolved = await resolveIomMonitoringAlarmsToDB(resolveItems);
    console.log(`\nClosed ${resolved.length} alarm(s).`);
    if (resolved.length !== toClose.length) {
        console.warn(
            `Warning: expected to close ${toClose.length} but the DB closed ${resolved.length} -- `
            + `the rest may have already been closed concurrently or failed the epoch guard.`
        );
    }
};

process.on('uncaughtException', (error) => {
    console.error('Uncaught Exception:', error.message);
    logger.error(`close-stale-feeder-alarms uncaught exception: ${error.message}`, { error: error.stack });
    process.exit(1);
});

process.on('unhandledRejection', (reason) => {
    console.error('Unhandled Rejection:', reason);
    logger.error(`close-stale-feeder-alarms unhandled rejection: ${reason}`);
    process.exit(1);
});

main()
    .then(() => process.exit(0))
    .catch((error) => {
        console.error('Failed:', error.message);
        logger.error(`close-stale-feeder-alarms failed: ${error.message}`, { error: error.stack });
        process.exit(1);
    });
