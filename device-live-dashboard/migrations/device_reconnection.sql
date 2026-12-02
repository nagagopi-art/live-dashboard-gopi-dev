-- Create device_reconnection_summaries table in iot schema
CREATE TABLE IF NOT EXISTS iot.device_reconnection_summaries (
    id SERIAL PRIMARY KEY,
    device_id VARCHAR(255) NOT NULL,
    reported_at TIMESTAMPTZ NOT NULL,
    date DATE NOT NULL,
    total_reconnections INT NOT NULL DEFAULT 0,
    total_wait_states INT NOT NULL DEFAULT 0,
    longest_downtime_seconds INT NOT NULL DEFAULT 0,
    average_downtime_seconds INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- Create device_reconnection_events table in iot schema
CREATE TABLE IF NOT EXISTS iot.device_reconnection_events (
    id SERIAL PRIMARY KEY,
    summary_id INT NOT NULL REFERENCES iot.device_reconnection_summaries(id) ON DELETE CASCADE,
    event_index INT NOT NULL,
    disconnected_at TIMESTAMPTZ NOT NULL,
    connected_at TIMESTAMPTZ,
    duration_seconds INT,
    wait_state BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_device_reconnection_summaries_device_id ON iot.device_reconnection_summaries(device_id);
CREATE INDEX IF NOT EXISTS idx_device_reconnection_summaries_date ON iot.device_reconnection_summaries(date);
CREATE INDEX IF NOT EXISTS idx_device_reconnection_summaries_reported_at ON iot.device_reconnection_summaries(reported_at);
CREATE INDEX IF NOT EXISTS idx_device_reconnection_events_summary_id ON iot.device_reconnection_events(summary_id);

-- Comments
COMMENT ON TABLE iot.device_reconnection_summaries IS 'Daily reconnection summary per device';
COMMENT ON TABLE iot.device_reconnection_events IS 'Individual reconnection events linked to a daily summary';
