// GET /api/stats/cron-source?date=YYYY-MM-DD
//
// Returns the raw per-server datasets that workers/cron/farm-wise-daily-summary.js
// needs in order to render the daily summary report. The local server hits its
// own PG / Neo4j here; the cron then HTTP-calls the same endpoint on every
// peer in REMOTE_STATS_SERVERS, merging the rows just like it used to merge
// [pool, jazadcoPool] results.
//
// Shape of the response is exactly the union of every query the cron runs —
// raw rows, no aggregation, so the cron's existing merge code keeps working
// without changes.

import express from 'express';
import {
    localStatsPool   as pool,
    localStatsDriver as driver,
    localStatsSource,
    excludedFarmNames,
    isExcludedFarm,
} from '../interfaces/db/stats-pools.js';
import { logger } from '../interfaces/logger.js';

const { Router } = express;
export const cronSourceRouter = Router();

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

// Exclude rows for farms this server is no longer authoritative for
// (configured via EXCLUDE_FARM_NAMES). See stats-pools.js.
const filterByFarmName = (rows, key) =>
    (rows || []).filter(r => !isExcludedFarm(r[key]));

const todayUtc = () => new Date().toISOString().slice(0, 10);

const getDateNDaysBefore = (dateString, days) => {
    const d = new Date(`${dateString}T00:00:00.000Z`);
    d.setUTCDate(d.getUTCDate() - days);
    return d.toISOString().slice(0, 10);
};

const safePgQuery = async (sql, params, label) => {
    try {
        const r = await pool.query(sql, params);
        return r.rows;
    } catch (err) {
        logger.error(`cron-source ${label} query failed: ${err.message}`);
        return [];
    }
};

const runCypher = async (cypher, label) => {
    const session = driver.session();
    try {
        const r = await session.run(cypher);
        return r.records;
    } catch (err) {
        logger.error(`cron-source ${label} cypher failed: ${err.message}`);
        return [];
    } finally {
        await session.close();
    }
};

// ────────────────────────────────────────────────────────────────────────────
// 1. farmTimezones — exact rows of getFarmTimezones cypher
// ────────────────────────────────────────────────────────────────────────────
const queryFarmTimezones = async () => {
    const records = await runCypher(
        `MATCH (f:Farm) RETURN f.id as farmId, f.timezone as timezone`,
        'farmTimezones',
    );
    return records.map(r => ({ farmId: r.get('farmId'), timezone: r.get('timezone') || 'America/Guayaquil' }));
};

// ────────────────────────────────────────────────────────────────────────────
// 2. dispensedFeed — getDispensedFeedByFarmAndDate(startDate, endDate)
// ────────────────────────────────────────────────────────────────────────────
const queryDispensedFeed = async (startDate, endDate) => safePgQuery(`
    WITH aggregated_data AS (
        SELECT farm_id, pond_id, date, mode, slot_id,
               SUM(dispensed_feed) AS total_dispensed
        FROM iot.feeder_readings_timewise_agg
        WHERE farm_id IS NOT NULL AND farm_id != ''
          AND date >= $1::date AND date <= $2::date
          AND mode IN ('checktray', 'hydrophone', 'schedule')
        GROUP BY farm_id, pond_id, date, mode, slot_id
    ),
    pond_day_totals AS (
        SELECT farm_id, pond_id, date, SUM(total_dispensed) AS pond_dispensed_feed
        FROM aggregated_data GROUP BY farm_id, pond_id, date
    )
    SELECT farm_id AS "farmId",
           CAST(date AS varchar) AS "date",
           SUM(pond_dispensed_feed)::float8 AS "totalDispensedFeed"
    FROM pond_day_totals
    GROUP BY farm_id, date
    ORDER BY date, farm_id
`, [startDate, endDate], 'dispensedFeed');

