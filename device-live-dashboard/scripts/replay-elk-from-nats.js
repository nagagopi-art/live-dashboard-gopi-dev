/**
 * scripts/replay-elk-from-nats.js
 *
 * One-off: re-syncs a sink from the raw messages still held in JetStream.
 *
 * CURRENT RUN: only FEEDER_SPECIAL_FRAMES is enabled, replaying into the Postgres
 * hypertables iot.feeder_hour_dispense_readings / iot.feeder_slot_dispense_readings
 * via the same mappers as workers/feeder-special-frames.js. Use it to backfill the
 * hour/slot frames that workers/feeder-special-frames.js dropped while tdf_start_feed
 * / tdf_end_feed were still INTEGER (fractional TDF weights failed the bulk INSERT).
 * Run the ALTER to DOUBLE PRECISION first. Not idempotent — the hypertables have no
 * unique key, so only replay a window you know was lost, or TRUNCATE first.
 *
 * The ELK stream entries below are commented out for this run. Originally this
 * script re-synced the ELK indices fed by workers/elk-sync.js by replaying the
 * raw messages still held in JetStream, after a period where the live sync
 * could not write to Elasticsearch (e.g. the flood-stage disk watermark put every
 * index into a read-only-allow-delete block and the AckPolicy.None consumers
 * advanced past the failed batches without redelivering them).
 *
 * How it works: for each stream below it creates a *fresh ephemeral* pull
 * consumer starting at `now - <hours>` (DeliverPolicy.StartTime), drains it to
 * the end, applies the exact same transform the matching handler in
 * workers/elk-sync.js uses, and bulk-indexes into the same index. The ephemeral
 * consumer never touches the live `sync-*-elk` cursors and auto-expires.
 *
 * DUPLICATES: only iot-hydrophone-to-feeder-updates and iot-trip-tracking use a
 * deterministic _id, so only those two are idempotent. Every other index lets ES
 * auto-generate _id, so replaying a window re-inserts whatever already synced
 * successfully in that window. Use --purge to _delete_by_query the window on
 * @timestamp before replaying (skipped for the idempotent indices). Note that
 * iot-get-config and iot-feeder-config-zone stamp @timestamp at sync time, not
 * event time, so replayed docs land with a "now" timestamp.
 *
 * Env vars (same as the other ELK scripts / interfaces/elk.js):
 *   NATS_HOST   ELK_HOST   ELK_USER   ELK_PASS
 *
 * Usage:
 *   node scripts/replay-elk-from-nats.js                       # DRY RUN, last 10h
 *   node scripts/replay-elk-from-nats.js --run                 # actually write
 *   node scripts/replay-elk-from-nats.js --run --hours 72
 *   node scripts/replay-elk-from-nats.js --run --from 2026-08-29T00:00:00Z --to 2026-09-02T00:00:00Z
 */

import 'dotenv/config';
import fetch from 'node-fetch';
import { AckPolicy, connect, DeliverPolicy, JSONCodec, nanos } from 'nats';
import { indexBulkDataToELK } from '../interfaces/elk.js';
import {
    insertBulkFeederHourDispenseReadingsToDB,
    insertBulkFeederSlotDispenseReadingsToDB,
} from '../interfaces/db/feeder-special-frames.js';
import { pool } from '../interfaces/db/db_context.js';

const ELK_HOST = process.env.ELK_HOST;
const ELK_BASIC_AUTH = 'Basic ' + Buffer.from(`${process.env.ELK_USER}:${process.env.ELK_PASS}`).toString('base64');

// epochDate exactly as workers/elk-sync.js builds it (epoch is in SECONDS).
const fromEpochSeconds = (epoch) => {
    const d = new Date(0);
    d.setSeconds(Number(epoch));
    return d.toISOString();
};

