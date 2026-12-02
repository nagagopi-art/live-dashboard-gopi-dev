/**
 * migrate-crop-to-postgres.js
 *
 * Migrates crop-related data from Neo4j into the PostgreSQL crop schema.
 *
 * Execution order (respects foreign key dependencies):
 *   1. crop.farm       ← (f:Farm)
 *   2. crop.sector     ← (s:Sector) → needs farm
 *   3. crop.crop       ← (c:Crop)   → needs sector + farm
 *   4. crop.stocking   ← (s:Stocking) → needs crop
 *   5. crop.harvest    ← (h:Harvest)  → needs crop
 *   6. crop.netting    ← (n:Netting)  → needs crop
 *   7. crop.shifting   ← (sh:Shifting)→ needs crop
 *
 * All upserts use ON CONFLICT so the script is safe to re-run.
 *
 * Usage:
 *   node scripts/migrate-crop-to-postgres.js
 */

import 'dotenv/config';
import neo4j from 'neo4j-driver';
import Pool from 'pg-pool';
import { config } from '../interfaces/db/db_config.js';

// ---------------------------------------------------------------------------
// Connections
// ---------------------------------------------------------------------------
const neoDriver = neo4j.driver(
    process.env.NEO_HOST || 'bolt://localhost:7687',
    neo4j.auth.basic(
        process.env.NEO_HOST_USER || 'neo4j',
        process.env.NEO_HOST_PASSWORD || '123123123'
    ),
    { disableLosslessIntegers: true }
);

const pgPool = new Pool(config);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const BATCH_SIZE = 200;

function safeInt(v) {
    if (v == null) return null;
    const n = parseInt(v);
    return Number.isFinite(n) ? n : null;
}

function toVal(v) {
    // Converts Neo4j date/datetime objects to ISO strings; leaves others as-is
    if (v && typeof v === 'object' && typeof v.toStandardDate === 'function') {
        return v.toStandardDate().toISOString();
    }
    if (v && typeof v === 'object' && v.__isDateTime__) {
        return new Date(v.toString()).toISOString();
    }
    // Treat NaN / Infinity as null (PostgreSQL rejects them for numeric columns)
    if (typeof v === 'number' && !Number.isFinite(v)) return null;
    if (typeof v === 'string' && v.toLowerCase() === 'nan') return null;
    // Convert d/m/yyyy or dd/mm/yyyy date strings to yyyy-mm-dd for PostgreSQL
    if (typeof v === 'string') {
        const dmy = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
        if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
    }
    return v ?? null;
}

async function runNeo(session, query) {
    const result = await session.run(query);
    return result.records.map(r => r.get(0));
}

async function batchUpsert(pgClient, rows, upsertFn, label) {
    if (!rows.length) {
        console.log(`  [${label}] No rows found — skipping.`);
        return;
    }
    let inserted = 0;
    for (let i = 0; i < rows.length; i += BATCH_SIZE) {
        const batch = rows.slice(i, i + BATCH_SIZE);
        await upsertFn(pgClient, batch);
        inserted += batch.length;
        console.log(`  [${label}] ${inserted}/${rows.length} rows upserted...`);
    }
    console.log(`  [${label}] ✓ Done — ${rows.length} rows total.`);
}