// ────────────────────────────────────────────────────────────────────────────
// 3. restartsByFarm — getRestartsFromPostgres(targetDate, farmTimezones)
// ────────────────────────────────────────────────────────────────────────────
const queryRestartsByFarm = async (targetDate, farmTimezones) => {
    let tzCase = 'CASE ';
    Object.entries(farmTimezones).forEach(([fid, tz]) => {
        tzCase += `WHEN ma.farm_id = '${fid}' THEN '${tz}' `;
    });
    tzCase += `ELSE 'America/Guayaquil' END`;

    return safePgQuery(`
        SELECT farm_name,
            COUNT(DISTINCT device_id) FILTER (WHERE
                (category = 'Device Reboot' AND sub_category NOT ILIKE '%Watchdog%' AND sub_category NOT ILIKE '%Exception%')
                OR sub_category = 'Controller Restart'
                OR (sub_category ILIKE '%Spinner Motor%Current%' OR (sensor_type ILIKE '%spinner%' AND sub_category ILIKE '%Current%'))
                OR (sub_category ILIKE '%Spinner Motor%Under Voltage%' OR (sensor_type ILIKE '%spinner%' AND sub_category ILIKE '%Under Voltage%'))
                OR (sub_category ILIKE '%Spinner%Comm%Fault%' OR (sensor_type ILIKE '%spinner%' AND sub_category ILIKE '%Communication%'))
                OR (category = 'FDS' AND sub_category ILIKE '%Communication%')
                OR sub_category ILIKE '%Invalid configuration%'
                OR sub_category ILIKE '%Exception%'
                OR sub_category ILIKE '%Watchdog%'
                OR (category = 'Firmware Upload' OR sub_category = 'Firmware Upload')
            ) as impacted_feeders,
            COUNT(DISTINCT device_id) FILTER (WHERE
                (category = 'Device Reboot' AND sub_category NOT ILIKE '%Watchdog%' AND sub_category NOT ILIKE '%Exception%')
                OR sub_category = 'Controller Restart'
                OR (sub_category ILIKE '%Spinner Motor%Current%' OR (sensor_type ILIKE '%spinner%' AND sub_category ILIKE '%Current%'))
                OR (sub_category ILIKE '%Spinner Motor%Under Voltage%' OR (sensor_type ILIKE '%spinner%' AND sub_category ILIKE '%Under Voltage%'))
                OR (sub_category ILIKE '%Spinner%Comm%Fault%' OR (sensor_type ILIKE '%spinner%' AND sub_category ILIKE '%Communication%'))
                OR (category = 'FDS' AND sub_category ILIKE '%Communication%')
                OR sub_category ILIKE '%Invalid configuration%'
            ) as total_issues_impacted,
            COUNT(*) FILTER (WHERE category = 'Device Reboot' AND sub_category NOT ILIKE '%Watchdog%' AND sub_category NOT ILIKE '%Exception%') as device_restarts,
            COUNT(DISTINCT device_id) FILTER (WHERE category = 'Device Reboot' AND sub_category NOT ILIKE '%Watchdog%' AND sub_category NOT ILIKE '%Exception%') as device_restarts_impacted,
            COUNT(*) FILTER (WHERE sub_category = 'Controller Restart') as fdc_restarts,
            COUNT(DISTINCT device_id) FILTER (WHERE sub_category = 'Controller Restart') as fdc_restarts_impacted,
            COUNT(*) FILTER (WHERE sub_category ILIKE '%Spinner Motor%Current%' OR (sensor_type ILIKE '%spinner%' AND sub_category ILIKE '%Current%')) as spinner_current_faults,
            COUNT(DISTINCT device_id) FILTER (WHERE sub_category ILIKE '%Spinner Motor%Current%' OR (sensor_type ILIKE '%spinner%' AND sub_category ILIKE '%Current%')) as spinner_current_impacted,
            COUNT(*) FILTER (WHERE sub_category ILIKE '%Spinner Motor%Under Voltage%' OR (sensor_type ILIKE '%spinner%' AND sub_category ILIKE '%Under Voltage%')) as spinner_voltage_faults,
            COUNT(DISTINCT device_id) FILTER (WHERE sub_category ILIKE '%Spinner Motor%Under Voltage%' OR (sensor_type ILIKE '%spinner%' AND sub_category ILIKE '%Under Voltage%')) as spinner_voltage_impacted,
            COUNT(*) FILTER (WHERE sub_category ILIKE '%Spinner%Comm%Fault%' OR (sensor_type ILIKE '%spinner%' AND sub_category ILIKE '%Communication%')) as spinner_communication_faults,
            COUNT(DISTINCT device_id) FILTER (WHERE sub_category ILIKE '%Spinner%Comm%Fault%' OR (sensor_type ILIKE '%spinner%' AND sub_category ILIKE '%Communication%')) as spinner_communication_impacted,
            COUNT(*) FILTER (WHERE category = 'FDS' AND sub_category ILIKE '%Communication%') as fdc_comm_faults,
            COUNT(DISTINCT device_id) FILTER (WHERE category = 'FDS' AND sub_category ILIKE '%Communication%') as fdc_comm_impacted,
            COUNT(*) FILTER (WHERE sub_category ILIKE '%Invalid configuration%') as invalid_configs,
            COUNT(DISTINCT device_id) FILTER (WHERE sub_category ILIKE '%Invalid configuration%') as invalid_configs_impacted,
            COUNT(*) FILTER (WHERE sub_category ILIKE '%Exception%') as exceptions,
            COUNT(DISTINCT device_id) FILTER (WHERE sub_category ILIKE '%Exception%') as exceptions_impacted,
            COUNT(*) FILTER (WHERE sub_category ILIKE '%Watchdog%') as watchdogs,
            COUNT(DISTINCT device_id) FILTER (WHERE sub_category ILIKE '%Watchdog%') as watchdogs_impacted,
            COUNT(*) FILTER (WHERE category = 'Firmware Upload' OR sub_category = 'Firmware Upload') as firmware_uploads,
            COUNT(DISTINCT device_id) FILTER (WHERE category = 'Firmware Upload' OR sub_category = 'Firmware Upload') as firmware_uploads_impacted,
            -- Per-category DISTINCT device-id sets (consumed by the daily cron's rollup
            -- table so the weekly report can union them across days for exact distinct
            -- impacted counts). Kept in sync with farm-wise-daily-summary.js.
            array_agg(DISTINCT device_id) FILTER (WHERE category = 'Device Reboot' AND sub_category NOT ILIKE '%Watchdog%' AND sub_category NOT ILIKE '%Exception%') as device_restarts_devs,
            array_agg(DISTINCT device_id) FILTER (WHERE sub_category = 'Controller Restart') as fdc_restarts_devs,
            array_agg(DISTINCT device_id) FILTER (WHERE sub_category ILIKE '%Spinner Motor%Current%' OR (sensor_type ILIKE '%spinner%' AND sub_category ILIKE '%Current%')) as spinner_current_devs,
            array_agg(DISTINCT device_id) FILTER (WHERE sub_category ILIKE '%Spinner Motor%Under Voltage%' OR (sensor_type ILIKE '%spinner%' AND sub_category ILIKE '%Under Voltage%')) as spinner_voltage_devs,
            array_agg(DISTINCT device_id) FILTER (WHERE sub_category ILIKE '%Spinner%Comm%Fault%' OR (sensor_type ILIKE '%spinner%' AND sub_category ILIKE '%Communication%')) as spinner_communication_devs,
            array_agg(DISTINCT device_id) FILTER (WHERE category = 'FDS' AND sub_category ILIKE '%Communication%') as fdc_comm_devs,
            array_agg(DISTINCT device_id) FILTER (WHERE sub_category ILIKE '%Invalid configuration%') as invalid_configs_devs,
            array_agg(DISTINCT device_id) FILTER (WHERE sub_category ILIKE '%Exception%') as exceptions_devs,
            array_agg(DISTINCT device_id) FILTER (WHERE sub_category ILIKE '%Watchdog%') as watchdogs_devs,
            array_agg(DISTINCT device_id) FILTER (WHERE category = 'Firmware Upload' OR sub_category = 'Firmware Upload') as firmware_uploads_devs
        FROM bo.monitoring_alerts ma
        WHERE DATE(fault_occurred_at AT TIME ZONE (${tzCase})) = $1::date
          AND farm_name IS NOT NULL AND farm_name != ''
          AND farm_name NOT ILIKE '%testing%'
          AND farm_name NOT ILIKE '%Marfrisco%'
          AND farm_name != 'COE'
        GROUP BY farm_name
    `, [targetDate], 'restartsByFarm');
};

