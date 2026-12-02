// Link every DASLocation to an AeratorLocation, following the same structure a
// StarterLocation uses:
//
//   (:Pond)-[:POND_CONTAINS]->(:Aerators)-[:AERATORS_CONTAINS]->(al:AeratorLocation {type:'DAS'})
//   (:Pond)-[:POND_CONTAINS]->(:DASLocation)-[:OPERATES]->(al)
//
// For each DASLocation that does not OPERATE an AeratorLocation yet, it creates
// one in the DAS's pond, exactly like createAeratorLocationToDB does
// (id = nanoid(), name, location, sequenceNumber, hp, createdAt) plus
// type = 'DAS', and links it with OPERATES. sequenceNumber is the next free
// number in the pond (after the starter aerators), so numbers stay unique per pond.
// DASLocations that already OPERATE an aerator only get type = 'DAS' set.
//
// Safe to re-run: linked DASLocations are skipped.
//
// Usage (from the repo root, uses NEO_HOST / NEO_HOST_USER / NEO_HOST_PASSWORD from .env):
//   node scripts/link-das-aerator-locations.js                     # dry run: report only, writes nothing
//   node scripts/link-das-aerator-locations.js --apply             # create + link DAS aerators
//   node scripts/link-das-aerator-locations.js --apply --backfill-starter-type
//                                                                  # also set type='STARTER' on starter-operated aerators
//   node scripts/link-das-aerator-locations.js --install-trigger   # install the APOC trigger
//                                                                  # (migrations/neo4j_aerator_type_trigger.cypher)
// Flags combine. Take a Neo4j backup first (scripts/neo4j-backup.sh).

import neo4j from "neo4j-driver";
import { nanoid } from "nanoid";
import { config } from "dotenv";
config();

const args = new Set(process.argv.slice(2));
const APPLY = args.has('--apply');
const BACKFILL_STARTER = args.has('--backfill-starter-type');
const INSTALL_TRIGGER = args.has('--install-trigger');
const DATABASE = process.env.NEO_DATABASE || 'neo4j';

const TRIGGER_NAME = 'setAeratorLocationType';
const TRIGGER_STATEMENT = `UNWIND $createdRelationships AS r
WITH startNode(r) AS loc, endNode(r) AS al, type(r) AS relType
WHERE relType = "OPERATES" AND al:AeratorLocation
SET al.type = CASE
    WHEN loc:DASLocation     THEN "DAS"
    WHEN loc:StarterLocation THEN "STARTER"
    ELSE al.type END`;

const driver = neo4j.driver(
    process.env.NEO_HOST || "bolt://localhost:7687",
    neo4j.auth.basic(process.env.NEO_HOST_USER || "neo4j", process.env.NEO_HOST_PASSWORD || "123123123"),
    { disableLosslessIntegers: true }
);

const mode = APPLY ? 'APPLY' : 'DRY RUN (nothing is written; pass --apply to write)';

const getServerVersion = async () => {
    const session = driver.session({ database: DATABASE, defaultAccessMode: neo4j.session.READ });
    try {
        const r = await session.run(`CALL dbms.components() YIELD name, versions RETURN name, versions[0] AS version`);
        const kernel = r.records.find(x => x.get('name') === 'Neo4j Kernel') || r.records[0];
        return kernel ? kernel.get('version') : 'unknown';
    } finally {
        await session.close();
    }
};

// Every DASLocation, its pond, and the aerator it already operates (if any)
const getDASLocations = async () => {
    const session = driver.session({ database: DATABASE, defaultAccessMode: neo4j.session.READ });
    try {
        const r = await session.run(`
            MATCH (d:DASLocation)
            OPTIONAL MATCH (p:Pond)-[:POND_CONTAINS]->(d)
            OPTIONAL MATCH (d)-[:HAS]->(das:DAS)
            OPTIONAL MATCH (d)-[:OPERATES]->(al:AeratorLocation)
            RETURN d.id AS dasLocationId, d.name AS dasLocationName,
                   collect(DISTINCT p.id) AS pondIds, head(collect(DISTINCT p.name)) AS pondName,
                   head(collect(DISTINCT das.deviceId)) AS deviceId,
                   collect(DISTINCT {id: al.id, type: al.type}) AS operated,
                   d.hp AS dasHp
            ORDER BY pondName, dasLocationName
        `);
        return r.records.map(x => ({
            dasLocationId: x.get('dasLocationId'),
            dasLocationName: x.get('dasLocationName'),
            pondIds: x.get('pondIds'),
            pondName: x.get('pondName'),
            deviceId: x.get('deviceId'),
            operated: x.get('operated').filter(o => o.id),
            dasHp: x.get('dasHp'),
        }));
    } finally {
        await session.close();
    }
};

