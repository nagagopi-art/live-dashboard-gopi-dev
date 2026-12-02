import 'dotenv/config';
import { formatInTimeZone } from 'date-fns-tz';
import { pool } from "../../interfaces/db/db_context.js";
import { logger } from "../../interfaces/logger.js";
import { getFeederDetailsByLocationsIdsFromDB } from "../../interfaces/db/device.js";
import { getFeederReadingsByLocationIds } from "../../interfaces/kv.js";
import { insertMonitoringAlarmFromDB, getLatestIomAlarmsFromDB, resolveIomMonitoringAlarmToDB, escalateIomMonitoringAlarmToDB } from "../../interfaces/db/alarms/monitoring_alarms.js";
import { pushAlarmsToSocket } from "../../utils/push-alarms-to-socket.js";
import { SENSOR_TYPE, IOM_FEEDER_CATEGORY, SUB_CATEGORY, FDC_RESTART_TRIGGER_REASON, JKONG_MOTOR_RESTART_REASON, GREY_MOTOR_RESTART_REASON } from "../../enum.js";

export const computeFeederSessionsJob = async () => {
    try {
        await pool.query(`SELECT iot.compute_feeder_sessions('1 day')`);
        console.log('Feeder sessions computed successfully...');
    } catch (error) {
        logger.error(error);
    }
};

const OFFLINE_ALARM_CODE = { WARNING: 'OFFLINE_15M', CRITICAL: 'OFFLINE_60M' };

