CREATE SCHEMA IF NOT EXISTS auth_platform;


CREATE TABLE IF NOT EXISTS auth_platform.organizations (
    id SERIAL PRIMARY KEY,
    org_name VARCHAR(255) NOT NULL,
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS auth_platform.api_clients (
    id SERIAL PRIMARY KEY,
    org_id INT NOT NULL REFERENCES auth_platform.organizations(id) ON DELETE CASCADE,
    app_name VARCHAR NOT NULL DEFAULT 'Hydrophone',
    client_id VARCHAR UNIQUE NOT NULL,
    client_secret_hash TEXT NOT NULL,  -- For authentication/verification (bcrypt hash)
    client_secret_plain TEXT NOT NULL, -- Encrypted client secret for retrieval (AES encrypted)
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);


CREATE TABLE IF NOT EXISTS auth_platform.api_access_logs (
    id BIGSERIAL PRIMARY KEY,
    org_id INT,
    client_id VARCHAR(100),
    method VARCHAR(10),
    endpoint TEXT,
    response_status INT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE auth_platform.api_clients
    ADD COLUMN farm_ids TEXT[];

UPDATE auth_platform.api_clients
SET farm_ids = CASE WHEN farm_id IS NOT NULL THEN ARRAY[farm_id] ELSE NULL END;

ALTER TABLE auth_platform.api_clients
    DROP COLUMN farm_id;

