import { formatInTimeZone } from 'date-fns-tz';
import { pool } from './db_context.js';
import { driver } from './neo4j_context.js';
import { logger } from '../logger.js';

/**
 * The pond's sector (meal_slots_config is keyed on sector, not pond) and the
 * check-tray's type, both read from the farm graph in one round trip:
 *   Farm -[FARM_CONTAINS]-> Sector -[SECTOR_CONTAINS]-> Pond
 *   Pond -[POND_CONTAINS]-> Checktrays -[CHECKTRAYS_CONTAINS]-> Checktray
 * The checktray match is OPTIONAL - checkTryId may be blank, or the tray may
 * not (yet) exist in the graph, and that must not block observation creation.
 */
const resolvePondGraphInfo = async ({ farmId, pondId, checkTryId }) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (:Farm {id: $farmId})-[:FARM_CONTAINS]->(s:Sector)-[:SECTOR_CONTAINS]->(p:Pond {id: $pondId})
            OPTIONAL MATCH (p)-[:POND_CONTAINS]->(:CheckTrays)-[:CHECKTRAYS_CONTAINS]->(ct:CheckTray {id: $checkTryId})
            RETURN s.id AS sectorId, ct.type AS checkTrayType
            LIMIT 1
        `;
        const result = await session.run(query, { farmId, pondId, checkTryId: checkTryId ?? null });
        const record = result.records?.[0];
        return {
            sectorId: record?.get('sectorId') ?? null,
            checkTrayType: record?.get('checkTrayType') ?? null
        };
    } catch (error) {
        logger.error(error.message);
        return { sectorId: null, checkTrayType: null };
    } finally {
        await session.close();
    }
};

/**
 * Which configured meal slot (minutes since midnight, as stored in
 * bo.meal_slots_config.meal_slots) the image's epoch falls into, at the
 * farm-local time of day: the latest slot that has already started. A time
 * before the day's first slot is attributed to the last slot, since that is
 * the leftover check for the previous (overnight) feeding, running past
 * midnight.
 *
 * Returns -1 - the "unresolved" sentinel checktray_observation_v2.meal_slot
 * uses - when the pond has no sector in the graph or that sector has no
 * meal_slots_config row, so farms not using meal slots keep behaving exactly
 * as before: one observation per pond per day.
 */
const resolveMealSlotMinutes = async ({ farmId, sectorId, epoch, tz }) => {
    try {
        if (!sectorId) return -1;

        const configSql = `
            SELECT meal_slots FROM bo.meal_slots_config
            WHERE farm_id = $1 AND sector_id = $2
            ORDER BY created_at DESC
            LIMIT 1;
        `;
        const { rows } = await pool.query(configSql, [farmId, sectorId]);
        const mealSlots = rows?.[0]?.meal_slots;
        if (!Array.isArray(mealSlots) || mealSlots.length === 0) return -1;

        const sorted = [...mealSlots].map(Number).sort((a, b) => a - b);
        const timeStr = formatInTimeZone(new Date(epoch * 1000), tz, 'HH:mm');
        const [hh, mm] = timeStr.split(':').map(Number);
        const localMinutes = hh * 60 + mm;

        let slot = sorted[sorted.length - 1];
        for (const candidate of sorted) {
            if (candidate <= localMinutes) {
                slot = candidate;
            } else {
                break;
            }
        }
        return slot;
    } catch (error) {
        logger.error(error.message);
        return -1;
    }
};

/**
 * Creates (or reuses) the observation for a pond on a day's meal slot, and
 * records the image against it.
 *
 * The observation is keyed on farm+pond+DATE+meal_slot: the first image for
 * that pond, on that date, for that meal, creates the row, every later image
 * for the same meal attaches to it. Several feeders in one pond therefore
 * share the meal's observation, but each meal of the day gets its own row.
 * meal_slot is resolved from meal_slots_config for the pond's sector (looked
 * up from the farm graph) against the image's epoch; -1 when it can't be
 * resolved, which also keeps farms without meal_slots_config behaving as
 * one-row-per-day. The checktray's type is read from the same graph lookup
 * and stored on the image.
 *
 * The date is the farm-local calendar date of epoch (per tz), computed here in
 * JS rather than via to_timestamp(...)::date in SQL, which would use the DB
 * session's timezone instead of the farm's.
 *
 * Both writes run in one transaction: an image row without its parent, or a
 * parent with no image, would both be wrong.
 *
 * @returns {{observationId: number, imageId: number|null, mealSlot: number}}
 */
export const createChecktrayObservationWithImageToDB = async ({
    farmId, pondId, checkTryId, checkTryName, imageUrl,
    epoch = 0, epochDate = null, remarks = null, tz = 'Asia/Kolkata'
}) => {
    const observationDate = formatInTimeZone(new Date(epoch * 1000), tz, 'yyyy-MM-dd');
    const { sectorId, checkTrayType } = await resolvePondGraphInfo({ farmId, pondId, checkTryId });
    const mealSlot = await resolveMealSlotMinutes({ farmId, sectorId, epoch, tz });
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const upsertObservationSql = `
            INSERT INTO bo.checktray_observation_v2 (farm_id, pond_id, observation_date, meal_slot)
            VALUES ($1, $2, $3::date, $4)
            ON CONFLICT (farm_id, pond_id, observation_date, meal_slot) DO NOTHING
            RETURNING id::int AS id;
        `;
        const created = await client.query(upsertObservationSql, [farmId, pondId, observationDate, mealSlot]);

        let observationId = created.rows?.[0]?.id ?? null;
        if (!observationId) {
            const findSql = `
                SELECT id::int AS id FROM bo.checktray_observation_v2
                WHERE farm_id = $1 AND pond_id = $2
                  AND observation_date = $3::date
                  AND meal_slot = $4
                LIMIT 1;
            `;
            const found = await client.query(findSql, [farmId, pondId, observationDate, mealSlot]);
            observationId = found.rows?.[0]?.id ?? null;
        }

        if (!observationId) {
            throw new Error(`could not resolve observation for pond ${pondId} on epoch ${epoch}`);
        }

        // image_processed is left to its column default of false, which is how
        // the AI worker finds the row. A re-post of the same image updates the
        // metadata but must not reset image_processed, or an already-scored
        // image would be sent to the AI a second time.
        const insertImageSql = `
            INSERT INTO bo.checktray_observation_images (
                observation_id, checktray_id, check_try_name, checktray_type,
                image_url, epoch, epoch_date, remarks
            ) VALUES ($1, $2, $3, $4, $5, $6::bigint, $7, $8)
            ON CONFLICT (observation_id, image_url) DO UPDATE SET
                checktray_id = EXCLUDED.checktray_id,
                check_try_name = EXCLUDED.check_try_name,
                checktray_type = EXCLUDED.checktray_type,
                epoch = EXCLUDED.epoch,
                epoch_date = EXCLUDED.epoch_date,
                remarks = EXCLUDED.remarks,
                updated_at = CURRENT_TIMESTAMP
            RETURNING id::int AS id;
        `;
        const image = await client.query(insertImageSql, [
            observationId, checkTryId, checkTryName, checkTrayType,
            imageUrl, epoch, epochDate, remarks
        ]);

        await client.query('COMMIT');
        return { observationId, imageId: image.rows?.[0]?.id ?? null, mealSlot, checkTrayType };
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

/**
 * One-time-backfill counterpart to createChecktrayObservationWithImageToDB,
 * for migrating bo.checktray_observation (old schema) rows into v2. Same
 * parent-upsert-then-attach-image shape and the same resolveMealSlotMinutes
 * call, so old rows land on the same meal-slot observation a live image at
 * that epoch would have - but it differs from the live path in two ways:
 *
 *  - sectorId/tz/checktrayId/checktrayType are passed in rather than
 *    resolved from the Neo4j graph via resolvePondGraphInfo. The old schema
 *    has no device-side checkTrayId, so there is no way to tell which of a
 *    pond's 4 same-named (per CT1/CT2) CheckTray nodes - one per
 *    MIDDLE_CATWALK_1/2, INLET, OUTLET - produced a given old image; the
 *    caller instead passes checktrayId/checktrayType as fixed values (see
 *    the migration script) rather than guessing a graph node, and resolves
 *    sectorId/tz once per pond (e.g. from the `pond` table, synced from the
 *    same graph) instead of a per-row round trip.
 *
 *  - The image is written already resolved: image_processed = true and
 *    ai_success/final_class/shrimp_count set from the old row's
 *    ai_observation/*_shrimp_count, instead of defaulting to
 *    image_processed = false. This is historical data that was already
 *    scored under the old flow, and must not be picked up a second time by
 *    the live AI worker's `WHERE image_processed = false` poll. aiResponse
 *    is whatever raw-payload object the caller has for the row (there is no
 *    real predict-service response to recover from the old schema, so the
 *    migration script passes the old row's own legacy fields instead, for
 *    traceability back to the source row) - stored as-is, null if omitted.
 *
 * ON CONFLICT DO NOTHING on the image (not DO UPDATE, unlike the live path)
 * since a migrated row must never clobber data already written by the live
 * v2 path for the same observation+url.
 *
 * @returns {{observationId: number, imageId: number|null, mealSlot: number, parentCreated: boolean, imageInserted: boolean}}
 */
export const migrateChecktrayObservationImageToDB = async ({
    farmId, pondId, sectorId = null, checkTrayName, checktrayId = null, checktrayType = null, imageUrl,
    epoch = 0, epochDate = null, remarks = null, tz = 'UTC',
    finalClass = null, shrimpCount = null, aiResponse = null, createdAt = null
}) => {
    const observationDate = formatInTimeZone(new Date(epoch * 1000), tz, 'yyyy-MM-dd');
    const mealSlot = await resolveMealSlotMinutes({ farmId, sectorId, epoch, tz });
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const upsertObservationSql = `
            INSERT INTO bo.checktray_observation_v2 (farm_id, pond_id, observation_date, meal_slot, created_at)
            VALUES ($1, $2, $3::date, $4, COALESCE($5::timestamptz, CURRENT_TIMESTAMP))
            ON CONFLICT (farm_id, pond_id, observation_date, meal_slot) DO NOTHING
            RETURNING id::int AS id;
        `;
        const created = await client.query(upsertObservationSql, [farmId, pondId, observationDate, mealSlot, createdAt]);

        let observationId = created.rows?.[0]?.id ?? null;
        if (!observationId) {
            const findSql = `
                SELECT id::int AS id FROM bo.checktray_observation_v2
                WHERE farm_id = $1 AND pond_id = $2
                  AND observation_date = $3::date
                  AND meal_slot = $4
                LIMIT 1;
            `;
            const found = await client.query(findSql, [farmId, pondId, observationDate, mealSlot]);
            observationId = found.rows?.[0]?.id ?? null;
        }

        if (!observationId) {
            throw new Error(`could not resolve observation for pond ${pondId} on epoch ${epoch}`);
        }

        const insertImageSql = `
            INSERT INTO bo.checktray_observation_images (
                observation_id, check_try_name, checktray_id, checktray_type, image_url, epoch, epoch_date, remarks,
                image_processed, processed_at, final_class, shrimp_count, ai_success, ai_response, created_at
            ) VALUES ($1, $2, $3, $4, $5, $6::bigint, $7, $8, true, $9::timestamptz, $10, $11, $12, $13::jsonb, COALESCE($9::timestamptz, CURRENT_TIMESTAMP))
            ON CONFLICT (observation_id, image_url) DO NOTHING
            RETURNING id::int AS id;
        `;
        const image = await client.query(insertImageSql, [
            observationId, checkTrayName, checktrayId, checktrayType, imageUrl, epoch, epochDate, remarks,
            createdAt, finalClass, shrimpCount, !!finalClass,
            aiResponse !== null ? JSON.stringify(aiResponse) : null
        ]);

        await client.query('COMMIT');
        return {
            observationId,
            imageId: image.rows?.[0]?.id ?? null,
            mealSlot,
            parentCreated: !!created.rows?.[0]?.id,
            imageInserted: !!image.rows?.[0]?.id
        };
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

/**
 * Images waiting for the AI, oldest first. Mirrors
 * getChecktryImageForAIProcessFomDB but polls image_processed instead of a null
 * feed_detected. There is no date bound: every unprocessed image is picked up,
 * however old. LIMIT keeps one pass bounded, and the loop drains the rest.
 */
export const getUnprocessedChecktrayImagesFromDB = async (limit = 50) => {
    try {
        const sql = `
            SELECT id, observation_id, image_url, check_try_name, checktray_id
            FROM bo.checktray_observation_images
            WHERE image_processed = false
              AND coalesce(image_url, '') <> ''
            ORDER BY created_at ASC
            LIMIT $1;
        `;
        const { rows } = await pool.query(sql, [limit]);
        return rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

/**
 * Stores the predict-service result on an image and marks it processed.
 *
 * image_processed is set true even when the call FAILED. The flag means "the AI
 * has been run for this image", not "the AI succeeded" - ai_success carries
 * that. Otherwise a permanently failing image would be retried on every pass
 * forever, which is how the old worker behaves.
 */
export const updateChecktrayImageAIResultToDB = async (id, result) => {
    try {
        const sql = `
            UPDATE bo.checktray_observation_images
            SET image_processed = true,
                processed_at = CURRENT_TIMESTAMP,
                ai_success = $2,
                final_class = $3,
                shrimp_count = $4,
                lof_pct = $5,
                annotated_image_url = $6,
                response_time_seconds = $7,
                ai_response = $8::jsonb,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $1;
        `;
        const success = result?.success !== false && !!result?.final_class;
        const count = Number.isFinite(Number(result?.shrimp_count)) && result?.shrimp_count !== null
            ? Number(result.shrimp_count)
            : null;

        await pool.query(sql, [
            id,
            success,
            result?.final_class ?? null,
            count,
            Number.isFinite(Number(result?.lof_pct)) ? Number(result.lof_pct) : null,
            result?.annotated_image_base64 ?? null,
            Number.isFinite(Number(result?.response_time_seconds)) ? Number(result.response_time_seconds) : null,
            JSON.stringify(result ?? {})
        ]);
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

/**
 * Latest image per distinct checktray_id for a farm, regardless of pond/date -
 * one row per checktrayId, the row with the highest epoch.
 */
export const getLatestChecktrayObservationImagesFromDB = async ({ farmId }) => {
    try {
        const sql = `
            SELECT DISTINCT ON (i.checktray_id)
                   i.checktray_id           AS "checkTryId",
                   i.check_try_name         AS "checkTryName",
                   i.checktray_type         AS "checkTrayType",
                   i.id::int                AS "imageId",
                   i.image_url              AS "imageUrl",
                   i.epoch::int              AS "epoch",
                   i.epoch_date             AS "epochDate",
                   i.image_processed        AS "imageProcessed",
                   i.ai_success             AS "aiSuccess",
                   i.final_class            AS "finalClass",
                   i.shrimp_count           AS "shrimpCount",
                   i.lof_pct                AS "lofPct",
                   i.annotated_image_url    AS "annotatedImageUrl",
                   i.response_time_seconds  AS "responseTimeSeconds",
                   i.processed_at           AS "processedAt",
                   i.remarks                AS "remarks",
                   o.id::int                AS "observationId",
                   o.farm_id                AS "farmId",
                   o.pond_id                AS "pondId",
                   o.meal_slot              AS "mealSlot",
                   to_char(o.observation_date, 'YYYY-MM-DD') AS "observationDate"
            FROM bo.checktray_observation_images i
            JOIN bo.checktray_observation_v2 o ON o.id = i.observation_id
            WHERE o.farm_id = $1 
              AND i.checktray_id IS NOT NULL
              AND i.epoch_date > now() - interval '1 day'
            ORDER BY i.checktray_id, i.epoch DESC NULLS LAST, i.id DESC;
        `;
        const { rows } = await pool.query(sql, [farmId]);
        return rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

/**
 * Every image for a pond's observations within a date range, grouped by
 * observation date - one entry per date carrying all of that day's images,
 * across every meal slot. Since a date can now span several observations
 * (one per meal slot), observationId/mealSlot/createdAt are no longer
 * date-level - they vary per image, so they travel on each image entry
 * instead. Unlike getLatestChecktrayObservationImagesFromDB, this is scoped
 * to one pond and a date window rather than "latest per checktrayId across
 * the farm".
 */
export const getChecktrayObservationsFromDB = async ({ farmId, pondId, startDate, endDate }) => {
    try {
        const sql = `
            SELECT o.id::int                AS "observationId",
                   o.farm_id                AS "farmId",
                   o.pond_id                AS "pondId",
                   o.meal_slot              AS "mealSlot",
                   to_char(o.observation_date, 'YYYY-MM-DD') AS "observationDate",
                   o.created_at             AS "createdAt",
                   i.id::int                AS "imageId",
                   i.checktray_id           AS "checkTryId",
                   i.check_try_name         AS "checkTryName",
                   i.checktray_type         AS "checkTrayType",
                   i.image_url              AS "imageUrl",
                   i.epoch::int              AS "epoch",
                   i.epoch_date             AS "epochDate",
                   i.image_processed        AS "imageProcessed",
                   i.ai_success             AS "aiSuccess",
                   i.final_class            AS "finalClass",
                   i.shrimp_count           AS "shrimpCount",
                   i.lof_pct                AS "lofPct",
                   i.annotated_image_url    AS "annotatedImageUrl",
                   i.response_time_seconds  AS "responseTimeSeconds",
                   i.processed_at           AS "processedAt",
                   i.remarks                AS "remarks"
            FROM bo.checktray_observation_v2 o
            JOIN bo.checktray_observation_images i ON i.observation_id = o.id
            WHERE o.farm_id = $1
              AND o.pond_id = $2
              AND o.observation_date BETWEEN $3::date AND $4::date
            ORDER BY o.observation_date, i.epoch NULLS LAST, i.id;
        `;
        const { rows } = await pool.query(sql, [farmId, pondId, startDate, endDate]);

        const byDate = new Map();
        for (const row of rows) {
            const {
                observationId, mealSlot, createdAt,
                imageId, checkTryId, checkTryName, checkTrayType, imageUrl, epoch, epochDate,
                imageProcessed, aiSuccess, finalClass, shrimpCount, lofPct,
                annotatedImageUrl, responseTimeSeconds, processedAt, remarks,
                ...observation
            } = row;

            if (!byDate.has(observation.observationDate)) {
                byDate.set(observation.observationDate, { ...observation, images: [] });
            }
            byDate.get(observation.observationDate).images.push({
                observationId, mealSlot, createdAt,
                imageId, checkTryId, checkTryName, checkTrayType, imageUrl, epoch, epochDate,
                imageProcessed, aiSuccess, finalClass, shrimpCount, lofPct,
                annotatedImageUrl, responseTimeSeconds, processedAt, remarks
            });
        }
        return [...byDate.values()];
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
