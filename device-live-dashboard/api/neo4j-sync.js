import express from 'express';
import { pool } from '../interfaces/db/db_context.js';
import { driver } from '../interfaces/db/neo4j_context.js';
import { logger } from '../interfaces/logger.js';

const { Router } = express;
export const neo4jSyncApiRouter = Router();
const neo4jDatabase = process.env.NEO4J_DATABASE || 'neo4j';

const syncDeviceHierarchyById = async (req, res) => {
    const { deviceId, oldDeviceId } = req.body;

    if (!deviceId) {
        return res.status(400).json({ error: 'deviceId is required' });
    }

    const session = driver.session({ database: neo4jDatabase });
    const client = await pool.connect();

    try {
        logger.info(`Device hierarchy sync requested: deviceId=${deviceId}, oldDeviceId=${oldDeviceId || ''}`);

        const neoRes = await session.run(
            `
            MATCH (d) WHERE d.deviceId = $deviceId
            MATCH (d)<-[:HAS|ZONE_CONTAINS|FEEDERLOCATION_CONTAINS|OPERATES|POND_CONTAINS|SECTOR_CONTAINS|FARM_CONTAINS*1..10]-(parent)
            WITH d, collect(parent) AS parents
            RETURN {
              device_id: d.deviceId,
              device_name: d.name,
              location_id: head([x IN parents WHERE any(l IN labels(x) WHERE l CONTAINS 'Location') | x.id]),
              location_name: head([x IN parents WHERE any(l IN labels(x) WHERE l CONTAINS 'Location') | x.name]),
              zone_id: head([x IN parents WHERE 'Zone' IN labels(x) | x.id]),
              zone_name: head([x IN parents WHERE 'Zone' IN labels(x) | x.name]),
              pond_id: head([x IN parents WHERE 'Pond' IN labels(x) | x.id]),
              pond_name: head([x IN parents WHERE 'Pond' IN labels(x) | x.name]),
              sector_id: head([x IN parents WHERE 'Sector' IN labels(x) | x.id]),
              sector_name: head([x IN parents WHERE 'Sector' IN labels(x) | x.name]),
              farm_id: head([x IN parents WHERE 'Farm' IN labels(x) | x.id]),
              farm_name: head([x IN parents WHERE 'Farm' IN labels(x) | x.name])
            } AS row
            `,
            { deviceId }
        );

        if (!neoRes.records.length) {
            return res.status(404).json({ error: 'Device not found in hierarchy' });
        }

        const row = neoRes.records[0].get('row');

        await client.query('BEGIN');

        await client.query(
            `
            INSERT INTO dc.device_hierarchy_map (
                device_id, device_name, location_id, location_name, 
                zone_id, zone_name, pond_id, pond_name, 
                sector_id, sector_name, farm_id, farm_name, updated_at
            )
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())
            ON CONFLICT (device_id) DO UPDATE SET
                device_name=$2, location_id=$3, location_name=$4,
                zone_id=$5, zone_name=$6, pond_id=$7, pond_name=$8,
                sector_id=$9, sector_name=$10, farm_id=$11, farm_name=$12,
                updated_at=NOW()
            `,
            [
                row.device_id, row.device_name, row.location_id, row.location_name,
                row.zone_id, row.zone_name, row.pond_id, row.pond_name,
                row.sector_id, row.sector_name, row.farm_id, row.farm_name
            ]
        );

        if (oldDeviceId && oldDeviceId !== row.device_id) {
            await client.query(
                `DELETE FROM dc.device_hierarchy_map WHERE device_id = $1`,
                [oldDeviceId]
            );
        }

        await client.query('COMMIT');

        logger.info(`Device hierarchy synced for ${deviceId}`);
        return res.status(200).json({ success: true, deviceId });

    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        logger.error(`Device hierarchy sync failed for ${deviceId}:`, err.message);
        return res.status(500).json({ error: err.message });
    } finally {
        client.release();
        await session.close();
    }
};

neo4jSyncApiRouter.post('/sync-device-hierarchy', syncDeviceHierarchyById);
