CREATE OR REPLACE FUNCTION  func_text(func_name varchar)
  RETURNS TABLE (function varchar, full_text varchar) AS
$func$
BEGIN
   RETURN QUERY
    SELECT P.proname :: varchar, F.full_text :: varchar
    FROM
    (
      SELECT oid, proname
      FROM pg_proc
      WHERE lower(proname) like '%' || lower(func_name) || '%'
    ) AS P
    JOIN LATERAL
    (SELECT pg_get_functiondef(P.oid) AS full_text) AS F ON TRUE;
END
$func$ LANGUAGE plpgsql;

-- SELECT * FROM func_text('func_text')
--################################################BO Schema ##################################################
CREATE SCHEMA IF NOT EXISTS bo;
create table IF NOT EXISTS bo.routine(
     id serial primary key,
     name varchar,
     category varchar,
     aeration jsonb,
     feeder jsonb,
     feed_percentage int DEFAULT 0,
     is_active boolean,
     created_at timestamptz DEFAULT NOW(),
     updated_at timestamptz
);
create table IF NOT EXISTS bo.schedule_routine
(
    id         serial primary key,
    name       varchar,
    category   varchar,
    routine_id int,
    start_date date,
    end_data   date,
    is_active boolean,
    created_at timestamptz DEFAULT NOW(),
    updated_at timestamptz,
    CONSTRAINT fk_routine
        FOREIGN KEY (routine_id) references bo.routine (id)
);
create table IF NOT EXISTS bo.schedule_routine_pond(
        id         serial primary key,
        schedule_routine_id int,
        pond_id varchar,
        name varchar,
        created_at timestamptz DEFAULT NOW() ,
        CONSTRAINT fk_schedule_routine_id
        FOREIGN KEY (schedule_routine_id) references bo.schedule_routine (id),
         constraint schedule_routine_pond_schedule_routine_id_pond_id
        unique (schedule_routine_id, pond_id)
);
create table IF NOT EXISTS bo.pond_daily_config
(
    id                  serial not null
        constraint pond_daily_config_pkey
            primary key,
    pond_id             varchar,
    date                date,
    day_feed_weight     integer,
    deviation           JSONB default '{}' , 
    each_spin_feed      integer,
    feed_type           varchar,
    feed_dispensed      float,
    min_do              integer,
    created_at          timestamptz default now(),
    updated_at          timestamptz,
    constraint pond_daily_config_pond_id_date
        unique (pond_id, date)
);

create table IF NOT EXISTS bo.user_activity
(
    id serial primary key,
    user_id varchar,
    screen_id varchar,
    screen_id_type varchar,
    type varchar,
    create_at timestamptz default current_timestamp
);

create table IF NOT EXISTS bo.alarm(
    id serial primary key ,
    device_type varchar,
    device_id varchar,
    location_id varchar,
    pond_id varchar,
    type varchar,
    category varchar default '',
    remarks varchar default '',
    is_open boolean default true,
    epoch bigint,
    epoch_date timestamptz,
    created_at timestamptz default current_timestamp,
    updated_at timestamptz
);
--################################################DC Schema ##################################################
CREATE SCHEMA IF NOT EXISTS dc;

CREATE TABLE IF NOT EXISTS dc.deviceStatus(
    deviceId varchar primary key,
    fwVersion decimal,
    type varchar,
    isOnline boolean,
    connectedAt timestamptz,
    disconnectedAt timestamptz
);
CREATE TABLE IF NOT EXISTS dc.deviceEvent(
    id serial PRIMARY KEY,
    deviceId varchar,
    event varchar,
    message json,
    response json,
    createdAt timestamptz,
    updatedAt timestamptz
);

--################################################IOT Schema ################################################
CREATE SCHEMA IF NOT EXISTS iot;

create table IF NOT EXISTS iot.starter_lookup(
    starter_id varchar,
    starter_name varchar,
    starter_deviceId varchar,
    aeration_location_id varchar,
    aeration_port_name varchar,
    aeration_port_no varchar,
    pond_id varchar,
    pond_name varchar,
    is_active boolean,
    updated_at timestamptz DEFAULT now(),
constraint starter_lookup_pond_id_starter_id_aeration_location_id
        unique (pond_id, starter_id, aeration_location_id)
);
ALTER TABLE iot.starter_lookup SET (fillfactor=90);


CREATE TABLE IF NOT EXISTS iot.trigger_log
(
    log_id            serial not null
        constraint trigger_log_pkey
            primary key,
    trigger_name      varchar(255),
    exception_message text,
    params jsonb,
    timestamp         timestamptz default CURRENT_TIMESTAMP
);
  

