create schema dc;
create table dc.deviceStatus(
    deviceId varchar primary key,
    fwVersion decimal,
    type varchar,
    isOnline boolean,
    connectedAt timestamp,
    disconnectedAt timestamp
);
create table dc.deviceEvent(
    id serial PRIMARY KEY,
    deviceId varchar,
    event varchar,
    message json,
    response json,
    createdAt timestamp,
    updatedAt timestamp
);
########################################################################
create schema iot;

create table iot.trigger_log
(
    log_id            serial not null
        constraint trigger_log_pkey
            primary key,
    trigger_name      varchar(255),
    exception_message text,
    timestamp         timestamp default CURRENT_TIMESTAMP
);
  

create table iot.aerator
(
location_id varchar,
pond_id varchar,
vtg_fault int,
voltage numeric,
current_fault numeric,
current numeric,
state bool,
epoch bigint,
epoch_date timestamp,
create_at timestamp
);


SELECT create_hypertable('iot.aerator', by_range('epoch_date'),migrate_data := true);

CREATE TABLE iot.aerator_lr
(
location_id varchar primary key,
pond_id varchar,
vtg_fault int,
voltage numeric,
current_fault numeric,
current numeric,
state bool,
epoch bigint,
epoch_date timestamp,
create_at timestamp
);
ALTER TABLE iot.aerator_lr SET (fillfactor=90);

CREATE OR REPLACE FUNCTION iot_aerator_after_insert_trigger_fn()
    RETURNS TRIGGER
    LANGUAGE PLPGSQL AS
$BODY$
BEGIN
    BEGIN
        INSERT INTO iot.aerator_lr(location_id, pond_id, vtg_fault, voltage, current_fault, current, state, epoch, epoch_date, create_at)
        values (NEW.location_id, NEW.pond_id, NEW.vtg_fault, NEW.voltage, NEW.current_fault, NEW.current, NEW.state, NEW.epoch, NEW.epoch_date, NEW.create_at)
        ON CONFLICT (location_id)
            DO UPDATE SET location_id=NEW.location_id, pond_id=NEW.pond_id, vtg_fault=NEW.vtg_fault, voltage=NEW.voltage, current_fault=NEW.current_fault, current=NEW.current, state=NEW.state, epoch=NEW.epoch, epoch_date=NEW.epoch_date, create_at=NEW.create_at
        where NEW.epoch > iot.aerator_lr.epoch;
    EXCEPTION
        WHEN OTHERS THEN
            INSERT INTO iot.trigger_log (trigger_name, exception_message)
            VALUES ('iot.aerator_lr_lr', SQLERRM);
    END;
    RETURN NULL;
END
$BODY$;

CREATE TRIGGER iot_aerator_after_insert_trigger
  AFTER INSERT  ON iot.aerator
  FOR EACH ROW EXECUTE PROCEDURE iot_aerator_after_insert_trigger_fn();



CREATE TRIGGER iot_starter_after_insert_trigger
  AFTER INSERT  ON iot.starter
  FOR EACH ROW EXECUTE PROCEDURE iot_starter_after_insert_trigger_fn();





##############################################HYDROPHONE########################################################################
create table iot.hydrophone_config
(
    deviceId varchar primary key ,
    data jsonb,
    createdat timestamptz,
    updatedat timestamptz
);

create table iot.hydrophone_readings(
    id varchar,
    deviceId varchar not null ,
    epoch bigint not null ,
    frequency varchar not null ,
    timestamp timestamptz not null ,
    reading decimal not null ,
    createdAt timestamptz ,
    constraint hydrophone_readings_id_timestamp_key
        unique (id, timestamp)
);
SELECT create_hypertable('iot.hydrophone_readings', by_range('timestamp'),migrate_data := true);

create table iot.hydrophone_intake(
    id serial,
    deviceId varchar not null ,
    control_decision varchar ,
    frequency varchar not null ,
    cycle_start timestamptz not null,
    cycle_end timestamptz not null,
    spinner_time int not null ,
    graph_area decimal not null ,
    graph_class bool not null ,
    control_quantity int,
    createdAt timestamptz
);

##############################################HYDROPHONE########################################################################

##############################################WATER LEVEL MON########################################################################

create table iot.water_level_mon_readings
(
    id                    serial                                             not null,
    tenant_id             varchar,
    farm_id               varchar,
    router_mac_id varchar,
    monitoring_station_id    varchar,
    device_id             varchar,
    name varchar,
    location_id           varchar,
    location_name         varchar,
    epoch                 bigint,
    epoch_date            timestamp with time zone,
    fw_ver int,
    rssi int,
    is_reboot int,
    frame_type char,
    long numeric,
    lat numeric,
    pond_id varchar,
    pond_name varchar,
    water_level numeric,
    is_history int,
    created_at            timestamp with time zone default CURRENT_TIMESTAMP not null
);
SELECT create_hypertable('iot.water_level_mon_readings', by_range('epoch_date'),migrate_data := true);

