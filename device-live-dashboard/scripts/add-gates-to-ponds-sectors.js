import neo4j from 'neo4j-driver';
import { nanoid } from 'nanoid';
import { config } from "dotenv";
config();

const driver = neo4j.driver(process.env.NEO_HOST || "bolt://localhost:7687", neo4j.auth.basic(process.env.NEO_HOST_USER || "neo4j", process.env.NEO_HOST_PASSWORD || "123123123"), { disableLosslessIntegers: true });

async function addGatesToPondsAndSectors() {
    const session = driver.session();

    try {
        // Get all Pond nodes
        const pondsResult = await session.run('MATCH (p:Pond) RETURN p.id AS id, p.name AS name');
        const ponds = pondsResult.records.map(record => ({
            id: record.get('id'),
            name: record.get('name')
        }));

        console.log(`Found ${ponds.length} ponds`);

        // Get all Sector nodes
        const sectorsResult = await session.run('MATCH (s:Sector) RETURN s.id AS id, s.name AS name');
        const sectors = sectorsResult.records.map(record => ({
            id: record.get('id'),
            name: record.get('name')
        }));

        console.log(`Found ${sectors.length} sectors`);

        // For each pond, create Inlet and Outlet Gates
        for (const pond of ponds) {
            const inletId = nanoid();
            const outletId = nanoid();

            // Create Inlet Gate
            await session.run(`
                MERGE (g:Gate {id: $id, type: "Inlet", name: $name})
                MERGE (p:Pond {id: $parentId})
                MERGE (p)-[:CONTAINS]->(g)
            `, {
                id: inletId,
                name: `${pond.name} Inlet Gate`,
                parentId: pond.id
            });

            // Create Outlet Gate
            await session.run(`
                MERGE (g:Gate {id: $id, type: "Outlet", name: $name})
                MERGE (p:Pond {id: $parentId})
                MERGE (p)-[:CONTAINS]->(g)
            `, {
                id: outletId,
                name: `${pond.name} Outlet Gate`,
                parentId: pond.id
            });

            console.log(`Added Inlet and Outlet Gates to Pond: ${pond.name}`);
        }

        // For each sector, create Inlet and Outlet Gates
        for (const sector of sectors) {
            const inletId = nanoid();
            const outletId = nanoid();

            // Create Inlet Gate
            await session.run(`
                MERGE (g:Gate {id: $id, type: "Inlet", name: $name})
                MERGE (s:Sector {id: $parentId})
                MERGE (s)-[:CONTAINS]->(g)
            `, {
                id: inletId,
                name: `${sector.name} Inlet Gate`,
                parentId: sector.id
            });

            // Create Outlet Gate
            await session.run(`
                MERGE (g:Gate {id: $id, type: "Outlet", name: $name})
                MERGE (s:Sector {id: $parentId})
                MERGE (s)-[:CONTAINS]->(g)
            `, {
                id: outletId,
                name: `${sector.name} Outlet Gate`,
                parentId: sector.id
            });

            console.log(`Added Inlet and Outlet Gates to Sector: ${sector.name}`);
        }

        console.log('Script completed successfully');

    } catch (error) {
        console.error('Error:', error);
    } finally {
        await session.close();
        await driver.close();
    }
}

// addGatesToPondsAndSectors();
