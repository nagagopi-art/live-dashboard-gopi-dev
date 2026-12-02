CREATE SCHEMA "live_feed";

CREATE TABLE "live_feed"."feeder_modes" (
  "id" serial PRIMARY KEY,
  "mode" VARCHAR NOT NULL,
  "created_at" timestamptz DEFAULT (CURRENT_TIMESTAMP)
);

CREATE TABLE "live_feed"."feed_type" (
  "id" serial PRIMARY KEY,
  "farm_id" varchar NOT NULL,
  "feed_name" varchar NOT NULL,
  "calibration" int,
  "created_at" timestamptz DEFAULT (CURRENT_TIMESTAMP),
  "updated_at" timestamptz DEFAULT (CURRENT_TIMESTAMP)
);

CREATE TABLE "live_feed"."feed_templates" (
  "id" serial PRIMARY KEY,
  "tenant_id" varchar NOT NULL,
  "farm_id" varchar NOT NULL,
  "template_name" varchar NOT NULL,
  "mode_id" int NOT NULL,
  "mode" varchar NOT NULL,
  "feed_type_id" int,
  "created_at" timestamptz DEFAULT (CURRENT_TIMESTAMP),
  "updated_at" timestamptz DEFAULT (CURRENT_TIMESTAMP)
);

CREATE TABLE "live_feed"."feed_template_slots" (
  "id" serial PRIMARY KEY,
  "feed_template_id" int NOT NULL,
  "feed_ratio" int,
  "start_time" int,
  "end_time" int,
  "created_at" timestamptz DEFAULT (CURRENT_TIMESTAMP),
  "updated_at" timestamptz DEFAULT (CURRENT_TIMESTAMP)
);

CREATE TABLE "live_feed"."hydrophone_controlls" (
  "id" serial PRIMARY KEY,
  "feed_template_id" int NOT NULL,
  "increase_percentage" int NOT NULL,
  "episode_duration" int NOT NULL,
  "break_duration" int NOT NULL,
  "initial_cycle_spin_duration" int NOT NULL,
  "initial_cycle_interval_duration" int NOT NULL,
  "cycle_threshold" int NOT NULL,
  "calling_threshold" int NOT NULL,
  "min_cycle_interval" int NOT NULL,
  "min_spin_time" int NOT NULL,
  "max_spin_time" int NOT NULL,
  "calling_spin_duration" int NOT NULL,
  "calling_interval" int NOT NULL,
  "control_algorithm" jsonb NOT NULL,
  "created_at" timestamptz DEFAULT (CURRENT_TIMESTAMP),
  "updated_at" timestamptz DEFAULT (CURRENT_TIMESTAMP)
);

COMMENT ON COLUMN "live_feed"."hydrophone_controlls"."episode_duration" IS 'seconds';

COMMENT ON COLUMN "live_feed"."hydrophone_controlls"."break_duration" IS 'seconds';

COMMENT ON COLUMN "live_feed"."hydrophone_controlls"."control_algorithm" IS 'Adjustments and constraints';

ALTER TABLE "live_feed"."hydrophone_controlls" ADD FOREIGN KEY ("feed_template_id") REFERENCES "live_feed"."feed_templates" ("id");

CREATE TABLE "live_feed"."daily_hydrophone_controlls" (
  "id" serial PRIMARY KEY,
  "routine_template_daily_id" int NOT NULL,
  "increase_percentage" int NOT NULL,
  "episode_duration" int NOT NULL,
  "break_duration" int NOT NULL,
  "initial_cycle_spin_duration" int NOT NULL,
  "initial_cycle_interval_duration" int NOT NULL,
  "cycle_threshold" int NOT NULL,
  "calling_threshold" int NOT NULL,
  "min_cycle_interval" int NOT NULL,
  "min_spin_time" int NOT NULL,
  "max_spin_time" int NOT NULL,
  "calling_spin_duration" int NOT NULL,
  "calling_interval" int NOT NULL,
  "control_algorithm" jsonb NOT NULL,
  "created_at" timestamptz DEFAULT (CURRENT_TIMESTAMP),
  "updated_at" timestamptz DEFAULT (CURRENT_TIMESTAMP)
);

