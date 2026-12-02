import { getSqlTimeZoneFromTimezone } from '../../utils.js';
import { logger } from '../logger.js';
import { pool } from './db_context.js'
import { driver } from './neo4j_context.js';

export const getcropsummaryFromDB = async (farmId, year) => {
    const session = driver.session()
    try {
        let query = `
        MATCH (f:Farm)-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
        <-[:HAS]-(c:Crop)<-[:CROPS_CONTAINS]-(:Crops)
        MATCH (c)-[:HAS]->(s:Stocking)
    where f.id="${farmId}" AND c.createdAt>=datetime({year: ${year}, month: 1, day: 1}) AND c.createdAt<=datetime({year: ${year}, month: 12, day: 31}) 
    WITH f,p,c,s
    MATCH (c)-[:HAS]->(n:Netting)
    ORDER BY n.createdDateTime DESC
    WITH f,p,c,s, head(collect(n)) AS n
    OPTIONAL MATCH(c)-[:HAS]->(h:Harvest)
    ORDER BY h.createdDateTime DESC
    WITH f,p,c,s,n, head(collect(h)) AS h, collect(h) AS allHarvests
    RETURN DISTINCT {
            cropId:c.name,
            cropStatus: c.status,
            cropCreatedAt: toString(n.createdDateTime),
            nettingDate:toString(COALESCE(n.createdAt,'')),
            pondId:p.id,
            pondName: p.name,
            abw: COALESCE(n.abw, 0),
            awg: COALESCE(n.awg, 0),
            biomass: COALESCE(n.biomass, 0),
            count: COALESCE(n.count, 0),
            fcr: COALESCE(n.fcr, 0),
            sampleWeight: COALESCE(n.sampleWeight, 0),
            survivalNumber: COALESCE(n.survivalNumber, 0),
            survivalRate: COALESCE(n.survivalRate, 0),
            tcf: COALESCE(n.tcf, 0),
            weeklyAwg: COALESCE(n.weeklyAwg, 0),
            weeklyBiomass: COALESCE(n.weeklyBiomass, 0),
            weeklyFcr: COALESCE(n.weeklyFcr, 0),
            weeklyTcf: COALESCE(n.weeklyTcf, 0),
            stockingDate:s.stockingDate,
            totalTransferredCount:s.totalTransferredCount,
            harvestDate:COALESCE(h.createdDateTime,''),
            harvestedType:COALESCE(h.harvestedType,''),
            hectares:COALESCE(c.acres,COALESCE(p.acres,0)) * 0.404686,
            isHarvestDone: CASE WHEN c.status = 'HARVESTED' THEN true ELSE false END,
            isPartialHarvestDone: any(harvest IN allHarvests WHERE harvest.harvestedType = 'Partial'),
            partialHarvests: [harvest IN allHarvests WHERE harvest.harvestedType = 'Partial' | {date: harvest.createdDateTime, count: harvest.harvestedShrimp, weight: harvest.harvestedWeight}]
        }
        `;
        // console.log(query);
        let reslut = await session.run(query, {});
        return reslut.records.map(x => x.get(0));
    } catch (error) {
        logger.error(error);
        throw error;
    }
    finally {
        await session.close();
    }
}

export const dosummaryFromDB = async (tz, farmId, pondIds, startDate, endDate) => {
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
        FIRST_VALUE(epoch) OVER (
            PARTITION BY pond_id, epoch_date::date, to_char(epoch_date, 'AM')
            ORDER BY epoch_date ASC
        ) AS first_epoch,
        LAST_VALUE("do") OVER (
            PARTITION BY pond_id, epoch_date::date, to_char(epoch_date, 'AM')
            ORDER BY epoch_date ASC
            ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
        ) AS last_value,
        LAST_VALUE(temp) OVER (
            PARTITION BY pond_id, epoch_date::date, to_char(epoch_date, 'AM')
            ORDER BY epoch_date ASC
            ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
        ) AS last_temp,
        LAST_VALUE(epoch) OVER (
            PARTITION BY pond_id, epoch_date::date, to_char(epoch_date, 'AM')
            ORDER BY epoch_date ASC
            ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
        ) AS last_epoch   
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
                        'firstEpoch', first_epoch,
                        'firstTemp', first_temp,
                        'lastValue', last_value,
                        'lastEpoch', last_epoch,
                        'lastTemp', last_temp
                                    )) AS "dos"

            from do_values
            group by pond_id, date
            ;

        select cast(date as varchar) as "date",pond_id AS "pondId",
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
       total_hp_running AS "aerationhp",
       epoch AS "epoch"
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