// Raises/escalates/resolves feeder OFFLINE_15M (warning) / OFFLINE_60M (critical) alarms off
// iot.feeder_sessions (kept current by computeFeederSessionsJob, scheduled just before this job).
// Self-healing like computeFeederSessionsJob's STEP C: reconciles current DB state each run instead
// of relying on a time window since the last run, so a missed/delayed run can't leave alarms stuck.
export const processFeederOfflineAlarmsJob = async () => {
    try {
        const [{ rows: ongoingSessions }, openAlarmsByLocation] = await Promise.all([
            pool.query(`
                SELECT feeder_location_id AS "locationId", went_offline_at AS "wentOfflineAt"
                FROM iot.feeder_sessions
                WHERE is_ongoing = true
            `),
            getLatestIomAlarmsFromDB(SENSOR_TYPE.FEEDER)
        ]);

        const isOfflineAlarm = (a) => a.alarmCode === OFFLINE_ALARM_CODE.WARNING || a.alarmCode === OFFLINE_ALARM_CODE.CRITICAL;
        const ongoingLocationIds = new Set(ongoingSessions.map(s => s.locationId));

        // Locations with an open OFFLINE alarm whose session is no longer ongoing -> feeder is back online
        const toResolveLocationIds = Object.entries(openAlarmsByLocation)
            .filter(([locationId, alarms]) => !ongoingLocationIds.has(locationId) && alarms.some(isOfflineAlarm))
            .map(([locationId]) => locationId);

        // Ongoing sessions offline for >= 15 minutes -> candidates to open/escalate an alarm
        const now = Date.now();
        const toProcess = ongoingSessions.filter(s => now - new Date(s.wentOfflineAt).getTime() >= 15 * 60 * 1000);

        if (toResolveLocationIds.length === 0 && toProcess.length === 0) return;

        const allLocationIds = [...new Set([...toResolveLocationIds, ...toProcess.map(s => s.locationId)])];
        const [locationDetails, cameOnlineRows, latestReadings] = await Promise.all([
            getFeederDetailsByLocationsIdsFromDB(allLocationIds),
            toResolveLocationIds.length > 0
                ? pool.query(`
                    SELECT DISTINCT ON (feeder_location_id)
                           feeder_location_id AS "locationId",
                           came_online_at     AS "cameOnlineAt",
                           came_online_epoch  AS "cameOnlineEpoch"
                    FROM iot.feeder_sessions
                    WHERE feeder_location_id = ANY($1)
                    ORDER BY feeder_location_id, went_offline_epoch DESC
                `, [toResolveLocationIds]).then(r => r.rows)
                : Promise.resolve([]),
            // Redis' last-known reading per feeder (feeder:{locationId}:data) -- used to stamp the
            // alarm with the motor_type in effect when the feeder was last seen, since a device
            // that's offline isn't sending readings for compute_feeder_sessions to pick up.
            getFeederReadingsByLocationIds(toProcess.map(s => s.locationId))
        ]);

        const detailsByLocation = new Map(locationDetails.map(d => [d.locationId, d]));
        const cameOnlineByLocation = new Map(cameOnlineRows.map(r => [r.locationId, r]));
        const motorTypeByLocation = new Map(latestReadings.map(r => [r.feederLocationId, r.motorType]));
        const fdcRstTrigRsnByLocation = new Map(latestReadings.map(r => [r.feederLocationId, r.FdcRstTrigRsn]));
        const fdcRestartReasonByLocation = new Map(latestReadings.map(r => [r.feederLocationId, r.fdcRestartReason]));
        const touchedAlarms = [];

        // 1. Resolve alarms for feeders that came back online, using the actual came-online time.
        // category is looked up from the actual open alarm rather than assumed, since OFFLINE_15M
        // and OFFLINE_60M now carry different IOM_FEEDER_CATEGORY values (Offline >15m / >60m).
        for (const locationId of toResolveLocationIds) {
            const offlineAlarm = (openAlarmsByLocation[locationId] || []).find(isOfflineAlarm);
            if (!offlineAlarm) continue;
            // The session's own came_online_at / came_online_epoch are the moment the feeder
            // reconnected -- use them directly for alarm_resolved_at / alarm_resolved_epoch.
            const cameOnline = cameOnlineByLocation.get(locationId);
            const resolvedAt = new Date(cameOnline?.cameOnlineAt || new Date());
            const resolvedEpoch = Number(cameOnline?.cameOnlineEpoch) || Math.floor(resolvedAt.getTime() / 1000);
            // Record the resolve date in the feeder's farm timezone, matching how the occurrence
            // `date` is stamped, instead of leaving the DB to fall back to support.farms.
            const resolveTz = detailsByLocation.get(locationId)?.timezone || 'UTC';
            const resolved = await resolveIomMonitoringAlarmToDB({
                sensorLocationId: locationId,
                category: offlineAlarm.category,
                subCategory: offlineAlarm.subCategory,
                resolvedAt: resolvedAt.toISOString(),
                resolvedDate: formatInTimeZone(resolvedAt, resolveTz, 'yyyy-MM-dd'),
                resolvedEpoch
            });
            touchedAlarms.push(...resolved);
        }

        // 2. Open OFFLINE_15M, or escalate to OFFLINE_60M, for feeders still offline
        for (const { locationId, wentOfflineAt } of toProcess) {
            const details = detailsByLocation.get(locationId);
            if (!details) continue;

            const existingAlarms = openAlarmsByLocation[locationId] || [];
            if (existingAlarms.some(a => a.alarmCode === OFFLINE_ALARM_CODE.CRITICAL)) continue;

            const hasWarning = existingAlarms.some(a => a.alarmCode === OFFLINE_ALARM_CODE.WARNING);
            const minutesOffline = (now - new Date(wentOfflineAt).getTime()) / 60000;

            const { locationName = '', pondId = '', pondName = '', farmId = '', farmName = '', timezone = 'UTC', deviceId = null } = details;
            const occurredAtIso = new Date(wentOfflineAt).toISOString();
            const motorType = motorTypeByLocation.get(locationId) ?? 0;

            // Same code means a different thing depending on motor_type (Type-3/Jkong runs ESP32,
            // Type-2/Grey runs STM32), so resolve both to text before storing.
            const motorResetReasonMap = motorType === 3 ? JKONG_MOTOR_RESTART_REASON
                : motorType === 2 ? GREY_MOTOR_RESTART_REASON : null;
            const fdcRstTriggerReason = FDC_RESTART_TRIGGER_REASON[fdcRstTrigRsnByLocation.get(locationId)] ?? null;
            const fdcRestartReason = motorResetReasonMap?.[fdcRestartReasonByLocation.get(locationId)] ?? null;

            if (minutesOffline >= 60) {
                if (hasWarning) {
                    // Escalate the existing OFFLINE_15M row in place -> OFFLINE_60M, instead of
                    // resolving it and inserting a new row. Keeps the same alarm id/alarm_occurred_at,
                    // just bumps alarm_type/severity to critical.
                    const escalated = await escalateIomMonitoringAlarmToDB({
                        sensorLocationId: locationId,
                        sensorType: SENSOR_TYPE.FEEDER,
                        category: IOM_FEEDER_CATEGORY.OFFLINE_15M,
                        subCategory: SUB_CATEGORY.OFFLINE,
                        newAlarmCode: OFFLINE_ALARM_CODE.CRITICAL,
                        newCategory: IOM_FEEDER_CATEGORY.OFFLINE_60M
                    });
                    touchedAlarms.push(...escalated);
                } else {
                    const inserted = await insertMonitoringAlarmFromDB({
                        deviceId,
                        sensorType: SENSOR_TYPE.FEEDER,
                        sensorLocationId: locationId, sensorLocationName: locationName,
                        farmId, farmName, pondId, pondName,
                        category: IOM_FEEDER_CATEGORY.OFFLINE_60M, subCategory: SUB_CATEGORY.OFFLINE,
                        alarmOccurredAt: occurredAtIso,
                        date: formatInTimeZone(new Date(wentOfflineAt), timezone, 'yyyy-MM-dd'),
                        alarmCode: OFFLINE_ALARM_CODE.CRITICAL,
                        motorType, fdcRstTriggerReason, fdcRestartReason
                    });
                    if (inserted) touchedAlarms.push(inserted);
                }
            } else if (!hasWarning) {
                const inserted = await insertMonitoringAlarmFromDB({
                    deviceId,
                    sensorType: SENSOR_TYPE.FEEDER,
                    sensorLocationId: locationId, sensorLocationName: locationName,
                    farmId, farmName, pondId, pondName,
                    category: IOM_FEEDER_CATEGORY.OFFLINE_15M, subCategory: SUB_CATEGORY.OFFLINE,
                    alarmOccurredAt: occurredAtIso,
                    date: formatInTimeZone(new Date(wentOfflineAt), timezone, 'yyyy-MM-dd'),
                    alarmCode: OFFLINE_ALARM_CODE.WARNING,
                    motorType, fdcRstTriggerReason, fdcRestartReason
                });
                if (inserted) touchedAlarms.push(inserted);
            }
        }

        await pushAlarmsToSocket(touchedAlarms);

        logger.info('Feeder offline alarms processed successfully...');
    } catch (error) {
        logger.error(error);
    }
};