// ────────────────────────────────────────────────────────────────────────────
// 4. totalFeedersFromNeo4j — getFarmTotalFeedersFromNeo4j cypher
// ────────────────────────────────────────────────────────────────────────────
const queryTotalFeeders = async () => {
    const records = await runCypher(`
        MATCH (f:Farm)
        OPTIONAL MATCH (f)-[:FARM_CONTAINS|SECTOR_CONTAINS|POND_CONTAINS|ZONE_CONTAINS*1..6]->(fl:FeederLocation)
        OPTIONAL MATCH (fl)-[:HAS]->(fe:Feeder)
        RETURN f.name as farmName,
               fl.id as locationId,
               fl.name as locationName,
               fl.status as status,
               fe.deviceId as deviceId,
               fe.status as devStatus
    `, 'totalFeeders');
    return records.map(r => ({
        farmName:     r.get('farmName'),
        locationId:   r.get('locationId'),
        locationName: r.get('locationName'),
        status:       r.get('status'),
        deviceId:     r.get('deviceId'),
        devStatus:    r.get('devStatus'),
    }));
};

// ────────────────────────────────────────────────────────────────────────────
// 5. farmWise — getFarmWiseData(targetDate, farmTimezones)
// 6. deviceList — distinct devices on targetDate
// ────────────────────────────────────────────────────────────────────────────
// SARGable rewrite (was 10s+ with EXISTS + DATE(col AT TIME ZONE X)):
//   - device→farm enrichment via DISTINCT (device_id, farm_id, farm_name) from
//     monitoring_alerts (uses existing device_id index) instead of a full
//     LEFT JOIN with monitoring_alerts that exploded rows.
//   - "online on day D" uses a half-open range with the day-bound timestamp
//     on the constant side so device_uptime_log can be index-scanned.
//   - fault_metrics JOIN swapped from `DATE(fault_occurred_at AT TIME ZONE X) = day`
//     to `fault_occurred_at IN [day_in_X, (day+1)_in_X)` so the existing
//     monitoring_alerts(device_id) index can drive the scan.
//   - Dropped the vestigial sensor_faults JOIN (no count referenced sf.*).
const queryFarmWise = async (targetDate, farmTimezones) => {
    let dfmCase = 'CASE ';
    let adlCase = 'CASE ';
    Object.entries(farmTimezones).forEach(([fid, tz]) => {
        dfmCase += `WHEN dfm.farm_id = '${fid}' THEN '${tz}' `;
        adlCase += `WHEN adl.farm_id = '${fid}' THEN '${tz}' `;
    });
    dfmCase += `ELSE 'America/Guayaquil' END`;
    adlCase += `ELSE 'America/Guayaquil' END`;

    return safePgQuery(`
        WITH alert_device_farms AS (
            SELECT DISTINCT device_id,
                            NULLIF(farm_id, '')   as farm_id,
                            NULLIF(farm_name, '') as farm_name
            FROM bo.monitoring_alerts
            WHERE farm_name IS NOT NULL AND farm_name != ''
              AND farm_name NOT ILIKE '%testing%'
              AND farm_name NOT ILIKE '%Marfrisco%'
              AND farm_name != 'COE'
        ),
        device_farm_mapping AS (
            SELECT DISTINCT
                dul.device_id, dul.device_type,
                COALESCE(adf.farm_id,   NULLIF(dul.farm_id, ''))   as farm_id,
                COALESCE(adf.farm_name, NULLIF(dul.farm_name, '')) as farm_name
            FROM dc.device_uptime_log dul
            LEFT JOIN alert_device_farms adf ON adf.device_id = dul.device_id
            WHERE (dul.device_type = 'FM' OR dul.device_type ILIKE '%feeder%' OR dul.device_type ILIKE '%fdc%')
              AND COALESCE(adf.farm_name, NULLIF(dul.farm_name, '')) IS NOT NULL
              AND COALESCE(adf.farm_name, NULLIF(dul.farm_name, '')) NOT ILIKE '%testing%'
              AND COALESCE(adf.farm_name, NULLIF(dul.farm_name, '')) NOT ILIKE '%Marfrisco%'
              AND COALESCE(adf.farm_name, NULLIF(dul.farm_name, '')) != 'COE'
              AND dul.device_id ~* '^([0-9a-f]{2}:){5}[0-9a-f]{2}$|^[0-9a-f]{12}$'
        ),
        active_devices_list AS (
            SELECT DISTINCT dfm.device_id, dfm.device_type, dfm.farm_id, dfm.farm_name, $1::date as day
            FROM device_farm_mapping dfm
            JOIN dc.device_uptime_log dul
              ON dul.device_id = dfm.device_id
             AND dul.online_from < ($1::date + 1)::timestamp AT TIME ZONE (${dfmCase})
             AND (dul.online_to IS NULL OR dul.online_to >= $1::date::timestamp AT TIME ZONE (${dfmCase}))
        ),
        active_devices_by_farm AS (
            SELECT farm_id, farm_name,
                COUNT(*) FILTER (WHERE (device_type = 'FM' OR device_type ILIKE '%feeder%' OR device_type ILIKE '%fdc%' OR device_type = 'AF_AX1_FDC' OR device_type = 'AF_FDC')) as active_feeders,
                COUNT(*) FILTER (WHERE (device_type ILIKE '%fdc%' OR device_type = 'AF_AX1_FDC' OR device_type = 'AF_FDC')) as active_fdcs
            FROM active_devices_list GROUP BY farm_id, farm_name
        ),
        fault_metrics_by_farm AS (
            SELECT adl.farm_id,
                COUNT(DISTINCT ma.id) FILTER (WHERE ma.category = 'Device Reboot' AND ma.sub_category NOT ILIKE '%Watchdog%' AND ma.sub_category NOT ILIKE '%Exception%') as device_restarts,
                COUNT(DISTINCT ma.id) FILTER (WHERE ma.sub_category = 'Controller Restart') as fdc_restarts,
                COUNT(DISTINCT ma.id) FILTER (WHERE ma.sub_category ILIKE '%Spinner Motor%Current%' OR (ma.sensor_type ILIKE '%spinner%' AND ma.sub_category ILIKE '%Current%')) as spinner_current_faults,
                COUNT(DISTINCT ma.id) FILTER (WHERE ma.sub_category ILIKE '%Spinner Motor%Under Voltage%' OR (ma.sensor_type ILIKE '%spinner%' AND ma.sub_category ILIKE '%Under Voltage%')) as spinner_voltage_faults,
                COUNT(DISTINCT ma.id) FILTER (WHERE ma.sub_category ILIKE '%Spinner%Comm%Fault%' OR (ma.sensor_type ILIKE '%spinner%' AND ma.sub_category ILIKE '%Communication%')) as spinner_communication_faults,
                COUNT(DISTINCT ma.id) FILTER (WHERE ma.category = 'FDS' AND ma.sub_category ILIKE '%Communication%') as fdc_comm_faults,
                COUNT(DISTINCT ma.id) FILTER (WHERE ma.sub_category ILIKE '%Invalid configuration%') as invalid_configs,
                COUNT(DISTINCT ma.id) FILTER (WHERE ma.sub_category ILIKE '%Repeated Fds Fault%') as repeated_fds_faults,
                COUNT(DISTINCT ma.id) FILTER (WHERE ma.sub_category ILIKE '%Exception%') as exceptions,
                COUNT(DISTINCT ma.id) FILTER (WHERE ma.sub_category ILIKE '%Watchdog%') as watchdogs,
                COUNT(DISTINCT ma.id) FILTER (WHERE ma.category = 'Firmware Upload' OR ma.sub_category = 'Firmware Upload') as firmware_uploads
            FROM active_devices_list adl
            LEFT JOIN bo.monitoring_alerts ma
                ON ma.device_id = adl.device_id
                AND ma.fault_occurred_at >= adl.day::timestamp AT TIME ZONE (${adlCase})
                AND ma.fault_occurred_at <  (adl.day + 1)::timestamp AT TIME ZONE (${adlCase})
            GROUP BY adl.farm_id
        )
        SELECT COALESCE(ad.farm_id, fm.farm_id) as farm_id,
               ad.farm_name as farm_name,
               COALESCE(ad.active_feeders, 0)::int as active_feeders,
               COALESCE(ad.active_fdcs, 0)::int    as active_fdcs,
               COALESCE(fm.device_restarts, 0)::int as device_restarts,
               COALESCE(fm.fdc_restarts, 0)::int    as fdc_restarts,
               COALESCE(fm.spinner_current_faults, 0)::int       as spinner_current_faults,
               COALESCE(fm.spinner_voltage_faults, 0)::int       as spinner_voltage_faults,
               COALESCE(fm.spinner_communication_faults, 0)::int as spinner_communication_faults,
               COALESCE(fm.fdc_comm_faults, 0)::int as fdc_comm_faults,
               COALESCE(fm.invalid_configs, 0)::int as invalid_configs,
               COALESCE(fm.repeated_fds_faults, 0)::int as repeated_fds_faults,
               COALESCE(fm.exceptions, 0)::int      as exceptions,
               COALESCE(fm.watchdogs, 0)::int       as watchdogs,
               COALESCE(fm.firmware_uploads, 0)::int as firmware_uploads
        FROM active_devices_by_farm ad
        LEFT JOIN fault_metrics_by_farm fm ON ad.farm_id = fm.farm_id
        WHERE COALESCE(ad.active_feeders, 0) > 0 OR COALESCE(ad.active_fdcs, 0) > 0
        ORDER BY ad.farm_name
    `, [targetDate], 'farmWise');
};