create table iot.water_level_mon_readings_lr
(
    id                    serial                                             not null,
    tenant_id             varchar,
    farm_id               varchar,
    router_mac_id varchar,
    monitoring_station_id    varchar,
    device_id             varchar,
    name varchar,
    location_id           varchar primary key ,
    location_name         varchar,
    epoch                 bigint,
    epoch_date            timestamp with time zone,
    fw_ver int,
    rssi int,
    is_reboot int,
    frame_type char,
    long numeric,
    lat numeric,
    pond_id varchar,
    pond_name varchar,
    water_level numeric,
    is_history int,
    created_at            timestamp with time zone default CURRENT_TIMESTAMP not null
);
ALTER TABLE iot.water_level_mon_readings_lr SET (fillfactor=90);


CREATE OR REPLACE FUNCTION iot_water_level_mon_readings_after_insert_trigger_fn()
    RETURNS TRIGGER
    LANGUAGE PLPGSQL AS
$BODY$
BEGIN
    BEGIN
        INSERT INTO iot.water_level_mon_readings_lr(id,tenant_id,farm_id,router_mac_id,monitoring_station_id,device_id,name,location_id,location_name,epoch,epoch_date,fw_ver,rssi,is_reboot,frame_type,long,lat,pond_id,pond_name,water_level,is_history,created_at)
        VALUES (NEW.id,NEW.tenant_id,NEW.farm_id,NEW.router_mac_id,NEW.monitoring_station_id,NEW.device_id,NEW.name,NEW.location_id,NEW.location_name,NEW.epoch,NEW.epoch_date,NEW.fw_ver,NEW.rssi,NEW.is_reboot,NEW.frame_type,NEW.long,NEW.lat,NEW.pond_id,NEW.pond_name,NEW.water_level,NEW.is_history,NEW.created_at)
        ON CONFLICT (location_id)
            DO UPDATE SET tenant_id=NEW.tenant_id,farm_id=NEW.farm_id,router_mac_id=NEW.router_mac_id,monitoring_station_id=NEW.monitoring_station_id,device_id=NEW.device_id,name=NEW.name,location_id=NEW.location_id,location_name=NEW.location_name,epoch=NEW.epoch,epoch_date=NEW.epoch_date,fw_ver=NEW.fw_ver,rssi=NEW.rssi,is_reboot=NEW.is_reboot,frame_type=NEW.frame_type,long=NEW.long,lat=NEW.lat,pond_id=NEW.pond_id,pond_name=NEW.pond_name,water_level=NEW.water_level,is_history=NEW.is_history,created_at=NEW.created_at
        WHERE NEW.epoch > iot.water_level_mon_readings_lr.epoch;
    EXCEPTION
        WHEN OTHERS THEN
            INSERT INTO iot.trigger_log (trigger_name, exception_message)
            VALUES ('iot.water_level_mon_readings_lr', SQLERRM);
    END;
    RETURN NULL;
END
$BODY$;

CREATE TRIGGER water_level_mon_readings_after_insert_trigger
    AFTER INSERT
    ON iot.water_level_mon_readings
    FOR EACH ROW
EXECUTE PROCEDURE iot_water_level_mon_readings_after_insert_trigger_fn();


create table if not exists iot.feeder_readings
(
    device_id              varchar,
    rssi                   integer,
    epoch                  bigint,
    epoch_date             timestamp with time zone not null,
    feeder_location_id     varchar,
    pond_id                varchar,
    hydrophone_location_id varchar,
    hydrophone_device_id   varchar,
    frame_type             char,
    seq_no                 varchar,
    lat                    varchar,
    lng                    varchar,
    offset_time            integer,
    operation_mode         varchar,
    each_spin_feed         integer,
    rotations_per_dose     integer,
    feed_interval          integer,
    till_what_time         integer,
    feeder_status          integer,
    feed_dispensed         integer,
    grams_per_rotation     integer,
    fdc_fault              integer,
    systemfault            integer,
    created_at             timestamp with time zone default now(),
    today_dispensed_feed   numeric,
    dispense_rate          numeric,
    controlled_by          integer,
    fds_state              integer,
    pond_slot_id           integer,
    feeder_slot_id         integer,
    schedule_id            integer,
    total_feed             numeric,
    start_time             integer,
    end_time               integer,
    dispensed_spin_feed    numeric
);
 create table iot.feeder_readings_lr
