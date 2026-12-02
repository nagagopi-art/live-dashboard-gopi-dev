import { getSqlTimeZoneFromTimezone } from '../../utils.js';
import { logger } from '../logger.js';
import { pool } from './db_context.js'
import { driver } from './neo4j_context.js';
export const getAvgDoAndTemperatureFromDB = async (tz, pondIds) => {
    try {
        tz = getSqlTimeZoneFromTimezone(tz);
        const sql = `

                WITH time_ranges AS (
                    SELECT
                        generate_series(
                            date_trunc('day', CURRENT_DATE - interval '1 day'),
                            CURRENT_DATE,
                            interval '1 day'
                        ) AS day_date
                ),
                do_stats AS (
                    SELECT
                        date_trunc('day', epoch_date  ${tz}) AS day,
                        CASE
                            WHEN EXTRACT(HOUR FROM epoch_date  ${tz}) BETWEEN 0 AND 12
                            THEN '0-12'
                            ELSE '12-24'
                        END AS time_period,
                        ROUND(AVG("do")::numeric, 2) AS avg_do,
                        ROUND(AVG(temp)::numeric, 2) AS avg_temp,
                        pond_id 
                    FROM iot."do"
                    WHERE date(epoch_date  ${tz}) >= CURRENT_DATE - interval '1 day'
                        AND date(epoch_date  ${tz}) < CURRENT_DATE + interval '1 day'
                        AND   pond_id in  (${pondIds.map(x => `'${x}'`)})
                    GROUP BY
                        date_trunc('day', epoch_date  ${tz}),
                        CASE
                            WHEN EXTRACT(HOUR FROM epoch_date  ${tz}) BETWEEN 0 AND 12
                            THEN '0-12'
                            ELSE '12-24'
                        END,
                        pond_id
                )
                SELECT
                    pond_id AS "pondId",
                    to_char(tr.day_date, 'YYYY-MM-DD') AS date,
                    ds.time_period as "timePeriod",
                    COALESCE(ds.avg_do, 0) AS "avgDo",
                    COALESCE(ds.avg_temp, 0) AS "avgTemp"
                FROM time_ranges tr
                LEFT JOIN do_stats ds ON tr.day_date = ds.day
                ORDER BY
                    tr.day_date DESC,
                    ds.time_period;
       `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const fetchFilteredSectorsWithPonds = async (farmId, sectorIds) => {
    const session = driver.session();
    try {
        const query = `
        WITH $sectorIds AS sectorIds
        MATCH (f:Farm)-[:FARM_CONTAINS]->(s:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
        WHERE f.id = "${farmId}"
          AND (size(sectorIds) = 0 OR s.id IN sectorIds)
        WITH s, p
        ORDER BY s.name
        WITH s, collect([p.id, p.name]) AS sortedPondPairs
        WITH {sectorId: s.id, name: s.name, ponds: apoc.map.fromPairs(sortedPondPairs)} AS sectorMap
        WITH collect(sectorMap) AS sectorList
        WITH apoc.coll.sortMaps(sectorList, 'name') AS sortedSectors
        RETURN apoc.map.fromPairs(
          [pair IN sortedSectors | [pair.sectorId, {name: pair.name, ponds: pair.ponds}]]
        ) AS sectors;
        `;
        let reslut = await session.run(query, { sectorIds });
        return reslut.records;
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
}

export const getMorningEveningDOReportDataFromDB = async (tz, pondIds, startDate, endDate, farmId) => {
    try {
        let sql = `
        SET time zone '${tz}';
        WITH do_values as(    
        select distinct ON(pond_id,epoch_date::date,to_char(epoch_date, 'AM')) pond_id ,cast(epoch_date::date as varchar) as date,
            to_char(epoch_date, 'AM') as meridiem,
            FIRST_VALUE("do") OVER (
            PARTITION BY pond_id, epoch_date::date, to_char(epoch_date, 'AM')
            ORDER BY epoch_date ASC
        ) AS first_value,
        FIRST_VALUE(temp) OVER (
            PARTITION BY pond_id, epoch_date::date, to_char(epoch_date, 'AM')
            ORDER BY epoch_date ASC
        ) AS first_temp,
        LAST_VALUE("do") OVER (
            PARTITION BY pond_id, epoch_date::date, to_char(epoch_date, 'AM')
            ORDER BY epoch_date ASC
            ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
        ) AS last_value,
        LAST_VALUE(temp) OVER (
            PARTITION BY pond_id, epoch_date::date, to_char(epoch_date, 'AM')
            ORDER BY epoch_date ASC
            ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
        ) AS last_temp 
        from iot."do"
        where
        pond_id in (${pondIds.map(x => `'${x}'`).join(',')})
        and epoch_date >= '${startDate}'::date
        and epoch_date < '${endDate}'::date + interval '1 day'
        )
            select pond_id AS "pondId",
                date,
                ARRAY_AGG(DISTINCT jsonb_build_object(
                        'meridiem',meridiem,
                        'firstValue', first_value,
                        'firstTemp', first_temp,
                        'lastValue', last_value,
                        'lastTemp', last_temp
                                    )) AS "dos"
            from do_values
            group by pond_id, date
            ;

        select  cast(epoch_date::date as varchar) as "date",pond_id AS "pondId",
        ph_am AS "phAm",
        ph_pm AS "phPm",
        transparency_am AS "transparencyAm",
        transparency_pm AS "transparencyPm",
        salinity AS "salinity",
        water_Exchange AS "waterExchange",
        epoch AS "epoch"
        from bo.pond_observations where farm_id = '${farmId}' and date >= '${startDate}' and date < '${endDate}'::date + interval '1 day';

       select  
       cast(epoch_date::date as varchar) as "date",
       pond_id AS "pondId",
       total_hp_running AS "aerationhp"
       from bo.aerator_running_status where pond_id in (${pondIds.map(x => `'${x}'`).join(',')}) and epoch_date >= '${startDate}'::date- interval '60 days'  and epoch_date < '${endDate}'::date + interval '1 day'
       order by epoch_date desc
       ;

       `;

        let reslut = await pool.query(sql, [])
        return reslut;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getFeedDispenseReportDataFromDB = async (farmId, pondIds, startDate, endDate) => {
    try {
        const sql = `
            SELECT
                date::text AS date,
                pond_id AS "pondId",
                pond_name AS "pondName",
                SUM(dispensed_feed) AS "totalFeedDispensed"
            FROM iot.feeder_readings_timewise_agg_sync
            WHERE farm_id = $1
                AND pond_id = ANY($2)
                AND date >= $3::date
                AND date <= $4::date
            GROUP BY date, pond_id, pond_name
            ORDER BY date, pond_id
        `;
        console.log(sql);
        console.log(farmId, pondIds, startDate, endDate);
        const result = await pool.query(sql, [farmId, pondIds, startDate, endDate]);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}