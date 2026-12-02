// GET /api/stats/farm-wise-summary
//
// Same data the cron at workers/cron/farm-wise-daily-summary.js fetches,
// returned as JSON. Each dashboard server computes its own farms from its own
// local PG / Neo4j. To get a global view, list peer servers in .env:
//
//   REMOTE_STATS_SERVERS=http://35.207.236.41:3000,http://34.14.172.240:3000
//
// The endpoint:
//   1. Computes the local slice from this server's PG/Neo4j.
//   2. If REMOTE_STATS_SERVERS is set and ?aggregate is not "false", it
//      HTTP-calls /api/stats/farm-wise-summary?aggregate=false on each peer
//      and concatenates the `farms[]` arrays.
//
// Loop safety: peer calls pass `aggregate=false` so peers don't re-fan-out.

import express from 'express';
import fetch from 'node-fetch';
import {
    localStatsPool   as pool,
    localStatsDriver as driver,
    localStatsSource,
    remoteStatsUrls,
} from '../interfaces/db/stats-pools.js';
import { logger } from '../interfaces/logger.js';

const { Router } = express;
export const farmWiseStatsRouter = Router();

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const REMOTE_TIMEOUT_MS = 30_000;

const EXCLUDED_STAT_FARM_IDS = (process.env.EXCLUDED_STAT_FARM_IDS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

const roundToTwo = (v) => Math.round((Number(v) || 0) * 100) / 100;
const todayUtc = () => new Date().toISOString().slice(0, 10);

// ────────────────────────────────────────────────────────────────────────────
// Local fetchers — all hit `pool` / `driver` only.
// ────────────────────────────────────────────────────────────────────────────
const getDispensedFeedByFarm = async (date, activeFarmIds) => {
    const query = `
        WITH aggregated_data AS (
            SELECT farm_id, pond_id, date, mode, slot_id,
                   SUM(dispensed_feed) AS total_dispensed
            FROM iot.feeder_readings_timewise_agg_sync
            WHERE farm_id = ANY($1::text[])
              AND date = $2::date
              AND mode IN ('checktray', 'hydrophone', 'schedule')
            GROUP BY farm_id, pond_id, date, mode, slot_id
        ),
        pond_day_totals AS (
            SELECT farm_id, SUM(total_dispensed) AS pond_dispensed_feed
            FROM aggregated_data GROUP BY farm_id, pond_id, date
        )
        SELECT farm_id AS "farmId",
               SUM(pond_dispensed_feed)::float8 AS "totalDispensedFeed"
        FROM pond_day_totals
        GROUP BY farm_id
    `;
    const out = {};
    try {
        const res = await pool.query(query, [activeFarmIds, date]);
        for (const r of res.rows) {
            if (!r.farmId) continue;
            out[r.farmId] = (out[r.farmId] || 0) + (Number(r.totalDispensedFeed) || 0);
        }
    } catch (err) {
        logger.error(`stats dispensed-feed query failed: ${err.message}`);
    }
    return out;
};

const defaultRestartMetrics = () => ({
    impacted_feeders: 0, total_issues_impacted: 0,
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
});

const getRestartsByFarm = async (targetDate, farmTimezones, activeFarmIds) => {
    let tzCase = 'CASE ';
    Object.entries(farmTimezones).forEach(([fid, tz]) => {
        tzCase += `WHEN ma.farm_id = '${fid}' THEN '${tz}' `;
    });
    tzCase += `ELSE 'America/Guayaquil' END`;

    const query = `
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
            COUNT(DISTINCT device_id) FILTER (WHERE category = 'Firmware Upload' OR sub_category = 'Firmware Upload') as firmware_uploads_impacted
        FROM bo.monitoring_alerts ma
        WHERE DATE(fault_occurred_at AT TIME ZONE (${tzCase})) = $1::date
          AND farm_name IS NOT NULL AND farm_name != ''
          AND farm_name NOT ILIKE '%testing%'
          AND farm_name NOT ILIKE '%Marfrisco%'
          AND farm_name != 'COE'
          AND farm_id = ANY($2::text[])
        GROUP BY farm_name
    `;
    const out = {};
    const keys = Object.keys(defaultRestartMetrics());
    try {
        const res = await pool.query(query, [targetDate, activeFarmIds]);
        for (const row of res.rows) {
            const farm = row.farm_name;
            if (!out[farm]) out[farm] = defaultRestartMetrics();
            for (const k of keys) out[farm][k] += parseInt(row[k]) || 0;
        }
    } catch (err) {
        logger.error(`stats restarts query failed: ${err.message}`);
    }
    return out;
};

// Single Neo4j round trip for everything the rest of this module needs about
// active farms: timezone (keyed by farmId, for the Postgres tz CASE strings),
// feeder/active-feeder counts (keyed by farmName), and the active farm-id list
// used to scope every Postgres query below to ACTIVE farms only.
//
// The FeederLocation->Feeder hop is a required MATCH, not OPTIONAL: a farm
// with zero locations that carry a real Feeder (valid-MAC deviceId) produces
// no row at all, so it's absent from farmTimezones/activeFarmIds too and gets
// excluded from every downstream Postgres query, not just the feeder count.
const getActiveFarmGraphData = async () => {
    const farmTimezones = {};
    const totalFeedersByFarm = {};
    const activeFarmIds = [];
    const session = driver.session();
    try {
        // Sector -> Pond -> (Zone ->) FeederLocation -> Feeder is the actual fixed
        // hierarchy (see scripts/reports/lib/omarsa-feeder-data.js and
        // workers/cron/check-inactive-devices.js) — a FeederLocation hangs directly
        // off a Pond, or off a Zone under that Pond, never anything deeper/other.
        // Farm->Sector->Pond is matched once; only the Pond->FeederLocation step
        // (direct, or via Zone) branches, via a correlated CALL subquery, so that
        // shared prefix isn't re-traversed per branch the way two full top-to-bottom
        // UNION ALL MATCHes would.
        const result = await session.run(`
            MATCH (f:Farm {status: 'ACTIVE'})-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
            WHERE NOT f.id IN $excludedFarmIds
            CALL {
                WITH p
                MATCH (p)-[:POND_CONTAINS]->(fl:FeederLocation)
                RETURN fl
                UNION ALL
                WITH p
                MATCH (p)-[:POND_CONTAINS]->(:Zone)-[:ZONE_CONTAINS]->(fl:FeederLocation)
                RETURN fl
            }
            MATCH (fl)-[:HAS]->(fe:Feeder)
            WHERE fe.deviceId =~ '^([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$|^[0-9a-fA-F]{12}$'
            RETURN f.id AS farmId, f.name AS farmName, f.timezone AS timezone,
                   count(DISTINCT fl.id) AS total,
                   count(DISTINCT CASE WHEN fl.status IS NULL OR fl.status <> 'Inactive' THEN fl.id END) AS active
        `, { excludedFarmIds: EXCLUDED_STAT_FARM_IDS });
        for (const r of result.records) {
            const farmId   = r.get('farmId');
            const farmName = r.get('farmName');
            if (farmId) {
                farmTimezones[farmId] = r.get('timezone') || 'America/Guayaquil';
                activeFarmIds.push(farmId);
            }
            if (farmName) {
                totalFeedersByFarm[farmName] = {
                    total:  r.get('total').toNumber(),
                    active: r.get('active').toNumber(),
                };
            }
        }
    } catch (err) {
        logger.error(`stats farm-graph cypher failed: ${err.message}`);
    } finally {
        await session.close();
    }
    return { farmTimezones, totalFeedersByFarm, activeFarmIds };
};

const getFarmWiseData = async (targetDate, farmTimezones, activeFarmIds) => {
    let caseStatement = 'CASE ';
    Object.entries(farmTimezones).forEach(([fid, tz]) => {
        caseStatement += `WHEN dfm.farm_id = '${fid}' THEN '${tz}' `;
    });
    caseStatement += `ELSE 'America/Guayaquil' END`;

    const query = `
        WITH date_series AS (SELECT $1::date AS day),
        device_farm_mapping AS (
            SELECT DISTINCT
                dul.device_id, dul.device_type,
                COALESCE(NULLIF(ma.farm_id, ''),   NULLIF(dul.farm_id, ''))   as farm_id,
                COALESCE(NULLIF(ma.farm_name, ''), NULLIF(dul.farm_name, '')) as farm_name
            FROM dc.device_uptime_log dul
            LEFT JOIN bo.monitoring_alerts ma ON dul.device_id = ma.device_id
            WHERE (dul.device_type ILIKE '%feeder%' OR dul.device_type ILIKE '%fdc%')
              AND COALESCE(NULLIF(ma.farm_id, ''), NULLIF(dul.farm_id, '')) = ANY($2::text[])
        ),
        daily_status AS (
            SELECT dfm.device_id, dfm.device_type, dfm.farm_id, dfm.farm_name, ds.day,
                CASE WHEN EXISTS (
                    SELECT 1 FROM dc.device_uptime_log dul2
                    WHERE dul2.device_id = dfm.device_id
                      AND (
                            (DATE(dul2.online_from AT TIME ZONE (${caseStatement})) <= ds.day AND (dul2.online_to IS NULL OR DATE(dul2.online_to AT TIME ZONE (${caseStatement})) >= ds.day))
                         OR (DATE(dul2.online_from AT TIME ZONE (${caseStatement})) = ds.day)
                         OR (DATE(dul2.online_to   AT TIME ZONE (${caseStatement})) = ds.day)
                      )
                ) THEN true ELSE false END as was_online
            FROM device_farm_mapping dfm CROSS JOIN date_series ds
        ),
        active_devices_list AS (
            SELECT device_id, device_type, farm_id, farm_name, day
            FROM daily_status WHERE was_online = true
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
                AND DATE(ma.fault_occurred_at AT TIME ZONE (${caseStatement.replace(/dfm\.farm_id/g, 'adl.farm_id')})) = adl.day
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
    `;
    try {
        const res = await pool.query(query, [targetDate, activeFarmIds]);
        return res.rows;
    } catch (err) {
        logger.error(`stats farm-wise query failed: ${err.message}`);
        return [];
    }
};

// ────────────────────────────────────────────────────────────────────────────
// Build the local "farms" array — same shape that remote peers also return.
// ────────────────────────────────────────────────────────────────────────────
const buildLocalFarms = async (date) => {
    const { farmTimezones, totalFeedersByFarm, activeFarmIds } = await getActiveFarmGraphData();

    const [farmRows, restartsByFarm, dispensedByFarmId] = await Promise.all([
        getFarmWiseData(date, farmTimezones, activeFarmIds),
        getRestartsByFarm(date, farmTimezones, activeFarmIds),
        getDispensedFeedByFarm(date, activeFarmIds),
    ]);

    return farmRows.map(farm => {
        const metrics = restartsByFarm[farm.farm_name] || defaultRestartMetrics();
        const neoData = totalFeedersByFarm[farm.farm_name] || { total: 0, active: 0 };
        const dispensed = farm.farm_id ? (dispensedByFarmId[farm.farm_id] || 0) : 0;
        return {
            source:   localStatsSource.label,
            farmId:   farm.farm_id,
            farmName: farm.farm_name,

            totalFeeders:  Math.max(neoData.total || 0, neoData.active || 0, farm.active_feeders || 0),
            activeFeeders: neoData.active || 0,

            impactedFeeders:           metrics.impacted_feeders,
            totalIssuesImpacted:       metrics.total_issues_impacted,

            deviceRestarts:            metrics.device_restarts,
            deviceRestartsImpacted:    metrics.device_restarts_impacted,
            fdcRestarts:               metrics.fdc_restarts,
            fdcRestartsImpacted:       metrics.fdc_restarts_impacted,

            spinnerCurrentFaults:         metrics.spinner_current_faults,
            spinnerCurrentImpacted:       metrics.spinner_current_impacted,
            spinnerVoltageFaults:         metrics.spinner_voltage_faults,
            spinnerVoltageImpacted:       metrics.spinner_voltage_impacted,
            spinnerCommunicationFaults:   metrics.spinner_communication_faults,
            spinnerCommunicationImpacted: metrics.spinner_communication_impacted,

            fdcCommFaults:           metrics.fdc_comm_faults,
            fdcCommImpacted:         metrics.fdc_comm_impacted,
            invalidConfigs:          metrics.invalid_configs,
            invalidConfigsImpacted:  metrics.invalid_configs_impacted,
            exceptions:              metrics.exceptions,
            exceptionsImpacted:      metrics.exceptions_impacted,
            watchdogs:               metrics.watchdogs,
            watchdogsImpacted:       metrics.watchdogs_impacted,
            firmwareUploads:         metrics.firmware_uploads,
            firmwareUploadsImpacted: metrics.firmware_uploads_impacted,

            totalDispensedFeed:      roundToTwo(dispensed),
        };
    });
};

// ────────────────────────────────────────────────────────────────────────────
// Fetch /api/stats/farm-wise-summary from a peer with aggregate=false.
// ────────────────────────────────────────────────────────────────────────────
const fetchRemoteFarms = async (baseUrl, date) => {
    const url = `${baseUrl.replace(/\/+$/, '')}/api/stats/farm-wise-summary?aggregate=false&date=${encodeURIComponent(date)}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REMOTE_TIMEOUT_MS);
    try {
        const r = await fetch(url, { signal: ctrl.signal, headers: { 'Accept': 'application/json' } });
        if (!r.ok) {
            const text = await r.text().catch(() => '');
            return { url, ok: false, error: `HTTP ${r.status} ${text.slice(0, 200)}` };
        }
        const data = await r.json();
        const farms = Array.isArray(data?.farms) ? data.farms.map(f => ({ ...f, source: f.source || url })) : [];
        return { url, ok: true, farms };
    } catch (err) {
        return { url, ok: false, error: err.message };
    } finally {
        clearTimeout(timer);
    }
};

// ────────────────────────────────────────────────────────────────────────────
// Handler
// ────────────────────────────────────────────────────────────────────────────
const getFarmWiseSummary = async (req, res) => {
    try {
        const date = ISO_DATE.test(req.query?.date || '') ? req.query.date : todayUtc();
        const aggregate = String(req.query?.aggregate ?? 'true').toLowerCase() !== 'false';

        const sources = [{ ...localStatsSource, ok: true }];

        // Compute local + remote in parallel.
        const tasks = [buildLocalFarms(date)];
        if (aggregate && remoteStatsUrls.length) {
            for (const url of remoteStatsUrls) tasks.push(fetchRemoteFarms(url, date));
        }
        const results = await Promise.all(tasks);

        const localFarms = results[0];
        const farms = [...localFarms];

        for (let i = 1; i < results.length; i++) {
            const r = results[i];
            sources.push({ label: r.url, ok: r.ok, ...(r.ok ? {} : { error: r.error }) });
            if (r.ok) farms.push(...r.farms);
        }

        farms.sort((a, b) => (a.farmName || '').localeCompare(b.farmName || ''));

        return res.status(200).json({
            status: 'success',
            date,
            aggregate,
            sources,
            farms,
        });
    } catch (err) {
        logger.error(`getFarmWiseSummary failed: ${err.message}`);
        return res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
};

farmWiseStatsRouter.get('/farm-wise-summary', getFarmWiseSummary);