(
    id                     serial not null,
    device_id             varchar,
    rssi                  integer,
    epoch                 bigint,
    epoch_date            timestamp with time zone not null,
    feeder_location_id    varchar primary key,
    pond_id               varchar,
    hydrophone_location_id varchar,
    hydrophone_device_id  varchar,
    frame_type            char,
    seq_no                varchar,
    lat                   varchar,
    lng                   varchar,
    offset_time           integer,
    operation_mode        varchar,
    each_spin_feed        integer,
    rotations_per_dose    integer,
    feed_interval         integer,
    till_what_time        integer,
    feeder_status         integer,
    feed_dispensed        integer,
    grams_per_rotation    integer,
    fdc_fault             integer,
    systemfault           integer,
    created_at            timestamp with time zone default now(),
    today_dispensed_feed  numeric,
    dispense_rate         numeric,
    controlled_by         integer,
    fds_state             integer,
    pond_slot_id          integer,
    feeder_slot_id        integer,
    schedule_id           integer,
    total_feed            numeric,
    start_time            integer,
    end_time              integer,
    dispensed_spin_feed   numeric
);
ALTER TABLE iot.feeder_readings_lr SET (fillfactor=90);

CREATE OR REPLACE FUNCTION iot_feeder_readings_after_insert_trigger_fn()
    RETURNS TRIGGER
    LANGUAGE PLPGSQL AS
$BODY$
BEGIN    
    BEGIN
        INSERT INTO iot.feeder_readings_lr(
            device_id, feeder_location_id, pond_id, epoch, epoch_date, rssi, frame_type, 
            lat, lng, hydrophone_location_id, hydrophone_device_id, seq_no, offset_time,
            operation_mode, each_spin_feed, rotations_per_dose, feed_interval, till_what_time,
            feeder_status, feed_dispensed, grams_per_rotation, fdc_fault, systemfault,
            today_dispensed_feed, dispense_rate, controlled_by, fds_state, pond_slot_id,
            feeder_slot_id, schedule_id, total_feed, start_time, end_time, dispensed_spin_feed,
            created_at)
        VALUES (
            NEW.device_id, NEW.feeder_location_id, NEW.pond_id, NEW.epoch, NEW.epoch_date, 
            NEW.rssi, NEW.frame_type, NEW.lat, NEW.lng, NEW.hydrophone_location_id,
            NEW.hydrophone_device_id, NEW.seq_no, NEW.offset_time, NEW.operation_mode,
            NEW.each_spin_feed, NEW.rotations_per_dose, NEW.feed_interval, NEW.till_what_time,
            NEW.feeder_status, NEW.feed_dispensed, NEW.grams_per_rotation, NEW.fdc_fault,
            NEW.systemfault, NEW.today_dispensed_feed, NEW.dispense_rate, NEW.controlled_by,
            NEW.fds_state, NEW.pond_slot_id, NEW.feeder_slot_id, NEW.schedule_id,
            NEW.total_feed, NEW.start_time, NEW.end_time, NEW.dispensed_spin_feed, NEW.created_at)
        ON CONFLICT (feeder_location_id)
            DO UPDATE SET 
                device_id = NEW.device_id,
                rssi = NEW.rssi,
                epoch = NEW.epoch,
                epoch_date = NEW.epoch_date,
                pond_id = NEW.pond_id,
                hydrophone_location_id = NEW.hydrophone_location_id,
                hydrophone_device_id = NEW.hydrophone_device_id,
                frame_type = NEW.frame_type,
                seq_no = NEW.seq_no,
                lat = NEW.lat,
                lng = NEW.lng,
                offset_time = NEW.offset_time,
                operation_mode = NEW.operation_mode,
                each_spin_feed = NEW.each_spin_feed,
                rotations_per_dose = NEW.rotations_per_dose,
                feed_interval = NEW.feed_interval,
                till_what_time = NEW.till_what_time,
                feeder_status = NEW.feeder_status,
                feed_dispensed = NEW.feed_dispensed,
                grams_per_rotation = NEW.grams_per_rotation,
                fdc_fault = NEW.fdc_fault,
                systemfault = NEW.systemfault,
                today_dispensed_feed = NEW.today_dispensed_feed,
                dispense_rate = NEW.dispense_rate,
                controlled_by = NEW.controlled_by,
                fds_state = NEW.fds_state,
                pond_slot_id = NEW.pond_slot_id,
                feeder_slot_id = NEW.feeder_slot_id,
                schedule_id = NEW.schedule_id,
                total_feed = NEW.total_feed,
                start_time = NEW.start_time,
                end_time = NEW.end_time,
                dispensed_spin_feed = NEW.dispensed_spin_feed,
                created_at = NEW.created_at
        WHERE NEW.epoch > iot.feeder_readings_lr.epoch;
    EXCEPTION
        WHEN OTHERS THEN
            INSERT INTO iot.trigger_log (trigger_name, exception_message)
            VALUES ('iot.feeder_readings_lr', SQLERRM);
    END;
    RETURN NULL;