// Next sequence number in a pond, across every AeratorLocation (starter and DAS)
const getNextSequenceNumber = async (tx, pondId) => {
    const r = await tx.run(`
        MATCH (p:Pond {id: $pondId})
        OPTIONAL MATCH (p)-[:POND_CONTAINS|ZONE_CONTAINS*1..2]->(:Aerators)-[:AERATORS_CONTAINS]->(al:AeratorLocation)
        RETURN coalesce(max(al.sequenceNumber), 0) + 1 AS next
    `, { pondId });
    return r.records[0].get('next');
};

// Create the AeratorLocation for one DASLocation, inside one transaction.
const linkOne = async (das) => {
    const pondId = das.pondIds[0];
    const session = driver.session({ database: DATABASE });
    try {
        return await session.executeWrite(async (tx) => {
            // Re-check inside the transaction so a re-run / concurrent run never double-links
            const already = await tx.run(`
                MATCH (d:DASLocation {id: $dasLocationId})-[:OPERATES]->(al:AeratorLocation)
                RETURN al.id AS id LIMIT 1
            `, { dasLocationId: das.dasLocationId });
            if (already.records.length) return { skipped: true, aeratorLocationId: already.records[0].get('id') };

            const sequenceNumber = await getNextSequenceNumber(tx, pondId);
            const aeratorLocationId = nanoid();
            // Use the pond's existing Aerators container (first one if several), else create
            // it -- the same container createAeratorLocationToDB uses. Works on Neo4j 4.x and 5.x.
            const r = await tx.run(`
                MATCH (p:Pond {id: $pondId})-[:POND_CONTAINS]->(d:DASLocation {id: $dasLocationId})
                OPTIONAL MATCH (p)-[:POND_CONTAINS]->(existing:Aerators)
                WITH p, d, count(existing) AS containers
                FOREACH (_ IN CASE WHEN containers = 0 THEN [1] ELSE [] END |
                    CREATE (p)-[:POND_CONTAINS]->(:Aerators))
                WITH p, d
                MATCH (p)-[:POND_CONTAINS]->(a:Aerators)
                WITH d, head(collect(a)) AS a
                CREATE (al:AeratorLocation {
                    id: $aeratorLocationId,
                    name: coalesce(d.name, 'DAS-' + toString($sequenceNumber)),
                    location: d.location,
                    sequenceNumber: $sequenceNumber,
                    hp: coalesce(d.hp, 0),
                    type: 'DAS',
                    createdAt: datetime()
                })
                CREATE (a)-[:AERATORS_CONTAINS]->(al)
                CREATE (d)-[:OPERATES]->(al)
                RETURN al.id AS id, al.name AS name, al.sequenceNumber AS seq, al.hp AS hp
            // neo4j.int: a plain JS number is sent as a Float (stored as e.g. 10.0)
            `, { pondId, dasLocationId: das.dasLocationId, aeratorLocationId, sequenceNumber: neo4j.int(sequenceNumber) });
            const row = r.records[0];
            return { created: true, aeratorLocationId: row.get('id'), name: row.get('name'), sequenceNumber: row.get('seq'), hp: row.get('hp') };
        });
    } finally {
        await session.close();
    }
};

const setTypeOnLinked = async () => {
    const session = driver.session({ database: DATABASE });
    try {
        const r = await session.run(`
            MATCH (:DASLocation)-[:OPERATES]->(al:AeratorLocation)
            WHERE al.type IS NULL OR al.type <> 'DAS'
            SET al.type = 'DAS'
            RETURN count(al) AS n
        `);
        return r.records[0].get('n');
    } finally {
        await session.close();
    }
};

const countStarterWithoutType = async () => {
    const session = driver.session({ database: DATABASE, defaultAccessMode: neo4j.session.READ });
    try {
        const r = await session.run(`
            MATCH (:StarterLocation)-[:OPERATES]->(al:AeratorLocation)
            WHERE al.type IS NULL
            RETURN count(DISTINCT al) AS n
        `);
        return r.records[0].get('n');
    } finally {
        await session.close();
    }
};

const backfillStarterType = async () => {
    const session = driver.session({ database: DATABASE });
    try {
        const r = await session.run(`
            MATCH (:StarterLocation)-[:OPERATES]->(al:AeratorLocation)
            WHERE al.type IS NULL
            SET al.type = 'STARTER'
            RETURN count(DISTINCT al) AS n
        `);
        return r.records[0].get('n');
    } finally {
        await session.close();
    }
};

