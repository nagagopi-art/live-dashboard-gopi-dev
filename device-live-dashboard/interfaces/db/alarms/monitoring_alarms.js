import { pool } from '../db_context.js';
import { logger } from '../../logger.js';
import { SUB_CATEGORY, SENSOR_TYPE } from '../../../enum.js';

// Excluded from all read-facing (GET API) queries below -- these are diagnostic FDS
// events, not alarms meant to surface to users. `EXCLUDED_SUB_CATEGORY_SQL` assumes
// the alarms table is aliased `ma`; `excludedSubCategorySql(alias)` builds the same
// predicate for any other alias.
const excludedSubCategorySql = (alias = 'ma') => `${alias}.sub_category IS DISTINCT FROM '${SUB_CATEGORY.SPINNER_MOTOR_UNDER_VOLTAGE}'`;
const EXCLUDED_SUB_CATEGORY_SQL = excludedSubCategorySql('ma');

// Stats / aggregation queries drop an additional sub_category: "Socket Disconnected"
// network events are short-lived transport blips that inflate counts rather than
// represent user-facing alarms. `statsExcludedSubCategorySql(alias)` re-aliases it.
const statsExcludedSubCategorySql = (alias = 'ma') =>
    `${excludedSubCategorySql(alias)} AND ${alias}.sub_category IS DISTINCT FROM '${SUB_CATEGORY.SOCKET_DISCONNECTED}'`;

// Generic dashboard filter set shared by every stats
const alarmStatsFilterSql = (filters = {}, params = []) => {
    const {
        farmIds = null, sensorTypes = [], pondIds = [], motorTypes = [],
        feederCategories = [], feedmonCategories = [], severities = [], status = null,
        startDateTime = null, endDateTime = null,
    } = filters;
    const bind = (value) => {
        params.push(value);
        return `$${params.length}`;
    };
    const nonEmpty = (list) => Array.isArray(list) && list.length > 0;

    const farmIdsP = Array.isArray(farmIds) ? bind(farmIds) : null;
    const sensorTypesP = nonEmpty(sensorTypes) ? bind(sensorTypes) : null;
    const pondIdsP = nonEmpty(pondIds) ? bind(pondIds) : null;
    const motorTypesP = nonEmpty(motorTypes) ? bind(motorTypes) : null;
    const feederCategoriesP = nonEmpty(feederCategories) ? bind(feederCategories) : null;
    const feedmonCategoriesP = nonEmpty(feedmonCategories) ? bind(feedmonCategories) : null;
    const severitiesP = nonEmpty(severities) ? bind(severities.map(s => String(s).toLowerCase())) : null;
    const startP = startDateTime && endDateTime ? bind(startDateTime) : null;
    const endP = startP ? bind(endDateTime) : null;

    return (a = 'ma') => {
        const f = [statsExcludedSubCategorySql(a)];
        if (farmIdsP) f.push(`${a}.farm_id = ANY(${farmIdsP})`);
        if (sensorTypesP) f.push(`${a}.sensor_type = ANY(${sensorTypesP})`);
        if (pondIdsP) f.push(`${a}.pond_id = ANY(${pondIdsP})`);
        if (motorTypesP) f.push(`${a}.motor_type = ANY(${motorTypesP}::int[])`);
        if (feederCategoriesP) f.push(`(${a}.sensor_type IS DISTINCT FROM '${SENSOR_TYPE.FEEDER}' OR ${a}.category = ANY(${feederCategoriesP}))`);
        if (feedmonCategoriesP) f.push(`(${a}.sensor_type IS DISTINCT FROM '${SENSOR_TYPE.FEEDMON}' OR ${a}.category = ANY(${feedmonCategoriesP}))`);
        if (severitiesP) f.push(`LOWER(${a}.severity) = ANY(${severitiesP})`);
        if (status === 'open') f.push(`NOT ${a}.is_alarm_resolved`);
        if (status === 'resolved') f.push(`${a}.is_alarm_resolved`);
        if (startP) f.push(`${a}.alarm_occurred_at BETWEEN ${startP} AND ${endP}`);
        return f.join(' AND ');
    };
};

const ALARM_COLUMNS = `
    id,
    device_id             AS "deviceId",
    sensor_type           AS "sensorType",
    sensor_location_id    AS "sensorLocationId",
    sensor_location_name  AS "sensorLocationName",
    farm_id               AS "farmId",
    farm_name             AS "farmName",
    pond_id               AS "pondId",
    pond_name             AS "pondName",
    alarm_type_id         AS "alarmTypeId",
    alarm_type            AS "alarmType",
    severity,
    category,
    sub_category          AS "subCategory",
    alarm_occurred_at     AS "alarmOccurredAt",
    fault_value           AS "faultValue",
    motor_type            AS "motorType",
    fdc_rst_trigger_reason AS "fdcRstTriggerReason",
    fdc_restart_reason    AS "fdcRestartReason",
    is_alarm_resolved     AS "isAlarmResolved",
    TO_CHAR(date, 'YYYY-MM-DD') AS "date",
    epoch::FLOAT8         AS "epoch",
    alarm_data             AS "alarmData",
    created_at            AS "createdAt",
    alarm_resolved_at     AS "resolvedAt",
    TO_CHAR(alarm_resolved_date, 'YYYY-MM-DD') AS "alarmResolvedDate",
    alarm_resolved_epoch::FLOAT8 AS "alarmResolvedEpoch",
    duration              AS "durationSeconds"
`;

const ALARM_COLUMNS_WITH_RESOLUTION = `
    ma.id,
    ma.device_id             AS "deviceId",
    ma.sensor_type           AS "sensorType",
    ma.sensor_location_id    AS "sensorLocationId",
    ma.sensor_location_name  AS "sensorLocationName",
    ma.farm_id               AS "farmId",
    ma.farm_name             AS "farmName",
    ma.pond_id               AS "pondId",
    ma.pond_name             AS "pondName",
    ma.alarm_type_id         AS "alarmTypeId",
    ma.alarm_type            AS "alarmType",
    ma.severity,
    ma.category,
    ma.sub_category          AS "subCategory",
    ma.alarm_occurred_at     AS "alarmOccurredAt",
    ma.fault_value           AS "faultValue",
    ma.motor_type            AS "motorType",
    ma.fdc_rst_trigger_reason AS "fdcRstTriggerReason",
    ma.fdc_restart_reason    AS "fdcRestartReason",
    ma.is_alarm_resolved     AS "isAlarmResolved",
    TO_CHAR(ma.date, 'YYYY-MM-DD') AS "date",
    ma.epoch::FLOAT8         AS "epoch",
    ma.alarm_data             AS "alarmData",
    ma.created_at            AS "createdAt",
    CASE WHEN ma.is_alarm_resolved AND ar.id IS NULL THEN ma.resolved_by ELSE ar.resolution_updated_by END AS "resolvedBy",
    ma.alarm_resolved_at     AS "resolvedAt",
    TO_CHAR(ma.alarm_resolved_date, 'YYYY-MM-DD') AS "alarmResolvedDate",
    ma.alarm_resolved_epoch::FLOAT8 AS "alarmResolvedEpoch",
    ma.duration              AS "durationSeconds"
`;

// LATERAL subqueries that attach the resolution's findings / solutions / attachments as JSON
// arrays to each alarm row. Findings/solutions resolve to their catalog text (iom.findings /
// iom.solutions) by id, falling back to the free-text custom_finding / custom_solution.
// Requires the query to alias iom.monitoring_alarms AS ma and LEFT JOIN iom.alarm_resolutions AS ar.
const RESOLUTION_DETAIL_LATERALS = {
    select: `
        ar.catalog_helpful AS "catalogHelpful",
        ar.closed_via AS "closedVia",
        f.findings,
        s.solutions,
        att.attachments
    `,
    joins: `
        LEFT JOIN LATERAL (
            SELECT COALESCE(JSON_AGG(JSONB_BUILD_OBJECT(
                'id',          arf.id,
                'findingText', COALESCE(fdef.finding_text, arf.custom_finding)
            ) ORDER BY arf.id), '[]') AS findings
            FROM iom.alarm_resolution_findings arf
            LEFT JOIN iom.findings fdef ON fdef.id = arf.finding_id
            WHERE arf.resolution_id = ar.id
        ) f ON true
        LEFT JOIN LATERAL (
            SELECT COALESCE(JSON_AGG(JSONB_BUILD_OBJECT(
                'id',           ars.id,
                'solutionText', COALESCE(sdef.solution_text, ars.custom_solution)
            ) ORDER BY ars.id), '[]') AS solutions
            FROM iom.alarm_resolution_solutions ars
            LEFT JOIN iom.solutions sdef ON sdef.id = ars.solution_id
            WHERE ars.resolution_id = ar.id
        ) s ON true
        LEFT JOIN LATERAL (
            SELECT COALESCE(JSON_AGG(JSONB_BUILD_OBJECT(
                'id',         ara.id,
                'fileName',   ara.file_name,
                'fileUrl',    ara.file_url,
                'uploadedBy', ara.uploaded_by,
                'createdAt',  ara.created_at
            ) ORDER BY ara.id), '[]') AS attachments
            FROM iom.alarm_resolution_attachments ara
            WHERE ara.resolution_id = ar.id
        ) att ON true
    `,
};

// Returns { [sensorLocationId]: [{ subCategory, alarmCode, alarmOccurredAt }, ...] } for all open alarms of the given sensor type.
export const getLatestIomAlarmsFromDB = async (sensorType) => {
    try {
        const sql = `
            SELECT DISTINCT ma.sensor_location_id AS "locationId",
                            ma.category             AS "category",
                            ma.sub_category        AS "subCategory",
                            at.alarm_code          AS "alarmCode",
                            ma.alarm_occurred_at   AS "alarmOccurredAt"
            FROM iom.monitoring_alarms ma
            LEFT JOIN iom.alarm_types at ON at.id = ma.alarm_type_id AND at.sensor_type = ma.sensor_type
            WHERE ma.is_alarm_resolved = false
              AND ma.sensor_type = $1
        `;
        const result = await pool.query(sql, [sensorType]);
        const map = {};
        for (const row of result.rows) {
            if (!map[row.locationId]) map[row.locationId] = [];
            map[row.locationId].push({ category: row.category, subCategory: row.subCategory, alarmCode: row.alarmCode, alarmOccurredAt: row.alarmOccurredAt });
        }
        return map;
    } catch (error) {
        logger.error(`Error in getLatestIomAlarmsFromDB: ${error.message}`);
        throw error;
    }
};