CREATE TABLE IF NOT EXISTS iot.aerator
(
device_id varchar,
location_id varchar,
pond_id varchar,
vtg_fault int,
voltage numeric,
current_fault numeric,
current numeric,
state bool,
epoch bigint,
epoch_date timestamptz,
rssi int,
create_at timestamptz
);

SELECT create_hypertable('iot.aerator', by_range('epoch_date'),migrate_data := true,if_not_exists => TRUE);

ALTER TABLE iot.aerator ADD COLUMN IF NOT EXISTS farm_id varchar;
ALTER TABLE iot.aerator ADD COLUMN IF NOT EXISTS mode varchar;


CREATE TABLE IF NOT EXISTS iot.aerator_lr
(
device_id varchar,
location_id varchar primary key,
pond_id varchar,
vtg_fault int,
voltage numeric,
current_fault numeric,
current numeric,
state bool,
epoch bigint,
epoch_date timestamptz,
create_at timestamptz
);

ALTER TABLE iot.aerator_lr SET (fillfactor=90);

ALTER TABLE iot.aerator_lr ADD COLUMN IF NOT EXISTS farm_id varchar;
ALTER TABLE iot.aerator_lr ADD COLUMN IF NOT EXISTS mode varchar;

CREATE OR REPLACE FUNCTION iot_aerator_after_insert_trigger_fn()
    RETURNS TRIGGER
    LANGUAGE PLPGSQL AS
$BODY$
BEGIN
    BEGIN
        INSERT INTO iot.aerator_lr(device_id,location_id, pond_id, vtg_fault, voltage, current_fault, current, state, epoch, epoch_date, farm_id, mode, create_at)
        values (NEW.device_id,NEW.location_id, NEW.pond_id, NEW.vtg_fault, NEW.voltage, NEW.current_fault, NEW.current, NEW.state, NEW.epoch, NEW.epoch_date, NEW.farm_id, NEW.mode, NEW.create_at)
        ON CONFLICT (location_id)
            DO UPDATE SET device_id=NEW.device_id,location_id=NEW.location_id, pond_id=NEW.pond_id, vtg_fault=NEW.vtg_fault, voltage=NEW.voltage, current_fault=NEW.current_fault, current=NEW.current, state=NEW.state, epoch=NEW.epoch, epoch_date=NEW.epoch_date, farm_id=NEW.farm_id, mode=NEW.mode, create_at=NEW.create_at
        where NEW.epoch > iot.aerator_lr.epoch;
    EXCEPTION
        WHEN OTHERS THEN
            INSERT INTO iot.trigger_log (trigger_name, exception_message)
            VALUES ('iot.aerator_lr', SQLERRM);
    END;
    RETURN NULL;
END
$BODY$;
 



DO
$$
    BEGIN
        CREATE TRIGGER iot_aerator_after_insert_trigger
            AFTER INSERT
            ON iot.aerator
            FOR EACH ROW
        EXECUTE PROCEDURE iot_aerator_after_insert_trigger_fn();
    EXCEPTION
        WHEN duplicate_object THEN
            NULL;
    END;
$$;




create table IF NOT EXISTS iot.feeder_readings(
    device_id varchar,
    epoch bigint,
    epoch_date timestamptz,
    frameType char,
    mode int,
    state int,
    slotId int,
    each_spin_feed float,
    gap_between_feed int,
    day_feed_weight int,
    slot_feed_weight int,
    feed_dispensed_today float,
    feed_dispensed_in_current_slot float,
    feed_type varchar,
    spinner_motor_current float,
    feed_dispensed boolean,
    fault int,
    feeder_location_id varchar,
    pond_id varchar,
    created_at timestamptz default now()
);
SELECT create_hypertable('iot.feeder_readings', by_range('epoch_date'),migrate_data := true,if_not_exists => TRUE);


create table IF NOT EXISTS iot.do
(
    pond_id varchar,
    epoc bigint,
    epoch_date timestamptz,
    name varchar,
    device_id varchar,
    fw_Ver int,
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
    local_ip varchar,
    router_mac_id varchar,
    rf_id varchar,
    ocation_id varchar default '',
    user_name varchar,
    create_at timestamptz DEFAULT NOW()
);
SELECT create_hypertable('iot.do', by_range('epoch_date'),migrate_data := true,if_not_exists => TRUE);

create table IF NOT EXISTS iot.do_lr
(
    pond_id varchar primary key ,
    epoch bigint,
    epoch_date timestamptz,
    name varchar,
    device_id varchar,
    fw_Ver int,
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
    local_ip varchar,
    router_mac_id varchar,
    rf_id varchar,
    ocation_id varchar default '',
    user_name varchar,
    create_at timestamptz DEFAULT NOW()
);
ALTER TABLE iot.do_lr SET (fillfactor=90);



