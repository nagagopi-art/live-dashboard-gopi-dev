import neo4j from "neo4j-driver";
import { nanoid } from "nanoid";
import { config } from "dotenv";
config();

// Every pond gets one CheckTrays container with exactly 8 CheckTray children:
// one CT1 and one CT2 for each of these 4 locations.
const CHECKTRAY_TYPES = ["MIDDLE_CATWALK_1", "MIDDLE_CATWALK_2", "INLET", "OUTLET"];

const farmId = process.argv[2];

if (!farmId) {
    console.error("Usage: node add-checktrays-to-ponds.js <farmId>");
    process.exit(1);
}

const driver = neo4j.driver(
    process.env.NEO_HOST || "bolt://localhost:7687",
    neo4j.auth.basic(process.env.NEO_HOST_USER || "neo4j", process.env.NEO_HOST_PASSWORD || "123123123"),
    { disableLosslessIntegers: true }
);

function buildCheckTrays() {
    const trays = [];
    for (const type of CHECKTRAY_TYPES) {
        for (const ct of ["CT1", "CT2"]) {
            trays.push({ id: nanoid(), name: ct, type });
        }
    }
    return trays;
}

async function addCheckTraysToPonds() {
    const session = driver.session();

    try {
        console.log(`Starting CheckTrays creation for farm: ${farmId}\n`);

        // Step 1: Verify the farm exists
        const farmResult = await session.run(`
            MATCH (f:Farm {id: $farmId})
            RETURN f.name AS farmName
        `, { farmId });

        if (farmResult.records.length === 0) {
            console.error(`❌ Farm with ID "${farmId}" not found.`);
            process.exit(1);
        }
        console.log(`Found Farm: ${farmResult.records[0].get('farmName')}\n`);

        // Step 2: Get all ponds under this farm
        const pondsResult = await session.run(`
            MATCH (f:Farm {id: $farmId})-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
            RETURN p.id AS pondId, p.name AS pondName
            ORDER BY p.name
        `, { farmId });

        console.log(`Found ${pondsResult.records.length} ponds\n`);

        for (const record of pondsResult.records) {
            const pondId = record.get('pondId');
            const pondName = record.get('pondName');

            console.log(`Processing Pond: ${pondName} (ID: ${pondId})`);

            // Step 3: If a CheckTrays node already exists for this pond, delete
            // its CheckTray children (but keep the CheckTrays container itself).
            const existingResult = await session.run(`
                MATCH (p:Pond {id: $pondId})-[:POND_CONTAINS]->(ct:CheckTrays)
                RETURN ct.id AS checkTraysId
                LIMIT 1
            `, { pondId });

            let checkTraysId;
            if (existingResult.records.length > 0) {
                checkTraysId = existingResult.records[0].get('checkTraysId');

                const deleted = await session.run(`
                    MATCH (ct:CheckTrays {id: $checkTraysId})-[:CHECKTRAYS_CONTAINS]->(c:CheckTray)
                    DETACH DELETE c
                    RETURN count(c) AS deletedCount
                `, { checkTraysId });

                console.log(`  ✓ Found existing CheckTrays node, deleted ${deleted.records[0].get('deletedCount')} old CheckTray child(ren)`);
            } else {
                checkTraysId = nanoid();
                await session.run(`
                    MATCH (p:Pond {id: $pondId})
                    MERGE (ct:CheckTrays {id: $checkTraysId})
                    SET ct.name = 'CheckTrays'
                    MERGE (p)-[:POND_CONTAINS]->(ct)
                `, { pondId, checkTraysId });

                console.log(`  ✓ Created new CheckTrays node (ID: ${checkTraysId})`);
            }

            // Step 4: Create the 8 CheckTray children
            const checkTrays = buildCheckTrays();
            await session.run(`
                MATCH (ct:CheckTrays {id: $checkTraysId})
                UNWIND $checkTrays AS c
                CREATE (n:CheckTray {id: c.id, name: c.name, type: c.type})
                CREATE (ct)-[:CHECKTRAYS_CONTAINS]->(n)
            `, { checkTraysId, checkTrays });

            console.log(`  ✓ Created ${checkTrays.length} CheckTray nodes\n`);
        }

        // Step 5: Verify
        console.log('=== Verification ===');
        const verifyResult = await session.run(`
            MATCH (f:Farm {id: $farmId})-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)-[:POND_CONTAINS]->(:CheckTrays)-[:CHECKTRAYS_CONTAINS]->(c:CheckTray)
            RETURN p.name AS pond, count(c) AS trayCount
            ORDER BY p.name
        `, { farmId });

        for (const record of verifyResult.records) {
            console.log(`Pond ${record.get('pond')} -> ${record.get('trayCount')} CheckTray nodes`);
        }

        console.log('\n✅ CheckTrays creation completed successfully!');

    } catch (error) {
        console.error('❌ Error during CheckTrays creation:', error);
        throw error;
    } finally {
        await session.close();
        await driver.close();
    }
}

// addCheckTraysToPonds()
//     .then(() => {
//         console.log('\nScript finished.');
//         process.exit(0);
//     })
//     .catch((error) => {
//         console.error('Script failed:', error);
//         process.exit(1);
//     });
