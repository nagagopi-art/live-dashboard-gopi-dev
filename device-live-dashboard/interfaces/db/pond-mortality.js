import { logger } from '../logger.js';
import { pool } from './db_context.js';
import { driver } from './neo4j_context.js';

// DOC for a given date = the latest netting's stored doc, rolled forward by the whole
// days between the netting date and that date (offset negative for dates before the
// netting). nettingEpoch is epoch SECONDS; observationDate is 'YYYY-MM-DD'. When there
// is no netting date, DOC is just the base nettingDoc.
export const computeDoc = (nettingDoc, nettingEpoch, observationDate) => {
    const base = Number(nettingDoc) || 0;
    if (nettingEpoch == null || !observationDate) return base;
    const MS_PER_DAY = 86400000;
    const nettingDay = Math.floor((Number(nettingEpoch) * 1000) / MS_PER_DAY);
    const obsDay = Math.floor(new Date(`${observationDate}T00:00:00Z`).getTime() / MS_PER_DAY);
    return base + (obsDay - nettingDay);
};

export const getPondMortalityExcelData = async (farmId, startDate, endDate, tz = 'Asia/Kolkata') => {
    // 1) Active-crop ponds for the farm (+ stocking date) from Neo4j.
    const session = driver.session();
    let ponds = [];
    try {
        // survivalNumber comes from the crop's LATEST netting node (by createdDateTime).
        const query = `
            MATCH (f:Farm {id: $farmId})
                -[:FARM_CONTAINS]->(s:Sector)
                -[:SECTOR_CONTAINS]->(p:Pond)
                <-[:HAS]-(c:Crop {status: 'ACTIVE'})
                <-[:CROPS_CONTAINS]-(:Crops)
            OPTIONAL MATCH (c)-[:HAS]->(st:Stocking)
            OPTIONAL MATCH (c)-[:HAS]->(n:Netting)
            WITH p, c, st, n
            ORDER BY n.createdDateTime DESC
            WITH p, c, st, head(collect(n)) AS n
            RETURN collect({
                pondId: p.id,
                pondName: COALESCE(p.name, ''),
                cropId: c.id,
                stockingDate: st.stockingDate,
                survivalNumber: COALESCE(n.survivalNumber, 0)
            }) AS result
        `;
        const res = await session.run(query, { farmId });
        ponds = res.records[0]?.get('result') || [];
    } finally {
        await session.close();
    }
    if (ponds.length === 0) return [];

    // 2) For each active pond, its latest mortality row in range + crop cumulative.
    const rows = [];
    for (const pond of ponds) {
        const latestRes = await pool.query(
            `SELECT crop_id AS "cropId", pond_name AS "pondName", acres, stocking, doc,
                    abw, fcr, biomass, checktray_count AS "checktrayCount",
                    shrimp_weight AS "shrimpWeight", dead_piece_count AS "deadPieceCount",
                    total_dead_piece AS "totalDeadPiece", daily_mortality_pct AS "dailyMortalityPct",
                    cast(observation_date as varchar) AS "observationDate"
             FROM bo.pond_mortality
             WHERE pond_id = $1
               AND observation_date BETWEEN $2 AND $3
             ORDER BY observation_date DESC, id DESC
             LIMIT 1`,
            [pond.pondId, startDate, endDate]
        );
        const row = latestRes.rows[0];
        if (!row) continue; // no mortality in range for this pond
        const cumRes = await pool.query(
            `SELECT COALESCE(SUM(dead_piece_count + checktray_count), 0) AS cum
             FROM bo.pond_mortality
             WHERE crop_id = $1 AND observation_date <= $2`,
            [row.cropId, row.observationDate]
        );
        const cumDeadPiece = Number(cumRes.rows[0].cum) || 0;
        const stocking = Number(row.stocking) || 0;
        const abw = Number(row.abw) || 0;
        const deadPieceCount = Number(row.deadPieceCount) || 0;
        const checktrayCount = Number(row.checktrayCount) || 0;

        const totalDeadPiece = deadPieceCount + checktrayCount;
        const biomass = (totalDeadPiece * abw) / 1000; // dead biomass for the day, kg

        rows.push({
            pondId: pond.pondId,
            pondName: pond.pondName || row.pondName,
            acres: Number(row.acres) || 0,
            stocking,
            observationDate: row.observationDate,
            doc: Number(row.doc) || 0,
            abw,
            fcr: Number(row.fcr) || 0,
            // Survival pieces from the crop's latest netting node (survivalNumber).
            survivalPcs: Number(pond.survivalNumber) || 0,
            deadPieceCount,
            checktrayCount,
            totalDeadPiece,
            shrimpWeight: Number(row.shrimpWeight) || 0,
            biomass,
            dailyMortalityPct: stocking > 0 ? (totalDeadPiece / stocking) * 100 : 0,
            cumDeadPiece,
            emsMortalityPct: stocking > 0 ? (cumDeadPiece / stocking) * 100 : 0,
            estBiomassLoss: biomass,
            estCumBiomassLoss: cumDeadPiece * abw,
            // DO / Temp AM & PM filled in below from iot.do.
            doAM: 0, doPM: 0, tempAM: 0, tempPM: 0,
        });
    }
    if (rows.length > 0) {
        const rowPondIds = [...new Set(rows.map(r => r.pondId).filter(Boolean))];

        const doClient = await pool.connect();
        let doRows = [];
        try {
            await doClient.query(`SET time zone '${tz}'`);
            const doRes = await doClient.query(
                `SELECT DISTINCT ON (pond_id, epoch_date::date, to_char(epoch_date, 'AM'))
                        pond_id AS "pondId",
                        cast(epoch_date::date as varchar) AS "date",
                        to_char(epoch_date, 'AM') AS meridiem,
                        LAST_VALUE("do") OVER w  AS "doVal",
                        LAST_VALUE(temp)  OVER w  AS "tempVal"
                 FROM iot."do"
                 WHERE pond_id = ANY($1)
                   AND epoch_date >= $2::date
                   AND epoch_date < $3::date + interval '1 day'
                 WINDOW w AS (
                    PARTITION BY pond_id, epoch_date::date, to_char(epoch_date, 'AM')
                    ORDER BY epoch_date ASC
                    ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
                 )`,
                [rowPondIds, startDate, endDate]
            );
            doRows = doRes.rows;
        } finally {
            doClient.release();
        }
        // key: `${pondId}|${date}` -> { AM:{do,temp}, PM:{do,temp} }
        const doMap = new Map();
        for (const d of doRows) {
            const key = `${d.pondId}|${d.date}`;
            if (!doMap.has(key)) doMap.set(key, {});
            doMap.get(key)[d.meridiem] = { do: Number(d.doVal) || 0, temp: Number(d.tempVal) || 0 };
        }
        for (const r of rows) {
            const m = doMap.get(`${r.pondId}|${r.observationDate}`) || {};
            r.doAM = m.AM?.do ?? 0;
            r.tempAM = m.AM?.temp ?? 0;
            r.doPM = m.PM?.do ?? 0;
            r.tempPM = m.PM?.temp ?? 0;
        }
    }

    // Sort by pond name for a stable, readable sheet.
    rows.sort((a, b) => String(a.pondName).localeCompare(String(b.pondName)));
    return rows;
};