// --- feeder "special frame" -> Postgres mappers -------------------------------
// Mirrors workers/feeder-special-frames.js exactly. Rows split by frameType:
//   'H' -> iot.feeder_hour_dispense_readings
//   'S' -> iot.feeder_slot_dispense_readings
const mapSpecialFrameCommon = (item) => ({
    device_id: item.deviceId || '',
    rssi: item.rssi ?? null,
    device_type: item.deviceType || '',
    fdc_fw_version: item.fdcFwVersion ?? null,
    epoch: item.epoch,
    epoch_date: fromEpochSeconds(item.epoch),
    tz: item.tz || '',
    feeder_location_id: item.feederLocationId || '',
    pond_id: item.pondId || '',
    farm_id: item.farmId || '',
    zone_id: item.zoneId || '',
    frame_type: item.frameType || '',
    frame_rsn: item.FrameRsn ?? null,
    schedule_id: item.scheduleId ?? -1,
    tdf_start_feed: item.tdfStartFeed ?? null,
    tdf_end_feed: item.tdfEndFeed ?? null,
    is_reboot: item.isReboot ?? -1,
    today_dispensed_feed: item.todayDispensedFeed ?? null,
    today_expected_feed: item.todayExpectedFeed ?? null,
    is_history: item.isHistory ?? 0,
});

const mapHourFrame = (item) => ({
    ...mapSpecialFrameCommon(item),
    hour_of_day: item.hourOfDay ?? null,
    hour_feed: item.hourFeed ?? null,
    operation_mode: item.operationMode || '',
    dispensed_feed_by_mode: JSON.stringify(item.dispensedFeedByMode || []),
});

const mapSlotFrame = (item) => ({
    ...mapSpecialFrameCommon(item),
    slot_id: item.slotId != null ? String(item.slotId) : '',
    slot_dispensed_feed: item.slotDispensedFeed ?? null,
    feed_dispensed: item.feedDispensed ?? null,
    slot_start_time: item.slotStartTime ?? null,
    slot_end_time: item.slotEndTime ?? null,
});

// One entry per consumer in workers/elk-sync.js. `ts` names the epoch-seconds
// field (and doubles as the "message is valid" guard, mirroring the `if` in each
// handler); `require` overrides that guard; `id` builds a deterministic _id;
// `map` overrides the default { ...item, '@timestamp': epochDate } document.
// `pg: true` replays into Postgres via the feeder-special-frames writers instead
// of ELK (--purge is not supported for those).
const STREAMS = [
    { stream: 'FEEDER_SPECIAL_FRAMES', pg: true, require: 'deviceId' },

    // --- ELK streams (workers/elk-sync.js) — disabled: this run only replays FEEDER_SPECIAL_FRAMES ---
    // { stream: 'DO',                           index: 'iot-do',                          ts: 'epoch' },
    // { stream: 'HATCHERY_DO',                  index: 'iot-hatchery-do',                 ts: 'epoch' },
    // { stream: 'STARTER',                      index: 'iot-starter',                     ts: 'epoch' },
    // { stream: 'FEEDER',                       index: 'iot-feeder',                      ts: 'epoch' },
    // { stream: 'MDASH_FEEDER',                 index: 'iot-mdash-feeder',                ts: 'epochTime' },
    // { stream: 'AQUA_BOT',                     index: 'iot-aqua-bot',                    ts: 'epoch' },
    // { stream: 'HYDROPHONE',                   index: 'iot-hydrophone',                  ts: 'timestamp' },
    // {
    //     stream: 'HYDROPHONE_TO_FEEDER_UPDATES', index: 'iot-hydrophone-to-feeder-updates', ts: 'epoch',
    //     id: (it) => `${it.hydrophoneLocationId}_${it.epoch}`,
    // },
    // {
    //     stream: 'FEEDER_TO_HYDROPHONE_UPDATES', index: 'iot-feeder-to-hydrophone-updates', ts: 'epoch',
    //     map: (it, d) => ({ ...it, isConsecutive: !!it.isConsecutive, '@timestamp': d }),
    // },
    // { stream: 'WATER_PUMP',                   index: 'iot-water-pump',                  ts: 'epoch' },
    // { stream: 'WATER_LEVEL_SENSOR',           index: 'iot-water-level-sensor',          ts: 'epoch' },
    // { stream: 'WATER_LEVEL_MON',              index: 'iot-water-level-mon',              ts: 'epoch' },
    // { stream: 'WATER_FLOW_MON',               index: 'iot-water-flow-mon',              ts: 'epoch' },
    // { stream: 'FEEDER_UPDATES',               index: 'iot-feeder-updates',              ts: 'epoch' },
    // {
    //     stream: 'GET_CONFIG', index: 'iot-get-config', ts: null, require: 'deviceId',
    //     map: (it) => ({ device: it.device, deviceId: it.deviceId, '@timestamp': new Date().toISOString(), config: JSON.stringify(it) }),
    // },
    // { stream: 'POWER_MON',                    index: 'iot-power-mon',                   ts: 'epoch' },
    // { stream: 'APFC',                         index: 'iot-apfc',                        ts: 'epoch' },
    // {
    //     stream: 'FEEDER_CONFIG_ZONE', index: 'iot-feeder-config-zone', ts: null,
    //     map: (it) => ({ ...it, '@timestamp': new Date().toISOString() }),
    // },
    // {
    //     stream: 'TRIP_TRACKING', index: 'iot-trip-tracking', ts: 'epoch',
    //     id: (it) => `${it.deviceId}_${it.epoch}`,
    // },
    // {
    //     stream: 'PUMPMON_D', index: 'iot-pumpmon-d', ts: 'epoch',
    //     map: (it, d) => ({ ...it, epochDate: d, '@timestamp': d }),
    // },
];

