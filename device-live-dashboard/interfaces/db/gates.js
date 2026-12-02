import { pool } from './db_context.js';
import { driver } from './neo4j_context.js';

export const getGatesDB = async () => {
    let session;
    try {
        session = driver.session();
        const query = `
            MATCH (f:Farm)-[:FARM_CONTAINS]->(a)-[:CONTAINS]->(g:Gate)
            WHERE a:Sector
            RETURN g.id as id, g.type as gateType, a.id as areaId, a.name as areaName, labels(a)[0] as areaType, f.id as farmId, a.id as sectorId
            UNION
            MATCH (f:Farm)-[:FARM_CONTAINS]->(s:Sector)-[:SECTOR_CONTAINS]->(a:Pond)-[:CONTAINS]->(g:Gate)
            RETURN g.id as id, g.type as gateType, a.id as areaId, a.name as areaName, labels(a)[0] as areaType, f.id as farmId, s.id as sectorId
        `;
        const result = await session.run(query);
        const gates = result.records.map(record => ({
            id: record.get('id'),
            gateType: record.get('gateType'),
            areaId: record.get('areaId'),
            areaName: record.get('areaName'),
            areaType: record.get('areaType'),
            farmId: record.get('farmId'),
            sectorId: record.get('sectorId')
        }));
        return gates;
    } catch (error) {
        throw error;
    } finally {
        if (session) await session.close();
    }
};

export const getOutletGateByPondDB = async (pondId) => {
    let session;
    try {
        session = driver.session();
        const query = `
            MATCH (p:Pond {id: $pondId})-[:CONTAINS]->(g:Gate)
            WHERE g.type = 'Outlet'
            RETURN g.id as id, g.type as gateType, p.id as areaId, p.name as areaName, labels(p)[0] as areaType
            LIMIT 1
        `;
        const result = await session.run(query, { pondId });
        if (result.records.length === 0) return null;
        const record = result.records[0];
        return {
            id: record.get('id'),
            gateType: record.get('gateType'),
            areaId: record.get('areaId'),
            areaName: record.get('areaName'),
            areaType: record.get('areaType')
        };
    } catch (error) {
        throw error;
    } finally {
        if (session) await session.close();
    }
};

export const updateWaterExchangeSessionDB = async (gate_id, gateType, areaId, areaName, areaType, farmId, epoch, status, waterLevel, epochDate) => {
    // Single query to update the latest open session
    const updateQuery = `
        WITH latest_session AS (
            SELECT id FROM iot.waterexchange_sessions 
            WHERE gate_id = $1 AND close_epoch IS NULL AND open_epoch IS NOT NULL
            ORDER BY created_at DESC LIMIT 1
        )
        UPDATE iot.waterexchange_sessions 
        SET open_epoch = CASE WHEN $2 = 'open' THEN $3 WHEN open_epoch IS NULL THEN $3 ELSE open_epoch END,
            close_epoch = CASE WHEN $2 = 'close' THEN $3 ELSE close_epoch END,
            open_epoch_date = CASE WHEN $2 = 'open' THEN $5 WHEN open_epoch_date IS NULL THEN $5 ELSE open_epoch_date END,
            close_epoch_date = CASE WHEN $2 = 'close' THEN $5 ELSE close_epoch_date END,
            open_water_level = CASE WHEN $2 = 'open' THEN $4 ELSE open_water_level END,
            closed_water_level = CASE WHEN $2 = 'close' THEN $4 ELSE closed_water_level END,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = (SELECT id FROM latest_session)
        AND EXISTS (SELECT 1 FROM latest_session)
    `;
    const updateResult = await pool.query(updateQuery, [gate_id, status, epoch, waterLevel || null, epochDate]);

    if (updateResult.rowCount === 0 && status === 'open') {
        // No open session, create new
        const insertQuery = `
            INSERT INTO iot.waterexchange_sessions (gate_id, gate_type, area_id, area_name, area_type, farm_id, open_water_level, closed_water_level, open_epoch, close_epoch, open_epoch_date, close_epoch_date)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        `;
        const open_epoch = status === 'open' ? epoch : null;
        const close_epoch = status === 'close' ? epoch : null;
        const open_epoch_date = status === 'open' ? epochDate : null;
        const close_epoch_date = status === 'close' ? epochDate : null;
        const open_water_level = status === 'open' ? waterLevel || null : null;
        const closed_water_level = status === 'close' ? waterLevel || null : null;
        
        await pool.query(insertQuery, [
            gate_id, gateType, areaId, areaName, areaType, farmId, 
            open_water_level, closed_water_level, open_epoch, close_epoch, open_epoch_date, close_epoch_date
        ]);
    }
};

export const getWaterExchangeSessionsDB = async (timezone, farmId, areaType, gateType, pondId, startDate, endDate) => {
    try {
        const conditions = [];
        const params = [];
        let paramIndex = 1;

        if (farmId) {
            conditions.push(`farm_id = $${paramIndex++}`);
            params.push(farmId);
        }

        if (areaType) {
            conditions.push(`area_type = $${paramIndex++}`);
            params.push(areaType);
        }

        if (gateType) {
            conditions.push(`gate_type = $${paramIndex++}`);
            params.push(gateType);
        }

        if (pondId) {
            conditions.push(`area_id = $${paramIndex++}`);
            params.push(pondId);
        }

        if (startDate && endDate) {
            conditions.push(`(
                (open_epoch_date AT TIME ZONE '${timezone}')::date BETWEEN $${paramIndex} AND $${paramIndex + 1}
                OR (close_epoch_date IS NOT NULL AND (close_epoch_date AT TIME ZONE '${timezone}')::date BETWEEN $${paramIndex} AND $${paramIndex + 1})
                OR (close_epoch_date IS NULL AND (open_epoch_date AT TIME ZONE '${timezone}')::date <= $${paramIndex + 1})
                OR ((open_epoch_date AT TIME ZONE '${timezone}')::date < $${paramIndex} AND close_epoch_date IS NOT NULL AND (close_epoch_date AT TIME ZONE '${timezone}')::date > $${paramIndex + 1})
            )`);
            params.push(startDate, endDate);
            paramIndex += 2;
        } else if (startDate) {
            conditions.push(`(
                (open_epoch_date AT TIME ZONE '${timezone}')::date >= $${paramIndex}
                OR close_epoch_date IS NULL
            )`);
            params.push(startDate);
            paramIndex++;
        } else if (endDate) {
            conditions.push(`(open_epoch_date AT TIME ZONE '${timezone}')::date <= $${paramIndex++}`);
            params.push(endDate);
        }

        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

        // Set timezone first
        await pool.query(`SET timezone TO '${timezone}'`);

        // Then execute the SELECT query
        const query = `
            SELECT DISTINCT ON (gate_id, open_epoch)
                id,
                gate_id AS "gateId",
                gate_type AS "gateType",
                area_id AS "areaId",
                area_name AS "areaName",
                area_type AS "areaType",
                farm_id AS "farmId",
                open_water_level AS "openWaterLevel",
                closed_water_level AS "closedWaterLevel",
                open_epoch AS "openEpoch",
                close_epoch AS "closeEpoch",
                open_epoch_date AS "openEpochDate",
                close_epoch_date AS "closeEpochDate",
                created_at AS "createdAt",
                updated_at AS "updatedAt"
            FROM iot.waterexchange_sessions
            ${whereClause}
            ORDER BY gate_id, open_epoch, updated_at DESC
        `;
        const result = await pool.query(query, params);
        return result.rows;
    } catch (error) {
        throw error;
    }
};
