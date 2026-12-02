-- Create schema safely
CREATE SCHEMA IF NOT EXISTS support;

-- Table
CREATE TABLE IF NOT EXISTS support.support_tickets (
    id SERIAL PRIMARY KEY,
    message_id VARCHAR NOT NULL,

    farm_id VARCHAR,
    farm_name VARCHAR,
    pond_id VARCHAR,
    pond_name VARCHAR,
    chat_id VARCHAR,
    chat_name VARCHAR,

    device_id VARCHAR,
    device_name VARCHAR,

    message TEXT,

    status VARCHAR NOT NULL DEFAULT 'OPEN',
    priority VARCHAR NOT NULL DEFAULT 'NORMAL',
    device_type VARCHAR,

    raised_by VARCHAR NOT NULL,
    raised_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    resolved_by VARCHAR,
    resolved_at TIMESTAMPTZ
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_support_tickets_farm_id 
ON support.support_tickets(farm_id);

CREATE INDEX IF NOT EXISTS idx_support_tickets_status 
ON support.support_tickets(status);

CREATE INDEX IF NOT EXISTS idx_support_tickets_raised_by 
ON support.support_tickets(raised_by);


CREATE TABLE IF NOT EXISTS support.support_ticket_assignees (
    id SERIAL PRIMARY KEY,

    ticket_id INTEGER NOT NULL,
    user_id VARCHAR NOT NULL,
    user_name VARCHAR NOT NULL,
    department VARCHAR,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    releaved_at TIMESTAMPTZ,

    CONSTRAINT fk_support_ticket
        FOREIGN KEY (ticket_id)
        REFERENCES support.support_tickets(id)
        ON DELETE CASCADE
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_ticket_assignees_ticket_id
ON support.support_ticket_assignees(ticket_id);

CREATE INDEX IF NOT EXISTS idx_ticket_assignees_user_id
ON support.support_ticket_assignees(user_id);


CREATE TABLE IF NOT EXISTS support.support_ticket_messages (
    id SERIAL PRIMARY KEY,

    ticket_id INTEGER NOT NULL,

    sender_number VARCHAR NOT NULL,
    sender_name VARCHAR NOT NULL,

    -- External platform message id
    message_id VARCHAR NOT NULL,

    -- External parent message id (WhatsApp reply reference)
    parent_message_id VARCHAR,

    -- Internal self reference for DB threading
    parent_ticket_message_id INTEGER,

    is_personal BOOLEAN DEFAULT FALSE,
    chat_id VARCHAR,
    chat_name VARCHAR,
    
    message TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_ticket_message_ticket
        FOREIGN KEY (ticket_id)
        REFERENCES support.support_tickets(id)
        ON DELETE CASCADE,

    CONSTRAINT fk_ticket_message_parent_internal
        FOREIGN KEY (parent_ticket_message_id)
        REFERENCES support.support_ticket_messages(id)
        ON DELETE CASCADE
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_ticket_messages_ticket_id
ON support.support_ticket_messages(ticket_id);

CREATE INDEX IF NOT EXISTS idx_ticket_messages_parent_external
ON support.support_ticket_messages(parent_message_id);

CREATE INDEX IF NOT EXISTS idx_ticket_messages_sender_number
ON support.support_ticket_messages(sender_number);

CREATE INDEX IF NOT EXISTS idx_ticket_messages_ticket_created
ON support.support_ticket_messages(ticket_id, created_at);



CREATE TABLE IF NOT EXISTS support.support_ticket_attachments (
    id SERIAL PRIMARY KEY,

    ticket_id INTEGER,
    message_id INTEGER,

    file_url TEXT NOT NULL,
    file_name VARCHAR,
    file_type VARCHAR,

    uploaded_by VARCHAR NOT NULL,
    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_attachment_ticket
        FOREIGN KEY (ticket_id)
        REFERENCES support.support_tickets(id)
        ON DELETE CASCADE,

    CONSTRAINT fk_attachment_message
        FOREIGN KEY (message_id)
        REFERENCES support.support_ticket_messages(id)
        ON DELETE CASCADE,

    -- Ensure either ticket OR message is attached (not both, not none)
    CONSTRAINT chk_attachment_target
    CHECK (
        (ticket_id IS NOT NULL AND message_id IS NULL)
        OR
        (ticket_id IS NULL AND message_id IS NOT NULL)
    )
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_ticket_attachments_ticket_id
ON support.support_ticket_attachments(ticket_id);

CREATE INDEX IF NOT EXISTS idx_ticket_attachments_message_id
ON support.support_ticket_attachments(message_id);

CREATE TABLE IF NOT EXISTS support.support_status_history (
    id SERIAL PRIMARY KEY,

    ticket_id INTEGER NOT NULL,

    old_status VARCHAR,
    new_status VARCHAR,
    source VARCHAR,

    changed_by VARCHAR NOT NULL,
    changed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_status_history_ticket
        FOREIGN KEY (ticket_id)
        REFERENCES support.support_tickets(id)
        ON DELETE CASCADE
);

-- Index
CREATE INDEX IF NOT EXISTS idx_status_history_ticket_id
ON support.support_status_history(ticket_id);

CREATE TABLE IF NOT EXISTS support.users (
    id SERIAL PRIMARY KEY,

    user_nextvue_id VARCHAR NOT NULL UNIQUE,
    user_name VARCHAR,
    mobile_number VARCHAR UNIQUE,
    country_code VARCHAR,
    chat_id VARCHAR,
    role VARCHAR,

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_support_users_mobile
ON support.users(mobile_number);

CREATE TABLE IF NOT EXISTS support.farms (
    farm_id VARCHAR PRIMARY KEY,
    farm_name VARCHAR,
    timezone VARCHAR,
    timezone_offset INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS support.groups (
    id SERIAL PRIMARY KEY,

    group_name VARCHAR,
    group_chat_id VARCHAR UNIQUE,
    farm_id VARCHAR,

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMPTZ,

    CONSTRAINT fk_groups_farm
        FOREIGN KEY (farm_id)
        REFERENCES support.farms(farm_id)
        ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS support.product_types (
    id SERIAL PRIMARY KEY,
    product_type VARCHAR NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE support.product_types ADD COLUMN IF NOT EXISTS product_keys TEXT[];

-- updateProductType has always written updated_at, but the column was never created,
-- so PUT /updateProductType/:id failed with a 42703. Matches support.category_type.
ALTER TABLE support.product_types ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Which Jira board a product type's tickets are created on. Software products go to
-- NXVSW, everything else to NXVFW; 'NONE' creates the support ticket but no Jira issue
-- (FieldRequest, ManualReset, LooseConnection need no work tracked on a board).
-- The NXVFW default implements "all remaining product types" for future rows too.
ALTER TABLE support.product_types ADD COLUMN IF NOT EXISTS jira_board VARCHAR NOT NULL DEFAULT 'NXVFW';

UPDATE support.product_types SET jira_board = 'NXVSW'
 WHERE product_type IN ('AquabotSW', 'NuronSW', 'FeederSW', 'WaterMonSW', 'PumpMonSW',
                        'FeedMonHW', 'ProcessingPlantSW', 'Planner', 'FeedMonSW', 'NextVue');

UPDATE support.product_types SET jira_board = 'NONE'
 WHERE product_type IN ('ManualReset', 'LooseConnection', 'FieldRequest');

-- Columns added after initial schema
ALTER TABLE support.support_tickets ADD COLUMN IF NOT EXISTS category VARCHAR;
ALTER TABLE support.support_tickets ADD COLUMN IF NOT EXISTS tags TEXT[];
ALTER TABLE support.support_tickets ADD COLUMN IF NOT EXISTS jira_issue_key VARCHAR;
ALTER TABLE support.support_tickets ADD COLUMN IF NOT EXISTS comments TEXT;

CREATE TABLE IF NOT EXISTS support.category_type (
    id SERIAL PRIMARY KEY,
    name VARCHAR NOT NULL,
    category_keys TEXT[],
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS support.support_change_history (
    id SERIAL PRIMARY KEY,
    ticket_id INTEGER NOT NULL,
    field_name VARCHAR NOT NULL,
    old_value TEXT,
    new_value TEXT,
    source VARCHAR,
    changed_by VARCHAR,
    changed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_change_history_ticket
        FOREIGN KEY (ticket_id) REFERENCES support.support_tickets(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_change_history_ticket_id ON support.support_change_history(ticket_id);

CREATE TABLE IF NOT EXISTS support.product_owners (
    id SERIAL PRIMARY KEY,

    product_type_id INT NOT NULL,
    user_id INT NOT NULL,
    is_primary BOOLEAN DEFAULT FALSE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_product_type
        FOREIGN KEY (product_type_id)
        REFERENCES support.product_types(id)
        ON DELETE CASCADE,

    CONSTRAINT fk_product_owner_user
        FOREIGN KEY (user_id)
        REFERENCES support.users(id)
        ON DELETE CASCADE,

    CONSTRAINT unique_product_owner
        UNIQUE (product_type_id, user_id)
);

ALTER TABLE support.support_tickets ADD COLUMN IF NOT EXISTS estimation_date DATE;

CREATE TABLE IF NOT EXISTS support.estimation_requests (
    id SERIAL PRIMARY KEY,
    ticket_id INTEGER NOT NULL,
    message_id VARCHAR NOT NULL,
    chat_id VARCHAR NOT NULL,
    status VARCHAR NOT NULL DEFAULT 'pending',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    responded_at TIMESTAMPTZ,
    CONSTRAINT fk_estimation_req_ticket
        FOREIGN KEY (ticket_id) REFERENCES support.support_tickets(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_estimation_requests_message_id ON support.estimation_requests(message_id);

CREATE TABLE IF NOT EXISTS support.tags (
    id SERIAL PRIMARY KEY,
    name VARCHAR NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Normalize historical support_tickets.device_type spellings onto the canonical
-- support.product_types names, so the dashboard filter shows one entry per product
-- type instead of "Manual Reset (27)" beside "ManualReset (1)". Current validation
-- already rejects/normalizes these on write; this only cleans up old rows.
UPDATE support.support_tickets SET device_type = 'ManualReset'     WHERE device_type = 'Manual Reset';
UPDATE support.support_tickets SET device_type = 'LooseConnection' WHERE device_type = 'Loose Connection';
UPDATE support.support_tickets SET device_type = 'FieldRequest'    WHERE device_type = 'Field Request';
UPDATE support.support_tickets SET device_type = 'FeedMonSW'       WHERE device_type = 'FeedmonSW';
