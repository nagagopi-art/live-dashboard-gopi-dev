/**
 * migrate-checktray-observation-to-v2.js
 *
 * Backfills bo.checktray_observation (old, two-tray-fixed-columns schema)
 * into bo.checktray_observation_v2 + bo.checktray_observation_images (see
 * migrations/create_checktray_observation_v2_tables.sql), so history written
 * before the v2 cutover shows up in the v2 reads too.
 *
 * Two steps, run per page of old rows (PAGE_SIZE ids at a time, oldest id
 * first):
 *
 *  1. Build a flat list of checktray "item" objects - one per tray, CT1 and
 *     CT2 kept as separate entries rather than one combined row - carrying
 *     that tray's own image/epoch/AI data alongside the pond+farm data
 *     (sectorId, timezone) a v2 write needs to resolve a meal slot. Pulled
 *     from a single query joining bo.checktray_observation to `pond` (synced
 *     from the farm graph by syncPonds(), same source
 *     resolvePondGraphInfo/the live write path reads from) - this avoids a
 *     Neo4j round trip per old row.
 *
 *  2. Migrate that list one by one through
 *     migrateChecktrayObservationImageToDB (interfaces/db/checktray-observation-v2.js),
 *     the same parent-upsert-then-attach-image flow and resolveMealSlotMinutes
 *     call the live /checktray-observation-v2 write path uses - so an old
 *     row lands on whichever meal-slot observation a live image at that same
 *     epoch would have, instead of being forced onto one "whole day" row.
 *     The list is sorted by epoch first, so parent rows get created in the
 *     same chronological order they would have arrived live.
 *
 * image_processed is set true (via migrateChecktrayObservationImageToDB) for
 * every migrated image: this is historical data, already "observed" under
 * the old flow, and must not be picked up by the live AI worker's
 * `WHERE image_processed = false` poll in workers/ai-checktray-v2-process.js.
 *
 * remarks was row-level in the old schema (shared by both trays) and is
 * per-image in v2, so it is copied onto both the CT1 and CT2 item for a row.
 *
 * checktray_id mirrors check_try_name ('CT1'/'CT2') and checktray_type is
 * fixed to the 'FEEDER' sentinel: the old schema has no device-side
 * checkTrayId, so there's no way to tell which of a pond's 4 same-named (per
 * CT1/CT2) CheckTray graph nodes - one per MIDDLE_CATWALK_1/2, INLET, OUTLET
 * - produced a given image, and 'FEEDER' marks these as legacy
 * feeder-mounted trays rather than guessing one of the live flow's
 * location-based types. The per-image AI fields other than final_class/
 * shrimp_count (lof_pct, annotated_image_url, response_time_seconds,
 * ai_response) have no old-schema source either and are left NULL.
 *
 * Idempotent / resumable: both the parent and image writes are
 * ON CONFLICT DO NOTHING (see migrateChecktrayObservationImageToDB), so
 * re-running never duplicates or clobbers a row already migrated or already
 * written by the live v2 path. A failure on one item is logged and skipped
 * rather than aborting the run.
 *
 * Cheap re-runs: on startup the script reads back max(legacy_id) from
 * already-migrated images' ai_response (see getResumeAfterId) and starts
 * paging after that old id, instead of rescanning the whole table every
 * time - useful since bo.checktray_observation keeps getting written
 * (parallel/dual-write, per create_checktray_observation_v2_tables.sql), so
 * this script can be re-run periodically to pick up newly-arrived old rows.
 * Pass --from-id=<n> to override and scan from a specific old id instead
 * (e.g. --from-id=0 to force a full rescan as a sanity check - still safe,
 * just slower, since everything already migrated reports as "already
 * present").
 *
 * Dry run by default (reports the item list that would be migrated, writes
 * nothing); pass --commit to actually write.
 *
 * Usage:
 *   node scripts/migrate-checktray-observation-to-v2.js                       # dry run, auto-resume
 *   node scripts/migrate-checktray-observation-to-v2.js --commit
 *   node scripts/migrate-checktray-observation-to-v2.js --commit --from-id=0  # force full rescan
 */

import 'dotenv/config';
import { pool } from '../interfaces/db/db_context.js';
import { logger } from '../interfaces/logger.js';
import { migrateChecktrayObservationImageToDB } from '../interfaces/db/checktray-observation-v2.js';

const PAGE_SIZE = 2000;
// Pause between pages so the backfill doesn't run flat-out against a
// production DB.
const THROTTLE_MS = 250;
const PROGRESS_EVERY = 500;
const COMMIT = process.argv.includes('--commit');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One page of old rows, joined to `pond` for sectorId/timezone, fanned out
 * into one item per tray (CT1/CT2), skipping whichever tray has no URL.
 */
