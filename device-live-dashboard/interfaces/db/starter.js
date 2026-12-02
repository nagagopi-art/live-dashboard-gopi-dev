import { getSqlTimeZoneFromTimezone } from '../../utils.js';
import { logger } from '../logger.js';
import { pool } from './db_context.js'
import { driver } from './neo4j_context.js';
export const insertStartDataToDB = async (data) => {
    try {
        let sql = `
        insert into iot.aerator(device_id,location_id, pond_id, vtg_fault, voltage, current_fault, current, hp, hp1, sequence_number, state,no_dio, epoch, epoch_date, farm_id, mode, create_at)
        VALUES`+ data.map(x => {
            const modeVal = (x.mode == null || x.mode === '') ? 'NULL' : `'${String(x.mode).replace(/'/g, "''")}'`;
            return `('${x.deviceId || ''}','${x.aeratorLocationId || ''}','${x.pondId || ''}',${x.vtgFault || 0},${x.voltage || 0},${x.currentFault || 0},${x.current || 0},${x.hp || 0},${x.hp1 || 0},${x.sequenceNumber || 0},${x.onOffState > 0},${x.noDIO || false},${x.epoch || 0},'${x.epochDate || ''}','${x.farmId || ''}',${modeVal},current_timestamp)`;
        }).join(',');
        logger.info(`[INSERT-AERATOR] Executing SQL with ${data.length} rows. First row: deviceId=${data[0]?.deviceId}, epochDate=${data[0]?.epochDate}`);
        await pool.query(sql, [])
        logger.info(`[INSERT-AERATOR] Successfully inserted ${data.length} rows`);
    } catch (error) {
        logger.error(`[INSERT-AERATOR] Error: ${error.message}`);
        logger.error(`[INSERT-AERATOR] Sample data: ${JSON.stringify(data[0])}`);
        throw (error);
    }
}

