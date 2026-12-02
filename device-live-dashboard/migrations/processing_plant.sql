CREATE SCHEMA processing_plant;

CREATE TABLE processing_plant.harvest_planning (
  id SERIAL PRIMARY KEY,
  farm_id VARCHAR,
  pond_id VARCHAR,
  pond_name VARCHAR,
  crop_id VARCHAR,
  crop_name VARCHAR,
  user_id VARCHAR,
  lot_id VARCHAR UNIQUE,
  harvest_date DATE,
  harvest_time TIME,
  current_doc INTEGER,
  current_biomass DOUBLE PRECISION,
  current_abw DOUBLE PRECISION,
  projected_doc INTEGER,
  projected_biomass DOUBLE PRECISION,
  projected_abw DOUBLE PRECISION,
  gate_lift_epoch INTEGER,
  gate_lift_epoch_date TIMESTAMPTZ,
  reason TEXT,
  status VARCHAR,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ
);


CREATE TABLE processing_plant.grades (
  id SERIAL PRIMARY KEY,
  grade VARCHAR,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE processing_plant.harvest_planning_count_distribution (
  id SERIAL PRIMARY KEY,
  harvest_planning_id INTEGER,
  grade_id INTEGER,
  percentage DOUBLE PRECISION,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE processing_plant.harvest_planning_count_distribution ADD FOREIGN KEY (harvest_planning_id) REFERENCES processing_plant.harvest_planning (id);
ALTER TABLE processing_plant.harvest_planning_count_distribution ADD FOREIGN KEY (grade_id) REFERENCES processing_plant.grades (id);


CREATE TABLE processing_plant.planning_status_logs (
  id SERIAL PRIMARY KEY,
  harvest_planning_id INTEGER,
  user_id VARCHAR,
  status VARCHAR,
  updated_status VARCHAR,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE processing_plant.planning_status_logs ADD FOREIGN KEY (harvest_planning_id) REFERENCES processing_plant.harvest_planning (id);



CREATE TABLE processing_plant.trucks (
  id SERIAL PRIMARY KEY,
  truck_number VARCHAR UNIQUE,
  current_trip_id INTEGER,
  current_plan_id INTEGER,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE processing_plant.tubs (
  id SERIAL PRIMARY KEY,
  tub_number VARCHAR UNIQUE,
  rf_id VARCHAR UNIQUE,
  current_trip_id INTEGER,
  current_plan_id INTEGER,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE processing_plant.trips (
  id SERIAL PRIMARY KEY,
  truck_id INTEGER,
  status VARCHAR,
  trip_start_time TIMESTAMPTZ,
  trip_end_time TIMESTAMPTZ,
  trip_duration INTEGER,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE processing_plant.trips ADD FOREIGN KEY (truck_id) REFERENCES processing_plant.trucks (id);


CREATE TABLE processing_plant.packing_styles (
  id SERIAL PRIMARY KEY,
  packing_style VARCHAR UNIQUE,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE processing_plant.lot_tubs (
  id SERIAL PRIMARY KEY,
  lot_id VARCHAR,
  trip_id INTEGER,
  tub_id INTEGER,
  tub_number VARCHAR,
  qc1_status BOOLEAN DEFAULT false,
  qc2_status BOOLEAN DEFAULT false,
  packing_style_id INTEGER,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE processing_plant.lot_tubs ADD FOREIGN KEY (lot_id) REFERENCES processing_plant.harvest_planning (lot_id);
ALTER TABLE processing_plant.lot_tubs ADD FOREIGN KEY (trip_id) REFERENCES processing_plant.trips (id);
ALTER TABLE processing_plant.lot_tubs ADD FOREIGN KEY (tub_id) REFERENCES processing_plant.tubs (id);
ALTER TABLE processing_plant.lot_tubs ADD FOREIGN KEY (packing_style_id) REFERENCES processing_plant.packing_styles (id);



CREATE TABLE processing_plant.tub_temperature_readings (
  id SERIAL PRIMARY KEY,
  lot_tub_id INTEGER,
  tub_id INTEGER,
  location_id VARCHAR,
  device_id VARCHAR,
  temperature DOUBLE PRECISION,
  epoch INTEGER,
  epoch_date INTEGER,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE processing_plant.tub_temperature_readings ADD FOREIGN KEY (lot_tub_id) REFERENCES processing_plant.lot_tubs (id);
ALTER TABLE processing_plant.tub_temperature_readings ADD FOREIGN KEY (tub_id) REFERENCES processing_plant.tubs (id);


CREATE TABLE processing_plant.inward_temperature_readings (
    id SERIAL PRIMARY KEY,
    device_id VARCHAR NOT NULL,
    location_name VARCHAR,
    location_id VARCHAR,
    lot_tub_id INTEGER REFERENCES processing_plant.lot_tubs(id) ON DELETE CASCADE,
    plan_id INTEGER REFERENCES processing_plant.harvest_planning(id) ON DELETE CASCADE,
    tub_rfid VARCHAR,
    tub_number VARCHAR,
    epoch INT,
    epoch_date TIMESTAMPTZ,
    temp_top NUMERIC(5,2),
    temp_middle NUMERIC(5,2),
    temp_bottom NUMERIC(5,2),
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_inward_temp_lot_plan_location
        UNIQUE (lot_tub_id, plan_id, location_id)
);


CREATE TABLE processing_plant.area_temperature_readings (
    id SERIAL PRIMARY KEY,
    device_id VARCHAR NOT NULL,
    location_name VARCHAR,
    location_id VARCHAR,
    section_name VARCHAR,
    area_name VARCHAR,
    epoch INT,
    epoch_date TIMESTAMPTZ,
    temperature NUMERIC(5,2),
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE processing_plant.fixed_temperature_readings (
    id SERIAL PRIMARY KEY,
    device_id VARCHAR NOT NULL,
    location_name VARCHAR,
    location_id VARCHAR,
    section_id VARCHAR,
    section_type VARCHAR,
    epoch INT,
    epoch_date TIMESTAMPTZ,
    temp_tank NUMERIC(5,2),
    temp_ambiance NUMERIC(5,2),
    temp_th_limit NUMERIC(5,2),
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE processing_plant.areas (
    id serial4 NOT NULL,
    section_type VARCHAR,
    area_name VARCHAR,
    rfid varchar null,
    created_at timestamptz DEFAULT CURRENT_TIMESTAMP NULL
);

CREATE TABLE processing_plant.packing_sessions (
    id SERIAL PRIMARY KEY,
    harvest_planning_id INT NOT NULL,
    packing_type VARCHAR(20),
    kgs VARCHAR(20),
    grade_id INT,
    packing_area VARCHAR(50),
    quality VARCHAR(5),
    created_at TIMESTAMP DEFAULT now(),
    updated_at TIMESTAMP DEFAULT now(),
    status VARCHAR(50),
    moved_to int4 NULL
);

alter table processing_plant.tubs 
add column rfid VARCHAR unique

CREATE TABLE processing_plant.packing_readings (
    id SERIAL PRIMARY KEY,
    device_id VARCHAR NOT NULL,
    location_id VARCHAR NOT NULL,
    location_name VARCHAR,
    session_id INT references processing_plant.packing_sessions(id) ON DELETE CASCADE,
    client_id VARCHAR,
    packing_section_id VARCHAR,
    packing_style VARCHAR,
    net_weight NUMERIC(10,2),
    tolerance NUMERIC(10,2),
    epoch INT,
    epoch_date TIMESTAMPTZ,
    weight NUMERIC(10,2),
    fault INT,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE processing_plant.packing_sessions
    DROP COLUMN location_id,
    DROP COLUMN device_id,
    DROP COLUMN total_weight,
    DROP COLUMN box;

DROP TABLE IF EXISTS processing_plant.packing_session_weights;

ALTER TABLE processing_plant.tubs
ADD COLUMN epc VARCHAR,
ADD CONSTRAINT tubs_epc_key UNIQUE (epc);

ALTER TABLE processing_plant.trucks
ADD COLUMN device_id VARCHAR,
ADD CONSTRAINT trucks_device_id_key UNIQUE (device_id);

CREATE TABLE processing_plant.truck_pond_loads (
    id SERIAL PRIMARY KEY,
    device_id VARCHAR,
    truck_id INT NOT NULL,
    truck_number VARCHAR NOT NULL,
    pond_id VARCHAR,
    pond_name VARCHAR,
    plan_id INT,
    latitude NUMERIC(9,6),
    longitude NUMERIC(9,6),
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);


CREATE TABLE processing_plant.truck_pond_load_tubs (
    id SERIAL PRIMARY KEY,
    truck_pond_load_id INT NOT NULL,
    epc VARCHAR NOT NULL,
    tub_number VARCHAR NOT NULL,
    current_trip_id INT,
    current_plan_id INT,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_truck_pond_load
        FOREIGN KEY (truck_pond_load_id)
        REFERENCES processing_plant.truck_pond_loads(id)
        ON DELETE CASCADE,
    CONSTRAINT uq_truck_load_epc
        UNIQUE (truck_pond_load_id, epc)
);

ALTER TABLE processing_plant.truck_pond_load_tubs
ADD COLUMN tub_id INT;