// Returns { [sensorLocationId]: [{ alarmCode, category, subCategory, alarmResolvedAt }, ...] }: the
// most recently resolved alarm per (location, alarmCode, category, subCategory) for the given
// sensor type, restricted to locationIds. Used to detect out-of-order history packets that would
// otherwise re-open an alarm already superseded by a later resolution.
export const getLatestResolvedIomAlarmsFromDB = async (sensorType, locationIds = []) => {
    try {
        if (!locationIds || locationIds.length === 0) return {};
        const sql = `
            SELECT DISTINCT ON (ma.sensor_location_id, at.alarm_code, ma.category, ma.sub_category)
                            ma.sensor_location_id AS "locationId",
                            ma.category             AS "category",
                            ma.sub_category        AS "subCategory",
                            at.alarm_code          AS "alarmCode",
                            ma.alarm_resolved_at   AS "alarmResolvedAt"
            FROM iom.monitoring_alarms ma
            LEFT JOIN iom.alarm_types at ON at.id = ma.alarm_type_id AND at.sensor_type = ma.sensor_type
            WHERE ma.is_alarm_resolved = true
              AND ma.sensor_type = $1
              AND ma.sensor_location_id = ANY($2)
            ORDER BY ma.sensor_location_id, at.alarm_code, ma.category, ma.sub_category, ma.alarm_resolved_at DESC
        `;
        const result = await pool.query(sql, [sensorType, locationIds]);
        const map = {};
        for (const row of result.rows) {
            if (!map[row.locationId]) map[row.locationId] = [];
            map[row.locationId].push({ category: row.category, subCategory: row.subCategory, alarmCode: row.alarmCode, alarmResolvedAt: row.alarmResolvedAt });
        }
        return map;
    } catch (error) {
        logger.error(`Error in getLatestResolvedIomAlarmsFromDB: ${error.message}`);
        throw error;
    }
};

