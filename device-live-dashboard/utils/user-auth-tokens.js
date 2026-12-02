import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { logger } from '../interfaces/logger.js';

// Dashboard/app user tokens. Kept separate from the auth-platform (org/client) tokens:
// different secret + audience, so an org token can never be used as a user token and vice versa.

const ISSUER = 'device-live-dashboard';
const AUDIENCE = 'dashboard-user';

const resolveAccessSecret = () => {
    if (process.env.USER_JWT_ACCESS_SECRET) {
        return process.env.USER_JWT_ACCESS_SECRET;
    }
    // No hardcoded fallback: a random per-process secret is safe, but every token
    // becomes invalid when the server restarts. Set USER_JWT_ACCESS_SECRET in .env.
    logger.warn('USER_JWT_ACCESS_SECRET is not set; using a random secret. User access tokens will not survive a restart.');
    return crypto.randomBytes(64).toString('hex');
};

const ACCESS_SECRET = resolveAccessSecret();
export const ACCESS_TOKEN_TTL = process.env.USER_ACCESS_TOKEN_TTL || '15m';
export const REFRESH_TOKEN_TTL_DAYS = Number(process.env.USER_REFRESH_TOKEN_TTL_DAYS) || 30;

export const generateAccessToken = (user) => {
    return jwt.sign(
        {
            displayDeviceId: user.displayDeviceId,
            role: user.role,
            userName: user.userName,
            type: 'access'
        },
        ACCESS_SECRET,
        {
            subject: String(user.userId),
            issuer: ISSUER,
            audience: AUDIENCE,
            expiresIn: ACCESS_TOKEN_TTL,
            algorithm: 'HS256'
        }
    );
};

// Returns { payload } on success, or { error: 'TOKEN_EXPIRED' | 'TOKEN_INVALID' }.
export const verifyAccessToken = (token) => {
    try {
        const payload = jwt.verify(token, ACCESS_SECRET, {
            issuer: ISSUER,
            audience: AUDIENCE,
            algorithms: ['HS256']
        });
        if (payload.type !== 'access') {
            return { error: 'TOKEN_INVALID' };
        }
        return { payload };
    } catch (error) {
        return { error: error.name === 'TokenExpiredError' ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID' };
    }
};

// Refresh tokens are opaque random strings (not JWTs): they are only ever checked against the DB,
// so they can be revoked, and only their hash is stored.
export const generateRefreshToken = () => crypto.randomBytes(48).toString('base64url');

export const hashRefreshToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

export const refreshTokenExpiryDate = () => new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);

export const accessTokenExpiresInSeconds = (token) => {
    const decoded = jwt.decode(token);
    return decoded?.exp ? decoded.exp - Math.floor(Date.now() / 1000) : null;
};
