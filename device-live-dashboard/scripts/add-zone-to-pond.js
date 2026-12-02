import neo4j from "neo4j-driver";
import { nanoid } from "nanoid";
import { config } from "dotenv";
config();

const pondId = process.argv[2];

if (!pondId) {
    console.error("Usage: node add-zone-to-pond.js <pondId>");
    process.exit(1);
}

const driver = neo4j.driver(
    process.env.NEO_HOST || "bolt://localhost:7687",
    neo4j.auth.basic(process.env.NEO_HOST_USER || "neo4j", process.env.NEO_HOST_PASSWORD || "123123123"),
    { disableLosslessIntegers: true }
);

async function addZoneToPond() {
    const session = driver.session();

    try {
        console.log(`Starting zone creation for pond: ${pondId}\n`);

        // Step 1: Verify the pond exists
        const pondResult = await session.run(`
            MATCH (p:Pond {id: $pondId})
            RETURN p.id as pondId, p.name as pondName
        `, { pondId });

        if (pondResult.records.length === 0) {
            console.error(`❌ Pond with ID "${pondId}" not found.`);
            process.exit(1);
        }

        const pondName = pondResult.records[0].get('pondName');
        console.log(`Found Pond: ${pondName} (ID: ${pondId})`);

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

        // Step 6: Verify the new structure
        console.log('\n=== Verification ===');
        const verifyResult = await session.run(`
            MATCH (p:Pond {id: $pondId})-[:POND_CONTAINS]->(z:Zone)-[:ZONE_CONTAINS]->(n)
            RETURN p.name as pond, z.name as zone, count(n) as nodeCount
        `, { pondId });

        console.log('\nNew Structure Summary:');
        for (const record of verifyResult.records) {
            console.log(`Pond ${record.get('pond')} -> Zone ${record.get('zone')} -> ${record.get('nodeCount')} nodes`);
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
addZoneToPond()
    .then(() => {
        console.log('\nScript finished.');
        process.exit(0);
    })
    .catch((error) => {
        console.error('Script failed:', error);
        process.exit(1);
    });
