import neo4j from "neo4j-driver";
import 'dotenv/config';

import { pool } from '../interfaces/db/db_context.js';
import { logger } from '../interfaces/logger.js';

const driver = neo4j.driver(process.env.NEO_HOST || "bolt://localhost:7687", neo4j.auth.basic(process.env.NEO_HOST_USER || "neo4j", process.env.NEO_HOST_PASSWORD || "123123123"), { disableLosslessIntegers: true });

async function syncFarms() {
    const session = driver.session();
    try {
        // Query farms from Neo4j
        const result = await session.run(`
            MATCH (:Company{id: "${process.env.COMPANY_ID}"})-[:COMPANY_CONTAINS]->(f:Farm)
            RETURN f.id as farm_id, f.name as farm_name, f.timezone as timezone, f.farmtimeZoneOffset as timezone_offset
        `);

        const farms = result.records.map(record => ({
            farm_id: record.get('farm_id'),
            farm_name: record.get('farm_name'),
            timezone: record.get('timezone'),
            timezone_offset: record.get('timezone_offset')
        }));

        logger.info(`Found ${farms.length} farms in Neo4j`);

        // Sync to PostgreSQL
        console.log('Attempting to connect to PostgreSQL pool...');
        const client = await pool.connect();
        logger.info('Successfully connected to PostgreSQL pool');
        console.log('Connected successfully');
        try {
            await client.query('BEGIN');

            for (const farm of farms) {
                const query = `
                    INSERT INTO support.farms (farm_id, farm_name, timezone, timezone_offset)
                    VALUES ($1, $2, $3, $4)
                    ON CONFLICT (farm_id) DO UPDATE SET
                        farm_name = EXCLUDED.farm_name,
                        timezone = EXCLUDED.timezone,
                        timezone_offset = EXCLUDED.timezone_offset
                `;
                await client.query(query, [
                    farm.farm_id,
                    farm.farm_name,
                    farm.timezone,
                    farm.timezone_offset
                ]);
            }

            await client.query('COMMIT');
            logger.info(`Successfully synced ${farms.length} farms from Neo4j to support.farms table`);

        } catch (error) {
            await client.query('ROLLBACK');
            logger.error('Error syncing farms to PostgreSQL:', error);
            throw error;
        } finally {
            client.release();
        }

    } catch (error) {
        logger.error('Error querying Neo4j:', error);
        throw error;
    } finally {
        await session.close();
        await driver.close();
        process.exit(0);
    }
}

// syncFarms();