END
$BODY$;

CREATE TRIGGER feeder_readings_after_insert_trigger
    AFTER INSERT
    ON iot.feeder_readings
    FOR EACH ROW
EXECUTE PROCEDURE iot_feeder_readings_after_insert_trigger_fn();

ALTER TABLE iot.feeder_readings ADD COLUMN IF NOT EXISTS fdc_fw_version integer DEFAULT 0;
ALTER TABLE iot.feeder_readings_lr ADD COLUMN IF NOT EXISTS fdc_fw_version integer DEFAULT 0;

---------------------- Power Mon --------------------------


CREATE TABLE iot.power_mon
(
    tenant_Id varchar,
    device_id             varchar,

    rssi                  integer,
    fw_version            integer,
    epoch                 bigint,
    epoch_date            timestamp with time zone,
    frame_type            char(1),
    is_reboot             integer,
    clamp_type            varchar,
    under_voltage         integer,
    over_voltage          integer,
    location_id           varchar,
    farm_id               varchar,
    l1_name               varchar,
    l2_name               varchar,
    l3_name               varchar,
    l1_ref                integer,
    l2_ref                integer,
    l3_ref                integer,
    amp_drop_val          integer,
    l1_amp                integer,
    l2_amp                integer,
    l3_amp                integer,
    volt                  integer,
    rn_volt               numeric,
    yn_volt               numeric,
    bn_volt               numeric,
    n_fault               integer,
    voltage_fault         integer,
    l1_fault              integer,
    l2_fault              integer,
    l3_fault              integer,
    is_history            integer,
    created_at            timestamptz default now()
);
SELECT create_hypertable('iot.power_mon', by_range('epoch_date'),migrate_data := true);

CREATE TABLE iot.power_mon_lr
(
    tenant_Id varchar,
    device_id             varchar,
    rssi                  integer,
    fw_version            integer,
    epoch                 bigint,
    epoch_date            timestamp with time zone,
    frame_type            char(1),
    is_reboot             integer,
    clamp_type            varchar,
    under_voltage         integer,
    over_voltage          integer,
    location_id           varchar primary key,
    farm_id               varchar,
    l1_name               varchar,
    l2_name               varchar,
    l3_name               varchar,
    l1_ref                integer,
    l2_ref                integer,
    l3_ref                integer,
    amp_drop_val          integer,
    l1_amp                integer,
    l2_amp                integer,
    l3_amp                integer,
    volt                  integer,
    rn_volt               numeric,
    yn_volt               numeric,
    bn_volt               numeric,
    n_fault               integer,
    voltage_fault         integer,
    l1_fault              integer,
    l2_fault              integer,
    l3_fault              integer,
    is_history            integer,
    created_at            timestamptz default now()
);

CREATE OR REPLACE FUNCTION iot.power_mon_after_insert_trigger_fn()
    RETURNS TRIGGER
    LANGUAGE PLPGSQL AS
$BODY$
BEGIN
    BEGIN
        INSERT INTO iot.power_mon_lr(tenant_id,device_id, rssi, fw_version, epoch, epoch_date, frame_type, is_reboot, clamp_type, under_voltage, over_voltage, location_id, farm_id, l1_name, l2_name, l3_name, l1_ref, l2_ref, l3_ref, amp_drop_val, l1_amp, l2_amp, l3_amp, volt, rn_volt, yn_volt, bn_volt, n_fault, voltage_fault, l1_fault, l2_fault, l3_fault, is_history)
        VALUES (
            NEW.tenant_id,NEW.device_id, NEW.rssi, NEW.fw_version, NEW.epoch, NEW.epoch_date, NEW.frame_type, NEW.is_reboot, NEW.clamp_type, NEW.under_voltage, NEW.over_voltage, NEW.location_id, NEW.farm_id, NEW.l1_name, NEW.l2_name, NEW.l3_name, NEW.l1_ref, NEW.l2_ref, NEW.l3_ref, NEW.amp_drop_val, NEW.l1_amp, NEW.l2_amp, NEW.l3_amp, NEW.volt, NEW.rn_volt, NEW.yn_volt, NEW.bn_volt, NEW.n_fault, NEW.voltage_fault, NEW.l1_fault, NEW.l2_fault, NEW.l3_fault, NEW.is_history
        )
        ON CONFLICT (location_id)
            DO UPDATE SET tenant_id=NEW.tenant_id, device_id=NEW.device_id,rssi=NEW.rssi,fw_version=NEW.fw_version,epoch=NEW.epoch,epoch_date=NEW.epoch_date,frame_type=NEW.frame_type,is_reboot=NEW.is_reboot,clamp_type=NEW.clamp_type,under_voltage=NEW.under_voltage,over_voltage=NEW.over_voltage,location_id=NEW.location_id,farm_id=NEW.farm_id,l1_name=NEW.l1_name,l2_name=NEW.l2_name,l3_name=NEW.l3_name,l1_ref=NEW.l1_ref,l2_ref=NEW.l2_ref,l3_ref=NEW.l3_ref,amp_drop_val=NEW.amp_drop_val,l1_amp=NEW.l1_amp,l2_amp=NEW.l2_amp,l3_amp=NEW.l3_amp,volt=NEW.volt,rn_volt=NEW.rn_volt,yn_volt=NEW.yn_volt,bn_volt=NEW.bn_volt,n_fault=NEW.n_fault,voltage_fault=NEW.voltage_fault,l1_fault=NEW.l1_fault,l2_fault=NEW.l2_fault,l3_fault=NEW.l3_fault,is_history=NEW.is_history
        WHERE NEW.epoch > iot.power_mon_lr.epoch;
    EXCEPTION
        WHEN OTHERS THEN
            INSERT INTO iot.trigger_log (trigger_name, exception_message)
            VALUES ('iot.power_mon', SQLERRM);
    END;
    RETURN NULL;