const queryDeviceList = async (targetDate) => safePgQuery(`
    SELECT DISTINCT device_id, device_type, farm_id, farm_name
    FROM dc.device_uptime_log
    WHERE DATE(online_from) <= $1::date
      AND (online_to IS NULL OR DATE(online_to) >= $1::date)
      AND farm_name IS NOT NULL AND farm_name != ''
      AND device_id ~* '^([0-9a-f]{2}:){5}[0-9a-f]{2}$|^[0-9a-f]{12}$'
    ORDER BY farm_name, device_id
`, [targetDate], 'deviceList');

// ────────────────────────────────────────────────────────────────────────────
// 7. trendPg — pgTrendQuery (15 days)
// 8. trendRestarts — trendRestartsQuery (15 days)
// ────────────────────────────────────────────────────────────────────────────
// SARGable rewrite of trendPg (was ~35s):
//   - active_totals: one-pass expansion of device_uptime_log via generate_series
//     to give per-(device,day) rows; aggregates from there. No more 15× EXISTS.
//   - fault_totals: replaced DATE(fault_occurred_at) with a single half-open
//     range over the 15-day window, then GROUP BY DATE(...) in the projection.
//     The WHERE is now an index-friendly range scan on fault_occurred_at.
const queryTrendPg = async (endDate) => safePgQuery(`
    WITH params AS (
        SELECT ($1::date - interval '14 days')::date as start_day, $1::date as end_day
    ),
    date_series AS (
        SELECT generate_series($1::date - interval '14 days', $1::date, '1 day')::date AS day
    ),
    alert_device_farms AS (
        SELECT DISTINCT device_id,
                        NULLIF(farm_id, '')   as farm_id,
                        NULLIF(farm_name, '') as farm_name
        FROM bo.monitoring_alerts
        WHERE farm_name IS NOT NULL AND farm_name != ''
          AND farm_name NOT ILIKE '%Marfrisco%' AND farm_name != 'COE'
    ),
    device_farm_mapping AS (
        SELECT DISTINCT
            dul.device_id, dul.device_type,
            COALESCE(adf.farm_id,   NULLIF(dul.farm_id, ''))   as farm_id,
            COALESCE(adf.farm_name, NULLIF(dul.farm_name, '')) as farm_name
        FROM dc.device_uptime_log dul
        LEFT JOIN alert_device_farms adf ON adf.device_id = dul.device_id
        WHERE (dul.device_type = 'FM' OR dul.device_type ILIKE '%feeder%' OR dul.device_type ILIKE '%fdc%')
          AND COALESCE(adf.farm_name, NULLIF(dul.farm_name, '')) IS NOT NULL
          AND COALESCE(adf.farm_name, NULLIF(dul.farm_name, '')) NOT ILIKE '%Marfrisco%'
          AND COALESCE(adf.farm_name, NULLIF(dul.farm_name, '')) != 'COE'
          AND dul.device_id ~* '^([0-9a-f]{2}:){5}[0-9a-f]{2}$|^[0-9a-f]{12}$'
    ),
    -- For each uptime row, generate per-day rows in the window. DISTINCT
    -- collapses overlapping uptime ranges into one (device, day) per day.
    -- The window WHERE narrows the uptime_log scan to a small subset first.
    device_active_days AS (
        SELECT DISTINCT dul.device_id, gs::date as day
        FROM dc.device_uptime_log dul
        CROSS JOIN params p
        CROSS JOIN LATERAL generate_series(
            GREATEST(dul.online_from::date, p.start_day),
            LEAST(COALESCE(dul.online_to, p.end_day::timestamp)::date, p.end_day),
            '1 day'::interval) gs
        WHERE dul.online_from <= (p.end_day + 1)::timestamp
          AND (dul.online_to IS NULL OR dul.online_to >= p.start_day::timestamp)
    ),
    active_totals AS (
        SELECT dad.day,
            COUNT(*) FILTER (WHERE dfm.device_type = 'FM' OR dfm.device_type ILIKE '%feeder%' OR dfm.device_type ILIKE '%fdc%' OR dfm.device_type = 'AF_AX1_FDC' OR dfm.device_type = 'AF_FDC') as active_feeders,
            COUNT(*) FILTER (WHERE dfm.device_type ILIKE '%fdc%' OR dfm.device_type = 'AF_AX1_FDC' OR dfm.device_type = 'AF_FDC') as active_fdcs
        FROM device_farm_mapping dfm
        JOIN device_active_days dad ON dad.device_id = dfm.device_id
        GROUP BY dad.day
    ),
    fault_totals AS (
        SELECT DATE(ma.fault_occurred_at) as day,
            COUNT(*) FILTER (WHERE ma.sub_category ILIKE '%Spinner Motor%Current%' OR (ma.sensor_type ILIKE '%spinner%' AND ma.sub_category ILIKE '%Current%')) as spinner_current_faults,
            COUNT(*) FILTER (WHERE ma.sub_category ILIKE '%Spinner Motor%Under Voltage%' OR (ma.sensor_type ILIKE '%spinner%' AND ma.sub_category ILIKE '%Under Voltage%')) as spinner_voltage_faults,
            COUNT(*) FILTER (WHERE ma.sub_category ILIKE '%Spinner%Comm%Fault%' OR (ma.sensor_type ILIKE '%spinner%' AND ma.sub_category ILIKE '%Communication%')) as spinner_communication_faults,
            COUNT(*) FILTER (WHERE ma.category = 'FDS' AND ma.sub_category ILIKE '%Communication%') as fdc_comm_faults,
            COUNT(*) FILTER (WHERE ma.sub_category ILIKE '%Invalid configuration%') as invalid_configs,
            COUNT(*) FILTER (WHERE ma.sub_category ILIKE '%Repeated Fds Fault%') as repeated_fds_faults,
            COUNT(*) FILTER (WHERE ma.sub_category ILIKE '%Exception%') as exceptions,
            COUNT(*) FILTER (WHERE ma.sub_category ILIKE '%Watchdog%') as watchdogs,
            COUNT(*) FILTER (WHERE ma.category = 'Firmware Upload' OR ma.sub_category = 'Firmware Upload') as firmware_uploads
        FROM bo.monitoring_alerts ma, params p
        WHERE ma.fault_occurred_at >= p.start_day::timestamp
          AND ma.fault_occurred_at <  (p.end_day + 1)::timestamp
          AND ma.farm_name IS NOT NULL AND ma.farm_name != ''
          AND ma.farm_name NOT ILIKE '%Marfrisco%' AND ma.farm_name != 'COE'
        GROUP BY DATE(ma.fault_occurred_at)
    )
    SELECT ds.day::text as date,
           COALESCE(at.active_feeders, 0)::int as active_feeders,
           COALESCE(at.active_fdcs, 0)::int as active_fdcs,
           COALESCE(ft.spinner_current_faults, 0)::int as spinner_current_faults,
           COALESCE(ft.spinner_voltage_faults, 0)::int as spinner_voltage_faults,
           COALESCE(ft.spinner_communication_faults, 0)::int as spinner_communication_faults,
           COALESCE(ft.fdc_comm_faults, 0)::int as fdc_comm_faults,
           COALESCE(ft.invalid_configs, 0)::int as invalid_configs,
           COALESCE(ft.repeated_fds_faults, 0)::int as repeated_fds_faults,
           COALESCE(ft.exceptions, 0)::int as exceptions,
           COALESCE(ft.watchdogs, 0)::int as watchdogs,
           COALESCE(ft.firmware_uploads, 0)::int as firmware_uploads
    FROM date_series ds
    LEFT JOIN active_totals at ON at.day = ds.day
    LEFT JOIN fault_totals  ft ON ft.day = ds.day
    ORDER BY ds.day
`, [endDate], 'trendPg');

