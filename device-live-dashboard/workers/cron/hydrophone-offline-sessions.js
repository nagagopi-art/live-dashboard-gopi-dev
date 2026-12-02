import 'dotenv/config';
import { formatInTimeZone } from 'date-fns-tz';
import { pool, hydrophonePool } from "../../interfaces/db/db_context.js";
import { logger } from "../../interfaces/logger.js";
import { getHydrophoneDetailsByLocationIdsFromDB } from "../../interfaces/db/hydrophone.js";
import { getLatestHydrophoneFwVersionsFromELK } from "../../interfaces/elk.js";
import { insertMonitoringAlarmFromDB, getLatestIomAlarmsFromDB, resolveIomMonitoringAlarmToDB } from "../../interfaces/db/alarms/monitoring_alarms.js";
import { pushAlarmsToSocket } from "../../utils/push-alarms-to-socket.js";
import { enqueueWhatsAppMessages } from "../../interfaces/whatsapp-queue.js";
import { getFeedmonAlarmCode } from "../../utils/iom-alarms/feedmon.js";
import { SENSOR_TYPE } from "../../enum.js";

export const computeHydrophoneSessionsJob = async () => {
    try {
        await pool.query(`SELECT iot.compute_hydrophone_sessions('1 day')`);
        console.log('Hydrophone sessions computed successfully...');
    } catch (error) {
        logger.error(error);
    }
};

const INTAKE_CONTROLLER_ALARM = getFeedmonAlarmCode(204);

const sameSecond = (a, b) => Math.floor(new Date(a).getTime() / 1000) === Math.floor(new Date(b).getTime() / 1000);

const WHATSAPP_ALERTS = {
    INTAKE: {
        title: 'Hydrophone Intake Not Posting',
        source: 'intake-controller-alarms',
        enabledFlag: 'HYDROPHONE_INTAKE_WHATSAPP_ENABLED'
    },
    RESPONSE_READINGS: {
        title: 'Hydrophone Graph Response Not Received',
        source: 'hydrophone-response-readings',
        enabledFlag: 'HYDROPHONE_RESPONSE_WHATSAPP_ENABLED'
    }
};

