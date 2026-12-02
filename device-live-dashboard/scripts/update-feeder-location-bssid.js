/**
 * update-feeder-location-bssid.js
 *
 * Sets FeederLocation.bssid in Neo4j from the defaultBSSID of the last feeder
 * packet (iot-feeder, Elasticsearch) that carries one, per feederLocationId.
 * The bssid is returned in getconfiguration and is part of the config version.
 *
 * Usage:
 *   node scripts/update-feeder-location-bssid.js
 *   node scripts/update-feeder-location-bssid.js --dry-run
 *
 * Options:
 *   --dry-run   print the changes, don't write to Neo4j
 */

import 'dotenv/config';
import { getDataFromELK } from '../interfaces/elk.js';
import { driver } from '../interfaces/db/neo4j_context.js';

const args = Object.fromEntries(
    process.argv.slice(2).map(arg => {
        const [key, value] = arg.replace(/^--/, '').split('=');
        return [key, value === undefined ? true : value];
    })
);

const DRY_RUN = Boolean(args['dry-run']);
const FEEDER_INDEX = 'iot-feeder';
const BATCH_SIZE = 500;

const getFeederLocations = async () => {
    const session = driver.session();
    try {
        const query = `
            MATCH (fl:FeederLocation)<-[:POND_CONTAINS]-(:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
            RETURN DISTINCT fl.id AS feederLocationId, coalesce(fl.bssid, "") AS bssid, frm.name AS farmName
            UNION
            MATCH (fl:FeederLocation)<-[:ZONE_CONTAINS]-(:Zone)<-[:POND_CONTAINS]-(:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
            RETURN DISTINCT fl.id AS feederLocationId, coalesce(fl.bssid, "") AS bssid, frm.name AS farmName
        `;
        const result = await session.run(query);
        return result.records.map(r => ({
            feederLocationId: r.get('feederLocationId'),
            bssid: r.get('bssid'),
            farmName: r.get('farmName')
        }));
    } finally {
        await session.close();
    }
};

// Last iot-feeder packet with a non-empty defaultBSSID per feederLocationId, batch-wise.
// collapse keeps the newest hit (sort epoch desc) of each feederLocationId.
const getLastDefaultBssids = async (feederLocationIds) => {
    const lastBssids = new Map();
    for (let i = 0; i < feederLocationIds.length; i += BATCH_SIZE) {
        const batch = feederLocationIds.slice(i, i + BATCH_SIZE);
        const body = {
            size: batch.length,
            _source: ['feederLocationId', 'defaultBSSID', 'epoch'],
            query: {
                bool: {
                    filter: [
                        { terms: { feederLocationId: batch } },
                        { exists: { field: 'defaultBSSID' } }
                    ],
                    must_not: [{ term: { defaultBSSID: '' } }]
                }
            },
            collapse: { field: 'feederLocationId' },
            sort: [{ epoch: 'desc' }]
        };
        const result = await getDataFromELK(FEEDER_INDEX, JSON.stringify(body));
        if (result.error) {
            throw new Error(`ELK search failed: ${JSON.stringify(result.error)}`);
        }
        for (const hit of result.hits?.hits || []) {
            const { feederLocationId, defaultBSSID, epoch } = hit._source;
            lastBssids.set(feederLocationId, { feederLocationId, defaultBSSID, epoch });
        }
        console.log(`[update-bssid] ELK batch ${i / BATCH_SIZE + 1}: ${batch.length} location(s)`);
    }
    return lastBssids;
};

const updateBssids = async (updates) => {
    const session = driver.session();
    try {
        const result = await session.run(
            `UNWIND $updates AS u
             MATCH (fl:FeederLocation {id: u.feederLocationId})
             SET fl.bssid = u.bssid
             RETURN count(fl) AS updated`,
            { updates }
        );
        return result.records[0].get('updated');
    } finally {
        await session.close();
    }
};

const main = async () => {
    console.log(`[update-bssid] dryRun=${DRY_RUN}`);

    const locations = await getFeederLocations();
    console.log(`[update-bssid] ${locations.length} feeder location(s) in Neo4j`);
    if (!locations.length) return;

    const lastBssids = await getLastDefaultBssids(locations.map(l => l.feederLocationId));
    console.log(`[update-bssid] ${lastBssids.size} location(s) have a packet with defaultBSSID`);

    const updates = [];
    let unchanged = 0;
    for (const loc of locations) {
        const last = lastBssids.get(loc.feederLocationId);
        if (!last) continue;
        if (last.defaultBSSID === loc.bssid) {
            unchanged++;
            continue;
        }
        updates.push({ feederLocationId: loc.feederLocationId, bssid: last.defaultBSSID });
        console.log(`  ${loc.farmName} | ${loc.feederLocationId}: "${loc.bssid}" -> "${last.defaultBSSID}" (epoch ${last.epoch})`);
    }

    const noPacket = locations.length - lastBssids.size;
    console.log(`[update-bssid] to update=${updates.length} unchanged=${unchanged} no packet=${noPacket}`);

    if (DRY_RUN || !updates.length) return;

    const updated = await updateBssids(updates);
    console.log(`[update-bssid] updated ${updated} FeederLocation node(s)`);
};

// main()
//     .catch(err => {
//         console.error('[update-bssid] Failed:', err);
//         process.exitCode = 1;
//     })
//     .finally(async () => {
//         await driver.close();
//     });