ALTER TABLE "live_feed"."daily_hydrophone_controlls" ADD FOREIGN KEY ("routine_template_daily_id") REFERENCES "live_feed"."routine_template_daily" ("id");

ALTER TABLE "live_feed"."feed_templates" ADD FOREIGN KEY ("mode_id") REFERENCES "live_feed"."feeder_modes" ("id");

ALTER TABLE "live_feed"."feed_templates" ADD FOREIGN KEY ("feed_type_id") REFERENCES "live_feed"."feed_type" ("id");

ALTER TABLE "live_feed"."feed_template_slots" ADD FOREIGN KEY ("feed_template_id") REFERENCES "live_feed"."feed_templates" ("id");

ALTER TABLE "live_feed"."routine_template" ADD FOREIGN KEY ("mode_id") REFERENCES "live_feed"."feeder_modes" ("id");

CREATE TABLE live_feed.routine_template (
    id SERIAL PRIMARY KEY,
    tenant_id VARCHAR NOT NULL,
    farm_id VARCHAR NOT NULL,
    pond_id VARCHAR NOT NULL,
    pond_name VARCHAR,
    zone_id VARCHAR,
    zone_name VARCHAR,
    mode_id INT NOT NULL,
    mode VARCHAR NOT NULL,
    level VARCHAR,
    feed_template_id INT NOT NULL,
    today_dispensed_feed DOUBLE PRECISION,
    feed_rate DOUBLE PRECISION,
    esf INT,
    feed_interval INT,
    feed_type_id INT,
    feed_type VARCHAR,
    start_date DATE,
    end_date DATE,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_rt_mode
        FOREIGN KEY (mode_id)
        REFERENCES live_feed.feeder_modes(id),
    CONSTRAINT fk_rt_feed_template
        FOREIGN KEY (feed_template_id)
        REFERENCES live_feed.feed_templates(id)
);

CREATE INDEX idx_rt_tenant_id
    ON live_feed.routine_template (tenant_id);

CREATE INDEX idx_rt_farm_id
    ON live_feed.routine_template (farm_id);

CREATE INDEX idx_rt_pond_id
    ON live_feed.routine_template (pond_id);

CREATE INDEX idx_rt_mode_id
    ON live_feed.routine_template (mode_id);

CREATE INDEX idx_rt_date_range
    ON live_feed.routine_template (start_date, end_date);


CREATE TABLE live_feed.routine_template_daily (
    id SERIAL PRIMARY KEY,
    routine_template_id INT NOT NULL,
    tenant_id VARCHAR NOT NULL,
    farm_id VARCHAR NOT NULL,
    pond_id VARCHAR NOT NULL,
    pond_name VARCHAR,
    zone_id VARCHAR,
    zone_name VARCHAR,
    mode_id INT NOT NULL,
    mode VARCHAR NOT NULL,
    level VARCHAR,
    feed_template_id INT NOT NULL,
    feed_rate DOUBLE PRECISION,
    esf INT,
    feed_interval INT,
    feed_type_id INT,
    feed_type VARCHAR,
    today_dispensed_feed DOUBLE PRECISION,
    routine_date DATE NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_rtd_routine_template
        FOREIGN KEY (routine_template_id)
        REFERENCES live_feed.routine_template(id),
    CONSTRAINT fk_rtd_mode
        FOREIGN KEY (mode_id)
        REFERENCES live_feed.feeder_modes(id),
    CONSTRAINT fk_rtd_feed_template
        FOREIGN KEY (feed_template_id)
        REFERENCES live_feed.feed_templates(id)
);