export const insertStartDataToLastReadingsToDB = async (data) => {
    try {
        let sql = `
        WITH distinct_latest AS (
        SELECT DISTINCT ON (location_id) device_id,location_id, pond_id, vtg_fault, voltage, current_fault, current, state,no_dio, epoch, epoch_date, farm_id, mode, create_at
        FROM (VALUES`+ data.map(x => {
            const modeVal = (x.mode == null || x.mode === '') ? 'NULL' : `'${String(x.mode).replace(/'/g, "''")}'`;
            return `('${x.deviceId || ''}','${x.aeratorLocationId || ''}','${x.pondId || ''}',${x.vtgFault || 0},${x.voltage || 0},${x.currentFault || 0},${x.current || 0},${x.onOffState > 0},${x.noDIO || false},${x.epoch || 0},'${x.epochDate || ''}'::timestamptz,'${x.farmId || ''}',${modeVal}::varchar,current_timestamp)`;
        }).join(',') + `) AS vals(device_id, location_id, pond_id, vtg_fault, voltage, current_fault, current, state,no_dio, epoch, epoch_date, farm_id, mode, create_at)
        ORDER BY location_id, epoch DESC
        )
        insert into iot.aerator_lr(device_id,location_id, pond_id, vtg_fault, voltage, current_fault, current, state,no_dio, epoch, epoch_date, farm_id, mode, create_at)
        select device_id,location_id, pond_id, vtg_fault, voltage, current_fault, current, state,no_dio, epoch, epoch_date, farm_id, mode, create_at from  distinct_latest
        ON CONFLICT(location_id) DO UPDATE SET vtg_fault = EXCLUDED.vtg_fault, voltage = EXCLUDED.voltage, current_fault = EXCLUDED.current_fault, current = EXCLUDED.current, state = EXCLUDED.state, no_dio = EXCLUDED.no_dio, epoch = EXCLUDED.epoch, epoch_date = EXCLUDED.epoch_date, farm_id = EXCLUDED.farm_id, mode = EXCLUDED.mode, create_at = EXCLUDED.create_at;
        `
            ;
        await pool.query(sql, [])
    } catch (error) {
        logger.error(error.message);
    }
}
export const getAeratorPortsByPondIdFromDB = async (pondId) => {
    const session = driver.session()
    try {
        let query = `
        MATCH (p:Pond {id: "${pondId}"})-[:POND_CONTAINS|ZONE_CONTAINS|AERATORS_CONTAINS*1..6]->(al:AeratorLocation)<-[:OPERATES]-(sl:StarterLocation)-[:HAS]->(s:Starter)
        WHERE al.isActive = true OR al.isActive IS NULL
        RETURN {locationId: al.id, deviceId: s.deviceId, port: al.port, sequenceNumber: coalesce(al.sequenceNumber, 0)}
        `;
        let result = await session.run(query, {});
        return result.records.map(r => r.get(0));
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

// Fetch the pond name and all its aerator locations (id + name + hp).
// Returns { pondName, aerators }.
export const getAeratorsByPondIdFromDB = async (pondId) => {
    const session = driver.session()
    try {
        let query = `
        MATCH (p:Pond {id: "${pondId}"})-[:POND_CONTAINS]->(:Aerators)-[:AERATORS_CONTAINS]->(al:AeratorLocation)
        RETURN p.name AS pondName, {locationId: al.id, name: coalesce(al.name, al.id), hp: coalesce(al.hp, 0), sequenceNumber: coalesce(al.sequenceNumber, 0)} AS aerator
        `;
        let result = await session.run(query, {});
        const aerators = result.records.map(r => r.get('aerator'));
        const pondName = result.records[0]?.get('pondName') ?? null;
        return { pondName, aerators };
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

export const getAllAeratorLocationsWithHpFromDB = async (timezone) => {
    const session = driver.session()
    try {
        const tzFilter = timezone ? `AND coalesce(f.timezone, 'UTC') = $timezone` : '';
        let query = `
        MATCH (al:AeratorLocation)<-[:AERATORS_CONTAINS]-(a:Aerators)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(f:Farm)
        WHERE (al.isActive = true OR al.isActive IS NULL) ${tzFilter}
        RETURN {locationId: al.id, hp: coalesce(al.hp, 0), sequenceNumber: coalesce(al.sequenceNumber, 0), farmId: f.id, pondId: p.id, timezone: coalesce(f.timezone, 'UTC')}
        `;
        let result = await session.run(query, timezone ? { timezone } : {});
        return result.records.map(r => r.get(0));
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

export const getDailyUptimePerAeratorFromDB = async (locationIds, startDate, endDate) => {
    try {
        const locationIds_str = locationIds.map(x => `'${x}'`).join(',');
        let sql = `
        WITH aerator_time_diffs AS (
            SELECT
                location_id,
                epoch_date::date AS date,
                state,
                vtg_fault > 0 OR current_fault > 0 AS has_fault,
                ABS(EXTRACT(epoch FROM (epoch_date - LAG(epoch_date) OVER (PARTITION BY location_id ORDER BY epoch_date desc)))) AS time_difference
            FROM iot.aerator
            WHERE location_id IN (${locationIds_str})
              AND epoch_date >= '${startDate}'::date
              AND epoch_date < '${endDate}'::date + interval '1 day'
        )
        SELECT
            location_id AS "locationId",
            date::text AS "date",
            SUM(CASE WHEN state = true AND has_fault = false AND time_difference < 3600 THEN time_difference ELSE 0 END) AS "uptimeSeconds"
        FROM aerator_time_diffs
        GROUP BY location_id, date
        ORDER BY location_id, date
        `;
        return await pool.query(sql, []);
    } catch (error) {
        throw error;
    }
}

export const getHourlyUptimeForCompletedHourFromDB = async (locationIds, hourStart, timezone = 'UTC') => {
    try {
        const locationIds_str = locationIds.map(x => `'${x}'`).join(',');
        // 10-minute buffer so the first row in the window has a lag to diff against.
        // time_bucket with the farm timezone aligns bucket boundaries to local hours
        // (critical for farms whose UTC offset is not a whole hour, e.g. IST +05:30).
        const sql = `
        WITH aerator_time_diffs AS (
            SELECT
                location_id,
                time_bucket('1 hour', epoch_date, '${timezone}') AS hour_bucket,
                state,
                vtg_fault > 0 OR current_fault > 0 AS has_fault,
                ABS(EXTRACT(epoch FROM (epoch_date - LAG(epoch_date) OVER (PARTITION BY location_id ORDER BY epoch_date DESC)))) AS time_difference
            FROM iot.aerator
            WHERE location_id IN (${locationIds_str})
              AND epoch_date >= '${hourStart}'::timestamptz - interval '10 minutes'
              AND epoch_date <  '${hourStart}'::timestamptz + interval '70 minutes'
        )
        SELECT
            location_id AS "locationId",
            LEAST(SUM(CASE WHEN state = true AND has_fault = false AND time_difference < 3600 THEN time_difference ELSE 0 END), 3600) AS "uptimeSeconds"
        FROM aerator_time_diffs
        WHERE hour_bucket = '${hourStart}'::timestamptz
        GROUP BY location_id
        ORDER BY location_id
        `;
        return await pool.query(sql, []);
    } catch (error) {
        throw error;
    }
}

export const rollupDailyFromHourlyAggregationsToDB = async (date) => {
    try {
        const sql = `
        INSERT INTO iot.aerator_aggregations(date, hp, uptime, location_id, sequence_number, farm_id, pond_id)
        SELECT
            date,
            ROUND(SUM(hp)::numeric, 3)    AS hp,
            ROUND(SUM(uptime)::numeric, 2) AS uptime,
            location_id,
            MAX(sequence_number) AS sequence_number,
            MAX(farm_id)         AS farm_id,
            MAX(pond_id)         AS pond_id
        FROM iot.aerator_hourly_aggregations
        WHERE date = '${date}'::date
        GROUP BY location_id, date
        ON CONFLICT ON CONSTRAINT unique_idx_aerator_agg_location_date
        DO UPDATE SET
            hp              = EXCLUDED.hp,
            uptime          = EXCLUDED.uptime,
            sequence_number = EXCLUDED.sequence_number,
            farm_id         = EXCLUDED.farm_id,
            pond_id         = EXCLUDED.pond_id
        `;
        return await pool.query(sql, []);
    } catch (error) {
        throw error;
    }
}

export const getHourlyUptimePerAeratorFromDB = async (locationIds, startDate, endDate, timezone = 'UTC') => {
    try {
        const locationIds_str = locationIds.map(x => `'${x}'`).join(',');
        const sql = `
        WITH aerator_time_diffs AS (
            SELECT
                location_id,
                time_bucket('1 hour', epoch_date, '${timezone}') AS hour_bucket,
                state,
                vtg_fault > 0 OR current_fault > 0 AS has_fault,
                ABS(EXTRACT(epoch FROM (epoch_date - LAG(epoch_date) OVER (PARTITION BY location_id ORDER BY epoch_date DESC)))) AS time_difference
            FROM iot.aerator
            WHERE location_id IN (${locationIds_str})
              AND epoch_date >= ('${startDate}'::timestamp) AT TIME ZONE '${timezone}'
              AND epoch_date <  ('${endDate}'::date + interval '1 day')::timestamp AT TIME ZONE '${timezone}'
        )
        SELECT
            location_id AS "locationId",
            (hour_bucket AT TIME ZONE '${timezone}')::date::text AS "date",
            EXTRACT(HOUR FROM hour_bucket AT TIME ZONE '${timezone}')::int AS "hr",
            LEAST(SUM(CASE WHEN state = true AND has_fault = false AND time_difference < 3600 THEN time_difference ELSE 0 END), 3600) AS "uptimeSeconds"
        FROM aerator_time_diffs
        GROUP BY location_id, hour_bucket
        ORDER BY location_id, hour_bucket
        `;
        return await pool.query(sql, []);
    } catch (error) {
        throw error;
    }
}

export const bulkInsertAeratorHourlyAggregationsToDB = async (rows) => {
    try {
        if (!rows || rows.length === 0) return;
        const sql = `
            INSERT INTO iot.aerator_hourly_aggregations(date, hr, hp, uptime, location_id, sequence_number, farm_id, pond_id)
            VALUES ${rows.map(x => {
                return `('${x.date}', ${x.hr}, ${x.hp}, ${x.uptime}, '${x.locationId}', ${x.sequenceNumber}, '${x.farmId}', '${x.pondId}')`;
            }).join(',')}
            ON CONFLICT ON CONSTRAINT unique_idx_aerator_hourly_agg_location_date_hr
            DO UPDATE SET
                hp = EXCLUDED.hp,
                uptime = EXCLUDED.uptime,
                sequence_number = EXCLUDED.sequence_number,
                farm_id = EXCLUDED.farm_id,
                pond_id = EXCLUDED.pond_id
        `;
        return await pool.query(sql, []);
    } catch (error) {
        console.log(error);
    }
}

export const bulkInsertAeratorAggregationsToDB = async (rows) => {
    try {
        if (!rows || rows.length === 0) return;
        let sql = `
            INSERT INTO iot.aerator_aggregations(date, hp, uptime, location_id, sequence_number, farm_id, pond_id)
            VALUES ${rows.map(x => {
                return `('${x.date}', ${x.hp}, ${x.uptime}, '${x.locationId}', ${x.sequenceNumber}, '${x.farmId}', '${x.pondId}')`;
            }).join(',')}
            ON CONFLICT ON CONSTRAINT unique_idx_aerator_agg_location_date
            DO UPDATE SET
                hp = EXCLUDED.hp,
                uptime = EXCLUDED.uptime,
                sequence_number = EXCLUDED.sequence_number,
                farm_id = EXCLUDED.farm_id,
                pond_id = EXCLUDED.pond_id
        `;
        return await pool.query(sql, []);
    } catch (error) {
        console.log(error);
    }
}

export const getLiveAeratorUptimeByPondIdsFromDB = async (pondIds, date) => {
    try {
        const pondIds_str = pondIds.map(x => `'${x}'`).join(',');
        let sql = `
        WITH aerator_time_diffs AS (
            SELECT
                location_id,
                pond_id,
                epoch_date::date AS date,
                state,
                vtg_fault > 0 OR current_fault > 0 AS has_fault,
                ABS(EXTRACT(epoch FROM (epoch_date - LAG(epoch_date) OVER (PARTITION BY location_id ORDER BY epoch_date desc)))) AS time_difference
            FROM iot.aerator
            WHERE pond_id IN (${pondIds_str})
              AND epoch_date >= '${date}'::date
              AND epoch_date < '${date}'::date + interval '1 day'
        )
        SELECT
            location_id AS "locationId",
            pond_id AS "pondId",
            date::text AS "date",
            SUM(CASE WHEN state = true AND has_fault = false AND time_difference < 3600 THEN time_difference ELSE 0 END) AS "uptimeSeconds"
        FROM aerator_time_diffs
        GROUP BY location_id, pond_id, date
        ORDER BY location_id, date
        `;
        return await pool.query(sql, []);
    } catch (error) {
        throw error;
    }
}

export const getAeratorAggregationsByPondIdsFromDB = async (pondIds, startDate, endDate) => {
    try {
        const pondIds_str = pondIds.map(x => `'${x}'`).join(',');
        let sql = `
            SELECT
                date::text AS "date",
                hp,
                uptime,
                location_id AS "locationId",
                sequence_number AS "sequenceNumber",
                farm_id AS "farmId",
                pond_id AS "pondId"
            FROM iot.aerator_aggregations
            WHERE pond_id IN (${pondIds_str})
              AND date >= '${startDate}'::date
              AND date <= '${endDate}'::date
            ORDER BY date, pond_id, location_id
        `;
        return await pool.query(sql, []);
    } catch (error) {
        throw error;
    }
}

export const getAeratorHpAndSeqByDeviceIdFromDB = async (deviceId) => {
    const session = driver.session()
    try {
        let query = `
        MATCH(s:Starter{deviceId:"${deviceId}"})<-[:HAS]-(sl:StarterLocation)-[:OPERATES]->(al:AeratorLocation)<-[:AERATORS_CONTAINS]-(a:Aerators)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(sec:Sector)<-[:FARM_CONTAINS]-(f:Farm)
        RETURN  {alId:al.id, alName: al.name, hp:coalesce(al.hp, 0), sequenceNumber:coalesce(al.sequenceNumber, 0), farmId: f.id, farmName: f.name, pondId: p.id, pondName: p.name, sectorName: sec.name, starterName: s.name}
        `;
        let result = await session.run(query, {});
        return result.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

export const getStarterLocationAndFarmByDeviceIdFromDB = async (deviceId) => {
    const session = driver.session()
    try {
        let query = `
        MATCH (s:Starter{deviceId:"${deviceId}"})<-[:HAS]-(sl:StarterLocation)
        OPTIONAL MATCH (sl)-[:OPERATES]->(:AeratorLocation)<-[:AERATORS_CONTAINS]-(:Aerators)<-[:POND_CONTAINS]-(:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(f:Farm)
        RETURN {locationId: sl.id, farmId: f.id} AS result LIMIT 1
        `;
        let result = await session.run(query, {});
        if (result.records.length === 0) return null;
        return result.records[0].get('result');
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

export const getStarterConfigFromDB = async (deviceId) => {
    const session = driver.session()
    try {
        let query = `
        MATCH(s:Starter{deviceId:"${deviceId}"})<-[:HAS]-(sl:StarterLocation)-[:OPERATES]->(al:AeratorLocation)<-[:AERATORS_CONTAINS]-(a:Aerators)<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(f:Farm)
        RETURN  {tz:coalesce(f.timezone,""),portNo:al.port,alId:al.id,pndId:p.id,locationId:sl.id,maxCurrents:coalesce(sl.maxCurrents,"[]"),minCurrents:coalesce(sl.minCurrents,"[]"),maxVoltage:coalesce(sl.maxVoltage,0),minVoltage:coalesce(sl.minVoltage,0), farmId: f.id, alName: al.name, pondName: p.name  }
        `;
        // console.log(query);
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}



export const getstarterReadingsFromDB = async (deviceId, limit) => {
    try {
        let sql = `
        select device_id AS "deviceId",location_id as "locationId",pond_id as "pondId",vtg_fault as "vtgFault",current_fault as "currentFault",current,state,no_dio AS "noDIO",epoch,epoch_date as "epochDate",create_at as "createdAt" from iot.aerator where device_id='${deviceId}' order by epoch_date desc limit  ${limit};
        `;
        let result = await pool.query(sql, [])
        return result.rows || [];
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

export const getStarterRoutineFromDB = async (deviceId) => {
    const session = driver.session()
    try {
        let query = `
        MATCH(s:Starter{deviceId:"${deviceId}"})<-[:HAS]-(sl:StarterLocation)-[:OPERATES]->(al:AeratorLocation)<-[:AERATORS_CONTAINS]-(a:Aerators)<-[:POND_CONTAINS]-(p:Pond)
        RETURN  {al:al.name,portNo:al.port,pondId:p.id}
        `;
        // console.log(query);
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

export const getStarterRoutineForPondsFromDB = async (pondIds) => {
    try {
        pondIds = [...new Set(pondIds)];
        let sql = `
        select sr.id as "scheduleRoutineId", r.id AS "routineId", r.aeration, srp.pond_id, r."name" AS "routineName" from bo.schedule_routine sr
        INNER JOIN bo.schedule_routine_pond srp on sr.id=srp.schedule_routine_id
        INNER JOIN bo.routine r on r.id = sr.routine_id
        where sr.start_date <= date(current_timestamp) and sr.end_data>=date(current_timestamp)
        and srp.pond_id in (${pondIds.map(x => `'${x}'`)})
        `;
        let reslut = await pool.query(sql, [])
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getStarterDeviceIdUnderNodeHierarchyFromDB = async (nodeType, nodeId) => {
    const session = driver.session()
    try {
        let query = '';
        if (nodeType === 'AeratorLocation') {
            query = `
                    MATCH (al:AeratorLocation{id:"${nodeId}"})<-[:OPERATES]-(s:StarterLocation)-[rel:HAS]->(str:Starter)
                    OPTIONAL MATCH(al)<-[:AERATORS_CONTAINS]-(a:Aerators)<-[:POND_CONTAINS]-(pond:Pond)
                    WITH distinct str.deviceId as deviceId, COLLECT(al.port) as port,pond,al,s
                    RETURN  { deviceId: deviceId,port: port,pondId:coalesce(pond.id,''),pondName:coalesce(pond.name,''),locationId:coalesce(al.id,''),locationName:coalesce(al.name,''),starterLocationId:coalesce(s.id,''),starterName:coalesce(s.name,s.id,'')}
                    `;
        } else if (nodeType === 'StarterLocation') {
            query = `
                MATCH (s:StarterLocation{id:"${nodeId}"})-[rel:HAS]->(str:Starter)
                OPTIONAL MATCH (s)-[:OPERATES]->(al:AeratorLocation)<-[:AERATORS_CONTAINS]-(a:Aerators)<-[:POND_CONTAINS]-(pond:Pond)
                WITH distinct str.deviceId as deviceId, COLLECT(al.port) as port,pond,al,s
                RETURN  { deviceId: deviceId,port: port,pondId:coalesce(pond.id,''),pondName:coalesce(pond.name,''),locationId:coalesce(al.id,''),locationName:coalesce(al.name,''),starterLocationId:coalesce(s.id,''),starterName:coalesce(s.name,s.id,'')}
            `;
        } else {
            query = `
                    MATCH (p:${nodeType}{id:"${nodeId}"})-[*]->(al:AeratorLocation)<-[:OPERATES]-(s:StarterLocation)-[rel:HAS]->(str:Starter)
                    OPTIONAL MATCH(al)<-[:AERATORS_CONTAINS]-(a:Aerators)<-[:POND_CONTAINS]-(pond:Pond)
                    WITH distinct str.deviceId as deviceId, COLLECT(al.port) as port,pond,al,s
                    RETURN  { deviceId: deviceId,port: port,pondId:coalesce(pond.id,''),pondName:coalesce(pond.name,''),locationId:coalesce(al.id,''),locationName:coalesce(al.name,''),starterLocationId:coalesce(s.id,''),starterName:coalesce(s.name,s.id,'')}
                    `;
        }

        // console.log(query);
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

export const getLatestReadingsFromDB = async () => {
    try {
        let sql = `
        select device_id AS "deviceId",location_id AS locationId, pond_id AS pondId, vtg_fault as vtgFault, voltage, current_fault AS currentFault, current, state,no_dio AS "noDIO", epoch, epoch_date AS epochDate, create_at AS createdAt from iot.aerator_lr;
        `;
        const result = await pool.query(sql, [])
        return result.rows;
    } catch (error) {
        throw error;
    }

}


export const getStarterLookupFromDB = async () => {
    const session = driver.session()
    try {
        let query = `
        MATCH(s:Starter)<-[:HAS]-(sl:StarterLocation)-[:OPERATES]->(al:AeratorLocation)<-[:AERATORS_CONTAINS]-(a:Aerators)<-[:POND_CONTAINS]-(p:Pond)
        RETURN  collect({starterId:s.id,starterDeviceId:s.deviceId,starterName:s.name,portl:al.name,portn:al.port,locationId:al.id,pondId:p.id,pondName:p.name}) 
                `;

        // console.log(query);
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

export const getAeratorPercentageFromDB = async (strtDate, endDate, pondIds) => {
    try {
        const pondIds_str = pondIds.map(x => `'${x}'`).join(',');
        let sql = `
        select coalesce(cast((sum(aeration_up)+0.0)/(sum(aeration_scheduled)+0.0)*100 as int),0) as "aerationPecentage" from iot.aeration_uptime 
        where aeration_date>='${strtDate}' and aeration_date<='${endDate}' and pond_id in (${pondIds_str})
        `;
        return await pool.query(sql, [])
    } catch (error) {
        throw error;
    }
}
export const getAerationUpFromDB = async (strtDateTime, endDateTime) => {
    try {
        let sql = `
with aration_status_and_time_buffer as (
    select
           epoch_date,
           state,
            voltage,
        current,
           vtg_fault > 0 or current_fault > 0 as has_fault,
           ABS(EXTRACT(epoch from (epoch_date - LAG(epoch_date)
                                                OVER (PARTITION BY pond_id,location_id ORDER BY epoch_date desc)))) AS time_difference
    from iot.aerator
    where epoch_date >= cast('${strtDateTime}' as timestamp)- interval '10 minutes'
      and epoch_date <= cast('${endDateTime}' as timestamp) + interval '10 minutes'
),
aration_status_and_time AS (
    select *,CASE WHEN time_difference>0 THEN ((1.73*voltage*current)/1000)*(time_difference/(60*60)) ELSE 0 END as KVAH from aration_status_and_time_buffer where epoch_date>='${strtDateTime}' AND epoch_date<='${endDateTime}'
)
select sum(time_difference) as "aerationUp",(select count(*) as aerator from iot.aerator_lr) as "noOfAerator",ROUND(sum(KVAH)) AS "KVAH",SUM(voltage) AS voltage,SUM(current) AS current from  aration_status_and_time where has_fault = false and state = true ;
        `;
        return await pool.query(sql, [])
    } catch (error) {
        throw error;
    }
}

export const getAerationUpByPondFromDB = async (tz, strtDateTime, endDateTime, pondIds) => {
    try {
        const pondIds_str = pondIds.map(x => `'${x}'`).join(',');
        let sql = `
        SET TIME ZONE '${tz}';
        with aration_status_and_time_buffer as (
            select pond_id,
                location_id,
                epoch_date,
                state,
                vtg_fault > 0 or current_fault > 0                                                                       as has_fault,
                   LAG(epoch_date) OVER (PARTITION BY pond_id,location_id ORDER BY epoch_date desc) as nxt_epoch_date,
                ABS(EXTRACT(epoch from (epoch_date - LAG(epoch_date)
                                                        OVER (PARTITION BY pond_id,location_id ORDER BY epoch_date desc)))) AS time_difference,
                voltage,
                current
            from iot.aerator
            where epoch_date >= cast('${strtDateTime}' as timestamptz)- interval '10 minutes'
            and epoch_date <= cast('${endDateTime}' as timestamptz) + interval '10 minutes'
            and pond_id in (${pondIds_str})
        ),
        aration_status_and_time_bucket_over_flow AS (
      select pond_id,location_id,epoch_date,state,has_fault,nxt_epoch_date,time_difference,voltage,current,
      CASE WHEN EXTRACT(HOUR FROM epoch_date) != EXTRACT(HOUR FROM nxt_epoch_date) AND state THEN
       time_difference- EXTRACT(EPOCH FROM (DATE_TRUNC('hour',epoch_date) + INTERVAL '1 hour' ) - epoch_date)
      ELSE
        0
    END AS time_diff_seconds_over
      from   aration_status_and_time_buffer
),
        aration_status_and_time as (
        select pond_id,location_id,epoch_date,state,has_fault,nxt_epoch_date,time_difference,voltage,current,
        CASE WHEN EXTRACT(HOUR FROM epoch_date) != EXTRACT(HOUR FROM nxt_epoch_date) AND state THEN
               time_difference- EXTRACT(EPOCH FROM (DATE_TRUNC('hour',epoch_date) + INTERVAL '1 hour' ) - epoch_date)
              ELSE
        0
        END AS time_diff_seconds_over,
    CASE WHEN time_difference>0 THEN ((1.73*voltage*current)/1000)*(time_difference/(60*60)) ELSE 0 END as KVAH  from aration_status_and_time_bucket_over_flow
        ),
        aeration_up_by_pond AS (
            select pond_id AS "pondId",location_id,time_bucket('1 hours', epoch_date,current_setting('TIMEZONE')) AS date_time,AVG(voltage) voltage,AVG(current) current,sum(time_difference) aeration_seconds,sum(KVAH) KVAH,SUM(time_diff_seconds_over) AS time_diff_seconds_over
            from aration_status_and_time
            where has_fault = false
            and state = true
            and pond_id in (${pondIds_str})
            group by date_time,pond_id,location_id
        ),
        aeration_prev_over AS (
SELECT "pondId",location_id,date_time,TO_CHAR(aubp.date_time, 'YYYY-MM-DD') as date,extract(hour from aubp.date_time) as hr,voltage,current,aeration_seconds ,KVAH,time_diff_seconds_over ,coalesce(LAG(aubp.time_diff_seconds_over) OVER (partition by "pondId",location_id ORDER BY aubp.date_time asc),0) as prev_diff_seconds_over from aeration_up_by_pond aubp

)
        SELECT apo."pondId", apo.hr as hr,apo.date,"noOfAerators",pond_name as "pondName",sum(apo.aeration_seconds)+sum(apo.prev_diff_seconds_over) as "aerationSeconds",sum(apo.KVAH) as KVAH,avg(apo.voltage) voltage,avg(apo.current) current ,
        count(1) as "noOfAeratorsOn",
          ARRAY_AGG(DISTINCT jsonb_build_object(
                    'locationId', apo.location_id,
                    'aerationSeconds',apo.aeration_seconds,
                     'prevHrSecondsOver',apo.prev_diff_seconds_over,
                     'KVAH',apo.KVAH,
                     'voltage',apo.voltage,
                     'current',apo.current
                )) AS "aerators"
        from aeration_prev_over apo LEFT JOIN (
            select pond_id,pond_name,count(*) as "noOfAerators" from iot.starter_lookup where pond_id in (${pondIds_str}) and is_active=true group by pond_id,pond_name
            ) as str_lookup
        on apo."pondId"=str_lookup.pond_id
where apo.date_time>=cast('${strtDateTime}' as timestamptz) AND apo.date_time<=cast('${endDateTime}' as timestamptz)
group by "pondId",pond_name,hr,date,"noOfAerators";
;
        `;
        return await pool.query(sql, [])

    } catch (error) {
        throw error;
    }
}
// Lightweight aeration totals per pond per date (sum of aeration_seconds, kvah, max noOfAerators)
// Skips the iot.aerator fault-adjustment CTE — safe for endpoints that only need totals.
export const getAerationTotalsByPondFromDB = async (pondIds, startDate, endDate) => {
    try {
        if (!pondIds || pondIds.length === 0) return { rows: [] };
        const sql = `
            SELECT
                pond_id AS "pondId",
                date::text AS "date",
                SUM(aeration_seconds) AS "aerationSeconds",
                SUM(kvah) AS "kvah",
                MAX(no_of_aerators) AS "noOfAerators"
            FROM iot.pond_aeration_uptime
            WHERE pond_id = ANY($1::varchar[])
              AND date >= $2::date
              AND date <= $3::date
            GROUP BY pond_id, date
            ORDER BY pond_id, date
        `;
        return await pool.query(sql, [pondIds, startDate, endDate]);
    } catch (error) {
        throw error;
    }
}

export const getAerationUpByPondFromDBV2 = async (tz, strtDate, endDate, pondIds) => {
    try {
        const pondIds_str = pondIds.map(x => `'${x}'`).join(',');
        const startDateCast = `'${strtDate}'::date`;
        const endDateCast = `'${endDate}'::date + interval '1 day'`;
        
        let sql = `
        SET TIME ZONE '${tz}';
        
        WITH no_faults_aerators AS (
            SELECT 
                pond_id,
                COUNT(DISTINCT location_id) AS aerators,
                epoch_date::date AS date,
                EXTRACT(HOUR FROM time_bucket('1 hour', epoch_date, current_setting('TIMEZONE'))) AS hr
            FROM iot.aerator
            WHERE pond_id = ANY(ARRAY[${pondIds_str}])
                AND epoch_date >= ${startDateCast}
                AND epoch_date < ${endDateCast}
                AND (state = false OR vtg_fault > 0 OR current_fault > 0)
            GROUP BY pond_id, epoch_date::date, time_bucket('1 hour', epoch_date, current_setting('TIMEZONE'))
        )
        SELECT 
            pau.aeration_up_percentage AS "aerationUpPercentage",
            pau.pond_id AS "pondId",
            pau.hr,
            pau.date::varchar AS "date",
            (pau.no_of_aerators - COALESCE(nfa.aerators, 0)) AS "noOfAerators",
            pau.pond_name AS "pondName",
            pau.aeration_seconds AS "aerationSeconds",
            pau.kvah,
            pau.voltage,
            pau.current,
            pau.no_of_aerators_on AS "noOfAeratorsOn",
            pau.aerators,
            pau.id 
        FROM iot.pond_aeration_uptime pau
        LEFT JOIN no_faults_aerators nfa 
            ON pau.pond_id = nfa.pond_id 
            AND pau.date = nfa.date 
            AND pau.hr = nfa.hr
        WHERE pau.pond_id = ANY(ARRAY[${pondIds_str}])
            AND pau.date >= ${startDateCast}
            AND pau.date < ${endDateCast}
        ORDER BY pau.pond_id, pau.date, pau.hr;
        `;
        const result = await pool.query(sql, []);
        // When using SET TIME ZONE, pool.query returns an array of results
        // [0] is SET TIME ZONE result, [1] is SELECT result
        return result[1] || result;

    } catch (error) {
        throw error;
    }
}
export const getAerationUpByAeratorFromDB = async (strtDateTime, endDateTime, locationId, tz = 'Asia/Kolkata') => {
    try {
        let sql = `
        with aration_status_and_time_buffer as (
            select location_id,
            epoch_date,
            state,
            vtg_fault > 0 or current_fault > 0   as has_fault,
            LAG(epoch_date) OVER (PARTITION BY location_id ORDER BY epoch_date desc) as nxt_epoch_date,
            ABS(EXTRACT(epoch from (epoch_date - LAG(epoch_date)
                                                    OVER (PARTITION BY pond_id,location_id ORDER BY epoch_date desc)))) AS time_difference,
            voltage,
            current
            from iot.aerator
            where location_id='${locationId}' AND epoch_date >= cast('${strtDateTime}' as timestamptz)- interval '10 minutes'
            and epoch_date <= cast('${endDateTime}' as timestamptz) + interval '10 minutes'
),
aration_status_and_time_bucket_over_flow AS (
          select location_id,epoch_date,state,has_fault,nxt_epoch_date,time_difference,voltage,current,
          CASE WHEN EXTRACT(HOUR FROM epoch_date AT TIME ZONE '${tz}') != EXTRACT(HOUR FROM nxt_epoch_date AT TIME ZONE '${tz}') AND state THEN
           time_difference- EXTRACT(EPOCH FROM (DATE_TRUNC('hour',epoch_date AT TIME ZONE '${tz}') + INTERVAL '1 hour' ) - (epoch_date AT TIME ZONE '${tz}'))
          ELSE
            0
        END AS time_diff_seconds_over
          from   aration_status_and_time_buffer
),
aration_status_and_time_with_kvah as (
    select location_id,epoch_date,state,has_fault,nxt_epoch_date,time_diff_seconds_over,voltage,current,time_difference-coalesce(time_diff_seconds_over,0) AS time_difference,CASE WHEN time_difference>0 THEN ((1.73*voltage*current)/1000)*(time_difference/(60*60)) ELSE 0 END as KVAH from aration_status_and_time_bucket_over_flow
),
aeration_up_by_pond AS (
        select location_id AS "location_id",time_bucket('1 hours', epoch_date,'${tz}') AS hr,sum(time_difference) aeration_seconds ,SUM(KVAH) AS KVAH,AVG(voltage) voltage,AVG(current) current,SUM(time_diff_seconds_over) AS time_diff_seconds_over
        from aration_status_and_time_with_kvah
        where has_fault = false
        and state = true
        group by hr,location_id
    ),
aeration_prev_over AS (
SELECT aubp.hr as date_time,TO_CHAR(aubp.hr AT TIME ZONE '${tz}', 'YYYY-MM-DD') as date,extract(hour from aubp.hr AT TIME ZONE '${tz}') as hr,aeration_seconds AS "aerationSeconds",KVAH,voltage,current,time_diff_seconds_over ,coalesce(LAG(aubp.time_diff_seconds_over) OVER (ORDER BY aubp.hr asc),0) as prev_diff_seconds_over from aeration_up_by_pond aubp
)
select date,hr,"aerationSeconds"+prev_diff_seconds_over as "aerationSeconds",KVAH,voltage,current from aeration_prev_over where date_time>='${strtDateTime}' AND date_time<='${endDateTime}'


        `;
        return await pool.query(sql, [])
    } catch (error) {
        throw error;
    }
}


export const calculateAerationPercentageToDB = async (date) => {
    try {
        let sql = `
        with ponds_routines as (
            select sr.id as schedule_routine_id,
                   r.id  AS routine_id,
                   r.aeration,
                   srp.pond_id,
                   CASE
                       WHEN current_date = '${date}' THEN
                               DATE_PART('Hour', current_timestamp - current_date::TIMESTAMP) * 60 +
                               DATE_PART('Minute', current_timestamp - current_date::TIMESTAMP)
                       ELSE 1440 -- Entire day minutes
                       END
                         as current_munites
            from bo.schedule_routine sr
                     INNER JOIN bo.schedule_routine_pond srp on sr.id = srp.schedule_routine_id
                     INNER JOIN bo.routine r on r.id = sr.routine_id and r.is_active=true
            where sr.start_date <= '${date}'
              and sr.end_data >= '${date}'
        ),
             aeration_routines AS (
        -- Routines with ponds information
                 select p.schedule_routine_id
                      , p.routine_id
                      , p.pond_id
                      , "startTime"
                      , "endTime"
                      , CASE
                            WHEN cast("endTime" as int) > p.current_munites THEN p.current_munites
                            ELSE cast("endTime" as int) END - cast("startTime" as int)                as minutes_on
                      , date_trunc('day', '${date}'::date) + ("startTime" || ' minutes')::interval as start_date_time
                      , date_trunc('day', '${date}'::date) + ("endTime" || ' minutes')::interval   as end_date_time
                      , concat(cast("startTime" as varchar), '-', cast("endTime" as varchar))         as star_end
                      , cast(y as varchar)                                                            AS aln
                 from ponds_routines p
                    , jsonb_to_recordset(aeration) AS x("startTime" INT, "endTime" INT, "onList" json)
                    , json_array_elements_text("onList") as y
             )
        
                ,
             pond_routines as (
                 select ar.pond_id,
                        schedule_routine_id,
                        max(ar.minutes_on) * 60 aeration_seconds,
                        ar.start_date_time,
                        ar.end_date_time,
                        star_end,
                        ar.aln AS           aeration_location,
                        pa.aeration_location_id as aeration_location_id
                 from aeration_routines ar
                          INNER JOIN iot.starter_lookup pa ON ar.pond_id = pa.pond_id and ar.aln = pa.aeration_port_name and pa.is_active=true
                 where ar.minutes_on > 0
                 group by ar.pond_id, schedule_routine_id, ar.start_date_time, ar.end_date_time, star_end,ar.aln,pa.aeration_location_id
             )
        ,aration_up as (
            select pr.pond_id,
                   pr.aeration_location_id,
                   pr.schedule_routine_id,
                   max(pr.aeration_location)                                     as aeration_location,
                   pr.star_end,
                   pr.start_date_time,
                   pr.end_date_time,
                   max(pr.aeration_seconds)                                         aeration_scheduled,
                  coalesce(sum(a.time_difference),0)                                       as aeration_up
            from pond_routines pr
                     LEFT JOIN (
                with aration_status_and_time as (
                select pond_id,
                       location_id,
                       epoch_date,
                       epoch,
                       date(epoch_date),
                       LAG(epoch_date) OVER (PARTITION BY pond_id,location_id ORDER BY epoch_date desc)                         as lagdate,
                       state,
                       vtg_fault > 0 or current_fault > 0                                                                       as has_fault,
                       ABS(EXTRACT(epoch from (epoch_date - LAG(epoch_date)
                                                            OVER (PARTITION BY pond_id,location_id ORDER BY epoch_date desc)))) AS time_difference
                from iot.aerator
                where date(epoch_date) = '${date}')
                 select *from aration_status_and_time where has_fault = false and state = true
            ) a
                                on pr.pond_id = a.pond_id and a.epoch_date>=pr.start_date_time   and
                                   pr.end_date_time<=a.epoch_date  and pr.aeration_location_id=a.location_id
        
            group by pr.pond_id, pr.schedule_routine_id, pr.aeration_location_id, pr.star_end, pr.start_date_time,
                     pr.end_date_time
        )
        INSERT INTO iot.aeration_uptime(pond_id, location_id, schedule_routine_id, aeration_location, star_end, start_date_time, end_date_time, aeration_scheduled,aeration_up, aeration_date)
                select pond_id, aeration_location_id, schedule_routine_id, aeration_location, star_end, start_date_time, end_date_time, aeration_scheduled,aeration_up,'${date}' from aration_up
               ON CONFLICT ON CONSTRAINT pond_id_location_id_schedule_routine_id_star_end_aeration_date
               DO NOTHING
        ;
        `;
        return await pool.query(sql, [])
    } catch (error) {
        console.log(error);
    }
}

export const upsertStarterLookup = async (jsonObj) => {
    try {
        let sql = `
             
            BEGIN;
                update iot.starter_lookup set is_active=false;

                INSERT INTO iot.starter_lookup(starter_id, starter_name, starter_deviceid, aeration_location_id, aeration_port_name, aeration_port_no, pond_id, pond_name, is_active)
                select x."starterId", x."starterName",x."starterDeviceId",x."locationId",x.portl,x.portn,x."pondId",x."pondName",true as is_active
                    from jsonb_to_recordset('${JSON.stringify(jsonObj)}')
                AS x("starterName" varchar,"starterDeviceId" varchar, "starterId" varchar,"locationId" varchar,"pondName" varchar,"portl" varchar,"portn" varchar,"pondId" varchar)
                ON CONFLICT on constraint  starter_lookup_pond_id_starter_id_aeration_location_id
                DO UPDATE set starter_name = EXCLUDED.starter_name,aeration_port_name=excluded.aeration_port_name,aeration_port_no=excluded.aeration_port_no,pond_name=excluded.pond_name,is_active=true;

            COMMIT ;
 

        `;
        return await pool.query(sql, [])
    } catch (error) {
        console.log(error);
    }
}

export const createAeratorActivityLogToDB = async (jsonObjArray) => {
    try {
        let sql = `
            INSERT INTO bo.aerator_activity_log(location_id, location_name, pond_id, pond_name, "user", aerator_status, operated_level, epoch, created_at, starter_location_id, starter_name)
            select x.location_id, x.location_name, x.pond_id, x.pond_name, x.user, x.aerator_status, x.operated_level, x.epoch, x.created_at, x.starter_location_id, x.starter_name
            from jsonb_to_recordset('${JSON.stringify(jsonObjArray)}') as x(
                location_id varchar,
                location_name varchar,
                pond_id varchar,
                pond_name varchar,
                "user" varchar,
                aerator_status varchar,
                operated_level varchar,
                epoch bigint,
                created_at timestamptz,
                starter_location_id varchar,
                starter_name varchar
            )
        `;
        return await pool.query(sql, [])
    } catch (error) {
        console.log(error);
    }
}

export const getAeratorActivityLogFromDB = async (tz, pondId, startDate, endDate) => {
    try {
        tz = getSqlTimeZoneFromTimezone(tz);
        const sql = `
            SELECT id,location_id as "locationId",location_name as "locationName",pond_id as "pondId",pond_name as "pondName","user",aerator_status as "aeratorStatus",operated_level as "operatedLevel", starter_location_id as "starterLocationId", starter_name as "starterName", epoch, created_at
            FROM bo.aerator_activity_log
            WHERE pond_id = '${pondId}'
            AND date(created_at ${tz})>='${startDate}' and  date(created_at ${tz})<='${endDate}'
            ORDER BY created_at DESC;
        `;
        const result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        console.log(error);
        throw error;
    }
};

export const bulkInsertAerationUpTimeToDB = async (jsonObjArray) => {
    try {
        let sql = `
            INSERT INTO iot.pond_aeration_uptime(aeration_Up_Percentage, pond_Id, hr, date, no_Of_Aerators, pond_Name, aeration_Seconds, kvah, voltage, current, no_Of_Aerators_On, aerators)
           VALUES ${jsonObjArray.map(x => {
            return `('${x.aerationUpPercentage}','${x.pondId}','${x.hr}','${x.date}','${x.noOfAerators}','${x.pondName}','${x.aerationSeconds}','${x.kvah}','${x.voltage}','${x.current}','${x.noOfAeratorsOn}','${JSON.stringify(x.aerators)}')`;
        }).join(',')}
           ON CONFLICT on constraint unique_idx_pond_id_hr_date 
           DO UPDATE 
            set aeration_Up_Percentage=EXCLUDED.aeration_Up_Percentage,
            no_Of_Aerators=EXCLUDED.no_Of_Aerators,
            no_Of_Aerators_On=EXCLUDED.no_Of_Aerators_On,
            aeration_Seconds=EXCLUDED.aeration_Seconds,
            kvah=EXCLUDED.kvah,
            voltage=EXCLUDED.voltage,
            current=EXCLUDED.current,
            aerators=EXCLUDED.aerators;
        `;
        return await pool.query(sql, [])
    } catch (error) {
        console.log(error);
    }
}

export const createAerationHpReadingsToDB = async (pondId, farmId, pondName, aerationHP, epoch, epochDate) => {
    try {
        let sql = `
            INSERT INTO bo.Aeration_hp(pond_Id, farm_Id, pond_Name, aerationHP, epoch, epoch_date)
            VALUES ('${pondId}', '${farmId}', '${pondName}', ${aerationHP}, ${epoch}, '${epochDate}')
        `;
        return await pool.query(sql, [])
    } catch (error) {
        console.log(error);
    }
}

export const upsertAerationHpReadingsToDB = async (readings) => {
    try {
        let sql = ''
        for (let reading of readings) {
            let { id, pondId, farmId, pondName, aerationHP, epoch, epochDate } = reading

            if (!id) {
                sql += `
                INSERT INTO bo.Aeration_hp(pond_Id, farm_Id, pond_Name, aerationHP, epoch, epoch_date)
                VALUES ('${pondId}', '${farmId}', '${pondName}', ${aerationHP}, ${epoch}, '${epochDate}');
                `;
            } else {
                sql += `
                update bo.Aeration_hp
                set epoch=${epoch}, epoch_date='${epochDate}', aerationHP=${aerationHP}
                where id=${id};
        `;
            }
        }
        let reslut = await pool.query(sql)
        return reslut.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getAerationHpReadingsFromDB = async (tz, farmId, startDate, endDate) => {
    try {
        let sql = `
           SET time zone '${tz}';
            SELECT * FROM bo.Aeration_hp
            WHERE farm_Id = '${farmId}'
            AND epoch_date >= '${startDate}'::date
            AND epoch_date < '${endDate}'::date + interval '1 day'
            order by epoch_date asc;
        `;
        let result = await pool.query(sql, [])
        return result[1].rows;
    } catch (error) {
        console.log(error);
        throw error;
    }
}

export const getAeratorRunningStatusFromDB = async (tz, farmId, date) => {
    try {
        let sql = `
        SET time zone '${tz}';
        select 
            id,
            pond_id as "pondId", 
            farm_id as "farmId",
            pond_name as "pondName", 
            crop_id as "cropId",
            doc,
            netting_id as "nettingId",
            stocking_density as "stockingDensity",
            do_am as "doAM",
            do_pm as "doPM",
            biomass,
            aerators_working as "aeratorsWorking",
            aerators_not_working as "aeratorsNotWorking",
            leaves_not_working as "leavesNotWorking",
            total_hp_running as "totalHpRunning",
            requested_hp as "requestedHp",
            current_carrying_capacity as "currentCarryingCapacity",
            required_carrying_capacity as "requiredCarryingCapacity",
            water_exchange as "waterExchange",
            flow_through as "flowThrough",
            date,
            epoch, 
            epoch_date as "epochDate",
            created_at as "createdAt"
        from bo.aerator_running_status
        where farm_id = '${farmId}'
        and date >= '${date}'::date
        and date <= '${date}'::date
        order by epoch_date asc;
       `;
        let result = await pool.query(sql, [])
        return result[1].rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}


export const getAerationHistoryFromDB = async (tz, farmId, date) => {
    try {
        let sql = `
        SET time zone '${tz}';
        SELECT
            jsonb_object_agg(pond_id, total_hp_running) AS "pondHpMap"
        FROM (
            SELECT
                pond_id,
                total_hp_running
            FROM bo.aerator_running_status
            WHERE farm_id = '${farmId}'
            AND date = '${date}'::date
            ORDER BY epoch_date ASC
        ) t;
       `;
        let result = await pool.query(sql, [])
        return result[1].rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getWaterExchangeHistoryFromDB = async (tz, farmId, date) => {
    try {
        let sql = `
        SET time zone '${tz}';
        SELECT
            jsonb_object_agg(pond_id, water_exchange) AS "pondWaterExchangeMap"
        FROM (
            SELECT
                pond_id,
                water_exchange
            FROM bo.pond_observations
            WHERE farm_id = '${farmId}'
            AND date = '${date}'::date
            ORDER BY epoch_date ASC
        ) t;
       `;
        let result = await pool.query(sql, [])
        return result[1].rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const upsertAeratorRunningStatusToDB = async (statusRecords) => {
    try {
        let sql = ''
        for (let record of statusRecords) {
            let {
                id,
                pondId,
                farmId,
                pondName,
                cropId,
                doc,
                nettingId,
                stockingDensity,
                doAM,
                doPM,
                biomass,
                aeratorsWorking,
                aeratorsNotWorking,
                leavesNotWorking,
                totalHpRunning,
                requestedHp,
                currentCarryingCapacity,
                requiredCarryingCapacity,
                waterExchange,
                flowThrough,
                date,
                epoch,
                epochDate
            } = record

            if (!id) {
                sql += `
        insert into bo.aerator_running_status(pond_id, farm_id, pond_name, crop_id, doc, netting_id, stocking_density, do_am, do_pm, biomass, aerators_working, aerators_not_working, leaves_not_working, total_hp_running, requested_hp, current_carrying_capacity, required_carrying_capacity, water_exchange, flow_through, date, epoch, epoch_date)
        values('${pondId}','${farmId}','${pondName}','${cropId}',${doc},'${nettingId}',${stockingDensity},${doAM},${doPM},${biomass},${aeratorsWorking},${aeratorsNotWorking},${leavesNotWorking},${totalHpRunning},${requestedHp},${currentCarryingCapacity},${requiredCarryingCapacity},${waterExchange},${flowThrough},'${date}',${epoch},'${epochDate}');
        `;
            } else {
                sql += `
        update bo.aerator_running_status
        set epoch=${epoch}, epoch_date='${epochDate}', crop_id='${cropId}', doc=${doc}, netting_id='${nettingId}', stocking_density=${stockingDensity}, do_am=${doAM}, do_pm=${doPM}, biomass=${biomass}, aerators_working=${aeratorsWorking}, aerators_not_working=${aeratorsNotWorking}, leaves_not_working=${leavesNotWorking}, total_hp_running=${totalHpRunning}, requested_hp=${requestedHp}, current_carrying_capacity=${currentCarryingCapacity}, required_carrying_capacity=${requiredCarryingCapacity}, water_exchange=${waterExchange}, flow_through=${flowThrough}
        where id=${id};
        `;
            }
        }
        console.log(sql);

        let result = await pool.query(sql)
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}
export const upsertAeratorTotalRunningToDB = async (pondId, farmId, pondName, cropId, doc, nettingId, stockingDensity, doAM, doPM, biomass, totalHpRunning, date, epoch, epochDate) => {
    try {

        const query = `
            Insert into bo.aerator_running_status (pond_id, farm_id, pond_name, crop_id, doc, netting_id, stocking_density, do_am, do_pm, biomass, total_hp_running, date, epoch, epoch_date)
            values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
            ON CONFLICT (pond_id, date)
            DO UPDATE SET
                total_hp_running = EXCLUDED.total_hp_running,
                epoch = EXCLUDED.epoch,
                epoch_date = EXCLUDED.epoch_date
            RETURNING *;
        `;

        let result = await pool.query(query, [
            pondId, farmId, pondName, cropId, doc, nettingId, stockingDensity, doAM, doPM, biomass, totalHpRunning, date, epoch, epochDate
        ])
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
}

export const getPondDetailsByFarmId = async (farmId) => {
    const session = driver.session();
    try {
        let query = `
        MATCH (f:Farm {id: "${farmId}"})
            -[:FARM_CONTAINS]-> (:Sector)
            -[:SECTOR_CONTAINS]-> (p:Pond)
        WITH collect([p.id, p.name]) AS pairs
        RETURN apoc.map.fromPairs(pairs) AS result
        `;
        let result = await session.run(query, {});
        return result.records;
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
};


// update salinity of pond nodes based on pondId in neo4j
export const getPondCropAndNettingDetailsByFarmId = async (farmId, pondId) => {
    const session = driver.session();
    try {

        let whereClause = '';
        if (pondId) {
            whereClause = `AND p.id = "${pondId}"`;
        }

        let query = `
        MATCH (f:Farm {id: "${farmId}"})
            -[:FARM_CONTAINS]-> (:Sector)
            -[:SECTOR_CONTAINS]-> (p:Pond)
        WHERE 1=1 ${whereClause}
        OPTIONAL MATCH (p)<-[:HAS]-(c:Crop {status: "ACTIVE"})<-[:CROPS_CONTAINS]-(:Crops)
        OPTIONAL MATCH (c)-[:HAS]->(s:Stocking)
        OPTIONAL MATCH (c)-[:HAS]->(n:Netting)
        WITH p, c, s, n
            ORDER BY n.createdDateTime DESC
        WITH p, c, s, collect(n)[0] AS latestNetting
        WITH p, c, s, latestNetting,
             coalesce(c.id, null) AS originalCropId,
             CASE 
               WHEN s.stockingDate IS NOT NULL THEN
                 duration.inDays(datetime({epochSeconds: s.stockingDate}), datetime()).days
               ELSE null
             END AS doc
        WITH p,
            CASE WHEN doc IS NOT NULL AND doc < 0 THEN null ELSE originalCropId END AS cropId,
            CASE WHEN doc IS NOT NULL AND doc < 0 THEN null ELSE coalesce(latestNetting.id, null) END AS nettingId,
            CASE WHEN doc IS NOT NULL AND doc < 0 THEN null ELSE coalesce(latestNetting.biomass, null) END AS biomass,
            CASE WHEN doc IS NOT NULL AND doc < 0 THEN null ELSE doc END AS adjustedDoc,
            CASE 
               WHEN doc IS NOT NULL AND doc < 0 THEN null 
               WHEN s.totalTransferredCount IS NULL OR s.totalTransferredCount = 0 THEN null
               WHEN coalesce(s.hectares, s.acres * 0.404686) IS NULL OR coalesce(s.hectares, s.acres * 0.404686) = 0 THEN null
               ELSE toInteger(round(
                        toFloat(s.totalTransferredCount) / 
                        (coalesce(toFloat(s.hectares), toFloat(s.acres) * 0.404686) * 10000)
                ))
            END AS stockingDensity
        WITH collect([p.id, {
          pondName: p.name,
          cropId: cropId,
          doc: adjustedDoc,
          nettingId: nettingId,
          biomass: biomass,
          stockingDensity: stockingDensity
        }]) AS pairs
        RETURN apoc.map.fromPairs(pairs) AS result
        `;
        let result = await session.run(query, {});
        return result.records;
    } catch (error) {
        logger.error(error.message);
        throw error;
    } finally {
        await session.close();
    }
}




export const bulkUpdateWaterExchangeFromDB = async (dataArray) => {
    try {
        if (dataArray.length === 0) return;
        let sql = `
        INSERT INTO bo.pond_observations (pond_id, farm_id, pond_name, crop_id, doc, date, epoch, epoch_date, water_exchange, do_am, do_pm, temp_am, temp_pm)
        VALUES ` + dataArray.map(item => {
            return `('${item.pondId}', '${item.farmId}', '${item.pondName}', ${item.cropId ? `'${item.cropId}'` : 'NULL'}, ${item.doc || 'NULL'}, '${item.date}', ${item.epoch}, '${item.epochDate}', ${item.waterExchange}, ${item.doAM || 'NULL'}, ${item.doPM || 'NULL'}, ${item.tempAM || 'NULL'}, ${item.tempPM || 'NULL'})`;
        }).join(',') + `
        ON CONFLICT (pond_id, date)
        DO UPDATE SET
            pond_name = EXCLUDED.pond_name,
            crop_id = EXCLUDED.crop_id,
            doc = EXCLUDED.doc,
            epoch = EXCLUDED.epoch,
            epoch_date = EXCLUDED.epoch_date,
            water_exchange = EXCLUDED.water_exchange,
            do_am = EXCLUDED.do_am,
            do_pm = EXCLUDED.do_pm,
            temp_am = EXCLUDED.temp_am,
            temp_pm = EXCLUDED.temp_pm
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};

export const bulkUpsertAeratorTotalRunningToDB = async (dataArray) => {
    try {
        if (dataArray.length === 0) return;
        let sql = `
        INSERT INTO bo.aerator_running_status (pond_id, farm_id, pond_name, crop_id, doc, netting_id, stocking_density, do_am, do_pm, biomass, total_hp_running, date, epoch, epoch_date)
        VALUES ` + dataArray.map(item => {
            return `('${item.pondId}', '${item.farmId}', '${item.pondName}', ${item.cropId ? `'${item.cropId}'` : 'NULL'}, ${item.doc || 'NULL'}, ${item.nettingId ? `'${item.nettingId}'` : 'NULL'}, ${item.stockingDensity || 'NULL'}, ${item.doAM || 'NULL'}, ${item.doPM || 'NULL'}, ${item.biomass || 'NULL'}, ${item.totalHpRunning}, '${item.date}', ${item.epoch}, '${item.epochDate}')`;
        }).join(',') + `
        ON CONFLICT (pond_id, date)
        DO UPDATE SET
            total_hp_running = EXCLUDED.total_hp_running,
            epoch = EXCLUDED.epoch,
            epoch_date = EXCLUDED.epoch_date
        `;
        let result = await pool.query(sql, []);
        return result.rows;
    } catch (error) {
        logger.error(error.message);
        throw error;
    }
};


export const getAeratorLocationsForPondFromDB = async (pondId) => {
    const session = driver.session();
    try {
        const query = `
            MATCH (p:Pond {id:"${pondId}"})-[*]->(al:AeratorLocation)<-[:OPERATES]-(s:StarterLocation)-[rel:HAS]->(str:Starter)
            OPTIONAL MATCH (al)<-[:AERATORS_CONTAINS]-(a:Aerators)<-[:POND_CONTAINS]-(pond:Pond)
            WITH DISTINCT
                str.deviceId AS deviceId,
                COLLECT(al.port) AS port,
                pond,
                al
            RETURN {
                deviceId: deviceId,
                port: port,
                pondId: coalesce(pond.id, ''),
                pondName: coalesce(pond.name, ''),
                locationId: coalesce(al.id, ''),
                locationName: coalesce(al.name, ''),
                sequenceNumber: coalesce(al.sequenceNumber, 0)
            }
        `;
        const result = await session.run(query, {});
        return result.records;
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
};


export const getFarmNameByIdFromNeo4j = async (farmId) => {
    if (!farmId) return '';
    const session = driver.session();
    try {
        const result = await session.run(
            `MATCH (f:Farm {id: $farmId}) RETURN f.name as name LIMIT 1`,
            { farmId }
        );
        return result.records[0]?.get('name') || '';
    } catch (error) {
        return '';
    } finally {
        await session.close();
    }
}

export const getAeratorStatesByLocationIdsFromDB = async (locationIds) => {
    try {
        const sql = `
            SELECT DISTINCT ON (location_id)
                location_id AS "locationId",
                state
            FROM iot.aerator
            WHERE location_id = ANY($1)
            ORDER BY location_id, epoch_date DESC
        `;
        const result = await pool.query(sql, [locationIds]);
        return result.rows;
    } catch (error) {
        throw error;
    }
};

export const getAeratorUptimeTodayByLocationFromDB = async (farmId, tz = 'UTC') => {
    try {
        const sql = `
            SELECT location_id                                          AS "locationId",
                   ROUND((SUM(uptime) / 3600.0)::numeric, 2)           AS "uptimeHours"
            FROM iot.aerator_hourly_aggregations
            WHERE farm_id = $1
              AND date = (CURRENT_TIMESTAMP AT TIME ZONE $2)::date
            GROUP BY location_id
        `;
        const result = await pool.query(sql, [farmId, tz]);
        return result.rows;
    } catch (error) {
        logger.error(`Error in getAeratorUptimeTodayByLocationFromDB: ${error.message}`);
        throw error;
    }
};

export const getAeratorTreeByFarmIdFromDB = async (farmId) => {
    const session = driver.session();
    try {
        const result = await session.run(
            // Variable path so aerators in zoned ponds (Pond -> Zone -> Aerators) are
            // included, not just Pond -> Aerators. DISTINCT keeps one row per aerator.
            `MATCH (f:Farm {id: $farmId})-[:FARM_CONTAINS]->(s:Sector)-[:SECTOR_CONTAINS]->(p:Pond)
                   -[:POND_CONTAINS|ZONE_CONTAINS|AERATORS_CONTAINS*1..6]->(al:AeratorLocation)
             WITH DISTINCT s, p, al
             RETURN s.id AS sectorId, s.name AS sectorName,
                    p.id AS pondId, p.name AS pondName,
                    al.id AS locationId, coalesce(al.name, al.id) AS locationName,
                    coalesce(al.hp, 0) AS hp
             ORDER BY s.name, p.name`,
            { farmId }
        );
        return result.records.map(r => ({
            sectorId:     r.get('sectorId'),
            sectorName:   r.get('sectorName'),
            pondId:       r.get('pondId'),
            pondName:     r.get('pondName'),
            locationId:   r.get('locationId'),
            locationName: r.get('locationName'),
            hp:           parseFloat(r.get('hp')) || 0,
        }));
    } catch (error) {
        logger.error(`Error in getAeratorTreeByFarmIdFromDB: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

export const getAeratorLocationsByFarmIdFromDB = async (farmId) => {
    const session = driver.session();
    try {
        const result = await session.run(
            // Same variable path as getAeratorTreeByFarmIdFromDB, so zoned ponds count.
            `MATCH (:Farm {id: $farmId})-[:FARM_CONTAINS]->(:Sector)-[:SECTOR_CONTAINS]->(:Pond)
                   -[:POND_CONTAINS|ZONE_CONTAINS|AERATORS_CONTAINS*1..6]->(al:AeratorLocation)
             WITH DISTINCT al
             RETURN al.id AS locationId, al.name AS locationName, al.hp AS hp`,
            { farmId }
        );
        return result.records.map(r => ({
            locationId: r.get('locationId'),
            locationName: r.get('locationName'),
            hp: parseFloat(r.get('hp')) || 0,
        }));
    } catch (error) {
        logger.error(`Error in getAeratorLocationsByFarmIdFromDB: ${error.message}`);
        throw error;
    } finally {
        await session.close();
    }
};

export const getAerationMetricsByFarmIdFromDB = async (farmId) => {
    try {
        const sql = `
            SELECT DISTINCT ON (location_id)
                location_id AS "locationId",
                state
            FROM iot.aerator
            WHERE farm_id = $1
            ORDER BY location_id, epoch_date DESC
        `;
        const result = await pool.query(sql, [farmId]);
        return result.rows;
    } catch (error) {
        throw error;
    }
};
export const getStarterNamesByDeviceIdsFromDB = async (deviceIds) => {
    const ids = [...new Set((deviceIds || []).filter(Boolean))];
    if (!ids.length) return new Map();

    const session = driver.session();
    try {
        const query = `
        MATCH (s:Starter) WHERE s.deviceId IN $ids
        OPTIONAL MATCH (s)<-[:HAS]-(:StarterLocation)-[:OPERATES]->(:AeratorLocation)
                       <-[:AERATORS_CONTAINS]-(:Aerators)<-[:POND_CONTAINS]-(p:Pond)
                       <-[:SECTOR_CONTAINS]-(sec:Sector)<-[:FARM_CONTAINS]-(f:Farm)
        RETURN s.deviceId AS deviceId,
               coalesce(s.name, s.deviceId) AS starterName,
               collect(DISTINCT sec.name)[0] AS sectorName,
               collect(DISTINCT f.name)[0] AS farmName,
               collect(DISTINCT p.name) AS ponds
        `;
        const result = await session.run(query, { ids });
        const map = new Map();
        for (const r of result.records) {
            map.set(r.get('deviceId'), {
                starterName: r.get('starterName') || null,
                sectorName: r.get('sectorName') || null,
                farmName: r.get('farmName') || null,
                ponds: (r.get('ponds') || []).filter(Boolean),
            });
        }
        return map;
    } catch (error) {
        logger.error(`[Starter] getStarterNamesByDeviceIdsFromDB: ${error.message}`);
        return new Map();
    } finally {
        await session.close();
    }
};
export const getAeratorNamesByLocationIdsFromDB = async (locationIds) => {
    const ids = [...new Set((locationIds || []).filter(Boolean))];
    if (!ids.length) return new Map();

    const session = driver.session();
    try {
        const query = `
        MATCH (al:AeratorLocation) WHERE al.id IN $ids
        OPTIONAL MATCH (al)<-[:AERATORS_CONTAINS]-(:Aerators)<-[:POND_CONTAINS]-(p:Pond)
                       <-[:SECTOR_CONTAINS]-(sec:Sector)<-[:FARM_CONTAINS]-(f:Farm)
        RETURN al.id AS locationId,
               coalesce(al.name, al.id) AS aeratorName,
               p.name AS pondName,
               sec.name AS sectorName,
               f.name AS farmName
        `;
        const result = await session.run(query, { ids });
        const map = new Map();
        for (const r of result.records) {
            map.set(r.get('locationId'), {
                aeratorName: r.get('aeratorName') || null,
                pondName: r.get('pondName') || null,
                sectorName: r.get('sectorName') || null,
                farmName: r.get('farmName') || null,
            });
        }
        return map;
    } catch (error) {
        logger.error(`[Starter] getAeratorNamesByLocationIdsFromDB: ${error.message}`);
        return new Map();
    } finally {
        await session.close();
    }
};
export const getModuleTotalsFromDB = async (sectorNames = null) => {
    const session = driver.session();
    try {
        const filter = Array.isArray(sectorNames) && sectorNames.length
            ? 'WHERE sec.name IN $sectorNames' : '';
        const query = `
        MATCH (sec:Sector)
        ${filter}
        OPTIONAL MATCH (sec)-[:SECTOR_CONTAINS]->(p:Pond)-[:POND_CONTAINS]->(:Aerators)
                       -[:AERATORS_CONTAINS]->(al:AeratorLocation)
        OPTIONAL MATCH (al)<-[:OPERATES]-(:StarterLocation)-[:HAS]->(st:Starter)
        RETURN count(DISTINCT sec) AS modules,
               count(DISTINCT p)   AS ponds,
               count(DISTINCT al)  AS aerators,
               count(DISTINCT st)  AS starters
        `;
        const result = await session.run(query, { sectorNames });
        const r = result.records[0];
        const num = (v) => (v && typeof v.toNumber === 'function') ? v.toNumber() : Number(v || 0);
        return r ? {
            modules: num(r.get('modules')),
            ponds: num(r.get('ponds')),
            aerators: num(r.get('aerators')),
            starters: num(r.get('starters')),
        } : null;
    } catch (error) {
        logger.error(`[Starter] getModuleTotalsFromDB: ${error.message}`);
        return null;
    } finally {
        await session.close();
    }
};

export const getAeratorLocationAndPondByLocationIdFromDB = async (locationId) => {
    const session = driver.session();
    try {
        const query = `
        MATCH (al:AeratorLocation {id: $locationId})<-[:AERATORS_CONTAINS]-(:Aerators)<-[:POND_CONTAINS]-(p:Pond)
        OPTIONAL MATCH (al)<-[:OPERATES]-(sl:StarterLocation)
        RETURN al.id AS locationId, coalesce(al.name, al.id) AS locationName, p.id AS pondId, coalesce(p.name, p.id) AS pondName,
            sl.id AS starterLocationId, coalesce(sl.name, sl.id) AS starterName
        LIMIT 1
        `;
        const result = await session.run(query, { locationId });
        if (result.records.length === 0) return null;
        const r = result.records[0];
        return {
            locationId: r.get('locationId'),
            locationName: r.get('locationName'),
            pondId: r.get('pondId'),
            pondName: r.get('pondName'),
            starterLocationId: r.get('starterLocationId'),
            starterName: r.get('starterName'),
        };
    } catch (error) {
        throw error;
    } finally {
        await session.close();
    }
};

export const insertManualAeratorActivityLogToDB = async (entry) => {
    try {
        const sql = `
            INSERT INTO bo.aerator_activity_log
                (location_id, location_name, pond_id, pond_name, "user", aerator_status, operated_level, epoch, created_at, starter_location_id, starter_name)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        `;
        const params = [
            entry.locationId,
            entry.locationName,
            entry.pondId,
            entry.pondName,
            entry.user,
            entry.aeratorStatus,
            entry.operatedLevel,
            entry.epoch,
            entry.createdAt,
            entry.starterLocationId,
            entry.starterName,
        ];
        return await pool.query(sql, params);
    } catch (error) {
        throw error;
    }
};