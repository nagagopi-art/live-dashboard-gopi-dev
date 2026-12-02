import { logger } from '../../logger.js';
import { pool } from '../db_context.js';

const ROUTE_COLS = `
    id,
    farm_id      AS "farmId",
    pond_id      AS "pondId",
    payload_type AS "payloadType",
    version,
    name,
    route,
    created_at AS "createdAt",
    updated_at AS "updatedAt"
`;

// version is a hash of the route's own waypoints (same hashCode the device
// configuration endpoints use for their `version`), so it changes exactly
// when the route content does.
const routeVersion = (route) => JSON.stringify(route || {}).hashCode();

// Routes are kept per (farm_id, pond_id, payload_type) -- each create adds a
// new row rather than overwriting, and the most recently saved row of a group
// is the group's current route (see getLatestCarrierRouteFromDB).
export const createCarrierRouteToDB = async ({ farmId, pondId, payloadType = 'Feeder', name, route }) => {
    try {
        const result = await pool.query(
            `INSERT INTO carrier.routes (farm_id, pond_id, payload_type, version, name, route)
             VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING ${ROUTE_COLS}`,
            [farmId, pondId, payloadType, routeVersion(route), name, JSON.stringify(route)]
        );
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getCarrierRoutesFromDB = async (farmId = null, pondId = null, payloadType = null) => {
    try {
        let sql = `SELECT ${ROUTE_COLS} FROM carrier.routes`;
        const params = [];
        const conditions = [];
        if (farmId) {
            params.push(farmId);
            conditions.push(`farm_id = $${params.length}`);
        }
        if (pondId) {
            params.push(pondId);
            conditions.push(`pond_id = $${params.length}`);
        }
        if (payloadType) {
            params.push(payloadType);
            conditions.push(`payload_type = $${params.length}`);
        }
        if (conditions.length > 0) {
            sql += ` WHERE ${conditions.join(' AND ')}`;
        }
        sql += ` ORDER BY farm_id, pond_id, payload_type, COALESCE(updated_at, created_at), id`;
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Just {id, version} of every route saved for a pond (any payload type),
// for the Carrier's /getconfiguration -- the waypoints themselves aren't sent there.
export const getCarrierRouteVersionsFromDB = async (farmId, pondId) => {
    try {
        const sql = `
            SELECT id, version
            FROM carrier.routes
            WHERE farm_id = $1 AND pond_id = $2
            ORDER BY id
        `;
        const result = await pool.query(sql, [farmId, pondId]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// The most recently saved (created or updated) route for a
// farm+pond+payloadType, served by GET /api/carrier/routes/active.
export const getLatestCarrierRouteFromDB = async (farmId, pondId, payloadType = 'Feeder') => {
    try {
        const sql = `
            SELECT id, version, route
            FROM carrier.routes
            WHERE farm_id = $1 AND pond_id = $2 AND payload_type = $3
            ORDER BY COALESCE(updated_at, created_at) DESC, id DESC
            LIMIT 1
        `;
        const result = await pool.query(sql, [farmId, pondId, payloadType]);
        return result.rows[0] ?? null;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const getCarrierRouteByIdFromDB = async (id) => {
    try {
        const sql = `SELECT ${ROUTE_COLS} FROM carrier.routes WHERE id = $1`;
        const result = await pool.query(sql, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// Updates a single route's name and/or route content -- farmId/pondId/
// payloadType are its identity and aren't changed here. A new route
// recomputes version, and any update makes this row the group's latest.
export const updateCarrierRouteToDB = async (id, { name, route }) => {
    try {
        const setClauses = ['updated_at = CURRENT_TIMESTAMP'];
        const params = [];
        if (name !== undefined) {
            params.push(name);
            setClauses.push(`name = $${params.length}`);
        }
        if (route !== undefined) {
            params.push(JSON.stringify(route));
            setClauses.push(`route = $${params.length}`);
            params.push(routeVersion(route));
            setClauses.push(`version = $${params.length}`);
        }

        params.push(id);
        const result = await pool.query(
            `UPDATE carrier.routes SET ${setClauses.join(', ')} WHERE id = $${params.length} RETURNING ${ROUTE_COLS}`,
            params
        );
        return result.rows[0] ?? null;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const deleteCarrierRouteToDB = async (id) => {
    try {
        const sql = `DELETE FROM carrier.routes WHERE id = $1 RETURNING ${ROUTE_COLS}`;
        const result = await pool.query(sql, [id]);
        return result.rows[0];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
