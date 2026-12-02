import 'dotenv/config';
import { AckPolicy, connect, JSONCodec } from "nats";
import { formatInTimeZone } from 'date-fns-tz';
import { SENSOR_TYPE } from '../enum.js';
import { getHydrophoneDetailsByLocationIdsFromDB } from '../interfaces/db/hydrophone.js';
import { getLatestIomAlarmsFromDB, getLatestResolvedIomAlarmsFromDB, escalateIomMonitoringAlarmToDB } from '../interfaces/db/alarms/monitoring_alarms.js';
import { logger } from '../interfaces/logger.js';
import { pushIomMonitoringAlarmToNATS } from '../interfaces/nats/publisher.js';
import { getFeedmonAlarmCode, INFO_ALARMS, getFeedmonEscalationDetails } from '../utils/iom-alarms/feedmon.js';
import { pushAlarmsToSocket } from '../utils/push-alarms-to-socket.js';
import { ensureConsumer } from '../interfaces/nats/nats_context.js';

const nc = await connect({ servers: "localhost" });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

await ensureConsumer(jsm, "HYDROPHONE_TO_FEEDER_UPDATES", {
    name: "sync-feedmon-alarms-pg",
    durable_name: "sync-feedmon-alarms-pg",
    ack_policy: AckPolicy.Explicit,
});
const consumerA = await js.consumers.get("HYDROPHONE_TO_FEEDER_UPDATES", "sync-feedmon-alarms-pg");

const pull = async () => {
    let iter = await consumerA.fetch({ max_messages: 100, expires: 1000 });
    const faultFrames = [];
    const messagesAck = [];
    for await (const m of iter) {
        try {
            messagesAck.push(m);
            let item = jc.decode(m.msg.data);
            const { hydrophoneLocationId = "", epoch, faultActive = false, faultCodes = [], rssi = 0, isHistory = false } = item;

            if (faultActive === true && hydrophoneLocationId && faultCodes.length > 0 && epoch) {
                let dtFromEpoc = new Date(0);
                dtFromEpoc.setSeconds(epoch);
                let epochDate = dtFromEpoc.toISOString();

                faultFrames.push({
                    locationId: hydrophoneLocationId, epoch, epochDate, faultCodes, rssi, isHistory: !!isHistory
                });
            }
        } catch (error) {
            logger.error(error.message);
        }
    }

    if (faultFrames.length > 0) {
        try {
            await createFeedmonIomMonitoringAlarmsToDB(faultFrames);
            logger.info('Feedmon monitoring alarms processed successfully');
        } catch (error) {
            logger.error('Error inserting feedmon monitoring alarms', error);
        }
    }

    for (const m of messagesAck) {
        m.ack();
    }
};