// Per-date variant of the pond mortality report: returns one entry per date in
// [startDate, endDate] -> { date, rows }. Each date's rows are the active-crop ponds
// that have a mortality row ON that date. Daily columns are that date's values;
// cumulative columns (cumDeadPiece/emsMortalityPct/estCumBiomassLoss) are computed
// up to & including that date. Dates with no data return an empty rows array.
export const getPondMortalityExcelDataByDate = async (farmId, startDate, endDate, tz = 'Asia/Kolkata') => {
    // 1) Active-crop ponds (+ survivalNumber from latest netting).
    const session = driver.session();
    let ponds = [];
    try {
        const res = await session.run(
            `MATCH (f:Farm {id: $farmId})
                -[:FARM_CONTAINS]->(:Sector)
                -[:SECTOR_CONTAINS]->(p:Pond)
                <-[:HAS]-(c:Crop {status: 'ACTIVE'})
                <-[:CROPS_CONTAINS]-(:Crops)
             OPTIONAL MATCH (c)-[:HAS]->(n:Netting)
             WITH p, c, n ORDER BY n.createdDateTime DESC
             WITH p, c, head(collect(n)) AS n
             RETURN collect({ pondId: p.id, pondName: COALESCE(p.name, ''),
                              survivalNumber: COALESCE(n.survivalNumber, 0),
                              tcf: COALESCE(n.tcf, 0),
                              nettingDoc: COALESCE(n.doc, 0),
                              nettingEpoch: n.createdDateTime }) AS result`,
            { farmId }
        );
        ponds = res.records[0]?.get('result') || [];
    } finally {
        await session.close();
    }
    const survivalByPond = new Map(ponds.map(p => [p.pondId, Number(p.survivalNumber) || 0]));
    const tcfByPond = new Map(ponds.map(p => [p.pondId, Number(p.tcf) || 0]));
    const nameByPond = new Map(ponds.map(p => [p.pondId, p.pondName]));
    // For DOC: base netting doc + days elapsed from the netting date to each sheet's
    // observation date (offset can be negative for dates before the netting).
    const nettingDocByPond = new Map(ponds.map(p => [p.pondId, Number(p.nettingDoc) || 0]));
    const nettingEpochByPond = new Map(ponds.map(p => {
        const e = p.nettingEpoch;
        return [p.pondId, e != null ? Number(e.toNumber ? e.toNumber() : e) : null];
    }));
    const pondIds = ponds.map(p => p.pondId);

    // Ordered date columns across the range.
    const dates = [];
    for (let d = new Date(`${startDate}T00:00:00Z`); d <= new Date(`${endDate}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
        dates.push(d.toISOString().slice(0, 10));
    }
    if (pondIds.length === 0) return dates.map(date => ({ date, rows: [] }));

    // 2) All mortality rows for these ponds within the range, grouped by date.
    const mortRes = await pool.query(
        `SELECT crop_id AS "cropId", pond_id AS "pondId", pond_name AS "pondName",
                acres, stocking, doc, abw, fcr,
                checktray_count AS "checktrayCount", shrimp_weight AS "shrimpWeight",
                dead_piece_count AS "deadPieceCount",
                cast(observation_date as varchar) AS "observationDate"
         FROM bo.pond_mortality
         WHERE pond_id = ANY($1) AND observation_date BETWEEN $2 AND $3`,
        [pondIds, startDate, endDate]
    );

    // 3) DO/Temp per pond+date for the whole range (one tz-scoped query).
    const doMap = new Map();
    {
        const doClient = await pool.connect();
        try {
            await doClient.query(`SET time zone '${tz}'`);
            const doRes = await doClient.query(
                `SELECT DISTINCT ON (pond_id, epoch_date::date, to_char(epoch_date, 'AM'))
                        pond_id AS "pondId", cast(epoch_date::date as varchar) AS "date",
                        to_char(epoch_date, 'AM') AS meridiem,
                        LAST_VALUE("do") OVER w AS "doVal", LAST_VALUE(temp) OVER w AS "tempVal"
                 FROM iot."do"
                 WHERE pond_id = ANY($1) AND epoch_date >= $2::date AND epoch_date < $3::date + interval '1 day'
                 WINDOW w AS (PARTITION BY pond_id, epoch_date::date, to_char(epoch_date, 'AM')
                              ORDER BY epoch_date ASC ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)`,
                [pondIds, startDate, endDate]
            );
            for (const d of doRes.rows) {
                const key = `${d.pondId}|${d.date}`;
                if (!doMap.has(key)) doMap.set(key, {});
                doMap.get(key)[d.meridiem] = { do: Number(d.doVal) || 0, temp: Number(d.tempVal) || 0 };
            }
        } finally {
            doClient.release();
        }
    }

    // 4) Cumulative dead pieces per crop up to each date. Pull every crop's rows once
    // and accumulate in JS (cheaper than a query per pond per date).
    const cropIds = [...new Set(mortRes.rows.map(r => r.cropId).filter(Boolean))];
    const cumByCropDate = new Map(); // `${cropId}|${date}` -> cumulative dead pcs
    if (cropIds.length > 0) {
        const cumRes = await pool.query(
            `SELECT crop_id AS "cropId", cast(observation_date as varchar) AS "date",
                    SUM(dead_piece_count + checktray_count) AS "dayTotal"
             FROM bo.pond_mortality
             WHERE crop_id = ANY($1)
             GROUP BY crop_id, observation_date
             ORDER BY crop_id, observation_date`,
            [cropIds]
        );
        const runningByCrop = new Map();
        for (const r of cumRes.rows) {
            const running = (runningByCrop.get(r.cropId) || 0) + Number(r.dayTotal);
            runningByCrop.set(r.cropId, running);
            cumByCropDate.set(`${r.cropId}|${r.date}`, running);
        }
    }

    // 5) Index mortality rows by date.
    const byDate = new Map();
    for (const r of mortRes.rows) {
        if (!byDate.has(r.observationDate)) byDate.set(r.observationDate, []);
        byDate.get(r.observationDate).push(r);
    }

    // 6) Build the per-date output.
    return dates.map((date) => {
        const dayRows = (byDate.get(date) || []).map((row) => {
            const stocking = Number(row.stocking) || 0;
            const abw = Number(row.abw) || 0;
            const deadPieceCount = Number(row.deadPieceCount) || 0;
            const checktrayCount = Number(row.checktrayCount) || 0;
            const totalDeadPiece = deadPieceCount + checktrayCount;
            const biomass = (totalDeadPiece * abw) / 1000;
            // cumulative up to & including this date for the crop.
            const cumDeadPiece = cumByCropDate.get(`${row.cropId}|${date}`) || 0;
            const m = doMap.get(`${row.pondId}|${date}`) || {};
            const survivalPcs = survivalByPond.get(row.pondId) || 0;
            const acres = Number(row.acres) || 0;
            // DOC = latest netting doc rolled forward to this sheet's observation date.
            const doc = computeDoc(nettingDocByPond.get(row.pondId), nettingEpochByPond.get(row.pondId), date);
            return {
                pondId: row.pondId,
                pondName: nameByPond.get(row.pondId) || row.pondName,
                // Stored value is acres; convert to hectares for the "Hectares" column.
                hectares: acres * 0.404686,
                stocking,
                observationDate: date,
                doc,
                abw,
                fcr: Number(row.fcr) || 0,
                // Total Feed = latest netting TCF (crop-level, same across dates).
                totalFeed: tcfByPond.get(row.pondId) || 0,
                // BM = standing biomass = survival pcs * abw, in kg.
                bm: (survivalPcs * abw) / 1000,
                survivalPcs,
                deadPieceCount,
                checktrayCount,
                totalDeadPiece,
                // "Biomass (kg)" column holds shrimp weight (per report spec).
                shrimpWeight: Number(row.shrimpWeight) || 0,
                cumDeadPiece,
                emsMortalityPct: stocking > 0 ? (cumDeadPiece / stocking) * 100 : 0,
                // Est. Biomass loss = dead biomass = totalDeadPiece * abw / 1000 (kg).
                estBiomassLoss: biomass,
                estCumBiomassLoss: cumDeadPiece * abw,
                doAM: m.AM?.do ?? 0, tempAM: m.AM?.temp ?? 0,
                doPM: m.PM?.do ?? 0, tempPM: m.PM?.temp ?? 0,
            };
        });
        dayRows.sort((a, b) => String(a.pondName).localeCompare(String(b.pondName)));
        return { date, rows: dayRows };
    });
};

// Builds the "Daily Mortality" date-grid dataset for a farm over [startDate, endDate]:
// one row per ACTIVE-crop pond, with that day's total dead pieces (dead_piece_count +
// checktray_count) for every date in the range, plus:
//   - stocking, doc (from the pond's latest mortality row in range)
//   - cumMortalityPct : (SUM of the range's daily dead pieces / stocking) * 100
// Returns { dates: [...], rows: [{ pondName, stocking, doc, daily: {date: pcs}, cumDead, cumMortalityPct }] }.
export const getDailyMortalityGridData = async (farmId, startDate, endDate) => {
    // 1) Active-crop ponds for the farm.
    const session = driver.session();
    let ponds = [];
    try {
        const res = await session.run(
            `MATCH (f:Farm {id: $farmId})
                -[:FARM_CONTAINS]->(:Sector)
                -[:SECTOR_CONTAINS]->(p:Pond)
                <-[:HAS]-(c:Crop {status: 'ACTIVE'})
                <-[:CROPS_CONTAINS]-(:Crops)
             RETURN collect({ pondId: p.id, pondName: COALESCE(p.name, '') }) AS result`,
            { farmId }
        );
        ponds = res.records[0]?.get('result') || [];
    } finally {
        await session.close();
    }
    if (ponds.length === 0) return { dates: [], rows: [] };

    // 2) Build the ordered list of date columns across the range (inclusive).
    const dates = [];
    for (let d = new Date(`${startDate}T00:00:00Z`); d <= new Date(`${endDate}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
        dates.push(d.toISOString().slice(0, 10));
    }

    // 3) One query: per pond+date total dead pieces within the range.
    const pondIds = ponds.map(p => p.pondId);
    const dailyRes = await pool.query(
        `SELECT pond_id AS "pondId",
                cast(observation_date as varchar) AS "date",
                SUM(dead_piece_count + checktray_count) AS "total"
         FROM bo.pond_mortality
         WHERE pond_id = ANY($1) AND observation_date BETWEEN $2 AND $3
         GROUP BY pond_id, observation_date`,
        [pondIds, startDate, endDate]
    );
    // pondId -> { date -> total }
    const dailyMap = new Map();
    for (const r of dailyRes.rows) {
        if (!dailyMap.has(r.pondId)) dailyMap.set(r.pondId, {});
        dailyMap.get(r.pondId)[r.date] = Number(r.total) || 0;
    }

    // 4) stocking + doc from each pond's latest mortality row in the range.
    const metaRes = await pool.query(
        `SELECT DISTINCT ON (pond_id) pond_id AS "pondId", stocking, doc
         FROM bo.pond_mortality
         WHERE pond_id = ANY($1) AND observation_date BETWEEN $2 AND $3
         ORDER BY pond_id, observation_date DESC, id DESC`,
        [pondIds, startDate, endDate]
    );
    const metaMap = new Map(metaRes.rows.map(r => [r.pondId, r]));

    // 5) Assemble rows (only ponds that have any mortality data in range).
    const rows = [];
    for (const pond of ponds) {
        const daily = dailyMap.get(pond.pondId);
        if (!daily) continue; // no mortality in range
        const meta = metaMap.get(pond.pondId) || {};
        const stocking = Number(meta.stocking) || 0;
        const cumDead = dates.reduce((s, dt) => s + (daily[dt] || 0), 0);
        rows.push({
            pondName: pond.pondName,
            stocking,
            doc: Number(meta.doc) || 0,
            daily,
            cumDead,
            cumMortalityPct: stocking > 0 ? (cumDead / stocking) * 100 : 0,
        });
    }
    rows.sort((a, b) => String(a.pondName).localeCompare(String(b.pondName)));
    return { dates, rows };
};

export const getPondMortalityFromDB = async ({ pondId, cropId, startDate, endDate }) => {
    try {
        const conditions = [];
        const params = [];
        if (pondId) { params.push(pondId); conditions.push(`pond_id = $${params.length}`); }
        if (cropId) { params.push(cropId); conditions.push(`crop_id = $${params.length}`); }
        if (startDate) { params.push(startDate); conditions.push(`observation_date >= $${params.length}`); }
        if (endDate) { params.push(endDate); conditions.push(`observation_date <= $${params.length}`); }

        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const sql = `
            SELECT
                id,
                crop_id           AS "cropId",
                pond_id           AS "pondId",
                pond_name         AS "pondName",
                acres,
                stocking,
                doc,
                abw,
                fcr,
                biomass,
                checktray_count   AS "checktrayCount",
                shrimp_weight     AS "shrimpWeight",
                dead_piece_count  AS "deadPieceCount",
                total_dead_piece  AS "totalDeadPiece",
                cast(observation_date as varchar) AS "observationDate",
                created_at        AS "createdAt",
                updated_at        AS "updatedAt"
            FROM bo.pond_mortality
            ${where}
            ORDER BY observation_date DESC, id DESC
        `;
        const result = await pool.query(sql, params);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const insertPondMortalityToDB = async (data) => {
    const {
        cropId, pondId, pondName, acres, stocking, doc, abw, fcr,
        observationDate
    } = data;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const dayRes = await client.query(
            `SELECT
                COALESCE(SUM(dead_piece_count), 0)                      AS dead_pieces,
                COALESCE(SUM(checktray_count), 0)                       AS checktray,
                COALESCE(SUM(shrimp_weight), 0)                         AS shrimp_weight,
                COALESCE(SUM(dead_piece_count + checktray_count), 0)    AS total
             FROM bo.truck_feed
             WHERE pond_id = $1 AND date = $2`,
            [pondId, observationDate]
        );
        const deadPieceCount = Number(dayRes.rows[0].dead_pieces) || 0;
        const checktrayCount = Number(dayRes.rows[0].checktray) || 0;
        const shrimpWeight   = Number(dayRes.rows[0].shrimp_weight) || 0;
        const totalDeadPiece = Number(dayRes.rows[0].total) || 0;

        const dailyMortalityPct = stocking > 0 ? (totalDeadPiece / stocking) * 100 : 0;
        const biomass = (totalDeadPiece * abw) / 1000;

        const upsertRes = await client.query(
            `INSERT INTO bo.pond_mortality (
                crop_id, pond_id, pond_name, acres, stocking, doc, abw, fcr, biomass,
                checktray_count, shrimp_weight, dead_piece_count,
                total_dead_piece, daily_mortality_pct,
                observation_date, created_at, updated_at
             ) VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8, $9,
                $10, $11, $12,
                $13, $14,
                $15, current_timestamp, current_timestamp
             )
             ON CONFLICT ON CONSTRAINT pond_mortality_unique_pond_date
             DO UPDATE SET
                crop_id           = EXCLUDED.crop_id,
                pond_name         = EXCLUDED.pond_name,
                acres             = EXCLUDED.acres,
                stocking          = EXCLUDED.stocking,
                doc               = EXCLUDED.doc,
                abw               = EXCLUDED.abw,
                fcr               = EXCLUDED.fcr,
                biomass           = EXCLUDED.biomass,
                checktray_count   = EXCLUDED.checktray_count,
                shrimp_weight     = EXCLUDED.shrimp_weight,
                dead_piece_count  = EXCLUDED.dead_piece_count,
                total_dead_piece    = EXCLUDED.total_dead_piece,
                daily_mortality_pct = EXCLUDED.daily_mortality_pct,
                updated_at          = current_timestamp
             RETURNING *`,
            [
                cropId, pondId, pondName, acres, stocking, doc, abw, fcr, biomass,
                checktrayCount, shrimpWeight, deadPieceCount,
                totalDeadPiece, dailyMortalityPct,
                observationDate
            ]
        );

        await client.query('COMMIT');
        return upsertRes.rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        logger.error(error.message);
        throw error;
    } finally {
        client.release();
    }
};
