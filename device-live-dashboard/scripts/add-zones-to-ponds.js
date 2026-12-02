import neo4j from "neo4j-driver";
import { nanoid } from "nanoid";
import { config } from "dotenv";
config();

const driver = neo4j.driver(
    process.env.NEO_HOST || "bolt://localhost:7687",
    neo4j.auth.basic(process.env.NEO_HOST_USER || "neo4j", process.env.NEO_HOST_PASSWORD || "123123123"),
    { disableLosslessIntegers: true }
);

async function addZonesToPonds() {
    const session = driver.session();

    try {
        console.log('Starting zone creation process...\n');

        // Step 1: Get all ponds in Sector E
        const pondsResult = await session.run(`
            MATCH (s:Sector {id:$sectorId})-[:SECTOR_CONTAINS]->(p:Pond)
            RETURN p.id as pondId, p.name as pondName
            ORDER BY p.name
        `, {
            sectorId: 'DfMclzT7Yg9iz20h4Ee6_'
        });

        console.log(`Found ${pondsResult.records.length} ponds in Sector E\n`);

        for (const record of pondsResult.records) {
            const pondId = record.get('pondId');
            const pondName = record.get('pondName');

            console.log(`Processing Pond: ${pondName} (ID: ${pondId})`);

            // Step 2: Create Zone Z1 for this pond
            const zoneId = nanoid();
            await session.run(`
                MERGE (z:Zone {id: $zoneId})
                SET z.name = $zoneName
                RETURN z
            `, {
                zoneId: zoneId,
                zoneName: 'Z1'
            });

            console.log(`  ✓ Created Zone Z1 (ID: ${zoneId})`);

            // Step 3: Link Pond to Zone
            await session.run(`
                MATCH (p:Pond {id: $pondId})
                MATCH (z:Zone {id: $zoneId})
                MERGE (p)-[:POND_CONTAINS]->(z)
            `, {
                pondId: pondId,
                zoneId: zoneId
            });

            console.log(`  ✓ Linked Pond to Zone`);

            // Step 4: Get all nodes currently linked to this pond
            const nodesResult = await session.run(`
                MATCH (p:Pond {id: $pondId})-[:POND_CONTAINS]->(n)
                WHERE NOT n:Zone
                RETURN n, labels(n) as nodeLabels, id(n) as nodeInternalId
            `, {
                pondId: pondId
            });

            console.log(`  ✓ Found ${nodesResult.records.length} nodes to link to Zone`);

            // Step 5: Detach nodes from pond and link them to the zone
            if (nodesResult.records.length > 0) {
                await session.run(`
                    MATCH (p:Pond {id: $pondId})-[r:POND_CONTAINS]->(n)
                    WHERE NOT n:Zone
                    MATCH (z:Zone {id: $zoneId})
                    DELETE r
                    MERGE (z)-[:ZONE_CONTAINS]->(n)
                `, {
                    pondId: pondId,
                    zoneId: zoneId
                });

                console.log(`  ✓ Detached nodes from Pond and linked to Zone Z1`);
            }

            console.log('');
        }

        // Step 6: Verify the new structure
        console.log('\n=== Verification ===');
        const verifyResult = await session.run(`
            MATCH (s:Sector {name: "E"})-[:SECTOR_CONTAINS]->(p:Pond)-[:POND_CONTAINS]->(z:Zone)-[:ZONE_CONTAINS]->(n)
            RETURN s.name as sector, p.name as pond, z.name as zone, count(n) as nodeCount
            ORDER BY p.name
        `);

        console.log('\nNew Structure Summary:');
        for (const record of verifyResult.records) {
            console.log(`Sector ${record.get('sector')} -> Pond ${record.get('pond')} -> Zone ${record.get('zone')} -> ${record.get('nodeCount')} nodes`);
        }

        console.log('\n✅ Zone creation completed successfully!');

    } catch (error) {
        console.error('❌ Error during zone creation:', error);
        throw error;
    } finally {
        await session.close();
        await driver.close();
    }
}

// Run the script
addZonesToPonds()
    .then(() => {
        console.log('\nScript finished.');
        process.exit(0);
    })
    .catch((error) => {
        console.error('Script failed:', error);
        process.exit(1);
    });
