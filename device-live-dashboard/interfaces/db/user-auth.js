import { logger } from '../logger.js';
import { pool } from './db_context.js';

export const createRefreshTokenToDB = async ({ tokenHash, userId, displayDeviceId, expiresAt, userAgent, ipAddress }) => {
    try {
        const sql = `
            INSERT INTO user_auth.refresh_tokens
                (token_hash, user_id, display_device_id, expires_at, user_agent, ip_address)
            VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING id, expires_at;
        `;
        const result = await pool.query(sql, [tokenHash, String(userId), displayDeviceId, expiresAt, userAgent, ipAddress]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Returns the refresh token row only if it exists, is not revoked and has not expired; otherwise undefined.
// Also stamps last_used_at so we can see when a session was last active.
export const useActiveRefreshTokenFromDB = async (tokenHash) => {
    try {
        const sql = `
            UPDATE user_auth.refresh_tokens
            SET last_used_at = NOW()
            WHERE token_hash = $1
              AND revoked_at IS NULL
              AND expires_at > NOW()
            RETURNING id, user_id, display_device_id, expires_at;
        `;
        const result = await pool.query(sql, [tokenHash]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const revokeRefreshTokenByHashInDB = async (tokenHash, reason) => {
    try {
        const sql = `
            UPDATE user_auth.refresh_tokens
            SET revoked_at = NOW(), revoked_reason = $2
            WHERE token_hash = $1 AND revoked_at IS NULL;
        `;
        const result = await pool.query(sql, [tokenHash, reason]);
        return result.rowCount;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
