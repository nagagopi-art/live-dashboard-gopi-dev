-- Create waterexchange_sessions table in iot schema
CREATE TABLE IF NOT EXISTS iot.waterexchange_sessions (
    id SERIAL PRIMARY KEY,
    gate_id VARCHAR(255) NOT NULL,
    gate_type VARCHAR(50) NOT NULL,
    area_id VARCHAR(255) NOT NULL,
    area_name VARCHAR(255) NOT NULL,
    area_type VARCHAR(50) NOT NULL,
    farm_id VARCHAR(255),
    open_water_level FLOAT,
    closed_water_level FLOAT,
    open_epoch BIGINT,
    close_epoch BIGINT,
    open_epoch_date TIMESTAMPTZ,
    close_epoch_date TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- Add indexes for better performance
CREATE INDEX IF NOT EXISTS idx_waterexchange_sessions_gate_id ON iot.waterexchange_sessions(gate_id);
CREATE INDEX IF NOT EXISTS idx_waterexchange_sessions_area_id ON iot.waterexchange_sessions(area_id);
CREATE INDEX IF NOT EXISTS idx_waterexchange_sessions_open_epoch ON iot.waterexchange_sessions(open_epoch);
CREATE INDEX IF NOT EXISTS idx_waterexchange_sessions_close_epoch ON iot.waterexchange_sessions(close_epoch);
CREATE INDEX IF NOT EXISTS idx_waterexchange_sessions_open_epoch_date ON iot.waterexchange_sessions(open_epoch_date);
CREATE INDEX IF NOT EXISTS idx_waterexchange_sessions_close_epoch_date ON iot.waterexchange_sessions(close_epoch_date);

-- Add comment to table
COMMENT ON TABLE iot.waterexchange_sessions IS 'Stores water exchange sessions with gate details, water level, and epoch timestamps';
