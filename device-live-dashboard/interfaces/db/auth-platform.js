import { logger } from '../logger.js';
import { pool } from './db_context.js';

export const createOrganizationToDB = async (orgName, email, passwordHash) => {
    try {
        const sql = `
            INSERT INTO auth_platform.organizations (org_name, email, password_hash)
            VALUES ($1, $2, $3)
            RETURNING id, org_name, email, is_active, created_at, updated_at;
        `;
        const result = await pool.query(sql, [orgName, email, passwordHash]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getOrganizationByEmailFromDB = async (email) => {
    try {
        const sql = `
            SELECT id, org_name, email, password_hash, is_active, created_at, updated_at
            FROM auth_platform.organizations
            WHERE email = $1;
        `;
        const result = await pool.query(sql, [email]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getOrganizationByOrgNameFromDB = async (orgName) => {
    try {
        const sql = `
            SELECT id, org_name, email, password_hash, is_active, created_at, updated_at
            FROM auth_platform.organizations
            WHERE org_name = $1;
        `;
        const result = await pool.query(sql, [orgName]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getOrganizationByEmailOrOrgNameFromDB = async (identifier) => {
    try {
        const sql = `
            SELECT id, org_name, email, password_hash, is_active, created_at, updated_at
            FROM auth_platform.organizations
            WHERE email = $1 OR org_name = $1;
        `;
        const result = await pool.query(sql, [identifier]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getOrganizationByIdFromDB = async (orgId) => {
    try {
        const sql = `
            SELECT id, org_name, email, password_hash, is_active, created_at, updated_at
            FROM auth_platform.organizations
            WHERE id = $1;
        `;
        const result = await pool.query(sql, [orgId]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateOrganizationProfileToDB = async (orgId, orgName, email) => {
    try {
        const sql = `
            UPDATE auth_platform.organizations
            SET org_name = $2, email = $3, updated_at = CURRENT_TIMESTAMP
            WHERE id = $1
            RETURNING id, org_name, email, is_active, created_at, updated_at;
        `;
        const result = await pool.query(sql, [orgId, orgName, email]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateOrganizationPasswordToDB = async (orgId, passwordHash) => {
    try {
        const sql = `
            UPDATE auth_platform.organizations
            SET password_hash = $2, updated_at = CURRENT_TIMESTAMP
            WHERE id = $1
            RETURNING id, org_name, email, is_active, created_at, updated_at;
        `;
        const result = await pool.query(sql, [orgId, passwordHash]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateOrganizationStatusToDB = async (orgId, isActive) => {
    try {
        const sql = `
            UPDATE auth_platform.organizations
            SET is_active = $2, updated_at = CURRENT_TIMESTAMP
            WHERE id = $1
            RETURNING id, org_name, email, is_active, created_at, updated_at;
        `;
        const result = await pool.query(sql, [orgId, isActive]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const createApiClientToDB = async (orgId, appName, clientId, clientSecretHash, clientSecretEncrypted, farmIds = null) => {
    try {
        const sql = `
            INSERT INTO auth_platform.api_clients (org_id, app_name, client_id, client_secret_hash, client_secret_plain, farm_ids)
            VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING id, org_id, app_name, client_id, farm_ids, is_active, created_at, updated_at;
        `;
        const result = await pool.query(sql, [orgId, appName, clientId, clientSecretHash, clientSecretEncrypted, farmIds]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getApiClientByOrgIdFromDB = async (orgId) => {
    try {
        const sql = `
            SELECT id, org_id, app_name, client_id, client_secret_hash, client_secret_plain, farm_ids, is_active, created_at, updated_at
            FROM auth_platform.api_clients
            WHERE org_id = $1;
        `;
        const result = await pool.query(sql, [orgId]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getApiClientByClientIdFromDB = async (clientId) => {
    try {
        const sql = `
            SELECT id, org_id, app_name, client_id, client_secret_hash, farm_ids, is_active, created_at, updated_at
            FROM auth_platform.api_clients
            WHERE client_id = $1;
        `;
        const result = await pool.query(sql, [clientId]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateApiClientAppNameToDB = async (orgId, appName) => {
    try {
        const sql = `
            UPDATE auth_platform.api_clients
            SET app_name = $2, updated_at = CURRENT_TIMESTAMP
            WHERE org_id = $1
            RETURNING id, org_id, app_name, client_id, is_active, created_at, updated_at;
        `;
        const result = await pool.query(sql, [orgId, appName]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const updateApiClientSecretToDB = async (orgId, clientSecretHash, clientSecretEncrypted) => {
    try {
        const sql = `
            UPDATE auth_platform.api_clients
            SET client_secret_hash = $2, client_secret_plain = $3, updated_at = CURRENT_TIMESTAMP
            WHERE org_id = $1
            RETURNING id, org_id, app_name, client_id, is_active, created_at, updated_at;
        `;
        const result = await pool.query(sql, [orgId, clientSecretHash, clientSecretEncrypted]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const createApiAccessLogToDB = async (orgId, clientId, method, endpoint, responseStatus) => {
    try {
        const sql = `
            INSERT INTO auth_platform.api_access_logs (org_id, client_id, method, endpoint, response_status)
            VALUES ($1, $2, $3, $4, $5);
        `;
        await pool.query(sql, [orgId, clientId, method, endpoint, responseStatus]);
    } catch (error) {
        logger.error(error.message);
    }
};

export const getApiAccessLogsFromDB = async (orgId, startDate, endDate, limit = 100, offset = 0) => {
    try {
        const sql = `
            SELECT id, org_id, client_id, method, endpoint, response_status, created_at
            FROM auth_platform.api_access_logs
            WHERE org_id = $1
            ${startDate ? 'AND created_at >= $4' : ''}
            ${endDate ? 'AND created_at <= $5' : ''}
            ORDER BY created_at DESC
            LIMIT $2 OFFSET $3;
        `;
        const params = [orgId, limit, offset];
        if (startDate) params.push(startDate);
        if (endDate) params.push(endDate);
        
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getApiAccessStatsFromDB = async (orgId, startDate, endDate) => {
    try {
        const sql = `
            SELECT 
                COUNT(*) as total_requests,
                COUNT(CASE WHEN response_status >= 200 AND response_status < 300 THEN 1 END) as successful_requests,
                COUNT(CASE WHEN response_status >= 400 THEN 1 END) as failed_requests,
                COUNT(DISTINCT endpoint) as unique_endpoints,
                COUNT(DISTINCT DATE(created_at)) as active_days
            FROM auth_platform.api_access_logs
            WHERE org_id = $1
            ${startDate ? 'AND created_at >= $2' : ''}
            ${endDate ? 'AND created_at <= $3' : ''};
        `;
        const params = [orgId];
        if (startDate) params.push(startDate);
        if (endDate) params.push(endDate);
        
        const result = await pool.query(sql, params);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
