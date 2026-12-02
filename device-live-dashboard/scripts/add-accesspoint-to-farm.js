import neo4j from "neo4j-driver";
import { randomUUID } from "crypto";
import { config } from "dotenv";
config();

// Container node "Access Points" (created directly in the DB)
const ACCESS_POINTS_ID = "f62257c2-86c2-4958-ad96-6942215c8c6b";

// Access point readings from feeder_readings CSV: [router_mac, wifi_ssid]
const ACCESS_POINTS = [
    ["16:CE:2D:4A:27:3C", "Nextaqua_EAP110"],
    ["2A:11:F2:E0:98:14", ""],
    ["30:CB:C7:29:B7:A0", "PUNA2_TRG"],
    ["30:CB:C7:35:5C:D0", "PUNA2_TRG"],
    ["30:CB:C7:35:6B:50", "PUNA2_TRG"],
    ["30:CB:C7:35:71:30", "PUNA2_TRG"],
    ["30:CB:C7:35:72:60", "PUNA2_TRG"],
    ["30:CB:C7:35:72:80", "PUNA2_TRG"],
    ["30:CB:C7:35:74:00", "PUNA2_TRG"],
    ["30:CB:C7:35:75:30", "PUNA2_TRG"],
    ["30:CB:C7:35:77:20", "PUNA2_TRG"],
    ["4A:AB:DD:54:DE:D4", "PUNA2_SECT1"],
    ["4A:AB:DD:84:DE:D4", "PUNA2_SECT1"],
    ["56:50:AD:AF:8C:C8", "PUNA2_SECT1"],
    ["66:CB:15:D7:A0:7E", "PUNA2_SECT1"],
    ["6A:65:45:08:F6:68", "PUNA2_TRG"],
    ["72:E3:BD:48:6B:A7", "PUNA2_SECT1"],
    ["7A:FF:34:8C:52:61", "PUNA2_SECT1"],
    ["82:56:63:6B:1E:D2", "PUNA2_SECT1"],
    ["86:24:99:24:E4:A0", "PUNA2_SECT1"],
    ["92:7D:40:73:89:92", "Nextaqua_EAP110"],
    ["92:86:9D:3F:55:C2", "PUNA2_SECT1"],
    ["AA:96:5E:69:C4:A0", "Nextaqua_EAP110"],
    ["AE:71:C1:53:4F:36", "PUNA2_TRG"],
    ["BC:A9:93:3D:0D:F0", "PUNA2_SECT1"],
    ["BC:A9:93:3D:0F:40", "PUNA2_SECT1"],
    ["BC:A9:93:3D:0F:A0", "PUNA2_SECT1"],
    ["BC:A9:93:3D:0F:E0", "PUNA2_SECT1"],
    ["BC:A9:93:3D:11:30", "PUNA2_SECT1"],
    ["BC:A9:93:3D:17:60", "PUNA2_SECT1"],
    ["BC:A9:93:3D:61:E0", "PUNA2_SECT1"],
    ["BC:A9:93:78:47:A0", "PUNA2_TRG"],
    ["BC:A9:93:78:4B:30", "PUNA2_TRG"],
    ["BC:A9:93:78:4B:B0", "PUNA2_TRG"],
    ["BC:A9:93:78:4D:00", "PUNA2_TRG"],
    ["BC:A9:93:78:4E:60", "PUNA2_TRG"],
    ["BC:A9:93:78:4E:A0", "PUNA2_TRG"],
    ["BC:A9:93:78:4F:20", "PUNA2_TRG"],
    ["BC:A9:93:78:4F:40", "PUNA2_TRG"],
    ["BC:A9:93:78:54:D0", "PUNA2_TRG"],
    ["BC:E6:7C:4F:C2:20", "PUNA2_TRG"],
    ["BC:E6:7C:4F:D2:50", "PUNA2_TRG"],
    ["BC:E6:7C:4F:D5:80", "PUNA2_TRG"],
    ["BC:E6:7C:4F:D8:40", "PUNA2_TRG"],
    ["BC:E6:7C:4F:D9:20", "PUNA2_TRG"],
    ["BC:E6:7C:4F:DC:70", "PUNA2_TRG"],
    ["BC:E6:7C:4F:DC:A0", "PUNA2_TRG"],
    ["BC:E6:7C:4F:E0:80", "PUNA2_TRG"],
    ["BC:E6:7C:4F:E1:E0", "PUNA2_TRG"],
    ["BC:E6:7C:4F:E2:60", "PUNA2_TRG"],
    ["C6:40:18:06:3B:93", "Nextaqua_EAP110"],
    ["CA:1D:4A:26:D1:B8", "PUNA2_SECT1"],
    ["D6:56:42:39:F4:FF", "Nextaqua_EAP110"],
    ["E6:53:7F:16:E4:68", "PUNA2_SECT1"],
    ["EA:77:D0:0E:81:97", ""],
    ["EE:B3:70:A1:03:52", "PUNA2_TRG"],
    ["EE:B3:70:A1:40:EF", "PUNA2_TRG"],
    ["F2:B3:70:A1:01:F4", "PUNA2_TRG"],
    ["F2:B3:70:A1:3C:A8", "PUNA2_TRG"],
    ["FA:C6:CA:CF:BA:E5", "Nextaqua_EAP110"],
    ["FC:11:65:A2:05:B0", "PUNA2_SECT1"],
    ["FC:11:65:A2:15:E0", "PUNA2_SECT1"],
    ["FC:11:65:A2:17:A0", "PUNA2_SECT1"],
    ["FC:11:65:A2:1B:70", "PUNA2_SECT1"],
    ["FC:11:65:A2:1B:90", "PUNA2_SECT1"],
    ["FC:11:65:A2:1B:A0", "PUNA2_SECT1"],
    ["FC:11:65:A2:1B:E0", "PUNA2_SECT1"],
    ["FC:11:65:A2:1D:E0", "PUNA2_SECT1"],
    ["FC:11:65:A2:23:C0", "PUNA2_SECT1"],
    ["FC:11:65:A2:25:D0", "PUNA2_SECT1"],
    ["FC:11:65:A2:2B:80", "PUNA2_SECT1"],
    ["FC:11:65:A2:3D:E0", "PUNA2_SECT1"],
    ["FC:11:65:A2:BD:60", "PUNA2_SECT1"],
    ["FC:11:65:A2:C3:80", "PUNA2_SECT1"],
    ["FC:11:65:A2:C7:70", "PUNA2_SECT1"],
    ["FC:11:65:A2:F9:70", "PUNA2_SECT1"],
    ["FC:11:65:A2:FB:A0", "PUNA2_SECT1"],
    ["FC:11:65:A3:01:50", "PUNA2_SECT1"],
    ["FC:11:65:A3:01:F0", "PUNA2_SECT1"],
    ["FC:11:65:A3:07:50", "PUNA2_TRG"],
    ["FC:11:65:A3:1B:E0", "PUNA2_SECT1"],
    ["FC:11:65:A3:25:80", "PUNA2_SECT1"],
    ["FC:11:65:A3:85:E0", "PUNA2_SECT1"],
    ["FC:11:65:A3:87:10", "PUNA2_SECT1"],
    ["FC:11:65:A3:87:50", "PUNA2_SECT1"],
    ["FC:11:65:A3:DF:10", "PUNA2_SECT1"],
    ["FE:BE:3D:40:E7:3A", "PUNA2_SECT1"],
].map(([routerMac, wifiSsid], i) => ({ id: randomUUID(), name: `AP${i + 1}`, routerMac, wifiSsid }));

