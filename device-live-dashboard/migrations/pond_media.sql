-- Create pond_media table in bo schema
CREATE TABLE IF NOT EXISTS bo.pond_media (
    id SERIAL PRIMARY KEY,
    media_url TEXT NOT NULL,
    epoch BIGINT NOT NULL,
    epoch_date TIMESTAMP NOT NULL,
    pond_id VARCHAR(255) NOT NULL,
    pond_name VARCHAR(255) NOT NULL,
    farm_id VARCHAR(255) NOT NULL,
    message TEXT DEFAULT '',
    media_type VARCHAR(50) NOT NULL,
    sent_by VARCHAR(255) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Create indexes for better query performance
CREATE INDEX IF NOT EXISTS idx_pond_media_pond_id ON bo.pond_media(pond_id);
CREATE INDEX IF NOT EXISTS idx_pond_media_farm_id ON bo.pond_media(farm_id);
CREATE INDEX IF NOT EXISTS idx_pond_media_epoch_date ON bo.pond_media(epoch_date);
CREATE INDEX IF NOT EXISTS idx_pond_media_media_type ON bo.pond_media(media_type);

-- Create composite index for common query patterns
CREATE INDEX IF NOT EXISTS idx_pond_media_farm_epoch ON bo.pond_media(farm_id, epoch_date DESC);
CREATE INDEX IF NOT EXISTS idx_pond_media_pond_epoch ON bo.pond_media(pond_id, epoch_date DESC);

-- Add comment to table
COMMENT ON TABLE bo.pond_media IS 'Stores media (images/videos) related to ponds with metadata';
COMMENT ON COLUMN bo.pond_media.media_url IS 'URL or path to the media file';
COMMENT ON COLUMN bo.pond_media.epoch IS 'Unix timestamp in seconds';
COMMENT ON COLUMN bo.pond_media.epoch_date IS 'Timestamp converted from epoch';
COMMENT ON COLUMN bo.pond_media.media_type IS 'Type of media (e.g., image, video)';
COMMENT ON COLUMN bo.pond_media.sent_by IS 'User or system that uploaded the media';

-- Message metadata from the WhatsApp (Periskope) pond media payload
ALTER TABLE bo.pond_media ADD COLUMN IF NOT EXISTS class VARCHAR(255) DEFAULT '';
ALTER TABLE bo.pond_media ADD COLUMN IF NOT EXISTS data JSONB;
ALTER TABLE bo.pond_media ADD COLUMN IF NOT EXISTS message_id VARCHAR(255);
ALTER TABLE bo.pond_media ADD COLUMN IF NOT EXISTS chat_id VARCHAR(255) DEFAULT '';
ALTER TABLE bo.pond_media ADD COLUMN IF NOT EXISTS sender_phone VARCHAR(255) DEFAULT '';
ALTER TABLE bo.pond_media ADD COLUMN IF NOT EXISTS message_timestamp TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_pond_media_message_id ON bo.pond_media(message_id);

COMMENT ON COLUMN bo.pond_media.message_id IS 'Source chat message id (e.g. false_<group>@g.us_<msgId>)';
COMMENT ON COLUMN bo.pond_media.chat_id IS 'Source chat (group) id the message was sent in';
COMMENT ON COLUMN bo.pond_media.sender_phone IS 'Phone/chat id of the message sender';
COMMENT ON COLUMN bo.pond_media.message_timestamp IS 'Message timestamp as sent in the payload';