// ---------------------------------------------------------------------------
// 1. CROP
// Pulls farm_name and sector_name in the same query — stored flat on the row.
// ---------------------------------------------------------------------------
async function migrateCrops(neoSession, pgClient) {
    const rows = await runNeo(neoSession, `
        MATCH (:Crops)-[:CROPS_CONTAINS]->(c:Crop)
        OPTIONAL MATCH (p:Pond)<-[:HAS]-(c)
        OPTIONAL MATCH (sec:Sector)-[:SECTOR_CONTAINS]->(p)
        OPTIONAL MATCH (f:Farm)-[:FARM_CONTAINS]->(sec)
        RETURN {
            id:                   c.id,
            name:                 c.name,
            pond_id:              p.id,
            pond_name:            coalesce(p.name, ''),
            sector_id:            sec.id,
            sector_name:          sec.name,
            farm_id:              f.id,
            farm_name:            f.name,
            genetic_code:         c.geneticCode,
            genetic_name:         c.geneticName,
            batch_number:         c.batchNumber,
            laboratory:           c.laboratory,
            status:               coalesce(c.status, 'ACTIVE'),
            previous_crop_status: c.previousCropStatus,
            harvest_requested:    coalesce(c.harvest_requested, false),
            hatchery_session_id:  c.hatcherySessionId,
            created_at:           toString(c.createdAt),
            updated_at:           toString(c.updatedAt),
            ended_on:             toString(c.endedOn)
        }
    `);

    await batchUpsert(pgClient, rows, async (client, batch) => {
        for (const r of batch) {
            await client.query(`
                INSERT INTO crop.crop (
                    id, name, pond_id, pond_name, sector_id, sector_name, farm_id, farm_name,
                    genetic_code, genetic_name, batch_number, laboratory,
                    status, previous_crop_status, harvest_requested,
                    hatchery_session_id, created_at, updated_at, ended_on
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
                ON CONFLICT (id) DO UPDATE SET
                    name                 = EXCLUDED.name,
                    pond_id              = EXCLUDED.pond_id,
                    pond_name            = EXCLUDED.pond_name,
                    sector_id            = EXCLUDED.sector_id,
                    sector_name          = EXCLUDED.sector_name,
                    farm_id              = EXCLUDED.farm_id,
                    farm_name            = EXCLUDED.farm_name,
                    genetic_code         = EXCLUDED.genetic_code,
                    genetic_name         = EXCLUDED.genetic_name,
                    batch_number         = EXCLUDED.batch_number,
                    laboratory           = EXCLUDED.laboratory,
                    status               = EXCLUDED.status,
                    previous_crop_status = EXCLUDED.previous_crop_status,
                    harvest_requested    = EXCLUDED.harvest_requested,
                    hatchery_session_id  = EXCLUDED.hatchery_session_id,
                    updated_at           = EXCLUDED.updated_at,
                    ended_on             = EXCLUDED.ended_on
            `, [
                r.id, r.name, toVal(r.pond_id), toVal(r.pond_name),
                toVal(r.sector_id), toVal(r.sector_name),
                toVal(r.farm_id), toVal(r.farm_name),
                toVal(r.genetic_code), toVal(r.genetic_name),
                safeInt(r.batch_number),
                toVal(r.laboratory),
                r.status ?? 'ACTIVE', toVal(r.previous_crop_status),
                r.harvest_requested ?? false,
                toVal(r.hatchery_session_id),
                toVal(r.created_at), toVal(r.updated_at), toVal(r.ended_on)
            ]);
        }
    }, 'crop');
}

// ---------------------------------------------------------------------------
// 4. STOCKING
// ---------------------------------------------------------------------------
async function migrateStockings(neoSession, pgClient, validCropIds) {
    const rows = await runNeo(neoSession, `
        MATCH (c:Crop)<-[:CROPS_CONTAINS]-(:Crops)
        MATCH (c)-[:HAS]->(s:Stocking)
        RETURN {
            id:                       s.id,
            crop_id:                  c.id,
            name:                     s.name,
            stocking_date:            toString(s.stockingDate),
            total_transferred_count:  coalesce(s.totalTransferredCount, 0),
            total_transferred_weight: coalesce(s.totalTransferredWeight, 0),
            average_abw:              coalesce(s.averageAbw, 0),
            units:                    s.units,
            is_direct_stocking:       coalesce(s.isDirectStocking, true),
            hectares:                 s.hectares,
            shifted_from_pond_id:     s.shiftedFromPondId,
            shifted_from_crop_id:     s.shiftedFromCropId,
            created_at:               toString(s.createdAt),
            updated_at:               toString(s.updatedAt)
        }
    `);

    const filtered = rows.filter(r => validCropIds.has(r.crop_id));
    if (filtered.length < rows.length) {
        console.log(`  [stocking] Skipping ${rows.length - filtered.length} rows with orphan crop_id`);
    }

    await batchUpsert(pgClient, filtered, async (client, batch) => {
        for (const r of batch) {
            // Convert epoch-seconds stockingDate to ISO if it's a number
            let stockingDate = toVal(r.stocking_date);
            // toString() in Neo4j may turn epoch-seconds into a numeric string
            const parsed = Number(r.stocking_date);
            if (!isNaN(parsed) && isFinite(parsed) && String(parsed) === String(r.stocking_date).trim()) {
                stockingDate = new Date(parsed * 1000).toISOString();
            }

            await client.query(`
                INSERT INTO crop.stocking (
                    id, crop_id, name, stocking_date,
                    total_transferred_count, total_transferred_weight, average_abw,
                    units, is_direct_stocking, hectares,
                    shifted_from_pond_id, shifted_from_crop_id,
                    created_at, updated_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
                ON CONFLICT (id) DO UPDATE SET
                    crop_id                  = EXCLUDED.crop_id,
                    name                     = EXCLUDED.name,
                    stocking_date            = EXCLUDED.stocking_date,
                    total_transferred_count  = EXCLUDED.total_transferred_count,
                    total_transferred_weight = EXCLUDED.total_transferred_weight,
                    average_abw              = EXCLUDED.average_abw,
                    units                    = EXCLUDED.units,
                    is_direct_stocking       = EXCLUDED.is_direct_stocking,
                    hectares                 = EXCLUDED.hectares,
                    shifted_from_pond_id     = EXCLUDED.shifted_from_pond_id,
                    shifted_from_crop_id     = EXCLUDED.shifted_from_crop_id,
                    updated_at               = EXCLUDED.updated_at
            `, [
                r.id, r.crop_id, toVal(r.name), stockingDate,
                r.total_transferred_count ?? 0,
                r.total_transferred_weight ?? 0,
                r.average_abw ?? 0,
                toVal(r.units),
                r.is_direct_stocking ?? true,
                toVal(r.hectares),
                toVal(r.shifted_from_pond_id), toVal(r.shifted_from_crop_id),
                toVal(r.created_at), toVal(r.updated_at)
            ]);
        }
    }, 'stocking');
}

