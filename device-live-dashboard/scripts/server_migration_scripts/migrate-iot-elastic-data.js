/**
 * migrate-iot-elastic-data.js
 *
 * Migrates Elasticsearch documents for MIGRATION_FARM_ID from the nextvue
 * production ES cluster (SOURCE) to the omarsa ES cluster (DESTINATION),
 * using the Scroll + Bulk API.
 *
 * Indexes migrated (set INDEXES env var to override):
 *   iot-feeder, iot-hydrophone-to-feeder-updates, iot-device-logs
 *
 *   iot-feeder / iot-device-logs documents carry a farmId field, so those are
 *   filtered with a straight `term: { farmId }`.
 *   iot-hydrophone-to-feeder-updates documents only carry hydrophoneLocationId
 *   (no farmId), so that index is filtered with `terms: { hydrophoneLocationId }`
 *   using the ids resolved from source Neo4j for MIGRATION_FARM_ID.
 *
 * All values loaded from .env — just run:
 *   node scripts/server_migration_scripts/migrate-iot-elastic-data.js
 *
 * Override indexes:
 *   INDEXES=iot-feeder,iot-device-logs node scripts/server_migration_scripts/migrate-iot-elastic-data.js
 */

import 'dotenv/config';
import fetch from 'node-fetch';
import neo4j from 'neo4j-driver';

// ---------------------------------------------------------------------------
// Config — loaded from .env
// ---------------------------------------------------------------------------
const FARM_ID = process.env.MIGRATION_FARM_ID;

if (!FARM_ID) {
    console.error('ERROR: MIGRATION_FARM_ID is not set in .env');
    process.exit(1);
}

const SOURCE_ELK_HOST = process.env.SOURCE_ELK_HOST;
const DEST_ELK_HOST   = process.env.DEST_ELK_HOST;

if (!SOURCE_ELK_HOST || !DEST_ELK_HOST) {
    console.error('ERROR: SOURCE_ELK_HOST / DEST_ELK_HOST must be set in .env');
    process.exit(1);
}

const SOURCE_ELK_USER = process.env.SOURCE_ELK_USER || process.env.ELK_USER;
const SOURCE_ELK_PASS = process.env.SOURCE_ELK_PASS || process.env.ELK_PASS;
const DEST_ELK_USER   = process.env.DEST_ELK_USER || process.env.ELK_USER;
const DEST_ELK_PASS   = process.env.DEST_ELK_PASS || process.env.ELK_PASS;

const neoHost     = process.env.SOURCE_NEO_HOST;
const neoUser     = process.env.SOURCE_NEO_USER;
const neoPassword = process.env.SOURCE_NEO_PASSWORD;

const SCROLL_TTL = '5m';
const BATCH_SIZE = 1000;

// Index whose documents are keyed by hydrophoneLocationId rather than farmId.
const HYDROPHONE_LOCATION_INDEX = 'iot-hydrophone-to-feeder-updates';

const INDEXES = [
    'iot-feeder',
    HYDROPHONE_LOCATION_INDEX,
    'iot-device-logs',
];

// ---------------------------------------------------------------------------
// Auth helpers
// ---------------------------------------------------------------------------
function basicAuth(user, pass) {
    return 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');
}

const SRC_AUTH  = basicAuth(SOURCE_ELK_USER, SOURCE_ELK_PASS);
const DEST_AUTH = basicAuth(DEST_ELK_USER, DEST_ELK_PASS);

// ---------------------------------------------------------------------------
// Source Neo4j: hydrophoneLocationIds for the farm
//   iot-hydrophone-to-feeder-updates documents don't carry farmId, only
//   hydrophoneLocationId, so that index has to be filtered by location ids
//   resolved from the graph instead.
// ---------------------------------------------------------------------------
async function getHydrophoneLocationIdsFromNeo4j(farmId) {
    const driver = neo4j.driver(neoHost, neo4j.auth.basic(neoUser, neoPassword), {
        disableLosslessIntegers: true,
    });
    const session = driver.session();
    try {
        const result = await session.run(
            `MATCH (frm:Farm {id: $farmId})-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(:Pond)
                    -[:POND_CONTAINS]->(:Zone)-[:ZONE_CONTAINS]->(hpl:HydrophoneLocation)
             RETURN collect(DISTINCT hpl.id) AS hydrophoneLocationIds`,
            { farmId }
        );
        const ids = result.records[0]?.get('hydrophoneLocationIds') ?? [];
        return ids.filter(Boolean);
    } finally {
        await session.close();
        await driver.close();
    }
}

// ---------------------------------------------------------------------------
// Builds the ES filter for a given index.
// ---------------------------------------------------------------------------
function buildFilter(index, { farmId, hydrophoneLocationIds }) {
    if (index === HYDROPHONE_LOCATION_INDEX) {
        return { terms: { hydrophoneLocationId: hydrophoneLocationIds } };
    }
    return { term: { farmId } };
}

// ---------------------------------------------------------------------------
// Source ES: scroll
// ---------------------------------------------------------------------------
async function startScroll(index, filter) {
    const url = `${SOURCE_ELK_HOST}/${index}/_search?scroll=${SCROLL_TTL}`;
    const body = JSON.stringify({
        size: BATCH_SIZE,
        query: {
            bool: {
                filter: [filter]
            }
        },
        sort: [{ '@timestamp': 'asc' }],
    });

    const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: SRC_AUTH },
        body,
    });

    if (!res.ok) {
        const text = await res.text();
        throw new Error(`Scroll init failed for ${index}: ${res.status} ${text}`);
    }
    return res.json();
}