END
$BODY$;


CREATE TRIGGER power_mon_after_insert_trigger
    AFTER INSERT
    ON iot.power_mon
    FOR EACH ROW
EXECUTE PROCEDURE iot.power_mon_after_insert_trigger_fn();


-- ============================================================
--  APFC readings hypertable  (mirrors iot.power_mon pattern)
-- ============================================================

CREATE TABLE iot.apfc
(
    tenant_id          varchar,
    device_id          varchar,
    name               varchar,
    device_type        varchar,
    site_id            varchar,
    fw_version         varchar,
    epoch              bigint,
    epoch_date         timestamp with time zone,
    reason_for_packet  char(1),
    volt               numeric,
    pf                 numeric,
    lead               integer,
    pf_amp             numeric,
    kvar               numeric,
    kva                numeric,
    is_apfc            integer,
    target_pf          numeric,
    apfc_sel_kvar      numeric,
    apfc_decision      integer,
    relay_status       integer[],
    location_id        varchar,
    is_history         integer,

    -- connectivity
    ssid               varchar,
    rssi               integer,
    router_mac         varchar,
    ap_switch_rsn      integer,
    default_bssid      varchar,
    pref_scan_st       integer,
    pref_sw_st         integer,
    prev_ap_switch_rsn integer,
    prev_ap_bssid      varchar,

    -- energy counters
    mwh                numeric,
    mvah               numeric,
    mvarh              numeric,
    kw                 numeric,

    -- electrical
    l1_amp             numeric,
    l2_amp             numeric,
    volt_r             numeric,
    phase_loss         jsonb,
    total_load         numeric,

    -- apfc control / decision
    enable_apfc        integer,
    apfc_on_kvar       numeric,
    method             varchar,
    req_kvar_lookup    numeric,
    req_kvar_formula   numeric,
    req_kvar_used      numeric,
    total_kvar         numeric,
    decision_msg       varchar,
    selected_ctrl      integer,
    selected_kvar      numeric,
    force_lead         integer,
    apfc_block         varchar,
    cap_status         integer[],

    -- diagnostics / status
    diag_done_today    integer,
    diag_status        varchar,
    fault              integer,
    fault_codes        jsonb,
    power_sense        boolean,
    power_status       integer,
    meter_status       integer,
    nvs_save_count     integer,
    bak_queued         integer,

    created_at         timestamptz default now()
);
SELECT create_hypertable('iot.apfc', by_range('epoch_date'), migrate_data := true);


CREATE TABLE iot.apfc_lr
(
    tenant_id          varchar,
    device_id          varchar primary key,
    name               varchar,
    device_type        varchar,
    site_id            varchar,
    fw_version         varchar,
    epoch              bigint,
    epoch_date         timestamp with time zone,
    reason_for_packet  char(1),
    volt               numeric,
    pf                 numeric,
    lead               integer,
    pf_amp             numeric,
    kvar               numeric,
    kva                numeric,
    is_apfc            integer,
    target_pf          numeric,
    apfc_sel_kvar      numeric,
    apfc_decision      integer,
    relay_status       integer[],
    location_id        varchar,
    is_history         integer,

    -- connectivity
    ssid               varchar,
    rssi               integer,
    router_mac         varchar,
    ap_switch_rsn      integer,
    default_bssid      varchar,
    pref_scan_st       integer,
    pref_sw_st         integer,
    prev_ap_switch_rsn integer,
    prev_ap_bssid      varchar,

    -- energy counters
    mwh                numeric,
    mvah               numeric,
    mvarh              numeric,
    kw                 numeric,

    -- electrical
    l1_amp             numeric,
    l2_amp             numeric,
    volt_r             numeric,
    phase_loss         jsonb,
    total_load         numeric,

    -- apfc control / decision
    enable_apfc        integer,
    apfc_on_kvar       numeric,
    method             varchar,
    req_kvar_lookup    numeric,
    req_kvar_formula   numeric,
    req_kvar_used      numeric,
    total_kvar         numeric,
    decision_msg       varchar,
    selected_ctrl      integer,
    selected_kvar      numeric,
    force_lead         integer,
    apfc_block         varchar,
    cap_status         integer[],

    -- diagnostics / status
    diag_done_today    integer,
    diag_status        varchar,
    fault              integer,
    fault_codes        jsonb,
    power_sense        boolean,
    power_status       integer,
    meter_status       integer,
    nvs_save_count     integer,
    bak_queued         integer,

    created_at         timestamptz default now()
);