CREATE INDEX idx_rtd_routine_template_id
    ON live_feed.routine_template_daily (routine_template_id);

CREATE INDEX idx_rtd_routine_date
    ON live_feed.routine_template_daily (routine_date);


CREATE TABLE live_feed.daily_routine_slots (
    id SERIAL PRIMARY KEY,
    tenant_id VARCHAR NOT NULL,
    farm_id VARCHAR NOT NULL,
    pond_id VARCHAR NOT NULL,
    zone_id VARCHAR,
    level VARCHAR,
    routine_template_daily_id INT NOT NULL,
    start_time INT NOT NULL,
    end_time INT NOT NULL,
    total_feed DOUBLE PRECISION,
    feed_rate DOUBLE PRECISION,
    esf INT,
    feed_interval INT,
    feed_ratio INT,
    date DATE NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_drs_routine_template_daily
        FOREIGN KEY (routine_template_daily_id)
        REFERENCES live_feed.routine_template_daily(id)
);

CREATE INDEX idx_drs_routine_template_daily_id
    ON live_feed.daily_routine_slots (routine_template_daily_id);

CREATE INDEX idx_drs_date
    ON live_feed.daily_routine_slots (date);


CREATE TABLE live_feed.daily_routine_feeder_slots (
    id SERIAL PRIMARY KEY,
    tenant_id VARCHAR NOT NULL,
    farm_id VARCHAR NOT NULL,
    pond_id VARCHAR NOT NULL,
    pond_name VARCHAR,
    zone_id VARCHAR,
    feeder_location_id VARCHAR NOT NULL,
    routine_slot_id INT NOT NULL,
    total_feed DOUBLE PRECISION,
    esf INT,
    feed_interval INT,
    start_time INT,
    end_time INT,
    feed_type_id INT,
    date DATE NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_drfs_routine_slot
        FOREIGN KEY (routine_slot_id)
        REFERENCES live_feed.daily_routine_slots(id),
    CONSTRAINT uq_drfs_feeder_date_slot
        UNIQUE (feeder_location_id, date, routine_slot_id)
);

CREATE INDEX idx_drfs_routine_slot_id
    ON live_feed.daily_routine_feeder_slots (routine_slot_id);

CREATE INDEX idx_drfs_date
    ON live_feed.daily_routine_feeder_slots (date);

CREATE INDEX idx_drfs_feeder_location_id
    ON live_feed.daily_routine_feeder_slots (feeder_location_id);


CREATE TABLE live_feed.feeder_running_mode (
    id SERIAL PRIMARY KEY,
    tenant_id VARCHAR NOT NULL,
    farm_id VARCHAR NOT NULL,
    pond_id VARCHAR,
    zone_id VARCHAR,
    feeder_location_id VARCHAR NOT NULL,
    routine_template_daily_id INT NOT NULL,
    mode_id INT NOT NULL,
    mode VARCHAR NOT NULL,
    date DATE NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_frm_routine_template_daily
        FOREIGN KEY (routine_template_daily_id)
        REFERENCES live_feed.routine_template_daily(id),
    CONSTRAINT fk_frm_mode
        FOREIGN KEY (mode_id)
        REFERENCES live_feed.feeder_modes(id),
    CONSTRAINT uq_frm_feeder_location_date
        UNIQUE (feeder_location_id, date)
);

CREATE INDEX idx_frm_feeder_location_id
    ON live_feed.feeder_running_mode (feeder_location_id);

CREATE INDEX idx_frm_date
    ON live_feed.feeder_running_mode (date);


ALTER TABLE live_feed.daily_routine_slots
ADD COLUMN is_active BOOLEAN DEFAULT TRUE;

ALTER TABLE live_feed.routine_template_daily 
ADD COLUMN is_active BOOLEAN DEFAULT TRUE;


CREATE INDEX idx_frm_farm_id_date ON live_feed.feeder_running_mode USING btree (farm_id, date);

