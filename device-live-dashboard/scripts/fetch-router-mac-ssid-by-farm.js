/**
 * fetch-router-mac-ssid-by-farm.js
 *
 * 1. Fetches unique router_mac + wifi_ssid pairs for a given farm_id
 *    from iot.feeder_readings (Postgres), looking back 3 days.
 * 2. Ensures an AccessPoints node exists under the Farm (FARM_CONTAINS).
 * 3. Creates AccessPoint child nodes (ACCESSPOINTS_CONTAINS) for each pair,
 *    skipping ones that already exist by routerMac.
 *
 * Usage:
 *   node scripts/fetch-router-mac-ssid-by-farm.js
 *
 * Optional overrides:
 *   DAYS=7   (default: 3)
 */

import 'dotenv/config';
import { nanoid } from 'nanoid';
import { pool } from '../interfaces/db/db_context.js';
import { driver } from '../interfaces/db/neo4j_context.js';

const DAYS = parseInt(process.env.DAYS || '3', 10);

async function syncAccessPointsForFarm(farmId) {
    // ─── Step 1: Fetch unique pairs from Postgres ────────────────────────────
    const { rows } = await pool.query(
        `SELECT DISTINCT router_mac AS "routerMac", wifi_ssid AS "wifiSsid"
         FROM iot.feeder_readings
         WHERE farm_id = $1
           AND epoch_date >= NOW() - INTERVAL '${DAYS} days'
           AND router_mac <> ''
           AND wifi_ssid  <> ''
         ORDER BY router_mac, wifi_ssid`,
        [farmId]
    );

    console.log(`Fetched ${rows.length} unique routerMac+wifiSsid pair(s) from Postgres.`);
    if (!rows.length) {
        console.log('Nothing to sync.');
        return;
    }

    // ─── Step 2: Upsert into Neo4j ───────────────────────────────────────────
    const session = driver.session();
    try {
        // Fetch location from the Farm node
        const farmResult = await session.run(
            `MATCH (f:Farm {id: $farmId}) RETURN f.location AS location`,
            { farmId }
        );
        const location = farmResult.records[0]?.get('location') ?? null;
        console.log(`Farm location: ${location}`);

        // Ensure AccessPoints container node exists under the Farm
        await session.run(
            `MATCH (f:Farm {id: $farmId})
             MERGE (f)-[:FARM_CONTAINS]->(ap:AccessPoints {name: "Access Points"})
             ON CREATE SET ap.id = $id`,
            { farmId, id: nanoid() }
        );
        console.log('AccessPoints container node ensured.');

        // Create AccessPoint children, merging on routerMac
        const accessPoints = rows.map(({ routerMac, wifiSsid }, i) => ({
            id: nanoid(),
            routerMac,
            wifiSsid,
            name: `AP${i + 1}`,
            location
        }));

        const result = await session.run(
            `MATCH (f:Farm {id: $farmId})-[:FARM_CONTAINS]->(c:AccessPoints)
             UNWIND $accessPoints AS ap
             MERGE (c)-[:ACCESSPOINTS_CONTAINS]->(a:AccessPoint {routerMac: ap.routerMac})
             ON CREATE SET a.id = ap.id, a.wifiSsid = ap.wifiSsid, a.name = ap.name, a.location = ap.location
             ON MATCH  SET a.wifiSsid = ap.wifiSsid, a.name = ap.name, a.location = ap.location
             RETURN count(a) AS total`,
            { farmId, accessPoints }
        );

        const total = result.records[0].get('total');
        console.log(`AccessPoint nodes synced: ${total}`);
    } finally {
        await session.close();
    }

    pool.end();
    await driver.close();
    console.log('Done.');
}

// ─── Entrypoint ──────────────────────────────────────────────────────────────

const FARM_ID = 'lK9xpwQXfP4SRPAfIEy_5';

// syncAccessPointsForFarm(FARM_ID)
//     .then(() => process.exit(0))
//     .catch((err) => {
//         console.error(err);
//         process.exit(1);
//     });
