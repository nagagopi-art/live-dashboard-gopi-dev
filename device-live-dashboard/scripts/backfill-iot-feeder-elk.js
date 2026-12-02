/**
 * scripts/backfill-iot-feeder-elk.js
 *
 * One-off backfill: replays iot.feeder_readings rows from TimescaleDB into the
 * "iot-feeder" Elasticsearch index for the window during which es01 was down
 * (OOM kill) and the NATS-driven live sync (workers/elk-sync.js -> syncfeederToELK)
 * could not write to ES. TimescaleDB is source of truth and was unaffected.
 *
 * Does NOT touch NATS/JetStream — reads straight from Postgres and bulk-indexes
 * into ES, using a deterministic `${deviceId}_${epoch}` _id (same convention as
 * the iot-trip-tracking / iot-hydrophone-to-feeder-updates ELK syncs) so it is
 * safe to re-run.
 *
 * Usage:
 *   node scripts/backfill-iot-feeder-elk.js
 *   (override window with env vars BACKFILL_START / BACKFILL_END if needed)
 */

import 'dotenv/config';
import Pool from 'pg-pool';
import { config } from '../interfaces/db/db_config.js';
import { indexBulkDataToELK } from '../interfaces/elk.js';

const INDEX = 'iot-feeder';
const BATCH_SIZE = 500;

const START_TIME = process.env.BACKFILL_START || '2026-07-13T01:31:27.000Z';
const END_TIME = process.env.BACKFILL_END || '2026-07-13T02:23:23.799733878Z';

// Postgres bigint/numeric/varchar columns come back from `pg` as JS strings
// (device_id/epoch/lat/lng/seq_no etc. are varchar or bigint; dispense_rate,
// total_feed, and friends are numeric). The live device payload sends these as
// real JSON numbers, so cast them back to avoid indexing quoted-string values
// into fields the live sync always writes as numbers.
function toNumber(value) {
    if (value === null || value === undefined) return null;
    const n = Number(value);
    return Number.isNaN(n) ? null : n;
}

// snake_case Postgres columns -> camelCase field names, matching the shape of the
// raw NATS "feeder.reading" message that workers/elk-sync.js indexes into ES
// unmodified. Field list and casing taken verbatim from the INSERT column list in
// interfaces/db/feeder-sensor.js:createFeederReadingsToDB (e.g. default_bssid ->
// defaultBSSID, fdc_rst_trig_rsn -> FdcRstTrigRsn) since that is the authoritative
// mapping between this table and the live NATS payload shape.
function  mapRowToFeederDoc(r) {
    return {
        zoneId: r.zone_id,
        deviceId: r.device_id,
        rssi: r.rssi,
        epoch: toNumber(r.epoch),
        feederLocationId: r.feeder_location_id,
        pondId: r.pond_id,
        hydrophoneLocationId: r.hydrophone_location_id,
        hydrophoneDeviceId: r.hydrophone_device_id,
        frameType: r.frame_type,
        seqNo: toNumber(r.seq_no),
        lat: toNumber(r.lat),
        lng: toNumber(r.lng),
        offsetTime: r.offset_time,
        operationMode: r.operation_mode,
        eachSpinFeed: r.each_spin_feed,
        rotationsPerDose: r.rotations_per_dose,
        feedInterval: r.feed_interval,
        tillWhatTime: r.till_what_time,
        feederStatus: r.feeder_status,
        feedDispensed: r.feed_dispensed,
        gramsPerRotation: r.grams_per_rotation,
        dispenseRate: toNumber(r.dispense_rate),
        todayDispensedFeed: toNumber(r.today_dispensed_feed),
        fdcFault: r.fdc_fault,
        systemFault: r.systemfault,
        controlledBy: r.controlled_by,
        fdsState: r.fds_state,
        pondSlotId: r.pond_slot_id,
        feederSlotId: r.feeder_slot_id,
        scheduleId: r.schedule_id,
        totalFeed: toNumber(r.total_feed),
        startTime: r.start_time,
        endTime: r.end_time,
        dispensedSpinFeed: toNumber(r.dispensed_spin_feed),
        withFeedCurrent: toNumber(r.with_feed_current),
        withoutFeedCurrent: toNumber(r.without_feed_current),
        slotDispensedFeed: toNumber(r.slot_dispensed_feed),
        frameInfo: r.frame_info,
        fdcFwVersion: r.fdc_fw_version,
        wifiSsid: r.wifi_ssid,
        wifiCredMode: r.wifi_cred_mode,
        routerMac: r.router_mac,
        defaultBSSID: r.default_bssid,
        isFwUpdated: r.is_fw_updated,
        fwVersion: r.fw_version,
        deviceType: r.device_type,
        motorType: r.motor_type,
        timeSource: r.time_source,
        tz: r.tz,
        tzHour: r.tz_hour,
        tzMin: r.tz_min,
        timeInMin: r.time_in_min,
        day: r.day,
        lastResetday: r.last_reset_day,
        farmId: r.farm_id,
        satelliteCount: r.satellite_count,
        isReboot: r.is_reboot,
        getCfgRsn: r.get_cfg_rsn,
        battVolt: toNumber(r.batt_volt),
        minVolt: toNumber(r.min_volt),
        liveCurr: toNumber(r.live_curr),
        spinnerMotorRpm: r.spinner_motor_rpm,
        desiredAugerRotations: r.desired_auger_rotations,
        actualAugerRotations: r.actual_auger_rotations,
        augerOnTime: r.auger_on_time,
        maxCycleTime: r.max_cycle_time,
        backupFeed: toNumber(r.backup_feed),
        maxFeedLimit: toNumber(r.max_feed_limit),
        batteryState: r.battery_state,
        configVer: r.config_ver,
        routineVer: r.routine_ver,
        feedStartTime: r.feed_start_time,
        feedStopTime: r.feed_stop_time,
        maxDayFeed: toNumber(r.max_day_feed),
        isSlotAct: r.is_slot_act,
        isSchAct: r.is_sch_act,
        feedRate: toNumber(r.feed_rate),
        fdcStopReason: r.fdc_stop_reason,
        fdcComFltCnt: r.fdc_com_flt_cnt,
        fdcComFltRsn: r.fdc_com_flt_rsn,
        configStatus: r.config_status,
        routineStatus: r.routine_status,
        FdcRstTrigRsn: r.fdc_rst_trig_rsn,
        fdcRestartReason: r.fdc_restart_reason,
        fdsFltRstCnt: r.fds_flt_rst_cnt,
        spnrFlt: r.spnr_flt,
        agrFlt: r.agr_flt,
        faultCodes: r.fault_codes,
        // ES mapping for "iot-feeder" has isHistory typed as `long` (live sync
        // gets it straight off the raw NATS payload, where it's numeric 0/1),
        // but Postgres stores it as boolean — coerce back to 0/1 to match.
        isHistory: r.is_history ? 1 : 0,
    };
}

