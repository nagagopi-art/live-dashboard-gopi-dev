// GET /api/stats/cron-source-weekly?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD
//
// Same idea as /api/stats/cron-source but for the weekly cron's date-range
// queries. Returns the raw per-server row arrays that workers/cron/
// farm-wise-weekly-summary.js merges. Trend queries use endDate as anchor.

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
export const cronSourceWeeklyRouter = Router();

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const filterByFarmName = (rows, key) =>
    (rows || []).filter(r => !isExcludedFarm(r[key]));

const todayUtc = () => new Date().toISOString().slice(0, 10);

const safe = async (sql, params, label) => {
    try {
        const r = await pool.query(sql, params);
        return r.rows;
    } catch (err) {
        logger.error(`cron-source-weekly ${label} query failed: ${err.message}`);
        return [];
    }
};

const cypher = async (q, label) => {
    const session = driver.session();
    try {
        return (await session.run(q)).records;
    } catch (err) {
        logger.error(`cron-source-weekly ${label} cypher failed: ${err.message}`);
        return [];
    } finally {
        await session.close();
    }
};

// farmTimezones: shared between daily/weekly (no date params).
const queryFarmTimezones = async () => {
    const records = await cypher(`MATCH (f:Farm) RETURN f.id as farmId, f.timezone as timezone`, 'farmTimezones');
    return records.map(r => ({ farmId: r.get('farmId'), timezone: r.get('timezone') || 'America/Guayaquil' }));
};

