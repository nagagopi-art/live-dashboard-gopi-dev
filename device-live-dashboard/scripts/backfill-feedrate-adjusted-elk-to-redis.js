/**
 * scripts/backfill-feedrate-adjusted-elk-to-redis.js
 *
 * One-off backfill: scans the "iot-hydrophone-to-feeder-updates" Elasticsearch
 * index for packets where cycleType === 'calling_end' && feedrateAdjusted === true
 * (api/hydrophone-sensor.js:updateFeeder only calls saveFeedrateAdjustedToKV live,
 * going forward, for packets matching that condition) and pushes each one into
 * Redis via the same saveFeedrateAdjustedToKV() used by the live endpoint, so the
 * `feedrateAdjusted:*` KV keys reflect history that predates/missed the live write
 * (e.g. during a Redis outage, or packets sent before this capture was added).
 *
 * Only matches the current camelCase field name (feedrateAdjusted) -- packets
 * indexed before that field was renamed from feedrate_adjusted (see
 * api/hydrophone-sensor.js) are not picked up by this backfill.
 *
 * Each matching packet is enriched with farmId/farmName/pondId/pondName/zoneId
 * resolved from Neo4j by hydrophoneLocationId, mirroring the capturedHpConfig
 * lookup that updateFeeder does before calling saveFeedrateAdjustedToKV live.
 * saveFeedrateAdjustedToKV only overwrites a location's key if the packet's
 * epochTime is newer than what's already stored (see interfaces/kv.js), so this
 * is safe to re-run and cannot clobber a newer live reading with an older one.
 *
 * Usage:
 *   DRY_RUN=true  node scripts/backfill-feedrate-adjusted-elk-to-redis.js   (default: counts/logs only)
 *   DRY_RUN=false node scripts/backfill-feedrate-adjusted-elk-to-redis.js   (writes to Redis)
 *
 * Optional:
 *   BACKFILL_START / BACKFILL_END   ISO timestamps to bound the @timestamp range scanned (default: no bound)
 */

import 'dotenv/config';
import fetch from 'node-fetch';
import neo4j from 'neo4j-driver';
import { saveFeedrateAdjustedToKV } from '../interfaces/kv.js';

const ELK_HOST = process.env.ELK_HOST;
const ELK_AUTH = 'Basic ' + Buffer.from(`${process.env.ELK_USER}:${process.env.ELK_PASS}`).toString('base64');
const INDEX = 'iot-hydrophone-to-feeder-updates';
const PIT_KEEP = '2m';
const BATCH_SIZE = 500;

const DRY_RUN = process.env.DRY_RUN !== 'false';
const START_TIME = process.env.BACKFILL_START || null;
const END_TIME = process.env.BACKFILL_END || null;

if (!ELK_HOST || !process.env.ELK_USER || !process.env.ELK_PASS) {
    console.error('ELK_HOST / ELK_USER / ELK_PASS must be set in .env');
    process.exit(1);
}

const neo4jDriver = neo4j.driver(
    process.env.NEO_HOST || 'bolt://localhost:7687',
    neo4j.auth.basic(process.env.NEO_HOST_USER || 'neo4j', process.env.NEO_HOST_PASSWORD || '123123123'),
    { disableLosslessIntegers: true }
);

// ---------------------------------------------------------------------------
// ELK helpers
// ---------------------------------------------------------------------------
async function elkRequest(path, method = 'GET', body = null) {
    const opts = {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: ELK_AUTH },
    };
    if (body) opts.body = JSON.stringify(body);
    const res = await fetch(`${ELK_HOST}${path}`, opts);
    const json = await res.json();
    if (!res.ok) throw new Error(`ELK ${method} ${path} -> ${res.status}: ${JSON.stringify(json)}`);
    return json;
}

async function openPit() {
    const r = await elkRequest(`/${INDEX}/_pit?keep_alive=${PIT_KEEP}`, 'POST');
    return r.id;
}

async function closePit(pitId) {
    await elkRequest('/_pit', 'DELETE', { id: pitId }).catch(() => {});
}

function buildFilter() {
    const filter = [
        { term: { cycleType: 'calling_end' } },
        { term: { feedrateAdjusted: true } },
    ];
    if (START_TIME || END_TIME) {
        filter.push({
            range: {
                '@timestamp': {
                    ...(START_TIME && { gte: START_TIME }),
                    ...(END_TIME && { lte: END_TIME }),
                },
            },
        });
    }
    return filter;
}