async function fetchPageItems(afterId) {
    const { rows } = await pool.query(`
        SELECT
            o.id, o.farm_id, o.pond_id, o.remarks, o.created_at,
            o.epoch_ct1, o.ct1_url, o.ct1_shrimp_count,
            o.epoch_ct2, o.ct2_url, o.ct2_shrimp_count,
            o.ai_observation,
            p.sector_id,
            COALESCE(NULLIF(p.timezone, ''), 'UTC') AS timezone
        FROM bo.checktray_observation o
        LEFT JOIN pond p ON p.pond_id = o.pond_id
        WHERE o.id > $1
          AND o.farm_id IS NOT NULL AND o.pond_id IS NOT NULL
        ORDER BY o.id
        LIMIT $2
    `, [afterId, PAGE_SIZE]);

    if (rows.length === 0) return { items: [], lastId: afterId, rowCount: 0 };

    const splitAiObservation = (row) => {
        const parts = String(row.ai_observation ?? '').split(',');
        return [parts[0]?.trim() || null, parts[1]?.trim() || null];
    };

    const items = [];
    for (const row of rows) {
        const base = {
            sourceId: row.id,
            farmId: row.farm_id,
            pondId: row.pond_id,
            sectorId: row.sector_id ?? null,
            tz: row.timezone,
            remarks: row.remarks,
            createdAt: row.created_at,
            // The old schema has no device-side checkTrayId, so there is no
            // way to tell which of a pond's 4 same-named (per CT1/CT2)
            // CheckTray graph nodes - one per MIDDLE_CATWALK_1/2, INLET,
            // OUTLET - produced a given image. checktray_id just mirrors
            // check_try_name, and checktray_type is the fixed 'FEEDER'
            // sentinel, marking these as legacy feeder-mounted trays rather
            // than one of the live flow's location-based types.
            checktrayType: 'FEEDER'
        };
        const [finalClassCt1, finalClassCt2] = splitAiObservation(row);

        if (row.ct1_url && row.ct1_url.trim() !== '' && Number(row.epoch_ct1) > 0) {
            items.push({
                ...base,
                checkTrayName: 'CT1',
                checktrayId: 'CT1',
                imageUrl: row.ct1_url.trim(),
                epoch: Number(row.epoch_ct1),
                epochDate: new Date(Number(row.epoch_ct1) * 1000),
                finalClass: finalClassCt1,
                shrimpCount: row.ct1_shrimp_count ?? null,
                // No real predict-service payload survives from the old
                // schema - this carries the legacy row's own raw fields
                // instead, so the source is still traceable from ai_response.
                aiResponse: {
                    legacy_source: 'bo.checktray_observation',
                    legacy_id: row.id,
                    ai_observation: row.ai_observation ?? null,
                    ct1_shrimp_count: row.ct1_shrimp_count ?? null
                }
            });
        }
        if (row.ct2_url && row.ct2_url.trim() !== '' && Number(row.epoch_ct2) > 0) {
            items.push({
                ...base,
                checkTrayName: 'CT2',
                checktrayId: 'CT2',
                imageUrl: row.ct2_url.trim(),
                epoch: Number(row.epoch_ct2),
                epochDate: new Date(Number(row.epoch_ct2) * 1000),
                finalClass: finalClassCt2,
                shrimpCount: row.ct2_shrimp_count ?? null,
                aiResponse: {
                    legacy_source: 'bo.checktray_observation',
                    legacy_id: row.id,
                    ai_observation: row.ai_observation ?? null,
                    ct2_shrimp_count: row.ct2_shrimp_count ?? null
                }
            });
        }
    }

    items.sort((a, b) => a.epoch - b.epoch);
    return { items, lastId: rows[rows.length - 1].id, rowCount: rows.length };
}

/**
 * Resume point for a re-run: the highest old-table id already migrated,
 * read back from ai_response.legacy_id (set by fetchPageItems/aiResponse
 * above) rather than a separate bookkeeping table - every migrated image
 * already carries its source id, so that's reused as the cursor.
 *
 * This is an approximate "pick up new rows" cursor, not an exact
 * crash-safe resume point: items within a page are migrated in epoch order,
 * not old-id order, so if a run were interrupted mid-page it is possible
 * (though unlikely - ids track insertion time, which tracks epoch) for a
 * lower id to still be unmigrated while a higher one already committed.
 * Harmless either way since every write stays ON CONFLICT DO NOTHING -
 * worst case a missed row is caught by an occasional full rerun (afterId
 * forced to 0 still works, just rescans and reports everything as already
 * present).
 */