// ---- args -------------------------------------------------------------------

const args = process.argv.slice(2);
const hasFlag = (f) => args.includes(f);
const getOpt = (f) => {
    const i = args.indexOf(f);
    return i >= 0 ? args[i + 1] : undefined;
};

const DRY_RUN = !hasFlag('--run');
const PURGE = hasFlag('--purge');
const HOURS = Number(getOpt('--hours') || 10);
const FROM = getOpt('--from');
const TO = getOpt('--to');
const ONLY = getOpt('--streams') ? new Set(getOpt('--streams').split(',').map((s) => s.trim())) : null;

const START = FROM ? new Date(FROM) : new Date(Date.now() - HOURS * 3600 * 1000);
const END = TO ? new Date(TO) : new Date();

const FETCH_BATCH = 1000;   // messages per pull
const FLUSH_DOCS = 2000;    // docs per _bulk call

// ---- elk delete_by_query --------------------------------------------------

async function purgeWindow(index) {
    const body = {
        query: { range: { '@timestamp': { gte: START.toISOString(), lt: END.toISOString() } } },
    };
    const res = await fetch(`${ELK_HOST}/${index}/_delete_by_query?conflicts=proceed&wait_for_completion=true`, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', Authorization: ELK_BASIC_AUTH },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(`delete_by_query ${index}: ${JSON.stringify(data.error ?? data)}`);
    return data.deleted ?? 0;
}

// ---- replay one stream ---------------------------------------------------------

async function replayStream(js, jsm, jc, cfg) {
    const guard = cfg.require || cfg.ts; // field that must be truthy to include
    const label = `${cfg.stream} -> ${cfg.pg ? 'postgres (feeder special frames)' : cfg.index}`;

    // fresh ephemeral pull consumer from START; auto-expires after 2 min idle
    const ci = await jsm.consumers.add(cfg.stream, {
        ack_policy: AckPolicy.Explicit,
        deliver_policy: DeliverPolicy.StartTime,
        opt_start_time: START.toISOString(),
        inactive_threshold: nanos(120_000),
    });

    let seen = 0;
    let included = 0;
    let firstTs = null;
    let docs = [];         // ELK: [action, doc, action, doc, ...]
    let hourRows = [];      // pg: iot.feeder_hour_dispense_readings
    let slotRows = [];      // pg: iot.feeder_slot_dispense_readings

    const flush = async () => {
        if (cfg.pg) {
            const n = hourRows.length + slotRows.length;
            if (!n) return;
            if (!DRY_RUN) {
                if (hourRows.length) await insertBulkFeederHourDispenseReadingsToDB(hourRows);
                if (slotRows.length) await insertBulkFeederSlotDispenseReadingsToDB(slotRows);
            }
            hourRows = [];
            slotRows = [];
            return n;
        }
        if (!docs.length) return;
        const n = docs.length / 2;
        if (!DRY_RUN) await indexBulkDataToELK(cfg.index, docs);
        docs = [];
        return n;
    };

    try {
        const consumer = await js.consumers.get(cfg.stream, ci.name);
        while (true) {
            const iter = await consumer.fetch({ max_messages: FETCH_BATCH, expires: 5000 });
            let got = 0;
            let pending = 0;
            for await (const m of iter) {
                got++;
                seen++;
                pending = m.info.pending;
                if (firstTs === null) firstTs = new Date(m.info.timestampNanos / 1e6).toISOString();

                let item;
                try { item = jc.decode(m.msg.data); } catch { m.ack(); continue; }
                m.ack();

                if (guard && !item[guard]) continue;

                if (cfg.pg) {
                    if (!item.epoch) continue;
                    if (item.frameType === 'H') hourRows.push(mapHourFrame(item));
                    else if (item.frameType === 'S') slotRows.push(mapSlotFrame(item));
                    else continue;
                    included++;
                    if (hourRows.length + slotRows.length >= FLUSH_DOCS) await flush();
                    continue;
                }

                const epochDate = cfg.ts ? fromEpochSeconds(item[cfg.ts]) : null;
                const doc = cfg.map ? cfg.map(item, epochDate) : { ...item, '@timestamp': epochDate };
                const action = cfg.id
                    ? { index: { _index: cfg.index, _id: cfg.id(item) } }
                    : { index: { _index: cfg.index } };
                docs.push(action, doc);
                included++;

                if (docs.length >= FLUSH_DOCS * 2) await flush();
            }
            if (got === 0 || pending === 0) break;
        }
        await flush();
    } finally {
        try { await jsm.consumers.delete(cfg.stream, ci.name); } catch { /* auto-expires anyway */ }
    }

    console.log(
        `  ${label.padEnd(52)} scanned=${String(seen).padStart(7)}  ${cfg.pg ? 'inserted' : 'indexed'}=${String(included).padStart(7)}` +
        `  ${cfg.id ? '(idempotent)' : ''}  oldest-in-window=${firstTs ?? 'none'}`,
    );
    return { included };
}

// ---- main -------------------------------------------------------------------

async function main() {
    const selected = STREAMS.filter((s) => !ONLY || ONLY.has(s.stream));
    if (!selected.length) { console.error('No matching streams for --streams filter.'); process.exit(1); }

    if (selected.some((s) => !s.pg) && !ELK_HOST) {
        console.error('ERROR: ELK_HOST env var is required.'); process.exit(1);
    }

    console.log(`Mode      : ${DRY_RUN ? 'DRY RUN (no writes)' : 'LIVE'}`);
    console.log(`Window    : ${START.toISOString()}  ->  ${END.toISOString()}`);
    console.log(`Purge     : ${PURGE ? 'yes (delete_by_query on @timestamp before replay)' : 'no'}`);
    console.log(`Streams   : ${selected.map((s) => s.stream).join(', ')}\n`);

    const nc = await connect({ servers: process.env.NATS_HOST || 'localhost', timeout: 60_000 });
    const js = nc.jetstream();
    const jsm = await nc.jetstreamManager();
    const jc = new JSONCodec();

    try {
        if (PURGE && !DRY_RUN) {
            console.log('Purging window...');
            for (const cfg of selected) {
                if (cfg.pg) { console.log(`  ${cfg.stream.padEnd(40)} skipped (postgres, no purge)`); continue; }
                if (cfg.id) { console.log(`  ${cfg.index.padEnd(40)} skipped (idempotent _id)`); continue; }
                const deleted = await purgeWindow(cfg.index);
                console.log(`  ${cfg.index.padEnd(40)} deleted ${deleted.toLocaleString()}`);
            }
            console.log('');
        } else if (PURGE) {
            console.log('(dry run: would delete_by_query the window on every non-idempotent index)\n');
        }

        console.log('Replaying...');
        let total = 0;
        for (const cfg of selected) {
            const { included } = await replayStream(js, jsm, jc, cfg);
            total += included;
        }
        console.log(`\n${DRY_RUN ? 'Would write' : 'Wrote'} ${total.toLocaleString()} records total.`);
        if (DRY_RUN) console.log('Re-run with --run to write.');
    } finally {
        await nc.drain();
        try { await pool.end(); } catch { /* ignore */ }
    }
}

// main().catch((err) => { console.error('Fatal:', err); process.exit(1); });
