import 'dotenv/config';
import { AckPolicy, connect, JSONCodec } from "nats";
import { formatInTimeZone } from 'date-fns-tz';
import { SENSOR_TYPE } from '../enum.js';
import { getLatestIomAlarmsFromDB, getLatestResolvedIomAlarmsFromDB } from '../interfaces/db/alarms/monitoring_alarms.js';
import { logger } from '../interfaces/logger.js';
import { pushIomMonitoringAlarmToNATS } from '../interfaces/nats/publisher.js';
import { getPumpmonDAlarmCode, INFO_ALARMS } from '../utils/iom-alarms/pumpmon-d.js';
import { getPumpmonDFarmByLocationIdsFromDB } from '../interfaces/db/pumpmon-d.js';
import { ensureConsumer } from '../interfaces/nats/nats_context.js';

// Turns the `faultCodes` map on a PUMPMON-D packet into iom.monitoring_alarms
// rows. The packet carries { "<code>": 0|1 } -- 1 opens an alarm, 0 resolves the
// matching open one.
//
// Its own consumer on the PUMPMON_D stream, independent of the Postgres consumer
// in workers/pumpmon-d.js, so alarm processing and telemetry writes fail apart.
//
// Mirrors workers/feedmon-alarms.js, minus the 15-minute escalation (PUMPMON-D
// has no escalation targets) and minus the location lookup -- a PUMPMON-D packet
// already carries locationId / farmId / pumpingStation names inline.

const nc = await connect({ servers: process.env.NATS_HOST || "localhost", reconnect: true, maxReconnectAttempts: -1, reconnectTimeWait: 2000 });
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

await ensureConsumer(jsm, "PUMPMON_D", {
    name: "sync-pumpmon-d-alarms-pg",
    durable_name: "sync-pumpmon-d-alarms-pg",
    ack_policy: AckPolicy.Explicit,
});
const consumer = await js.consumers.get("PUMPMON_D", "sync-pumpmon-d-alarms-pg");

const getFarmByLocation = async (locationIds) => {
    const ids = [...new Set(locationIds.filter(Boolean))];
    if (ids.length === 0) return new Map();
    try {
        return await getPumpmonDFarmByLocationIdsFromDB(ids);
    } catch (error) {

        logger.error(`[PUMPMON-D-ALARMS] farm lookup failed: ${error.message}`);
        return new Map();
    }
};

// Device timezone comes from the packet's tzHr/tzMin offset; monitoring_alarms
// only needs it to derive the local calendar date.
const tzFromOffset = (tzHr, tzMin) => {
    const hr = Number(tzHr);
    const min = Number(tzMin);
    if (!Number.isFinite(hr)) return 'UTC';
    const sign = hr < 0 || min < 0 ? '-' : '+';
    const h = String(Math.abs(hr)).padStart(2, '0');
    const m = String(Math.abs(Number.isFinite(min) ? min : 0)).padStart(2, '0');
    return `${sign}${h}:${m}`;
};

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
                locationName: item.locationName || '',
                farmId: item.farmId || '',
                farmName: item.farmName || '',
                timezone: tzFromOffset(item.tzHr, item.tzMin)
            });
        } catch (error) {
            logger.error(`[PUMPMON-D-ALARMS] decode error: ${error.message}`);
        }
    }

    if (faultFrames.length > 0) {
        try {
            await createPumpmonDIomMonitoringAlarmsToDB(faultFrames);
        } catch (error) {
            logger.error(`[PUMPMON-D-ALARMS] processing failed: ${error.message}`);
        }
    }

    for (const m of messagesAck) {
        m.ack();
    }
};

const createPumpmonDIomMonitoringAlarmsToDB = async (faultFrames = []) => {
    try {
        // Flatten { "201": 1, "202": 0 } into one candidate alarm per code.
        const alarms = [];
        for (const frame of faultFrames) {
            for (const [code, state] of Object.entries(frame.faultCodes)) {
                const fault = getPumpmonDAlarmCode(code);
                if (!fault) {
                    logger.error(`[PUMPMON-D-ALARMS] Unknown fault code "${code}" from ${frame.deviceId}`);
                    continue;
                }
                const { alarm_code: alarmCode, category, subCategory, severity } = fault;
                alarms.push({
                    ...frame, alarmCode, category, subCategory, severity,
                    isResolved: Number(state) === 0,
                    faultValue: ''
                });
            }
        }

        if (alarms.length === 0) return;

        // Only locations with a history packet that might create a new alarm need
        // the resolved-alarms lookback.
        const historyCreateLocationIds = [...new Set(
            alarms.filter(a => a.isHistory && !a.isResolved).map(a => a.locationId)
        )];

        const [activeIomAlarms, resolvedIomAlarms, farmDetails] = await Promise.all([
            getLatestIomAlarmsFromDB(SENSOR_TYPE.PUMPMON_D),
            getLatestResolvedIomAlarmsFromDB(SENSOR_TYPE.PUMPMON_D, historyCreateLocationIds),
            getFarmByLocation(alarms.map(a => a.locationId))
        ]);

        const savePromises = [];
        for (const alarm of alarms) {
            const {
                locationId, epoch, epochDate, alarmCode, category, subCategory,
                isResolved, faultValue, isHistory, deviceId, locationName,
                farmId, farmName, timezone
            } = alarm;

            const frameEpochSec = Number(epoch) || Math.floor(new Date(epochDate).getTime() / 1000);
            const existingAlarms = activeIomAlarms[locationId] || [];
            const existingAlarm = existingAlarms.find(a => a.subCategory === subCategory || a.alarmCode === alarmCode);
            const date = formatInTimeZone(new Date(epochDate), timezone, 'yyyy-MM-dd');

            // Fault cleared (0): resolve the matching open alarm that opened before
            // this frame. Info codes are never left open, so they are skipped here.
            if (isResolved && !INFO_ALARMS.includes(alarmCode)) {
                const hasOlderOpenAlarm = existingAlarms.some(a =>
                    (a.subCategory === subCategory || a.alarmCode === alarmCode) &&
                    new Date(a.alarmOccurredAt) < new Date(epochDate)
                );
                if (hasOlderOpenAlarm) {
                    savePromises.push(pushIomMonitoringAlarmToNATS({
                        sensorType: SENSOR_TYPE.PUMPMON_D,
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

            // The graph wins: it reflects where this pump actually sits now. The
            // packet's own farmId/farmName are the fallback, for a location not yet
            // in the graph.
            const graphFarm = farmDetails.get(locationId);
            const resolvedFarmId = graphFarm?.farmId || farmId;
            const resolvedFarmName = graphFarm?.farmName || farmName || '';

            const payload = () => ({
                deviceId, sensorType: SENSOR_TYPE.PUMPMON_D,
                sensorLocationId: locationId, sensorLocationName: locationName,
                farmId: resolvedFarmId, farmName: resolvedFarmName, pondId: '', pondName: '',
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
            logger.info(`[PUMPMON-D-ALARMS] processed ${savePromises.length} alarm events`);
        }
    } catch (error) {
        logger.error(`[PUMPMON-D-ALARMS] Error processing IOM monitoring alarms: ${error.message}`);
    }
};

pull();
setInterval(pull, 2000);
