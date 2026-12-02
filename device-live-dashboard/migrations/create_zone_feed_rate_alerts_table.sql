-- Migration to create zone_feed_rate_alerts table
-- This table tracks WhatsApp alerts sent for feed rate issues in zones

CREATE TABLE IF NOT EXISTS dc.zone_feed_rate_alerts (
    id SERIAL PRIMARY KEY,
    zone_id VARCHAR(255) NOT NULL,
    farm_id VARCHAR(255),
    pond_id VARCHAR(255),
    hydrophone_location_id VARCHAR(255),
    farm_name VARCHAR(255),
    pond_name VARCHAR(255),
    hydrophone_location_name VARCHAR(255),
    alert_type VARCHAR(100) NOT NULL,
    feed_rate DECIMAL(10, 2),
    min_feed_rate DECIMAL(10, 2),
    max_feed_rate DECIMAL(10, 2),
    whatsapp_message TEXT,
    is_resolved BOOLEAN DEFAULT false,
    created_at TIMESTAMP DEFAULT NOW(),
    resolved_at TIMESTAMP,
    CONSTRAINT idx_zone_feed_rate_alerts_zone_id_created_at UNIQUE (zone_id, created_at)
);

-- Create indexes for better query performance
CREATE INDEX IF NOT EXISTS idx_zone_feed_rate_alerts_zone_id ON dc.zone_feed_rate_alerts(zone_id);
CREATE INDEX IF NOT EXISTS idx_zone_feed_rate_alerts_is_resolved ON dc.zone_feed_rate_alerts(is_resolved);
CREATE INDEX IF NOT EXISTS idx_zone_feed_rate_alerts_zone_id_is_resolved ON dc.zone_feed_rate_alerts(zone_id, is_resolved);
CREATE INDEX IF NOT EXISTS idx_zone_feed_rate_alerts_created_at ON dc.zone_feed_rate_alerts(created_at DESC);

-- Add comment to table
COMMENT ON TABLE dc.zone_feed_rate_alerts IS 'Tracks WhatsApp alerts sent for feed rate validation issues in zones';
COMMENT ON COLUMN dc.zone_feed_rate_alerts.alert_type IS 'Type of alert (e.g., FEED_RATE_OUT_OF_RANGE, FEED_RATE_BACK_TO_NORMAL)';
COMMENT ON COLUMN dc.zone_feed_rate_alerts.is_resolved IS 'Whether the alert has been resolved (feed rate back to normal)';
