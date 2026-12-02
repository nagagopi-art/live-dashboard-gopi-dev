import 'dotenv/config';
import fetch from 'node-fetch';
import { formatInTimeZone } from 'date-fns-tz';
import { pool } from '../../interfaces/db/db_context.js';
import { driver } from '../../interfaces/db/neo4j_context.js';
import { remoteStatsUrls, isExcludedFarm } from '../../interfaces/db/stats-pools.js';
import { enqueueWhatsAppMessages } from '../../interfaces/whatsapp-queue.js';

// Helper: filter out rows whose farm name is in EXCLUDE_FARM_NAMES.
// Local query results pass through this before being merged with remote rows.
const dropExcludedFarms = (rows, key) =>
    (rows || []).filter(r => !isExcludedFarm(r[key]));
import puppeteer from 'puppeteer';
import fs from 'fs';
import path from 'path';

const ELK_HOST = process.env.ELK_HOST;
const ELK_BASIC_AUTH = 'Basic ' + Buffer.from(process.env.ELK_USER + ":" + process.env.ELK_PASS).toString('base64');

// HTTP-fetch /api/stats/cron-source from each peer. Returns one entry per
// configured remote with its raw rows; failures yield empty placeholders so
// the merge logic keeps working when a peer is unreachable.
const REMOTE_CRON_TIMEOUT_MS = 60_000;
const EMPTY_CRON_SOURCE = {
    farmTimezones: [], dispensedFeed: [], restartsByFarm: [],
    totalFeeders: [], farmWise: [], deviceList: [],
    trendPg: [], trendRestarts: [], dispensedFeedTrend: [],
};
const fetchRemoteCronSource = async (baseUrl, date) => {
    const url = `${baseUrl.replace(/\/+$/, '')}/api/stats/cron-source?date=${encodeURIComponent(date)}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REMOTE_CRON_TIMEOUT_MS);
    try {
        const r = await fetch(url, { signal: ctrl.signal, headers: { 'Accept': 'application/json' } });
        if (!r.ok) {
            console.error(`Remote cron-source ${url} -> HTTP ${r.status}`);
            return { ...EMPTY_CRON_SOURCE, _url: url, _ok: false };
        }
        const data = await r.json();
        return { ...EMPTY_CRON_SOURCE, ...data, _url: url, _ok: true };
    } catch (err) {
        console.error(`Remote cron-source ${url} failed: ${err.message}`);
        return { ...EMPTY_CRON_SOURCE, _url: url, _ok: false };
    } finally {
        clearTimeout(timer);
    }
};
const fetchAllRemoteCronSources = async (date) => {
    if (!remoteStatsUrls.length) return [];
    return Promise.all(remoteStatsUrls.map(u => fetchRemoteCronSource(u, date)));
};

const roundToTwo = (value) => Math.round((Number(value) || 0) * 100) / 100;

const formatFeedTonnes = (value) => {
    const kg = Number(value) || 0;
    if (kg >= 1000) return (kg / 1000).toFixed(2) + 'T';
    return kg.toFixed(2);
};

const formatAvgFeedPerFeeder = (totalDispensedFeed, activeFeeders) => {
    const feeders = Number(activeFeeders) || 0;
    if (feeders <= 0) return '0.00';
    return formatFeedTonnes((Number(totalDispensedFeed) || 0) / feeders);
};

const getDateNDaysBefore = (dateString, days) => {
    const date = new Date(`${dateString}T00:00:00.000Z`);
    date.setUTCDate(date.getUTCDate() - days);
    return date.toISOString().split('T')[0];
};

/**
 * Use feeder mode-wise API aggregation logic:
 * 1) Aggregate dispensed feed at mode+slot level
 * 2) Roll up to pond/day
 * 3) Roll up to farm/day
 */
const getDispensedFeedByFarmAndDate = async (startDate, endDate, remoteRowsList = []) => {
    const query = `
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
        ORDER BY date, farm_id;
    `;

    const mergedByFarmDate = {};
    const addRows = (rows = []) => {
        rows.forEach(row => {
            const farmId = row.farmId;
            const date = row.date;
            if (!farmId || !date) return;
            const key = `${farmId}_${date}`;
            if (!mergedByFarmDate[key]) mergedByFarmDate[key] = { farmId, date, totalDispensedFeed: 0 };
            mergedByFarmDate[key].totalDispensedFeed += Number(row.totalDispensedFeed) || 0;
        });
    };

    // Local query (rows for excluded farms get dropped) then merge remotes.
    const mainRes = await pool.query(query, [startDate, endDate]).catch(e => {
        console.error('Error fetching dispensed feed from main Postgres:', e);
        return { rows: [] };
    });
    // dispensedFeed rows have farmId not farm_name, so excluded farms aren't
    // filterable here. Harmless — farmWise rows are filtered and only those
    // appear in the report.
    addRows(mainRes.rows);
    for (const rows of remoteRowsList) addRows(rows);

    return Object.values(mergedByFarmDate).map(row => ({
        ...row,
        totalDispensedFeed: roundToTwo(row.totalDispensedFeed)
    }));
};

async function getFarmTimezones(remoteRowsList = []) {
    const timezones = {};
    const session = driver.session();
    try {
        const result = await session.run(`MATCH (f:Farm) RETURN f.id as farmId, f.timezone as timezone`);
        result.records.forEach(r => {
            timezones[r.get('farmId')] = r.get('timezone') || 'America/Guayaquil';
        });
    } catch (e) {
        console.error('Error fetching timezones from main Neo4j:', e);
    } finally {
        await session.close();
    }

    // Merge in farmTimezones already pre-fetched from remote peers via HTTP.
    for (const rows of remoteRowsList) {
        for (const row of rows || []) {
            if (row.farmId) timezones[row.farmId] = row.timezone || 'America/Guayaquil';
        }
    }
    return timezones;
}


/**
 * Get device and FDC restart counts from bo.monitoring_alerts.
 */
const getRestartsFromPostgres = async (targetDate, farmTimezones = {}, remoteRowsList = []) => {
    try {
        // Build per-farm timezone CASE for accurate date filtering
        let tzCase = "CASE ";
        Object.entries(farmTimezones).forEach(([fid, tz]) => {
            tzCase += `WHEN ma.farm_id = '${fid}' THEN '${tz}' `;
        });
        tzCase += "ELSE 'America/Guayaquil' END";

        const query = `
            SELECT
                farm_name,
                -- Distinct devices hit by ANY of the 10 displayed categories (Impacted Feeders).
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
                -- Distinct devices contributing to Total Issues (Restarts + Spinner + FDC Comm + Invalid Config — excludes Exceptions/Watchdogs/Firmware)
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
                -- Per-category DISTINCT device-id sets. The daily cron persists these so the
                -- weekly cron can UNION them across 7 days and count distinct devices exactly
                -- (a device that faults on several days counts once for the week, not per day).
                -- impacted_feeders / total_issues_impacted are derived from these sets on read.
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
              AND farm_name IS NOT NULL
              AND farm_name != ''
              AND farm_name NOT ILIKE '%testing%'
              AND farm_name NOT ILIKE '%Marfrisco%'
              AND farm_name != 'COE'
            GROUP BY farm_name
        `;

        const result = {};

        // Per-category fault families whose distinct impacted-device sets we track
        // (used for exact weekly distinct-impacted rollups via DEVICE_SET_KEYS below).
        const DEVICE_SET_KEYS = [
            'device_restarts', 'fdc_restarts', 'spinner_current', 'spinner_voltage',
            'spinner_communication', 'fdc_comm', 'invalid_configs', 'exceptions',
            'watchdogs', 'firmware_uploads',
        ];

        const defaultMetrics = () => ({
            impacted_feeders: 0,
            total_issues_impacted: 0,
            device_restarts: 0, device_restarts_impacted: 0,
            fdc_restarts: 0, fdc_restarts_impacted: 0,
            spinner_current_faults: 0, spinner_current_impacted: 0,
            spinner_voltage_faults: 0, spinner_voltage_impacted: 0,
            spinner_communication_faults: 0, spinner_communication_impacted: 0,
            fdc_comm_faults: 0, fdc_comm_impacted: 0,
            invalid_configs: 0, invalid_configs_impacted: 0,
            exceptions: 0, exceptions_impacted: 0,
            watchdogs: 0, watchdogs_impacted: 0,
            firmware_uploads: 0, firmware_uploads_impacted: 0,
            // Per-category Set of distinct impacted device_ids (local PG arrays + remote
            // JSON arrays are unioned here). Converted to plain arrays when persisted.
            _devs: Object.fromEntries(DEVICE_SET_KEYS.map(k => [k, new Set()])),
        });

        const mergeRow = (farm, row) => {
            if (!result[farm]) result[farm] = defaultMetrics();
            result[farm].impacted_feeders += parseInt(row.impacted_feeders) || 0;
            result[farm].total_issues_impacted += parseInt(row.total_issues_impacted) || 0;
            result[farm].device_restarts += parseInt(row.device_restarts) || 0;
            result[farm].device_restarts_impacted += parseInt(row.device_restarts_impacted) || 0;
            result[farm].fdc_restarts += parseInt(row.fdc_restarts) || 0;
            result[farm].fdc_restarts_impacted += parseInt(row.fdc_restarts_impacted) || 0;
            result[farm].spinner_current_faults += parseInt(row.spinner_current_faults) || 0;
            result[farm].spinner_current_impacted += parseInt(row.spinner_current_impacted) || 0;
            result[farm].spinner_voltage_faults += parseInt(row.spinner_voltage_faults) || 0;
            result[farm].spinner_voltage_impacted += parseInt(row.spinner_voltage_impacted) || 0;
            result[farm].spinner_communication_faults += parseInt(row.spinner_communication_faults) || 0;
            result[farm].spinner_communication_impacted += parseInt(row.spinner_communication_impacted) || 0;
            result[farm].fdc_comm_faults += parseInt(row.fdc_comm_faults) || 0;
            result[farm].fdc_comm_impacted += parseInt(row.fdc_comm_impacted) || 0;
            result[farm].invalid_configs += parseInt(row.invalid_configs) || 0;
            result[farm].invalid_configs_impacted += parseInt(row.invalid_configs_impacted) || 0;
            result[farm].exceptions += parseInt(row.exceptions) || 0;
            result[farm].exceptions_impacted += parseInt(row.exceptions_impacted) || 0;
            result[farm].watchdogs += parseInt(row.watchdogs) || 0;
            result[farm].watchdogs_impacted += parseInt(row.watchdogs_impacted) || 0;
            result[farm].firmware_uploads += parseInt(row.firmware_uploads) || 0;
            result[farm].firmware_uploads_impacted += parseInt(row.firmware_uploads_impacted) || 0;
            // Union the per-category device-id sets. Local rows carry `<key>_devs` as PG
            // arrays; remote rows carry them as JSON arrays — both iterate the same way.
            for (const key of DEVICE_SET_KEYS) {
                const ids = row[`${key}_devs`];
                if (Array.isArray(ids)) {
                    for (const id of ids) { if (id != null) result[farm]._devs[key].add(id); }
                }
            }
        };

        // Local pool, then merge any pre-fetched rows from remote peers (HTTP).
        const mainRes = await pool.query(query, [targetDate]).catch(e => {
            console.error('Error fetching restarts from main Postgres:', e);
            return { rows: [] };
        });
        dropExcludedFarms(mainRes.rows, 'farm_name').forEach(row => mergeRow(row.farm_name, row));
        for (const rows of remoteRowsList) {
            (rows || []).forEach(row => mergeRow(row.farm_name, row));
        }

        return result;
    } catch (error) {
        console.error('Error fetching restarts from Postgres:', error);
        return {};
    }
};

/**
 * Get system-wide trend data for the last 15 days
 */
const getSystemTrendData = async (endDate, remoteCronSources = []) => {
    try {
        // console.log(`\n📈 Fetching 15-day trend data ending on ${endDate}...`);

        // Helper to merge trend rows by date across an arbitrary number of source arrays.
        function mergeTrendRows(...datasets) {
            const merged = {};
            datasets.forEach(data => {
                (data || []).forEach(row => {
                    const date = row.date;
                    if (!merged[date]) {
                        merged[date] = { ...row };
                    } else {
                        Object.keys(row).forEach(key => {
                            if (key !== 'date' && typeof row[key] === 'number') {
                                merged[date][key] += row[key];
                            }
                        });
                    }
                });
            });
            return Object.values(merged);
        }

        // 1. Fetch Active/Fault data from Postgres for 15 days
        const pgTrendQuery = `
            WITH date_series AS (
                SELECT generate_series($1::date - interval '14 days', $1::date, '1 day')::date AS day
            ),
            device_farm_mapping AS (
                SELECT DISTINCT
                    dul.device_id,
                    dul.device_type,
                    COALESCE(NULLIF(ma.farm_id, ''), NULLIF(dul.farm_id, '')) as farm_id,
                    COALESCE(NULLIF(ma.farm_name, ''), NULLIF(dul.farm_name, '')) as farm_name
                FROM dc.device_uptime_log dul
                LEFT JOIN bo.monitoring_alerts ma ON dul.device_id = ma.device_id
                WHERE (dul.device_type = 'FM' OR dul.device_type ILIKE '%feeder%' OR dul.device_type ILIKE '%fdc%')
                    AND COALESCE(NULLIF(ma.farm_name, ''), NULLIF(dul.farm_name, '')) IS NOT NULL 
                    AND COALESCE(NULLIF(ma.farm_name, ''), NULLIF(dul.farm_name, '')) != ''
                    AND COALESCE(NULLIF(ma.farm_name, ''), NULLIF(dul.farm_name, '')) NOT ILIKE '%Marfrisco%'
                    AND COALESCE(NULLIF(ma.farm_name, ''), NULLIF(dul.farm_name, '')) != 'COE'
                    AND dul.device_id ~* '^([0-9a-f]{2}:){5}[0-9a-f]{2}$|^[0-9a-f]{12}$'
            ),
            daily_status AS (
                SELECT 
                    ds.day,
                    dfm.device_id,
                    dfm.device_type,
                    CASE 
                        WHEN EXISTS (
                            SELECT 1 FROM dc.device_uptime_log dul2
                            WHERE dul2.device_id = dfm.device_id
                                AND (
                                    (DATE(dul2.online_from) <= ds.day AND (dul2.online_to IS NULL OR DATE(dul2.online_to) >= ds.day))
                                    OR (DATE(dul2.online_from) = ds.day)
                                    OR (DATE(dul2.online_to) = ds.day)
                                )
                        ) THEN true
                        ELSE false
                    END as was_online
                FROM device_farm_mapping dfm
                CROSS JOIN date_series ds
            ),
            active_totals AS (
                SELECT 
                    day,
                    COUNT(*) FILTER (WHERE was_online = true AND (
                        device_type = 'FM' OR 
                        device_type ILIKE '%feeder%' OR
                        device_type ILIKE '%fdc%' OR
                        device_type = 'AF_AX1_FDC' OR
                        device_type = 'AF_FDC'
                    )) as active_feeders,
                    COUNT(*) FILTER (WHERE was_online = true AND (
                        device_type ILIKE '%fdc%' OR 
                        device_type = 'AF_AX1_FDC' OR
                        device_type = 'AF_FDC'
                    )) as active_fdcs
                FROM daily_status 
                GROUP BY day
            ),
            fault_totals AS (
                SELECT 
                    ds.day,
                    COUNT(*) FILTER (WHERE ma.sub_category ILIKE '%Spinner Motor%Current%' OR (ma.sensor_type ILIKE '%spinner%' AND ma.sub_category ILIKE '%Current%')) as spinner_current_faults,
                    COUNT(*) FILTER (WHERE ma.sub_category ILIKE '%Spinner Motor%Under Voltage%' OR (ma.sensor_type ILIKE '%spinner%' AND ma.sub_category ILIKE '%Under Voltage%')) as spinner_voltage_faults,
                    COUNT(*) FILTER (WHERE ma.sub_category ILIKE '%Spinner%Comm%Fault%' OR (ma.sensor_type ILIKE '%spinner%' AND ma.sub_category ILIKE '%Communication%')) as spinner_communication_faults,
                    COUNT(*) FILTER (WHERE ma.category = 'FDS' AND ma.sub_category ILIKE '%Communication%') as fdc_comm_faults,
                    COUNT(*) FILTER (WHERE ma.sub_category ILIKE '%Invalid configuration%') as invalid_configs,
                    COUNT(*) FILTER (WHERE ma.sub_category ILIKE '%Repeated Fds Fault%') as repeated_fds_faults,
                    COUNT(*) FILTER (WHERE ma.sub_category ILIKE '%Exception%') as exceptions,
                    COUNT(*) FILTER (WHERE ma.sub_category ILIKE '%Watchdog%') as watchdogs,
                    COUNT(*) FILTER (WHERE ma.category = 'Firmware Upload' OR ma.sub_category = 'Firmware Upload') as firmware_uploads
                FROM date_series ds
                LEFT JOIN bo.monitoring_alerts ma 
                    ON DATE(ma.fault_occurred_at) = ds.day
                    AND ma.farm_name IS NOT NULL 
                    AND ma.farm_name != ''
                    AND ma.farm_name NOT ILIKE '%Marfrisco%'
                    AND ma.farm_name != 'COE'
                GROUP BY ds.day
            )
            SELECT 
                at.day::text as date,
                at.active_feeders::int,
                at.active_fdcs::int,
                ft.spinner_current_faults::int,
                ft.spinner_voltage_faults::int,
                ft.spinner_communication_faults::int,
                ft.fdc_comm_faults::int,
                ft.invalid_configs::int,
                ft.repeated_fds_faults::int,
                ft.exceptions::int,
                ft.watchdogs::int,
                ft.firmware_uploads::int
            FROM active_totals at
            JOIN fault_totals ft ON at.day = ft.day
            ORDER BY at.day;
        `;

        // Build the second query (restarts) up front so it can run alongside the first.
        const trendRestartsQuery = `
            SELECT
                DATE(fault_occurred_at AT TIME ZONE 'America/Guayaquil')::text as date,
                COUNT(*) FILTER (WHERE category = 'Device Reboot' AND sub_category NOT ILIKE '%Watchdog%' AND sub_category NOT ILIKE '%Exception%') as afc_restarts,
                COUNT(*) FILTER (WHERE sub_category = 'Controller Restart') as fdc_restarts
            FROM bo.monitoring_alerts
            WHERE DATE(fault_occurred_at) >= ($1::date - interval '14 days')
              AND DATE(fault_occurred_at) <= $1::date
              AND farm_name IS NOT NULL
              AND farm_name != ''
              AND farm_name NOT ILIKE '%Marfrisco%'
              AND farm_name != 'COE'
            GROUP BY DATE(fault_occurred_at AT TIME ZONE 'America/Guayaquil')
        `;
        const trendStartDate = getDateNDaysBefore(endDate, 14);

        // Local trend queries + per-farm dispensed-feed merge (which itself uses pre-fetched remote rows).
        const [pgRes1, restartRes1, dispensedRows] = await Promise.all([
            pool.query(pgTrendQuery, [endDate]),
            pool.query(trendRestartsQuery, [endDate]),
            getDispensedFeedByFarmAndDate(
                trendStartDate, endDate,
                remoteCronSources.map(s => s.dispensedFeedTrend || []),
            ),
        ]);
        const remoteTrendRows    = remoteCronSources.map(s => s.trendPg || []);
        const remoteRestartRows  = remoteCronSources.map(s => s.trendRestarts || []);
        const trendData = mergeTrendRows(pgRes1.rows, ...remoteTrendRows);

        const afcEsh = {};
        const fdcEsh = {};
        [restartRes1.rows, ...remoteRestartRows].forEach(rows => {
            rows.forEach(row => {
                afcEsh[row.date] = (afcEsh[row.date] || 0) + parseInt(row.afc_restarts) || 0;
                fdcEsh[row.date] = (fdcEsh[row.date] || 0) + parseInt(row.fdc_restarts) || 0;
            });
        });

        const dispensedByDate = {};
        dispensedRows.forEach(row => {
            dispensedByDate[row.date] = (dispensedByDate[row.date] || 0) + (Number(row.totalDispensedFeed) || 0);
        });

        // Merge restart data into PG data
        trendData.forEach(row => {
            const rowDate = row.date;
            row.afc_restarts = afcEsh[rowDate] || 0;
            row.fdc_restarts = fdcEsh[rowDate] || 0;
            row.total_dispensed_feed = roundToTwo(dispensedByDate[rowDate] || 0);
            // Clean date for display
            row.displayDate = formatInTimeZone(new Date(rowDate + 'T12:00:00'), "America/Guayaquil", "dd/MM");
        });

        // console.log(`✅ Trend data fetched for ${trendData.length} days.`);
        return trendData;
    } catch (error) {
        console.error('❌ Error fetching trend data:', error);
        return [];
    }
};

/**
 * Get total configured feeders count AND feederLocationIds from Neo4j (for active crops)
 * Returns: { farmName: { total: N, feederIds: [...] } }
 */
const getFarmTotalFeedersFromNeo4j = async (remoteRowsList = []) => {
    const result_map = {};
    const macRe = /^([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$|^[0-9a-fA-F]{12}$/;

    const addRow = (farmName, locId, devId, status) => {
        if (!farmName) return;
        if (!result_map[farmName]) {
            result_map[farmName] = {
                total: 0, active: 0,
                feederIds: [], deviceToId: {},
                uniqueLocationIds: new Set(), activeLocationIds: new Set(),
            };
        }
        if (locId && devId && macRe.test(devId)) {
            result_map[farmName].uniqueLocationIds.add(locId);
            if (status !== 'Inactive' && status !== 'INACTIVE') {
                result_map[farmName].activeLocationIds.add(locId);
            }
            if (!result_map[farmName].feederIds.includes(locId)) {
                result_map[farmName].feederIds.push(locId);
            }
            result_map[farmName].deviceToId[devId] = locId;
        }
    };

    // Local Neo4j
    const session = driver.session();
    try {
        const result = await session.run(`
            MATCH (f:Farm)
            OPTIONAL MATCH (f)-[:FARM_CONTAINS|SECTOR_CONTAINS|POND_CONTAINS|ZONE_CONTAINS*1..6]->(fl:FeederLocation)
            OPTIONAL MATCH (fl)-[:HAS]->(fe:Feeder)
            RETURN f.name as farmName,
                   fl.id as locationId,
                   fl.name as locationName,
                   fl.status as status,
                   fe.deviceId as deviceId,
                   fe.status as devStatus
        `);
        result.records.forEach(r => {
            const farmName = r.get('farmName');
            if (isExcludedFarm(farmName)) return;  // skip local rows for farms this server is not authoritative for
            addRow(
                farmName,
                r.get('locationId'),
                r.get('deviceId'),
                r.get('status') || r.get('devStatus'),
            );
        });
    } catch (e) {
        console.error('❌ Neo4j Error fetching total feeders from main:', e);
    } finally {
        await session.close();
    }

    // Merge pre-fetched remote rows (HTTP) — rows are plain objects, not Neo4j records.
    for (const rows of remoteRowsList) {
        for (const row of rows || []) {
            addRow(row.farmName, row.locationId, row.deviceId, row.status || row.devStatus);
        }
    }

    Object.keys(result_map).forEach(farm => {
        result_map[farm].total  = result_map[farm].uniqueLocationIds.size;
        result_map[farm].active = result_map[farm].activeLocationIds.size;
    });
    return result_map;
};


const getFarmWiseData = async (targetDate, remoteCronSources = []) => {
    try {
        const farmTimezones = await getFarmTimezones(remoteCronSources.map(s => s.farmTimezones || []));

        // Build a giant CASE statement for timezone injection in SQL
        // This is necessary because we can't join on a table that doesn't exist in PG
        let caseStatement = "CASE ";
        Object.entries(farmTimezones).forEach(([fid, tz]) => {
            caseStatement += `WHEN dfm.farm_id = '${fid}' THEN '${tz}' `;
        });
        caseStatement += "ELSE 'America/Guayaquil' END";

        const query = `
            WITH date_series AS (
                SELECT $1::date AS day
            ),
            device_farm_mapping AS (
                SELECT DISTINCT
                    dul.device_id,
                    dul.device_type,
                    COALESCE(NULLIF(ma.farm_id, ''), NULLIF(dul.farm_id, '')) as farm_id,
                    COALESCE(NULLIF(ma.farm_name, ''), NULLIF(dul.farm_name, '')) as farm_name
                FROM dc.device_uptime_log dul
                LEFT JOIN bo.monitoring_alerts ma ON dul.device_id = ma.device_id
                WHERE (dul.device_type = 'FM' OR dul.device_type ILIKE '%feeder%' OR dul.device_type ILIKE '%fdc%')
                AND COALESCE(NULLIF(ma.farm_name, ''), NULLIF(dul.farm_name, '')) IS NOT NULL
                AND COALESCE(NULLIF(ma.farm_name, ''), NULLIF(dul.farm_name, '')) != ''
                AND COALESCE(NULLIF(ma.farm_name, ''), NULLIF(dul.farm_name, '')) NOT ILIKE '%testing%'
                AND COALESCE(NULLIF(ma.farm_name, ''), NULLIF(dul.farm_name, '')) NOT ILIKE '%Marfrisco%'
                AND COALESCE(NULLIF(ma.farm_name, ''), NULLIF(dul.farm_name, '')) != 'COE'
                AND dul.device_id ~* '^([0-9a-f]{2}:){5}[0-9a-f]{2}$|^[0-9a-f]{12}$'
            ),
            daily_status AS (
                SELECT
                    dfm.device_id,
                    dfm.device_type,
                    dfm.farm_id,
                    dfm.farm_name,
                    ds.day,
                    CASE
                        WHEN EXISTS (
                            SELECT 1 FROM dc.device_uptime_log dul2
                            WHERE dul2.device_id = dfm.device_id
                                AND (
                                    (DATE(dul2.online_from AT TIME ZONE (${caseStatement})) <= ds.day AND (dul2.online_to IS NULL OR DATE(dul2.online_to AT TIME ZONE (${caseStatement})) >= ds.day))
                                    OR (DATE(dul2.online_from AT TIME ZONE (${caseStatement})) = ds.day)
                                    OR (DATE(dul2.online_to AT TIME ZONE (${caseStatement})) = ds.day)
                                )
                        ) THEN true
                        ELSE false
                    END as was_online
                FROM device_farm_mapping dfm
                CROSS JOIN date_series ds
            ),
            active_devices_list AS (
                SELECT
                    device_id,
                    device_type,
                    farm_id,
                    farm_name,
                    day
                FROM daily_status
                WHERE was_online = true
            ),
            active_devices_by_farm AS (
                SELECT
                    farm_id,
                    farm_name,
                    COUNT(*) FILTER (WHERE (
                        device_type = 'FM' OR
                        device_type ILIKE '%feeder%' OR
                        device_type ILIKE '%fdc%' OR
                        device_type = 'AF_AX1_FDC' OR
                        device_type = 'AF_FDC'
                    )) as active_feeders,
                    COUNT(*) FILTER (WHERE (
                        device_type ILIKE '%fdc%' OR
                        device_type = 'AF_AX1_FDC' OR
                        device_type = 'AF_FDC'
                    )) as active_fdcs
                FROM active_devices_list adl
                GROUP BY farm_id, farm_name
            ),
            fault_metrics_by_farm AS (
                SELECT
                    adl.farm_id,
                    -- Device and FDC Restarts from monitoring_alerts
                    COUNT(DISTINCT ma.id) FILTER (WHERE ma.category = 'Device Reboot' AND ma.sub_category NOT ILIKE '%Watchdog%' AND ma.sub_category NOT ILIKE '%Exception%') as device_restarts,
                    COUNT(DISTINCT ma.id) FILTER (WHERE ma.sub_category = 'Controller Restart') as fdc_restarts,
                    -- Other faults from monitoring_alerts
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
                LEFT JOIN bo.sensor_faults sf
                    ON sf.location_id = adl.device_id
                    AND DATE(sf.epoch_date AT TIME ZONE (${caseStatement.replace(/dfm.farm_id/g, 'adl.farm_id')})) = adl.day  -- Using the check day from CTE
                LEFT JOIN bo.monitoring_alerts ma
                    ON ma.device_id = adl.device_id
                    AND DATE(ma.fault_occurred_at AT TIME ZONE (${caseStatement.replace(/dfm.farm_id/g, 'adl.farm_id')})) = adl.day
                GROUP BY adl.farm_id
            )
            SELECT
                COALESCE(ad.farm_id, fm.farm_id) as farm_id,
                ad.farm_name as farm_name,
                COALESCE(ad.active_feeders, 0)::int as active_feeders,
                COALESCE(ad.active_fdcs, 0)::int as active_fdcs,
                COALESCE(fm.device_restarts, 0)::int as device_restarts,
                COALESCE(fm.fdc_restarts, 0)::int as fdc_restarts,
                COALESCE(fm.spinner_current_faults, 0)::int as spinner_current_faults,
                COALESCE(fm.spinner_voltage_faults, 0)::int as spinner_voltage_faults,
                COALESCE(fm.spinner_communication_faults, 0)::int as spinner_communication_faults,
                COALESCE(fm.fdc_comm_faults, 0)::int as fdc_comm_faults,
                COALESCE(fm.invalid_configs, 0)::int as invalid_configs,
                COALESCE(fm.repeated_fds_faults, 0)::int as repeated_fds_faults,
                COALESCE(fm.exceptions, 0)::int as exceptions,
                COALESCE(fm.watchdogs, 0)::int as watchdogs,
                COALESCE(fm.firmware_uploads, 0)::int as firmware_uploads
            FROM active_devices_by_farm ad
            LEFT JOIN fault_metrics_by_farm fm ON ad.farm_id = fm.farm_id
            WHERE COALESCE(ad.active_feeders, 0) > 0 OR COALESCE(ad.active_fdcs, 0) > 0
            ORDER BY ad.farm_name
        `;

        // Helper to merge farm rows by farm_name across any number of source arrays.
        function mergeFarmRows(...datasets) {
            const merged = {};
            datasets.forEach(rows => {
                (rows || []).forEach(row => {
                    const farm = row.farm_name;
                    if (!merged[farm]) {
                        merged[farm] = {
                            ...row,
                            farm_ids: row.farm_id ? [row.farm_id] : []
                        };
                    } else {
                        if (row.farm_id && !merged[farm].farm_ids.includes(row.farm_id)) {
                            merged[farm].farm_ids.push(row.farm_id);
                        }
                        Object.keys(row).forEach(key => {
                            if (key !== 'farm_name' && key !== 'farm_id' && typeof row[key] === 'number') {
                                merged[farm][key] += row[key];
                            }
                        });
                    }
                });
            });
            return Object.values(merged).map(row => ({
                ...row,
                farm_id: row.farm_id || row.farm_ids[0] || ""
            }));
        }

        // Build the device-list query up front so we can fire all 4 pool queries in parallel.
        const deviceListQuery = `
            SELECT DISTINCT
                device_id,
                device_type,
                farm_id,
                farm_name
            FROM dc.device_uptime_log
            WHERE DATE(online_from) <= $1::date
                AND (online_to IS NULL OR DATE(online_to) >= $1::date)
                AND farm_name IS NOT NULL
                AND farm_name != ''
                AND device_id ~* '^([0-9a-f]{2}:){5}[0-9a-f]{2}$|^[0-9a-f]{12}$'
            ORDER BY farm_name, device_id
        `;

        const [result1, deviceRes1] = await Promise.all([
            pool.query(query, [targetDate]),
            pool.query(deviceListQuery, [targetDate]),
        ]);
        const localFarmRows    = dropExcludedFarms(result1.rows,    'farm_name');
        const localDeviceRows  = dropExcludedFarms(deviceRes1.rows, 'farm_name');
        const remoteFarmWiseRows = remoteCronSources.flatMap(s => s.farmWise   || []);
        const remoteDeviceRows   = remoteCronSources.flatMap(s => s.deviceList || []);
        const farmRows   = mergeFarmRows(localFarmRows, remoteFarmWiseRows);
        const allDevices = localDeviceRows.concat(remoteDeviceRows);

        // console.log('\n📱 ALL DEVICES IN DATABASE (merged):');
        // console.log('Total devices:', allDevices.length);

        // Group by farm
        const devicesByFarm = {};
        allDevices.forEach(row => {
            if (!devicesByFarm[row.farm_name]) {
                devicesByFarm[row.farm_name] = [];
            }
            devicesByFarm[row.farm_name].push({
                deviceId: row.device_id,
                deviceType: row.device_type
            });
        });

        // Print grouped by farm
        Object.keys(devicesByFarm).sort().forEach(farmName => {
            // console.log(`\n  🏭 ${farmName}:`);
            // console.log(`     Devices (${devicesByFarm[farmName].length}):`);
            devicesByFarm[farmName].slice(0, 10).forEach(device => {
                // console.log(`       - ${device.deviceId} (${device.deviceType})`);
            });
            if (devicesByFarm[farmName].length > 10) {
                // console.log(`       ... and ${devicesByFarm[farmName].length - 10} more`);
            }
        });

        return { rows: farmRows, deviceList: devicesByFarm };
    } catch (error) {
        console.error(`Error fetching farm-wise data:`, error);
        return { rows: [], deviceList: {} };
    }
};


// Persist the merged per-farm daily summary into iot.farm_daily_summary so the
// weekly cron can roll up the trailing 7 days without the slow remote weekly
// fetch. Idempotent per (summary_date, farm_id, farm_name) — safe to re-run.
// Best-effort: a failure here must never break the daily report.
const saveDailySummaryToTable = async (targetDate, farmData, restartsByFarm) => {
    const rows = (farmData || []).filter(f => f && f.farm_name);
    if (!rows.length) return 0;

    const cols = [
        'summary_date', 'farm_id', 'farm_name', 'total_dispensed_feed',
        'device_restarts', 'fdc_restarts', 'spinner_current_faults', 'spinner_voltage_faults',
        'spinner_communication_faults', 'fdc_comm_faults', 'invalid_configs', 'repeated_fds_faults',
        'exceptions', 'watchdogs', 'firmware_uploads', 'active_feeders', 'active_fdcs',
        'impacted_device_ids', 'raw',
    ];
    const values = [];
    const tuples = [];
    let p = 1;
    for (const f of rows) {
        const devs = (restartsByFarm[f.farm_name] && restartsByFarm[f.farm_name]._devs) || {};
        const impacted = {};
        for (const [k, set] of Object.entries(devs)) impacted[k] = Array.from(set);
        const rowVals = [
            targetDate, (f.farm_id || ''), f.farm_name,
            Number(f.total_dispensed_feed) || 0,
            f.device_restarts || 0, f.fdc_restarts || 0, f.spinner_current_faults || 0, f.spinner_voltage_faults || 0,
            f.spinner_communication_faults || 0, f.fdc_comm_faults || 0, f.invalid_configs || 0, f.repeated_fds_faults || 0,
            f.exceptions || 0, f.watchdogs || 0, f.firmware_uploads || 0, f.active_feeders || 0, f.active_fdcs || 0,
            JSON.stringify(impacted), JSON.stringify(f),
        ];
        tuples.push('(' + rowVals.map(() => `$${p++}`).join(',') + ')');
        values.push(...rowVals);
    }
    const updateSet = cols
        .filter(c => !['summary_date', 'farm_id', 'farm_name'].includes(c))
        .map(c => `${c} = EXCLUDED.${c}`).join(', ');
    const sql = `INSERT INTO iot.farm_daily_summary (${cols.join(', ')}) VALUES ${tuples.join(', ')}
        ON CONFLICT (summary_date, farm_id, farm_name)
        DO UPDATE SET ${updateSet}, updated_at = CURRENT_TIMESTAMP`;
    await pool.query(sql, values);
    await pool.query(
        `INSERT INTO iot.farm_daily_summary_runs (summary_date, farm_count, completed_at)
         VALUES ($1, $2, CURRENT_TIMESTAMP)
         ON CONFLICT (summary_date) DO UPDATE SET farm_count = EXCLUDED.farm_count, completed_at = CURRENT_TIMESTAMP`,
        [targetDate, rows.length],
    );
    return rows.length;
};

/**
 * Generate farm-wise daily summary image.
 * @param {string} dateString  target date (YYYY-MM-DD)
 * @param {{saveOnly?: boolean}} [opts]  saveOnly: persist the daily rollup row
 *        into iot.farm_daily_summary but skip the image render + WhatsApp send.
 *        Used for backfilling the rollup table without re-sending old reports.
 */
export const generateFarmWiseImage = async (dateString, { saveOnly = false } = {}) => {
    try {
        const targetDate = new Date(dateString + 'T00:00:00.000Z').toISOString().split('T')[0];
        const reportDate = formatInTimeZone(new Date(targetDate + 'T12:00:00'), "America/Guayaquil", "dd-MM-yyyy");

        // Step 0: HTTP-fetch each peer's cron-source once. All downstream merges
        // reuse these rows instead of opening DB connections to remote servers.
        console.log(`Fetching daily summary data — local + ${remoteStatsUrls.length} remote source(s)`);
        const remoteCronSources = await fetchAllRemoteCronSources(targetDate);
        for (const r of remoteCronSources) {
            console.log(`  remote ${r._url}: ${r._ok ? 'OK' : 'FAILED'}`);
        }

        // Step 1: timezones first (needed by getRestartsFromPostgres and getFarmWiseData).
        const farmTimezones = await getFarmTimezones(remoteCronSources.map(s => s.farmTimezones || []));

        // Step 2: every other heavy fetch in a single parallel wave.
        const [
            { rows: farmData, deviceList },
            farmFeederData,
            restartsByFarm,
            dispensedRows,
            trendData
        ] = await Promise.all([
            getFarmWiseData(targetDate, remoteCronSources),
            getFarmTotalFeedersFromNeo4j(remoteCronSources.map(s => s.totalFeeders || [])),
            getRestartsFromPostgres(targetDate, farmTimezones, remoteCronSources.map(s => s.restartsByFarm || [])),
            getDispensedFeedByFarmAndDate(targetDate, targetDate, remoteCronSources.map(s => s.dispensedFeed || [])),
            getSystemTrendData(targetDate, remoteCronSources),
        ]);

        if (farmData.length === 0) {
            throw new Error(`No active farm data found for date: ${dateString}`);
        }

        const dispensedByFarmId = {};
        dispensedRows.forEach(row => {
            if (!row.farmId) return;
            dispensedByFarmId[row.farmId] = (dispensedByFarmId[row.farmId] || 0) + (Number(row.totalDispensedFeed) || 0);
        });

        // Merge data
        farmData.forEach(farm => {
            if (farm.farm_name) {
                const metrics = restartsByFarm[farm.farm_name] || {};
                farm.impacted_feeders = metrics.impacted_feeders || 0;
                farm.total_issues_impacted = metrics.total_issues_impacted || 0;
                farm.device_restarts = metrics.device_restarts || 0;
                farm.device_restarts_impacted = metrics.device_restarts_impacted || 0;
                farm.fdc_restarts = metrics.fdc_restarts || 0;
                farm.fdc_restarts_impacted = metrics.fdc_restarts_impacted || 0;
                farm.spinner_current_faults = metrics.spinner_current_faults || 0;
                farm.spinner_current_impacted = metrics.spinner_current_impacted || 0;
                farm.spinner_voltage_faults = metrics.spinner_voltage_faults || 0;
                farm.spinner_voltage_impacted = metrics.spinner_voltage_impacted || 0;
                farm.spinner_communication_faults = metrics.spinner_communication_faults || 0;
                farm.spinner_communication_impacted = metrics.spinner_communication_impacted || 0;
                farm.fdc_comm_faults = metrics.fdc_comm_faults || 0;
                farm.fdc_comm_impacted = metrics.fdc_comm_impacted || 0;
                farm.invalid_configs = metrics.invalid_configs || 0;
                farm.invalid_configs_impacted = metrics.invalid_configs_impacted || 0;
                farm.exceptions = metrics.exceptions || 0;
                farm.exceptions_impacted = metrics.exceptions_impacted || 0;
                farm.watchdogs = metrics.watchdogs || 0;
                farm.watchdogs_impacted = metrics.watchdogs_impacted || 0;
                farm.firmware_uploads = metrics.firmware_uploads || 0;
                farm.firmware_uploads_impacted = metrics.firmware_uploads_impacted || 0;

                // Set total and active from Neo4j
                const neoData = farmFeederData[farm.farm_name];

                if (neoData) {
                    farm.total_feeders = neoData.total;
                    farm.active_feeders = neoData.active;
                } else {
                    farm.total_feeders = farm.total_feeders || 0;
                    farm.active_feeders = 0;
                }

                // Final safety
                farm.total_feeders = Math.max(farm.total_feeders || 0, farm.active_feeders);

                const farmIds = Array.isArray(farm.farm_ids)
                    ? farm.farm_ids
                    : (farm.farm_id ? [farm.farm_id] : []);
                const totalDispensed = farmIds.reduce((sum, farmId) => {
                    return sum + (dispensedByFarmId[farmId] || 0);
                }, 0);
                farm.total_dispensed_feed = roundToTwo(totalDispensed);
            }
        });

        // Persist the merged daily summary for the weekly rollup (best-effort —
        // never let a save failure break the daily report).
        try {
            const saved = await saveDailySummaryToTable(targetDate, farmData, restartsByFarm);
            console.log(`Saved daily summary for ${targetDate}: ${saved} farms → iot.farm_daily_summary`);
        } catch (e) {
            console.error(`Failed to save daily summary table for ${targetDate}: ${e.message}`);
        }

        // Backfill mode: persist only, skip the image render + WhatsApp send.
        if (saveOnly) {
            return { saved: true, date: targetDate, farms: farmData.length };
        }

        // trendData is already populated in the parallel block above.

        let metricsTable = `
            <div class="mb-3 text-center">
                <h4 style="color: #fff; margin-bottom: 5px;">Feeder Issues Summary</h4>
                <div style="color: #ccc; font-size: 14px;">Report Date: ${reportDate}</div>
                <div style="color: #aaa; font-size: 11px; margin-top: 3px;">Each issue cell shows: <b>total events</b> <span style="opacity:0.75;">(distinct devices impacted)</span></div>
            </div>
            <div class="table-responsive mb-4">
                <table class="table table-sm table-bordered" style="color: #fff; border-color: #333;">
                    <thead>
                        <tr>
                            <th rowspan="2" class="align-middle text-center">Farm Name</th>
                            <th rowspan="2" class="align-middle text-center">Total Feeders</th>
                            <th rowspan="2" class="align-middle text-center">Active Feeders</th>
                            <th rowspan="2" class="align-middle text-center">Impacted Feeders</th>
                            <th rowspan="2" class="align-middle text-center">Total Dispensed Feed</th>
                            <th rowspan="2" class="align-middle text-center">Feed/Feeder</th>
                            <th rowspan="2" class="align-middle text-center" style="color:#fff;">Total Issues</th>
                            <th colspan="2" class="text-center">Restarts</th>
                            <th colspan="3" class="text-center">Spinner</th>
                            <th rowspan="2" class="align-middle text-center">FDC Comm Fault</th>
                            <th rowspan="2" class="align-middle text-center">Invalid config</th>
                            <th rowspan="2" class="align-middle text-center">Exception</th>
                            <th rowspan="2" class="align-middle text-center">watch dogs</th>
                            <th rowspan="2" class="align-middle text-center">Firmware Uploads</th>
                        </tr>
                        <tr>
                            <th class="text-center" style="font-size: 9px;">AFC</th>
                            <th class="text-center" style="font-size: 9px;">FDC</th>
                            <th class="text-center" style="font-size: 9px;">Under Current</th>
                            <th class="text-center" style="font-size: 9px;">Under voltage</th>
                            <th class="text-center" style="font-size: 9px;">Comm fault</th>
                        </tr>
                    </thead>
                    <tbody>
        `;

        let totals = {
            total_feeders: 0,
            active_feeders: 0,
            impacted_feeders: 0,
            total_dispensed_feed: 0,
            active_fdcs: 0,
            total_issues_impacted: 0,
            device_restarts: 0, device_restarts_impacted: 0,
            fdc_restarts: 0, fdc_restarts_impacted: 0,
            spinner_current_faults: 0, spinner_current_impacted: 0,
            spinner_voltage_faults: 0, spinner_voltage_impacted: 0,
            spinner_communication_faults: 0, spinner_communication_impacted: 0,
            fdc_comm_faults: 0, fdc_comm_impacted: 0,
            invalid_configs: 0, invalid_configs_impacted: 0,
            exceptions: 0, exceptions_impacted: 0,
            watchdogs: 0, watchdogs_impacted: 0,
            firmware_uploads: 0, firmware_uploads_impacted: 0,
            total_issues: 0
        };

        farmData.forEach((farm, index) => {
            // Skip farms without a valid name
            if (!farm.farm_name || farm.farm_name.trim() === '') {
                return;
            }

            totals.total_feeders += farm.total_feeders;
            totals.active_feeders += farm.active_feeders;
            totals.impacted_feeders += farm.impacted_feeders || 0;
            totals.total_dispensed_feed += farm.total_dispensed_feed || 0;
            totals.active_fdcs += farm.active_fdcs;
            totals.total_issues_impacted += farm.total_issues_impacted || 0;
            totals.device_restarts += farm.device_restarts;
            totals.device_restarts_impacted += farm.device_restarts_impacted || 0;
            totals.fdc_restarts += farm.fdc_restarts;
            totals.fdc_restarts_impacted += farm.fdc_restarts_impacted || 0;
            totals.spinner_current_faults += farm.spinner_current_faults;
            totals.spinner_current_impacted += farm.spinner_current_impacted || 0;
            totals.spinner_voltage_faults += farm.spinner_voltage_faults;
            totals.spinner_voltage_impacted += farm.spinner_voltage_impacted || 0;
            totals.spinner_communication_faults += farm.spinner_communication_faults;
            totals.spinner_communication_impacted += farm.spinner_communication_impacted || 0;
            totals.fdc_comm_faults += farm.fdc_comm_faults;
            totals.fdc_comm_impacted += farm.fdc_comm_impacted || 0;
            totals.invalid_configs += farm.invalid_configs;
            totals.invalid_configs_impacted += farm.invalid_configs_impacted || 0;
            totals.exceptions += farm.exceptions;
            totals.exceptions_impacted += farm.exceptions_impacted || 0;
            totals.watchdogs += farm.watchdogs;
            totals.watchdogs_impacted += farm.watchdogs_impacted || 0;
            totals.firmware_uploads += farm.firmware_uploads || 0;
            totals.firmware_uploads_impacted += farm.firmware_uploads_impacted || 0;

            farm.total_issues = (farm.device_restarts || 0) + (farm.fdc_restarts || 0) +
                (farm.spinner_current_faults || 0) + (farm.spinner_voltage_faults || 0) +
                (farm.spinner_communication_faults || 0) + (farm.fdc_comm_faults || 0) +
                (farm.invalid_configs || 0);

            totals.total_issues += farm.total_issues;

            metricsTable += `
                <tr class="${index % 2 === 0 ? 'row-even' : 'row-odd'}">
                    <td class="fw-bold">${farm.farm_name}</td>
                    <td>${farm.total_feeders}</td>
                    <td>${farm.active_feeders}</td>
                    <td class="${(farm.impacted_feeders || 0) > 0 ? 'fault-cell' : ''}">${farm.impacted_feeders || 0}</td>
                    <td>${formatFeedTonnes(farm.total_dispensed_feed)}</td>
                    <td>${formatAvgFeedPerFeeder(farm.total_dispensed_feed, farm.active_feeders)}</td>
                    <td class="${farm.total_issues > 0 ? 'fault-cell' : ''}" style="border: 2px solid #555 !important;">${farm.total_issues}${farm.total_issues_impacted ? ` <span style="opacity:0.75;font-size:9px;">(${farm.total_issues_impacted})</span>` : ''}</td>
                    <td>${farm.device_restarts}${farm.device_restarts_impacted ? ` <span style="opacity:0.75;font-size:9px;">(${farm.device_restarts_impacted})</span>` : ''}</td>
                    <td>${farm.fdc_restarts}${farm.fdc_restarts_impacted ? ` <span style="opacity:0.75;font-size:9px;">(${farm.fdc_restarts_impacted})</span>` : ''}</td>
                    <td class="${farm.spinner_current_faults > 0 ? 'fault-cell' : ''}">${farm.spinner_current_faults}${farm.spinner_current_impacted ? ` <span style="opacity:0.75;font-size:9px;">(${farm.spinner_current_impacted})</span>` : ''}</td>
                    <td class="${farm.spinner_voltage_faults > 0 ? 'fault-cell' : ''}">${farm.spinner_voltage_faults}${farm.spinner_voltage_impacted ? ` <span style="opacity:0.75;font-size:9px;">(${farm.spinner_voltage_impacted})</span>` : ''}</td>
                    <td class="${farm.spinner_communication_faults > 0 ? 'fault-cell' : ''}">${farm.spinner_communication_faults}${farm.spinner_communication_impacted ? ` <span style="opacity:0.75;font-size:9px;">(${farm.spinner_communication_impacted})</span>` : ''}</td>
                    <td class="${farm.fdc_comm_faults > 0 ? 'fault-cell' : ''}">${farm.fdc_comm_faults}${farm.fdc_comm_impacted ? ` <span style="opacity:0.75;font-size:9px;">(${farm.fdc_comm_impacted})</span>` : ''}</td>
                    <td class="${farm.invalid_configs > 0 ? 'fault-cell' : ''}">${farm.invalid_configs}${farm.invalid_configs_impacted ? ` <span style="opacity:0.75;font-size:9px;">(${farm.invalid_configs_impacted})</span>` : ''}</td>
                    <td class="${farm.exceptions > 0 ? 'fault-cell' : ''}">${farm.exceptions}${farm.exceptions_impacted ? ` <span style="opacity:0.75;font-size:9px;">(${farm.exceptions_impacted})</span>` : ''}</td>
                    <td class="${farm.watchdogs > 0 ? 'fault-cell' : ''}">${farm.watchdogs}${farm.watchdogs_impacted ? ` <span style="opacity:0.75;font-size:9px;">(${farm.watchdogs_impacted})</span>` : ''}</td>
                    <td class="${(farm.firmware_uploads || 0) > 0 ? 'fault-cell' : ''}">${farm.firmware_uploads || 0}${farm.firmware_uploads_impacted ? ` <span style="opacity:0.75;font-size:9px;">(${farm.firmware_uploads_impacted})</span>` : ''}</td>
                </tr>
            `;
        });

        // Pre-calculate Total Issues for Trend Data
        trendData.forEach(d => {
            d.total_issues = (d.afc_restarts || 0) + (d.fdc_restarts || 0) +
                (d.spinner_current_faults || 0) + (d.spinner_voltage_faults || 0) +
                (d.spinner_communication_faults || 0) + (d.fdc_comm_faults || 0) +
                (d.invalid_configs || 0);
        });

        // Create Combined Chart with Dual Y-Axes using 100% distinct unique colors
        const datasets = [
            { label: 'Total Feeders', data: trendData.map(d => d.active_feeders), borderColor: '#ff0000', yAxisID: 'y2', pointStyle: 'rect' },     // Red
            { label: 'Active Feeders', data: trendData.map(d => d.active_fdcs), borderColor: '#800080', yAxisID: 'y2', pointStyle: 'rect' },        // Purple
            { label: 'Total Dispensed Feed', data: trendData.map(d => d.total_dispensed_feed || 0), borderColor: '#7fff00', yAxisID: 'y3', pointStyle: 'rect' }, // Chartreuse
            { label: 'Total Issues', data: trendData.map(d => d.total_issues), borderColor: '#ffffff', yAxisID: 'y2', pointStyle: 'rect', borderWidth: 3 },   // White (thicker)
            { label: 'AFC Res', data: trendData.map(d => d.afc_restarts || 0), borderColor: '#1e90ff', yAxisID: 'y1', pointStyle: 'rect' },   // DodgerBlue
            { label: 'FDC Res', data: trendData.map(d => d.fdc_restarts), borderColor: '#00ffff', yAxisID: 'y1', pointStyle: 'rect' },    // Cyan
            { label: 'Spin Cur', data: trendData.map(d => d.spinner_current_faults), borderColor: '#ff8c00', yAxisID: 'y2', pointStyle: 'rect' }, // DarkOrange
            { label: 'Spin Vol', data: trendData.map(d => d.spinner_voltage_faults), borderColor: '#ff69b4', yAxisID: 'y2', pointStyle: 'rect' }, // HotPink
            { label: 'Spin Com', data: trendData.map(d => d.spinner_communication_faults), borderColor: '#32cd32', yAxisID: 'y2', pointStyle: 'rect' }, // LimeGreen
            { label: 'FDC Com', data: trendData.map(d => d.fdc_comm_faults || 0), borderColor: '#dda0dd', yAxisID: 'y2', pointStyle: 'rect' }, // Plum
            { label: 'Invalid Config', data: trendData.map(d => d.invalid_configs), borderColor: '#ffd700', yAxisID: 'y2', pointStyle: 'rect' },  // Gold
            { label: 'Exception', data: trendData.map(d => d.exceptions), borderColor: '#8b4513', yAxisID: 'y2', pointStyle: 'rect' },       // SaddleBrown
            { label: 'Watchdog', data: trendData.map(d => d.watchdogs), borderColor: '#00fa9a', yAxisID: 'y2', pointStyle: 'rect' },       // MediumSpringGreen
            { label: 'FW Upload', data: trendData.map(d => d.firmware_uploads || 0), borderColor: '#e040fb', yAxisID: 'y2', pointStyle: 'rect' }  // Purple/Magenta
        ];

        const combinedChartConfig = {
            type: 'line',
            data: {
                labels: trendData.map(d => d.displayDate),
                datasets: datasets.map(ds => ({
                    label: ds.label,
                    data: ds.data,
                    borderColor: ds.borderColor,
                    backgroundColor: 'transparent',
                    fill: false,
                    pointRadius: 4,
                    pointHoverRadius: 6,
                    pointStyle: ds.pointStyle,
                    borderWidth: 2,
                    yAxisID: ds.yAxisID
                }))
            },
            options: {
                title: { display: true, text: `15 - Day Trend - ${reportDate} `, fontColor: '#fff', fontSize: 16 },
                legend: {
                    position: 'bottom',
                    labels: {
                        fontColor: '#fff',
                        fontSize: 10,
                        usePointStyle: true,
                        padding: 15
                    }
                },
                scales: {
                    yAxes: [
                        {
                            id: 'y1',
                            position: 'left',
                            gridLines: { display: false },
                            ticks: { fontColor: '#ff1744', beginAtZero: true, fontSize: 10 },
                            scaleLabel: { display: false }
                        },
                        {
                            id: 'y2',
                            position: 'right',
                            gridLines: { display: false },
                            ticks: { fontColor: '#00e5ff', beginAtZero: true, fontSize: 10 },
                            scaleLabel: { display: false }
                        },
                        {
                            id: 'y3',
                            position: 'left',
                            offset: true,
                            gridLines: { display: false },
                            ticks: { fontColor: '#7fff00', beginAtZero: true, fontSize: 10 },
                            scaleLabel: { display: false }
                        }
                    ],
                    xAxes: [{ gridLines: { display: false }, ticks: { fontColor: '#aaa', fontSize: 9 } }]
                }
            }
        };

        const combinedChartUrl = `https://quickchart.io/chart?c=${encodeURIComponent(JSON.stringify(combinedChartConfig))}&bkg=transparent&w=1000&h=500`;

        // Disable local download to keep HTML payload small (fix 413 error)
        let chartImgSrc = combinedChartUrl;
        /*
        try {
            // console.log("📉 Downloading chart image locally to embed...");
            const chartRes = await fetch(combinedChartUrl);
            if (chartRes.ok) {
                const chartBuffer = await chartRes.arrayBuffer();
                const chartBase64 = Buffer.from(chartBuffer).toString('base64');
                chartImgSrc = `data:image/png;base64,${chartBase64}`;
                // console.log("✅ Chart image downloaded and embedded as Base64.");
            } else {
                console.warn(`⚠️ Failed to download chart: ${chartRes.statusText}`);
            }
        } catch (e) {
            console.error("❌ Failed to download chart image locally:", e);
        }
        */

        metricsTable += `
                <tr class="total-row">
                    <td class="fw-bold">TOTAL</td>
                    <td>${totals.total_feeders}</td>
                    <td>${totals.active_feeders}</td>
                    <td>${totals.impacted_feeders}</td>
                    <td>${formatFeedTonnes(totals.total_dispensed_feed)}</td>
                    <td>${formatAvgFeedPerFeeder(totals.total_dispensed_feed, totals.active_feeders)}</td>
                    <td>${totals.total_issues}${totals.total_issues_impacted ? ` <span style="opacity:0.75;font-size:9px;">(${totals.total_issues_impacted})</span>` : ''}</td>
                    <td>${totals.device_restarts}${totals.device_restarts_impacted ? ` <span style="opacity:0.75;font-size:9px;">(${totals.device_restarts_impacted})</span>` : ''}</td>
                    <td>${totals.fdc_restarts}${totals.fdc_restarts_impacted ? ` <span style="opacity:0.75;font-size:9px;">(${totals.fdc_restarts_impacted})</span>` : ''}</td>
                    <td>${totals.spinner_current_faults}${totals.spinner_current_impacted ? ` <span style="opacity:0.75;font-size:9px;">(${totals.spinner_current_impacted})</span>` : ''}</td>
                    <td>${totals.spinner_voltage_faults}${totals.spinner_voltage_impacted ? ` <span style="opacity:0.75;font-size:9px;">(${totals.spinner_voltage_impacted})</span>` : ''}</td>
                    <td>${totals.spinner_communication_faults}${totals.spinner_communication_impacted ? ` <span style="opacity:0.75;font-size:9px;">(${totals.spinner_communication_impacted})</span>` : ''}</td>
                    <td>${totals.fdc_comm_faults}${totals.fdc_comm_impacted ? ` <span style="opacity:0.75;font-size:9px;">(${totals.fdc_comm_impacted})</span>` : ''}</td>
                    <td>${totals.invalid_configs}${totals.invalid_configs_impacted ? ` <span style="opacity:0.75;font-size:9px;">(${totals.invalid_configs_impacted})</span>` : ''}</td>
                    <td>${totals.exceptions}${totals.exceptions_impacted ? ` <span style="opacity:0.75;font-size:9px;">(${totals.exceptions_impacted})</span>` : ''}</td>
                    <td>${totals.watchdogs}${totals.watchdogs_impacted ? ` <span style="opacity:0.75;font-size:9px;">(${totals.watchdogs_impacted})</span>` : ''}</td>
                    <td>${totals.firmware_uploads}${totals.firmware_uploads_impacted ? ` <span style="opacity:0.75;font-size:9px;">(${totals.firmware_uploads_impacted})</span>` : ''}</td>
                </tr>
            </tbody>
        </table>
    </div>
        `;

        const html = `<!DOCTYPE html>
        <html lang="en">
        <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css">
            <style>
                body { background-color: #121212; color: #e0e0e0; padding: 15px; font-family: 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; }
                .table { color: #fff !important; border-color: #444 !important; }
                .table th { background-color: #252525 !important; color: #bbb !important; border: 1px solid #444 !important; text-transform: uppercase; font-size: 10px; padding: 8px; text-align: center; }
                .table td { font-size: 10px; padding: 6px 8px !important; border: 1px solid #444 !important; text-align: center; vertical-align: middle; }
                .row-even td { background-color: #161616 !important; color: #eee !important; }
                .row-odd td { background-color: #2a2a2a !important; color: #eee !important; }
                .total-row td { background-color: #cfe2ff !important; color: #000000 !important; font-weight: bold; }
                .table td.fault-cell { background-color: #8b0000 !important; color: #fff !important; font-weight: bold; }
                .chart-container { background-color: #1e1e1e; padding: 15px; border-radius: 8px; border: 1px solid #333; margin-top: 10px; text-align: center; }
                .chart-img { width: 100%; max-width: 1000px; height: auto; }
                h4 { color: #fff; margin-bottom: 5px; font-weight: 500; font-size: 18px; text-align: center; }
            </style>
        </head>
        <body>
            <div class="container-fluid">
                <h4>Feeder Issues Summary(last 15days - ${reportDate})</h4>
                
                <div class="chart-container">
                    <img src="${chartImgSrc}" class="chart-img">
                </div>

                <div style="margin-top: 20px;">
                    ${metricsTable}
                </div>
            </div>
        </body>
        </html>`;

        const sanitizedReportDate = reportDate.replace(/\//g, '-');
        const destinationPath = `daily-summary/farm-wise-${dateString}-${sanitizedReportDate}.png`;
        let imageUrl = "";
        let retryCount = 0;
        const maxRetries = 3;

        while (retryCount < maxRetries && !imageUrl) {
            try {
                const response = await fetch('https://traceability-reports.aquaexchange.com/api/convert-html-to-image?format=png', {
                    method: 'POST',
                    body: JSON.stringify({ html: html }),
                    headers: { 'Content-Type': 'application/json' }
                });

                if (response.ok) {
                    const data = await response.json();
                    if (data.dataUrl) {
                        imageUrl = data.dataUrl.split(',')[1];
                    }
                } else {
                    console.error(`Retry ${retryCount + 1}: API returned ${response.status}`);
                    retryCount++;
                    if (retryCount < maxRetries) await new Promise(r => setTimeout(r, 2000));
                }
            } catch (error) {
                console.error(`Retry ${retryCount + 1}: Network error:`, error.message);
                retryCount++;
                if (retryCount < maxRetries) await new Promise(r => setTimeout(r, 2000));
            }
        }

        if (!imageUrl) {
            console.error(`❌ Cloud image generation failed.`);
        }

        // console.log(`✅ Farm-wise image for ${dateString} generated successfully!`);
        // console.log(`📊 Total Farms: ${farmData.length}`);
        // console.log(`📊 Totals:`, totals);
        // console.log(`🔗 Image Base64 generated (length: ${imageUrl?.length || 0})`);

        // Send WhatsApp using direct Periskope API. Body wrapped in ``` to force monospace rendering
        // so the right-side parentheticals (distinct devices) stay aligned.
        const pctOfActive = (n) => totals.active_feeders > 0 ? `${((n / totals.active_feeders) * 100).toFixed(1)}%` : '0%';
        const visualWidth = (s) => {
            let w = 0;
            for (const ch of s) {
                const cp = ch.codePointAt(0);
                w += (cp > 0x2000) ? 2 : 1;
            }
            return w;
        };
        const ALIGN_COL = 38;
        const row = (left, right) => {
            if (!right) return left;
            const padLen = Math.max(2, ALIGN_COL - visualWidth(left));
            return `${left}${' '.repeat(padLen)}${right}`;
        };
        const dev = (n) => n ? `(${n} devices)` : '';

        const whatsappMessage = `\`\`\`
📅 Report Date: ${reportDate}

🔴 Total Feeders: ${totals.total_feeders} / Active: ${totals.active_feeders}
${row(`🛠 Impacted Feeders: ${totals.impacted_feeders}`, `(${pctOfActive(totals.impacted_feeders)} of active)`)}
🟢 Total Dispensed Feed: ${formatFeedTonnes(totals.total_dispensed_feed)}

${row(`⚪ Total Issues: ${totals.total_issues}`, dev(totals.total_issues_impacted))}
${row(`🔵 AFC Restarts: ${totals.device_restarts}`, dev(totals.device_restarts_impacted))}
${row(`🔵 FDC Restarts: ${totals.fdc_restarts}`, dev(totals.fdc_restarts_impacted))}
${row(`🟠 Spinner Under Current: ${totals.spinner_current_faults}`, dev(totals.spinner_current_impacted))}
${row(`🟤 Spinner Under Voltage: ${totals.spinner_voltage_faults}`, dev(totals.spinner_voltage_impacted))}
${row(`🟢 Spinner Comm Fault: ${totals.spinner_communication_faults}`, dev(totals.spinner_communication_impacted))}
${row(`🟣 FDC Comm Fault: ${totals.fdc_comm_faults}`, dev(totals.fdc_comm_impacted))}
${row(`🔴 Invalid Config: ${totals.invalid_configs}`, dev(totals.invalid_configs_impacted))}
${row(`🔵 Exceptions: ${totals.exceptions}`, dev(totals.exceptions_impacted))}
${row(`🟡 Watchdogs: ${totals.watchdogs}`, dev(totals.watchdogs_impacted))}
${row(`🟣 Firmware Uploads: ${totals.firmware_uploads}`, dev(totals.firmware_uploads_impacted))}
\`\`\`

📊 Feeder Issues Summary(${reportDate})`;

        // Recipients
        const fallbackRecipients = ["918374686110@c.us"];
        const recipients = process.env.DAILY_SUMMARY_GROUP_PHONE_NUMBERS?.split(',') || fallbackRecipients;
        // console.log(`📡 Sending to recipients: ${recipients.join(', ')}`);

        const chatIds = recipients.map((chatId) => {
            const trimmed = String(chatId).trim();
            return trimmed.includes('@') ? trimmed : `${trimmed}@c.us`;
        });

        // Queued rather than sent here: the consumer spaces sends out per WhatsApp
        // number, so a multi-recipient summary no longer hits Periskope at once.
        const results = await enqueueWhatsAppMessages(chatIds, {
            provider: 'periskope',
            message: whatsappMessage,
            media: imageUrl ? {
                type: "image",
                url: "",
                filedata: imageUrl,
                filename: `daily_summary_${reportDate.replace(/\//g, '-')}.png`
            } : null,
            phone: process.env.PERISKCOPE_NUMBER,
            apiKey: process.env.PERISKCOPE_API_KEY,
            source: 'farm-wise-daily-summary'
        });

        const failed = results.filter(r => !r.queued);
        if (failed.length) {
            console.error(`Periskope farm-wise-daily: ${failed.length}/${results.length} not queued (${failed.map(f => f.reason).join('; ')})`);
        }

        return imageUrl;

    } catch (error) {
        console.error('❌ Failed to generate farm-wise image:', error);
        throw error;
    }
};

// Generate for specific date (change date as needed)
const yesterday = new Date();
// yesterday.setDate(yesterday.getDate() - 1);
// const dateString = yesterday.toISOString().split('T')[0];
// generateFarmWiseImage(dateString)
//     .then(url => {
//         console.log('\n🎉 Success! Farm-wise Image URL:');
//         process.exit(0);
//     })
//     .catch(err => {
//         console.error('\n💥 Error:', err.message);
//         process.exit(1);
//     });