ALTER TABLE live_feed.routine_template_daily
ALTER COLUMN routine_template_id DROP NOT NULL;

ALTER TABLE live_feed.routine_template_daily
ALTER COLUMN feed_template_id DROP NOT NULL;

ALTER TABLE live_feed.routine_template_daily
ADD COLUMN feed_start_time INT DEFAULT 0,
ADD COLUMN feed_end_time   INT DEFAULT 0;

ALTER TABLE live_feed.daily_routine_feeder_slots
ADD COLUMN feed_rate DOUBLE precision;

alter table live_feed.routine_template_daily
add column episode_time int default 0, add column break_time int default 0;

alter table live_feed.feed_templates
add column reset_time int default 0;

ALTER TABLE live_feed.hydrophone_controlls
DROP COLUMN IF EXISTS min_cycle_interval,
DROP COLUMN IF EXISTS min_spin_time,
DROP COLUMN IF EXISTS max_spin_time;

ALTER TABLE live_feed.hydrophone_controlls
ADD COLUMN trend_decision_cycles int NOT NULL DEFAULT 0;

ALTER TABLE live_feed.daily_hydrophone_controlls
DROP COLUMN IF EXISTS min_cycle_interval,
DROP COLUMN IF EXISTS min_spin_time,
DROP COLUMN IF EXISTS max_spin_time;

ALTER TABLE live_feed.daily_hydrophone_controlls
ADD COLUMN trend_decision_cycles int NOT NULL DEFAULT 0;

ALTER TABLE live_feed.daily_routine_feeder_slots
ADD COLUMN feed_start_time INT DEFAULT 0,
ADD COLUMN feed_end_time INT DEFAULT 0,
ADD COLUMN episode_time INT DEFAULT 0,
ADD COLUMN break_time INT DEFAULT 0;

ALTER TABLE live_feed.routine_template ADD COLUMN user_id TEXT;
ALTER TABLE live_feed.routine_template ADD COLUMN user_name TEXT;