const createFeedmonIomMonitoringAlarmsToDB = async (faultFrames = []) => {
    try {
        const alarms = [];
        for (const frame of faultFrames) {
            const { faultCodes, rssi } = frame;
            for (const { fc, fs } of faultCodes) {
                const feedmonAlarm = getFeedmonAlarmCode(Number(fc));
                if (!feedmonAlarm) continue;
                const { alarmCode, category, subCategory, severity } = feedmonAlarm;
                alarms.push({
                    ...frame, alarmCode, category, subCategory, severity,
                    isResolved: fs === 0,
                    faultValue: alarmCode === 'WEAK_SIGNAL' ? String(rssi) : ''
                });
            }
        }

        if (alarms.length === 0) return;

        const locationIds = [...new Set(alarms.map(a => a.locationId))];

        // Only locations with a history packet that might create a new alarm need the
        // resolved-alarms lookback -- avoids scanning resolved alarms for the whole batch.
        const historyCreateLocationIds = [...new Set(
            alarms.filter(a => a.isHistory && !a.isResolved).map(a => a.locationId)
        )];

        const [hydrophoneDetails, activeIomAlarms, resolvedIomAlarms] = await Promise.all([
            getHydrophoneDetailsByLocationIdsFromDB(locationIds),
            getLatestIomAlarmsFromDB(SENSOR_TYPE.FEEDMON),
            getLatestResolvedIomAlarmsFromDB(SENSOR_TYPE.FEEDMON, historyCreateLocationIds)
        ]);

        const hydrophoneDetailsMap = {};
        for (const d of hydrophoneDetails) hydrophoneDetailsMap[d.hydrophoneLocationId] = d;

        const savePromises = [];
        const escalationPromises = [];
        for (const alarm of alarms) {
            const { locationId, epoch, epochDate, alarmCode, category, subCategory, isResolved, faultValue, isHistory } = alarm;
            // Packet epoch (seconds) of this frame -- used for the alarm row's epoch / alarm_resolved_epoch.
            const frameEpochSec = Number(epoch) || Math.floor(new Date(epochDate).getTime() / 1000);

            const existingAlarms = activeIomAlarms[locationId] || [];
            const existingAlarm = existingAlarms.find(a => a.subCategory === subCategory && a.alarmCode === alarmCode);

            // Fault cleared (fs:0), not an event-log-only code: resolve the matching open alarm at this location
            // that opened before this frame's on-device epoch. Done before the hydrophoneDetail lookup below and
            // independent of it -- a clearing frame must still close a stale alarm even if the location is now
            // detached in the graph (getHydrophoneDetailsByLocationIdsFromDB would return nothing and the row
            // would be skipped). resolveIomMonitoringAlarmsToDB matches only on (location, category, sub_category),
            // so no farm/pond context is needed. duration (= alarm_resolved_epoch - epoch) is derived per row in
            // SQL by resolveIomMonitoringAlarmsToDB.
            if (isResolved && !INFO_ALARMS.includes(alarmCode)) {
                const escalation = getFeedmonEscalationDetails(alarmCode);
                const isOlder = a => new Date(a.alarmOccurredAt) < new Date(epochDate);
                const hasOlderEscalatedAlarm = !!escalation && existingAlarms.some(a =>
                    a.alarmCode === escalation.alarm_code && a.subCategory === subCategory && isOlder(a)
                );
                const hasOlderOpenAlarm = hasOlderEscalatedAlarm || existingAlarms.some(a =>
                    (a.subCategory === subCategory && a.alarmCode === alarmCode) && isOlder(a)
                );
                if (hasOlderOpenAlarm) {
                    const resolveTz = hydrophoneDetailsMap[locationId]?.timezone || 'UTC';
                    savePromises.push(pushIomMonitoringAlarmToNATS({
                        sensorType: SENSOR_TYPE.FEEDMON,
                        sensorLocationId: locationId,
                        alarmCode: hasOlderEscalatedAlarm ? escalation.alarm_code : alarmCode,
                        category: hasOlderEscalatedAlarm ? escalation.category : category,
                        subCategory,
                        alarmOccurredAt: epochDate,
                        isResolved: true,
                        alarmResolvedDate: formatInTimeZone(new Date(epochDate), resolveTz, 'yyyy-MM-dd'),
                        alarmResolvedEpoch: frameEpochSec
                    }));
                }
                continue;
            }

            const hydrophoneDetail = hydrophoneDetailsMap[locationId];
            if (!hydrophoneDetail) continue;

            const { deviceId = '', hydrophoneLocationName = '', pondId = '', pondName = '', farmId = '', farmName = '', timezone = 'UTC' } = hydrophoneDetail;
            // date == the farm-timezone-local calendar date of occurrence (stored in monitoring_alarms.date).
            const date = formatInTimeZone(new Date(epochDate), timezone, 'yyyy-MM-dd');

            const payload = () => ({
                deviceId, sensorType: SENSOR_TYPE.FEEDMON,
                sensorLocationId: locationId, sensorLocationName: hydrophoneLocationName,
                farmId, farmName, pondId, pondName,
                alarmCode, category, subCategory,
                alarmOccurredAt: epochDate, faultValue, date,
                epoch: frameEpochSec
            });

            // Info alarms: insert as immediately resolved (event log only, no open alarm) -- resolved at the same
            // instant it occurred, so the insert sets alarm_resolved_epoch = epoch and duration = 0; only
            // alarm_resolved_date (farm-local) needs to be passed. Only alarmCodes in INFO_ALARMS take this path --
            // an 'info'-severity code from an escalatable fault group (e.g. MONITOR_THREAD, MINOR_SERVICE) is
            // excluded from that list on purpose and falls through to the open/close flow below, so it stays open
            // long enough to reach the 15-minute escalation.
            if (INFO_ALARMS.includes(alarmCode)) {
                savePromises.push(pushIomMonitoringAlarmToNATS({
                    ...payload(), isResolved: true,
                    alarmResolvedDate: date
                }));
                continue;
            }

            if (!locationId) continue;

            // Alarm already open: escalate it in place (e.g. SUPPORT_THREAD -> SUPPORT_THREAD_15M) if it belongs
            // to an escalatable fault group and has been open 15+ minutes, instead of resolving it and inserting
            // a new row -- same alarm id/alarm_occurred_at/created_at are kept, only alarm_type/severity/category
            // move (see escalateIomMonitoringAlarmToDB / FEEDMON_ESCALATION_TARGETS). Either way, no duplicate row
            // is created for a fault that's already tracked.
            if (existingAlarm) {
                const escalation = getFeedmonEscalationDetails(existingAlarm.alarmCode);
                if (escalation) {
                    const openedAtSec = Math.floor(new Date(existingAlarm.alarmOccurredAt).getTime() / 1000);
                    if (frameEpochSec - openedAtSec >= 15 * 60) {
                        escalationPromises.push(escalateIomMonitoringAlarmToDB({
                            sensorLocationId: locationId,
                            sensorType: SENSOR_TYPE.FEEDMON,
                            category: existingAlarm.category,
                            subCategory: existingAlarm.subCategory,
                            newAlarmCode: escalation.alarm_code,
                            newCategory: escalation.category
                        }));
                    }
                }
                continue;
            }

            // History packets: skip if the same alarm (same alarmCode, category, subCategory) at this location was
            // already resolved after this packet's epochDate -- creating it now would re-open something already
            // superseded by a later resolution.
            if (isHistory) {
                const locationResolvedAlarms = resolvedIomAlarms[locationId] || [];
                const supersededByLaterResolution = locationResolvedAlarms.some(a =>
                    a.alarmCode === alarmCode && a.category === category && a.subCategory === subCategory &&
                    new Date(a.alarmResolvedAt) > new Date(epochDate)
                );
                if (supersededByLaterResolution) continue;
            }

            savePromises.push(pushIomMonitoringAlarmToNATS({ ...payload(), isResolved: false }));
        }

        const [, escalatedBatches] = await Promise.all([
            Promise.all(savePromises),
            Promise.all(escalationPromises)
        ]);

        const escalated = escalatedBatches.flat();
        if (escalated.length > 0) await pushAlarmsToSocket(escalated);
    } catch (error) {
        logger.error('Error processing feedmon IOM monitoring alarms:', error);
    }
};

pull();
setInterval(pull, 2000);
