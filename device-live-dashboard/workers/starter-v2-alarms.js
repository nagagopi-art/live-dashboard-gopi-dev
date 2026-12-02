import 'dotenv/config';
import { AckPolicy, connect, JSONCodec } from "nats";
import { formatInTimeZone } from 'date-fns-tz';
import { SENSOR_TYPE } from '../enum.js';
import { getLatestIomAlarmsFromDB, getLatestResolvedIomAlarmsFromDB } from '../interfaces/db/alarms/monitoring_alarms.js';
import { logger } from '../interfaces/logger.js';
import { pushIomMonitoringAlarmToNATS } from '../interfaces/nats/publisher.js';
import { getStarterV2AlarmCode, INFO_ALARMS } from '../utils/iom-alarms/starter-v2.js';
import { ensureConsumer } from '../interfaces/nats/nats_context.js';

// Turns the `faultCodes` map on a Starter V2 packet into iom.monitoring_alarms
// rows. The packet carries { "<code>": 0|1 } -- 1 opens an alarm, 0 resolves the
// matching open one.
//
// Its own consumer on the STARTER_V2 stream, independent of the Postgres consumer
// in workers/starter-v2.js, so alarm processing and telemetry writes fail apart.
//
// All alarms -- device-level AND per-port -- are raised against the STARTER's
// locationId, matching how iot.starter_v2 is keyed. A per-port fault names its
// port in the subCategory ("Over Current P3") instead, which keeps the six ports
// deduping independently under one location.
//
// Mirrors workers/pumpmon-d-alarms.js.

const nc = await connect({ servers: process.env.NATS_HOST || "localhost", reconnect: true, maxReconnectAttempts: -1, reconnectTimeWait: 2000 });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

await ensureConsumer(jsm, "STARTER_V2", {
    name: "sync-starter-v2-alarms-pg",
    durable_name: "sync-starter-v2-alarms-pg",
    ack_policy: AckPolicy.Explicit,
});
const consumer = await js.consumers.get("STARTER_V2", "sync-starter-v2-alarms-pg");

const pull = async () => {
    const iter = await consumer.fetch({ max_messages: 100, expires: 1000 });
    const faultFrames = [];
    const messagesAck = [];

    for await (const m of iter) {
        try {
            messagesAck.push(m);
            const item = jc.decode(m.msg.data);
            const { locationId = '', epoch, faultCodes, isHistory = 0 } = item;

            // Only packets that actually carry a fault map are of interest here.
            if (!locationId || !epoch || !faultCodes || typeof faultCodes !== 'object') continue;
            if (Object.keys(faultCodes).length === 0) continue;

            const dtFromEpoc = new Date(0);
            dtFromEpoc.setSeconds(epoch);

            faultFrames.push({
                locationId,
                epoch,
                epochDate: dtFromEpoc.toISOString(),
                faultCodes,
                isHistory: Number(isHistory) === 1,
                deviceId: item.deviceId || '',
                farmId: item.farmId || '',
                rssi: item.rssi,
                voltage: item.voltage,
                // Ports carry the aerator ids; used to name the affected aerator on
                // a per-port alarm's faultValue.
                ports: Array.isArray(item.ports) ? item.ports : []
            });
        } catch (error) {
            logger.error(`[STARTER-V2-ALARMS] decode error: ${error.message}`);
        }
    }

    if (faultFrames.length > 0) {
        try {
            await createStarterV2IomMonitoringAlarmsToDB(faultFrames);
        } catch (error) {
            logger.error(`[STARTER-V2-ALARMS] processing failed: ${error.message}`);
        }
    }

    for (const m of messagesAck) {
        m.ack();
    }
};

// Value recorded alongside the alarm, where the code has a natural reading to
// carry: the measured current for a per-port current fault, rssi for LOW_RSSI,
// voltage for the over/under voltage codes.
const faultValueFor = (fault, frame) => {
    if (fault.port) {
        const port = frame.ports.find(p => Number(p?.port) === fault.port);
        if (port && port.current !== undefined && port.current !== null) return String(port.current);
        return '';
    }
    if (fault.alarm_code === 'LOW_RSSI') return frame.rssi !== undefined ? String(frame.rssi) : '';
    if (fault.alarm_code === 'UNDER_VOLTAGE' || fault.alarm_code === 'OVER_VOLTAGE') {
        return frame.voltage !== undefined ? String(frame.voltage) : '';
    }
    return '';
};

