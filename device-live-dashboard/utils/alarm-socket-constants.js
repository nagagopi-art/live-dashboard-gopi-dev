// WebSocket event constants for iom monitoring alarms
export const ALARM_SOCKET_EVENTS = {
  ALARMS: 'alarms',
  getSensorAlarmEvent: (sensorType) => `alarms/${sensorType}`
};