const driver = neo4j.driver(
    process.env.NEO_HOST || "bolt://localhost:7687",
    neo4j.auth.basic(process.env.NEO_HOST_USER || "neo4j", process.env.NEO_HOST_PASSWORD || "123123123"),
    { disableLosslessIntegers: true }
);

async function addAccessPoints() {
    const session = driver.session();

    try {
        // Step 1: Verify the "Access Points" container node exists
        const containerResult = await session.run(
            `MATCH (c:AccessPoints {id: $id}) RETURN c.id AS id, c.name AS name`,
            { id: ACCESS_POINTS_ID }
        );

        if (containerResult.records.length === 0) {
            console.error(`❌ "Access Points" node with id "${ACCESS_POINTS_ID}" not found.`);
            process.exit(1);
        }
        console.log(`Found "Access Points" container (id: ${ACCESS_POINTS_ID})`);

        // Step 1b: Fix the Farm -> AccessPoints relationship: CONTAINS => FARM_CONTAINS
        const relFix = await session.run(
            `
            MATCH (f:Farm)-[r:CONTAINS]->(c:AccessPoints {id: $id})
            MERGE (f)-[:FARM_CONTAINS]->(c)
            DELETE r
            RETURN count(r) AS fixed
            `,
            { id: ACCESS_POINTS_ID }
        );
        const fixed = relFix.records[0].get("fixed");
        if (fixed > 0) {
            console.log(`  ✓ Replaced ${fixed} Farm-[:CONTAINS]->AccessPoints with [:FARM_CONTAINS]`);
        } else {
            console.log(`  • No Farm-[:CONTAINS]->AccessPoints relationship found to fix`);
        }

        // Step 1c: Wipe ALL existing children under this container (clean slate).
        // No label filter — clears both old `Access Point` (with space) and `AccessPoint` nodes.
        const wipe = await session.run(
            `
            MATCH (c:AccessPoints {id: $id})-[:ACCESS_POINTS_CONTAINS]->(a)
            DETACH DELETE a
            RETURN count(a) AS deleted
            `,
            { id: ACCESS_POINTS_ID }
        );
        const deleted = wipe.records[0].get("deleted");
        console.log(`  ✓ Deleted ${deleted} existing AccessPoint child node(s)`);

        console.log(`\nCreating ${ACCESS_POINTS.length} "Access Point" nodes...\n`);

        // Step 2: Create a new "Access Point" node per MAC and link it to the container
        const result = await session.run(
            `
            MATCH (c:AccessPoints {id: $id})
            UNWIND $accessPoints AS ap
            CREATE (a:AccessPoint {id: ap.id, name: ap.name, routerMac: ap.routerMac, wifiSsid: ap.wifiSsid})
            CREATE (c)-[:ACCESS_POINTS_CONTAINS]->(a)
            RETURN count(a) AS created
            `,
            { id: ACCESS_POINTS_ID, accessPoints: ACCESS_POINTS }
        );

        const created = result.records[0].get("created");
        console.log(`  ✓ Created ${created} "Access Point" nodes`);

        // Step 3: Verify
        const verify = await session.run(
            `
            MATCH (c:AccessPoints {id: $id})-[:ACCESS_POINTS_CONTAINS]->(a:AccessPoint)
            RETURN count(a) AS total
            `,
            { id: ACCESS_POINTS_ID }
        );
        console.log(`\n=== Verification ===`);
        console.log(`"Access Points" now contains ${verify.records[0].get("total")} "Access Point" nodes`);
        console.log("\n✅ Done.");
    } catch (error) {
        console.error("❌ Error:", error);
        throw error;
    } finally {
        await session.close();
        await driver.close();
    }
}

// addAccessPoints()
//     .then(() => process.exit(0))
//     .catch((error) => {
//         console.error("Script failed:", error);
//         process.exit(1);
//     });
