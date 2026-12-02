-- Table to store water pump session readings based on amp values
-- Session starts when type = 1 and amps > 250
-- Session ends when amps < 1

CREATE TABLE IF NOT EXISTS iot.water_pump_amp_sessions (
    id SERIAL PRIMARY KEY,
    tenant_id VARCHAR(50) NOT NULL,
    farm_id VARCHAR(50) NOT NULL,
    pumping_station_id VARCHAR(50),
    device_id VARCHAR(50) NOT NULL,
    location_id VARCHAR(50) NOT NULL,
    location_name VARCHAR(255),
    
    -- Session timing
    session_start_epoch BIGINT NOT NULL,
    session_end_epoch BIGINT,
    session_start_date TIMESTAMPTZ NOT NULL,
    session_end_date TIMESTAMPTZ,
    duration_seconds INTEGER,
    
    -- Amp statistics
    max_amps NUMERIC(10, 2),
    min_amps NUMERIC(10, 2),
    avg_amps NUMERIC(10, 2),
    start_amps NUMERIC(10, 2),
    end_amps NUMERIC(10, 2),
    
    -- Voltage statistics
    max_voltage NUMERIC(10, 2),
    min_voltage NUMERIC(10, 2),
    avg_voltage NUMERIC(10, 2),
    
    -- Water consumption
    total_water_consumed NUMERIC(15, 2),
    water_consumption_per_hour NUMERIC(15, 2),
    
    -- Engine statistics
    max_rpm INTEGER,
    avg_rpm NUMERIC(10, 2),
    max_engine_temp NUMERIC(10, 2),
    avg_engine_temp NUMERIC(10, 2),
    max_oil_pressure NUMERIC(10, 2),
    avg_oil_pressure NUMERIC(10, 2),
    
    -- Run hours
    start_run_hrs NUMERIC(15, 2),
    end_run_hrs NUMERIC(15, 2),
    total_run_hrs NUMERIC(15, 2),
    
    -- Metadata
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    
    -- Constraints
    CONSTRAINT unique_device_session UNIQUE (device_id, session_start_epoch)
);

-- Indexes for better query performance
CREATE INDEX IF NOT EXISTS idx_water_pump_amp_sessions_device_date 
    ON iot.water_pump_amp_sessions(device_id, session_start_date DESC);

CREATE INDEX IF NOT EXISTS idx_water_pump_amp_sessions_location 
    ON iot.water_pump_amp_sessions(location_id, session_start_date DESC);

CREATE INDEX IF NOT EXISTS idx_water_pump_amp_sessions_tenant 
    ON iot.water_pump_amp_sessions(tenant_id, session_start_date DESC);

CREATE INDEX IF NOT EXISTS idx_water_pump_amp_sessions_farm 
    ON iot.water_pump_amp_sessions(farm_id, session_start_date DESC);

-- Convert to hypertable for time-series optimization (if using TimescaleDB)
-- SELECT create_hypertable('iot.water_pump_amp_sessions', 'session_start_date', if_not_exists => TRUE);
