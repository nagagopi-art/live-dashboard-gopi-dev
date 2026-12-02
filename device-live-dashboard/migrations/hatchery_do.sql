-- Hatchery-tank DO telemetry. Parallels iot.do but keyed on tank_id
-- (hatchery tanks are not ponds), plus tank_name/hatchery_id/salinity columns
-- from the hatchery DO packet. operation_mode is always 2 for these devices.

create table IF NOT EXISTS iot.hatchery_do
(
    tank_id varchar,
    tank_name varchar,
    hatchery_id varchar,
    epoch bigint,
    epoch_date timestamptz,
    name varchar,
    device_id varchar,
    fw_ver int,
    is_reboot int,
    rssi int,
    wifi_ssid varchar,
    reason_for_packet char,
    is_rtc_synced int,
    is_history int,
    lat decimal,
    long decimal,
    "do" float,
    saturation_pct float,
    temp float,
    salinity float,
    operation_mode int,
    local_ip varchar,
    router_mac_id varchar,
    rf_id varchar,
    location_id varchar default '',
    user_name varchar,
    tenant_id varchar,
    create_at timestamptz DEFAULT NOW()
);
SELECT create_hypertable('iot.hatchery_do', by_range('epoch_date'), migrate_data := true, if_not_exists => TRUE);
