/**
 * elk-to-clickhouse-feeder.js
 *
 * Fetches iot-feeder packets from Elasticsearch with epoch < MAX_EPOCH
 * (no lower bound) and bulk-inserts them into ClickHouse iot.feeder_readings.
 *
 * Usage:
 *   node scripts/elk-to-clickhouse-feeder.js
 *
 * Env vars required (.env):
 *   ELK_HOST        e.g. http://34.14.172.240:9200
 *   ELK_USER        e.g. elastic
 *   ELK_PASS        e.g. admins3scrEt
 *   CH_HOST         e.g. http://localhost:8123
 *   CH_USER         e.g. default
 *   CH_PASS         e.g. (empty string if no password)
 *   CH_DATABASE     e.g. iot
 *
 * Optional:
 *   MAX_EPOCH       only migrate packets with epoch < this (default: 1784188112)
 *   BATCH_SIZE      rows per ClickHouse insert batch (default: 1000)
 *   ELK_INDEX       Elasticsearch index name (default: iot-feeder)
 */

import 'dotenv/config';
import fetch from 'node-fetch';

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
const ELK_HOST = process.env.ELK_HOST ?? 'http://34.14.172.240:9200';
const ELK_AUTH = 'Basic ' + Buffer.from(`${process.env.ELK_USER ?? 'elastic'}:${process.env.ELK_PASS ?? 'admins3scrEt'}`).toString('base64');
const ELK_INDEX = process.env.ELK_INDEX ?? 'iot-feeder';

const CH_HOST = 'http://52.66.145.205:8123';
const CH_USER = process.env.CH_USER ?? 'ai-clickhouse';
const CH_PASS = process.env.CH_PASS ?? 'XqMzRtYpLn';
const CH_DB = process.env.CH_DATABASE ?? 'iot';

const MAX_EPOCH = parseInt(process.env.MAX_EPOCH ?? '1784188112', 10);
const BATCH_SIZE = parseInt(process.env.BATCH_SIZE ?? '1000', 10);
const PIT_KEEP = '2m';   // point-in-time keep-alive for ELK scroll

if (!ELK_HOST) { console.error('ELK_HOST not set'); process.exit(1); }

// ---------------------------------------------------------------------------
// ELK helpers
// ---------------------------------------------------------------------------
async function elkRequest(path, method = 'GET', body = null) {
    const opts = {
        method,
        headers: {
            'Content-Type': 'application/json',
            'Authorization': ELK_AUTH,
        },
    };
    if (body) opts.body = JSON.stringify(body);
    const res = await fetch(`${ELK_HOST}${path}`, opts);
    const json = await res.json();
    if (!res.ok) throw new Error(`ELK ${method} ${path} → ${res.status}: ${JSON.stringify(json)}`);
    return json;
}

/** Open a point-in-time so pagination is consistent */
async function openPit() {
    const r = await elkRequest(`/${ELK_INDEX}/_pit?keep_alive=${PIT_KEEP}`, 'POST');
    return r.id;
}

async function closePit(pitId) {
    await elkRequest('/_pit', 'DELETE', { id: pitId }).catch(() => { });
}

/**
 * Scroll through ALL matching docs using search_after + PIT.
 * Yields batches of hits.
 */
async function* scrollELK(maxEpoch) {
    const pitId = await openPit();
    let searchAfter = null;
    let total = 0;

    try {
        while (true) {
            const query = {
                size: BATCH_SIZE,
                track_total_hits: false,
                query: {
                    range: {
                        epoch: { lt: maxEpoch }
                    }
                },
                sort: [{ epoch: 'asc' }, { _shard_doc: 'asc' }],
                pit: { id: pitId, keep_alive: PIT_KEEP },
                ...(searchAfter ? { search_after: searchAfter } : {}),
            };

            const res = await elkRequest('/_search', 'POST', query);
            const hits = res.hits?.hits ?? [];
            if (!hits.length) break;

            total += hits.length;
            process.stdout.write(`\r  [ELK] fetched ${total} docs...`);

            yield hits.map(h => h._source);
            searchAfter = hits[hits.length - 1].sort;
        }
    } finally {
        await closePit(pitId);
    }

    console.log(`\r  [ELK] fetched ${total} docs total.          `);
}

// ---------------------------------------------------------------------------
// ClickHouse helpers
// ---------------------------------------------------------------------------
async function chQuery(sql) {
    const url = new URL('/', CH_HOST);
    url.searchParams.set('user', CH_USER);
    if (CH_PASS) url.searchParams.set('password', CH_PASS);
    url.searchParams.set('database', CH_DB);

    const res = await fetch(url.toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: sql,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`ClickHouse query failed (${res.status}): ${text}`);
    return text;
}