// ---------------------------------------------------------------------------
// 5. HARVEST
// ---------------------------------------------------------------------------
async function migrateHarvests(neoSession, pgClient, validCropIds) {
    const rows = await runNeo(neoSession, `
        MATCH (c:Crop)<-[:CROPS_CONTAINS]-(:Crops)
        MATCH (c)-[:HAS]->(h:Harvest)
        RETURN {
            id:               h.id,
            crop_id:          c.id,
            name:             h.name,
            harvested_type:   h.harvestedType,
            harvested_weight: h.harvestedWeight,
            harvested_shrimp: h.harvestedShrimp,
            abw:              h.abw,
            fcr:              h.fcr,
            survival_rate:    h.survivalRate,
            tcf:              h.tcf,
            date:             h.date,
            created_date_time: toString(h.createdDateTime),
            attached_vehicle: h.attachedVehicle,
            gps_location:     h.gpsLocation,
            image_id:         h.imageId,
            image_url:        h.imageUrl,
            remarks:          h.remarks,
            size_variation:   h.sizeVariation,
            created_at:       toString(h.createdAt),
            updated_at:       toString(h.updatedAt)
        }
    `);

    const filtered = rows.filter(r => validCropIds.has(r.crop_id));
    if (filtered.length < rows.length) {
        console.log(`  [harvest] Skipping ${rows.length - filtered.length} rows with orphan crop_id`);
    }

    await batchUpsert(pgClient, filtered, async (client, batch) => {
        for (const r of batch) {
            // createdDateTime may be epoch-seconds (number or numeric string) from Neo4j
            let createdDateTime = toVal(r.created_date_time);
            const cdtParsed = Number(r.created_date_time);
            if (!isNaN(cdtParsed) && isFinite(cdtParsed) && String(cdtParsed) === String(r.created_date_time).trim()) {
                createdDateTime = new Date(cdtParsed * 1000).toISOString();
            }

            await client.query(`
                INSERT INTO crop.harvest (
                    id, crop_id, name, harvested_type, harvested_weight, harvested_shrimp,
                    abw, fcr, survival_rate, tcf, date, created_date_time,
                    attached_vehicle, gps_location, image_id, image_url,
                    remarks, size_variation, created_at, updated_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
                ON CONFLICT (id) DO UPDATE SET
                    crop_id          = EXCLUDED.crop_id,
                    name             = EXCLUDED.name,
                    harvested_type   = EXCLUDED.harvested_type,
                    harvested_weight = EXCLUDED.harvested_weight,
                    harvested_shrimp = EXCLUDED.harvested_shrimp,
                    abw              = EXCLUDED.abw,
                    fcr              = EXCLUDED.fcr,
                    survival_rate    = EXCLUDED.survival_rate,
                    tcf              = EXCLUDED.tcf,
                    date             = EXCLUDED.date,
                    created_date_time = EXCLUDED.created_date_time,
                    attached_vehicle = EXCLUDED.attached_vehicle,
                    gps_location     = EXCLUDED.gps_location,
                    image_id         = EXCLUDED.image_id,
                    image_url        = EXCLUDED.image_url,
                    remarks          = EXCLUDED.remarks,
                    size_variation   = EXCLUDED.size_variation,
                    updated_at       = EXCLUDED.updated_at
            `, [
                r.id, r.crop_id, toVal(r.name), toVal(r.harvested_type),
                toVal(r.harvested_weight),
                safeInt(r.harvested_shrimp),
                toVal(r.abw), toVal(r.fcr), toVal(r.survival_rate), toVal(r.tcf),
                toVal(r.date),
                createdDateTime,
                toVal(r.attached_vehicle), toVal(r.gps_location),
                toVal(r.image_id), toVal(r.image_url), toVal(r.remarks),
                r.size_variation ? JSON.stringify(r.size_variation) : null,
                toVal(r.created_at), toVal(r.updated_at)
            ]);
        }
    }, 'harvest');
}