CREATE OR REPLACE FUNCTION iot.apfc_after_insert_trigger_fn()
    RETURNS TRIGGER
    LANGUAGE PLPGSQL AS
$BODY$
BEGIN
    BEGIN
        INSERT INTO iot.apfc_lr(
            tenant_id, device_id, name, device_type, site_id, fw_version, epoch, epoch_date,
            reason_for_packet, volt, pf, lead, pf_amp, kvar, kva, is_apfc, target_pf,
            apfc_sel_kvar, apfc_decision, relay_status, location_id, is_history,
            ssid, rssi, router_mac, ap_switch_rsn, default_bssid, pref_scan_st, pref_sw_st,
            prev_ap_switch_rsn, prev_ap_bssid,
            mwh, mvah, mvarh, kw,
            l1_amp, l2_amp, volt_r, phase_loss, total_load,
            enable_apfc, apfc_on_kvar, method, req_kvar_lookup, req_kvar_formula, req_kvar_used,
            total_kvar, decision_msg, selected_ctrl, selected_kvar, force_lead, apfc_block, cap_status,
            diag_done_today, diag_status, fault, fault_codes, power_sense, power_status, meter_status,
            nvs_save_count, bak_queued)
        VALUES (
            NEW.tenant_id, NEW.device_id, NEW.name, NEW.device_type, NEW.site_id, NEW.fw_version, NEW.epoch, NEW.epoch_date,
            NEW.reason_for_packet, NEW.volt, NEW.pf, NEW.lead, NEW.pf_amp, NEW.kvar, NEW.kva, NEW.is_apfc, NEW.target_pf,
            NEW.apfc_sel_kvar, NEW.apfc_decision, NEW.relay_status, NEW.location_id, NEW.is_history,
            NEW.ssid, NEW.rssi, NEW.router_mac, NEW.ap_switch_rsn, NEW.default_bssid, NEW.pref_scan_st, NEW.pref_sw_st,
            NEW.prev_ap_switch_rsn, NEW.prev_ap_bssid,
            NEW.mwh, NEW.mvah, NEW.mvarh, NEW.kw,
            NEW.l1_amp, NEW.l2_amp, NEW.volt_r, NEW.phase_loss, NEW.total_load,
            NEW.enable_apfc, NEW.apfc_on_kvar, NEW.method, NEW.req_kvar_lookup, NEW.req_kvar_formula, NEW.req_kvar_used,
            NEW.total_kvar, NEW.decision_msg, NEW.selected_ctrl, NEW.selected_kvar, NEW.force_lead, NEW.apfc_block, NEW.cap_status,
            NEW.diag_done_today, NEW.diag_status, NEW.fault, NEW.fault_codes, NEW.power_sense, NEW.power_status, NEW.meter_status,
            NEW.nvs_save_count, NEW.bak_queued
        )
        ON CONFLICT (device_id)
            DO UPDATE SET
                tenant_id=NEW.tenant_id, device_id=NEW.device_id, name=NEW.name, device_type=NEW.device_type,
                site_id=NEW.site_id, fw_version=NEW.fw_version, epoch=NEW.epoch, epoch_date=NEW.epoch_date,
                reason_for_packet=NEW.reason_for_packet, volt=NEW.volt, pf=NEW.pf, lead=NEW.lead, pf_amp=NEW.pf_amp,
                kvar=NEW.kvar, kva=NEW.kva, is_apfc=NEW.is_apfc, target_pf=NEW.target_pf,
                apfc_sel_kvar=NEW.apfc_sel_kvar, apfc_decision=NEW.apfc_decision, relay_status=NEW.relay_status,
                location_id=NEW.location_id, is_history=NEW.is_history,
                ssid=NEW.ssid, rssi=NEW.rssi, router_mac=NEW.router_mac, ap_switch_rsn=NEW.ap_switch_rsn,
                default_bssid=NEW.default_bssid, pref_scan_st=NEW.pref_scan_st, pref_sw_st=NEW.pref_sw_st,
                prev_ap_switch_rsn=NEW.prev_ap_switch_rsn, prev_ap_bssid=NEW.prev_ap_bssid,
                mwh=NEW.mwh, mvah=NEW.mvah, mvarh=NEW.mvarh, kw=NEW.kw,
                l1_amp=NEW.l1_amp, l2_amp=NEW.l2_amp, volt_r=NEW.volt_r, phase_loss=NEW.phase_loss, total_load=NEW.total_load,
                enable_apfc=NEW.enable_apfc, apfc_on_kvar=NEW.apfc_on_kvar, method=NEW.method,
                req_kvar_lookup=NEW.req_kvar_lookup, req_kvar_formula=NEW.req_kvar_formula, req_kvar_used=NEW.req_kvar_used,
                total_kvar=NEW.total_kvar, decision_msg=NEW.decision_msg, selected_ctrl=NEW.selected_ctrl,
                selected_kvar=NEW.selected_kvar, force_lead=NEW.force_lead, apfc_block=NEW.apfc_block, cap_status=NEW.cap_status,
                diag_done_today=NEW.diag_done_today, diag_status=NEW.diag_status, fault=NEW.fault, fault_codes=NEW.fault_codes,
                power_sense=NEW.power_sense, power_status=NEW.power_status, meter_status=NEW.meter_status,
                nvs_save_count=NEW.nvs_save_count, bak_queued=NEW.bak_queued
        WHERE NEW.epoch > iot.apfc_lr.epoch;
    EXCEPTION
        WHEN OTHERS THEN
            INSERT INTO iot.trigger_log (trigger_name, exception_message)
            VALUES ('iot.apfc', SQLERRM);
    END;
    RETURN NULL;