async function continueScroll(scrollId) {
    const res = await fetch(`${SOURCE_ELK_HOST}/_search/scroll`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: SRC_AUTH },
        body: JSON.stringify({ scroll: SCROLL_TTL, scroll_id: scrollId }),
    });

    if (!res.ok) {
        const text = await res.text();
        throw new Error(`Scroll continue failed: ${res.status} ${text}`);
    }
    return res.json();
}

async function clearScroll(scrollId) {
    try {
        await fetch(`${SOURCE_ELK_HOST}/_search/scroll`, {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json', Authorization: SRC_AUTH },
            body: JSON.stringify({ scroll_id: scrollId }),
        });
    } catch {
        // best-effort cleanup
    }
}

// ---------------------------------------------------------------------------
// Destination ES: bulk index
//   Reuses the source document's _id so re-runs overwrite rather than
//   duplicate.
// ---------------------------------------------------------------------------
async function bulkIndex(index, hits) {
    if (!hits.length) return { indexed: 0, errors: 0 };

    const lines = [];
    for (const hit of hits) {
        lines.push(JSON.stringify({ index: { _index: index, _id: hit._id } }));
        lines.push(JSON.stringify(hit._source));
    }
    const body = lines.join('\n') + '\n';

    const res = await fetch(`${DEST_ELK_HOST}/_bulk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-ndjson', Authorization: DEST_AUTH },
        body,
    });

    if (!res.ok) {
        const text = await res.text();
        throw new Error(`Bulk index failed for ${index}: ${res.status} ${text}`);
    }

    const data = await res.json();
    let errors = 0;
    if (data.errors) {
        for (const item of data.items) {
            const op = item.index || item.create;
            if (op && op.error) {
                errors++;
                if (errors <= 3) {
                    console.error(`  [bulk error] ${JSON.stringify(op.error)}`);
                }
            }
        }
    }
    return { indexed: hits.length - errors, errors };
}

// ---------------------------------------------------------------------------
// Migrate a single index for the given farmId
// ---------------------------------------------------------------------------
async function migrateIndex(index, ids) {
    console.log(`\n  Migrating index: ${index}`);

    if (index === HYDROPHONE_LOCATION_INDEX && !ids.hydrophoneLocationIds.length) {
        console.log(`  [${index}] No hydrophoneLocationIds for farm — skipping.`);
        return { totalIndexed: 0, totalErrors: 0 };
    }

    const filter = buildFilter(index, ids);

    let scrollId = null;
    let totalIndexed = 0;
    let totalErrors  = 0;
    let batchNum     = 0;

    try {
        let data = await startScroll(index, filter);
        scrollId = data._scroll_id;

        while (true) {
            const hits = data?.hits?.hits ?? [];
            if (!hits.length) break;

            batchNum++;
            const { indexed, errors } = await bulkIndex(index, hits);
            totalIndexed += indexed;
            totalErrors  += errors;

            process.stdout.write(
                `\r    batch ${batchNum} — scrolled ${hits.length}, indexed ${totalIndexed}, errors ${totalErrors}`
            );

            if (hits.length < BATCH_SIZE) break;

            data     = await continueScroll(scrollId);
            scrollId = data._scroll_id ?? scrollId;
        }

        console.log(
            `\r  [${index}] ✓ Done — ${totalIndexed} indexed, ${totalErrors} errors.        `
        );
    } finally {
        if (scrollId) await clearScroll(scrollId);
    }

    return { totalIndexed, totalErrors };
}

// ---------------------------------------------------------------------------
// Exported migration function
// ---------------------------------------------------------------------------
export async function migrateIotElasticData(farmId, indexes) {
    console.log('=== IoT Elasticsearch Data Migration ===');
    console.log(`    Farm ID : ${farmId}`);
    console.log(`    Source  : ${SOURCE_ELK_HOST}`);
    console.log(`    Dest    : ${DEST_ELK_HOST}`);
    console.log(`    Indexes : ${indexes.join(', ')}\n`);

    let hydrophoneLocationIds = [];
    if (indexes.includes(HYDROPHONE_LOCATION_INDEX)) {
        console.log('Fetching hydrophoneLocationIds from source Neo4j...');
        hydrophoneLocationIds = await getHydrophoneLocationIdsFromNeo4j(farmId);
        console.log(`  → ${hydrophoneLocationIds.length} hydrophone locations: ${hydrophoneLocationIds.join(', ')}\n`);
    }

    const summary = [];

    for (const index of indexes) {
        try {
            const result = await migrateIndex(index, { farmId, hydrophoneLocationIds });
            summary.push({ index, ...result, status: 'ok' });
        } catch (err) {
            console.error(`\n  [${index}] ERROR: ${err.message}`);
            summary.push({ index, totalIndexed: 0, totalErrors: 0, status: 'failed', error: err.message });
        }
    }

    console.log('\n=== Summary ===');
    for (const row of summary) {
        const tag = row.status === 'ok' ? '✓' : '✗';
        console.log(
            `  ${tag} ${row.index.padEnd(40)} indexed: ${String(row.totalIndexed).padStart(7)}, errors: ${String(row.totalErrors).padStart(5)}` +
            (row.error ? `  ERROR: ${row.error}` : '')
        );
    }

    const anyFailed = summary.some(r => r.status === 'failed');
    console.log(anyFailed ? '\n⚠️  Migration finished with errors.' : '\n✅ Migration completed successfully!');
    return !anyFailed;
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------
// migrateIotElasticData(FARM_ID, INDEXES)
//     .then(ok => process.exit(ok ? 0 : 1))
//     .catch(err => {
//         console.error('\n❌ Migration failed:', err.message);
//         console.error(err);
//         process.exit(1);
//     });
