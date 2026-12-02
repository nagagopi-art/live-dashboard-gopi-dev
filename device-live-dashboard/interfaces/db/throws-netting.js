import { nanoid } from 'nanoid';
import { logger } from '../logger.js';
import { pool } from './db_context.js';
import { driver } from './neo4j_context.js';
import { getTotalCumulativeFeedFromTimewiseAgg } from './feeder-sensor.js';

export const isThrowsNettingEnabled = () => process.env.THROWS_NETTING_ENABLED === 'true';

const MIN_THROWS_FOR_NETTING = 3;
const MAX_THROWS_FOR_NETTING = 8;
const CAST_NET_AREA_PER_THROW = 7;
const SQ_M_PER_ACRE = 4046.8564224;
const SQ_M_PER_HECTARE = 10000;
const SECONDS_PER_DAY = 86400;

// Same rule as pondAreaSqMFrom in throws.js (kept local to avoid a circular import):
// Stocking.hectares when set, else the pond's acres; 2 decimals.
const pondAreaSqMFrom = (hectares, acres) => {
    const ha = Number(hectares);
    const sqM = Number.isFinite(ha) && ha > 0 ? ha * SQ_M_PER_HECTARE : (Number(acres) || 0) * SQ_M_PER_ACRE;
    return Number(sqM.toFixed(2));
};
// A survival rate above this is impossible (more shrimp sampled than were stocked). The
// netting is still written — only a warning is logged — so bad input is visible in the
// data rather than showing up as a netting that silently never appears.
const IMPLAUSIBLE_SURVIVAL_RATE = 100;

const NETTING_SOURCE = 'throws';

const toNumber = (value) => {
    if (value == null) return null;
    return Number(value.toNumber ? value.toNumber() : value);
};

const epochSecondsOf = (dateStr) => Math.floor(new Date(`${dateStr}T00:00:00Z`).getTime() / 1000);

// The netting's `name`, in d/M/yyyy with no leading zeros (2026-08-04 -> 4/8/2026).
// This is the format the frontend parses; `date` stays ISO for comparisons.
const formatDisplayDate = (dateStr) => {
    const [year, month, day] = dateStr.split('-');
    return `${Number(day)}/${Number(month)}/${year}`;
};