END
$BODY$;


CREATE TRIGGER apfc_after_insert_trigger
    AFTER INSERT
    ON iot.apfc
    FOR EACH ROW
EXECUTE PROCEDURE iot.apfc_after_insert_trigger_fn();


-- ============================================================
--  Pumpmon-E readings hypertable  (mirrors iot.power_mon pattern)
--  Single-phase pumping-station monitor: amps + LL voltage
-- ============================================================

CREATE TABLE iot.pumpmon_e
(
    tenant_id           varchar,
    device_id           varchar,
    frame_type          char(1),
    epoch               bigint,
    epoch_date          timestamp with time zone,
    fw_version          integer,
    location_id         varchar,
    location_name       varchar,
    farm_id             varchar,
    pumping_station_id  varchar,
    wifi_ssid           varchar,
    rssi                integer,
    amps                numeric,
    ll_voltage          numeric,
    backup_seq_count    integer,
    remaining_to_cloud  integer,
    is_history          integer,
    created_at          timestamptz default now()
);
SELECT create_hypertable('iot.pumpmon_e', by_range('epoch_date'), migrate_data := true);

CREATE INDEX IF NOT EXISTS idx_pumpmon_e_location_epoch
    ON iot.pumpmon_e (location_id, epoch_date DESC);
CREATE INDEX IF NOT EXISTS idx_pumpmon_e_device_epoch
    ON iot.pumpmon_e (device_id, epoch_date DESC);

-- NOTE: no iot.pumpmon_e_lr latest-reading table for now.
-- Live/latest readings are served from Redis KV (key: pumpmon_e:<locationId>).


-- ============================================================
--  Pumpmon-D readings hypertable  (mirrors iot.pumpmon_e pattern)
--  Diesel pumping-station monitor: engine, temperature, pressure,
--  fuel, relays, totalizers, session and fault telemetry
-- ============================================================

CREATE TABLE iot.pumpmon_d
(
    tenant_id                   varchar,
    frame_type                  varchar,
    device_type                 varchar,
    device_id                   varchar,
    fw_version                  varchar,
    last_firmware_update_epoch  bigint,
    local_ip                    varchar,
    wifi_ssid                   varchar,
    rssi                        integer,
    battery_voltage             numeric,
    epoch                       bigint,
    epoch_date                  timestamp with time zone,
    tz_hr                       integer,
    tz_min                      integer,
    local_offset_time_min       integer,
    is_history                  integer,
    frames_in_backup            integer,
    is_reboot                   integer,
    location_id                 varchar,
    location_name               varchar,
    farm_id                     varchar,
    farm_name                   varchar,
    pumping_station_id          varchar,
    pumping_station_name        varchar,
    pump_model                  varchar,

    -- engine
    engine_state                integer,
    engine_sub_state            integer,
    engine_rpm                  numeric,

    -- temperature / pressure
    temp1                       numeric,
    temp2                       numeric,
    pressure1                   numeric,
    pressure2                   numeric,

    -- fuel
    diesel_in                   numeric,
    diesel_out                  numeric,
    diesel_used                 numeric,

    -- totalizers
    lifetime_hours              numeric,
    lifetime_fuel_used          numeric,
    lifetime_start_count        integer,
    lifetime_mileage            numeric,
    max_rpm                     numeric,
    max_temperature             numeric,
    max_pressure                numeric,
    trip_hours                  numeric,
    trip_fuel_used              numeric,
    trip_start_count            integer,
    service_hours               numeric,
    remaining_service_hours     numeric,

    -- session
    session_active              boolean,
    session_start_time          bigint,
    session_end_time            bigint,
    session_duration            bigint,
    session_fuel_used           numeric,
    session_mileage             numeric,
    last_stop_reason            varchar,

    -- faults
    shutdown_armed              boolean,
    fault_codes                 jsonb,

    created_at                  timestamptz default now()
);
SELECT create_hypertable('iot.pumpmon_d', by_range('epoch_date'), migrate_data := true);

