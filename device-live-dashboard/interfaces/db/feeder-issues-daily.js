// Reads the four durable "Feeder Issues Summary" snapshot tables that
// workers/cron/feeder-issues-summary-whatsapp.js writes each day (persistDaily):
//   - iot.feeder_issues_summary_daily      (one row per report_date+farm)
//   - iot.device_cycle_fail_reason_daily   (one row per report_date+device+reason)
//   - iot.device_cat_b_reason_daily        (one row per report_date+device+category)
//   - iot.device_empty_hopper_daily        (one row per report_date+device)
// See migrations/feeder_issues_summary_daily.sql /
// migrations/device_cycle_fail_reason_daily.sql /
// migrations/device_cat_b_reason_daily.sql /
// migrations/device_empty_hopper_daily.sql for the schema.
//
// Backs the /feeder-issues-summary-daily, /cycle-fail-reasons-daily,
// /cat-a-devices, /cat-b-devices and /empty-hoppers-daily JSON
// endpoints in api/feeder-issues-daily.js. report_date is a plain DATE in
// all four tables (the per-farm timezone window was already applied when
// the snapshot was computed), so callers match it directly against a
// YYYY-MM-DD string. These read the persisted snapshot only — no recompute,
// no cross-server fan-out; a date that was never persisted returns [].

import { logger } from '../logger.js';
import { pool } from './db_context.js';

// Every farm row for report_date, optionally scoped to one farm. Columns
// come back camelCased; cat_b_breakdown stays a JSON object.
export const getFeederIssuesSummaryDailyFromDB = async (date, farmId) => {
    const conditions = ['report_date = $1::date'];
    const params = [date];
    if (farmId) {
        params.push(farmId);
        conditions.push(`farm_id = $${params.length}`);
    }

    try {
        const { rows } = await pool.query(`
            SELECT
                farm_id              AS "farmId",
                farm_name            AS "farmName",
                server_name          AS "serverName",
                timezone             AS "timezone",
                reset_time           AS "resetTime",
                total_feeders        AS "totalFeeders",
                active_feeders       AS "activeFeeders",
                feeders_fed          AS "feedersFed",
                cat_a_count          AS "catACount",
                cat_a_super_critical AS "catASuperCritical",
                cat_a_critical       AS "catACritical",
                cat_a_cycles         AS "catACycles",
                cat_b_count          AS "catBCount",
                cat_b_breakdown      AS "catBBreakdown",
                empty_alarm_devices  AS "emptyAlarmDevices",
                empty_alarm_cycles   AS "emptyAlarmCycles",
                offline_count        AS "offlineCount",
                feed_dispensed_t     AS "feedDispensedT",
                feed_expected_t      AS "feedExpectedT",
                feed_empty_cycles_kg AS "feedEmptyCyclesKg",
                updated_at           AS "updatedAt"
            FROM iot.feeder_issues_summary_daily
            WHERE ${conditions.join(' AND ')}
            ORDER BY farm_name
        `, params);
        return rows;
    } catch (err) {
        logger.error(`getFeederIssuesSummaryDailyFromDB failed: ${err.message}`);
        throw err;
    }
};

// Every flat (device, reason) row for report_date, optionally scoped to one
// farm, ordered so a caller can fold same-farm/pond/device rows together.
// reason 104 (Spinner Under-voltage) was already excluded upstream when the
// snapshot was written, so every row here is a genuine Category-A failed
// cycle — this is also what backs /cat-a-devices (farm-scoped).
// repeated_count_15d is the rolling 15-day total (this reason's count summed
// over the 14 days before report_date, plus report_date's own count) that
// workers/cron/feeder-issues-summary-whatsapp.js's attachRepeatedDayCounts
// computes and saveCycleFailReasonsDaily persists — read back verbatim here,
// not recomputed.
export const getCycleFailReasonsDailyFromDB = async (date, farmId) => {
    const conditions = ['report_date = $1::date'];
    const params = [date];
    if (farmId) {
        params.push(farmId);
        conditions.push(`farm_id = $${params.length}`);
    }

    try {
        const { rows } = await pool.query(`
            SELECT
                farm_id            AS "farmId",
                farm_name          AS "farmName",
                device_id          AS "deviceId",
                feeder_location_id AS "feederLocationId",
                pond_name          AS "pondName",
                location_name      AS "locationName",
                motor_type         AS "motorType",
                motor_type_label   AS "motorTypeLabel",
                reason_code        AS "reasonCode",
                reason_label       AS "reasonLabel",
                reason_count       AS "reasonCount",
                duration_seconds   AS "durationSeconds",
                repeated_count_15d AS "repeatedCount15d",
                updated_at         AS "updatedAt"
            FROM iot.device_cycle_fail_reason_daily
            WHERE ${conditions.join(' AND ')}
            ORDER BY farm_name, pond_name, device_id, reason_count DESC
        `, params);
        return rows;
    } catch (err) {
        logger.error(`getCycleFailReasonsDailyFromDB failed: ${err.message}`);
        throw err;
    }
};

