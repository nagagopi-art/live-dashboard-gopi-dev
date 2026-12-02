import { pool } from '../db_context.js';
import { driver } from '../neo4j_context.js';
import { logger } from '../../logger.js';

export const createFarm = async (farmData) => {
    const {
        farm_id, farm_name, timezone, timezone_offset
    } = farmData;

    const client = await pool.connect();
    try {
        const query = `
            INSERT INTO support.farms (
                farm_id, farm_name, timezone, timezone_offset
            ) VALUES ($1, $2, $3, $4)
            RETURNING *;
        `;

        const values = [
            farm_id, farm_name, timezone, timezone_offset
        ];

        const result = await client.query(query, values);
        logger.info(`Farm created successfully with farm_id: ${farm_id}`);
        return result.rows[0];

    } catch (error) {
        logger.error('Error creating farm:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const getFarms = async (filters = {}) => {
    const { farm_id, farm_name } = filters;

    let query = `SELECT * FROM support.farms`;
    const whereClauses = [];
    const values = [];
    let paramIndex = 1;

    if (farm_id) {
        whereClauses.push(`farm_id = $${paramIndex++}`);
        values.push(farm_id);
    }
    if (farm_name) {
        whereClauses.push(`farm_name ILIKE $${paramIndex++}`);
        values.push(`%${farm_name}%`);
    }

    if (whereClauses.length > 0) {
        query += ` WHERE ${whereClauses.join(' AND ')}`;
    }

    query += ` ORDER BY created_at DESC;`;

    const client = await pool.connect();
    try {
        const result = await client.query(query, values);
        return result.rows;
    } catch (error) {
        logger.error('Error fetching farms:', error);
        throw error;
    } finally {
        client.release();
    }
};

// Lean lookup for cross-server routing (see support_tickets.js's createAutoCloseMonitoringAlarm).
export const getFarmServerName = async (farm_id) => {
    if (!farm_id) return null;
    try {
        const { rows } = await pool.query(
            `SELECT server_name FROM support.farms WHERE farm_id = $1`,
            [farm_id]
        );
        return rows[0]?.server_name || null;
    } catch (error) {
        logger.error('Error fetching farm server_name:', error);
        throw error;
    }
};

export const updateFarm = async (farm_id, updateData) => {
    const { farm_name, timezone, timezone_offset } = updateData;

    const client = await pool.connect();
    try {
        const setClauses = [];
        const values = [];
        let paramIndex = 1;

        if (farm_name !== undefined) {
            setClauses.push(`farm_name = $${paramIndex++}`);
            values.push(farm_name);
        }
        if (timezone !== undefined) {
            setClauses.push(`timezone = $${paramIndex++}`);
            values.push(timezone);
        }
        if (timezone_offset !== undefined) {
            setClauses.push(`timezone_offset = $${paramIndex++}`);
            values.push(timezone_offset);
        }

        if (setClauses.length === 0) {
            throw new Error('No fields to update');
        }

        values.push(farm_id);
        const query = `
            UPDATE support.farms
            SET ${setClauses.join(', ')}, updated_at = CURRENT_TIMESTAMP
            WHERE farm_id = $${paramIndex}
            RETURNING *;
        `;

        const result = await client.query(query, values);
        if (result.rows.length === 0) {
            throw new Error(`Farm with farm_id ${farm_id} not found`);
        }
        logger.info(`Farm updated successfully with farm_id: ${farm_id}`);
        return result.rows[0];

    } catch (error) {
        logger.error('Error updating farm:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const deleteFarm = async (farm_id) => {
    const client = await pool.connect();
    try {
        const query = `DELETE FROM support.farms WHERE farm_id = $1 RETURNING *;`;
        const result = await client.query(query, [farm_id]);
        if (result.rows.length === 0) {
            throw new Error(`Farm with farm_id ${farm_id} not found`);
        }
        logger.info(`Farm deleted successfully with farm_id: ${farm_id}`);
        return result.rows[0];
    } catch (error) {
        logger.error('Error deleting farm:', error);
        throw error;
    } finally {
        client.release();
    }
};

export const getFarmWithGroups = async (farm_id) => {
    if (!farm_id) {
        throw new Error('Farm ID is required');
    }

    const client = await pool.connect();
    try {
        // Get farm details
        const farmQuery = `SELECT * FROM support.farms WHERE farm_id = $1`;
        const farmResult = await client.query(farmQuery, [farm_id]);

        if (farmResult.rows.length === 0) {
            throw new Error(`Farm with farm_id ${farm_id} not found`);
        }

        const farm = farmResult.rows[0];

        // Get associated groups
        const groupsQuery = `
            SELECT id, group_name, group_chat_id, created_at, updated_at
            FROM support.groups
            WHERE farm_id = $1
            ORDER BY created_at DESC
        `;
        const groupsResult = await client.query(groupsQuery, [farm_id]);

        return {
            ...farm,
            groups: groupsResult.rows
        };

    } catch (error) {
        logger.error('Error fetching farm with groups:', error);
        throw error;
    } finally {
        client.release();
    }
};

// This server's farm list straight from Neo4j — used by GET /source and by the sync cron's local slice.
export const getFarmsFromNeo4j = async () => {
    const session = driver.session();
    try {
        const result = await session.run(`
            MATCH (:Company{id: $companyId})-[:COMPANY_CONTAINS]->(f:Farm)
            RETURN f.id as farm_id, f.name as farm_name, f.timezone as timezone, f.farmtimeZoneOffset as timezone_offset
        `, { companyId: process.env.COMPANY_ID });

        return result.records.map(record => ({
            farm_id: record.get('farm_id'),
            farm_name: record.get('farm_name'),
            timezone: record.get('timezone'),
            timezone_offset: record.get('timezone_offset'),
        }));
    } catch (error) {
        logger.error('Error fetching farms from Neo4j:', error);
        throw error;
    } finally {
        await session.close();
    }
};

// Full farm -> pond -> zone -> feeder/feedmon tree for this server, used by the
// combined multi-server farm-tree Excel report (see api/farm-tree-report.js).
// Pond isActive uses the same Crop.status = 'ACTIVE' rule as getFarmPondsWithZonesAndFeedersFromDB.
// Feeders/feedmons are only picked up when hung off a Zone, matching that same query's convention.
export const getFarmsFullTreeFromNeo4j = async () => {
    const session = driver.session();
    try {
        const result = await session.run(`
            MATCH (:Company {id: $companyId})-[:COMPANY_CONTAINS]->(f:Farm)
            OPTIONAL MATCH (f)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
            OPTIONAL MATCH (p)<-[:HAS]-(c:Crop)<-[:CROPS_CONTAINS]-(:Crops)
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(z:Zone)
            OPTIONAL MATCH (z)-[:ZONE_CONTAINS]->(fl:FeederLocation)-[:HAS]->(fd:Feeder)
            OPTIONAL MATCH (z)-[:ZONE_CONTAINS]->(hl:HydrophoneLocation)-[:HAS]->(hp:Hydrophone)
            WITH f, p, z,
                 collect(DISTINCT CASE WHEN fl IS NOT NULL THEN {
                     id: fl.id, name: fl.name, deviceId: fd.deviceId, status: coalesce(fl.status, 'Active')
                 } END) AS feeders,
                 collect(DISTINCT CASE WHEN hl IS NOT NULL THEN {
                     id: hl.id, name: hl.name, deviceId: hp.deviceId, status: coalesce(hl.status, 'Active')
                 } END) AS feedmons,
                 max(CASE WHEN c.status = 'ACTIVE' THEN 1 ELSE 0 END) AS isActiveFlag
            WITH f, p, isActiveFlag,
                 collect(DISTINCT CASE WHEN z IS NOT NULL THEN {
                     id: z.id,
                     name: z.name,
                     feeders:  [x IN feeders  WHERE x IS NOT NULL],
                     feedmons: [x IN feedmons WHERE x IS NOT NULL]
                 } END) AS zones
            WITH f,
                 collect(DISTINCT CASE WHEN p IS NOT NULL THEN {
                     id: p.id,
                     name: p.name,
                     isActive: (isActiveFlag = 1),
                     zones: [x IN zones WHERE x IS NOT NULL]
                 } END) AS ponds
            RETURN f.id AS farmId, f.name AS farmName,
                   [x IN ponds WHERE x IS NOT NULL] AS ponds
            ORDER BY farmName ASC
        `, { companyId: process.env.COMPANY_ID });

        return result.records.map(record => ({
            farmId: record.get('farmId'),
            farmName: record.get('farmName'),
            ponds: record.get('ponds'),
        }));
    } catch (error) {
        logger.error('Error fetching farms full tree from Neo4j:', error);
        throw error;
    } finally {
        await session.close();
    }
};

// Upsert for the cross-server sync cron — takes an existing client so all farms can batch in one transaction.
export const upsertFarmFromSync = async (client, farm) => {
    const query = `
        INSERT INTO support.farms (farm_id, farm_name, timezone, timezone_offset, server_name)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (farm_id) DO UPDATE SET
            farm_name = EXCLUDED.farm_name,
            timezone = EXCLUDED.timezone,
            timezone_offset = EXCLUDED.timezone_offset,
            server_name = EXCLUDED.server_name
    `;
    await client.query(query, [
        farm.farm_id,
        farm.farm_name,
        farm.timezone,
        farm.timezone_offset,
        farm.server_name,
    ]);
};

export const getFarmsWithGroups = async () => {
    const client = await pool.connect();
    try {
        // Single query with LEFT JOIN and JSON aggregation for optimal performance
        const query = `
            SELECT 
                f.farm_id,
                f.farm_name,
                f.timezone,
                f.timezone_offset,
                COALESCE(
                    json_agg(
                        json_build_object(
                            'id', g.id,
                            'group_name', g.group_name,
                            'group_chat_id', g.group_chat_id
                        ) ORDER BY g.created_at DESC
                    ) FILTER (WHERE g.id IS NOT NULL),
                    '[]'::json
                ) as groups
            FROM support.farms f
            LEFT JOIN support.groups g ON f.farm_id = g.farm_id
            GROUP BY f.farm_id, f.farm_name, f.timezone, f.timezone_offset, f.created_at
            HAVING COUNT(g.id) > 0
            ORDER BY f.created_at DESC
        `;

        const result = await client.query(query);
        return result.rows;

    } catch (error) {
        logger.error('Error fetching farms with groups:', error);
        throw error;
    } finally {
        client.release();
    }
};