const addDays = (dateStr, days) => {
    const d = new Date(`${dateStr}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
};
const getNettingContext = async (pondId, date) => {
    const session = driver.session();
    try {
        const result = await session.run(
            `MATCH (p:Pond {id: $pondId})<-[:HAS]-(c:Crop {status: 'ACTIVE'})<-[:CROPS_CONTAINS]-(:Crops)
             OPTIONAL MATCH (c)-[:HAS]->(s:Stocking)
             WITH p, c, s LIMIT 1
             WITH p, c, s,
                  [n IN [(c)-[:HAS]->(x:Netting)
                            WHERE x.date IS NOT NULL OR x.createdDateTime IS NOT NULL
                         | { abw: x.abw,
                             effectiveDate: COALESCE(
                                x.date,
                                toString(date(datetime({epochSeconds: toInteger(COALESCE(x.createdDateTime, 0))})))
                             ) }]
                   WHERE n.effectiveDate < $date] AS candidates
             WITH p, c, s,
                  reduce(best = null, n IN candidates |
                     CASE WHEN best IS NULL OR n.effectiveDate > best.effectiveDate THEN n ELSE best END
                  ) AS prevPick
             RETURN {
                cropId: c.id,
                acres: COALESCE(p.acres, 0),
                stocking: COALESCE(s.totalTransferredCount, 0),
                stockingHectares: s.hectares,
                stockingDate: s.stockingDate,
                stockingAbw: COALESCE(s.averageAbw, 0),
                prevAbw: prevPick.abw,
                prevDate: prevPick.effectiveDate
             } AS ctx`,
            { pondId, date, source: NETTING_SOURCE }
        );
        if (result.records.length === 0) return null;
        const ctx = result.records[0].get('ctx');
        return {
            cropId: ctx.cropId,
            acres: Number(ctx.acres) || 0,
            stocking: Number(ctx.stocking) || 0,
            stockingHectares: ctx.stockingHectares == null ? null : Number(ctx.stockingHectares),
            stockingDate: toNumber(ctx.stockingDate),
            stockingAbw: Number(ctx.stockingAbw) || 0,
            prevAbw: ctx.prevAbw == null ? null : Number(ctx.prevAbw),
            prevDate: ctx.prevDate || null,
        };
    } finally {
        await session.close();
    }
};
// Farm + pond identity of a pond, for the pop count audit rows.
const POND_IDENTITY = `OPTIONAL MATCH (f:Farm)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p)`;

// Deletes the pond+date's throws-derived netting(s). Returns one snapshot per deleted
// node -- { nettingId, cropId, farmId, pondName, values } with values = every property
// the node had -- so the caller can audit what was removed. [] when none existed.
export const deleteThrowsNetting = async (pondId, date) => {
    const session = driver.session();
    try {
        const res = await session.run(
            `MATCH (p:Pond {id: $pondId})<-[:HAS]-(c:Crop {status: 'ACTIVE'})
             MATCH (c)-[:HAS]->(n:Netting {date: $date, createdFrom: $source})
             ${POND_IDENTITY}
             WITH n, c, p, f, properties(n) AS values
             DETACH DELETE n
             RETURN values, c.id AS cropId, f.id AS farmId, p.name AS pondName`,
            { pondId, date, source: NETTING_SOURCE }
        );
        return res.records.map(r => ({
            nettingId: r.get('values').id ?? null,
            cropId: r.get('cropId'),
            farmId: r.get('farmId'),
            pondName: r.get('pondName'),
            values: r.get('values'),
        }));
    } finally {
        await session.close();
    }
};

// Sets the pop count of a pond+date's throws netting by hand. Everything derived
// from the pop count (survival, biomass, FCR) is recomputed from it; the throw-based
// fields (throwsUsed, piecesPerSqM, castNetArea, pondAreaSqM) are left as they were,
// so they will no longer multiply out to popCount -- that mismatch is accepted.
// popCountEdited marks the override; the next throw change for this pond+date
// recalculates from throws and clears it (upsertNettingFromThrows).
// Returns { nettingId, cropId, farmId, pondName, oldValues, newValues } -- oldValues
// holding the edited fields as they were -- or null when there is no throws netting.
export const editThrowsNettingPopCount = async (pondId, date, popCount) => {
    const ctx = await getNettingContext(pondId, date);
    if (!ctx) return null;

    const session = driver.session();
    try {
        const found = await session.run(
            `MATCH (p:Pond {id: $pondId})<-[:HAS]-(c:Crop {status: 'ACTIVE'})<-[:CROPS_CONTAINS]-(:Crops)
             MATCH (c)-[:HAS]->(n:Netting {date: $date, createdFrom: $source})
             ${POND_IDENTITY}
             RETURN properties(n) AS values, c.id AS cropId, f.id AS farmId, p.name AS pondName
             LIMIT 1`,
            { pondId, date, source: NETTING_SOURCE }
        );
        if (found.records.length === 0) return null;
        const old = found.records[0].get('values');
        const abw = Number(old.abw) || 0;
        const awg = Number(old.awg) || 0;
        const tcfKg = Number(old.tcf) || 0;
        const weeklyTcfKg = Number(old.weeklyTcf) || 0;

        // Same formulas as upsertNettingFromThrows, driven by the edited pop count.
        const survivalRate = ctx.stocking > 0 ? (popCount / ctx.stocking) * 100 : 0;
        const survivalNumber = (ctx.stocking * survivalRate) / 100;
        const biomassKg = (survivalNumber * abw) / 1000;
        const weeklyBiomassKg = ctx.prevDate == null ? biomassKg : (survivalNumber * awg) / 1000;
        const fcr = biomassKg > 0 ? tcfKg / biomassKg : 0;
        const weeklyFcr = weeklyBiomassKg > 0 && weeklyTcfKg > 0 ? weeklyTcfKg / weeklyBiomassKg : 0;

        const props = {
            popCount: Math.round(popCount),
            survivalRate: Number(survivalRate.toFixed(2)),
            growoutSurvival: Number(survivalRate.toFixed(2)),
            survivalNumber: Number(survivalNumber.toFixed(2)),
            biomass: Number(biomassKg.toFixed(2)),
            weeklyBiomass: Number(weeklyBiomassKg.toFixed(2)),
            fcr: Number(fcr.toFixed(2)),
            weeklyFcr: Number(weeklyFcr.toFixed(2)),
            popCountEdited: true,
        };
        await session.run(
            `MATCH (p:Pond {id: $pondId})<-[:HAS]-(c:Crop {status: 'ACTIVE'})<-[:CROPS_CONTAINS]-(:Crops)
             MATCH (c)-[:HAS]->(n:Netting {date: $date, createdFrom: $source})
             SET n += $props, n.updatedDateTime = $nowEpoch`,
            { pondId, date, source: NETTING_SOURCE, props, nowEpoch: Math.floor(Date.now() / 1000) }
        );
        logger.info(`[throws-netting] pond=${pondId} date=${date} popCount edited to ${props.popCount} (sr=${props.survivalRate}%)`);
        const oldValues = Object.fromEntries(Object.keys(props).map(k => [k, old[k] ?? null]));
        return {
            nettingId: old.id ?? null,
            cropId: found.records[0].get('cropId'),
            farmId: found.records[0].get('farmId'),
            pondName: found.records[0].get('pondName'),
            oldValues,
            newValues: props,
        };
    } finally {
        await session.close();
    }
};

// pondId -> edited pop count, for ponds whose throws netting on `date` has a hand-set
// pop count. Ponds without an override are absent, so callers fall back to the
// throws calculation.
export const getEditedPopCounts = async (pondIds, date) => {
    if (!pondIds || pondIds.length === 0) return new Map();
    const session = driver.session();
    try {
        const res = await session.run(
            `MATCH (p:Pond)<-[:HAS]-(c:Crop {status: 'ACTIVE'})-[:HAS]->(n:Netting {date: $date, createdFrom: $source})
             WHERE p.id IN $pondIds AND n.popCountEdited = true AND n.popCount IS NOT NULL
             RETURN p.id AS pondId, n.popCount AS popCount`,
            { pondIds, date, source: NETTING_SOURCE }
        );
        return new Map(res.records.map(r => [r.get('pondId'), toNumber(r.get('popCount'))]));
    } finally {
        await session.close();
    }
};

export const upsertNettingFromThrows = async (pondId, date) => {
    if (!isThrowsNettingEnabled()) return 'disabled';
    try {
        // 1) The pond's throws for this date, capped and in capture order.
        const throwsRes = await pool.query(
            `SELECT throw_count AS "throwCount", throw_weight AS "throwWeight"
             FROM (
                SELECT throw_count, throw_weight,
                       ROW_NUMBER() OVER (ORDER BY created_at ASC, id ASC) AS rn
                FROM bo.throws
                WHERE pond_id = $1 AND date = $2
             ) ranked
             WHERE rn <= ${MAX_THROWS_FOR_NETTING}`,
            [pondId, date]
        );
        const rows = throwsRes.rows;

        if (rows.length < MIN_THROWS_FOR_NETTING) {
            await deleteThrowsNetting(pondId, date);
            return `below-minimum (${rows.length} throws) — netting removed if present`;
        }

        const throwsUsed = rows.length;
        const totalCount = rows.reduce((s, r) => s + (Number(r.throwCount) || 0), 0);
        // ABW uses only throws with both weight and count entered (weight is optional).
        const weighed = rows.filter(r => Number(r.throwWeight) > 0 && Number(r.throwCount) > 0);
        const totalWeight = weighed.reduce((s, r) => s + Number(r.throwWeight), 0);
        const weighedCount = weighed.reduce((s, r) => s + Number(r.throwCount), 0);
        if (totalCount <= 0) return 'skipped: total count is zero';

        const ctx = await getNettingContext(pondId, date);
        if (!ctx) return 'skipped: no ACTIVE crop for pond';
        if (ctx.stocking <= 0) return 'skipped: stocking is zero';

        // 2) ABW (grams/piece) pooled across the date's throws, matching the report.
        const abw = weighedCount > 0 ? (totalWeight * 1000) / weighedCount : 0;

        const castNetArea = CAST_NET_AREA_PER_THROW * throwsUsed;
        // Rounded to 2 decimals before multiplying, matching the pop count API.
        const piecesPerSqM = Number((totalCount / castNetArea).toFixed(2));
        const pondAreaSqM = pondAreaSqMFrom(ctx.stockingHectares, ctx.acres);
        const popCount = Number((pondAreaSqM * piecesPerSqM).toFixed(2));

        const survivalRate = (popCount / ctx.stocking) * 100;
        // No upper bound on survivalRate: a rate above 100% means the throw counts imply
        // more shrimp than were stocked, which is a data problem for whoever reads the
        // netting to spot — not something to silently block the write over. Only
        // non-finite values are rejected, since NaN/Infinity would corrupt the node.
        if (!Number.isFinite(survivalRate)) {
            logger.error(
                `[throws-netting] pond=${pondId} date=${date} skipped: survivalRate is not finite ` +
                `(throws=${throwsUsed}, totalCount=${totalCount}, popCount=${popCount}, stocking=${ctx.stocking})`
            );
            return 'skipped: survivalRate is not finite';
        }
        // Logged as a warning so an implausible sample is still traceable after the fact.
        if (survivalRate > IMPLAUSIBLE_SURVIVAL_RATE) {
            logger.warn(
                `[throws-netting] pond=${pondId} date=${date} survivalRate ${survivalRate.toFixed(2)}% ` +
                `exceeds ${IMPLAUSIBLE_SURVIVAL_RATE}% — throw counts imply more shrimp than stocked ` +
                `(throws=${throwsUsed}, totalCount=${totalCount}, pcs/m2=${piecesPerSqM.toFixed(2)}, ` +
                `popCount=${Math.round(popCount)}, stocking=${ctx.stocking})`
            );
        }
        const survivalNumber = (ctx.stocking * survivalRate) / 100;

        // 3) DOC = whole days from stocking to the sampling date.
        const samplingEpoch = epochSecondsOf(date);
        const doc = ctx.stockingDate != null
            ? Math.floor((samplingEpoch - ctx.stockingDate) / SECONDS_PER_DAY)
            : 0;
        const isFirstNetting = ctx.prevDate == null;
        const baselineAbw = isFirstNetting ? ctx.stockingAbw : ctx.prevAbw;
        const awg = abw - (baselineAbw || 0);

        const baselineEpoch = isFirstNetting ? ctx.stockingDate : epochSecondsOf(ctx.prevDate);
        const spanDays = baselineEpoch != null
            ? (samplingEpoch - baselineEpoch) / SECONDS_PER_DAY
            : 0;
        const weeklyAwg = spanDays > 0 ? (awg / spanDays) * 7 : 0;

        // 4) Biomass in kg (the frontend converts to tons); weekly biomass also in kg.
        // abw is grams/piece, so /1000 gives kg.
        const biomassKg = (survivalNumber * abw) / 1000;
        // First netting of the crop: the whole standing biomass IS the period's gain.
        const weeklyBiomassKg = isFirstNetting
            ? biomassKg
            : (survivalNumber * awg) / 1000;

        // 5) Feed. getTotalCumulativeFeedFromTimewiseAgg already returns kg, so both the
        // cumulative and weekly figures are stored as-is.
        const stockingDateStr = ctx.stockingDate != null
            ? new Date(ctx.stockingDate * 1000).toISOString().slice(0, 10)
            : date;
        const [cumulative, weekly] = await Promise.all([
            getTotalCumulativeFeedFromTimewiseAgg(pondId, null, stockingDateStr, date),
            getTotalCumulativeFeedFromTimewiseAgg(pondId, null, addDays(date, -7), addDays(date, -1)),
        ]);
        const tcfKg = Number(cumulative?.totalDispensedFeed) || 0;
        const weeklyTcfKg = Number(weekly?.totalDispensedFeed) || 0;

        // FCR is a ratio, so it is unchanged by the unit switch as long as both operands
        // are kg — feed per unit of biomass.
        const fcr = biomassKg > 0 ? tcfKg / biomassKg : 0;
        const weeklyFcr = weeklyBiomassKg > 0 && weeklyTcfKg > 0 ? weeklyTcfKg / weeklyBiomassKg : 0;

        // 6) Write. MATCH the existing throws-derived node for this pond+date and SET it;
        //    CREATE only when absent. Keyed on createdFrom so app nettings are untouched.
        const props = {
            date,
            abw: Number(abw.toFixed(2)),
            awg: Number(awg.toFixed(2)),
            weeklyAwg: Number(weeklyAwg.toFixed(2)),
            count: totalCount,
            sampleWeight: Number(totalWeight.toFixed(2)),
            doc,
            survivalRate: Number(survivalRate.toFixed(2)),
            growoutSurvival: Number(survivalRate.toFixed(2)),
            selectedSurvival: 'growout',
            survivalNumber: Number(survivalNumber.toFixed(2)),
            biomass: Number(biomassKg.toFixed(2)),
            weeklyBiomass: Number(weeklyBiomassKg.toFixed(2)),
            tcf: Number(tcfKg.toFixed(2)),
            weeklyTcf: Number(weeklyTcfKg.toFixed(2)),
            fcr: Number(fcr.toFixed(2)),
            weeklyFcr: Number(weeklyFcr.toFixed(2)),
            throwsUsed,
            popCount: Math.round(popCount),
            piecesPerSqM: Number(piecesPerSqM.toFixed(2)),
            castNetArea,
            pondAreaSqM: Number(pondAreaSqM.toFixed(2)),
            createdFrom: NETTING_SOURCE,
            manualNetting: true,
            // A throw change means the throws are the source again: drop any hand-set
            // pop count (editThrowsNettingPopCount) for this pond+date.
            popCountEdited: false,
        };

        const session = driver.session();
        try {
            const res = await session.run(
                `MATCH (p:Pond {id: $pondId})<-[:HAS]-(c:Crop {status: 'ACTIVE'})<-[:CROPS_CONTAINS]-(:Crops)
                 OPTIONAL MATCH (c)-[:HAS]->(existing:Netting {date: $date, createdFrom: $source})
                 WITH c, existing LIMIT 1
                 FOREACH (_ IN CASE WHEN existing IS NULL THEN [1] ELSE [] END |
                    CREATE (c)-[:HAS]->(n:Netting)
                    SET n = $props,
                        n.id = $newId,
                        n.name = $displayName,
                        n.createdDateTime = $nowEpoch,
                        n.imageId = $nowEpoch,
                        n.nettingImgUrl = '', n.imageUrl = '', n.imgUrls = '',
                        n.detectedJson = '', n.gpsLocation = ''
                 )
                 FOREACH (n IN CASE WHEN existing IS NULL THEN [] ELSE [existing] END |
                    SET n += $props,
                        n.name = $displayName,
                        n.updatedDateTime = $nowEpoch
                 )
                 RETURN existing IS NULL AS created`,
                {
                    pondId,
                    date,
                    source: NETTING_SOURCE,
                    props,
                    newId: nanoid(),
                    displayName: formatDisplayDate(date),
                    nowEpoch: Math.floor(Date.now() / 1000),
                }
            );
            const created = res.records[0]?.get('created');
            const action = created ? 'created' : 'updated';
            logger.info(
                `[throws-netting] pond=${pondId} date=${date} ${action}: throws=${throwsUsed} ` +
                `abw=${props.abw} sr=${props.survivalRate}% survivalNumber=${props.survivalNumber} ` +
                `biomass=${props.biomass}kg doc=${doc}`
            );
            return action;
        } finally {
            await session.close();
        }
    } catch (error) {
        logger.error(`[throws-netting] pond=${pondId} date=${date} failed: ${error.message}`);
        return `error: ${error.message}`;
    }
};