/** Scroll through ALL matching docs using search_after + PIT. Yields batches of hits. */
async function* scrollMatchingPackets() {
    const pitId = await openPit();
    let searchAfter = null;
    let total = 0;

    try {
        while (true) {
            const query = {
                size: BATCH_SIZE,
                track_total_hits: false,
                query: { bool: { filter: buildFilter() } },
                sort: [{ '@timestamp': 'asc' }, { _shard_doc: 'asc' }],
                pit: { id: pitId, keep_alive: PIT_KEEP },
                ...(searchAfter ? { search_after: searchAfter } : {}),
            };

            const res = await elkRequest('/_search', 'POST', query);
            const hits = res.hits?.hits ?? [];
            if (!hits.length) break;

            total += hits.length;
            process.stdout.write(`\r  [ELK] fetched ${total} matching packets...`);

            yield hits.map((h) => h._source);
            searchAfter = hits[hits.length - 1].sort;
        }
    } finally {
        await closePit(pitId);
    }

    console.log(`\r  [ELK] fetched ${total} matching packets total.          `);
}

// ---------------------------------------------------------------------------
// Neo4j: batch-resolve farmId/farmName/pondId/pondName/zoneId per hydrophoneLocationId
// (same relationship chain as getHydrophoneFeedrDetailsByLocationIdFromDB in
// interfaces/db/hydrophone.js, trimmed to just the fields saveFeedrateAdjustedToKV needs)
// ---------------------------------------------------------------------------
async function getHpConfigsByLocationIds(hydrophoneLocationIds) {
    const session = neo4jDriver.session();
    try {
        const result = await session.run(
            `UNWIND $ids AS hid
             OPTIONAL MATCH (hpl:HydrophoneLocation {id: hid})<-[:ZONE_CONTAINS]-(z:Zone)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
             RETURN hid AS hydrophoneLocationId, frm.id AS farmId, frm.name AS farmName, p.id AS pondId, p.name AS pondName, z.id AS zoneId`,
            { ids: hydrophoneLocationIds }
        );
        const map = new Map();
        for (const record of result.records) {
            map.set(record.get('hydrophoneLocationId'), {
                farmId: record.get('farmId'),
                farmName: record.get('farmName'),
                pondId: record.get('pondId'),
                pondName: record.get('pondName'),
                zoneId: record.get('zoneId'),
            });
        }
        return map;
    } finally {
        await session.close();
    }
}

// ---------------------------------------------------------------------------
async function backfill() {
    console.log('=== feedrateAdjusted ELK -> Redis backfill ===');
    console.log(`    Mode   : ${DRY_RUN ? 'DRY RUN (no writes)' : 'LIVE (writing to Redis)'}`);
    console.log(`    Window : ${START_TIME || '(no lower bound)'} -> ${END_TIME || '(no upper bound)'}\n`);

    const packets = [];
    for await (const batch of scrollMatchingPackets()) {
        packets.push(...batch);
    }

    if (!packets.length) {
        console.log('No matching packets found.');
        return;
    }

    const uniqueLocationIds = [...new Set(packets.map((p) => p.hydrophoneLocationId).filter(Boolean))];
    console.log(`  Resolving farm/pond/zone for ${uniqueLocationIds.length} unique hydrophoneLocationId(s)...`);
    const hpConfigByLocationId = await getHpConfigsByLocationIds(uniqueLocationIds);

    let written = 0;
    let skippedNoLocationId = 0;

    for (const packet of packets) {
        const hydrophoneLocationId = packet.hydrophoneLocationId;
        if (!hydrophoneLocationId || !hydrophoneLocationId.trim()) {
            skippedNoLocationId++;
            continue;
        }
        const hpConfig = hpConfigByLocationId.get(hydrophoneLocationId);

        const enriched = {
            ...packet,
            hydrophoneLocationId,
            epochTime: packet.epochTime || packet.epoch,
            farmId: hpConfig?.farmId,
            farmName: hpConfig?.farmName,
            pondId: hpConfig?.pondId,
            pondName: hpConfig?.pondName,
            zoneId: hpConfig?.zoneId,
        };

        if (DRY_RUN) {
            written++;
            continue;
        }

        await saveFeedrateAdjustedToKV(enriched);
        written++;
    }

    console.log(`\nDone: ${written} packet(s) ${DRY_RUN ? 'would be written (dry run)' : 'written to Redis'}, ${skippedNoLocationId} skipped (missing hydrophoneLocationId), of ${packets.length} fetched.`);
}

// backfill()
//     .catch((err) => {
//         console.error('\nBackfill failed:', err.message);
//         console.error(err);
//         process.exitCode = 1;
//     })
//     .finally(async () => {
//         await neo4jDriver.close();
//         process.exit(process.exitCode || 0);
//     });