CREATE OR REPLACE FUNCTION iot_do_after_insert_trigger_fn()
    RETURNS TRIGGER
    LANGUAGE PLPGSQL AS
$BODY$
BEGIN
    BEGIN
        INSERT INTO iot.do_lr(pond_id, epoch, epoch_date, name, device_id, fw_ver, is_reboot, rssi, wifi_ssid, reason_for_packet, is_rtc_synced, is_history,  lat, long, "do", saturation_pct, temp, local_ip ,router_mac_id ,rf_id,location_id ,user_name ,create_at)
        values (NEW.pond_id, NEW.epoch, NEW.epoch_date, NEW.name, NEW.device_id, NEW.fw_ver, NEW.is_reboot, NEW.rssi, NEW.wifi_ssid, NEW.reason_for_packet, NEW.is_rtc_synced, NEW.is_history, NEW.lat, NEW.long, NEW."do", NEW.saturation_pct, NEW.temp,NEW.local_ip ,NEW.router_mac_id ,NEW.rf_id,NEW.location_id ,NEW.user_name,NEW.create_at)
        ON CONFLICT (pond_id)
            DO UPDATE SET  epoch=NEW.epoch, epoch_date=NEW.epoch_date, name=NEW.name,device_id= NEW.device_id, fw_ver=NEW.fw_ver, is_reboot=NEW.is_reboot, rssi=NEW.rssi, wifi_ssid=NEW.wifi_ssid,reason_for_packet= NEW.reason_for_packet, is_rtc_synced=NEW.is_rtc_synced, is_history=NEW.is_history, local_ip=NEW.local_ip ,router_mac_id=NEW.router_mac_id ,rf_id=NEW.rf_id,location_id=NEW.location_id ,user_name=NEW.user_name, lat=NEW.lat, long=NEW.long, "do"=NEW."do", saturation_pct=NEW.saturation_pct,temp= NEW.temp,create_at=NEW.create_at
        where NEW.epoch > iot.do_lr.epoch;
    EXCEPTION
        WHEN OTHERS THEN
            INSERT INTO iot.trigger_log (trigger_name, exception_message)
            VALUES ('iot.do_lr', SQLERRM);
    END;
    RETURN NULL;
END
$BODY$;


DO
$$
    BEGIN
        CREATE TRIGGER iot_do_after_insert_trigger
            AFTER INSERT
            ON iot.do
            FOR EACH ROW
        EXECUTE PROCEDURE iot_do_after_insert_trigger_fn();
    EXCEPTION
        WHEN duplicate_object THEN
            NULL;
    END;
$$;


create table if not exists iot.aeration_uptime
(
    pond_id             varchar not null,
    location_id         varchar not null,
    schedule_routine_id varchar not null,
    aeration_location   varchar,
    star_end            varchar,
    start_date_time     timestamptz,
    end_date_time       timestamptz,
    aeration_scheduled      int,
    aeration_up      int,
    aeration_date       date,
    constraint pond_id_location_id_schedule_routine_id_star_end_aeration_date
        unique (pond_id, location_id, schedule_routine_id,star_end, aeration_date)
);

CREATE INDEX if not exists idx_pond_id
    ON iot.aeration_uptime (pond_id);

SELECT create_hypertable('iot.aeration_uptime', by_range('aeration_date'), migrate_data := true, if_not_exists => TRUE);


create table if not exists iot.network_log
(
device_id varchar,
server_ip varchar,
epoch varchar,
rssi int,
reset_reason varchar,
epoch_date timestamptz,
server_port int,
router_mac varchar,
local_ip varchar,
reason_forlog int,
ssid varchar
);
SELECT create_hypertable('iot.network_log', by_range('epoch_date'), migrate_data := true, if_not_exists => TRUE);



create table if not exists iot.hydrophone_readings
(
    id        varchar,
    deviceid  varchar                  not null,
    epoch     bigint                   not null,
    frequency varchar                  not null,
    timestamp timestamp with time zone not null,
    reading   numeric                  not null,
    createdat timestamp with time zone 
);

SELECT create_hypertable('iot.hydrophone_readings', by_range('epoch'), migrate_data := true, if_not_exists => TRUE);

    
CREATE INDEX if not exists  deviceid_frequency_epoch
ON iot.hydrophone_readings(deviceid,frequency,epoch);

CREATE INDEX if not exists  epoch
ON iot.hydrophone_readings(epoch);

create table if not exists iot.hydrophone_intake
(
    id               serial                   not null,
    deviceid         varchar                  not null,
    control_decision varchar,
    frequency        varchar                  not null,
    cycle_start      timestamp with time zone not null,
    cycle_end        timestamp with time zone not null,
    spinner_time     integer                  not null,
    graph_area       numeric                  not null,
    graph_class      boolean                  not null,
    control_quantity integer,
    createdat        timestamp with time zone
);

