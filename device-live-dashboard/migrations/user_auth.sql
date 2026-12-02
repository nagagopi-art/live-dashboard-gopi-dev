-- Refresh tokens for dashboard / app users (JWT access tokens + long-lived refresh tokens).
-- One row per refresh token. A refresh token is reused until it expires (30 days) or is revoked.
-- Only a SHA-256 hash of each refresh token is stored, never the token itself.

CREATE SCHEMA IF NOT EXISTS user_auth;

CREATE TABLE IF NOT EXISTS user_auth.refresh_tokens (
    id BIGSERIAL PRIMARY KEY,
    token_hash CHAR(64) NOT NULL UNIQUE,          -- sha256(refresh token) in hex
    user_id VARCHAR(100) NOT NULL,
    display_device_id VARCHAR(100) NOT NULL,
    user_agent TEXT,
    ip_address VARCHAR(64),
    expires_at TIMESTAMPTZ NOT NULL,              -- fixed at creation, never extended
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_used_at TIMESTAMPTZ,                     -- last time it was used to get an access token
    revoked_at TIMESTAMPTZ,
    revoked_reason VARCHAR(50)                    -- user_not_found (device no longer assigned to a user)
);

CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user_id ON user_auth.refresh_tokens (user_id);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_expires_at ON user_auth.refresh_tokens (expires_at);