const installTrigger = async (version) => {
    const major = parseInt(String(version).split('.')[0], 10);
    if (major >= 5) {
        const session = driver.session({ database: 'system' });
        try {
            // install is an upsert: re-running replaces the statement
            await session.run(`CALL apoc.trigger.install($db, $name, $statement, {phase: 'before'})`,
                { db: DATABASE, name: TRIGGER_NAME, statement: TRIGGER_STATEMENT });
        } finally {
            await session.close();
        }
    } else {
        const session = driver.session({ database: DATABASE });
        try {
            await session.run(`CALL apoc.trigger.add($name, $statement, {phase: 'before'})`,
                { name: TRIGGER_NAME, statement: TRIGGER_STATEMENT });
        } finally {
            await session.close();
        }
    }
};

async function main() {
    console.log(`Mode: ${mode}`);
    const version = await getServerVersion();
    console.log(`Neo4j ${version}, database "${DATABASE}"\n`);

    const all = await getDASLocations();
    const noPond = all.filter(d => d.pondIds.length === 0);
    const multiPond = all.filter(d => d.pondIds.length > 1);
    const linked = all.filter(d => d.pondIds.length === 1 && d.operated.length > 0);
    const toLink = all.filter(d => d.pondIds.length === 1 && d.operated.length === 0);

    console.log(`DASLocations: ${all.length}`);
    console.log(`  already operate an AeratorLocation : ${linked.length}`);
    console.log(`  to link                            : ${toLink.length}`);
    console.log(`  skipped, not under a Pond          : ${noPond.length}`);
    console.log(`  skipped, under more than one Pond  : ${multiPond.length}\n`);
    for (const d of [...noPond, ...multiPond]) {
        console.log(`  ! skip ${d.dasLocationName} (${d.dasLocationId}) ponds=${JSON.stringify(d.pondIds)}`);
    }

    let created = 0;
    const plannedNext = new Map(); // dry run: pondId -> next sequence number
    for (const d of toLink) {
        if (!APPLY) {
            const pondId = d.pondIds[0];
            if (!plannedNext.has(pondId)) {
                const rs = driver.session({ database: DATABASE, defaultAccessMode: neo4j.session.READ });
                try { plannedNext.set(pondId, await rs.executeRead(tx => getNextSequenceNumber(tx, pondId))); }
                finally { await rs.close(); }
            }
            const seq = plannedNext.get(pondId);
            plannedNext.set(pondId, seq + 1);
            console.log(`  would create AeratorLocation "${d.dasLocationName || 'DAS-' + seq}" seq=${seq} type=DAS hp=${d.dasHp ?? 0} in pond ${d.pondName} (${pondId}) <-OPERATES- ${d.dasLocationName} [DAS ${d.deviceId || '-'}]`);
            continue;
        }
        const res = await linkOne(d);
        if (res.created) {
            created++;
            console.log(`  + ${d.pondName}: ${res.name} seq=${res.sequenceNumber} hp=${res.hp} id=${res.aeratorLocationId} <-OPERATES- ${d.dasLocationName}`);
        } else {
            console.log(`  = ${d.pondName}: ${d.dasLocationName} already operates ${res.aeratorLocationId}`);
        }
    }

    const linkedNeedingType = linked.filter(d => d.operated.some(o => o.type !== 'DAS')).length;
    if (APPLY) {
        const typed = await setTypeOnLinked();
        console.log(`\nCreated ${created} AeratorLocation(s); set type='DAS' on ${typed} already-linked aerator(s).`);
    } else {
        console.log(`\nWould set type='DAS' on aerators of ${linkedNeedingType} already-linked DASLocation(s).`);
    }

    const starterUntyped = await countStarterWithoutType();
    if (BACKFILL_STARTER && APPLY) {
        const n = await backfillStarterType();
        console.log(`Set type='STARTER' on ${n} starter-operated aerator(s).`);
    } else {
        console.log(`Starter-operated aerators without type: ${starterUntyped}${BACKFILL_STARTER ? ' (would set type=STARTER)' : ' (use --backfill-starter-type to set STARTER)'}`);
    }

    const zeroHp = toLink.filter(d => !d.dasHp).length;
    if (zeroHp) console.log(`Note: ${zeroHp} new DAS aerator(s) get hp=0 (DASLocation has no hp) -- set the real HP afterwards.`);

    if (INSTALL_TRIGGER) {
        if (APPLY) {
            await installTrigger(version);
            console.log(`\nInstalled APOC trigger "${TRIGGER_NAME}" (needs apoc.trigger.enabled=true).`);
        } else {
            console.log(`\nWould install APOC trigger "${TRIGGER_NAME}" (${parseInt(version, 10) >= 5 ? 'apoc.trigger.install on system db' : 'apoc.trigger.add'}).`);
        }
    }
}

main()
    .catch((error) => {
        console.error(`❌ ${error.message}`);
        process.exitCode = 1;
    })
    .finally(() => driver.close());
