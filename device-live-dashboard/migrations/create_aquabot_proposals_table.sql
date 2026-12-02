-- Migration to create aquabot_proposals table
-- Stores lead/proposal submissions captured by the Aquabot feed-route proposal tool

CREATE TABLE IF NOT EXISTS dc.aquabot_proposals (
    id SERIAL PRIMARY KEY,
    name VARCHAR(255),
    farm_name VARCHAR(255),
    country_code VARCHAR(10),
    national_number VARCHAR(50),
    language VARCHAR(10),
    area_ha DECIMAL(10, 3),
    total_trip_m DECIMAL(10, 2),
    proposal_pdf_url TEXT,
    file_url TEXT,
    whatsapp_message_id VARCHAR(255),
    whatsapp_sent BOOLEAN DEFAULT false,
    created_at TIMESTAMP DEFAULT NOW()
);

