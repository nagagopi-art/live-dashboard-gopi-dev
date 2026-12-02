import express from 'express';
import { logger } from '../interfaces/logger.js';
import {
    hashPassword,
    comparePassword,
    generateClientId,
    generateClientSecret,
    generateJWT,
    verifyJWT,
    validateEmail,
    validatePassword,
    extractTokenFromHeader,
    encryptClientSecret,
    decryptClientSecret
} from '../utils/auth-helpers.js';
import {
    createOrganizationToDB,
    getOrganizationByEmailFromDB,
    getOrganizationByEmailOrOrgNameFromDB,
    getOrganizationByIdFromDB,
    updateOrganizationProfileToDB,
    updateOrganizationPasswordToDB,
    updateOrganizationStatusToDB,
    createApiClientToDB,
    getApiClientByOrgIdFromDB,
    getApiClientByClientIdFromDB,
    updateApiClientAppNameToDB,
    updateApiClientSecretToDB,
    createApiAccessLogToDB,
    getApiAccessLogsFromDB,
    getApiAccessStatsFromDB
} from '../interfaces/db/auth-platform.js';

import { getUserDetailsByDeviceId, createUserActivityLogToDB, getUserActivityLogsFromDB } from '../interfaces/db/bo.js';
import { getFarmNamesByIdsFromDB } from '../interfaces/db/user-farms.js';

const { Router } = express;
export const authPlatformApiRouter = Router();

export const authenticateJWT = async (req, res, next) => {
    try {
        const token = extractTokenFromHeader(req.headers.authorization);

        if (!token) {
            return res.status(401).send({ error: 'Authorization token required' });
        }

        const decoded = verifyJWT(token);

        if (!decoded) {
            return res.status(401).send({ error: 'Invalid or expired token' });
        }

        const org = await getOrganizationByIdFromDB(decoded.orgId);

        if (!org) {
            return res.status(401).send({ error: 'Organization not found' });
        }

        if (!org.is_active) {
            return res.status(403).send({ error: 'Organization is inactive' });
        }

        const client = await getApiClientByClientIdFromDB(decoded.clientId);

        req.orgId = decoded.orgId;
        req.clientId = decoded.clientId;
        req.farmIds = client?.farm_ids || [];
        next();
    } catch (error) {
        logger.error(error.message);
        res.status(401).send({ error: 'Authentication failed' });
    }
};

export const resolveFarmAccess = (req, res, next) => {
    const farmIds = req.farmIds || [];
    const requestedFarmId = req.query.farmId || req.body?.farmId || null;

    if (farmIds.length === 0) {
        return res.status(403).send({ error: 'No farms are assigned to this client' });
    }

    if (requestedFarmId) {
        if (!farmIds.includes(requestedFarmId)) {
            return res.status(403).send({ error: 'Access to this farm is not permitted' });
        }
        req.farmId = requestedFarmId;
    } else {
        req.farmId = farmIds[0] || null;
    }

    next();
};

export const authenticateUser = async (req, res, next) => {
    try {
        const { displaydeviceid, appversion, feature = null, farmid = null } = req.headers;

        if (!displaydeviceid || !appversion) {
            return next();
        }

        const userDetails = await getUserDetailsByDeviceId(displaydeviceid);
        req.user = { ...userDetails, appversion, feature, farmid };
        next();

    } catch (error) {
        logger.error(error.message);
        res.status(500).send({ error: 'Internal server error' });
    }
};