/**
 * Insert a batch of rows via JSONEachRow (newline-delimited JSON).
 */
async function chInsertBatch(rows) {
    if (!rows.length) return;

    const url = new URL('/', CH_HOST);
    url.searchParams.set('user', CH_USER);
    if (CH_PASS) url.searchParams.set('password', CH_PASS);
    url.searchParams.set('database', CH_DB);
    url.searchParams.set('query', `INSERT INTO ${CH_DB}.feeder_readings FORMAT JSONEachRow`);

    const ndjson = rows.map(r => JSON.stringify(r)).join('\n');

    const res = await fetch(url.toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-ndjson' },
        body: ndjson,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`ClickHouse insert failed (${res.status}): ${text}`);
}

// ---------------------------------------------------------------------------
// Field mapping: Elasticsearch _source → ClickHouse row
// ---------------------------------------------------------------------------

// Int32 / Int64 / UInt8 columns — device firmware often sends these as floats
const INT_COLS = new Set([
    'epoch', 'time_in_min', 'day', 'last_reset_day', 'tz_hour', 'tz_min', 'time_source', 'offset_time',
    'rssi', 'wifi_cred_mode', 'satellite_count',
    'fw_version', 'fdc_fw_version', 'motor_type',
    'frame_info', 'is_reboot', 'get_cfg_rsn',
    'feeder_status', 'fds_state', 'battery_state', 'feed_dispensed', 'controlled_by',
    'each_spin_feed', 'rotations_per_dose', 'desired_auger_rotations', 'actual_auger_rotations',
    'feed_interval', 'till_what_time', 'grams_per_rotation', 'auger_on_time', 'max_cycle_time',
    'spinner_motor_rpm', 'spnr_flt', 'agr_flt',
    'feed_start_time', 'feed_stop_time', 'pond_slot_id', 'feeder_slot_id', 'schedule_id',
    'start_time', 'end_time', 'is_slot_act', 'is_sch_act',
    'fdc_fault', 'system_fault', 'fdc_stop_reason', 'fdc_com_flt_cnt', 'fdc_com_flt_rsn',
    'fdc_rst_trig_rsn', 'fdc_restart_reason', 'fds_flt_rst_cnt',
    'config_ver', 'routine_ver', 'config_status', 'routine_status',
]);