const createStarterV2IomMonitoringAlarmsToDB = async (faultFrames = []) => {
    try {
        // Flatten { "101": 0, "205": 1 } into one candidate alarm per code.
        const alarms = [];
        for (const frame of faultFrames) {
            for (const [code, state] of Object.entries(frame.faultCodes)) {
                const fault = getStarterV2AlarmCode(code);
                if (!fault) {
                    logger.error(`[STARTER-V2-ALARMS] Unknown fault code "${code}" from ${frame.deviceId}`);
                    continue;
                }
                const { alarm_code: alarmCode, category, subCategory, severity } = fault;
                alarms.push({
                    ...frame, alarmCode, category, subCategory, severity,
                    isResolved: Number(state) === 0,
                    faultValue: faultValueFor(fault, frame)
                });
            }
        }

        if (alarms.length === 0) return;

        // Only locations with a history packet that might create a new alarm need
        // the resolved-alarms lookback.
        const historyCreateLocationIds = [...new Set(
            alarms.filter(a => a.isHistory && !a.isResolved).map(a => a.locationId)
        )];

        const [activeIomAlarms, resolvedIomAlarms] = await Promise.all([
            getLatestIomAlarmsFromDB(SENSOR_TYPE.STARTER),
            getLatestResolvedIomAlarmsFromDB(SENSOR_TYPE.STARTER, historyCreateLocationIds)
        ]);

        const savePromises = [];
        for (const alarm of alarms) {
            const {
                locationId, epoch, epochDate, alarmCode, category, subCategory,
                isResolved, faultValue, isHistory, deviceId, farmId
            } = alarm;

            const frameEpochSec = Number(epoch) || Math.floor(new Date(epochDate).getTime() / 1000);
            const existingAlarms = activeIomAlarms[locationId] || [];
            // Match on subCategory alone: it carries the port, so Over Current P1 and
            // Over Current P3 stay distinct despite sharing an alarmCode.
            const existingAlarm = existingAlarms.find(a => a.subCategory === subCategory);
            // TODO: farm timezone. The V2 packet carries no tz offset, so the alarm's
            // local calendar date is UTC for now.
            const date = formatInTimeZone(new Date(epochDate), 'UTC', 'yyyy-MM-dd');

            // Fault cleared (0): resolve the matching open alarm that opened before
            // this frame. Info codes are never left open, so they are skipped here.
            if (isResolved && !INFO_ALARMS.includes(alarmCode)) {
                const hasOlderOpenAlarm = existingAlarms.some(a =>
                    a.subCategory === subCategory &&
                    new Date(a.alarmOccurredAt) < new Date(epochDate)
                );
                if (hasOlderOpenAlarm) {
                    savePromises.push(pushIomMonitoringAlarmToNATS({
                        sensorType: SENSOR_TYPE.STARTER,
                        sensorLocationId: locationId,
                        alarmCode, category, subCategory,
                        alarmOccurredAt: epochDate,
                        isResolved: true,
                        alarmResolvedDate: date,
                        alarmResolvedEpoch: frameEpochSec
                    }));
                }
                continue;
            }

            const payload = () => ({
                deviceId, sensorType: SENSOR_TYPE.STARTER,
                sensorLocationId: locationId, sensorLocationName: '',
                farmId, farmName: '', pondId: '', pondName: '',
                alarmCode, category, subCategory,
                alarmOccurredAt: epochDate, faultValue, date,
                epoch: frameEpochSec
            });

            // Info alarms are an event log: inserted already-resolved so they never
            // sit open waiting for a clearing packet that will not come.
            if (INFO_ALARMS.includes(alarmCode)) {
                savePromises.push(pushIomMonitoringAlarmToNATS({
                    ...payload(), isResolved: true, alarmResolvedDate: date
                }));
                continue;
            }

            // Already tracked: no duplicate row for a fault that is still open.
            if (existingAlarm) continue;

            // History packets: skip if the same alarm at this location was already
            // resolved after this packet's epoch -- re-opening it would undo a
            // resolution that superseded it.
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

        if (savePromises.length > 0) {
            await Promise.all(savePromises);
            logger.info(`[STARTER-V2-ALARMS] processed ${savePromises.length} alarm events`);
        }
    } catch (error) {
        logger.error(`[STARTER-V2-ALARMS] Error processing IOM monitoring alarms: ${error.message}`);
    }
};

pull();
setInterval(pull, 2000);