CREATE INDEX IF NOT EXISTS idx_pumpmon_d_device_epoch
    ON iot.pumpmon_d (device_id, epoch_date DESC);
CREATE INDEX IF NOT EXISTS idx_pumpmon_d_location_epoch
    ON iot.pumpmon_d (location_id, epoch_date DESC);
CREATE INDEX IF NOT EXISTS idx_pumpmon_d_tenant_epoch
    ON iot.pumpmon_d (tenant_id, epoch_date DESC);

-- NOTE: no iot.pumpmon_d_lr latest-reading table, same as pumpmon_e.
-- Live/latest readings are served from Redis KV (key: pumpmon_d:<locationId>).

-- PUMPMON-D session-summary frames (frameType 'S').
--
-- A PUMPMON-D device posts its regular telemetry to POST /createPumpmonDReadings,
-- which lands in iot.pumpmon_d. When an engine run ends the device also sends an
-- 'S' frame carrying the closed session's totals. Those totals are point-in-time
-- summaries rather than telemetry samples, so they get their own table here, keyed
-- by location_id + epoch / epoch_date.
--
-- The 'S' frame still writes its full row to iot.pumpmon_d as before -- this table
-- is an additional, narrower write, not a replacement.
--
-- Written by workers/pumpmon-d.js via insertBulkPumpmonDSessionsToDB.
--
-- Append-only: every 'S' frame becomes a row, including device resends and history
-- replays. Readers that need one row per session should de-duplicate on
-- (location_id, session_start_time), preferring the highest epoch.

CREATE TABLE IF NOT EXISTS iot.pumpmon_d_sessions (
    id                      BIGSERIAL,

    -- identity / routing
    tenant_id               VARCHAR,
    device_id               VARCHAR,
    device_type             VARCHAR,
    frame_type              VARCHAR,
    location_id             VARCHAR,
    location_name           VARCHAR,
    farm_id                 VARCHAR,
    farm_name               VARCHAR,
    pumping_station_id      VARCHAR,
    pumping_station_name    VARCHAR,

    -- frame arrival time
    epoch                   BIGINT NOT NULL,
    epoch_date              TIMESTAMPTZ NOT NULL,
    tz_hr                   INTEGER,
    tz_min                  INTEGER,
    is_history              INTEGER DEFAULT 0,

    -- session payload (the six 'S'-frame fields)
    session_start_time      BIGINT,      -- sessionST, epoch seconds
    session_end_time        BIGINT,      -- sessionET, epoch seconds
    session_duration        BIGINT,      -- sessionDurationSec
    session_fuel_used       NUMERIC,     -- sessionFuelUsed
    session_mileage         NUMERIC,     -- sessionMileage
    last_stop_reason        VARCHAR,     -- sessionLastStopReason, e.g. 'PWR'

    created_at              TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id, epoch_date)
);

SELECT create_hypertable(
    'iot.pumpmon_d_sessions',
    'epoch_date',
    if_not_exists => TRUE
);

CREATE INDEX IF NOT EXISTS idx_pumpmon_d_sessions_location_epoch
    ON iot.pumpmon_d_sessions (location_id, epoch_date DESC);

CREATE INDEX IF NOT EXISTS idx_pumpmon_d_sessions_device_epoch
    ON iot.pumpmon_d_sessions (device_id, epoch_date DESC);

CREATE INDEX IF NOT EXISTS idx_pumpmon_d_sessions_tenant_epoch
    ON iot.pumpmon_d_sessions (tenant_id, epoch_date DESC);

-- Supports "the session that started at T for this pump" lookups and the
-- de-duplication described above.
CREATE INDEX IF NOT EXISTS idx_pumpmon_d_sessions_location_session_start
    ON iot.pumpmon_d_sessions (location_id, session_start_time DESC);