function toChRow(src) {
    const bool = v => (v === true || v === 1) ? 1 : 0;
    const str = v => (v == null ? '' : String(v));

    const row = {
        // Identity
        device_id: src.deviceId ?? '',
        device_type: src.deviceType ?? '',
        farm_id: src.farmId ?? '',
        pond_id: src.pondId ?? '',
        zone_id: src.zoneId ?? '',
        feeder_location_id: src.feederLocationId ?? '',
        hydrophone_location_id: src.hydrophoneLocationId ?? '',
        hydrophone_device_id: src.hydrophoneDeviceId ?? '',

        // Time
        epoch: src.epoch ?? 0,
        epoch_date: src.epoch
            ? new Date(src.epoch * 1000).toISOString().replace('T', ' ').substring(0, 19)
            : '1970-01-01 00:00:00',
        time_in_min: src.timeInMin ?? 0,
        day: src.day ?? 0,
        last_reset_day: src.lastResetday ?? 0,
        tz: src.tz ?? '',
        tz_hour: src.tzHour ?? 0,
        tz_min: src.tzMin ?? 0,
        time_source: src.timeSource ?? 0,
        offset_time: src.offsetTime ?? 0,

        // Network
        rssi: src.rssi ?? 0,
        wifi_ssid: src.wifiSsid ?? '',
        wifi_cred_mode: src.wifiCredMode ?? 0,
        router_mac: src.routerMac ?? '',
        default_bssid: src.defaultBSSID ?? '',

        // GPS (String — device may send as string or number)
        lat: str(src.lat),
        lng: str(src.lng),
        satellite_count: src.satelliteCount ?? 0,

        // Firmware
        fw_version: src.fwVersion ?? 0,
        fdc_fw_version: src.fdcFwVersion ?? 0,
        is_fw_updated: bool(src.isFwUpdated),
        motor_type: src.motorType ?? 0,

        // Frame / Sequence
        frame_type: src.frameType ?? '',
        frame_info: src.frameInfo ?? 0,
        seq_no: str(src.seqNo),
        is_reboot: src.isReboot ?? -1,
        get_cfg_rsn: src.getCfgRsn ?? 0,

        // Operation
        operation_mode: src.operationMode ?? '',
        feeder_status: src.feederStatus ?? 0,
        fds_state: src.fdsState ?? 0,
        battery_state: src.batteryState ?? 0,
        feed_dispensed: src.feedDispensed ?? 0,
        backup_feed: src.backupFeed ?? 0.0,
        controlled_by: src.controlledBy ?? 0,

        // Feed dispensing
        each_spin_feed: src.eachSpinFeed ?? 0,
        rotations_per_dose: src.rotationsPerDose ?? 0,
        dispensed_spin_feed: src.dispensedSpinFeed ?? 0.0,
        desired_auger_rotations: src.desiredAugerRotations ?? 0,
        actual_auger_rotations: src.actualAugerRotations ?? 0,
        feed_interval: src.feedInterval ?? 0,
        till_what_time: src.tillWhatTime ?? 0,
        grams_per_rotation: src.gramsPerRotation ?? 0,
        dispense_rate: src.dispenseRate ?? 0.0,
        auger_on_time: src.augerOnTime ?? 0,
        max_cycle_time: src.maxCycleTime ?? 0,
        today_dispensed_feed: src.todayDispensedFeed ?? 0.0,
        slot_dispensed_feed: src.slotDispensedFeed ?? 0.0,
        max_feed_limit: src.maxFeedLimit ?? 0.0,
        total_feed: src.totalFeed ?? 0.0,

        // Motor
        spinner_motor_rpm: src.spinnerMotorRpm ?? 0,
        spnr_flt: src.spnrFlt ?? 0,
        agr_flt: src.agrFlt ?? 0,

        // Electrical
        batt_volt: src.battVolt ?? 0.0,
        min_volt: src.minVolt ?? 0.0,
        live_curr: src.liveCurr ?? 0.0,
        with_feed_current: src.withFeedCurrent ?? -1.0,
        without_feed_current: src.withoutFeedCurrent ?? -1.0,

        // Schedule / Slot
        feed_start_time: src.feedStartTime ?? -1,
        feed_stop_time: src.feedStopTime ?? -1,
        pond_slot_id: src.pondSlotId ?? -1,
        feeder_slot_id: src.feederSlotId ?? -1,
        schedule_id: src.scheduleId ?? -1,
        max_day_feed: src.maxDayFeed ?? -1.0,
        start_time: src.startTime ?? -1,
        end_time: src.endTime ?? -1,
        is_slot_act: bool(src.isSlotAct),
        is_sch_act: bool(src.isSchAct),
        feed_rate: src.feedRate ?? -1.0,

        // FDC / Fault
        fdc_fault: src.fdcFault ?? 0,
        system_fault: src.systemFault ?? 0,
        fdc_stop_reason: src.fdcStopReason ?? 0,
        fdc_com_flt_cnt: src.fdcComFltCnt ?? 0,
        fdc_com_flt_rsn: src.fdcComFltRsn ?? 0,
        fdc_rst_trig_rsn: src.FdcRstTrigRsn ?? 0,
        fdc_restart_reason: src.fdcRestartReason ?? 0,
        fds_flt_rst_cnt: src.fdsFltRstCnt ?? 0,

        // Config / Routine
        config_ver: src.configVer ?? 0,
        routine_ver: src.routineVer ?? 0,
        config_status: src.configStatus ?? 0,
        routine_status: src.routineStatus ?? 0,

        // Fault codes: JSON array
        fault_codes: JSON.stringify(src.faultCodes ?? []),

        // History flag (backfilled/replayed frame vs. live)
        is_history: bool(src.isHistory),
    };

    for (const col of INT_COLS) {
        if (typeof row[col] === 'number') row[col] = Math.round(row[col]);
    }

    return row;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
    console.log(`=== ELK → ClickHouse: iot.feeder_readings ===`);
    console.log(`  ELK index : ${ELK_INDEX}`);
    console.log(`  Range     : epoch < ${MAX_EPOCH}`);
    console.log(`  CH target : ${CH_HOST}/${CH_DB}.feeder_readings`);
    console.log(`  Batch size: ${BATCH_SIZE}\n`);

    // Sanity-check CH connection
    const chPing = await chQuery('SELECT 1').catch(e => { throw new Error(`ClickHouse unreachable: ${e.message}`); });
    console.log(`  ClickHouse ping OK (${chPing.trim()})`);

    let inserted = 0;

    for await (const batch of scrollELK(MAX_EPOCH)) {
        const rows = batch.map(toChRow);
        await chInsertBatch(rows);
        inserted += rows.length;
        process.stdout.write(`\r  [CH] inserted ${inserted} rows...`);
    }

    console.log(`\n\n✅ Done — ${inserted} rows inserted into ${CH_DB}.feeder_readings`);
}

// main().catch(err => {
//     console.error('\n❌ Failed:', err.message);
//     process.exit(1);
// });