// totalFeeders from Neo4j — same cypher as daily.
const queryTotalFeeders = async () => {
    const records = await cypher(`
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
        farmName:   r.get('farmName'),
        locationId: r.get('locationId'),
        status:     r.get('status'),
        deviceId:   r.get('deviceId'),
        devStatus:  r.get('devStatus'),
    }));
};

// Dispensed feed by farm and date — date range.
const queryDispensedFeed = async (startDate, endDate) => safe(`
    WITH aggregated_data AS (
        SELECT farm_id, pond_id, date, mode, slot_id, SUM(dispensed_feed) AS total_dispensed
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
    FROM pond_day_totals GROUP BY farm_id, date ORDER BY date, farm_id
`, [startDate, endDate], 'dispensedFeed');

// Restarts breakdown for date range with timezone awareness.
const queryRestartsByFarm = async (startDate, endDate, farmTimezones) => {
    let tzCase = 'CASE ';
    Object.entries(farmTimezones).forEach(([fid, tz]) => {
        tzCase += `WHEN ma.farm_id = '${fid}' THEN '${tz}' `;
    });
    tzCase += `ELSE 'America/Guayaquil' END`;

    return safe(`
        SELECT farm_name,
            COUNT(DISTINCT device_id) FILTER (WHERE
                (sub_category ILIKE '%Spinner Motor%Current%' OR (sensor_type ILIKE '%spinner%' AND sub_category ILIKE '%Current%'))
                OR (sub_category ILIKE '%Spinner Motor%Under Voltage%' OR (sensor_type ILIKE '%spinner%' AND sub_category ILIKE '%Under Voltage%'))
                OR (sub_category ILIKE '%Spinner%Comm%Fault%' OR (sensor_type ILIKE '%spinner%' AND sub_category ILIKE '%Communication%'))
                OR (category = 'FDS' AND sub_category ILIKE '%Communication%')
                OR sub_category ILIKE '%Invalid configuration%'
                OR sub_category ILIKE '%Exception%'
                OR sub_category ILIKE '%Watchdog%'
            ) as total_issues_impacted,
            COUNT(*) FILTER (WHERE category = 'Device Reboot' AND sub_category NOT ILIKE '%Watchdog%' AND sub_category NOT ILIKE '%Exception%') as device_restarts,
            COUNT(*) FILTER (WHERE sub_category = 'Controller Restart') as fdc_restarts,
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
            COUNT(*) FILTER (WHERE category = 'Firmware Upload' OR sub_category = 'Firmware Upload') as firmware_uploads
        FROM bo.monitoring_alerts ma
        WHERE DATE(fault_occurred_at AT TIME ZONE (${tzCase})) BETWEEN $1::date AND $2::date
          AND farm_name IS NOT NULL AND farm_name != ''
          AND farm_name NOT ILIKE '%testing%'
          AND farm_name NOT ILIKE '%Marfrisco%'
          AND farm_name != 'COE'
        GROUP BY farm_name
    `, [startDate, endDate], 'restartsByFarm');
};

// Farm-wise per-range metrics. Same structure as weekly cron's query.
const queryFarmWise = async (startDate, endDate, farmTimezones) => {
    let caseStatement = 'CASE ';
    Object.entries(farmTimezones).forEach(([fid, tz]) => {
        caseStatement += `WHEN dfm.farm_id = '${fid}' THEN '${tz}' `;
    });
    caseStatement += `ELSE 'America/Guayaquil' END`;

    return safe(`
        WITH device_farm_mapping AS (
            SELECT DISTINCT
                dul.device_id, dul.device_type,
                COALESCE(NULLIF(ma.farm_id, ''),   NULLIF(dul.farm_id, ''))   as farm_id,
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
        active_in_range AS (
            SELECT DISTINCT dfm.device_id, dfm.device_type, dfm.farm_id, dfm.farm_name
            FROM device_farm_mapping dfm
            WHERE EXISTS (
                SELECT 1 FROM dc.device_uptime_log dul2
                WHERE dul2.device_id = dfm.device_id
                  AND DATE(dul2.online_from AT TIME ZONE (${caseStatement})) <= $2::date
                  AND (dul2.online_to IS NULL OR DATE(dul2.online_to AT TIME ZONE (${caseStatement})) >= $1::date)
            )
        ),
        active_devices_by_farm AS (
            SELECT farm_id, farm_name,
                COUNT(*) FILTER (WHERE (device_type = 'FM' OR device_type ILIKE '%feeder%' OR device_type ILIKE '%fdc%' OR device_type = 'AF_AX1_FDC' OR device_type = 'AF_FDC')) as active_feeders,
                COUNT(*) FILTER (WHERE (device_type ILIKE '%fdc%' OR device_type = 'AF_AX1_FDC' OR device_type = 'AF_FDC')) as active_fdcs
            FROM active_in_range GROUP BY farm_id, farm_name
        ),
        fault_metrics_by_farm AS (
            SELECT adl.farm_id,
                COUNT(DISTINCT ma.device_id) FILTER (WHERE
                    (ma.sub_category ILIKE '%Spinner Motor%Current%' OR (ma.sensor_type ILIKE '%spinner%' AND ma.sub_category ILIKE '%Current%'))
                    OR (ma.sub_category ILIKE '%Spinner Motor%Under Voltage%' OR (ma.sensor_type ILIKE '%spinner%' AND ma.sub_category ILIKE '%Under Voltage%'))
                    OR (ma.sub_category ILIKE '%Spinner%Comm%Fault%' OR (ma.sensor_type ILIKE '%spinner%' AND ma.sub_category ILIKE '%Communication%'))
                    OR (ma.category = 'FDS' AND ma.sub_category ILIKE '%Communication%')
                    OR ma.sub_category ILIKE '%Invalid configuration%'
                    OR ma.sub_category ILIKE '%Exception%'
                    OR ma.sub_category ILIKE '%Watchdog%'
                ) as total_issues_impacted,
                COUNT(DISTINCT ma.id) FILTER (WHERE ma.category = 'Device Reboot' AND ma.sub_category NOT ILIKE '%Watchdog%' AND ma.sub_category NOT ILIKE '%Exception%') as device_restarts,
                COUNT(DISTINCT ma.id) FILTER (WHERE ma.sub_category = 'Controller Restart') as fdc_restarts,
                COUNT(DISTINCT ma.id) FILTER (WHERE ma.sub_category ILIKE '%Spinner Motor%Current%' OR (ma.sensor_type ILIKE '%spinner%' AND ma.sub_category ILIKE '%Current%')) as spinner_current_faults,
                COUNT(DISTINCT ma.device_id) FILTER (WHERE ma.sub_category ILIKE '%Spinner Motor%Current%' OR (ma.sensor_type ILIKE '%spinner%' AND ma.sub_category ILIKE '%Current%')) as spinner_current_impacted,
                COUNT(DISTINCT ma.id) FILTER (WHERE ma.sub_category ILIKE '%Spinner Motor%Under Voltage%' OR (ma.sensor_type ILIKE '%spinner%' AND ma.sub_category ILIKE '%Under Voltage%')) as spinner_voltage_faults,
                COUNT(DISTINCT ma.device_id) FILTER (WHERE ma.sub_category ILIKE '%Spinner Motor%Under Voltage%' OR (ma.sensor_type ILIKE '%spinner%' AND ma.sub_category ILIKE '%Under Voltage%')) as spinner_voltage_impacted,
                COUNT(DISTINCT ma.id) FILTER (WHERE ma.sub_category ILIKE '%Spinner%Comm%Fault%' OR (ma.sensor_type ILIKE '%spinner%' AND ma.sub_category ILIKE '%Communication%')) as spinner_communication_faults,
                COUNT(DISTINCT ma.device_id) FILTER (WHERE ma.sub_category ILIKE '%Spinner%Comm%Fault%' OR (ma.sensor_type ILIKE '%spinner%' AND ma.sub_category ILIKE '%Communication%')) as spinner_communication_impacted,
                COUNT(DISTINCT ma.id) FILTER (WHERE ma.category = 'FDS' AND ma.sub_category ILIKE '%Communication%') as fdc_comm_faults,
                COUNT(DISTINCT ma.device_id) FILTER (WHERE ma.category = 'FDS' AND ma.sub_category ILIKE '%Communication%') as fdc_comm_impacted,
                COUNT(DISTINCT ma.id) FILTER (WHERE ma.sub_category ILIKE '%Invalid configuration%') as invalid_configs,
                COUNT(DISTINCT ma.device_id) FILTER (WHERE ma.sub_category ILIKE '%Invalid configuration%') as invalid_configs_impacted,
                COUNT(DISTINCT ma.id) FILTER (WHERE ma.sub_category ILIKE '%Repeated Fds Fault%') as repeated_fds_faults,
                COUNT(DISTINCT ma.id) FILTER (WHERE ma.sub_category ILIKE '%Exception%') as exceptions,
                COUNT(DISTINCT ma.device_id) FILTER (WHERE ma.sub_category ILIKE '%Exception%') as exceptions_impacted,
                COUNT(DISTINCT ma.id) FILTER (WHERE ma.sub_category ILIKE '%Watchdog%') as watchdogs,
                COUNT(DISTINCT ma.device_id) FILTER (WHERE ma.sub_category ILIKE '%Watchdog%') as watchdogs_impacted,
                COUNT(DISTINCT ma.id) FILTER (WHERE ma.category = 'Firmware Upload' OR ma.sub_category = 'Firmware Upload') as firmware_uploads
            FROM active_in_range adl
            LEFT JOIN bo.monitoring_alerts ma
                ON ma.device_id = adl.device_id
                AND DATE(ma.fault_occurred_at AT TIME ZONE (${caseStatement.replace(/dfm\.farm_id/g, 'adl.farm_id')})) BETWEEN $1::date AND $2::date
            GROUP BY adl.farm_id
        )
        SELECT COALESCE(ad.farm_id, fm.farm_id) as farm_id,
               ad.farm_name as farm_name,
               COALESCE(ad.active_feeders, 0)::int as active_feeders,
               COALESCE(ad.active_fdcs, 0)::int    as active_fdcs,
               COALESCE(fm.total_issues_impacted, 0)::int as total_issues_impacted,
               COALESCE(fm.device_restarts, 0)::int as device_restarts,
               COALESCE(fm.fdc_restarts, 0)::int    as fdc_restarts,
               COALESCE(fm.spinner_current_faults, 0)::int   as spinner_current_faults,
               COALESCE(fm.spinner_current_impacted, 0)::int as spinner_current_impacted,
               COALESCE(fm.spinner_voltage_faults, 0)::int   as spinner_voltage_faults,
               COALESCE(fm.spinner_voltage_impacted, 0)::int as spinner_voltage_impacted,
               COALESCE(fm.spinner_communication_faults, 0)::int   as spinner_communication_faults,
               COALESCE(fm.spinner_communication_impacted, 0)::int as spinner_communication_impacted,
               COALESCE(fm.fdc_comm_faults, 0)::int   as fdc_comm_faults,
               COALESCE(fm.fdc_comm_impacted, 0)::int as fdc_comm_impacted,
               COALESCE(fm.invalid_configs, 0)::int   as invalid_configs,
               COALESCE(fm.invalid_configs_impacted, 0)::int as invalid_configs_impacted,
               COALESCE(fm.repeated_fds_faults, 0)::int as repeated_fds_faults,
               COALESCE(fm.exceptions, 0)::int          as exceptions,
               COALESCE(fm.exceptions_impacted, 0)::int as exceptions_impacted,
               COALESCE(fm.watchdogs, 0)::int           as watchdogs,
               COALESCE(fm.watchdogs_impacted, 0)::int  as watchdogs_impacted,
               COALESCE(fm.firmware_uploads, 0)::int    as firmware_uploads
        FROM active_devices_by_farm ad
        LEFT JOIN fault_metrics_by_farm fm ON ad.farm_id = fm.farm_id
        WHERE COALESCE(ad.active_feeders, 0) > 0 OR COALESCE(ad.active_fdcs, 0) > 0
        ORDER BY ad.farm_name
    `, [startDate, endDate], 'farmWise');
};

const queryDeviceList = async (startDate, endDate) => safe(`
    SELECT DISTINCT device_id, device_type, farm_id, farm_name
    FROM dc.device_uptime_log
    WHERE DATE(online_from) <= $2::date
      AND (online_to IS NULL OR DATE(online_to) >= $1::date)
      AND farm_name IS NOT NULL AND farm_name != ''
      AND device_id ~* '^([0-9a-f]{2}:){5}[0-9a-f]{2}$|^[0-9a-f]{12}$'
    ORDER BY farm_name, device_id
`, [startDate, endDate], 'deviceList');

// Trend queries — pinned to endDate. Same SQL the daily endpoint uses.
const queryTrendPg = async (endDate) => safe(`
    WITH date_series AS (
        SELECT generate_series($1::date - interval '14 days', $1::date, '1 day')::date AS day
    ),
    device_farm_mapping AS (
        SELECT DISTINCT
            dul.device_id, dul.device_type,
            COALESCE(NULLIF(ma.farm_id, ''),   NULLIF(dul.farm_id, ''))   as farm_id,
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
        SELECT ds.day, dfm.device_id, dfm.device_type,
            CASE WHEN EXISTS (
                SELECT 1 FROM dc.device_uptime_log dul2
                WHERE dul2.device_id = dfm.device_id
                  AND (
                       (DATE(dul2.online_from) <= ds.day AND (dul2.online_to IS NULL OR DATE(dul2.online_to) >= ds.day))
                    OR (DATE(dul2.online_from) = ds.day)
                    OR (DATE(dul2.online_to) = ds.day)
                  )
            ) THEN true ELSE false END as was_online
        FROM device_farm_mapping dfm CROSS JOIN date_series ds
    ),
    active_totals AS (
        SELECT day,
            COUNT(*) FILTER (WHERE was_online = true AND (device_type = 'FM' OR device_type ILIKE '%feeder%' OR device_type ILIKE '%fdc%' OR device_type = 'AF_AX1_FDC' OR device_type = 'AF_FDC')) as active_feeders,
            COUNT(*) FILTER (WHERE was_online = true AND (device_type ILIKE '%fdc%' OR device_type = 'AF_AX1_FDC' OR device_type = 'AF_FDC')) as active_fdcs
        FROM daily_status GROUP BY day
    ),
    fault_totals AS (
        SELECT ds.day,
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
        LEFT JOIN bo.monitoring_alerts ma ON DATE(ma.fault_occurred_at) = ds.day
            AND ma.farm_name IS NOT NULL AND ma.farm_name != ''
            AND ma.farm_name NOT ILIKE '%Marfrisco%' AND ma.farm_name != 'COE'
        GROUP BY ds.day
    )
    SELECT at.day::text as date,
           at.active_feeders::int, at.active_fdcs::int,
           ft.spinner_current_faults::int, ft.spinner_voltage_faults::int,
           ft.spinner_communication_faults::int, ft.fdc_comm_faults::int,
           ft.invalid_configs::int, ft.repeated_fds_faults::int,
           ft.exceptions::int, ft.watchdogs::int, ft.firmware_uploads::int
    FROM active_totals at JOIN fault_totals ft ON at.day = ft.day ORDER BY at.day
`, [endDate], 'trendPg');

const queryTrendRestarts = async (endDate) => safe(`
    SELECT DATE(fault_occurred_at AT TIME ZONE 'America/Guayaquil')::text as date,
        COUNT(*) FILTER (WHERE category = 'Device Reboot' AND sub_category NOT ILIKE '%Watchdog%' AND sub_category NOT ILIKE '%Exception%') as afc_restarts,
        COUNT(*) FILTER (WHERE sub_category = 'Controller Restart') as fdc_restarts
    FROM bo.monitoring_alerts
    WHERE DATE(fault_occurred_at) >= ($1::date - interval '14 days')
      AND DATE(fault_occurred_at) <= $1::date
      AND farm_name IS NOT NULL AND farm_name != ''
      AND farm_name NOT ILIKE '%Marfrisco%' AND farm_name != 'COE'
    GROUP BY DATE(fault_occurred_at AT TIME ZONE 'America/Guayaquil')
`, [endDate], 'trendRestarts');

const getDateNDaysBefore = (s, n) => {
    const d = new Date(`${s}T00:00:00.000Z`);
    d.setUTCDate(d.getUTCDate() - n);
    return d.toISOString().slice(0, 10);
};

const getCronSourceWeekly = async (req, res) => {
    try {
        const startDate = ISO_DATE.test(req.query?.startDate || '') ? req.query.startDate : null;
        const endDate   = ISO_DATE.test(req.query?.endDate   || '') ? req.query.endDate   : todayUtc();
        if (!startDate) {
            return res.status(400).json({ status: 'error', message: 'startDate (YYYY-MM-DD) is required' });
        }
        if (startDate > endDate) {
            return res.status(400).json({ status: 'error', message: 'startDate must be <= endDate' });
        }
        const trendStart = getDateNDaysBefore(endDate, 14);

        const farmTzRows = await queryFarmTimezones();
        const tzMap = {};
        for (const r of farmTzRows) tzMap[r.farmId] = r.timezone;

        const [dispensedFeed, restartsByFarm, totalFeeders, farmWise, deviceList, trendPg, trendRestarts, dispensedFeedTrend]
            = await Promise.all([
                queryDispensedFeed(startDate, endDate),
                queryRestartsByFarm(startDate, endDate, tzMap),
                queryTotalFeeders(),
                queryFarmWise(startDate, endDate, tzMap),
                queryDeviceList(startDate, endDate),
                queryTrendPg(endDate),
                queryTrendRestarts(endDate),
                queryDispensedFeed(trendStart, endDate),
            ]);

        return res.status(200).json({
            status: 'success',
            startDate, endDate,
            source: localStatsSource.label,
            host:   localStatsSource.host,
            excludedFarms: [...excludedFarmNames],
            farmTimezones:     farmTzRows,
            dispensedFeed,
            restartsByFarm:    filterByFarmName(restartsByFarm, 'farm_name'),
            totalFeeders:      filterByFarmName(totalFeeders,   'farmName'),
            farmWise:          filterByFarmName(farmWise,       'farm_name'),
            deviceList:        filterByFarmName(deviceList,     'farm_name'),
            trendPg,
            trendRestarts,
            dispensedFeedTrend,
        });
    } catch (err) {
        logger.error(`getCronSourceWeekly failed: ${err.message}`);
        return res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
};

cronSourceWeeklyRouter.get('/cron-source-weekly', getCronSourceWeekly);
