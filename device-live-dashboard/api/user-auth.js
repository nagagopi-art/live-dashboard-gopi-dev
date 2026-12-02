import express from 'express';
import { logger } from '../interfaces/logger.js';
import { getUserDetailsByDeviceId } from '../interfaces/db/bo.js';
import {
    createRefreshTokenToDB,
    useActiveRefreshTokenFromDB,
    revokeRefreshTokenByHashInDB
} from '../interfaces/db/user-auth.js';
import {
    generateAccessToken,
    verifyAccessToken,
    generateRefreshToken,
    hashRefreshToken,
    refreshTokenExpiryDate,
    accessTokenExpiresInSeconds
} from '../utils/user-auth-tokens.js';
import { extractTokenFromHeader } from '../utils/auth-helpers.js';

const { Router } = express;
export const userAuthApiRouter = Router();

/**
 * Middleware: requires a valid user access token (Authorization: Bearer <accessToken>).
 * On success sets req.user = { userId, displayDeviceId, role, userName }.
 * On an expired token responds 401 with code TOKEN_EXPIRED so the client knows to call /api/auth/refresh.
 */
export const requireUserAuth = (req, res, next) => {
    const token = extractTokenFromHeader(req.headers.authorization);
    if (!token) {
        return res.status(401).send({ error: 'Authorization token required', code: 'TOKEN_MISSING' });
    }

    const { payload, error } = verifyAccessToken(token);
    if (error) {
        const message = error === 'TOKEN_EXPIRED' ? 'Access token expired' : 'Invalid access token';
        return res.status(401).send({ error: message, code: error });
    }

    req.user = {
        ...req.user,
        userId: payload.sub,
        displayDeviceId: payload.displayDeviceId,
        role: payload.role,
        userName: payload.userName
    };
    next();
};

const requestMeta = (request) => ({
    userAgent: request.headers['user-agent'] || null,
    ipAddress: request.ip || null
});

const accessTokenResponse = (accessToken) => ({
    accessToken,
    tokenType: 'Bearer',
    expiresIn: accessTokenExpiresInSeconds(accessToken)
});

// POST /api/auth/token
// Called once by the dashboard after its user is logged in. Identifies the user by the
// displaydeviceid header (same identity the rest of the app already uses) and issues a token pair.
const issueTokens = async (request, response) => {
    try {
        const displayDeviceId = request.headers.displaydeviceid || request.body?.displayDeviceId;
        if (!displayDeviceId) {
            return response.status(400).send({ error: 'displaydeviceid header is required' });
        }

        const user = await getUserDetailsByDeviceId(displayDeviceId);
        if (!user) {
            return response.status(401).send({ error: 'No user is assigned to this display device' });
        }

        const accessToken = generateAccessToken(user);
        const refreshToken = generateRefreshToken();
        const refreshTokenExpiresAt = refreshTokenExpiryDate();

        await createRefreshTokenToDB({
            tokenHash: hashRefreshToken(refreshToken),
            userId: user.userId,
            displayDeviceId: user.displayDeviceId,
            expiresAt: refreshTokenExpiresAt,
            ...requestMeta(request)
        });

        return response.status(200).send({
            ...accessTokenResponse(accessToken),
            refreshToken,
            refreshTokenExpiresAt
        });
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ error: 'Internal server error' });
    }
};

// POST /api/auth/refresh   body: { refreshToken }
// Issues a new access token. The refresh token itself is NOT replaced: the client keeps using
// the same one until it expires (30 days from /token). Logout is handled by the frontend
// discarding its tokens; the refresh token stays valid server-side until it expires.
const refreshAccessToken = async (request, response) => {
    try {
        const { refreshToken } = request.body || {};
        if (!refreshToken) {
            return response.status(400).send({ error: 'refreshToken is required' });
        }

        const tokenHash = hashRefreshToken(refreshToken);
        const storedToken = await useActiveRefreshTokenFromDB(tokenHash);
        if (!storedToken) {
            return response.status(401).send({ error: 'Invalid or expired refresh token', code: 'REFRESH_INVALID' });
        }

        // Re-read the user so a device that was unassigned can't keep getting access tokens.
        const user = await getUserDetailsByDeviceId(storedToken.display_device_id);
        if (!user) {
            await revokeRefreshTokenByHashInDB(tokenHash, 'user_not_found');
            return response.status(401).send({ error: 'No user is assigned to this display device', code: 'REFRESH_INVALID' });
        }

        return response.status(200).send({
            ...accessTokenResponse(generateAccessToken(user)),
            refreshTokenExpiresAt: storedToken.expires_at
        });
    } catch (error) {
        logger.error(error.message);
        return response.status(500).send({ error: 'Internal server error' });
    }
};

userAuthApiRouter.post('/token', issueTokens);
userAuthApiRouter.post('/refresh', refreshAccessToken);