create table if not exists iot.hydrophone_config
(
    deviceid  varchar not null
        constraint hydrophone_config_pkey
            primary key,
    data      jsonb,
    createdat timestamp with time zone,
    updatedat timestamp with time zone
);

create table if not exists iot.aqua_bot
(
    device_id              varchar,
    rssi                   integer,
    epoch                  bigint,
    frame_type             char,
    aqua_bot_location_id     varchar,
    pond_id                varchar,
    mode                   integer,
    trip_id                bigint,
    trip_status            integer,
    trip_time              integer,
    reason_stop            integer,
    lat                    numeric,
    lng                    numeric,
    weight_to_disburse     numeric,
    current_weight         numeric,
    b_volt                 numeric,
    b_curr                 numeric,
    b_soc                  numeric,
    feeder_status          integer,
    e_test_state           integer,
    e_cur                  numeric,
    p_cur                  numeric,
    t_cnt                   integer,
    c_cnt                   integer,
    faults                 integer,
    current_post           integer,
    desired_sog            integer,
    cog                    numeric,
    sog                    numeric,
    stuck_cnt              integer,
    is_reverse              integer,
    distance_step          numeric,
    distance_between_posts integer,
    distance_frm_post       integer,
    drive_decision         integer,
    bearing_btn_stations   integer,
    drive_motor_speed      integer,
    drive_motor_direction  integer,
    travelled_distance     integer,
    distance_to_travel     integer,
    spin_counter integer,
    epoch_date timestamptz,
    created_at timestamptz default current_timestamp
);
SELECT create_hypertable('iot.aqua_bot', by_range('epoch_date'), migrate_data := true, if_not_exists => TRUE);

create table if not exists iot.shrimp_count_session
(
    id  SERIAL primary key,
    from_id varchar default '',
    from_name varchar default '',
    to_id varchar,
    to_name varchar,
    target_count int default 0,
    type varchar,
    is_committed boolean default false,
    is_active boolean default true,
    committed_at timestamptz,
    created_at timestamptz default CURRENT_TIMESTAMP,
    updated_at timestamptz
);

create table if not exists iot.shrimp_count_session_readings
(
    id  SERIAL primary key,
    shrimp_count_session_id int ,
    from_id varchar default '',
    from_name varchar default '',
    biomass_scale numeric default 0,
    sample_scale numeric default 0,
    abw numeric default 0,
    abw_ml_url varchar default '',
    abw_ml_json jsonb,
    sequence_number int,
    created_at timestamptz default CURRENT_TIMESTAMP,
    updated_at timestamptz,
    FOREIGN KEY (shrimp_count_session_id) REFERENCES  iot.shrimp_count_session(id)
);

create table if not exists iot.pp_inward(
  id serial primary key,
  session_id varchar unique ,
  lot_number varchar default '',
  name varchar,
  weight_from_gate  float,
  count_at_farm_gate int,
  trays_received_from_farm int,
  is_committed boolean default false,
  status varchar default 'OPEN',
  lot_Start_Time timestamptz,
  lot_End_Time timestamptz,
  Verified_Weight float,
  Verified_Net_Weight float,
  Verified_Count int,
  Verified_No_Of_Trays int,
  created_at timestamptz default current_timestamp,
  updated_at timestamptz default current_timestamp
);

create table if not exists iot.pp_inward_reading(
    id serial,
    session_id varchar,
    lot_number varchar,
    location_Id varchar,
    location_name varchar,
    time time,
    weight float,
    total_weight float,
    sequence_number int,
    crates int,
    epoch bigint,
    epoch_date timestamptz,
    created_at timestamptz default current_timestamp
);

create table if not exists iot.pp_packing(
    id serial,
    session_id varchar unique,
    lot_numbers varchar default '',
    stock_type varchar,
    customer_po varchar,
    product_sku varchar,
    product_category varchar,
    traceability_Code varchar,
    packing_style varchar,
    quantity int,
    net_weight float,
    min_weight float,
    max_weight float,
    status varchar default 'OPEN',
    created_at timestamptz default current_timestamp,
    updated_at timestamptz default current_timestamp
);


create table if not exists iot.pp_packing_reading(
    id serial,
    device_id varchar,
    session_id varchar,
    location_Id varchar,
    location_name varchar,
    time time,
    weight float,
    min_weight float,
    max_weight float,
    total_weight float,
    sequence_number int,
    epoch bigint,
    fault int,
    epoch_date timestamptz,
    created_at timestamptz default current_timestamp
);