export const logUserActivity = async (req, res, next) => {
    const originalSend = res.send;
    let activityLogged = false;

    res.send = function (data) {
        if (!activityLogged && req.user && req.user.displayDeviceId && res.statusCode >= 200 && res.statusCode < 400) {
            activityLogged = true;
            const logType = req.method.toLowerCase();
            const logData = logType === 'get' ? { ...req.query, ...req.params } : { ...req.query, ...req.params, ...req.body };
            const endPoint = req.route?.path?.replace(/^\//, '') || req.path.replace(/^\//, '');

            createUserActivityLogToDB(
                req.user.displayDeviceId,
                req.user.deviceType,
                req.user.role,
                req.user.userId,
                req.user.userName,
                req.user.appversion,
                endPoint,
                logType,
                logData,
                req.user.feature || null,
                req.user.farmid || null
            ).catch(err => logger.error('Failed to log user activity:', err));
        }
        originalSend.call(this, data);
    };

    next();
};

const logApiAccess = async (req, res, next) => {
    const originalSend = res.send;

    res.send = function (data) {
        if (req.orgId && req.clientId) {
            createApiAccessLogToDB(
                req.orgId,
                req.clientId,
                req.method,
                req.originalUrl,
                res.statusCode
            ).catch(err => logger.error('Failed to log API access:', err));
        }
        originalSend.call(this, data);
    };

    next();
};

authPlatformApiRouter.use(logApiAccess);

const registerOrganization = async (request, response) => {
    try {
        const { org_name, email, password, app_name = 'Hydrophone', farm_ids = null } = request.body;

        if (!org_name || !email || !password) {
            return response.status(400).send({
                error: 'Missing required fields: org_name, email, and password'
            });
        }

        if (farm_ids !== null && !Array.isArray(farm_ids)) {
            return response.status(400).send({
                error: 'farm_ids must be an array of farm ids'
            });
        }

        if (!validateEmail(email)) {
            return response.status(400).send({
                error: 'Invalid email format'
            });
        }

        const passwordValidation = validatePassword(password);
        if (!passwordValidation.valid) {
            return response.status(400).send({
                error: passwordValidation.message
            });
        }

        const existingOrg = await getOrganizationByEmailFromDB(email);
        if (existingOrg) {
            return response.status(409).send({
                error: 'Organization with this email already exists'
            });
        }

        const passwordHash = await hashPassword(password);
        const organization = await createOrganizationToDB(org_name, email, passwordHash);

        const clientId = generateClientId();
        const clientSecret = generateClientSecret();
        const clientSecretHash = await hashPassword(clientSecret);
        const encryptedClientSecret = encryptClientSecret(clientSecret);

        const client = await createApiClientToDB(
            organization.id,
            app_name,
            clientId,
            clientSecretHash,
            encryptedClientSecret,
            farm_ids
        );

        response.status(201).send({
            organization: {
                id: organization.id,
                org_name: organization.org_name,
                email: organization.email,
                is_active: organization.is_active,
                created_at: organization.created_at
            },
            client: {
                client_id: client.client_id,
                app_name: client.app_name,
                farm_ids: client.farm_ids
            },
            message: 'Organization registered successfully. Use the get profile endpoint to retrieve client secret.'
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error' });
    }
};

const loginOrganization = async (request, response) => {
    try {
        const { identifier, password } = request.body;

        if (!identifier || !password) {
            return response.status(400).send({
                error: 'Missing required fields: identifier (email or org_name) and password'
            });
        }

        const organization = await getOrganizationByEmailOrOrgNameFromDB(identifier);

        if (!organization) {
            return response.status(401).send({
                error: 'Invalid credentials'
            });
        }

        if (!organization.is_active) {
            return response.status(403).send({
                error: 'Organization is inactive'
            });
        }

        const isPasswordValid = await comparePassword(password, organization.password_hash);

        if (!isPasswordValid) {
            return response.status(401).send({
                error: 'Invalid credentials'
            });
        }

        const client = await getApiClientByOrgIdFromDB(organization.id);

        const token = generateJWT({
            orgId: organization.id,
            clientId: client.client_id,
            appName: client.app_name
        });

        response.status(200).send({
            organization: {
                id: organization.id,
                org_name: organization.org_name,
                email: organization.email,
                is_active: organization.is_active
            },
            client_id: client.client_id,
            token,
            expires_in: '24h',
            token_type: 'Bearer',
            message: 'Login successful. Use the token for API access.'
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error' });
    }
};

const authenticateClient = async (request, response) => {
    try {
        const { client_id, client_secret } = request.body;

        if (!client_id || !client_secret) {
            return response.status(400).send({
                error: 'Missing required fields: client_id and client_secret'
            });
        }

        const client = await getApiClientByClientIdFromDB(client_id);

        if (!client) {
            return response.status(401).send({
                error: 'Invalid client credentials'
            });
        }

        if (!client.is_active) {
            return response.status(403).send({
                error: 'Client is inactive'
            });
        }

        const organization = await getOrganizationByIdFromDB(client.org_id);

        if (!organization || !organization.is_active) {
            return response.status(403).send({
                error: 'Organization is inactive'
            });
        }

        const isSecretValid = await comparePassword(client_secret, client.client_secret_hash);

        if (!isSecretValid) {
            return response.status(401).send({
                error: 'Invalid client credentials'
            });
        }

        const token = generateJWT({
            orgId: client.org_id,
            clientId: client.client_id,
            appName: client.app_name
        });

        response.status(200).send({
            token,
            expires_in: '24h',
            token_type: 'Bearer'
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error' });
    }
};

const getOrganizationProfile = async (request, response) => {
    try {
        const organization = await getOrganizationByIdFromDB(request.orgId);
        const client = await getApiClientByOrgIdFromDB(request.orgId);

        response.status(200).send({
            organization: {
                id: organization.id,
                org_name: organization.org_name,
                email: organization.email,
                is_active: organization.is_active,
                created_at: organization.created_at,
                updated_at: organization.updated_at
            },
            client: {
                client_id: client.client_id,
                client_secret: decryptClientSecret(client.client_secret_plain),
                app_name: client.app_name,
                is_active: client.is_active,
                created_at: client.created_at,
                updated_at: client.updated_at
            }
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error' });
    }
};

const updateOrganizationProfile = async (request, response) => {
    try {
        const { org_name, email } = request.body;

        if (!org_name || !email) {
            return response.status(400).send({
                error: 'Missing required fields: org_name and email'
            });
        }

        if (!validateEmail(email)) {
            return response.status(400).send({
                error: 'Invalid email format'
            });
        }

        const existingOrg = await getOrganizationByEmailFromDB(email);
        if (existingOrg && existingOrg.id !== request.orgId) {
            return response.status(409).send({
                error: 'Email already in use by another organization'
            });
        }

        const organization = await updateOrganizationProfileToDB(request.orgId, org_name, email);

        response.status(200).send({
            organization: {
                id: organization.id,
                org_name: organization.org_name,
                email: organization.email,
                is_active: organization.is_active,
                updated_at: organization.updated_at
            },
            message: 'Profile updated successfully'
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error' });
    }
};

const updateOrganizationPassword = async (request, response) => {
    try {
        const { current_password, new_password } = request.body;

        if (!current_password || !new_password) {
            return response.status(400).send({
                error: 'Missing required fields: current_password and new_password'
            });
        }

        const passwordValidation = validatePassword(new_password);
        if (!passwordValidation.valid) {
            return response.status(400).send({
                error: passwordValidation.message
            });
        }

        const organization = await getOrganizationByIdFromDB(request.orgId);
        const isPasswordValid = await comparePassword(current_password, organization.password_hash);

        if (!isPasswordValid) {
            return response.status(401).send({
                error: 'Current password is incorrect'
            });
        }

        const newPasswordHash = await hashPassword(new_password);
        await updateOrganizationPasswordToDB(request.orgId, newPasswordHash);

        response.status(200).send({
            message: 'Password updated successfully'
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error' });
    }
};

const updateOrganizationStatus = async (request, response) => {
    try {
        const { id } = request.params;
        const { is_active } = request.body;

        if (typeof is_active !== 'boolean') {
            return response.status(400).send({
                error: 'Missing required field: is_active (boolean)'
            });
        }

        const organization = await updateOrganizationStatusToDB(parseInt(id), is_active);

        if (!organization) {
            return response.status(404).send({
                error: 'Organization not found'
            });
        }

        response.status(200).send({
            organization: {
                id: organization.id,
                org_name: organization.org_name,
                email: organization.email,
                is_active: organization.is_active,
                updated_at: organization.updated_at
            },
            message: `Organization ${is_active ? 'activated' : 'deactivated'} successfully`
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error' });
    }
};

const getClientDetails = async (request, response) => {
    try {
        const client = await getApiClientByOrgIdFromDB(request.orgId);

        response.status(200).send({
            client: {
                client_id: client.client_id,
                app_name: client.app_name,
                is_active: client.is_active,
                created_at: client.created_at,
                updated_at: client.updated_at
            }
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error' });
    }
};

const getClientFarms = async (request, response) => {
    try {
        const farmIds = request.farmIds || [];
        const farms = farmIds.length > 0 ? await getFarmNamesByIdsFromDB(farmIds) : [];

        response.status(200).send({ farms });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error' });
    }
};

const updateClientAppName = async (request, response) => {
    try {
        const { app_name } = request.body;

        if (!app_name) {
            return response.status(400).send({
                error: 'Missing required field: app_name'
            });
        }

        const client = await updateApiClientAppNameToDB(request.orgId, app_name);

        response.status(200).send({
            client: {
                client_id: client.client_id,
                app_name: client.app_name,
                updated_at: client.updated_at
            },
            message: 'App name updated successfully'
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error' });
    }
};

const regenerateClientSecret = async (request, response) => {
    try {
        const { password } = request.body;

        if (!password) {
            return response.status(400).send({
                error: 'Password confirmation required to regenerate client secret'
            });
        }

        const organization = await getOrganizationByIdFromDB(request.orgId);
        const isPasswordValid = await comparePassword(password, organization.password_hash);

        if (!isPasswordValid) {
            return response.status(401).send({
                error: 'Invalid password'
            });
        }

        const newClientSecret = generateClientSecret();
        const clientSecretHash = await hashPassword(newClientSecret);
        const encryptedClientSecret = encryptClientSecret(newClientSecret);

        const client = await updateApiClientSecretToDB(request.orgId, clientSecretHash, encryptedClientSecret);

        response.status(200).send({
            client_id: client.client_id,
            client_secret: newClientSecret,
            message: 'Client secret regenerated successfully. Please save it securely, it will not be shown again.'
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error' });
    }
};

const getAccessLogs = async (request, response) => {
    try {
        const { start_date, end_date, limit = 100, offset = 0 } = request.query;

        const logs = await getApiAccessLogsFromDB(
            request.orgId,
            start_date,
            end_date,
            parseInt(limit),
            parseInt(offset)
        );

        response.status(200).send({
            logs,
            count: logs.length,
            limit: parseInt(limit),
            offset: parseInt(offset)
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error' });
    }
};

const getAccessStats = async (request, response) => {
    try {
        const { start_date, end_date } = request.query;

        const stats = await getApiAccessStatsFromDB(request.orgId, start_date, end_date);

        response.status(200).send({
            stats: {
                total_requests: parseInt(stats.total_requests),
                successful_requests: parseInt(stats.successful_requests),
                failed_requests: parseInt(stats.failed_requests),
                unique_endpoints: parseInt(stats.unique_endpoints),
                active_days: parseInt(stats.active_days),
                success_rate: stats.total_requests > 0
                    ? ((stats.successful_requests / stats.total_requests) * 100).toFixed(2) + '%'
                    : '0%'
            }
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error' });
    }
};

const getUserActivityLogs = async (request, response) => {
    try {
        const { tz } = request.query;
        const { start_date, end_date, user_id, end_point, feature, farmId } = request.query;

        const logs = await getUserActivityLogsFromDB(
            tz,
            start_date,
            end_date,
            user_id,
            end_point,
            feature,
            farmId
        );

        response.status(200).send({
            logs,
            count: logs.length
        });
    } catch (error) {
        logger.error(error.message);
        response.status(500).send({ error: 'Internal server error' });
    }
};

authPlatformApiRouter.post('/organizations/register', registerOrganization);
authPlatformApiRouter.post('/organizations/login', loginOrganization);
authPlatformApiRouter.post('/client/generateToken', authenticateClient);

authPlatformApiRouter.get('/organizations/profile', authenticateJWT, getOrganizationProfile);
authPlatformApiRouter.put('/organizations/profile', authenticateJWT, updateOrganizationProfile);
authPlatformApiRouter.put('/organizations/password', authenticateJWT, updateOrganizationPassword);
authPlatformApiRouter.put('/organizations/:id/status', authenticateJWT, updateOrganizationStatus);

authPlatformApiRouter.get('/client', authenticateJWT, getClientDetails);
authPlatformApiRouter.put('/client', authenticateJWT, updateClientAppName);
authPlatformApiRouter.post('/client/regenerate-secret', authenticateJWT, regenerateClientSecret);
authPlatformApiRouter.get('/client/farms', authenticateJWT, getClientFarms);

authPlatformApiRouter.get('/logs', authenticateJWT, getAccessLogs);
authPlatformApiRouter.get('/logs/stats', authenticateJWT, getAccessStats);
authPlatformApiRouter.get('/userActivityLogs', getUserActivityLogs);
