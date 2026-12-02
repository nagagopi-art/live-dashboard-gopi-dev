/**
 * clear-elk-indices.js
 *
 * Deletes all documents from one or more Elasticsearch indices using
 * _delete_by_query (index mapping is preserved).
 *
 * Usage:
 *   node scripts/clear-elk-indices.js                        # clears iot-feeder (default)
 *   node scripts/clear-elk-indices.js iot-do iot-starter     # clears named indices
 *   INDEXES=iot-feeder,iot-do node scripts/clear-elk-indices.js
 *
 * Env vars (same as other ELK scripts):
 *   ELK_HOST   — e.g. http://34.100.139.28:9200
 *   ELK_USER   — basic-auth username
 *   ELK_PASS   — basic-auth password
 */

import 'dotenv/config';
import fetch from 'node-fetch';

const ELK_HOST      = process.env.DEST_ELK_HOST;
const ELK_BASIC_AUTH = 'Basic ' + Buffer.from(`${process.env.ELK_USER}:${process.env.ELK_PASS}`).toString('base64');

if (!ELK_HOST) {
    console.error('ERROR: ELK_HOST env var is required.');
    process.exit(1);
}

// Resolve index list: CLI args > INDEXES env var > default
const cliIndexes = process.argv.slice(2).filter(a => !a.startsWith('--'));
const envIndexes  = process.env.INDEXES ? process.env.INDEXES.split(',').map(s => s.trim()) : [];
const INDEXES     = cliIndexes.length ? cliIndexes : envIndexes.length ? envIndexes : ['iot-feeder'];

async function getDocCount(index) {
    const res = await fetch(`${ELK_HOST}/${index}/_count`, {
        headers: { Authorization: ELK_BASIC_AUTH },
    });
    if (res.status === 404) return null; // index doesn't exist
    const data = await res.json();
    return data.count ?? 0;
}

async function clearIndex(index) {
    const before = await getDocCount(index);
    if (before === null) {
        console.log(`  [${index}] Index not found — skipping.`);
        return;
    }

    console.log(`  [${index}] ${before.toLocaleString()} documents — clearing...`);

    const res = await fetch(`${ELK_HOST}/${index}/_delete_by_query?conflicts=proceed&wait_for_completion=true`, {
        method: 'POST',
        body: JSON.stringify({ query: { match_all: {} } }),
        headers: {
            'Content-Type': 'application/json',
            Authorization: ELK_BASIC_AUTH,
        },
    });

    const data = await res.json();

    if (!res.ok) {
        console.error(`  [${index}] ERROR: ${JSON.stringify(data.error ?? data)}`);
        return;
    }

    console.log(`  [${index}] Deleted: ${(data.deleted ?? 0).toLocaleString()} | Failures: ${(data.failures ?? []).length}`);
}

async function main() {
    console.log(`ELK host : ${ELK_HOST}`);
    console.log(`Indices  : ${INDEXES.join(', ')}\n`);

    for (const index of INDEXES) {
        await clearIndex(index);
    }

    console.log('\nDone.');
}

// main().catch(err => {
//     console.error('Fatal:', err.message);
//     process.exit(1);
// });