// One Periskope message per farm listing every hydrophone in newAlarms
// ({ farmId, pondName, hydrophoneLocationId, hydrophoneLocationName, lastSeenAt }),
// one "pond - location (duration, FW x), ..." line per pond; fwVersion is the latest from ELK.
// Only sends when the alert's enabledFlag env var is 'true'.
// Farm -> group chat ids (shared by all alerts): HYDROPHONE_INTAKE_FARM_WHATSAPP_CONFIG = {"<farmId>": ["<groupId>@g.us", ...]}.
const sendHydrophoneWhatsAppAlerts = async (newAlarms, alert) => {
    if (process.env[alert.enabledFlag] !== 'true') return;
    if (newAlarms.length === 0) return;
    let farmWhatsappConfig = {};
    try {
        farmWhatsappConfig = JSON.parse(process.env.HYDROPHONE_INTAKE_FARM_WHATSAPP_CONFIG || '{}');
    } catch (error) {
        logger.error(`[HydrophoneWhatsApp] Invalid HYDROPHONE_INTAKE_FARM_WHATSAPP_CONFIG: ${error.message}`);
        return;
    }

    let fwVersionByLocationId = new Map();
    try {
        fwVersionByLocationId = await getLatestHydrophoneFwVersionsFromELK(14, [...new Set(newAlarms.map(a => a.hydrophoneLocationId))]);
    } catch (error) {
        logger.error(`[HydrophoneWhatsApp] fwVersion lookup failed, sending without it: ${error.message}`);
    }

    const alarmsByFarm = new Map();
    for (const a of newAlarms) {
        if (!alarmsByFarm.has(a.farmId)) alarmsByFarm.set(a.farmId, []);
        alarmsByFarm.get(a.farmId).push(a);
    }

    for (const [farmId, alarms] of alarmsByFarm) {
        const chatIds = farmWhatsappConfig[farmId];
        if (!chatIds || chatIds.length === 0) {
            logger.warn(`[HydrophoneWhatsApp] No WhatsApp chat IDs configured for farm ${farmId}`);
            continue;
        }

        alarms.sort((a, b) => a.pondName.localeCompare(b.pondName, undefined, { numeric: true })
            || a.hydrophoneLocationName.localeCompare(b.hydrophoneLocationName, undefined, { numeric: true }));
        const now = Date.now();
        const fmtDuration = (from) => {
            const mins = Math.max(0, Math.floor((now - new Date(from).getTime()) / 60000));
            return mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`;
        };

        const alarmsByPond = new Map();
        for (const a of alarms) {
            if (!alarmsByPond.has(a.pondName)) alarmsByPond.set(a.pondName, []);
            alarmsByPond.get(a.pondName).push(a);
        }
        const message = [
            alert.title,
            `Affected: ${alarms.length} (${alarmsByPond.size} pond${alarmsByPond.size === 1 ? '' : 's'})`,
            ``,
            ...[...alarmsByPond].map(([pondName, pondAlarms]) =>
                `${pondName} - ${pondAlarms.map(a => {
                    const fwVersion = fwVersionByLocationId.get(a.hydrophoneLocationId)?.fwVersion;
                    return `${a.hydrophoneLocationName} (${fmtDuration(a.lastSeenAt)}${fwVersion != null ? `, FW ${fwVersion}` : ''})`;
                }).join(', ')}`)
        ].join('\n');

        try {
            const results = await enqueueWhatsAppMessages(chatIds, {
                provider: 'periskope',
                message,
                phone: process.env.PERISKCOPE_NUMBER,
                apiKey: process.env.PERISKCOPE_API_KEY,
                source: alert.source
            });
            const failed = results.filter(r => !r.queued);
            if (failed.length) {
                logger.error(`[HydrophoneWhatsApp] ${failed.length}/${results.length} not queued for farm ${farmId} (${failed.map(f => f.reason).join('; ')})`);
            }
        } catch (error) {
            logger.error(`[HydrophoneWhatsApp] Error sending WhatsApp alert for farm ${farmId}:`, error);
        }
    }
};

export const processHydrophoneIntakeAlarmsJob = async () => {
    try {
        const { alarmCode, category, subCategory } = INTAKE_CONTROLLER_ALARM;
        const [{ rows: ongoingSessions }, openAlarmsByLocation] = await Promise.all([
            pool.query(`
                SELECT hydrophone_location_id AS "locationId", went_offline_at AS "wentOfflineAt"
                FROM iot.hydrophone_sessions
                WHERE is_ongoing = true
            `),
            getLatestIomAlarmsFromDB(SENSOR_TYPE.FEEDMON)
        ]);

        const isIntakeAlarm = (a) => a.alarmCode === alarmCode && a.subCategory === subCategory;
        const ongoingLocationIds = new Set(ongoingSessions.map(s => s.locationId));

        const toResolveLocationIds = Object.entries(openAlarmsByLocation)
            .filter(([locationId, alarms]) => !ongoingLocationIds.has(locationId) && alarms.some(isIntakeAlarm))
            .map(([locationId]) => locationId);

        const now = Date.now();
        const toProcess = ongoingSessions.filter(s => now - new Date(s.wentOfflineAt).getTime() >= 15 * 60 * 1000);

        if (toResolveLocationIds.length === 0 && toProcess.length === 0) return;

        const allLocationIds = [...new Set([...toResolveLocationIds, ...toProcess.map(s => s.locationId)])];
        const [locationDetails, closedSessionRows] = await Promise.all([
            getHydrophoneDetailsByLocationIdsFromDB(allLocationIds),
            toResolveLocationIds.length > 0
                ? pool.query(`
                    SELECT hydrophone_location_id AS "locationId",
                           went_offline_at        AS "wentOfflineAt",
                           came_online_at         AS "cameOnlineAt",
                           came_online_epoch      AS "cameOnlineEpoch"
                    FROM iot.hydrophone_sessions
                    WHERE hydrophone_location_id = ANY($1)
                      AND is_ongoing = false
                `, [toResolveLocationIds]).then(r => r.rows)
                : Promise.resolve([])
        ]);

        const detailsByLocation = new Map(locationDetails.map(d => [d.hydrophoneLocationId, d]));
        const touchedAlarms = [];
        const newAlarms = [];

        for (const locationId of toResolveLocationIds) {
            const intakeAlarm = (openAlarmsByLocation[locationId] || []).find(isIntakeAlarm);
            if (!intakeAlarm) continue;
            const session = closedSessionRows.find(s => s.locationId === locationId && sameSecond(s.wentOfflineAt, intakeAlarm.alarmOccurredAt));
            if (!session) continue;

            const resolvedAt = new Date(session.cameOnlineAt);
            const resolvedEpoch = Number(session.cameOnlineEpoch) || Math.floor(resolvedAt.getTime() / 1000);
            const resolveTz = detailsByLocation.get(locationId)?.timezone || 'UTC';
            const resolved = await resolveIomMonitoringAlarmToDB({
                sensorLocationId: locationId,
                category: intakeAlarm.category,
                subCategory: intakeAlarm.subCategory,
                resolvedAt: resolvedAt.toISOString(),
                resolvedDate: formatInTimeZone(resolvedAt, resolveTz, 'yyyy-MM-dd'),
                resolvedEpoch
            });
            touchedAlarms.push(...resolved);
        }
        for (const { locationId, wentOfflineAt } of toProcess) {
            const details = detailsByLocation.get(locationId);
            if (!details) continue;
            if ((openAlarmsByLocation[locationId] || []).some(isIntakeAlarm)) continue;

            const { hydrophoneLocationName = '', pondId = '', pondName = '', farmId = '', farmName = '', timezone = 'UTC', deviceId = null } = details;
            const inserted = await insertMonitoringAlarmFromDB({
                deviceId,
                sensorType: SENSOR_TYPE.FEEDMON,
                sensorLocationId: locationId, sensorLocationName: hydrophoneLocationName,
                farmId, farmName, pondId, pondName,
                alarmCode, category, subCategory,
                alarmOccurredAt: new Date(wentOfflineAt).toISOString(),
                date: formatInTimeZone(new Date(wentOfflineAt), timezone, 'yyyy-MM-dd')
            });
            if (inserted) {
                touchedAlarms.push(inserted);
                newAlarms.push({ farmId, timezone, pondName, hydrophoneLocationId: locationId, hydrophoneLocationName, deviceId, lastSeenAt: wentOfflineAt });
            }
        }

        await pushAlarmsToSocket(touchedAlarms);
        await sendHydrophoneWhatsAppAlerts(newAlarms, WHATSAPP_ALERTS.INTAKE);

        logger.info('Hydrophone intake controller alarms processed successfully...');
    } catch (error) {
        logger.error(error);
    }
};

// Stateless: on each 15-min run, alerts hydrophones whose last response reading was received
// (createdat) 15-30 min before the current 15-min boundary, so each outage is messaged once.
export const processHydrophoneResponseReadingsAlertsJob = async () => {
    try {
        if (process.env[WHATSAPP_ALERTS.RESPONSE_READINGS.enabledFlag] !== 'true') return;
        const { rows } = await hydrophonePool.query(`
            SELECT deviceid AS "deviceId", location_id AS "locationId", createdat AS "lastSeenAt"
            FROM (
                SELECT DISTINCT ON (deviceid) deviceid, location_id, createdat
                FROM iot.hydrophone_response_readings
                WHERE "timestamp" > now() - interval '2 hours'
                ORDER BY deviceid, createdat DESC
            ) last_reading
            WHERE createdat <= time_bucket('15 minutes', now()) - interval '15 minutes'
              AND createdat >  time_bucket('15 minutes', now()) - interval '30 minutes'
              AND location_id IS NOT NULL
        `);
        if (rows.length === 0) return;

        const locationDetails = await getHydrophoneDetailsByLocationIdsFromDB([...new Set(rows.map(r => r.locationId))]);
        const detailsByLocation = new Map(locationDetails.map(d => [d.hydrophoneLocationId, d]));

        const newAlarms = rows
            .filter(r => detailsByLocation.has(r.locationId))
            .map(({ deviceId, locationId, lastSeenAt }) => {
                const { farmId, timezone, pondName, hydrophoneLocationName } = detailsByLocation.get(locationId);
                return { farmId, timezone, pondName, hydrophoneLocationId: locationId, hydrophoneLocationName, deviceId, lastSeenAt };
            });

        await sendHydrophoneWhatsAppAlerts(newAlarms, WHATSAPP_ALERTS.RESPONSE_READINGS);
        logger.info('Hydrophone response readings alerts processed successfully...');
    } catch (error) {
        logger.error(error);
    }
};