// ---------------------------------------------------------------------------
// 6. NETTING
// ---------------------------------------------------------------------------
async function migrateNettings(neoSession, pgClient, validCropIds) {
    const rows = await runNeo(neoSession, `
        MATCH (c:Crop)<-[:CROPS_CONTAINS]-(:Crops)
        MATCH (c)-[:HAS]->(n:Netting)
        RETURN {
            id:                n.id,
            crop_id:           c.id,
            date:              coalesce(n.name, n.date),
            abw:               n.abw,
            sample_weight:     n.sampleWeight,
            count:             n.count,
            doc:               n.doc,
            awg:               n.awg,
            biomass:           n.biomass,
            survival_rate:     n.survivalRate,
            survival_number:   n.survivalNumber,
            tcf:               n.tcf,
            fcr:               n.fcr,
            weekly_biomass:    n.weeklyBiomass,
            weekly_tcf:        n.weeklyTcf,
            weekly_awg:        n.weeklyAwg,
            weekly_fcr:        n.weeklyFcr,
            netting_img_url:   n.nettingImgUrl,
            img_urls:          n.imgUrls,
            gps_location:      n.gpsLocation,
            created_from:      n.createdFrom,
            created_date_time: n.createdDateTime,
            created_at:        toString(n.createdAt),
            updated_at:        toString(n.updatedAt)
        }
    `);

    const filtered = rows.filter(r => r.id && validCropIds.has(r.crop_id));
    if (filtered.length < rows.length) {
        console.log(`  [netting] Skipping ${rows.length - filtered.length} rows (orphan crop_id or missing id)`);
    }

    await batchUpsert(pgClient, filtered, async (client, batch) => {
        for (const r of batch) {
            await client.query(`
                INSERT INTO crop.netting (
                    id, crop_id, date, abw, sample_weight, count, doc, awg,
                    biomass, survival_rate, survival_number, tcf, fcr,
                    weekly_biomass, weekly_tcf, weekly_awg, weekly_fcr,
                    netting_img_url, img_urls, gps_location, created_from,
                    created_date_time, created_at, updated_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)
                ON CONFLICT (id) DO UPDATE SET
                    crop_id          = EXCLUDED.crop_id,
                    date             = EXCLUDED.date,
                    abw              = EXCLUDED.abw,
                    sample_weight    = EXCLUDED.sample_weight,
                    count            = EXCLUDED.count,
                    doc              = EXCLUDED.doc,
                    awg              = EXCLUDED.awg,
                    biomass          = EXCLUDED.biomass,
                    survival_rate    = EXCLUDED.survival_rate,
                    survival_number  = EXCLUDED.survival_number,
                    tcf              = EXCLUDED.tcf,
                    fcr              = EXCLUDED.fcr,
                    weekly_biomass   = EXCLUDED.weekly_biomass,
                    weekly_tcf       = EXCLUDED.weekly_tcf,
                    weekly_awg       = EXCLUDED.weekly_awg,
                    weekly_fcr       = EXCLUDED.weekly_fcr,
                    netting_img_url  = EXCLUDED.netting_img_url,
                    img_urls         = EXCLUDED.img_urls,
                    gps_location     = EXCLUDED.gps_location,
                    created_from     = EXCLUDED.created_from,
                    created_date_time = EXCLUDED.created_date_time,
                    updated_at       = EXCLUDED.updated_at
            `, [
                r.id, r.crop_id, toVal(r.date),
                toVal(r.abw), toVal(r.sample_weight),
                safeInt(r.count),
                safeInt(r.doc),
                toVal(r.awg), toVal(r.biomass),
                toVal(r.survival_rate), toVal(r.survival_number),
                toVal(r.tcf), toVal(r.fcr),
                toVal(r.weekly_biomass), toVal(r.weekly_tcf),
                toVal(r.weekly_awg), toVal(r.weekly_fcr),
                toVal(r.netting_img_url),
                Array.isArray(r.img_urls) ? JSON.stringify(r.img_urls) : toVal(r.img_urls),
                toVal(r.gps_location), toVal(r.created_from),
                safeInt(r.created_date_time),
                toVal(r.created_at), toVal(r.updated_at)
            ]);
        }
    }, 'netting');
}

