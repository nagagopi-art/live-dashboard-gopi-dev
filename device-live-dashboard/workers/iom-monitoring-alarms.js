import 'dotenv/config';
import { AckPolicy, connect, JSONCodec } from 'nats';
import { insertBulkIomMonitoringAlarmsToDB, resolveIomMonitoringAlarmsToDB } from '../interfaces/db/alarms/monitoring_alarms.js';
import { pushAlarmsToSocket } from '../utils/push-alarms-to-socket.js';
import { ensureConsumer } from '../interfaces/nats/nats_context.js';
import { INFO_ALARMS as FEEDER_INFO_ALARMS } from '../utils/iom-alarms/feeder.js';
import { INFO_ALARMS as FEEDMON_INFO_ALARMS } from '../utils/iom-alarms/feedmon.js';
import { SUB_CATEGORY } from '../enum.js';

const INFO_ALARMS_BY_SENSOR_TYPE = {
    feeder: FEEDER_INFO_ALARMS,
    feedmon: FEEDMON_INFO_ALARMS,
};

const nc = await connect({ servers: process.env.NATS_HOST || 'localhost' });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

await ensureConsumer(jsm, 'IOM_MONITORING_ALARMS', {
    name: 'sync-iom-monitoring-alarms-pg',
    durable_name: 'sync-iom-monitoring-alarms-pg',
    ack_policy: AckPolicy.All,
});

const consumer = await js.consumers.get('IOM_MONITORING_ALARMS', 'sync-iom-monitoring-alarms-pg');

const pull = async () => {
    let iter = await consumer.fetch({ max_messages: 100, expires: 1000 });
    let dataToInsert = [];
    let messages = [];
    try {
        for await (const m of iter) {
            messages.push(m);
            const item = jc.decode(m.msg.data);
            if (item.alarmOccurredAt && !isNaN(Date.parse(item.alarmOccurredAt))) {
                const serverEpoch = Math.round(new Date().getTime() / 1000);
                const {
                    epoch = null,
                    deviceId = '',
                    sensorType = '',
                    sensorLocationId = '',
                    sensorLocationName = '',
                    farmId = '',
                    farmName = '',
                    pondId = '',
                    pondName = '',
                    alarmCode = '',
                    category = '',
                    subCategory = '',
                    alarmOccurredAt = '',
                    faultValue = '',
                    motorType = 0,
                    fdcRstTriggerReason = null,
                    fdcRestartReason = null,
                    isResolved = false,
                    date = '',
                    alarmData = null,
                    alarmResolvedDate = null,
                    alarmResolvedEpoch = null
                } = item;
                dataToInsert.push({
                    deviceId, sensorType, sensorLocationId, sensorLocationName,
                    farmId, farmName, pondId, pondName,
                    alarmCode, category, subCategory, alarmOccurredAt, faultValue, motorType,
                    fdcRstTriggerReason, fdcRestartReason, isResolved, date, alarmData,
                    alarmResolvedDate, alarmResolvedEpoch,
                    // Prefer the device packet epoch; fall back to server receive time (e.g. hydrophone).
                    epoch: Number.isFinite(Number(epoch)) && Number(epoch) > 0 ? Number(epoch) : serverEpoch
                });
            }
        }
        if (dataToInsert.length > 0) {
            const isInfoAlarm = item => (INFO_ALARMS_BY_SENSOR_TYPE[item.sensorType] || []).includes(item.alarmCode);
            // Diagnostic FDS event, not meant to surface to users (matches EXCLUDED_SUB_CATEGORY_SQL
            // in interfaces/db/alarms/monitoring_alarms.js) -- still persisted, just not pushed live.
            const isSpinnerUnderVoltage = item => item.subCategory === SUB_CATEGORY.SPINNER_MOTOR_UNDER_VOLTAGE;
            // Event logs: info alarms (per sensorType) are always inserted resolved
            const eventLogAlarms = dataToInsert.filter(item => item.isResolved && isInfoAlarm(item));
            // New open alarms
            const newAlarms = dataToInsert.filter(item => !item.isResolved);
            // Resolved alarms (operator or auto): update existing row
            const resolvedAlarms = dataToInsert.filter(item => item.isResolved && !isInfoAlarm(item));

            if (newAlarms.length > 0) {
                const inserted = await insertBulkIomMonitoringAlarmsToDB(newAlarms);
                await pushAlarmsToSocket(inserted.filter(item => !isSpinnerUnderVoltage(item)));
            }
            if (eventLogAlarms.length > 0) {
                const inserted = await insertBulkIomMonitoringAlarmsToDB(eventLogAlarms, true);
                await pushAlarmsToSocket(inserted.filter(item => !isSpinnerUnderVoltage(item)));
            }
            if (resolvedAlarms.length > 0) {
                const resolved = await resolveIomMonitoringAlarmsToDB(resolvedAlarms);
                await pushAlarmsToSocket(resolved.filter(item => !isSpinnerUnderVoltage(item)));
            }
        }
        if (messages.length > 0) {
            await messages[messages.length - 1].ack();
        }
    } catch (error) {
        console.log(error);
    } finally {
        dataToInsert.length = 0;
        messages.length = 0;
        dataToInsert = null;
        messages = null;
    }
};

pull();
setInterval(pull, 2000);
