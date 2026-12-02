import 'dotenv/config';
import { ALARM_SOCKET_EVENTS } from './alarm-socket-constants.js';

// Shared by any writer of iom.monitoring_alarms that wants live UI updates -- the NATS-driven
// pipeline (workers/iom-monitoring-alarms.js) and cron jobs that write directly to the DB
// (e.g. workers/cron/feeder-offline-sessions.js) both call this after insert/update.
const API_BASE = `http://localhost:${process.env.PORT || 3000}`;

const pushToSocket = async (event, data) => {
    if (!data || data.length === 0) return;
    try {
        await fetch(`${API_BASE}/api/pushToSocket`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ event, data }),
        });
    } catch (error) {
        console.log('pushToSocket error:', error.message);
    }
};

// Pushes the full mixed batch on ALARM_SOCKET_EVENTS.ALARMS (for the all-sensors view), plus each
// sensorType's slice on its own getSensorAlarmEvent(sensorType) event (sensor-level subscribers).
// Only critical alarms are pushed to the socket.
export const pushAlarmsToSocket = async (alarms) => {
    const critical = (alarms || []).filter(a => a && String(a.severity).toLowerCase() === 'critical');
    if (critical.length === 0) return;
    const bySensorType = {};
    for (const alarm of critical) {
        const sensorType = alarm.sensorType || 'unknown';
        if (!bySensorType[sensorType]) bySensorType[sensorType] = [];
        bySensorType[sensorType].push(alarm);
    }
    await Promise.all([
        pushToSocket(ALARM_SOCKET_EVENTS.ALARMS, critical),
        ...Object.entries(bySensorType).map(([sensorType, data]) => pushToSocket(ALARM_SOCKET_EVENTS.getSensorAlarmEvent(sensorType), data))
    ]);
};
