import { logger } from '../logger.js';
import { pool } from './db_context.js';
import { driver } from './neo4j_context.js';
// DOC roll-forward from the latest netting; shared with the pond mortality report.
import { computeDoc } from './pond-mortality.js';
import { upsertNettingFromThrows, getEditedPopCounts, deleteThrowsNetting } from './throws-netting.js';

// Postgres unique-violation. Surfaced to the API layer so a duplicate
// farm+pond+location+date POST returns 409 instead of a generic 500.
const UNIQUE_VIOLATION = '23505';
export const computeAbw = (throwWeight, throwCount) => {
    const weight = Number(throwWeight) || 0;
    const count = Number(throwCount) || 0;
    return count > 0 ? (weight * 1000) / count : 0;
};

const round2 = (value) => Number(Number(value).toFixed(2));

// throw_weight is optional; a throw counts as weighed only when a positive weight was entered.
export const isWeighed = (throwWeight) => throwWeight !== null && throwWeight !== undefined && throwWeight !== '' && Number(throwWeight) > 0;

// Blank weight is stored as NULL so "not entered" stays distinct from a real value.
const normalizeWeight = (throwWeight) => (throwWeight === undefined || throwWeight === null || throwWeight === '' ? null : throwWeight);

// Per-row ABW: NULL when the throw was not weighed.
const rowAbw = (throwWeight, throwCount) => (isWeighed(throwWeight) ? computeAbw(throwWeight, throwCount) : null);

// ABW pooled over only the throws that have both weight and count entered.
export const pooledAbw = (throws) => {
    const weighed = throws.filter(t => isWeighed(t.throwWeight) && Number(t.throwCount) > 0);
    const totalWeight = weighed.reduce((s, t) => s + Number(t.throwWeight), 0);
    const weighedCount = weighed.reduce((s, t) => s + Number(t.throwCount), 0);
    return { totalWeight, weighedCount, abw: computeAbw(totalWeight, weighedCount) };
};

const SELECT_COLUMNS = `
    id,
    farm_id      AS "farmId",
    pond_id      AS "pondId",
    location,
    pond_name    AS "pondName",
    user_id      AS "userId",
    user_name    AS "userName",
    throw_count  AS "throwCount",
    throw_weight AS "throwWeight",
    abw,
    cast(date as varchar) AS date,
    created_at   AS "createdAt",
    updated_at   AS "updatedAt"
`;