// ---------------------------------------------------------------------------
// 7. SHIFTING
// ---------------------------------------------------------------------------
async function migrateShiftings(neoSession, pgClient, validCropIds) {
    const rows = await runNeo(neoSession, `
        MATCH (c:Crop)<-[:CROPS_CONTAINS]-(:Crops)
        MATCH (c)-[:HAS]->(sh:Shifting)
        RETURN {
            id:                 sh.id,
            crop_id:            c.id,
            from_pond_id:       sh.fromPondId,
            to_pond_id:         sh.toPondId,
            from_crop_id:       sh.fromCropId,
            transferred_count:  sh.transferredCount,
            transferred_weight: sh.transferredWeight,
            created_at:         toString(sh.createdAt),
            updated_at:         toString(sh.updatedAt)
        }
    `);

    const filtered = rows.filter(r => validCropIds.has(r.crop_id));
    if (filtered.length < rows.length) {
        console.log(`  [shifting] Skipping ${rows.length - filtered.length} rows with orphan crop_id`);
    }

    await batchUpsert(pgClient, filtered, async (client, batch) => {
        for (const r of batch) {
            await client.query(`
                INSERT INTO crop.shifting (
                    id, crop_id, from_pond_id, to_pond_id, from_crop_id,
                    transferred_count, transferred_weight, created_at, updated_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
                ON CONFLICT (id) DO UPDATE SET
                    crop_id            = EXCLUDED.crop_id,
                    from_pond_id       = EXCLUDED.from_pond_id,
                    to_pond_id         = EXCLUDED.to_pond_id,
                    from_crop_id       = EXCLUDED.from_crop_id,
                    transferred_count  = EXCLUDED.transferred_count,
                    transferred_weight = EXCLUDED.transferred_weight,
                    updated_at         = EXCLUDED.updated_at
            `, [
                r.id, r.crop_id,
                toVal(r.from_pond_id), toVal(r.to_pond_id), toVal(r.from_crop_id),
                toVal(r.transferred_count), toVal(r.transferred_weight),
                toVal(r.created_at), toVal(r.updated_at)
            ]);
        }
    }, 'shifting');
}

// ---------------------------------------------------------------------------
// MAIN
// ---------------------------------------------------------------------------
(async () => {
    const neoSession = neoDriver.session();
    const pgClient = await pgPool.connect();

    try {
        console.log('=== Crop Migration: Neo4j \u2192 PostgreSQL ===\n');

        console.log('Step 1/5: Migrating crops...');
        await migrateCrops(neoSession, pgClient);

        // Build set of valid crop IDs to skip orphan child rows
        const { rows: cropRows } = await pgClient.query('SELECT id FROM crop.crop');
        const validCropIds = new Set(cropRows.map(r => r.id));

        console.log('\nStep 2/5: Migrating stockings...');
        await migrateStockings(neoSession, pgClient, validCropIds);

        console.log('\nStep 3/5: Migrating harvests...');
        await migrateHarvests(neoSession, pgClient, validCropIds);

        console.log('\nStep 4/5: Migrating nettings...');
        await migrateNettings(neoSession, pgClient, validCropIds);

        console.log('\nStep 5/5: Migrating shiftings...');
        await migrateShiftings(neoSession, pgClient, validCropIds);

        console.log('\n✅ Migration completed successfully!');

    } catch (err) {
        console.error('\n❌ Migration failed:', err.message);
        console.error(err);
        process.exit(1);
    } finally {
        await neoSession.close();
        pgClient.release();
        await pgPool.end();
        await neoDriver.close();
    }
})();
