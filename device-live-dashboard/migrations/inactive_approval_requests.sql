CREATE TABLE IF NOT EXISTS bo.inactive_approval_requests (
    id SERIAL PRIMARY KEY,
    message_id VARCHAR(255) NOT NULL,
    location_ids JSONB NOT NULL,
    device_ids JSONB NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    approved_at TIMESTAMPTZ,
    processed_at TIMESTAMPTZ
);

CREATE INDEX idx_inactive_approval_requests_status ON bo.inactive_approval_requests (status);
CREATE INDEX idx_inactive_approval_requests_message_id ON bo.inactive_approval_requests (message_id);