// Bulk insert into iom.monitoring_alarms.
// Joins iom.alarm_types on alarm_code to populate alarm_type_id, alarm_type, severity.
// insertAsResolved=true for event-log rows (DEVICE_REBOOT, CONTROLLER_REBOOT, FIRMWARE_UPDATE).
export const insertBulkIomMonitoringAlarmsToDB = async (data, insertAsResolved = false) => {
    try {
        if (!data || data.length === 0) return [];
        const sqlDate = v => (v ? `'${String(v).replace(/'/g, "''")}'` : 'NULL');
        const rows = data.map(x =>
            `('${x.deviceId}','${x.sensorType}','${x.sensorLocationId}','${x.sensorLocationName}',` +
            `'${x.farmId}','${x.farmName}','${x.pondId}','${x.pondName}',` +
            `'${x.alarmCode}','${x.category}','${x.subCategory}','${x.alarmOccurredAt}','${x.faultValue}',${insertAsResolved},'${x.date}',${x.epoch ?? 0},${Number(x.motorType ?? 0)},` +
            `${x.fdcRstTriggerReason ? `'${x.fdcRstTriggerReason}'` : 'NULL'},${x.fdcRestartReason ? `'${x.fdcRestartReason}'` : 'NULL'},` +
            `${x.alarmData ? `'${JSON.stringify(x.alarmData).replace(/'/g, "''")}'` : 'NULL'},` +
            `${sqlDate(x.alarmResolvedDate)})`
        ).join(',');

        // The farm-local occurrence date is stored in `date` (passed by the caller). insertAsResolved
        // rows are event logs (info alarms) that resolve at the instant they occurred, so
        // alarm_resolved_at mirrors alarm_occurred_at, alarm_resolved_epoch equals epoch, duration is
        // 0, and alarm_resolved_date is just the occurrence date (`date`). Open rows
        // (insertAsResolved=false) leave all four NULL.
        const sql = `
            INSERT INTO iom.monitoring_alarms
                (device_id, sensor_type, sensor_location_id, sensor_location_name, farm_id, farm_name,
                 pond_id, pond_name, alarm_type_id, alarm_type, severity,
                 category, sub_category, alarm_occurred_at, fault_value, motor_type, is_alarm_resolved, date, epoch, alarm_resolved_at,
                 alarm_resolved_date, alarm_resolved_epoch, duration,
                 fdc_rst_trigger_reason, fdc_restart_reason, alarm_data)
            SELECT
                v.device_id, v.sensor_type, v.sensor_location_id, v.sensor_location_name,
                v.farm_id, v.farm_name, v.pond_id, v.pond_name,
                at.id, at.alarm_name, at.severity,
                v.category, v.sub_category,
                v.alarm_occurred_at::TIMESTAMPTZ, v.fault_value, v.motor_type::INTEGER, v.is_alarm_resolved::BOOLEAN, v.date::DATE,
                v.epoch::BIGINT,
                CASE WHEN v.is_alarm_resolved::BOOLEAN THEN v.alarm_occurred_at::TIMESTAMPTZ ELSE NULL END,
                CASE WHEN v.is_alarm_resolved::BOOLEAN THEN COALESCE(v.alarm_resolved_date::DATE, v.date::DATE) ELSE NULL END,
                CASE WHEN v.is_alarm_resolved::BOOLEAN THEN v.epoch::BIGINT ELSE NULL END,
                CASE WHEN v.is_alarm_resolved::BOOLEAN THEN 0 ELSE NULL END,
                v.fdc_rst_trigger_reason::TEXT, v.fdc_restart_reason::TEXT, v.alarm_data::JSONB
            FROM (VALUES ${rows}) AS v(
                device_id, sensor_type, sensor_location_id, sensor_location_name,
                farm_id, farm_name, pond_id, pond_name,
                alarm_code, category, sub_category, alarm_occurred_at, fault_value, is_alarm_resolved, date, epoch, motor_type,
                fdc_rst_trigger_reason, fdc_restart_reason, alarm_data,
                alarm_resolved_date
            )
            LEFT JOIN iom.alarm_types at ON at.alarm_code = v.alarm_code and at.sensor_type = v.sensor_type
            RETURNING ${ALARM_COLUMNS}
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(`Error in insertBulkIomMonitoringAlarmsToDB: ${error.message}`);
        return [];
    }
};

// Bulk insert already-resolved historical alarms (e.g. backfilling closed offline sessions),
// where alarm_resolved_at is a distinct point in time from alarm_occurred_at rather than the
// same instant -- insertBulkIomMonitoringAlarmsToDB above always collapses those to one instant,
// which doesn't fit "went offline at X, came back online at Y". Fully parameterized (not the
// string-interpolated VALUES rows insertBulkIomMonitoringAlarmsToDB uses).
export const insertBulkResolvedIomMonitoringAlarmsToDB = async (data) => {
    try {
        if (!data || data.length === 0) return [];
        const columns = [
            'device_id', 'sensor_type', 'sensor_location_id', 'sensor_location_name',
            'farm_id', 'farm_name', 'pond_id', 'pond_name',
            'alarm_code', 'category', 'sub_category',
            'alarm_occurred_at', 'alarm_resolved_at', 'fault_value', 'date', 'epoch', 'alarm_resolved_date'
        ];
        const params = [];
        const valueRows = data.map((x, i) => {
            const base = i * columns.length;
            params.push(
                x.deviceId ?? null, x.sensorType, x.sensorLocationId ?? null, x.sensorLocationName ?? null,
                x.farmId ?? null, x.farmName ?? null, x.pondId ?? null, x.pondName ?? null,
                x.alarmCode, x.category ?? null, x.subCategory ?? null,
                x.alarmOccurredAt, x.alarmResolvedAt, x.faultValue ?? null, x.date, x.epoch, x.alarmResolvedDate ?? null
            );
            return `(${columns.map((_, j) => `$${base + j + 1}`).join(',')})`;
        }).join(',');

        // alarm_resolved_date: the resolve moment's farm-local date, supplied by the caller (compute
        // it with formatInTimeZone from the feeder's timezone, like feeder-offline-sessions.js does);
        // falls back to the UTC date of alarm_resolved_at when omitted.
        const sql = `
            INSERT INTO iom.monitoring_alarms
                (device_id, sensor_type, sensor_location_id, sensor_location_name, farm_id, farm_name,
                 pond_id, pond_name, alarm_type_id, alarm_type, severity,
                 category, sub_category, alarm_occurred_at, alarm_resolved_at, fault_value, is_alarm_resolved, date, epoch,
                 alarm_resolved_date, alarm_resolved_epoch, duration)
            SELECT
                v.device_id, v.sensor_type, v.sensor_location_id, v.sensor_location_name,
                v.farm_id, v.farm_name, v.pond_id, v.pond_name,
                at.id, at.alarm_name, at.severity,
                v.category, v.sub_category,
                v.alarm_occurred_at::TIMESTAMPTZ, v.alarm_resolved_at::TIMESTAMPTZ, v.fault_value,
                true, v.date::DATE, v.epoch::BIGINT,
                COALESCE(v.alarm_resolved_date::DATE, (v.alarm_resolved_at::TIMESTAMPTZ AT TIME ZONE 'UTC')::DATE),
                EXTRACT(EPOCH FROM v.alarm_resolved_at::TIMESTAMPTZ)::BIGINT,
                EXTRACT(EPOCH FROM v.alarm_resolved_at::TIMESTAMPTZ)::BIGINT - COALESCE(v.epoch::BIGINT, EXTRACT(EPOCH FROM v.alarm_occurred_at::TIMESTAMPTZ)::BIGINT)
            FROM (VALUES ${valueRows}) AS v(
                device_id, sensor_type, sensor_location_id, sensor_location_name,
                farm_id, farm_name, pond_id, pond_name,
                alarm_code, category, sub_category, alarm_occurred_at, alarm_resolved_at, fault_value, date, epoch, alarm_resolved_date
            )
            JOIN iom.alarm_types at ON at.alarm_code = v.alarm_code AND at.sensor_type = v.sensor_type
            RETURNING ${ALARM_COLUMNS}
        `;
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(`Error in insertBulkResolvedIomMonitoringAlarmsToDB: ${error.message}`);
        return [];
    }
};

// Inserts a single monitoring alarm using fully parameterized values (unlike
// insertBulkIomMonitoringAlarmsToDB above, which string-interpolates its rows).
// Needed for callers like the support-ticket auto-close flow where farm_name /
// fault_value can contain raw text from an external WhatsApp payload.
// alarm_type_id/alarm_type/severity are pulled from iom.alarm_types by
// (alarmCode, sensorType); if no matching catalog row exists, nothing is
// inserted and null is returned.
// This path only ever inserts info/event-log alarms (e.g. support-ticket auto-close), which
// are resolved at the instant they occurred -- so when isAlarmResolved, alarm_resolved_at /
// alarm_resolved_date / alarm_resolved_epoch mirror the occurrence values and duration is 0.
export const insertMonitoringAlarmFromDB = async ({
    deviceId = null, sensorType, sensorLocationId = null, sensorLocationName = null,
    farmId = null, farmName = null, pondId = null, pondName = null,
    alarmCode, category = null, subCategory = null, alarmOccurredAt, faultValue = null,
    motorType = 0, fdcRstTriggerReason = null, fdcRestartReason = null, isAlarmResolved = false, date
}) => {
    try {
        const occurredAtUtc = new Date(alarmOccurredAt);
        const epoch = Math.floor(occurredAtUtc.getTime() / 1000);
        const sql = `
            INSERT INTO iom.monitoring_alarms (
                device_id, sensor_type, sensor_location_id, sensor_location_name,
                farm_id, farm_name, pond_id, pond_name,
                alarm_type_id, alarm_type, severity,
                category, sub_category, alarm_occurred_at, fault_value, motor_type,
                is_alarm_resolved, date, epoch, alarm_resolved_at,
                alarm_resolved_date, alarm_resolved_epoch, duration,
                fdc_rst_trigger_reason, fdc_restart_reason
            )
            SELECT
                $1, $2::VARCHAR, $3, $4, $5, $6, $7, $8,
                at.id, at.alarm_name, at.severity,
                $9, $10, $11::TIMESTAMPTZ, $12, $17::INTEGER,
                $13::BOOLEAN, $14::DATE, $16::BIGINT,
                CASE WHEN $13::BOOLEAN THEN $11::TIMESTAMPTZ ELSE NULL END,
                CASE WHEN $13::BOOLEAN THEN $14::DATE ELSE NULL END,
                CASE WHEN $13::BOOLEAN THEN $16::BIGINT ELSE NULL END,
                CASE WHEN $13::BOOLEAN THEN 0 ELSE NULL END,
                $18::TEXT, $19::TEXT
            FROM iom.alarm_types at
            WHERE at.alarm_code = $15 AND at.sensor_type = $2::VARCHAR
            RETURNING ${ALARM_COLUMNS}
        `;
        const result = await pool.query(sql, [
            deviceId, sensorType, sensorLocationId, sensorLocationName,
            farmId, farmName, pondId, pondName,
            category, subCategory, occurredAtUtc.toISOString(), faultValue,
            isAlarmResolved, date, alarmCode, epoch, motorType,
            fdcRstTriggerReason, fdcRestartReason
        ]);
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`Error in insertMonitoringAlarmFromDB: ${error.message}`);
    }
};

// Categories whose sub_category varies per fdcFault and so can't be known at FDS-clear time
// (see workers/feeder.js's 'FDS'/fs===0 close-both-alarms block, and getIomAlarmCode's
// fdcFault>=101 / ===203 branches) -- resolves ignore sub_category for these.
const CATCH_ALL_SUBCATEGORY_CATEGORIES = ['Auger Stalled', 'Spinner Stopped'];

// Resolves open alarms matching (sensor_location_id, category), and additionally
// sub_category for every category except the CATCH_ALL_SUBCATEGORY_CATEGORIES above.
export const resolveIomMonitoringAlarmsToDB = async (data) => {
    try {
        if (!data || data.length === 0) return [];
        // alarm_resolved_date / alarm_resolved_epoch are computed in the farm's timezone by the
        // caller (workers/feeder.js sends both on every resolve via the NATS pipeline) and passed in;
        // the COALESCE fallbacks (UTC date of $1, epoch of $1) only apply if a caller omits them.
        // duration is alarm_resolved_epoch - epoch (epoch falls back to the occurred timestamp for
        // legacy rows with a null epoch). $1 is the resolve timestamp.
        //
        // The alarm is closed only when the resolve epoch is strictly greater than the row's occur
        // epoch. An open row that (out of order) opened at/after this clearing frame -- an unordered
        // duplicate, or a buffered/history frame replayed late -- is left open for a later frame to
        // close, so duration is always > 0.
        const results = await Promise.all(data.map(item =>
            pool.query(`
                UPDATE iom.monitoring_alarms
                SET is_alarm_resolved = true,
                    alarm_resolved_at = $1::TIMESTAMPTZ,
                    alarm_resolved_date = COALESCE($6::DATE, ($1::TIMESTAMPTZ AT TIME ZONE 'UTC')::DATE),
                    alarm_resolved_epoch = COALESCE($7::BIGINT, EXTRACT(EPOCH FROM $1::TIMESTAMPTZ)::BIGINT),
                    duration = COALESCE($7::BIGINT, EXTRACT(EPOCH FROM $1::TIMESTAMPTZ)::BIGINT) - COALESCE(epoch, EXTRACT(EPOCH FROM alarm_occurred_at)::BIGINT),
                    resolved_by = 'Automatic'
                WHERE is_alarm_resolved = false
                  AND sensor_location_id = $2
                  AND category = $3
                  AND ($3 = ANY($5::text[]) OR sub_category = $4)
                  AND COALESCE($7::BIGINT, EXTRACT(EPOCH FROM $1::TIMESTAMPTZ)::BIGINT)
                        > COALESCE(epoch, EXTRACT(EPOCH FROM alarm_occurred_at)::BIGINT)
                RETURNING ${ALARM_COLUMNS}
            `, [item.alarmOccurredAt, item.sensorLocationId, item.category, item.subCategory, CATCH_ALL_SUBCATEGORY_CATEGORIES, item.alarmResolvedDate ?? null, item.alarmResolvedEpoch ?? null])
        ));
        return results.flatMap(r => r.rows);
    } catch (error) {
        logger.error(`Error in resolveIomMonitoringAlarmsToDB: ${error.message}`);
        return [];
    }
};

// Closes every open alarm of the given sensor types on one pond, whatever its category, and stamps
// resolved_by (e.g. 'crop_harvest'). Used when a crop is marked harvested: the pond's devices stop
// mattering, so their open alarms are closed at resolvedAt instead of waiting for a clearing frame.
// resolvedDate is the farm-timezone-local date of resolvedAt. Unlike the device-driven resolves this
// does not skip rows that opened after resolvedAt; their duration is floored at 0.
export const resolveOpenIomAlarmsByPondToDB = async ({ pondId, sensorTypes, resolvedAt, resolvedDate, resolvedBy }) => {
    try {
        const result = await pool.query(
            `UPDATE iom.monitoring_alarms
             SET is_alarm_resolved = true,
                 alarm_resolved_at = $1::TIMESTAMPTZ,
                 alarm_resolved_date = COALESCE($4::DATE, ($1::TIMESTAMPTZ AT TIME ZONE 'UTC')::DATE),
                 alarm_resolved_epoch = EXTRACT(EPOCH FROM $1::TIMESTAMPTZ)::BIGINT,
                 duration = GREATEST(EXTRACT(EPOCH FROM $1::TIMESTAMPTZ)::BIGINT - COALESCE(epoch, EXTRACT(EPOCH FROM alarm_occurred_at)::BIGINT), 0),
                 resolved_by = $5
             WHERE is_alarm_resolved = false
               AND pond_id = $2
               AND sensor_type = ANY($3::varchar[])
             RETURNING ${ALARM_COLUMNS}, resolved_by AS "resolvedBy"`,
            [resolvedAt, pondId, sensorTypes, resolvedDate, resolvedBy]
        );
        return result.rows;
    } catch (error) {
        logger.error(`Error in resolveOpenIomAlarmsByPondToDB: ${error.message}`);
        throw error;
    }
};

// Resolves an open alarm for one (sensor_location_id, category, sub_category) with an explicit
// resolved timestamp, unlike resolveIomMonitoringAlarmsToDB above (used by the NATS pipeline),
// which always resolves at NOW(). Needed by cron jobs that know the exact moment the underlying
// condition cleared (e.g. iot.feeder_sessions.came_online_at) and want that recorded as the resolve time.
// resolvedDate / resolvedEpoch: the farm-timezone-local resolve date and epoch, computed by the
// caller (workers/cron/feeder-offline-sessions.js sends both, from the feeder's farm timezone and
// iot.feeder_sessions.came_online_epoch). When omitted they fall back to the UTC date / epoch of
// the resolve timestamp. duration is alarm_resolved_epoch - epoch (epoch falls back to the occurred
// timestamp for legacy rows with a null epoch); the alarm is closed only when the resolve epoch is
// strictly greater than the row's occur epoch, so duration is always > 0.
export const resolveIomMonitoringAlarmToDB = async ({ sensorLocationId, category, subCategory, resolvedAt, resolvedDate = null, resolvedEpoch = null }) => {
    try {
        const result = await pool.query(
            `UPDATE iom.monitoring_alarms
             SET is_alarm_resolved = true,
                 alarm_resolved_at = $1::TIMESTAMPTZ,
                 alarm_resolved_date = COALESCE($5::DATE, ($1::TIMESTAMPTZ AT TIME ZONE 'UTC')::DATE),
                 alarm_resolved_epoch = COALESCE($6::BIGINT, EXTRACT(EPOCH FROM $1::TIMESTAMPTZ)::BIGINT),
                 duration = COALESCE($6::BIGINT, EXTRACT(EPOCH FROM $1::TIMESTAMPTZ)::BIGINT) - COALESCE(epoch, EXTRACT(EPOCH FROM alarm_occurred_at)::BIGINT),
                 resolved_by = 'Automatic'
             WHERE is_alarm_resolved = false
               AND sensor_location_id = $2
               AND category = $3
               AND sub_category = $4
               AND COALESCE($6::BIGINT, EXTRACT(EPOCH FROM $1::TIMESTAMPTZ)::BIGINT)
                     > COALESCE(epoch, EXTRACT(EPOCH FROM alarm_occurred_at)::BIGINT)
             RETURNING ${ALARM_COLUMNS}`,
            [resolvedAt, sensorLocationId, category, subCategory, resolvedDate, resolvedEpoch]
        );
        return result.rows;
    } catch (error) {
        logger.error(`Error in resolveIomMonitoringAlarmToDB: ${error.message}`);
        return [];
    }
};

// Escalates an already-open alarm in place to a different alarm_code (e.g. OFFLINE_15M -> OFFLINE_60M)
// instead of resolving it and inserting a new row: same alarm id/alarm_occurred_at/created_at are kept.
// alarm_type_id/alarm_type/severity are updated to match the new code's iom.alarm_types row; category
// also moves to newCategory when the escalated alarm_code has its own IOM_FEEDER_CATEGORY (e.g.
// OFFLINE_15M's 'Offline >15m' -> OFFLINE_60M's 'Offline >60m') -- defaults to the original category
// for alarm families that share one category across alarm_codes. sub_category is never touched.
export const escalateIomMonitoringAlarmToDB = async ({ sensorLocationId, sensorType, category, subCategory, newAlarmCode, newCategory = category }) => {
    try {
        // Scalar subqueries (not a FROM/JOIN) so the RETURNING list below only ever resolves
        // against iom.monitoring_alarms -- a join here would make id/sensor_type/severity/created_at
        // ambiguous against the same-named columns on iom.alarm_types.
        const result = await pool.query(
            `UPDATE iom.monitoring_alarms
             SET alarm_type_id = (SELECT id FROM iom.alarm_types WHERE alarm_code = $1 AND sensor_type = $2),
                 alarm_type    = (SELECT alarm_name FROM iom.alarm_types WHERE alarm_code = $1 AND sensor_type = $2),
                 severity      = (SELECT severity FROM iom.alarm_types WHERE alarm_code = $1 AND sensor_type = $2),
                 category      = $6
             WHERE is_alarm_resolved = false
               AND sensor_location_id = $3
               AND category = $4
               AND sub_category = $5
             RETURNING ${ALARM_COLUMNS}`,
            [newAlarmCode, sensorType, sensorLocationId, category, subCategory, newCategory]
        );
        return result.rows;
    } catch (error) {
        logger.error(`Error in escalateIomMonitoringAlarmToDB: ${error.message}`);
        return [];
    }
};

export const getUnresolvedIomAlarmsLast3DaysByFarmFromDB = async (farmId, sensorType) => {
    try {
        const result = await pool.query(
            `SELECT ${ALARM_COLUMNS_WITH_RESOLUTION}
             FROM iom.monitoring_alarms ma
             LEFT JOIN iom.alarm_resolutions ar ON ar.monitoring_alarm_id = ma.id
             WHERE ma.farm_id = $1
               AND ma.sensor_type = $2
               AND ma.is_alarm_resolved = false
               AND LOWER(ma.severity) = 'critical'
               AND ma.alarm_occurred_at >= NOW() - INTERVAL '3 days'
               AND ${EXCLUDED_SUB_CATEGORY_SQL}
             ORDER BY ma.alarm_occurred_at DESC`,
            [farmId, sensorType]
        );
        return result.rows;
    } catch (error) {
        logger.error(`Error in getUnresolvedIomAlarmsLast3DaysByFarmFromDB: ${error.message}`);
        throw error;
    }
};

// Same as getUnresolvedIomAlarmsLast3DaysByFarmFromDB above, but for a list of farms in one query.
// farmIds=[] returns unresolved critical alarms across all farms.
export const getUnresolvedIomAlarmsLast3DaysByFarmsFromDB = async (farmIds = [], sensorType) => {
    try {
        const params = [sensorType];
        let farmFilter = '';
        if (farmIds && farmIds.length > 0) {
            params.push(farmIds);
            farmFilter = `AND ma.farm_id = ANY($${params.length})`;
        }
        const result = await pool.query(
            `SELECT ${ALARM_COLUMNS_WITH_RESOLUTION}
             FROM iom.monitoring_alarms ma
             LEFT JOIN iom.alarm_resolutions ar ON ar.monitoring_alarm_id = ma.id
             WHERE ma.sensor_type = $1
               AND ma.is_alarm_resolved = false
               AND LOWER(ma.severity) = 'critical'
               AND ma.alarm_occurred_at >= NOW() - INTERVAL '3 days'
               AND ${EXCLUDED_SUB_CATEGORY_SQL}
               ${farmFilter}
             ORDER BY ma.alarm_occurred_at DESC`,
            params
        );
        return result.rows;
    } catch (error) {
        logger.error(`Error in getUnresolvedIomAlarmsLast3DaysByFarmsFromDB: ${error.message}`);
        throw error;
    }
};

export const getUnresolvedIomAlarmsByFarmAndDateFromDB = async (farmId, date, sensorType) => {
    try {
        const result = await pool.query(
            `SELECT ${ALARM_COLUMNS_WITH_RESOLUTION}
             FROM iom.monitoring_alarms ma
             LEFT JOIN iom.alarm_resolutions ar ON ar.monitoring_alarm_id = ma.id
             WHERE ma.farm_id = $1 AND ma.date = $2 AND ma.sensor_type = $3 AND ma.is_alarm_resolved = false AND LOWER(ma.severity) != 'info'
               AND ${EXCLUDED_SUB_CATEGORY_SQL}
             ORDER BY ma.alarm_occurred_at DESC`,
            [farmId, date, sensorType]
        );
        return result.rows;
    } catch (error) {
        logger.error(`Error in getUnresolvedIomAlarmsByFarmAndDateFromDB: ${error.message}`);
        throw error;
    }
};

// Resolved alarms in the last 3 days for a farm with no resolution record (i.e. not manually resolved),
// optionally filtered by severity (e.g. ['critical','info']).
export const getResolvedIomAlarmsLast3DaysByFarmFromDB = async (farmId, sensorType, severity = []) => {
    try {
        const params = [farmId];
        let sensorTypeFilter = '';
        if (sensorType) {
            params.push(sensorType);
            sensorTypeFilter = `AND ma.sensor_type = $${params.length}`;
        }
        let severityFilter = '';
        if (severity && severity.length > 0) {
            const placeholders = severity.map((_, i) => `$${params.length + i + 1}`).join(',');
            severityFilter = `AND LOWER(ma.severity) IN (${placeholders})`;
            params.push(...severity.map(s => s.toLowerCase()));
        }
        const result = await pool.query(
            `SELECT ${ALARM_COLUMNS_WITH_RESOLUTION}
             FROM iom.monitoring_alarms ma
             LEFT JOIN iom.alarm_resolutions ar ON ar.monitoring_alarm_id = ma.id
             WHERE ma.farm_id = $1
               AND ma.is_alarm_resolved = true
               AND ar.id IS NULL
               AND ma.alarm_resolved_at >= NOW() - INTERVAL '3 days'
               AND ${EXCLUDED_SUB_CATEGORY_SQL}
               ${sensorTypeFilter}
               ${severityFilter}
             ORDER BY ma.alarm_resolved_at DESC`,
            params
        );
        return result.rows;
    } catch (error) {
        logger.error(`Error in getResolvedIomAlarmsLast3DaysByFarmFromDB: ${error.message}`);
        throw error;
    }
};

export const getIomAlarmsByFarmAndDateRangeFromDB = async (farmId, startDate, endDate, sensorType, excludeSeverity = []) => {
    try {
        const params = [farmId, startDate, endDate];
        let sensorTypeFilter = '';
        if (sensorType) {
            params.push(sensorType);
            sensorTypeFilter = `AND ma.sensor_type = $${params.length}`;
        }
        let excludeSeverityFilter = '';
        if (excludeSeverity && excludeSeverity.length > 0) {
            const placeholders = excludeSeverity.map((_, i) => `$${params.length + i + 1}`).join(',');
            excludeSeverityFilter = `AND LOWER(ma.severity) NOT IN (${placeholders})`;
            params.push(...excludeSeverity.map(s => s.toLowerCase()));
        }
        const result = await pool.query(
            `SELECT ${ALARM_COLUMNS_WITH_RESOLUTION}
             FROM iom.monitoring_alarms ma
             LEFT JOIN iom.alarm_resolutions ar ON ar.monitoring_alarm_id = ma.id
             WHERE ma.farm_id = $1 AND ma.date BETWEEN $2 AND $3 ${sensorTypeFilter} ${excludeSeverityFilter}
               AND ${EXCLUDED_SUB_CATEGORY_SQL}
             ORDER BY ma.created_at DESC`,
            params
        );
        return result.rows;
    } catch (error) {
        logger.error(`Error in getIomAlarmsByFarmAndDateRangeFromDB: ${error.message}`);
        throw error;
    }
};

// Alarm history within a date+time range.
// farmIds=[] returns alarms across all farms; sensorTypes (a single value or a list)
// is optional -- empty returns every sensor type.
export const getIomAlarmsByDateTimeRangeFromDB = async (farmIds = [], startDateTime, endDateTime, sensorTypes = []) => {
    try {
        const params = [startDateTime, endDateTime];
        let farmFilter = '';
        if (farmIds && farmIds.length > 0) {
            const placeholders = farmIds.map((_, i) => `$${params.length + i + 1}`).join(',');
            farmFilter = `AND ma.farm_id IN (${placeholders})`;
            params.push(...farmIds);
        }
        const sensorTypeList = (Array.isArray(sensorTypes) ? sensorTypes : [sensorTypes]).filter(Boolean);
        let sensorTypeFilter = '';
        if (sensorTypeList.length > 0) {
            params.push(sensorTypeList);
            sensorTypeFilter = `AND ma.sensor_type = ANY($${params.length})`;
        }
        const result = await pool.query(
            `SELECT ${ALARM_COLUMNS_WITH_RESOLUTION},
                    ${RESOLUTION_DETAIL_LATERALS.select}
             FROM iom.monitoring_alarms ma
             LEFT JOIN iom.alarm_resolutions ar ON ar.monitoring_alarm_id = ma.id
             ${RESOLUTION_DETAIL_LATERALS.joins}
             WHERE ma.alarm_occurred_at BETWEEN $1 AND $2
               ${farmFilter}
               ${sensorTypeFilter}
               AND ma.alarm_type != 'Socket Disconnected'
               AND ${EXCLUDED_SUB_CATEGORY_SQL}
             ORDER BY ma.alarm_occurred_at DESC`,
            params
        );
        return result.rows;
    } catch (error) {
        logger.error(`Error in getIomAlarmsByDateTimeRangeFromDB: ${error.message}`);
        throw error;
    }
};

// Alarm history for a single farm within a datetime range, optionally filtered
// to an inclusive list of severities (e.g. ['critical','warning']). Omitting
// severity returns alarms of all severities.
export const getIomAlarmsByFarmDateTimeRangeFromDB = async (farmId, sensorType, startDateTime, endDateTime, severity = [], excludeCategories = []) => {
    try {
        const params = [farmId, startDateTime, endDateTime];
        let sensorTypeFilter = '';
        if (sensorType) {
            params.push(sensorType);
            sensorTypeFilter = `AND ma.sensor_type = $${params.length}`;
        }
        let excludeCategoryFilter = '';
        if (excludeCategories && excludeCategories.length > 0) {
            params.push(excludeCategories);
            excludeCategoryFilter = `AND (ma.category IS NULL OR ma.category <> ALL($${params.length}::text[]))`;
        }
        let severityFilter = '';
        if (severity && severity.length > 0) {
            const placeholders = severity.map((_, i) => `$${params.length + i + 1}`).join(',');
            severityFilter = `AND LOWER(ma.severity) IN (${placeholders})`;
            params.push(...severity.map(s => s.toLowerCase()));
        }
        const result = await pool.query(
            `SELECT ${ALARM_COLUMNS_WITH_RESOLUTION},
                    ${RESOLUTION_DETAIL_LATERALS.select}
             FROM iom.monitoring_alarms ma
             LEFT JOIN iom.alarm_resolutions ar ON ar.monitoring_alarm_id = ma.id
             ${RESOLUTION_DETAIL_LATERALS.joins}
             WHERE ma.farm_id = $1
               AND ma.alarm_occurred_at BETWEEN $2 AND $3
               ${sensorTypeFilter}
               ${severityFilter}
               ${excludeCategoryFilter}
               AND ${EXCLUDED_SUB_CATEGORY_SQL}
             ORDER BY ma.alarm_occurred_at DESC`,
            params
        );
        return result.rows;
    } catch (error) {
        logger.error(`Error in getIomAlarmsByFarmDateTimeRangeFromDB: ${error.message}`);
        throw error;
    }
};

// Lean alarm rows for one or more categories over an occurrence window, for
// reports that only need identity + timing (no resolution findings/solutions/
// attachments laterals, no alarm_data). farmIds / sensorType are optional
// narrowing; minDurationSeconds keeps alarms whose duration exceeds it, where an
// open alarm's duration is its elapsed time so far (NOW() - alarm_occurred_at).
export const getIomAlarmsByCategoriesAndDateTimeRangeFromDB = async ({ categories, startDateTime, endDateTime, farmIds = [], sensorType = null, minDurationSeconds = null }) => {
    try {
        const params = [categories, startDateTime, endDateTime];
        const filters = [];
        if (farmIds.length) {
            params.push(farmIds);
            filters.push(`AND ma.farm_id = ANY($${params.length})`);
        }
        if (sensorType) {
            params.push(sensorType);
            filters.push(`AND ma.sensor_type = $${params.length}`);
        }
        if (minDurationSeconds !== null) {
            params.push(minDurationSeconds);
            filters.push(`AND COALESCE(ma.duration, EXTRACT(EPOCH FROM (NOW() - ma.alarm_occurred_at))) > $${params.length}`);
        }
        const result = await pool.query(
            `SELECT ma.id,
                    ma.device_id            AS "deviceId",
                    ma.sensor_type          AS "sensorType",
                    ma.sensor_location_id   AS "sensorLocationId",
                    ma.sensor_location_name AS "sensorLocationName",
                    ma.farm_id              AS "farmId",
                    ma.farm_name            AS "farmName",
                    ma.pond_id              AS "pondId",
                    ma.pond_name            AS "pondName",
                    ma.severity,
                    ma.category,
                    ma.sub_category         AS "subCategory",
                    ma.alarm_occurred_at    AS "alarmOccurredAt",
                    ma.is_alarm_resolved    AS "isAlarmResolved",
                    ma.alarm_resolved_at    AS "resolvedAt",
                    ma.duration             AS "durationSeconds"
             FROM iom.monitoring_alarms ma
             WHERE ma.category = ANY($1)
               AND ma.alarm_occurred_at BETWEEN $2 AND $3
               ${filters.join('\n               ')}
               AND ${EXCLUDED_SUB_CATEGORY_SQL}
             ORDER BY ma.alarm_occurred_at DESC`,
            params
        );
        return result.rows;
    } catch (error) {
        logger.error(`Error in getIomAlarmsByCategoriesAndDateTimeRangeFromDB: ${error.message}`);
        throw error;
    }
};

// Farm-wise alarm statistics: one row per farm. Accepts the shared dashboard
// filters (see alarmStatsFilterSql).
//   - resolvedAlarms / openAlarms    -> split on is_alarm_resolved
//   - open{Critical,Warning,Info}    -> open alarms broken down by severity
//   - resolutionsRecorded            -> closed alarms that have an iom.alarm_resolutions row
//   - pendingResolutions             -> closed alarms with no resolution row (auto-resolved, not yet documented)
//   - resolved{Critical,Warning}                 -> count of resolved alarms of that severity
//   - total{Critical,Warning}DurationSeconds     -> SUM(duration) over resolved alarms of that severity
//   - catalogHelpfulCounts                       -> { [catalog_helpful value]: count } across this farm's
//                                                   resolutions, grouped on the normalized catalog_helpful text
//                                                   (null / blank counted under the "No Data" key)
// Like every stats query it drops the FDS diagnostic sub_category, and additionally
// excludes "Socket Disconnected" events.
export const getIomAlarmStatsByFarmFromDB = async (filters = {}) => {
    try {
        const params = [];
        // Same filter set, re-aliasable for the correlated catalog_helpful subquery.
        const filtersFor = alarmStatsFilterSql(filters, params);
        const sql = `
            SELECT
                ma.farm_id                                            AS "farmId",
                ma.farm_name                                          AS "farmName",
                COUNT(*)::int                                         AS "totalAlarms",
                COUNT(*) FILTER (WHERE ma.is_alarm_resolved)::int     AS "resolvedAlarms",
                COUNT(*) FILTER (WHERE NOT ma.is_alarm_resolved)::int AS "openAlarms",
                COUNT(*) FILTER (WHERE NOT ma.is_alarm_resolved AND LOWER(ma.severity) = 'critical')::int AS "openCritical",
                COUNT(*) FILTER (WHERE NOT ma.is_alarm_resolved AND LOWER(ma.severity) = 'warning')::int  AS "openWarning",
                COUNT(*) FILTER (WHERE NOT ma.is_alarm_resolved AND LOWER(ma.severity) = 'info')::int     AS "openInfo",
                COUNT(*) FILTER (WHERE ma.is_alarm_resolved AND ar.id IS NOT NULL)::int AS "resolutionsRecorded",
                COUNT(*) FILTER (WHERE ma.is_alarm_resolved AND ar.id IS NULL)::int     AS "pendingResolutions",
                COUNT(*) FILTER (WHERE ma.is_alarm_resolved AND LOWER(ma.severity) = 'critical')::int AS "resolvedCritical",
                COUNT(*) FILTER (WHERE ma.is_alarm_resolved AND LOWER(ma.severity) = 'warning')::int  AS "resolvedWarning",
                COALESCE(SUM(ma.duration) FILTER (WHERE ma.is_alarm_resolved AND LOWER(ma.severity) = 'critical'), 0)::float8 AS "totalCriticalDurationSeconds",
                COALESCE(SUM(ma.duration) FILTER (WHERE ma.is_alarm_resolved AND LOWER(ma.severity) = 'warning'), 0)::float8  AS "totalWarningDurationSeconds",
                COALESCE((
                    SELECT JSONB_OBJECT_AGG(t.k, t.c)
                    FROM (
                        SELECT COALESCE(NULLIF(LOWER(TRIM(ar2.catalog_helpful)), ''), 'No Data') AS k, COUNT(*)::int AS c
                        FROM iom.monitoring_alarms ma2
                        JOIN iom.alarm_resolutions ar2 ON ar2.monitoring_alarm_id = ma2.id
                        WHERE ma2.farm_id = ma.farm_id
                          AND ${filtersFor('ma2')}
                        GROUP BY COALESCE(NULLIF(LOWER(TRIM(ar2.catalog_helpful)), ''), 'No Data')
                    ) t
                ), '{}'::jsonb)                                       AS "catalogHelpfulCounts"
            FROM iom.monitoring_alarms ma
            LEFT JOIN iom.alarm_resolutions ar ON ar.monitoring_alarm_id = ma.id
            WHERE ${filtersFor('ma')}
            GROUP BY ma.farm_id, ma.farm_name
            ORDER BY ma.farm_name
        `;
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(`Error in getIomAlarmStatsByFarmFromDB: ${error.message}`);
        throw error;
    }
};

// Alarm counts grouped by (category, sub_category). Accepts the shared dashboard
// filters (see alarmStatsFilterSql).
//   - totalAlarms   -> all alarms in the group
//   - activeAlarms  -> is_alarm_resolved = false
//   - closedAlarms  -> is_alarm_resolved = true
//   - uniqueDevices -> COUNT(DISTINCT sensor_location_id) in the group
export const getIomAlarmSubCategoryBreakdownFromDB = async (filters = {}) => {
    try {
        const params = [];
        const whereMa = alarmStatsFilterSql(filters, params)('ma');
        const sql = `
            SELECT
                ma.category                                          AS "category",
                ma.sub_category                                      AS "subCategory",
                COUNT(*)::int                                        AS "totalAlarms",
                COUNT(*) FILTER (WHERE NOT ma.is_alarm_resolved)::int AS "activeAlarms",
                COUNT(*) FILTER (WHERE ma.is_alarm_resolved)::int     AS "closedAlarms",
                COUNT(DISTINCT ma.sensor_location_id)::int            AS "uniqueDevices"
            FROM iom.monitoring_alarms ma
            WHERE ${whereMa}
            GROUP BY ma.category, ma.sub_category
            ORDER BY ma.category, ma.sub_category
        `;
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(`Error in getIomAlarmSubCategoryBreakdownFromDB: ${error.message}`);
        throw error;
    }
};

// Alarm counts grouped by (farm, category, sub_category) -- the farm-wise version
// of getIomAlarmSubCategoryBreakdownFromDB. Same shared dashboard filters.
// One row per (farm, category, sub_category)
// with totalAlarms / activeAlarms / closedAlarms / uniqueDevices (distinct
// sensor_location_id). The caller nests rows by farm.
export const getIomAlarmSubCategoryBreakdownByFarmFromDB = async (filters = {}) => {
    try {
        const params = [];
        const whereMa = alarmStatsFilterSql(filters, params)('ma');
        const sql = `
            SELECT
                ma.farm_id                                           AS "farmId",
                ma.farm_name                                         AS "farmName",
                ma.category                                          AS "category",
                ma.sub_category                                      AS "subCategory",
                COUNT(*)::int                                        AS "totalAlarms",
                COUNT(*) FILTER (WHERE NOT ma.is_alarm_resolved)::int AS "activeAlarms",
                COUNT(*) FILTER (WHERE ma.is_alarm_resolved)::int     AS "closedAlarms",
                COUNT(DISTINCT ma.sensor_location_id)::int            AS "uniqueDevices"
            FROM iom.monitoring_alarms ma
            WHERE ${whereMa}
            GROUP BY ma.farm_id, ma.farm_name, ma.category, ma.sub_category
            ORDER BY ma.farm_name, "totalAlarms" DESC, ma.category, ma.sub_category
        `;
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(`Error in getIomAlarmSubCategoryBreakdownByFarmFromDB: ${error.message}`);
        throw error;
    }
};

// Device-level (sensor_location) alarm counts within one category, optionally
// narrowed to a single sub_category, on top of the shared dashboard filters.
// One row per (farm, pond, location): count (all), activeAlarms, closedAlarms.
// subCategory: pass a string to match it exactly, '' / null to match rows whose
// sub_category IS NULL, or leave undefined to include every sub_category.
export const getIomAlarmDeviceCountsByCategoryFromDB = async ({ category, subCategory, ...filters } = {}) => {
    try {
        const params = [category];
        const conditions = [alarmStatsFilterSql(filters, params)('ma'), `ma.category = $1`];
        if (subCategory !== undefined) {
            if (subCategory === null || subCategory === '') {
                conditions.push(`ma.sub_category IS NULL`);
            } else {
                params.push(subCategory);
                conditions.push(`ma.sub_category = $${params.length}`);
            }
        }
        const whereMa = conditions.join(' AND ');
        const sql = `
            SELECT
                ma.farm_id               AS "farmId",
                ma.farm_name             AS "farmName",
                ma.pond_id               AS "pondId",
                ma.pond_name             AS "pondName",
                ma.sensor_location_id    AS "locationId",
                ma.sensor_location_name  AS "locationName",
                COUNT(*)::int                                        AS "count",
                COUNT(*) FILTER (WHERE NOT ma.is_alarm_resolved)::int AS "activeAlarms",
                COUNT(*) FILTER (WHERE ma.is_alarm_resolved)::int     AS "closedAlarms"
            FROM iom.monitoring_alarms ma
            WHERE ${whereMa}
            GROUP BY ma.farm_id, ma.farm_name, ma.pond_id, ma.pond_name,
                     ma.sensor_location_id, ma.sensor_location_name
            ORDER BY "count" DESC, ma.farm_name, ma.pond_name, ma.sensor_location_name
        `;
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(`Error in getIomAlarmDeviceCountsByCategoryFromDB: ${error.message}`);
        throw error;
    }
};

// Alarm counts grouped by (category, device) -- one row per device+category pair.
// Accepts the shared dashboard filters. Each row carries the device's farm / pond
// identity plus: count (all), activeAlarms, closedAlarms, and totalDurationSeconds
// (SUM of duration over the group; open alarms have a null duration and don't add).
export const getIomAlarmCountsByCategoryAndDeviceFromDB = async (filters = {}) => {
    try {
        const params = [];
        const whereMa = alarmStatsFilterSql(filters, params)('ma');
        const sql = `
            SELECT
                ma.category              AS "category",
                ma.farm_id               AS "farmId",
                ma.farm_name             AS "farmName",
                ma.pond_id               AS "pondId",
                ma.pond_name             AS "pondName",
                ma.sensor_location_id    AS "locationId",
                ma.sensor_location_name  AS "locationName",
                ma.device_id             AS "deviceId",
                COUNT(*)::int                                        AS "count",
                COUNT(*) FILTER (WHERE NOT ma.is_alarm_resolved)::int AS "activeAlarms",
                COUNT(*) FILTER (WHERE ma.is_alarm_resolved)::int     AS "closedAlarms",
                COALESCE(SUM(ma.duration), 0)::float8                 AS "totalDurationSeconds"
            FROM iom.monitoring_alarms ma
            WHERE ${whereMa}
            GROUP BY ma.category, ma.farm_id, ma.farm_name, ma.pond_id, ma.pond_name,
                     ma.sensor_location_id, ma.sensor_location_name, ma.device_id
            ORDER BY "count" DESC, ma.category, ma.farm_name, ma.pond_name, ma.sensor_location_name
        `;
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(`Error in getIomAlarmCountsByCategoryAndDeviceFromDB: ${error.message}`);
        throw error;
    }
};

// Per alarm type: its catalog findings and solutions, each with usedCount -- how
// many alarm resolutions in the filter window referenced that catalog finding /
// solution. Accepts the shared dashboard filters; they apply to the resolved alarm
// (iom.monitoring_alarms), not to the resolution timestamp. sensorTypes also
// scopes the alarm-type catalog itself.
// Free-text (custom) findings/solutions are not attributed to a catalog row and
// are excluded from these counts.
export const getIomAlarmCatalogUsageByTypeFromDB = async (filters = {}) => {
    try {
        const params = [];
        const whereMa = alarmStatsFilterSql(filters, params)('ma');
        let atSensorFilter = '';
        if (Array.isArray(filters.sensorTypes) && filters.sensorTypes.length > 0) {
            // also scope the catalog itself: only alarm types for the selected sensor types
            params.push(filters.sensorTypes);
            atSensorFilter = `AND at.sensor_type = ANY($${params.length})`;
        }
        const sql = `
            WITH scoped_resolutions AS MATERIALIZED (
                -- resolve the alarm -> resolution join (the only hit on the big
                -- monitoring_alarms table) once, then reuse for findings + solutions.
                SELECT ar.id
                FROM iom.alarm_resolutions ar
                JOIN iom.monitoring_alarms ma ON ma.id = ar.monitoring_alarm_id
                WHERE ${whereMa}
            ),
            finding_usage AS (
                SELECT arf.finding_id, COUNT(*)::int AS cnt
                FROM iom.alarm_resolution_findings arf
                JOIN scoped_resolutions sr ON sr.id = arf.resolution_id
                WHERE arf.finding_id IS NOT NULL
                GROUP BY arf.finding_id
            ),
            solution_usage AS (
                SELECT ars.solution_id, COUNT(*)::int AS cnt
                FROM iom.alarm_resolution_solutions ars
                JOIN scoped_resolutions sr ON sr.id = ars.resolution_id
                WHERE ars.solution_id IS NOT NULL
                GROUP BY ars.solution_id
            ),
            findings_by_type AS (
                SELECT f.alarm_type_id,
                       JSON_AGG(JSONB_BUILD_OBJECT(
                           'id',          f.id,
                           'findingText', f.finding_text,
                           'usedCount',   COALESCE(fu.cnt, 0)
                       ) ORDER BY COALESCE(fu.cnt, 0) DESC, f.id) AS findings
                FROM iom.findings f
                LEFT JOIN finding_usage fu ON fu.finding_id = f.id
                GROUP BY f.alarm_type_id
            ),
            solutions_by_type AS (
                SELECT s.alarm_type_id,
                       JSON_AGG(JSONB_BUILD_OBJECT(
                           'id',           s.id,
                           'solutionText', s.solution_text,
                           'usedCount',    COALESCE(su.cnt, 0)
                       ) ORDER BY COALESCE(su.cnt, 0) DESC, s.id) AS solutions
                FROM iom.solutions s
                LEFT JOIN solution_usage su ON su.solution_id = s.id
                GROUP BY s.alarm_type_id
            )
            SELECT
                at.id::int       AS "alarmTypeId",
                at.alarm_name    AS "alarmName",
                at.severity,
                COALESCE(fbt.findings,  '[]'::json) AS "findings",
                COALESCE(sbt.solutions, '[]'::json) AS "solutions"
            FROM iom.alarm_types at
            LEFT JOIN findings_by_type  fbt ON fbt.alarm_type_id = at.id
            LEFT JOIN solutions_by_type sbt ON sbt.alarm_type_id = at.id
            WHERE at.is_active = true
              ${atSensorFilter}
            ORDER BY at.severity DESC, at.alarm_name
        `;
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(`Error in getIomAlarmCatalogUsageByTypeFromDB: ${error.message}`);
        throw error;
    }
};

// Farm-wise alarm volume time series across a farm-local occurrence window
// (startDateTime/endDateTime, already converted to UTC by the caller -- same
// convention as getIomAlarmStatsByFarmFromDB), plus the shared dashboard filters.
// Returns one row per (farm, date) that has activity:
//   - critical / warning / info -> alarms that OCCURRED on that farm-local date (ma.date), by severity
//   - total                     -> all alarms that occurred that date (any severity)
//   - closed                    -> alarms (any severity) whose alarm_resolved_date is that date
// A (farm, date) pair appears if it has either occurrences or resolutions; the
// caller gap-fills missing dates in the range. FDS diagnostic sub_category and
// "Socket Disconnected" events are dropped.
export const getIomAlarmVolumeByFarmAndDateFromDB = async ({ startDateTime, endDateTime, ...filters } = {}) => {
    try {
        const params = [startDateTime, endDateTime];
        // the window is applied per CTE below (occurred vs resolved), not by the shared filters
        const whereMa = alarmStatsFilterSql(filters, params)('ma');
        const sql = `
            WITH occurred AS (
                SELECT ma.farm_id AS farm_id, ma.farm_name AS farm_name, ma.date AS d,
                    COUNT(*) FILTER (WHERE LOWER(ma.severity) = 'critical')::int AS critical,
                    COUNT(*) FILTER (WHERE LOWER(ma.severity) = 'warning')::int  AS warning,
                    COUNT(*) FILTER (WHERE LOWER(ma.severity) = 'info')::int     AS info,
                    COUNT(*)::int AS total
                FROM iom.monitoring_alarms ma
                WHERE ${whereMa}
                  AND ma.alarm_occurred_at BETWEEN $1 AND $2
                GROUP BY ma.farm_id, ma.farm_name, ma.date
            ),
            closed AS (
                SELECT ma.farm_id AS farm_id, ma.farm_name AS farm_name, ma.alarm_resolved_date AS d,
                    COUNT(*)::int AS closed
                FROM iom.monitoring_alarms ma
                WHERE ${whereMa}
                  AND ma.is_alarm_resolved
                  AND ma.alarm_resolved_at BETWEEN $1 AND $2
                GROUP BY ma.farm_id, ma.farm_name, ma.alarm_resolved_date
            )
            SELECT
                COALESCE(o.farm_id, c.farm_id)                     AS "farmId",
                COALESCE(o.farm_name, c.farm_name)                 AS "farmName",
                TO_CHAR(COALESCE(o.d, c.d), 'YYYY-MM-DD')          AS "date",
                COALESCE(o.critical, 0)                            AS "critical",
                COALESCE(o.warning, 0)                             AS "warning",
                COALESCE(o.info, 0)                                AS "info",
                COALESCE(o.total, 0)                               AS "total",
                COALESCE(c.closed, 0)                              AS "closed"
            FROM occurred o
            FULL OUTER JOIN closed c ON c.farm_id = o.farm_id AND c.d = o.d
            ORDER BY "farmName", "date"
        `;
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(`Error in getIomAlarmVolumeByFarmAndDateFromDB: ${error.message}`);
        throw error;
    }
};

export const getAlarmByIdFromDB = async (alarmId) => {
    try {
        const result = await pool.query(
            `SELECT ${ALARM_COLUMNS_WITH_RESOLUTION}
             FROM iom.monitoring_alarms ma
             LEFT JOIN iom.alarm_resolutions ar ON ar.monitoring_alarm_id = ma.id
             WHERE ma.id = $1`,
            [alarmId]
        );
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`Error in getAlarmByIdFromDB: ${error.message}`);
        throw error;
    }
};

export const getAlarmDetailByIdFromDB = async (alarmId) => {
    try {
        const sql = `
            SELECT
                ${ALARM_COLUMNS_WITH_RESOLUTION},
                COALESCE(
                    JSON_AGG(DISTINCT JSONB_BUILD_OBJECT(
                        'id',            arf.id,
                        'findingId',     arf.finding_id,
                        'customFinding', arf.custom_finding
                    )) FILTER (WHERE arf.id IS NOT NULL),
                    '[]'
                ) AS findings,
                COALESCE(
                    JSON_AGG(DISTINCT JSONB_BUILD_OBJECT(
                        'id',             ars.id,
                        'solutionId',     ars.solution_id,
                        'customSolution', ars.custom_solution
                    )) FILTER (WHERE ars.id IS NOT NULL),
                    '[]'
                ) AS solutions,
                COALESCE(
                    JSON_AGG(DISTINCT JSONB_BUILD_OBJECT(
                        'id',          ara.id,
                        'fileName',    ara.file_name,
                        'fileUrl',     ara.file_url,
                        'uploadedBy',  ara.uploaded_by,
                        'createdAt',   ara.created_at
                    )) FILTER (WHERE ara.id IS NOT NULL),
                    '[]'
                ) AS attachments
            FROM iom.monitoring_alarms ma
            LEFT JOIN iom.alarm_resolutions ar  ON ar.monitoring_alarm_id = ma.id
            LEFT JOIN iom.alarm_resolution_findings  arf ON arf.resolution_id = ar.id
            LEFT JOIN iom.alarm_resolution_solutions ars ON ars.resolution_id = ar.id
            LEFT JOIN iom.alarm_resolution_attachments ara ON ara.resolution_id = ar.id
            WHERE ma.id = $1
            GROUP BY ma.id, ar.id, ar.catalog_helpful, ar.closed_via, ar.notes, ar.resolution_updated_by, ar.resolution_updated_at
        `;
        const result = await pool.query(sql, [alarmId]);
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`Error in getAlarmDetailByIdFromDB: ${error.message}`);
        throw error;
    }
};

export const upsertAlarmResolutionInDB = async (alarmId, { catalogHelpful, closedVia, notes, resolvedBy, findings = [], solutions = [], attachments = [] }) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');


        // Upsert resolution record
        const { rows: [resolution] } = await client.query(
            `INSERT INTO iom.alarm_resolutions (monitoring_alarm_id, catalog_helpful, closed_via, notes, resolution_updated_by, resolution_updated_at)
             VALUES ($1, $2, $3, $4, $5, NOW())
             ON CONFLICT (monitoring_alarm_id) DO UPDATE
             SET catalog_helpful       = EXCLUDED.catalog_helpful,
                 closed_via            = EXCLUDED.closed_via,
                 notes                 = EXCLUDED.notes,
                 resolution_updated_by = EXCLUDED.resolution_updated_by,
                 resolution_updated_at = NOW()
             RETURNING id`,
            [alarmId, catalogHelpful || null, closedVia || null, notes || null, resolvedBy]
        );
        const resolutionId = resolution.id;

        // Replace findings
        await client.query(`DELETE FROM iom.alarm_resolution_findings WHERE resolution_id = $1`, [resolutionId]);
        for (const f of findings) {
            await client.query(
                `INSERT INTO iom.alarm_resolution_findings (resolution_id, finding_id, custom_finding)
                 VALUES ($1, $2, $3)`,
                [resolutionId, f.findingId || null, f.customFinding || null]
            );
        }

        // Replace solutions
        await client.query(`DELETE FROM iom.alarm_resolution_solutions WHERE resolution_id = $1`, [resolutionId]);
        for (const s of solutions) {
            await client.query(
                `INSERT INTO iom.alarm_resolution_solutions (resolution_id, solution_id, custom_solution)
                 VALUES ($1, $2, $3)`,
                [resolutionId, s.solutionId || null, s.customSolution || null]
            );
        }

        // Replace attachments
        await client.query(`DELETE FROM iom.alarm_resolution_attachments WHERE resolution_id = $1`, [resolutionId]);
        for (const a of attachments) {
            await client.query(
                `INSERT INTO iom.alarm_resolution_attachments (resolution_id, file_name, file_url, uploaded_by)
                 VALUES ($1, $2, $3, $4)`,
                [resolutionId, a.fileName, a.fileUrl, a.uploadedBy]
            );
        }

        await client.query('COMMIT');
        return resolutionId;
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(`Error in upsertAlarmResolutionInDB: ${error.message}`);
        throw error;
    } finally {
        client.release();
    }
};

// Applies the same resolution (catalogHelpful/notes/findings/solutions/attachments) to every
// alarmId in one transaction, so a bulk-resolve action either fully succeeds or fully rolls back.
export const bulkUpsertAlarmResolutionsInDB = async (alarmIds, { catalogHelpful, closedVia, notes, resolvedBy, findings = [], solutions = [], attachments = [] }) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const resolutionIdsByAlarmId = {};
        for (const alarmId of alarmIds) {
            const { rows: [resolution] } = await client.query(
                `INSERT INTO iom.alarm_resolutions (monitoring_alarm_id, catalog_helpful, closed_via, notes, resolution_updated_by, resolution_updated_at)
                 VALUES ($1, $2, $3, $4, $5, NOW())
                 ON CONFLICT (monitoring_alarm_id) DO UPDATE
                 SET catalog_helpful       = EXCLUDED.catalog_helpful,
                     closed_via            = EXCLUDED.closed_via,
                     notes                 = EXCLUDED.notes,
                     resolution_updated_by = EXCLUDED.resolution_updated_by,
                     resolution_updated_at = NOW()
                 RETURNING id`,
                [alarmId, catalogHelpful || null, closedVia || null, notes || null, resolvedBy]
            );
            const resolutionId = resolution.id;
            resolutionIdsByAlarmId[alarmId] = resolutionId;

            await client.query(`DELETE FROM iom.alarm_resolution_findings WHERE resolution_id = $1`, [resolutionId]);
            for (const f of findings) {
                await client.query(
                    `INSERT INTO iom.alarm_resolution_findings (resolution_id, finding_id, custom_finding)
                     VALUES ($1, $2, $3)`,
                    [resolutionId, f.findingId || null, f.customFinding || null]
                );
            }

            await client.query(`DELETE FROM iom.alarm_resolution_solutions WHERE resolution_id = $1`, [resolutionId]);
            for (const s of solutions) {
                await client.query(
                    `INSERT INTO iom.alarm_resolution_solutions (resolution_id, solution_id, custom_solution)
                     VALUES ($1, $2, $3)`,
                    [resolutionId, s.solutionId || null, s.customSolution || null]
                );
            }

            await client.query(`DELETE FROM iom.alarm_resolution_attachments WHERE resolution_id = $1`, [resolutionId]);
            for (const a of attachments) {
                await client.query(
                    `INSERT INTO iom.alarm_resolution_attachments (resolution_id, file_name, file_url, uploaded_by)
                     VALUES ($1, $2, $3, $4)`,
                    [resolutionId, a.fileName, a.fileUrl, a.uploadedBy]
                );
            }
        }

        await client.query('COMMIT');
        return resolutionIdsByAlarmId;
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(`Error in bulkUpsertAlarmResolutionsInDB: ${error.message}`);
        throw error;
    } finally {
        client.release();
    }
};

export const getIomAlarmsByTimestampRangeFromDB = async (farmId, start, end) => {
    try {
        const result = await pool.query(
            `SELECT ${ALARM_COLUMNS_WITH_RESOLUTION}
             FROM iom.monitoring_alarms ma
             LEFT JOIN iom.alarm_resolutions ar ON ar.monitoring_alarm_id = ma.id
             WHERE ma.farm_id = $1
               AND ma.alarm_occurred_at BETWEEN $2 AND $3
               AND ma.sensor_type = '${SENSOR_TYPE.FEEDER}'
               AND LOWER(ma.severity) = 'critical'
               AND ${EXCLUDED_SUB_CATEGORY_SQL}
             ORDER BY ma.alarm_occurred_at DESC`,
            [farmId, start, end]
        );
        return result.rows;
    } catch (error) {
        logger.error(`Error in getIomAlarmsByTimestampRangeFromDB: ${error.message}`);
        throw error;
    }
};

export const getIomAlarmsByLocationAndDateRangeFromDB = async (sensorLocationId, startDate, endDate) => {
    try {
        const result = await pool.query(
            `SELECT ${ALARM_COLUMNS_WITH_RESOLUTION}
             FROM iom.monitoring_alarms ma
             LEFT JOIN iom.alarm_resolutions ar ON ar.monitoring_alarm_id = ma.id
             WHERE ma.sensor_location_id = $1 AND ma.date BETWEEN $2 AND $3 AND LOWER(ma.severity) != 'info'
               AND ${EXCLUDED_SUB_CATEGORY_SQL}
             ORDER BY ma.alarm_occurred_at DESC`,
            [sensorLocationId, startDate, endDate]
        );
        return result.rows;
    } catch (error) {
        logger.error(`Error in getIomAlarmsByLocationAndDateRangeFromDB: ${error.message}`);
        throw error;
    }
};

// Alarm history for a single device (sensor_location_id) within a datetime range,
// optionally filtered to a list of categories. Omitting/empty categories returns
// alarms of every category that occurred in the window. Returns only the fields
// the drill-down needs: category, subCategory, severity, alarmOccurredAt,
// alarmResolvedAt, durationSeconds, isAlarmResolved. Optional `filters` applies
// the shared dashboard filters (window excluded -- it is positional here).
export const getIomAlarmsByLocationCategoriesAndDateTimeRangeFromDB = async (sensorLocationId, categories = [], startDateTime, endDateTime, filters = {}) => {
    try {
        const params = [sensorLocationId, startDateTime, endDateTime];
        const whereMa = alarmStatsFilterSql(filters, params)('ma');
        let categoryFilter = '';
        if (Array.isArray(categories) && categories.length > 0) {
            params.push(categories);
            categoryFilter = `AND ma.category = ANY($${params.length})`;
        }
        const result = await pool.query(
            `SELECT
                ma.category              AS "category",
                ma.sub_category          AS "subCategory",
                ma.severity              AS "severity",
                ma.alarm_occurred_at     AS "alarmOccurredAt",
                ma.alarm_resolved_at     AS "alarmResolvedAt",
                ma.duration              AS "durationSeconds",
                ma.is_alarm_resolved     AS "isAlarmResolved"
             FROM iom.monitoring_alarms ma
             WHERE ma.sensor_location_id = $1
               AND ma.alarm_occurred_at BETWEEN $2 AND $3
               ${categoryFilter}
               AND ${whereMa}
             ORDER BY ma.alarm_occurred_at DESC`,
            params
        );
        return result.rows;
    } catch (error) {
        logger.error(`Error in getIomAlarmsByLocationCategoriesAndDateTimeRangeFromDB: ${error.message}`);
        throw error;
    }
};

export const getIomAlarmTypesListBySensorTypeFromDB = async (sensorTypes) => {
    try {
        const sensorTypeList = sensorTypes?.length ? sensorTypes : null;
        const sql = `
            SELECT
                id::INTEGER      AS "alarmTypeId",
                alarm_code       AS "alarmCode",
                alarm_name       AS "alarmName",
                severity,
                sensor_type      AS "sensorType"
            FROM iom.alarm_types
            WHERE is_active = true
              AND ($1::text[] IS NULL OR sensor_type = ANY($1))
            ORDER BY severity DESC, alarm_name
        `;
        const result = await pool.query(sql, [sensorTypeList]);
        return result.rows;
    } catch (error) {
        logger.error(`Error in getIomAlarmTypesListBySensorTypeFromDB: ${error.message}`);
        throw error;
    }
};

export const getIomAlarmTypesBySensorTypeFromDB = async (sensorType) => {
    try {
        const sql = `
            SELECT
                a.alarm_code     AS "alarmCode",
                a.alarm_name     AS "alarmName",
                a.severity,
                a.sensor_type    AS "sensorType",
                COALESCE(
                    JSON_AGG(DISTINCT f.finding_text) FILTER (WHERE f.finding_text IS NOT NULL),
                    '[]'
                ) AS findings,
                COALESCE(
                    JSON_AGG(DISTINCT f.finding_text_es) FILTER (WHERE f.finding_text_es IS NOT NULL),
                    '[]'
                ) AS "findingsEs",
                COALESCE(
                    JSON_AGG(DISTINCT s.solution_text) FILTER (WHERE s.solution_text IS NOT NULL),
                    '[]'
                ) AS solutions,
                COALESCE(
                    JSON_AGG(DISTINCT s.solution_text_es) FILTER (WHERE s.solution_text_es IS NOT NULL),
                    '[]'
                ) AS "solutionsEs"
            FROM iom.alarm_types a
            LEFT JOIN iom.findings f ON f.alarm_type_id = a.id
            LEFT JOIN iom.solutions s ON s.alarm_type_id = a.id
            WHERE a.is_active = true
              AND ($1::text IS NULL OR a.sensor_type = $1)
            GROUP BY a.id, a.alarm_code, a.alarm_name, a.severity, a.sensor_type
            ORDER BY a.severity DESC, a.alarm_name
        `;
        const result = await pool.query(sql, [sensorType || null]);
        return result.rows;
    } catch (error) {
        logger.error(`Error in getIomAlarmTypesBySensorTypeFromDB: ${error.message}`);
        throw error;
    }
};

export const getIomAlarmTypeByIdFromDB = async (alarmTypeId) => {
    try {
        const sql = `
            SELECT
                a.id::INTEGER    AS "alarmTypeId",
                a.alarm_code     AS "alarmCode",
                a.alarm_name     AS "alarmName",
                a.severity,
                a.sensor_type    AS "sensorType",
                COALESCE(
                    JSON_AGG(DISTINCT f.finding_text) FILTER (WHERE f.finding_text IS NOT NULL),
                    '[]'
                ) AS findings,
                COALESCE(
                    JSON_AGG(DISTINCT f.finding_text_es) FILTER (WHERE f.finding_text_es IS NOT NULL),
                    '[]'
                ) AS "findingsEs",
                COALESCE(
                    JSON_AGG(DISTINCT s.solution_text) FILTER (WHERE s.solution_text IS NOT NULL),
                    '[]'
                ) AS solutions,
                COALESCE(
                    JSON_AGG(DISTINCT s.solution_text_es) FILTER (WHERE s.solution_text_es IS NOT NULL),
                    '[]'
                ) AS "solutionsEs"
            FROM iom.alarm_types a
            LEFT JOIN iom.findings f ON f.alarm_type_id = a.id
            LEFT JOIN iom.solutions s ON s.alarm_type_id = a.id
            WHERE a.id = $1
            GROUP BY a.id, a.alarm_code, a.alarm_name, a.severity, a.sensor_type
        `;
        const result = await pool.query(sql, [alarmTypeId]);
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`Error in getIomAlarmTypeByIdFromDB: ${error.message}`);
        throw error;
    }
};

// Findings and solutions catalog for a given alarm type.
export const getFindingsAndSolutionsByAlarmTypeIdFromDB = async (alarmTypeId) => {
    try {
        const [findingsResult, solutionsResult] = await Promise.all([
            pool.query(
                `SELECT id, finding_text AS "findingText", finding_text_es AS "findingTextEs"
                 FROM iom.findings
                 WHERE alarm_type_id = $1
                 ORDER BY id`,
                [alarmTypeId]
            ),
            pool.query(
                `SELECT id, solution_text AS "solutionText", solution_text_es AS "solutionTextEs"
                 FROM iom.solutions
                 WHERE alarm_type_id = $1
                 ORDER BY id`,
                [alarmTypeId]
            ),
        ]);
        return { findings: findingsResult.rows, solutions: solutionsResult.rows };
    } catch (error) {
        logger.error(`Error in getFindingsAndSolutionsByAlarmTypeIdFromDB: ${error.message}`);
        throw error;
    }
};

// Reconciles the findings/solutions catalog for an alarm type against the given lists:
// items with an id are updated in place, items without an id are created,
// and any existing rows whose id is not present in the payload are deleted.
export const upsertFindingsAndSolutionsForAlarmTypeIdInDB = async (alarmTypeId, { findings = [], solutions = [] }) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const findingRows = [];
        const keepFindingIds = [];
        for (const f of findings) {
            if (f.id) {
                const { rows } = await client.query(
                    `UPDATE iom.findings SET finding_text = $1, finding_text_es = $2
                     WHERE id = $3 AND alarm_type_id = $4
                     RETURNING id, finding_text AS "findingText", finding_text_es AS "findingTextEs"`,
                    [f.findingText, f.findingTextEs, f.id, alarmTypeId]
                );
                if (rows[0]) {
                    findingRows.push(rows[0]);
                    keepFindingIds.push(rows[0].id);
                }
            } else {
                const { rows } = await client.query(
                    `INSERT INTO iom.findings (alarm_type_id, finding_text, finding_text_es)
                     VALUES ($1, $2, $3)
                     RETURNING id, finding_text AS "findingText", finding_text_es AS "findingTextEs"`,
                    [alarmTypeId, f.findingText, f.findingTextEs]
                );
                findingRows.push(rows[0]);
                keepFindingIds.push(rows[0].id);
            }
        }
        await client.query(
            `DELETE FROM iom.findings WHERE alarm_type_id = $1 AND NOT (id = ANY($2::bigint[]))`,
            [alarmTypeId, keepFindingIds]
        );

        const solutionRows = [];
        const keepSolutionIds = [];
        for (const s of solutions) {
            if (s.id) {
                const { rows } = await client.query(
                    `UPDATE iom.solutions SET solution_text = $1, solution_text_es = $2
                     WHERE id = $3 AND alarm_type_id = $4
                     RETURNING id, solution_text AS "solutionText", solution_text_es AS "solutionTextEs"`,
                    [s.solutionText, s.solutionTextEs, s.id, alarmTypeId]
                );
                if (rows[0]) {
                    solutionRows.push(rows[0]);
                    keepSolutionIds.push(rows[0].id);
                }
            } else {
                const { rows } = await client.query(
                    `INSERT INTO iom.solutions (alarm_type_id, solution_text, solution_text_es)
                     VALUES ($1, $2, $3)
                     RETURNING id, solution_text AS "solutionText", solution_text_es AS "solutionTextEs"`,
                    [alarmTypeId, s.solutionText, s.solutionTextEs]
                );
                solutionRows.push(rows[0]);
                keepSolutionIds.push(rows[0].id);
            }
        }
        await client.query(
            `DELETE FROM iom.solutions WHERE alarm_type_id = $1 AND NOT (id = ANY($2::bigint[]))`,
            [alarmTypeId, keepSolutionIds]
        );

        await client.query('COMMIT');
        return { findings: findingRows, solutions: solutionRows };
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(`Error in upsertFindingsAndSolutionsForAlarmTypeIdInDB: ${error.message}`);
        throw error;
    } finally {
        client.release();
    }
};

export const getIomAlarmTypeByCodeAndSensorTypeFromDB = async (alarmCode, sensorType) => {
    try {
        const sql = `
            SELECT
                a.alarm_code     AS "alarmCode",
                a.alarm_name     AS "alarmName",
                a.severity,
                a.sensor_type    AS "sensorType",
                COALESCE(
                    JSON_AGG(DISTINCT f.finding_text) FILTER (WHERE f.finding_text IS NOT NULL),
                    '[]'
                ) AS findings,
                COALESCE(
                    JSON_AGG(DISTINCT f.finding_text_es) FILTER (WHERE f.finding_text_es IS NOT NULL),
                    '[]'
                ) AS "findingsEs",
                COALESCE(
                    JSON_AGG(DISTINCT s.solution_text) FILTER (WHERE s.solution_text IS NOT NULL),
                    '[]'
                ) AS solutions,
                COALESCE(
                    JSON_AGG(DISTINCT s.solution_text_es) FILTER (WHERE s.solution_text_es IS NOT NULL),
                    '[]'
                ) AS "solutionsEs"
            FROM iom.alarm_types a
            LEFT JOIN iom.findings f ON f.alarm_type_id = a.id
            LEFT JOIN iom.solutions s ON s.alarm_type_id = a.id
            WHERE a.is_active = true
              AND a.alarm_code = $1
              AND a.sensor_type = $2
            GROUP BY a.id, a.alarm_code, a.alarm_name, a.severity, a.sensor_type
        `;
        const result = await pool.query(sql, [alarmCode, sensorType]);
        return result.rows[0] || null;
    } catch (error) {
        logger.error(`Error in getIomAlarmTypeByCodeAndSensorTypeFromDB: ${error.message}`);
        throw error;
    }
};