const queryTrendRestarts = async (endDate) => safePgQuery(`
    SELECT
        DATE(fault_occurred_at AT TIME ZONE 'America/Guayaquil')::text as date,
        COUNT(*) FILTER (WHERE category = 'Device Reboot' AND sub_category NOT ILIKE '%Watchdog%' AND sub_category NOT ILIKE '%Exception%') as afc_restarts,
        COUNT(*) FILTER (WHERE sub_category = 'Controller Restart') as fdc_restarts
    FROM bo.monitoring_alerts
    WHERE DATE(fault_occurred_at) >= ($1::date - interval '14 days')
      AND DATE(fault_occurred_at) <= $1::date
      AND farm_name IS NOT NULL AND farm_name != ''
      AND farm_name NOT ILIKE '%Marfrisco%' AND farm_name != 'COE'
    GROUP BY DATE(fault_occurred_at AT TIME ZONE 'America/Guayaquil')
`, [endDate], 'trendRestarts');

// ────────────────────────────────────────────────────────────────────────────
// Handler — fetches everything in one shot.
// farmTimezones runs first; the two queries that need it (restartsByFarm and
// farmWise) wait for it. Everything else runs in parallel.
// ────────────────────────────────────────────────────────────────────────────
const getCronSource = async (req, res) => {
    try {
        const date = ISO_DATE.test(req.query?.date || '') ? req.query.date : todayUtc();
        const trendStart = getDateNDaysBefore(date, 14);

        const farmTzRows = await queryFarmTimezones();
        const tzMap = {};
        for (const r of farmTzRows) tzMap[r.farmId] = r.timezone;

        const [dispensedFeed, restartsByFarm, totalFeeders, farmWise, deviceList, trendPg, trendRestarts, dispensedFeedTrend]
            = await Promise.all([
                queryDispensedFeed(date, date),
                queryRestartsByFarm(date, tzMap),
                queryTotalFeeders(),
                queryFarmWise(date, tzMap),
                queryDeviceList(date),
                queryTrendPg(date),
                queryTrendRestarts(date),
                queryDispensedFeed(trendStart, date),
            ]);

        return res.status(200).json({
            status: 'success',
            date,
            source: localStatsSource.label,
            host:   localStatsSource.host,
            excludedFarms: [...excludedFarmNames],
            farmTimezones:       farmTzRows,
            dispensedFeed,         // keyed by farmId — left unfiltered (orphaned rows are harmless because farmWise is filtered)
            restartsByFarm:    filterByFarmName(restartsByFarm,  'farm_name'),
            totalFeeders:      filterByFarmName(totalFeeders,    'farmName'),
            farmWise:          filterByFarmName(farmWise,        'farm_name'),
            deviceList:        filterByFarmName(deviceList,      'farm_name'),
            trendPg,                // system-wide totals — not per-farm, left unfiltered
            trendRestarts,
            dispensedFeedTrend,
        });
    } catch (err) {
        logger.error(`getCronSource failed: ${err.message}`);
        return res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
};

cronSourceRouter.get('/cron-source', getCronSource);