CREATE TABLE IF NOT EXISTS live_feed.routine_logs (
	id SERIAL PRIMARY KEY,
	mode VARCHAR NOT NULL,
	level VARCHAR NOT NULL,
	pond_id VARCHAR NOT NULL,
	zone_id VARCHAR,
	user_id VARCHAR NOT NULL,
	user_name VARCHAR NOT NULL,
	date DATE NOT NULL,
	action VARCHAR NOT NULL,
	data jsonb NOT NULL,
	created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE live_feed.feed_type
    ALTER COLUMN calibration TYPE float8;

ALTER TABLE live_feed.feed_templates
DROP CONSTRAINT feed_templates_feed_type_id_fkey;

ALTER TABLE live_feed.feed_templates
ADD CONSTRAINT feed_templates_feed_type_id_fkey
FOREIGN KEY (feed_type_id)
REFERENCES live_feed.feed_type(id)
ON DELETE SET NULL;


ALTER TABLE live_feed.feed_template_slots
    DROP CONSTRAINT feed_template_slots_feed_template_id_fkey;

ALTER TABLE live_feed.feed_template_slots
    ADD CONSTRAINT feed_template_slots_feed_template_id_fkey
    FOREIGN KEY (feed_template_id) REFERENCES live_feed.feed_templates(id) ON DELETE CASCADE;

ALTER TABLE live_feed.hydrophone_controlls
    DROP CONSTRAINT hydrophone_controlls_feed_template_id_fkey;

ALTER TABLE live_feed.hydrophone_controlls
    ADD CONSTRAINT hydrophone_controlls_feed_template_id_fkey
    FOREIGN KEY (feed_template_id) REFERENCES live_feed.feed_templates(id) ON DELETE CASCADE;


ALTER TABLE live_feed.routine_template_daily
ADD COLUMN is_soft_deleted BOOLEAN NOT NULL DEFAULT FALSE;

-- Drop existing foreign key
ALTER TABLE live_feed.routine_template_daily
DROP CONSTRAINT fk_rtd_routine_template;

-- Ensure the column allows NULLs
ALTER TABLE live_feed.routine_template_daily
ALTER COLUMN routine_template_id DROP NOT NULL;

-- Recreate foreign key with ON DELETE SET NULL
ALTER TABLE live_feed.routine_template_daily
ADD CONSTRAINT fk_rtd_routine_template
FOREIGN KEY (routine_template_id)
REFERENCES live_feed.routine_template(id)
ON DELETE SET NULL;

ALTER TABLE live_feed.feed_templates
ADD COLUMN is_fixed BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE live_feed.hydrophone_controlls 
ADD COLUMN feed_rate_down_percentage NUMERIC(5,2) NOT NULL DEFAULT 0,
ADD COLUMN feed_rate_up_percentage NUMERIC(5,2) NOT NULL DEFAULT 0;

ALTER TABLE live_feed.daily_hydrophone_controlls
ADD COLUMN feed_rate_down_percentage NUMERIC(5,2) NOT NULL DEFAULT 0,
ADD COLUMN feed_rate_up_percentage NUMERIC(5,2) NOT NULL DEFAULT 0;

CREATE TABLE live_feed.routine_hydrophone_controlls (
    id SERIAL PRIMARY KEY,
    routine_template_id INT4 NOT NULL,
    increase_percentage INT4 NOT NULL,
    episode_duration INT4 NOT NULL,
    break_duration INT4 NOT NULL,
    initial_cycle_spin_duration INT4 NOT NULL,
    initial_cycle_interval_duration INT4 NOT NULL,
    cycle_threshold INT4 NOT NULL,
    calling_threshold INT4 NOT NULL,
    calling_spin_duration INT4 NOT NULL,
    calling_interval INT4 NOT NULL,
    control_algorithm JSONB NOT NULL,
    trend_decision_cycles INT4 NOT NULL DEFAULT 5,
    feed_rate_down_percentage NUMERIC(5,2) NOT NULL DEFAULT 0,
    feed_rate_up_percentage NUMERIC(5,2) NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NULL,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NULL,
    CONSTRAINT routine_hydrophone_controlls_pkey PRIMARY KEY (id)
);

ALTER TABLE live_feed.routine_hydrophone_controlls
ADD CONSTRAINT routine_hydrophone_controlls_routine_template_id_fkey
FOREIGN KEY (routine_template_id) REFERENCES live_feed.routine_template(id);

ALTER TABLE live_feed.hydrophone_controlls
ADD COLUMN control_mode VARCHAR DEFAULT 'custom';

ALTER TABLE live_feed.routine_hydrophone_controlls 
ADD COLUMN control_mode VARCHAR DEFAULT 'custom';

ALTER TABLE live_feed.daily_hydrophone_controlls
ADD COLUMN control_mode VARCHAR DEFAULT 'custom';

ALTER TABLE live_feed.hydrophone_controlls
ADD COLUMN calling_feed_rate_offset INT NOT NULL DEFAULT 0;

ALTER TABLE live_feed.routine_hydrophone_controlls
ADD COLUMN calling_feed_rate_offset INT NOT NULL DEFAULT 0;

ALTER TABLE live_feed.daily_hydrophone_controlls
ADD COLUMN calling_feed_rate_offset INT NOT NULL DEFAULT 0;

ALTER TABLE live_feed.daily_routine_feeder_slots
ADD COLUMN is_active BOOLEAN DEFAULT TRUE;


CREATE TABLE live_feed.zone_feeding_status (
    id SERIAL PRIMARY KEY,
    zone_id VARCHAR NOT NULL,
    date DATE NOT NULL,
    is_pause BOOLEAN NOT NULL DEFAULT FALSE,
    is_static_feedrate BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_zfs_zone_date
        UNIQUE (zone_id, date)
);
