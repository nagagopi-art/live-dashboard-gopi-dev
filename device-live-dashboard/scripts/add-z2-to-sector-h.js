import neo4j from "neo4j-driver";
import { nanoid } from "nanoid";
import { config } from "dotenv";
config();

const driver = neo4j.driver(
    process.env.NEO_HOST || "bolt://localhost:7687",
    neo4j.auth.basic("neo4j", process.env.NEO_HOST_PASSWORD || "123123123"),
    { disableLosslessIntegers: true }
);

async function addZ2ToSectorH() {
    const session = driver.session();

    try {
        console.log('Starting Z2 zone creation for Sector H ponds...\n');

        // Step 1: Get all ponds H1-H12 with their Z1 zone
        const pondsResult = await session.run(`
            MATCH (s:Sector {name: "H"})-[:SECTOR_CONTAINS]->(p:Pond)-[:POND_CONTAINS]->(z:Zone {name: "Z1"})
            WHERE NOT p.name = "H12"
            RETURN p.id as pondId, p.name as pondName, z.id as z1Id
            ORDER BY p.name
        `);

        console.log(`Found ${pondsResult.records.length} ponds in Sector H with Z1\n`);

        for (const record of pondsResult.records) {
            const pondId = record.get('pondId');
            const pondName = record.get('pondName');
            const z1Id = record.get('z1Id');

            console.log(`Processing Pond: ${pondName} (ID: ${pondId})`);

            // Step 2: Create Zone Z2 for this pond
            const z2Id = nanoid();
            await session.run(`
                CREATE (z:Zone {id: $zoneId, name: "Z2"})
                RETURN z
            `, {
                zoneId: z2Id
            });

            console.log(`  ✓ Created Zone Z2 (ID: ${z2Id})`);

            // Step 3: Link Pond to Z2
            await session.run(`
                MATCH (p:Pond {id: $pondId})
                MATCH (z:Zone {id: $zoneId})
                MERGE (p)-[:POND_CONTAINS]->(z)
            `, {
                pondId: pondId,
                zoneId: z2Id
            });

            console.log(`  ✓ Linked Pond ${pondName} to Zone Z2`);

            // Step 4: Detach FL4, FL5, FL6 from Z1 and attach to Z2
            const moveResult = await session.run(`
                MATCH (z1:Zone {id: $z1Id})-[r:ZONE_CONTAINS]->(f:FeederLocation)
                WHERE f.name IN ["FL4", "FL5", "FL6"]
                MATCH (z2:Zone {id: $z2Id})
                DELETE r
                MERGE (z2)-[:ZONE_CONTAINS]->(f)
                RETURN f.name as flName
            `, {
                z1Id: z1Id,
                z2Id: z2Id
            });

            const movedFLs = moveResult.records.map(r => r.get('flName'));
            console.log(`  ✓ Moved ${movedFLs.length} feeder locations to Z2: ${movedFLs.join(', ')}`);
            console.log('');
        }

        // Step 5: Verify the new structure
        console.log('\n=== Verification ===');
        const verifyResult = await session.run(`
            MATCH (s:Sector {name: "H"})-[:SECTOR_CONTAINS]->(p:Pond)-[:POND_CONTAINS]->(z:Zone)-[:ZONE_CONTAINS]->(f:FeederLocation)
            RETURN p.name as pond, z.name as zone, collect(f.name) as feeders
            ORDER BY p.name, z.name
        `);

        console.log('\nNew Structure Summary:');
        for (const record of verifyResult.records) {
            console.log(`Pond ${record.get('pond')} -> Zone ${record.get('zone')} -> Feeders: ${record.get('feeders').join(', ')}`);
        }

        console.log('\n✅ Z2 zone creation completed successfully!');

    } catch (error) {
        console.error('❌ Error during Z2 zone creation:', error);
        throw error;
    } finally {
        await session.close();
        await driver.close();
    }
}

// addZ2ToSectorH()
//     .then(() => {
//         console.log('\nScript finished.');
//         process.exit(0);
//     })
//     .catch((error) => {
//         console.error('Script failed:', error);
//         process.exit(1);
//     });