// Every flat (device, category) row for report_date, optionally scoped to
// one farm and/or one category_key — the Cat B counterpart of
// getCycleFailReasonsDailyFromDB, same ordering convention so a caller can
// fold same-farm/pond/device rows together. Read straight from
// iot.device_cat_b_reason_daily (persisted by
// workers/cron/feeder-issues-summary-whatsapp.js's saveCatBReasonsDaily) —
// no live iom.monitoring_alarms query, no Neo4j lookup. This is the RAW
// per-device breakdown (every device that matched a Cat B fault category
// that day, whether or not it's also in Cat A) — /cat-b-devices in
// api/feeder-issues-daily.js excludes that day's Cat A device set itself, at
// read time, using getCycleFailReasonsDailyFromDB. categoryKey filters to
// one fault (e.g. 'fdcRestart') for /cat-b-category-devices-daily, so that
// endpoint doesn't fetch every category's rows just to discard most of them.
export const getCatBReasonsDailyFromDB = async (date, farmId, categoryKey) => {
    const conditions = ['report_date = $1::date'];
    const params = [date];
    if (farmId) {
        params.push(farmId);
        conditions.push(`farm_id = $${params.length}`);
    }
    if (categoryKey) {
        params.push(categoryKey);
        conditions.push(`category_key = $${params.length}`);
    }

    try {
        const { rows } = await pool.query(`
            SELECT
                farm_id            AS "farmId",
                farm_name          AS "farmName",
                device_id          AS "deviceId",
                feeder_location_id AS "feederLocationId",
                pond_name          AS "pondName",
                location_name      AS "locationName",
                category_key       AS "categoryKey",
                category_label     AS "categoryLabel",
                occurrence_count   AS "occurrenceCount",
                updated_at         AS "updatedAt"
            FROM iot.device_cat_b_reason_daily
            WHERE ${conditions.join(' AND ')}
            ORDER BY farm_name, pond_name, device_id, occurrence_count DESC
        `, params);
        return rows;
    } catch (err) {
        logger.error(`getCatBReasonsDailyFromDB failed: ${err.message}`);
        throw err;
    }
};

// Every flat (device, empty_cycles) row for report_date, optionally scoped
// to one farm — same idea as getCycleFailReasonsDailyFromDB/
// getCatBReasonsDailyFromDB, one row per device. "Empty hopper" is not an
// alarm/exception event (unlike Cat B) — it's just that device's own daily
// peak empty_cycles reading, once it crosses the threshold. Read straight
// from iot.device_empty_hopper_daily (persisted by
// workers/cron/feeder-issues-summary-whatsapp.js's saveEmptyHoppersDaily) —
// no live iot.feeder_readings query.
export const getEmptyHoppersDailyFromDB = async (date, farmId) => {
    const conditions = ['report_date = $1::date'];
    const params = [date];
    if (farmId) {
        params.push(farmId);
        conditions.push(`farm_id = $${params.length}`);
    }

    try {
        const { rows } = await pool.query(`
            SELECT
                farm_id            AS "farmId",
                farm_name          AS "farmName",
                device_id          AS "deviceId",
                feeder_location_id AS "feederLocationId",
                pond_name          AS "pondName",
                location_name      AS "locationName",
                empty_cycles       AS "emptyCycles",
                updated_at         AS "updatedAt"
            FROM iot.device_empty_hopper_daily
            WHERE ${conditions.join(' AND ')}
            ORDER BY farm_name, pond_name, device_id
        `, params);
        return rows;
    } catch (err) {
        logger.error(`getEmptyHoppersDailyFromDB failed: ${err.message}`);
        throw err;
    }
};