export const getThrowsFromDB = async ({ farmId, pondId, location, userId, startDate, endDate }) => {
    try {
        const conditions = [];
        const params = [];
        if (farmId) { params.push(farmId); conditions.push(`farm_id = $${params.length}`); }
        if (pondId) { params.push(pondId); conditions.push(`pond_id = $${params.length}`); }
        if (location) { params.push(location); conditions.push(`location = $${params.length}`); }
        if (userId) { params.push(userId); conditions.push(`user_id = $${params.length}`); }
        if (startDate) { params.push(startDate); conditions.push(`date >= $${params.length}`); }
        if (endDate) { params.push(endDate); conditions.push(`date <= $${params.length}`); }

        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const result = await pool.query(
            `SELECT ${SELECT_COLUMNS}
             FROM bo.throws
             ${where}
             ORDER BY date DESC, location ASC, id DESC`,
            params
        );
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
export const MAX_THROWS_PER_POND_PER_DAY = 8;

// Throws recorded against a pond on a date by everyone, not just one user.
export const countThrowsForPondOnDate = async (pondId, date) => {
    try {
        const result = await pool.query(
            `SELECT COUNT(*)::int AS count FROM bo.throws WHERE pond_id = $1 AND date = $2`,
            [pondId, date]
        );
        return result.rows[0].count;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

const DUPLICATE_MESSAGE = 'A throw already exists for this farm, pond, location and date';

// One throw per pond+location+date, checked in code so it holds even where the DB
// unique constraint is missing, and regardless of case/spacing in the location text.
// Callers must hold the pond+date advisory lock so web and mobile can't race past it.
const assertLocationFree = async (client, pondId, date, location, excludeId = null) => {
    const res = await client.query(
        `SELECT 1 FROM bo.throws
         WHERE pond_id = $1 AND date = $2
           AND lower(btrim(location)) = lower(btrim($3))
           AND ($4::bigint IS NULL OR id <> $4::bigint)
         LIMIT 1`,
        [pondId, date, location, excludeId]
    );
    if (res.rows.length > 0) {
        const duplicate = new Error(DUPLICATE_MESSAGE);
        duplicate.isDuplicate = true;
        throw duplicate;
    }
};

// Throws are only accepted for a pond with an ACTIVE crop -- the same chain the
// netting refresh and the pop count Excel require. Without it the throw would be
// saved but silently left out of both, so the user is told up front instead.
const assertActiveCrop = async (pondId, pondName) => {
    const session = driver.session();
    try {
        const res = await session.run(
            `MATCH (p:Pond {id: $pondId})
             OPTIONAL MATCH (p)<-[:HAS]-(c:Crop {status: 'ACTIVE'})<-[:CROPS_CONTAINS]-(:Crops)
             RETURN p.name AS pondName, count(c) > 0 AS hasActiveCrop`,
            { pondId }
        );
        const row = res.records[0];
        if (row && row.get('hasActiveCrop')) return;
        const name = row?.get('pondName') || pondName || pondId;
        const noCrop = new Error(`Pond ${name} has no active crop. Create the crop before adding throws.`);
        noCrop.isNoActiveCrop = true;
        throw noCrop;
    } finally {
        await session.close();
    }
};

export const insertThrowToDB = async ({ farmId, pondId, location, pondName, userId, userName, throwCount, throwWeight, date }) => {
    await assertActiveCrop(pondId, pondName);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`throws:pond:${pondId}:${date}`]);
        location = String(location).trim();
        await assertLocationFree(client, pondId, date, location);

        const pondCountRes = await client.query(
            `SELECT COUNT(*)::int AS count FROM bo.throws WHERE pond_id = $1 AND date = $2`,
            [pondId, date]
        );
        const pondCount = pondCountRes.rows[0].count;
        if (pondCount >= MAX_THROWS_PER_POND_PER_DAY) {
            const limit = new Error(
                `Throw limit reached: this pond already has ${pondCount} of a maximum ${MAX_THROWS_PER_POND_PER_DAY} throws for this date`
            );
            limit.isLimitExceeded = true;
            limit.scope = 'pond';
            limit.limit = MAX_THROWS_PER_POND_PER_DAY;
            limit.currentCount = pondCount;
            throw limit;
        }

        const weight = normalizeWeight(throwWeight);
        const abw = rowAbw(weight, throwCount);
        const result = await client.query(
            `INSERT INTO bo.throws (
                farm_id, pond_id, location, pond_name, user_id, user_name,
                throw_count, throw_weight, abw, date,
                created_at, updated_at
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, current_timestamp, current_timestamp)
             RETURNING ${SELECT_COLUMNS}`,
            [farmId, pondId, location, pondName ?? null, userId ?? null, userName ?? null, throwCount, weight, abw, date]
        );

        await client.query('COMMIT');
        // Refresh the throws-derived netting AFTER commit and outside this transaction:
        // it never throws, so a Neo4j problem can't lose a throw the user just recorded.
        await upsertNettingFromThrows(pondId, date);
        return result.rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        if (error.isLimitExceeded || error.isDuplicate || error.isNoActiveCrop) throw error;
        if (error.code === UNIQUE_VIOLATION) {
            const duplicate = new Error(DUPLICATE_MESSAGE);
            duplicate.isDuplicate = true;
            throw duplicate;
        }
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const updateThrowToDB = async (id, data) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const existingRes = await client.query(
            `SELECT ${SELECT_COLUMNS} FROM bo.throws WHERE id = $1`,
            [id]
        );
        const existing = existingRes.rows[0];
        if (!existing) {
            await client.query('ROLLBACK');
            return undefined;
        }

        const merged = {
            farmId: data.farmId ?? existing.farmId,
            pondId: data.pondId ?? existing.pondId,
            location: data.location != null ? String(data.location).trim() : existing.location,
            pondName: data.pondName ?? existing.pondName,
            userId: data.userId ?? existing.userId,
            userName: data.userName ?? existing.userName,
            throwCount: data.throwCount ?? existing.throwCount,
            // undefined keeps the stored weight; null or '' clears it (weight is optional)
            throwWeight: data.throwWeight === undefined ? existing.throwWeight : normalizeWeight(data.throwWeight),
            date: data.date ?? existing.date,
        };
        await assertActiveCrop(merged.pondId, merged.pondName);
        const abw = rowAbw(merged.throwWeight, merged.throwCount);
        const movedPond = merged.pondId !== existing.pondId || merged.date !== existing.date;
        if (movedPond || merged.location !== existing.location) {
            await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`throws:pond:${merged.pondId}:${merged.date}`]);
            await assertLocationFree(client, merged.pondId, merged.date, merged.location, id);
        }
        if (movedPond) {
            const pondCountRes = await client.query(
                `SELECT COUNT(*)::int AS count FROM bo.throws
                 WHERE pond_id = $1 AND date = $2 AND id <> $3`,
                [merged.pondId, merged.date, id]
            );
            const pondCount = pondCountRes.rows[0].count;
            if (pondCount >= MAX_THROWS_PER_POND_PER_DAY) {
                const limit = new Error(
                    `Throw limit reached: this pond already has ${pondCount} of a maximum ${MAX_THROWS_PER_POND_PER_DAY} throws for this date`
                );
                limit.isLimitExceeded = true;
                limit.scope = 'pond';
                limit.limit = MAX_THROWS_PER_POND_PER_DAY;
                limit.currentCount = pondCount;
                throw limit;
            }
        }


        const result = await client.query(
            `UPDATE bo.throws SET
                farm_id      = $1,
                pond_id      = $2,
                location     = $3,
                pond_name    = $4,
                user_id      = $5,
                user_name    = $6,
                throw_count  = $7,
                throw_weight = $8,
                abw          = $9,
                date         = $10,
                updated_at   = current_timestamp
             WHERE id = $11
             RETURNING ${SELECT_COLUMNS}`,
            [
                merged.farmId, merged.pondId, merged.location, merged.pondName,
                merged.userId, merged.userName,
                merged.throwCount, merged.throwWeight, abw, merged.date, id
            ]
        );
        await client.query('COMMIT');
        // Refresh after commit. An edit can move the throw to another pond/date, so the
        // bucket it left is refreshed too — it may now be below the netting minimum.
        await upsertNettingFromThrows(merged.pondId, merged.date);
        if (existing.pondId !== merged.pondId || existing.date !== merged.date) {
            await upsertNettingFromThrows(existing.pondId, existing.date);
        }
        return result.rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        if (error.isLimitExceeded || error.isDuplicate || error.isNoActiveCrop) throw error;
        if (error.code === UNIQUE_VIOLATION) {
            const duplicate = new Error(DUPLICATE_MESSAGE);
            duplicate.isDuplicate = true;
            throw duplicate;
        }
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};

