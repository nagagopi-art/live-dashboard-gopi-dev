import moment from 'moment-timezone';
import { logger } from '../logger.js';
import { pool } from './db_context.js';
import { driver } from './neo4j_context.js';

const WRITE_ENABLED = process.env.WEEKLY_TCF_WRITE !== 'false';
export const getFridayThursdayWeek = (date) => {
    const d = moment(date, 'YYYY-MM-DD', true).isValid()
        ? moment(date, 'YYYY-MM-DD')
        : moment(date);
    // days since the most recent Friday (Fri=0, Sat=1, ... Thu=6)
    const offsetFromFriday = (d.day() - 5 + 7) % 7;
    const weekStart = d.clone().subtract(offsetFromFriday, 'days');
    const weekEnd = weekStart.clone().add(6, 'days');
    return {
        weekStart: weekStart.format('YYYY-MM-DD'),
        weekEnd: weekEnd.format('YYYY-MM-DD'),
    };
};

export const getCurrentPartialWeek = (today) => {
    const { weekStart } = getFridayThursdayWeek(today);
    return {
        weekStart,
        weekEnd: moment(today).format('YYYY-MM-DD'),
    };
};
export const getActiveCropPondsFromDB = async (farmId) => {
    const session = driver.session();
    try {
        // Only active crops that have at least one Netting — netting-less crops
        // are skipped at the DB so they are never fetched or processed.
        const query = farmId
            ? `
                MATCH (frm:Farm{id:$farmId})-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
                MATCH (p)<-[:HAS]-(c:Crop{status:'ACTIVE'})<-[:CROPS_CONTAINS]-(:Crops)
                WHERE (c)-[:HAS]->(:Netting)
                RETURN c.id AS cropId, p.id AS pondId, frm.id AS farmId, frm.name AS farmName
              `
            : `
                MATCH (p:Pond)<-[:HAS]-(c:Crop{status:'ACTIVE'})<-[:CROPS_CONTAINS]-(:Crops)
                WHERE (c)-[:HAS]->(:Netting)
                OPTIONAL MATCH (p)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
                RETURN c.id AS cropId, p.id AS pondId, frm.id AS farmId, frm.name AS farmName
              `;
        const result = await session.run(query, farmId ? { farmId } : {});
        return result.records
            .map((record) => ({
                cropId: record.get('cropId'),
                pondId: record.get('pondId'),
                farmId: record.get('farmId') ?? '',
                farmName: record.get('farmName') ?? '',
            }))
            .filter((row) => row.cropId && row.pondId);
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const getCropStockingDateFromDB = async (cropId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (c:Crop{id:$cropId})-[:HAS]->(s:Stocking)
            RETURN s.stockingDate AS stockingDate
            ORDER BY s.stockingDate ASC
            LIMIT 1
        `;
        const result = await session.run(query, { cropId });
        if (result.records.length === 0) return null;
        const epoch = Number(result.records[0].get('stockingDate'));
        if (!epoch || epoch <= 0) return null;
        return moment(epoch * 1000).format('YYYY-MM-DD');
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};

export const resolveNettingDate = ({ name, date, createdDateTime, createdAt } = {}) => {
    // `name` is day-first: D/M/YYYY or DD/MM/YYYY (e.g. "29/4/2026", "5/12/2026").
    if (name) {
        const d = moment(name, ['D/M/YYYY', 'DD/MM/YYYY'], true);
        if (d.isValid()) return d.format('YYYY-MM-DD');
    }
    if (date) {
        const d = moment(date, 'YYYY-MM-DD', true).isValid()
            ? moment(date, 'YYYY-MM-DD')
            : moment(date);
        if (d.isValid()) return d.format('YYYY-MM-DD');
    }
    if (createdDateTime != null && Number(createdDateTime) > 0) {
        // stored as epoch SECONDS across the netting code
        return moment(Number(createdDateTime) * 1000).format('YYYY-MM-DD');
    }
    if (createdAt) {
        const d = moment(createdAt);
        if (d.isValid()) return d.format('YYYY-MM-DD');
    }
    return null;
};

export const getNettingsForCropFromDB = async (cropId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (c:Crop{id:$cropId})-[:HAS]->(n:Netting)
            RETURN n.id AS id,
                   n.name AS name,
                   n.date AS date,
                   n.biomass AS biomass,
                   n.weeklyBiomass AS weeklyBiomass,
                   n.createdDateTime AS createdDateTime,
                   toString(n.createdAt) AS createdAt
            ORDER BY n.createdDateTime ASC, n.createdAt ASC
        `;
        const result = await session.run(query, { cropId });
        return result.records
            .map((record) => {
                const raw = {
                    id: record.get('id'),
                    name: record.get('name'),
                    date: record.get('date'),
                    biomass: record.get('biomass'),
                    weeklyBiomass: record.get('weeklyBiomass'),
                    createdDateTime: record.get('createdDateTime'),
                    createdAt: record.get('createdAt'),
                };
                // resolvedDate drives the Fri->Thu week; keep raw fields too.
                return { ...raw, resolvedDate: resolveNettingDate(raw) };
            })
            .filter((n) => n.resolvedDate) // drop only nettings with no usable date at all
            .sort((a, b) => a.resolvedDate.localeCompare(b.resolvedDate));
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};
export const getEffectiveDailyFeedFromDB = async (pondId, startDate, endDate) => {
    try {
        const sql = `
            WITH dispensed AS (
                SELECT date::date AS date, COALESCE(SUM(dispensed_feed), 0) AS feed
                FROM iot.feeder_readings_timewise_agg_sync
                WHERE pond_id = $1
                  AND date BETWEEN $2::date AND $3::date
                GROUP BY date::date
            ),
            adjusted AS (
                SELECT date::date AS date, COALESCE(SUM(adjusted_feed), 0) AS feed
                FROM iot.pond_daily_feed
                WHERE pond_id = $1
                  AND date BETWEEN $2::date AND $3::date
                GROUP BY date::date
            )
            SELECT
                COALESCE(a.date, d.date)::text AS date,
                -- adjusted_feed replaces dispensed_feed when an adjusted row exists
                COALESCE(a.feed, d.feed, 0)    AS "effectiveFeed"
            FROM dispensed d
            FULL OUTER JOIN adjusted a ON a.date = d.date
            ORDER BY date;
        `;
        const result = await pool.query(sql, [pondId, startDate, endDate]);
        return result.rows.map((r) => ({
            date: r.date,
            effectiveFeed: Number(r.effectiveFeed) || 0,
        }));
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const computeNettingTcfSeries = async (nettings, stockingDate, sumFeed) => {
    const series = [];

    for (const netting of nettings) {
        const nettingDate = netting.resolvedDate || netting.date;
        const { weekStart, weekEnd } = getFridayThursdayWeek(nettingDate);

        // weeklyTcf: only this netting's Fri->Thu week.
        const weeklyTcf = Number(await sumFeed(weekStart, weekEnd)) || 0;

        // tcf: continuous feed from stocking date -> this netting's week end.
        const tcfStart = stockingDate || weekStart;
        const tcf = Number(await sumFeed(tcfStart, weekEnd)) || 0;

        series.push({
            nettingId: netting.id,
            date: nettingDate,
            weekStart,
            weekEnd,
            weeklyTcf: Number(weeklyTcf.toFixed(2)),
            tcf: Number(tcf.toFixed(2)),
        });
    }

    return series;
};

export const buildCropTcfSeries = async ({ cropId, pondId, stockingDate }, nettings) => {
    if (!nettings.length) {
        return { cropId, pondId, series: [] };
    }

    const firstWeek = getFridayThursdayWeek(nettings[0].resolvedDate || nettings[0].date);
    const lastWeek = getFridayThursdayWeek(
        nettings[nettings.length - 1].resolvedDate || nettings[nettings.length - 1].date
    );

    const spanStart =
        stockingDate && stockingDate < firstWeek.weekStart ? stockingDate : firstWeek.weekStart;

    const dailyFeed = await getEffectiveDailyFeedFromDB(pondId, spanStart, lastWeek.weekEnd);

    const feedByDate = new Map(dailyFeed.map((row) => [row.date, row.effectiveFeed]));

    const sumFeed = async (startDate, endDate) => {
        let total = 0;
        const cursor = moment(startDate);
        const end = moment(endDate);
        while (cursor.isSameOrBefore(end)) {
            total += feedByDate.get(cursor.format('YYYY-MM-DD')) || 0;
            cursor.add(1, 'day');
        }
        return total;
    };

    const series = await computeNettingTcfSeries(nettings, stockingDate, sumFeed);
    return { cropId, pondId, series };
};

export const persistNettingTcfSeriesToDB = async (series, nettingsById, session) => {
    if (!series.length) return;

    if (!WRITE_ENABLED) {
        // Writes disabled: compute-only mode. Nothing is written to Neo4j.
        logger.info(
            `[weekly-tcf] WRITE_ENABLED=false — skipping persist of ${series.length} nettings`
        );
        return;
    }

    const ownSession = !session;
    const s = session || driver.session();
    try {
        const updates = series.map((row) => {
            const netting = nettingsById.get(row.nettingId);
            const biomass = Number(netting?.biomass) || 0;
            const weeklyBiomass = Number(netting?.weeklyBiomass) || 0;
            const fcr = biomass !== 0 ? Number((row.tcf / biomass).toFixed(2)) : 0;
            const weeklyFcr =
                weeklyBiomass !== 0
                    ? Number((row.weeklyTcf / weeklyBiomass).toFixed(2))
                    : 0;
            return {
                id: row.nettingId,
                weeklyTcf: row.weeklyTcf,
                tcf: row.tcf,
                fcr,
                weeklyFcr,
            };
        });

        await s.run(
            `
            UNWIND $updates AS u
            MATCH (n:Netting{id:u.id})
            SET n.weeklyTcf = u.weeklyTcf,
                n.tcf       = u.tcf,
                n.fcr       = u.fcr,
                n.weeklyFcr = u.weeklyFcr,
                n.updatedAt = datetime()
            `,
            { updates }
        );
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        if (ownSession) await s.close();
    }
};