// Matches the epoch -> "@timestamp" derivation in workers/elk-sync.js exactly.
function toEpochTimestamp(epoch) {
    const d = new Date(0);
    d.setSeconds(epoch);
    return d.toISOString();
}

async function fetchRows(client, startTime, endTime) {
    const { rows } = await client.query(
        `SELECT zone_id, device_id, rssi, epoch, epoch_date, feeder_location_id, pond_id,
                hydrophone_location_id, hydrophone_device_id, frame_type, seq_no, lat, lng,
                offset_time, operation_mode, each_spin_feed, rotations_per_dose, feed_interval,
                till_what_time, feeder_status, feed_dispensed, grams_per_rotation, dispense_rate,
                today_dispensed_feed, fdc_fault, systemfault, controlled_by, fds_state,
                pond_slot_id, feeder_slot_id, schedule_id, total_feed, start_time, end_time,
                dispensed_spin_feed, with_feed_current, without_feed_current, slot_dispensed_feed,
                frame_info, fdc_fw_version, wifi_ssid, wifi_cred_mode, router_mac, default_bssid,
                is_fw_updated, fw_version, device_type, motor_type, time_source, tz, tz_hour,
                tz_min, time_in_min, day, last_reset_day, farm_id, satellite_count, is_reboot,
                get_cfg_rsn, batt_volt, min_volt, live_curr, spinner_motor_rpm,
                desired_auger_rotations, actual_auger_rotations, auger_on_time, max_cycle_time,
                backup_feed, max_feed_limit, battery_state, config_ver, routine_ver,
                feed_start_time, feed_stop_time, max_day_feed, is_slot_act, is_sch_act, feed_rate,
                fdc_stop_reason, fdc_com_flt_cnt, fdc_com_flt_rsn, config_status, routine_status,
                fdc_rst_trig_rsn, fdc_restart_reason, fds_flt_rst_cnt, spnr_flt, agr_flt,
                fault_codes, is_history
         FROM iot.feeder_readings
         WHERE epoch_date BETWEEN $1 AND $2
         ORDER BY epoch_date`,
        [startTime, endTime]
    );
    return rows;
}

async function backfill() {
    console.log('=== iot-feeder ELK backfill ===');
    console.log(`    Window : ${START_TIME} -> ${END_TIME}`);

    const pool = new Pool(config);
    const client = await pool.connect();

    let totalIndexed = 0;
    let totalFailed = 0;

    try {
        const rows = await fetchRows(client, START_TIME, END_TIME);
        console.log(`    Found  : ${rows.length} rows in iot.feeder_readings\n`);

        if (!rows.length) {
            console.log('No rows to backfill.');
            return;
        }

        for (let i = 0; i < rows.length; i += BATCH_SIZE) {
            const chunk = rows.slice(i, i + BATCH_SIZE);
            const batchNum = Math.floor(i / BATCH_SIZE) + 1;
            const batch = [];

            for (const r of chunk) {
                if (r.epoch == null) {
                    console.log(`  [batch ${batchNum}] skipping row with null epoch (device_id=${r.device_id})`);
                    continue;
                }
                const doc = mapRowToFeederDoc(r);
                const id = `${r.device_id}_${r.epoch}`;
                batch.push({ index: { _index: INDEX, _id: id } });
                batch.push({ ...doc, '@timestamp': toEpochTimestamp(r.epoch) });
            }

            if (!batch.length) continue;

            const result = await indexBulkDataToELK(INDEX, batch);
            const items = result?.items || [];
            const failed = items.filter((it) => it.index && it.index.error);

            totalIndexed += items.length - failed.length;
            totalFailed += failed.length;

            console.log(`  [batch ${batchNum}] ${items.length - failed.length}/${items.length} indexed${failed.length ? `, ${failed.length} FAILED (see errors above)` : ''}`);
        }

        console.log(`\nBackfill complete: ${totalIndexed} indexed, ${totalFailed} failed (of ${rows.length} rows fetched).`);
    } finally {
        client.release();
        await pool.end();
    }
}

// backfill().catch((err) => {
//     console.error('\nBackfill failed:', err.message);
//     console.error(err);
//     process.exit(1);
// });