async function getResumeAfterId() {
    const { rows } = await pool.query(`
        SELECT max((ai_response->>'legacy_id')::bigint)::bigint AS max_legacy_id
        FROM bo.checktray_observation_images
        WHERE ai_response->>'legacy_source' = 'bo.checktray_observation'
    `);
    return rows[0]?.max_legacy_id ?? 0;
}

async function migrateChecktrayObservationToV2() {
    const fromIdArg = process.argv.find((a) => a.startsWith('--from-id='));
    const afterIdStart = fromIdArg ? Number(fromIdArg.split('=')[1]) : await getResumeAfterId();

    console.log('=== Checktray Observation -> v2 Migration ===');
    console.log(`  Source : bo.checktray_observation (CT1/CT2 split into separate items)`);
    console.log(`  Dest   : bo.checktray_observation_v2 + bo.checktray_observation_images`);
    console.log(`  Page   : ${PAGE_SIZE} old rows at a time`);
    console.log(`  Resume : starting after old id ${afterIdStart}${fromIdArg ? ' (--from-id override)' : ' (max legacy_id already migrated)'}`);
    console.log(`  Mode   : ${COMMIT ? 'COMMIT (will insert)' : 'DRY RUN (no writes)'}\n`);

    let afterId = afterIdStart;
    let pageNum = 0;
    let totalItems = 0, totalParentsNew = 0, totalImagesInserted = 0, totalSkippedDup = 0, totalFailed = 0;
    const failures = [];

    for (;;) {
        const { items, lastId, rowCount } = await fetchPageItems(afterId);
        // rowCount, not items.length, decides whether to keep paging: a page
        // can legitimately have zero qualifying CT1/CT2 items (e.g. old rows
        // predating the ct1_url/ct2_url columns) while still leaving more
        // source rows beyond it.
        if (rowCount === 0) break;
        pageNum++;
        totalItems += items.length;

        if (!COMMIT) {
            console.log(`  [page ${pageNum}] old id > ${afterId}: ${items.length} CT1/CT2 items built from ${rowCount} rows (total ${totalItems})`);
        } else {
            let pageParentsNew = 0, pageImages = 0, pageDup = 0, pageFailed = 0;
            for (let i = 0; i < items.length; i++) {
                const item = items[i];
                try {
                    const result = await migrateChecktrayObservationImageToDB({
                        farmId: item.farmId,
                        pondId: item.pondId,
                        sectorId: item.sectorId,
                        checkTrayName: item.checkTrayName,
                        checktrayId: item.checktrayId,
                        checktrayType: item.checktrayType,
                        imageUrl: item.imageUrl,
                        epoch: item.epoch,
                        epochDate: item.epochDate,
                        remarks: item.remarks,
                        tz: item.tz,
                        finalClass: item.finalClass,
                        shrimpCount: item.shrimpCount,
                        aiResponse: item.aiResponse,
                        createdAt: item.createdAt
                    });
                    if (result.parentCreated) pageParentsNew++;
                    if (result.imageInserted) pageImages++; else pageDup++;
                } catch (error) {
                    pageFailed++;
                    if (failures.length < 20) {
                        failures.push(`source id ${item.sourceId} ${item.checkTrayName}: ${error.message}`);
                    }
                }

                if ((totalItems - items.length + i + 1) % PROGRESS_EVERY === 0) {
                    console.log(`    ...${totalItems - items.length + i + 1} items migrated so far`);
                }
            }

            totalParentsNew += pageParentsNew;
            totalImagesInserted += pageImages;
            totalSkippedDup += pageDup;
            totalFailed += pageFailed;
            console.log(`  [page ${pageNum}] old id > ${afterId}: ${pageParentsNew} new parents, ${pageImages} images inserted, ${pageDup} already present, ${pageFailed} failed`);
            await sleep(THROTTLE_MS);
        }

        afterId = lastId;
    }

    if (!COMMIT) {
        console.log(`\n--- DRY RUN, nothing written. ${totalItems} CT1/CT2 items would be migrated. Re-run with --commit to apply. ---`);
    } else {
        console.log(`\nMigration complete. Items: ${totalItems}, new parents: ${totalParentsNew}, images inserted: ${totalImagesInserted}, already present: ${totalSkippedDup}, failed: ${totalFailed}.`);
        if (failures.length > 0) {
            console.log(`\nFirst ${failures.length} failures:`);
            failures.forEach((f) => console.log(`  - ${f}`));
        }
    }
}

migrateChecktrayObservationToV2()
    .then(() => pool.end())
    .catch((error) => {
        logger.error(`Checktray observation v2 migration failed: ${error.message}`);
        console.error('\nMigration failed:', error);
        return pool.end().finally(() => process.exit(1));
    });