export const deleteThrowByIdFromDB = async (id) => {
    try {
        const result = await pool.query(
            `DELETE FROM bo.throws WHERE id = $1 RETURNING ${SELECT_COLUMNS}`,
            [id]
        );
        const deleted = result.rows[0];
        // Recompute from what remains; drops the netting if now below the minimum.
        if (deleted) await upsertNettingFromThrows(deleted.pondId, deleted.date);
        return deleted;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
// Deletes a pond+date's pop count completely: every throw in bo.throws for that pond
// and date, plus the throws-derived Netting in Neo4j. getPopCount recalculates from the
// throws, so leaving them would bring the pop count straight back after the delete.
// The throws are deleted inside a transaction that only commits once the Neo4j delete
// has succeeded, so a Neo4j failure leaves both stores untouched.
// Returns { throws, nettings } (the deleted rows and Netting snapshots), or null when
// the pond+date had neither.
export const deletePondPopCountFromDB = async (pondId, date) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        // Same lock as insertThrowToDB, so a throw can't be added mid-delete.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`throws:pond:${pondId}:${date}`]);
        const deletedThrows = await client.query(
            `DELETE FROM bo.throws WHERE pond_id = $1 AND date = $2
             RETURNING ${SELECT_COLUMNS}`,
            [pondId, date]
        );
        const nettings = await deleteThrowsNetting(pondId, date);
        if (deletedThrows.rows.length === 0 && nettings.length === 0) {
            await client.query('ROLLBACK');
            return null;
        }
        await client.query('COMMIT');
        return { throws: deletedThrows.rows, nettings };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        logger.error(`deletePondPopCountFromDB pond=${pondId} date=${date}: ${error.message}`);
        throw error;
    } finally {
        client.release();
    }
};

