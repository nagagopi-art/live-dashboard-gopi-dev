CREATE TABLE IF NOT EXISTS bo.alarms (
    id BIGSERIAL PRIMARY KEY,
    alarm_code VARCHAR(100) UNIQUE NOT NULL,
    alarm_name VARCHAR(255) NOT NULL,
    severity VARCHAR(20) NOT NULL,
    sensor_type VARCHAR(50) NOT NULL DEFAULT 'feeder',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS bo.findings (
    id BIGSERIAL PRIMARY KEY,
    alarm_id BIGINT NOT NULL REFERENCES bo.alarms(id) ON DELETE CASCADE,
    finding_text VARCHAR(500) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS bo.solutions (
    id BIGSERIAL PRIMARY KEY,
    alarm_id BIGINT NOT NULL REFERENCES bo.alarms(id) ON DELETE CASCADE,
    solution_text VARCHAR(500) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

INSERT INTO bo.alarms (alarm_code, alarm_name, severity, sensor_type) VALUES
('EMPTY_BLOCKED_HOPPER', 'Empty or Blocked Hopper', 'Critical', 'feeder'),
('AUGER_STALLED', 'Auger Stalled', 'Critical', 'feeder'),
('AUGER_SLOW', 'Auger Slow', 'Critical', 'feeder'),
('SPINNER_STOPPED', 'Spinner Stopped', 'Critical', 'feeder'),
('FDS_COMMUNICATION_FAULT', 'FDS Communication Fault', 'Critical', 'feeder'),
('OFFLINE_60M', 'Offline >60m', 'Critical', 'feeder'),
('INVALID_CONFIG', 'Invalid Config', 'Critical', 'feeder'),
('BATTERY_LOW', 'Battery Low', 'Critical', 'feeder'),
('OFFLINE_15M', 'Offline >15m', 'Warning', 'feeder'),
('WEAK_SIGNAL', 'Weak Signal', 'Warning', 'feeder'),
('FIRMWARE_UPDATE', 'Firmware Update', 'Info', 'feeder'),
('CONTROLLER_REBOOT', 'Controller Reboot', 'Info', 'feeder');

INSERT INTO bo.findings (alarm_id, finding_text)
SELECT a.id, v.finding_text
FROM bo.alarms a
JOIN (
VALUES
('EMPTY_BLOCKED_HOPPER','Hopper empty'),
('EMPTY_BLOCKED_HOPPER','Lumps in feed'),
('EMPTY_BLOCKED_HOPPER','Paper / foreign material at outlet'),
('EMPTY_BLOCKED_HOPPER','Hardened / wet feed bridging'),
('EMPTY_BLOCKED_HOPPER','Feed stopper misplaced'),
('EMPTY_BLOCKED_HOPPER','Auger assembly obstructed'),

('AUGER_STALLED','Physical blockage in auger'),
('AUGER_STALLED','Motor fault'),
('AUGER_STALLED','Pulse sensor not reading'),
('AUGER_STALLED','Loose connector / wiring'),
('AUGER_STALLED','False alarm'),

('AUGER_SLOW','Lumps in feed'),
('AUGER_SLOW','Wet feed'),
('AUGER_SLOW','Paper / thread in auger'),
('AUGER_SLOW','Hardened feed'),
('AUGER_SLOW','Small lump passed (transient)'),
('AUGER_SLOW','Motor degradation'),

('SPINNER_STOPPED','Under-voltage (battery weak)'),
('SPINNER_STOPPED','Over-current (high RPM / drag)'),
('SPINNER_STOPPED','Shaft lock — feed buildup'),
('SPINNER_STOPPED','Shaft lock — bearing failure'),
('SPINNER_STOPPED','Hall sensor fault'),
('SPINNER_STOPPED','Over-temperature'),
('SPINNER_STOPPED','FDC–drive communication failure'),

('FDS_COMMUNICATION_FAULT','Loose connector at controller'),
('FDS_COMMUNICATION_FAULT','Loose connector at FDS'),
('FDS_COMMUNICATION_FAULT','Loose connector at junction box'),
('FDS_COMMUNICATION_FAULT','Damaged comms cable'),
('FDS_COMMUNICATION_FAULT','Incorrect FDS power supply'),
('FDS_COMMUNICATION_FAULT','Drive card fault'),

('BATTERY_LOW','Insufficient solar charging'),
('BATTERY_LOW','Aged / weak battery'),
('BATTERY_LOW','High overnight load'),
('BATTERY_LOW','Solar panel obscured'),
('BATTERY_LOW','Charge controller fault'),

('INVALID_CONFIG','Parameters not sent from server'),
('INVALID_CONFIG','Pond assignment missing'),
('INVALID_CONFIG','Incomplete feed schedule'),
('INVALID_CONFIG','Corrupted configuration'),

('OFFLINE_15M','Transient network issue'),
('OFFLINE_15M','Device powered off'),
('OFFLINE_15M','Weak signal'),
('OFFLINE_15M','Antenna issue'),

('OFFLINE_60M','Device powered off'),
('OFFLINE_60M','Antenna disconnected'),
('OFFLINE_60M','Damaged antenna'),
('OFFLINE_60M','Network outage'),
('OFFLINE_60M','Battery completely drained'),

('CONTROLLER_REBOOT','Power cycle'),
('CONTROLLER_REBOOT','Watchdog reset'),
('CONTROLLER_REBOOT','Remote command'),
('CONTROLLER_REBOOT','Unknown — investigate'),

('FIRMWARE_UPDATE','Update completed normally'),
('FIRMWARE_UPDATE','Device did not reconnect'),

('WEAK_SIGNAL','Low cellular signal'),
('WEAK_SIGNAL','Antenna issue'),
('WEAK_SIGNAL','Temporary network degradation')
) v(alarm_code, finding_text)
ON a.alarm_code = v.alarm_code;

INSERT INTO bo.solutions (alarm_id, solution_text)
SELECT a.id, v.solution_text
FROM bo.alarms a
JOIN (
VALUES
('EMPTY_BLOCKED_HOPPER','Refilled hopper'),
('EMPTY_BLOCKED_HOPPER','Cleared blockage'),
('EMPTY_BLOCKED_HOPPER','Fitted mesh in hopper'),
('EMPTY_BLOCKED_HOPPER','Reinstalled auger assembly'),
('EMPTY_BLOCKED_HOPPER','Replaced auger'),
('EMPTY_BLOCKED_HOPPER','No action — false alarm'),

('AUGER_STALLED','Cleaned auger assembly'),
('AUGER_STALLED','Replaced auger'),
('AUGER_STALLED','Reseated connectors'),
('AUGER_STALLED','Replaced motor wiring'),
('AUGER_STALLED','No action — false alarm'),

('AUGER_SLOW','Cleaned auger'),
('AUGER_SLOW','Replaced auger'),
('AUGER_SLOW','No action — transient'),
('AUGER_SLOW','Replaced motor'),

('SPINNER_STOPPED','Charged / waited for battery'),
('SPINNER_STOPPED','Replaced battery'),
('SPINNER_STOPPED','Reduced RPM setting'),
('SPINNER_STOPPED','Cleaned spinner disc'),
('SPINNER_STOPPED','Replaced motor assembly'),
('SPINNER_STOPPED','Reseated Hall sensor'),
('SPINNER_STOPPED','Replaced FDS'),
('SPINNER_STOPPED','Reseated comms cable'),
('SPINNER_STOPPED','Replaced drive card'),

('FDS_COMMUNICATION_FAULT','Reseated connectors'),
('FDS_COMMUNICATION_FAULT','Replaced comms cable'),
('FDS_COMMUNICATION_FAULT','Restored FDS power'),
('FDS_COMMUNICATION_FAULT','Replaced drive card'),
('FDS_COMMUNICATION_FAULT','Power-cycled device'),

('BATTERY_LOW','Allowed to recharge'),
('BATTERY_LOW','Replaced battery'),
('BATTERY_LOW','Cleaned solar panel'),
('BATTERY_LOW','Repositioned panel'),
('BATTERY_LOW','Replaced charge controller'),

('INVALID_CONFIG','Resent parameters'),
('INVALID_CONFIG','Corrected pond assignment'),
('INVALID_CONFIG','Completed configuration'),
('INVALID_CONFIG','Escalated to support'),

('OFFLINE_15M','Auto-recovered'),
('OFFLINE_15M','Power-cycled device'),
('OFFLINE_15M','Reseated antenna'),
('OFFLINE_15M','Escalated to network team'),

('OFFLINE_60M','Restored power'),
('OFFLINE_60M','Reseated antenna'),
('OFFLINE_60M','Replaced antenna'),
('OFFLINE_60M','Escalated to network team'),
('OFFLINE_60M','Replaced battery'),

('CONTROLLER_REBOOT','No action — normal'),
('CONTROLLER_REBOOT','Checked power supply'),
('CONTROLLER_REBOOT','Inspected connections'),

('FIRMWARE_UPDATE','No action — normal'),
('FIRMWARE_UPDATE','Rebooted device'),

('WEAK_SIGNAL','Repositioned antenna'),
('WEAK_SIGNAL','Reseated antenna'),
('WEAK_SIGNAL','Escalated to network team')
) v(alarm_code, solution_text)
ON a.alarm_code = v.alarm_code;