export const getUserThrowCountsFromDB = async ({ userId, startDate, endDate, farmId, pondId }) => {
    try {
        const conditions = ['date >= $1', 'date <= $2'];
        const params = [startDate, endDate];
        if (userId) { params.push(userId); conditions.push(`user_id = $${params.length}`); }
        if (farmId) { params.push(farmId); conditions.push(`farm_id = $${params.length}`); }
        if (pondId) { params.push(pondId); conditions.push(`pond_id = $${params.length}`); }
        const result = await pool.query(
            `SELECT ${SELECT_COLUMNS}
             FROM bo.throws
             WHERE ${conditions.join(' AND ')}
             ORDER BY date DESC, created_at ASC, id ASC`,
            params
        );
        const byDate = new Map();
        for (const row of result.rows) {
            if (!byDate.has(row.date)) byDate.set(row.date, []);
            byDate.get(row.date).push(row);
        }
        const counts = [...byDate.entries()].map(([date, rows]) => ({
            date,
            throws: rows.length,
            details: rows.map(({ date: _d, ...throwRow }) => {
                if (!userId) return throwRow;
                const { userId: _u, userName: _n, ...rest } = throwRow;
                return rest;
            }),
        }));

        return {
            userId: userId ?? null,
            userName: userId ? (result.rows[0]?.userName ?? null) : null,
            startDate,
            endDate,
            maxPerPondPerDay: MAX_THROWS_PER_POND_PER_DAY,
            counts,
        };
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const MIN_THROWS_FOR_POP_COUNT = 3;
export const MAX_THROWS_FOR_POP_COUNT = 8;
export const CAST_NET_AREA_PER_THROW = 7;
const SQ_M_PER_ACRE = 4046.8564224;
const SQ_M_PER_HECTARE = 10000;

// Pond area in m² for the pop count: the active crop's Stocking.hectares when it is
// set, otherwise the pond's acres (most Stockings carry no hectares yet). Rounded to
// 2 decimals like the other pop count inputs.
export const pondAreaSqMFrom = (hectares, acres) => {
    const ha = Number(hectares);
    return Number.isFinite(ha) && ha > 0
        ? round2(ha * SQ_M_PER_HECTARE)
        : round2((Number(acres) || 0) * SQ_M_PER_ACRE);
};

const getPondAreasFromNeo4j = async (pondIds) => {
    if (!pondIds || pondIds.length === 0) return new Map();
    const session = driver.session();
    try {
        const result = await session.run(
            `MATCH (p:Pond) WHERE p.id IN $pondIds
             OPTIONAL MATCH (p)<-[:HAS]-(:Crop {status: 'ACTIVE'})-[:HAS]->(st:Stocking)
             WITH p, head(collect(st.hectares)) AS hectares
             RETURN collect({ pondId: p.id, pondName: COALESCE(p.name, ''), acres: COALESCE(p.acres, 0), hectares: hectares }) AS result`,
            { pondIds }
        );
        const ponds = result.records[0]?.get('result') || [];
        return new Map(ponds.map(p => [p.pondId, {
            pondName: p.pondName,
            acres: Number(p.acres) || 0,
            hectares: p.hectares == null ? null : Number(p.hectares),
        }]));
    } finally {
        await session.close();
    }
};
export const getPopCountFromDB = async ({ userId, date, farmId, pondId }) => {
    try {
        const conditions = ['date = $1'];
        const params = [date];
        if (userId) { params.push(userId); conditions.push(`user_id = $${params.length}`); }
        if (farmId) { params.push(farmId); conditions.push(`farm_id = $${params.length}`); }
        if (pondId) { params.push(pondId); conditions.push(`pond_id = $${params.length}`); }

        const result = await pool.query(
            `SELECT pond_id AS "pondId", pond_name AS "pondName",
                    throw_count AS "throwCount", throw_weight AS "throwWeight"
             FROM (
                SELECT pond_id, pond_name, throw_count, throw_weight,
                       ROW_NUMBER() OVER (PARTITION BY pond_id ORDER BY created_at ASC, id ASC) AS rn
                FROM bo.throws
                WHERE ${conditions.join(' AND ')}
             ) ranked
             WHERE rn <= ${MAX_THROWS_FOR_POP_COUNT}
             ORDER BY pond_id`,
            params
        );

        const byPond = new Map();
        for (const row of result.rows) {
            if (!byPond.has(row.pondId)) {
                byPond.set(row.pondId, { pondId: row.pondId, pondName: row.pondName, throws: [] });
            }
            byPond.get(row.pondId).throws.push(row);
        }

        const qualifying = [...byPond.values()].filter(p => p.throws.length >= MIN_THROWS_FOR_POP_COUNT);
        if (qualifying.length === 0) return [];

        const qualifyingIds = qualifying.map(p => p.pondId);
        const [areaByPond, editedByPond] = await Promise.all([
            getPondAreasFromNeo4j(qualifyingIds),
            getEditedPopCounts(qualifyingIds, date),
        ]);

        return qualifying.map((pond) => {
            const throwsUsed = pond.throws.length;
            // Pieces/m² uses every throw's count; ABW only the throws that were weighed.
            const totalCount = pond.throws.reduce((sum, t) => sum + (Number(t.throwCount) || 0), 0);
            const { totalWeight, abw } = pooledAbw(pond.throws);
            const castNetArea = CAST_NET_AREA_PER_THROW * throwsUsed;
            // Pieces/m² and pond area are rounded to 2 decimals before multiplying, so the
            // pop count can be reproduced from the values shown on screen.
            const piecesPerSqM = castNetArea > 0 ? round2(totalCount / castNetArea) : 0;

            const area = areaByPond.get(pond.pondId) || { pondName: '', acres: 0, hectares: null };
            const pondAreaSqM = pondAreaSqMFrom(area.hectares, area.acres);
            // A hand-edited pop count on the netting wins until the next throw change.
            const popCountEdited = editedByPond.has(pond.pondId);
            const popCount = popCountEdited
                ? editedByPond.get(pond.pondId)
                : round2(pondAreaSqM * piecesPerSqM);

            return {
                pondId: pond.pondId,
                pondName: area.pondName || pond.pondName || '',
                throwsUsed,
                totalCount,
                totalWeight,
                abw,
                castNetArea,
                pondAreaAcres: area.acres,
                pondAreaHa: area.hectares,
                pondAreaSqM,
                piecesPerSqM,
                popCount,
                popCountEdited,
            };
        });
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

// farmId and pondId are both optional filters (at least one is required by the API);
// pondId narrows the report to a single pond.
export const getSamplingReportData = async ({ farmId = null, pondId = null, date }) => {
    try {
        const session = driver.session();
        let ponds = [];
        try {
            // Filters go into the pattern (not a WHERE with OR-null) so the id lookups stay indexed.
            const farmMatch = farmId ? '(f:Farm {id: $farmId})' : '(f:Farm)';
            const pondMatch = pondId ? '(p:Pond {id: $pondId})' : '(p:Pond)';
            const res = await session.run(
                `MATCH ${farmMatch}
                    -[:FARM_CONTAINS]->(:Sector)
                    -[:SECTOR_CONTAINS]->${pondMatch}
                    <-[:HAS]-(c:Crop {status: 'ACTIVE'})
                    <-[:CROPS_CONTAINS]-(:Crops)
                 OPTIONAL MATCH (c)-[:HAS]->(st:Stocking)
                 OPTIONAL MATCH (c)-[:HAS]->(n:Netting)
                 WITH p, c, st, n ORDER BY n.createdDateTime DESC
                 WITH p, c, st, head(collect(n)) AS n
                 RETURN collect({
                    pondId: p.id,
                    pondName: COALESCE(p.name, ''),
                    acres: COALESCE(p.acres, 0),
                    // Stocking = the originally stocked count, same as the pond
                    // mortality report (getCropContextForPond), not netting survival.
                    stocking: COALESCE(st.totalTransferredCount, 0),
                    stockingDate: st.stockingDate,
                    // Pond Area (ha) column as-is, and the pop count's pond area
                    // (x 10,000 m²). null when the Stocking has no hectares -- the
                    // pop count then falls back to the pond's acres.
                    stockingHectares: st.hectares,
                    nettingDoc: COALESCE(n.doc, 0),
                    // SD (psm) column = survivalNumber of the latest netting; null when none
                    nettingSurvivalNumber: n.survivalNumber,
                    nettingEpoch: n.createdDateTime
                 }) AS result`,
                { farmId, pondId }
            );
            ponds = res.records[0]?.get('result') || [];
        } finally {
            await session.close();
        }
        if (ponds.length === 0) return { date, rows: [], maxThrows: 0 };
        const pondIds = ponds.map(p => p.pondId);
        const throwsRes = await pool.query(
            `SELECT pond_id AS "pondId", location, throw_count AS "throwCount", throw_weight AS "throwWeight"
             FROM (
                SELECT pond_id, location, throw_count, throw_weight,
                       ROW_NUMBER() OVER (PARTITION BY pond_id ORDER BY created_at ASC, id ASC) AS rn
                FROM bo.throws
                WHERE pond_id = ANY($1) AND date = $2
             ) ranked
             WHERE rn <= ${MAX_THROWS_FOR_POP_COUNT}
             ORDER BY pond_id, rn`,
            [pondIds, date]
        );
        const throwsByPond = new Map();
        for (const r of throwsRes.rows) {
            if (!throwsByPond.has(r.pondId)) throwsByPond.set(r.pondId, []);
            throwsByPond.get(r.pondId).push(r);
        }
        // The previous sampling must belong to the active crop: throws before its stocking
        // date are from an earlier crop of the same pond and would give a meaningless
        // Previous ABW/SR. Stocking date is epoch seconds; null means no lower bound.
        const stockingDates = ponds.map(p => (p.stockingDate == null
            ? null
            : new Date(Number(p.stockingDate) * 1000).toISOString().slice(0, 10)));
        const prevRes = await pool.query(
            `WITH bounds AS (
                SELECT * FROM unnest($1::varchar[], $3::date[]) AS b(pond_id, stocking_date)
             ),
             prior AS (
                SELECT t.pond_id, t.date, t.throw_count, t.throw_weight,
                       DENSE_RANK() OVER (PARTITION BY t.pond_id ORDER BY t.date DESC) AS date_rank,
                       ROW_NUMBER() OVER (PARTITION BY t.pond_id, t.date ORDER BY t.created_at ASC, t.id ASC) AS rn
                FROM bo.throws t
                JOIN bounds b ON b.pond_id = t.pond_id
                WHERE t.date < $2
                  AND (b.stocking_date IS NULL OR t.date >= b.stocking_date)
             )
             SELECT pond_id AS "pondId",
                    cast(date as varchar) AS date,
                    COUNT(*)::int     AS "throwsUsed",
                    SUM(throw_count)  AS "totalCount",
                    SUM(throw_weight) FILTER (WHERE throw_weight > 0 AND throw_count > 0) AS "totalWeight",
                    SUM(throw_count)  FILTER (WHERE throw_weight > 0 AND throw_count > 0) AS "weighedCount"
             FROM prior
             WHERE date_rank = 1 AND rn <= ${MAX_THROWS_FOR_POP_COUNT}
             GROUP BY pond_id, date`,
            [pondIds, date, stockingDates]
        );
        const prevByPond = new Map(prevRes.rows.map(r => [
            r.pondId,
            {
                date: r.date,
                throwsUsed: r.throwsUsed,
                totalCount: Number(r.totalCount) || 0,
                abw: round2(computeAbw(Number(r.totalWeight) || 0, Number(r.weighedCount) || 0)),
            },
        ]));

        const maxThrows = Math.max(0, ...[...throwsByPond.values()].map(t => t.length));
        const sampledPonds = ponds.filter(p => (throwsByPond.get(p.pondId) || []).length > 0);

        // Hand-edited pop counts (netting popCountEdited) replace the throws calculation,
        // for the report date and for each pond's previous sampling date.
        const prevPondsByDate = new Map();
        for (const [pid, prev] of prevByPond) {
            if (!prevPondsByDate.has(prev.date)) prevPondsByDate.set(prev.date, []);
            prevPondsByDate.get(prev.date).push(pid);
        }
        const [editedByPond, ...prevEditedMaps] = await Promise.all([
            getEditedPopCounts(sampledPonds.map(p => p.pondId), date),
            ...[...prevPondsByDate].map(([d, ids]) => getEditedPopCounts(ids, d)),
        ]);
        const prevEditedByPond = new Map(prevEditedMaps.flatMap(m => [...m]));

        const rows = sampledPonds.map((pond) => {
            const pondThrows = throwsByPond.get(pond.pondId) || [];
            const throwsUsed = pondThrows.length;
            const counts = pondThrows.map(t => Number(t.throwCount) || 0);
            const weights = pondThrows.map(t => (isWeighed(t.throwWeight) ? Number(t.throwWeight) : null));
            const locations = pondThrows.map(t => t.location || null);

            // Pieces/m² uses every throw's count; ABW only the throws that were weighed.
            const totalNumber = counts.reduce((s, v) => s + v, 0);
            const { totalWeight, abw: rawAbw } = pooledAbw(pondThrows);
            // The report shows ABW to 2 decimals; Exp BM and Diff use that shown value.
            const abw = round2(rawAbw);

            const castNetArea = CAST_NET_AREA_PER_THROW * throwsUsed;
            const piecesPerSqM = castNetArea > 0 ? round2(totalNumber / castNetArea) : 0;
            const pondAreaSqM = pondAreaSqMFrom(pond.stockingHectares, pond.acres);
            const popCount = editedByPond.has(pond.pondId)
                ? editedByPond.get(pond.pondId)
                : round2(pondAreaSqM * piecesPerSqM);

            const stocking = Number(pond.stocking) || 0;
            const sr = stocking > 0 ? (popCount / stocking) * 100 : 0;
            const expBM = (popCount * abw) / 1000;

            const nettingEpoch = pond.nettingEpoch != null
                ? Number(pond.nettingEpoch.toNumber ? pond.nettingEpoch.toNumber() : pond.nettingEpoch)
                : null;

            const prev = prevByPond.get(pond.pondId) || null;
            let previousSr = null;
            if (prev && stocking > 0) {
                const prevCastNetArea = CAST_NET_AREA_PER_THROW * prev.throwsUsed;
                const prevPiecesPerSqM = prevCastNetArea > 0 ? round2(prev.totalCount / prevCastNetArea) : 0;
                const prevPopCount = prevEditedByPond.has(pond.pondId)
                    ? prevEditedByPond.get(pond.pondId)
                    : round2(pondAreaSqM * prevPiecesPerSqM);
                previousSr = (prevPopCount / stocking) * 100;
            }

            return {
                pondName: pond.pondName,
                samplingDate: date,
                doc: computeDoc(pond.nettingDoc, nettingEpoch, date),
                stocking,
                sdPsm: pond.nettingSurvivalNumber == null ? null : Number(pond.nettingSurvivalNumber),
                counts,
                weights,
                locations,
                totalNumber,
                totalWeight,
                abw,
                previousAbw: prev ? prev.abw : null,
                previousAbwDate: prev ? prev.date : null,
                abwDiff: prev ? round2(abw - prev.abw) : null,
                castNetArea,
                pondAreaSqM,
                pondAreaHa: pond.stockingHectares == null ? null : Number(pond.stockingHectares),
                piecesPerSqM,
                popCount,
                sr,
                previousSr,
                srDiff: previousSr === null ? null : sr - previousSr,
                expBM,
            };
        });

        rows.sort((a, b) => String(a.pondName).localeCompare(String(b.pondName)));
        return { date, rows, maxThrows };
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};
